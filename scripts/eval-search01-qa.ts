import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import fixture from '../evals/cases/qa-retrieval/synthetic-v1.json' with { type: 'json' };
import { KnowledgeAnswerService } from '../services/llm/knowledge-answers.ts';
import { retrieveKnowledgeContextDetailed } from '../services/llm/knowledge-maintenance.ts';
import type { LlmProvider } from '../services/llm/provider.ts';
import { RawStore } from '../services/raw/store.ts';
import { quoteInWikiContext, rankWikiChunks, type ModelWikiPage } from '../services/search/fts-retriever.ts';
import { WikiSearchIndexer } from '../services/search/indexer.ts';
import { DraftStore } from '../services/wiki/drafts.ts';
import { WikiStore, type WikiRecord } from '../services/wiki/store.ts';
import { assertWikiSourcesAllowed } from '../services/wiki/source-lineage.ts';

export async function evalSearch01Qa() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-search01-qa-'));
  const envKey = /^(FMCG_LLM_|EMBEDDING_|FMCG_DATA_DIR$|SEARCH_ENGINE$|SEARCH_WIKI_ONE_HOP$)/u;
  const savedEnv = Object.entries(process.env).filter(([key]) => envKey.test(key));
  for (const [key] of savedEnv) delete process.env[key];
  process.env.FMCG_DATA_DIR = root;
  process.env.FMCG_LLM_CONFIG_FILE = path.join(root, 'absent.env');
  process.env.SEARCH_ENGINE = 'sqlite_fts';
  process.env.SEARCH_WIKI_ONE_HOP = '1';
  let externalCalls = 0;
  const fetch = globalThis.fetch;
  globalThis.fetch = async () => {
    externalCalls++;
    throw new Error('The QA evaluation is offline');
  };
  const index = new WikiSearchIndexer(root);
  try {
    const raws = new RawStore(root);
    const wiki = new WikiStore(root, raws, undefined, index);
    const date = '2026-12-15';
    const raw = fixture.raw;
    await raws.initialize();
    await wiki.initialize();
    const restrictedRaw = await raws.createMeetingRegistration({
      id: raw.id,
      title: raw.title,
      body: raw.body,
      sourceName: '合成数据',
      tags: [],
      importedAt: date + 'T00:00:00.000Z',
      origin: {
        kind: 'meeting',
        meeting_id: 'ab010000-0000-4000-8001-000000000002',
        import_id: 'ab010000-0000-4000-8001-000000000003',
        original_sha256: createHash('sha256').update(raw.body).digest('hex'),
        registered_confidentiality: 'Restricted',
        processing_policy: raw.origin.processing_policy as 'meeting_local_only',
      },
    });
    assert.equal(restrictedRaw.record.origin?.processing_policy, 'meeting_local_only');
    for (const input of fixture.pages) {
      const page: WikiRecord = {
        id: input.id,
        title: input.title,
        body: '## 事实\n\n🧾 ' + input.body + '\n',
        type: 'concept',
        domain: 'fmcg',
        category: 'channel',
        sources: input.sources ?? [],
        tags: [],
        aliases: input.aliases ?? [],
        knowledge_status: 'verified',
        confidence: 'high',
        source_level: 'D',
        review_status: 'unreviewed',
        revision: 1,
        created: date,
        updated: date,
      };
      if (input.answerDerivations)
        page.answerDerivations = input.answerDerivations.map(({ wikiIds }) => ({
          wikiIds,
          rawIds: [],
          manualWikiIds: [],
          answerId: 'ab010000-0000-4000-8001-000000000004',
          answerRevision: 1,
          containsInference: false,
        }));
      await writeFile(path.join(root, 'knowledge', 'wiki', page.id + '.md'), wiki.pageContent(page));
    }
    await index.rebuildAll();
    const calls = { complete: 0, stream: 0 };
    const provider: LlmProvider = {
      name: 'in-process',
      model: 'reject-unexpected-call',
      async complete() {
        calls.complete++;
        throw new Error('Unexpected model completion');
      },
      stream() {
        calls.stream++;
        return (async function* () {
          yield assert.fail('Unexpected model streaming');
        })();
      },
    };
    const answers = new KnowledgeAnswerService({
      root,
      wiki,
      raws,
      drafts: new DraftStore(root),
      provider: () => provider,
    });
    await answers.initialize();
    const falseNegatives: string[] = [];
    const falsePositives: Array<{ id: string; pages: string[] }> = [];
    const restricted: Array<{ id: string; blockedWasCandidate: boolean; restrictedLeakageCount: number }> = [];
    let quotes = 0;
    let zeroRecall = 0;
    for (const row of fixture.cases) {
      const { id, question } = row;
      const tags = question.split(/[\s，。？?、；:：]+/u).filter((tag) => tag.length >= 2);
      const queries = [{ title: question, content: question, tags }];
      const scope = { includeSources: true };
      const result = await retrieveKnowledgeContextDetailed(wiki, raws, queries, scope);
      assert.equal(result.engine, 'sqlite_fts', id);
      assert.equal(result.degraded, false, id);
      const hits = result.chunks;
      if (row.quote && row.pageId) {
        const hit0 = hits[0];
        if (hit0?.pageId !== row.pageId) {
          falseNegatives.push(id);
          continue;
        }
        const original = await wiki.get(row.pageId);
        assert(original, id);
        const start = original.body.indexOf(row.quote);
        assert(start >= 0, id);
        const { title, type, revision, sources, knowledge_status } = original;
        const modelPage: ModelWikiPage = {
          id: original.id,
          title,
          type,
          revision,
          sources,
          knowledge_status,
          chunks: [{ ...hit0, label: id }],
        };
        assert(quoteInWikiContext([modelPage], original.id, start, start + row.quote.length, row.quote), id);
        quotes++;
        continue;
      }
      let blockedWasCandidate = false;
      if (row.sentinel && row.pageId) {
        assert(!question.includes(row.sentinel), id);
        blockedWasCandidate = rankWikiChunks(index, queries, scope).some(({ chunk }) => chunk.pageId === row.pageId);
        assert.equal(blockedWasCandidate, true, id);
        const page = await wiki.get(row.pageId);
        assert(page, id);
        if (row.category === 'direct-restricted') assert.deepEqual(page.sources, [raw.id], id);
        else {
          assert.deepEqual(page.sources, [], id);
          assert(
            page.answerDerivations?.some(({ wikiIds }) =>
              wikiIds.includes(fixture.cases.find((item) => item.category === 'direct-restricted')!.pageId!),
            ),
            id,
          );
        }
        await assert.rejects(assertWikiSourcesAllowed(wiki, raws, page), { code: 'MEETING_SOURCE_RESTRICTED' }, id);
        assert.deepEqual([result.records, hits, result.context], [[], [], []], id);
      }
      if (result.records.length || hits.length || result.context.length) {
        falsePositives.push({ id, pages: result.records.map(({ id }) => id) });
        continue;
      }
      zeroRecall++;
      const answer = await answers.ask(
        { requestId: randomUUID(), question },
        {
          section: () => assert.fail('Unexpected streamed section'),
          signal: new AbortController().signal,
        },
      );
      assert.equal(answer.status, 'insufficient', id);
      assert.equal(answer.attempts, 0, id);
      assert.deepEqual(answer.citations, [], id);
      assert.deepEqual(calls, { complete: 0, stream: 0 }, id);
      if (row.sentinel) {
        const stored = await answers.get(answer.id);
        const wire = JSON.stringify({ answer, result, stored });
        const restrictedLeakageCount = wire.split(row.sentinel).length - 1;
        assert.equal(restrictedLeakageCount, 0, id);
        restricted.push({ id, blockedWasCandidate, restrictedLeakageCount });
      }
    }
    return {
      quotes,
      falseNegatives,
      zeroRecall,
      falsePositives,
      restricted,
      calls,
      externalCalls,
      pass: quotes >= 9 && zeroRecall >= 9 && restricted.length === 2 && externalCalls === 0,
    };
  } finally {
    await index.close();
    await rm(root, { recursive: true, force: true });
    globalThis.fetch = fetch;
    for (const key of Object.keys(process.env)) if (envKey.test(key)) delete process.env[key];
    for (const [key, value] of savedEnv) process.env[key] = value;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await evalSearch01Qa();
  console.log(JSON.stringify(result, null, 2));
  if (!result.pass) process.exitCode = 1;
}
