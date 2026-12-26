import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { SCALES, seedDataset } from '../scripts/bench-opt-seed.mts';
import { registerAutomationRoutes } from '../server/automation-api.ts';
import { registerNewsRoutes } from '../server/news-api.ts';
import { AutomationScheduler } from '../services/automation/scheduler.ts';
import { NewsPipeline, organizeType } from '../services/automation/pipeline/service.ts';
import { homeActions } from '../services/home/actions.ts';
import type { ExtractionRunner } from '../services/llm/jobs.ts';
import { KnowledgeAnswerService, type KnowledgeAskInput } from '../services/llm/knowledge-answers.ts';
import type { LlmProvider } from '../services/llm/provider.ts';
import { NewsService } from '../services/news/service.ts';
import type { NewsEdition } from '../services/news/types.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { PromptStore } from '../services/prompt/store.ts';
import { AssetStore } from '../services/raw/assets.ts';
import { RawIngestPipeline, isRawPipelineState } from '../services/raw/ingest-pipeline.ts';
import { extractBody } from '../services/raw/parse.ts';
import { PdfPageService } from '../services/raw/pdf-pages.ts';
import { RawStateStore } from '../services/raw/state.ts';
import { RawStore, type RawRecord } from '../services/raw/store.ts';
import type { EmbeddingProvider } from '../services/search/embedding-provider.ts';
import { WikiSearchIndexer } from '../services/search/indexer.ts';
import { writeJsonAtomic } from '../services/storage/files.ts';
import { RecoveryRegistry } from '../services/storage/recovery.ts';
import { parseAutoBlocks } from '../services/wiki/auto-blocks.ts';
import { WikiAutoMaintenanceService } from '../services/wiki/auto-maintenance.ts';
import { DraftStore } from '../services/wiki/drafts.ts';
import { KnowledgeMapService } from '../services/wiki/knowledge-map.ts';
import { assertWikiSourcesAllowed } from '../services/wiki/source-lineage.ts';
import { WikiStore, type WikiInput, type WikiRecord } from '../services/wiki/store.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { WorkItemStore } from '../services/work-items/store.ts';
import { newsRawFixture } from './support/news-raw-fixture.ts';

const s02 = '华东试点经销商的首次订货最低金额为 18,600 元。';
const orderQuestion = '华东试点经销商的首次订货最低金额是多少？';
const s14 = 'S14 人工校订段落。\n\n> 作者保留说明：适用范围由业务负责人确认。';
const s15 = 'wk07restrictedbeacon';
const bMarker = '青铜鹭专属结算';
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const readJson = async (file: string) => JSON.parse(await readFile(file, 'utf8'));
const metadata = { sourceType: 'report', sourceName: 'WK07 合成试用资料', tags: [] } as const;
const rawData = (title: string, body: string) => ({ ...metadata, tags: [], title, body });
const seedScale = {
  ...SCALES[0],
  raws: 2,
  wikis: 2,
  meetings: 1,
  workItems: 1,
  blueprints: 1,
  weeklyPlans: 1,
  prompts: 1,
};
const ids = {
  raw: '11111111-0000-4000-8000-000000000001',
  wiki: '22222222-0000-4000-8000-000000000001',
  work: '66666666-0000-4000-8000-000000000001',
  blueprint: '77777777-0000-4000-8000-000000000001',
  prompt: '99999999-0000-4000-8000-000000000001',
  week: '2026-W01',
};

async function sandbox(t: TestContext) {
  const parent = await mkdtemp(path.join(tmpdir(), 'aipm-wk07-'));
  const cleanup: Array<() => Promise<unknown>> = [];
  t.after(async () => {
    try {
      for (const close of cleanup.reverse()) await close();
    } finally {
      await rm(parent, { recursive: true, force: true, maxRetries: 5 });
    }
  });
  return { parent, cleanup };
}

type ModelInput = {
  stage?: string;
  mode?: string;
  question?: string;
  text?: string;
  page?: number;
  segmentIndex?: number;
  title?: string;
  rawFragments?: Array<{ rawId: string; quote: string; start: number }>;
  wiki?: Array<{ id: string; body?: string; chunks?: Array<{ rawText: string }> }>;
  pages?: Array<{ id: string; title: string; blocks?: Array<{ blockId: string }> }>;
};

function instrumentModels() {
  const requests: ModelInput[] = [];
  const counters = { llm: 0, embedding: 0 };
  let available = true;
  let plan: (input: ModelInput) => unknown[] = () => [];
  const provider: LlmProvider = {
    name: 'wk07-fixture',
    model: 'memory',
    async complete(request) {
      const input = JSON.parse(request.user) as ModelInput;
      const send = async () => {
        counters.llm++;
        requests.push(input);
        if (input.stage === 'raw_note_segment') {
          const quote = input.text!.slice(0, 240).trim();
          return Response.json({ facts: [{ id: 'f1', text: quote, quote, start: input.text!.indexOf(quote) }] });
        }
        if (input.stage === 'wiki_maintenance') return Response.json({ changes: plan(input) });
        if (input.stage === 'pdf_page_understanding') {
          assert.ok(request.image?.length);
          return Response.json({
            blank: false,
            content: '合成扫描页 ' + input.page + '：抽检销量 120 件。',
            visuals: '',
            inference: '',
            questions: [],
          });
        }
        assert.ok(input.question, JSON.stringify(input));
        const citations = [
          ...(input.rawFragments ?? [])
            .filter(({ quote }) => quote)
            .map(({ rawId, start, quote }, i) => ({
              id: 'raw-' + i,
              kind: 'raw',
              recordId: rawId,
              start,
              quote,
            })),
          ...(!(input.rawFragments ?? []).some(({ quote }) => quote) ? (input.wiki ?? []) : []).flatMap(
            ({ id, body, chunks }, i) => {
              const quote = (body ?? chunks?.[0]?.rawText)
                ?.split('\n')
                .find((line) => line.trim() && !/^[#<]/u.test(line));
              return quote ? [{ id: 'wiki-' + i, kind: 'wiki', recordId: id, quote }] : [];
            },
          ),
        ];
        const selected = citations.find(({ quote }) => quote.includes(s02)) ?? citations[0];
        return Response.json({
          version: 1,
          citations: selected ? [selected] : [],
          needsRaw: [],
          sections: [
            ...(selected ? [{ kind: 'fact', text: selected.quote, citationIds: [selected.id] }] : []),
            ...(input.mode === 'kb_first'
              ? [{ kind: 'model_supplement', text: '一般经验是按周核对补货周期。', citationIds: [] }]
              : []),
          ],
        });
      };
      const response = await (request.authorizeDispatch ? request.authorizeDispatch(send) : send());
      const text = await response.text();
      return { text, bytes: Buffer.byteLength(text), finishReason: 'stop' };
    },
  };
  const usage = { provider: 'memory', model: 'wk07-embedding', inputCount: 1, durationMs: 0 };
  const embedding: EmbeddingProvider = {
    providerName: 'memory',
    modelName: usage.model,
    identity: usage.model,
    configuredDimensions: 2,
    batchSize: 32,
    getVersionKey: (dimensions) => usage.model + ':' + dimensions,
    async embedTexts(texts, options) {
      const send = async () => {
        counters.embedding++;
        return new Response();
      };
      await (options?.dispatch ? options.dispatch(send) : send());
      return { vectors: texts.map(() => new Float32Array([1, 0])), dimensions: 2, usage };
    },
    async embedQuery() {
      counters.embedding++;
      return { vector: new Float32Array([1, 0]), dimensions: 2, usage };
    },
  };
  return {
    requests,
    counters,
    embedding,
    provider: () => (available ? provider : undefined),
    available: (value: boolean) => {
      available = value;
    },
    plan: (value: typeof plan) => {
      plan = value;
    },
  };
}

async function boot(root: string, models: ReturnType<typeof instrumentModels>, cleanup: Array<() => Promise<unknown>>) {
  const raws = new RawStore(root);
  const drafts = new DraftStore(root);
  const assets = new AssetStore(root);
  const index = new WikiSearchIndexer(
    root,
    {
      provider: async () => models.embedding,
      authorize: (page) => assertWikiSourcesAllowed(wiki, raws, page),
      authorizeRawOutbound: async () => {},
      withSourceLock: (work) => wiki.withLock(work),
    },
    raws,
  );
  const wiki: WikiStore = new WikiStore(root, raws, undefined, index);
  const provider = models.provider;
  const auto = new WikiAutoMaintenanceService(wiki, raws, async () => provider());
  const pdf = new PdfPageService({ root, raws, assets, provider: async () => provider() });
  const pipeline = new RawIngestPipeline({
    raws,
    provider: async () => provider(),
    pdf,
    wikiMaintenance: auto,
    withSourceLock: (work) => wiki.withLock(work),
  });
  const answers = new KnowledgeAnswerService({ root, raws, wiki, drafts, provider, webSearch: { endpoint: '' } });
  const map = new KnowledgeMapService(root, wiki, raws);
  const recovery = new RecoveryRegistry(root);
  const close = async () => {
    await pipeline.stop();
    await index.close();
  };
  cleanup.push(close);
  await raws.initialize();
  await assets.initialize();
  await wiki.initialize();
  assert.equal(await index.reconcileOnStartup(), true);
  await drafts.initialize();
  await answers.initialize();
  await auto.initialize();
  await pipeline.initialize();
  return { root, raws, assets, wiki, index, drafts, pipeline, auto, answers, map, recovery, close };
}

function ask(answers: KnowledgeAnswerService, question: string, options: Partial<KnowledgeAskInput> = {}) {
  return answers.ask({ requestId: randomUUID(), question, ...options });
}

const pageInput = (title: string, body: string, sources: string[]) =>
  ({
    title,
    body,
    sources,
    type: 'concept',
    category: 'channel',
    tags: [],
    aliases: [],
    knowledge_status: 'ai_organized',
    confidence: 'high',
    source_level: 'A',
    review_status: 'reviewed',
  }) satisfies WikiInput;

async function seedRestricted(raws: RawStore, wiki: WikiStore) {
  const { record: raw } = await raws.createMeetingRegistration({
    id: randomUUID(),
    importedAt: new Date().toISOString(),
    title: 'S15 ' + s15,
    sourceName: '离线会议登记',
    tags: [],
    body: s15,
    origin: {
      kind: 'meeting',
      meeting_id: randomUUID(),
      import_id: randomUUID(),
      original_sha256: sha(s15),
      registered_confidentiality: 'Restricted',
      processing_policy: 'meeting_local_only',
    },
  });
  const direct: WikiRecord = {
    ...pageInput('受限会议依据 ' + s15, s15, [raw.id]),
    id: randomUUID(),
    domain: 'fmcg',
    revision: 1,
    created: '2026-12-25',
    updated: '2026-12-25',
  };
  const derived = {
    ...direct,
    id: randomUUID(),
    title: '受限会议派生 ' + s15,
    sources: [],
    answerDerivations: [
      {
        answerId: randomUUID(),
        answerRevision: 1,
        wikiIds: [direct.id],
        rawIds: [],
        manualWikiIds: [],
        containsInference: false,
      },
    ],
  };
  for (const page of [direct, derived])
    await writeFile(path.join(wiki.root, 'knowledge/wiki', page.id + '.md'), wiki.pageContent(page));
  return { raw, direct, derived };
}

async function checkRestricted(
  f: Awaited<ReturnType<typeof boot>>,
  restricted: Awaited<ReturnType<typeof seedRestricted>>,
) {
  const { raw, direct, derived } = restricted;
  assert.equal((await f.raws.get(raw.id))?.origin?.processing_policy, 'meeting_local_only');
  for (const id of [direct.id, derived.id]) {
    const indexed = f.index.read((db) => db.prepare('SELECT page_id FROM pages WHERE page_id = ?').get(id));
    assert.equal(indexed, undefined);
  }
  const hidden = [raw.id, direct.id, derived.id, s15];
  const check = (value: unknown) => {
    const result = JSON.stringify(value);
    return hidden.filter((marker) => result.includes(marker)).length;
  };
  const leaks =
    check((await f.wiki.visibleCatalog()).map(({ page }) => page)) +
    check((await f.index.rawIndex!.retrieve(s15)).hits) +
    check(await f.map.snapshot());
  for (const page of [direct, derived]) await assert.rejects(f.map.pageDetail(page.id), { status: 403 });
  const result = await ask(f.answers, s15, {
    mode: 'strict_kb',
    scope: { rawIds: [raw.id], wikiIds: [direct.id, derived.id] },
  });
  assert.equal(result.status, 'insufficient', JSON.stringify(result.error));
  assert.equal(result.attempts, 0);
  const { question: _query, scope: _requestedScope, ...evidence } = result;
  return leaks + check(evidence);
}

async function moduleReferences(root: string) {
  const raws = new RawStore(root);
  const wiki = new WikiStore(root, raws);
  const work = new WorkItemStore(root, raws);
  const blueprints = new ProductBlueprintStore(root, raws, wiki, work);
  const weeklyPlans = new WeeklyPlanStore(root, blueprints, work);
  const [prompt, item, blueprint, plan] = await Promise.all([
    new PromptStore(root, wiki).get(ids.prompt),
    work.get(ids.work),
    blueprints.get(ids.blueprint),
    weeklyPlans.get(ids.week, new Date('2026-01-01T00:00:00Z')),
  ]);
  assert.deepEqual(prompt?.relatedWikiIds, [ids.wiki]);
  assert.deepEqual(item.rawIds, [ids.raw]);
  assert.ok(JSON.stringify(blueprint).includes(ids.raw) && JSON.stringify(blueprint).includes(ids.wiki));
  assert.ok(JSON.stringify(plan).includes(ids.blueprint) && JSON.stringify(plan).includes(ids.work));
  return { prompt, item, blueprint, plan };
}

test('WK07-A01 v6 upgrade preserves historical bytes, IDs, draft, answer and references without dispatch', async (t) => {
  const { parent, cleanup } = await sandbox(t);
  await seedDataset(parent, seedScale);
  const raws = new RawStore(parent);
  const wiki = new WikiStore(parent, raws);
  const raw = (await raws.get(ids.raw))!;
  const previous = (await wiki.get(ids.wiki))!;
  const human = await wiki.update(ids.wiki, previous.revision, { ...previous, title: 'S14 人工页', body: s14 });
  const assetBytes = Buffer.from([0, 255, 31, 42, 127, 10]);
  const assetPath = 'knowledge/raw/assets/wk07-legacy-original.bin';
  await writeFile(path.join(parent, assetPath), assetBytes);
  const restricted = await seedRestricted(raws, wiki);
  const draftId = randomUUID();
  const now = '2026-12-25T01:00:00.000Z';
  await writeJsonAtomic(path.join(parent, 'drafts', draftId + '.json'), {
    id: draftId,
    revision: 1,
    status: 'pending_confirmation',
    rawId: raw.id,
    rawSha256: raw.bodySha256,
    rawTitle: raw.title,
    rawMeta: { rawId: raw.id, title: raw.title, sourceType: raw.sourceType, sourceName: raw.sourceName },
    jobId: randomUUID(),
    createdAt: now,
    updatedAt: now,
    rulesVersion: 'legacy',
    provider: { name: 'old', model: 'old' },
    document: { title: raw.title, main_topic: '经销商', summary: '历史待审草稿' },
    pages: [],
    warnings: [],
    extraction: { callCount: 1, chunkCount: 1, pagesFound: 0 },
    source: {
      title: raw.title,
      category: 'channel',
      summary: '旧来源摘要',
      body: raw.body,
      knowledge_status: 'ai_organized',
      confidence: 'high',
      source_level: 'A',
      key_takeaways: [],
    },
  });
  const answerId = randomUUID();
  const legacyAnswer = {
    version: 1,
    id: answerId,
    requestId: answerId,
    revision: 1,
    question: '历史问答：渠道补货周期？',
    status: 'completed',
    stage: 'completed',
    createdAt: now,
    updatedAt: now,
    provider: { name: 'old', model: 'old' },
    attempts: 1,
    readWiki: [],
    readRaw: [],
    sections: [{ id: 'section-1', kind: 'inference', text: '历史回答保留。', citationIds: [] }],
    citations: [],
    rawSnapshots: [],
    candidateWikiIds: [],
    usedWikiIds: [],
    usedRawIds: [],
    independentRawIds: [],
    manualWikiIds: [],
    saves: [],
  };
  await writeJsonAtomic(path.join(parent, 'state/knowledge-answers', answerId + '.json'), legacyAnswer);
  await assert.rejects(readdir(path.join(parent, 'state/wiki-auto-blocks')), { code: 'ENOENT' });
  for (const relative of ['state/raw-notes', 'state/raw-ingest-pipeline', 'state/knowledge-conversations'])
    await assert.rejects(readdir(path.join(parent, relative)), { code: 'ENOENT' });
  const v6 = new WikiSearchIndexer(parent);
  await v6.reconcileOnStartup();
  v6.read((db) =>
    db.exec(
      'DROP TABLE raw_vectors; DROP TABLE raw_chunks_vocab; DROP TABLE raw_chunks_fts; DROP TABLE raw_chunks; DROP TABLE raw_docs;' +
        "UPDATE meta SET value='6' WHERE key='schema_version'; DELETE FROM meta WHERE key='defer_vector_backfill';",
    ),
  );
  await v6.close();
  const linksBefore = await moduleReferences(parent);
  const durable = [
    'knowledge/raw/articles/' + raw.id + '.md',
    'knowledge/wiki/' + ids.wiki + '.md',
    assetPath,
    'drafts/' + draftId + '.json',
    'state/knowledge-answers/' + answerId + '.json',
    'prompts/' + ids.prompt + '.json',
    'work-items/' + ids.work + '.json',
    'product-blueprints/' + ids.blueprint + '.json',
    'weekly-plans/' + ids.week + '.json',
  ];
  const fingerprints = await Promise.all(durable.map(async (file) => sha(await readFile(path.join(parent, file)))));
  const models = instrumentModels();
  const upgraded = await boot(parent, models, cleanup);
  assert.equal(
    upgraded.index.read((db) => db.prepare("SELECT value FROM meta WHERE key='schema_version'").pluck().get()),
    '7',
  );
  assert.equal(
    upgraded.index.read((db) => db.prepare('SELECT COUNT(*) FROM raw_docs').pluck().get()),
    2,
  );
  const upgradedRaw = (await upgraded.raws.get(raw.id))!;
  assert.equal(upgradedRaw.id, raw.id);
  assert.equal(sha(upgradedRaw.body), raw.bodySha256);
  assert.equal(sha(await readFile(path.join(parent, assetPath))), sha(assetBytes));
  assert.deepEqual(await upgraded.wiki.get(ids.wiki), human);
  assert.equal((await upgraded.drafts.get(draftId))?.status, 'pending_confirmation');
  assert.deepEqual(await upgraded.answers.read(answerId), legacyAnswer);
  assert.deepEqual(await moduleReferences(parent), linksBefore);
  assert.deepEqual(
    await Promise.all(durable.map(async (file) => sha(await readFile(path.join(parent, file))))),
    fingerprints,
  );
  assert.equal(await checkRestricted(upgraded, restricted), 0);
  assert.deepEqual((await upgraded.recovery.scan()).items, []);
  assert.deepEqual(models.counters, { llm: 0, embedding: 0 });

  // Continue business workflow directly on the SAME upgraded v6 legacy root (WK07-A04 legacy continuity).
  const legacyCustA = await upgraded.raws.create(
    rawData('旧根新增客户A订货', '客户A 金雀旧根续测订货最低 18,600 元。'),
  );
  await writeJsonAtomic(path.join(parent, 'state/knowledge-scope', legacyCustA.id + '.json'), {
    scopeType: 'customer_project',
    entityRef: '客户A',
    confirmed: true,
  });
  const legacyCustB = await upgraded.raws.create(rawData('旧根新增客户B返利', '客户B 青铜鹭旧根续测专属返利 69 万。'));
  await writeJsonAtomic(path.join(parent, 'state/knowledge-scope', legacyCustB.id + '.json'), {
    scopeType: 'customer_project',
    entityRef: '客户B',
    confirmed: true,
  });
  const { conversationId: legacyConvId } = await upgraded.answers.conversations.create({ title: '旧根升级后连续分析' });
  const legT1 = await upgraded.answers.ask({
    requestId: randomUUID(),
    conversationId: legacyConvId,
    question: '客户A 订货和客户B 返利有什么差异？',
    mode: 'kb_first',
    scope: { preset: 'all' },
  });
  assert.ok(['completed', 'partial'].includes(legT1.status));
  const legT2 = await upgraded.answers.ask({
    requestId: randomUUID(),
    conversationId: legacyConvId,
    question: '仅看客户A 订货要求。',
    mode: 'strict_kb',
    scope: { preset: 'custom', entityRefs: ['客户A'] },
  });
  assert.equal(legT2.status, 'completed');
  assert.ok(!JSON.stringify(legT2).includes('青铜鹭') && !JSON.stringify(legT2).includes('69 万'));
  assert.equal(
    (await upgraded.wiki.get(ids.wiki))?.body,
    s14,
    'S14 human body must stay untouched after legacy workflow',
  );
  assert.equal(await checkRestricted(upgraded, restricted), 0);
  const legacyOut = await mkdtemp(path.join(tmpdir(), 'aipm-wk07-legacy-'));
  t.after(() => rm(legacyOut, { recursive: true, force: true }));
  const legacyArchive = path.join(legacyOut, 'wk07-legacy-upgraded.backup.json');
  const legacyRestored = path.join(legacyOut, 'restored');
  await upgraded.close();
  await exportWorkspace(parent, legacyArchive);
  await restoreWorkspace(legacyArchive, legacyRestored);
  const restoreModels = instrumentModels();
  const reopened = await boot(legacyRestored, restoreModels, cleanup);
  assert.equal((await reopened.wiki.get(ids.wiki))?.body, s14);
  assert.equal((await reopened.answers.conversations.read(legacyConvId))?.turns.length, 2);
  assert.equal(await checkRestricted(reopened, restricted), 0);
  assert.deepEqual(restoreModels.counters, { llm: 0, embedding: 0 });
  await reopened.close();
});

function scannedPdf(pageCount: number) {
  const drawing = 'q 80 0 0 80 10 10 cm /Scan Do Q';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' +
      pageCount +
      ' /Kids [' +
      Array.from({ length: pageCount }, (_, i) => i + 5 + ' 0 R').join(' ') +
      '] >>',
    '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\nA\nendstream',
    '<< /Length ' + drawing.length + ' >>\nstream\n' + drawing + '\nendstream',
    ...Array.from(
      { length: pageCount },
      () =>
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /XObject << /Scan 3 0 R >> >> /Contents 4 0 R >>',
    ),
  ];
  let pdf = '%PDF-1.7\n';
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += i + 1 + ' 0 obj\n' + object + '\nendobj\n';
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  const xref = pdf.length;
  return Buffer.from(
    pdf +
      'xref\n0 ' +
      (objects.length + 1) +
      '\n0000000000 65535 f \n' +
      offsets.join('') +
      'trailer\n<< /Root 1 0 R /Size ' +
      (objects.length + 1) +
      ' >>\nstartxref\n' +
      xref +
      '\n%%EOF\n',
  );
}

test('WK07-A04 six-step business trial S01–S15 and WK07-A02 clean restore and index rebuild', async (t) => {
  const { parent, cleanup } = await sandbox(t);
  const root = path.join(parent, 'source');
  const models = instrumentModels();
  const f = await boot(root, models, cleanup);
  const manualOrganize = t.mock.method(f.pipeline, 'retry');
  const manualChunkSelections = t.mock.method(f.pipeline, 'continuePdf');
  const fingerprints = new Map<string, string>();
  const saveRaw = async (title: string, body: string, entity?: string) => {
    const raw = await f.raws.create(rawData(title, body));
    fingerprints.set(raw.id, sha(body));
    if (entity)
      await writeJsonAtomic(path.join(root, 'state/knowledge-scope', raw.id + '.json'), {
        scopeType: 'customer_project',
        entityRef: entity,
        confirmed: true,
      });
    return raw;
  };
  const ingest = async (raw: RawRecord) => {
    await f.pipeline.registerSaved(raw, {});
    return f.pipeline.settle(raw.id);
  };
  const submitted = new Map<string, RawRecord>();
  async function sample(id: string, title: string, body: string, entity?: string) {
    const raw = await saveRaw(title, body, entity);
    submitted.set(id, raw);
    return raw;
  }

  // Step 1: query the just-saved source while the KB still has zero formal pages.
  const { policy } = await f.auto.policy.view();
  await f.auto.policy.update(policy.revision, 'auto_wiki', true);
  const dealerRaw = await sample('S02', '经销商经营模式', s02);
  assert.deepEqual(await f.wiki.allRecords(), []);
  const first = await ask(f.answers, orderQuestion, { mode: 'strict_kb' });
  assert.equal(first.status, 'completed', JSON.stringify(first.error));
  assert.deepEqual(models.requests.at(-1)?.wiki, []);
  assert.ok(first.citations.some(({ recordId, quote }) => recordId === dealerRaw.id && quote.includes('18,600 元')));
  assert.ok(first.sections.some(({ text }) => text.includes('18,600 元')));

  // Step 2: run the same ingest entry point used by imports.
  const human = await f.wiki.create(pageInput('冷柜陈列规范', s14, []));
  const humanFile = 'knowledge/wiki/' + human.id + '.md';
  const restricted = await seedRestricted(f.raws, f.wiki);
  submitted.set('S15', restricted.raw);
  const change = { changeId: 'one', dependsOn: [], factIndexes: [0] };
  const create = (title: string, extra: object = {}) => ({
    ...change,
    action: 'create',
    title,
    type: 'concept',
    category: 'channel',
    organized: title,
    ...extra,
  });
  let dealerId: string;
  let metricId: string;
  models.plan(({ title }) => {
    if (title === '经销商经营模式') return [create('经销商', { type: 'entity' })];
    if (title === '经销商库存管理')
      return [{ ...change, action: 'update', targetWikiId: dealerId, sectionKey: '库存管理' }];
    if (title === '经销商数字化转型')
      return [{ ...change, action: 'update', targetWikiId: dealerId, sectionKey: '数字化转型' }];
    if (title === '门店口径动销率')
      return [
        create('动销率', {
          type: 'metric',
          sectionKey: '门店口径',
          metricFields: { 分母: '门店总数' },
        }),
      ];
    if (title === 'SKU 口径动销率')
      return [
        {
          ...change,
          action: 'update',
          targetWikiId: metricId,
          sectionKey: 'SKU 口径',
          metricFields: { 分母: 'SKU 总数' },
        },
      ];
    if (title === '冷柜陈列规范')
      return [{ ...change, action: 'update', targetWikiId: human.id, sectionKey: '新规范' }];
    if (title === '扫描手册') return [];
    assert.ok(title);
    return [create(title)];
  });
  const inputs = [
    ['S03', '经销商库存管理', '经销商的安全库存覆盖 14 天，超过 90 天核查临期，月退换货比例按 3% 观察。'],
    ['S04', '经销商数字化转型', '经销商数字化采用 DMS、移动开单与一物一码。'],
    ['S05', '门店口径动销率', '门店口径的分母为门店总数。'],
    ['S06', 'SKU 口径动销率', 'SKU 口径的分母为 SKU 总数。'],
    ['S07', '客户 A 金雀订货', '客户 A 金雀订货：冷柜铺货起订金额为 1,800 元。', '客户 A'],
    ['S08', '客户 B 青铜鹭返利', '客户 B ' + bMarker + '，返利 69 万。', '客户 B'],
    ['S09', 'DMS 覆盖', 'DMS 覆盖从门店基础资料核对开始。'],
    [
      'S10',
      '返利结算手册',
      Array.from(
        { length: 480 },
        (_, i) =>
          '第 ' +
          (i + 1) +
          ' 项。返利结算归集异地门店差异，分批核对交易台账、采购批次、发票补登、到货签收、促销活动与仓内货龄，完成业务主管复核后再归档提交。',
      ).join('\n'),
    ],
    ['S11', 'AI 门店核查', 'AI 门店核查可在每周巡店记录中标记补货差异。'],
  ];
  const s01 = await ingest(await sample('S01', '冷柜陈列规范', '冷柜陈列规范：每周核查冷柜温区。'));
  assert.equal(s01.noteStatus, 'ready');
  const dealerForWiki = dealerRaw;
  const dealerStatus = await ingest(dealerForWiki);
  assert.equal(dealerStatus.wikiMaintenanceStatus, 'ready', JSON.stringify(dealerStatus.wikiMaintenanceOutcome));
  dealerId = dealerStatus.wikiMaintenanceOutcome!.targetPages[0].id;
  for (const [id, title, body, entity] of inputs) {
    const status = await ingest(await sample(id, title, body, entity));
    assert.equal(status.noteStatus, 'ready', id + ' ' + JSON.stringify(status.error));
    assert.equal(status.wikiMaintenanceStatus, 'ready', id + ' ' + JSON.stringify(status.wikiMaintenanceOutcome));
    if (id === 'S05') metricId = status.wikiMaintenanceOutcome!.targetPages[0].id;
    if (id === 'S10') {
      assert.ok(body.length > 30_000);
      assert.ok(status.segments && status.segments.total > 1);
      assert.equal(status.segments.completed, status.segments.total);
      assert.deepEqual(status.segments.missingRanges, []);
    }
  }
  const bytes = scannedPdf(12);
  const asset = await f.assets.store(bytes, { fileName: 'S12.pdf', format: 'pdf', declaredExtension: '.pdf' });
  const parsed = await extractBody(bytes, 'pdf', { allowPdfWithoutText: true });
  const scan = await f.raws.create({
    ...rawData('扫描手册', parsed.body),
    pdf: parsed.pdf,
    assetId: asset.id,
    assetFormat: 'pdf',
    assetSha256: asset.sha256,
    assetByteSize: asset.byteSize,
    assetFileName: asset.fileName,
    extractionParser: parsed.parser,
    extractionNote: parsed.note,
  });
  await f.assets.markParsed(asset.id, { rawId: scan.id, parser: parsed.parser, extractionNote: parsed.note });
  submitted.set('S12', scan);
  fingerprints.set(scan.id, sha(parsed.body));
  const scanned = await ingest(scan);
  assert.equal(scanned.noteStatus, 'partial', JSON.stringify(scanned.error));
  assert.equal(scanned.pdfScan?.autoCap, 10);
  assert.deepEqual(scanned.pdfScan?.unprocessedPages, [11, 12]);
  assert.deepEqual(
    models.requests.filter(({ stage }) => stage === 'pdf_page_understanding').map(({ page }) => page),
    Array.from({ length: 10 }, (_, i) => i + 1),
  );
  const preDuplicate = await f.wiki.allRecords();
  const callsBeforeDuplicate = models.counters.llm;
  const duplicate = await ingest(await sample('S13', dealerRaw.title, dealerRaw.body));
  assert.equal(duplicate.wikiMaintenanceOutcome?.action, 'noop');
  assert.equal(models.counters.llm, callsBeforeDuplicate);
  assert.deepEqual(await f.wiki.allRecords(), preDuplicate);
  assert.deepEqual(
    [...submitted.keys(), 'S14'].sort(),
    Array.from({ length: 15 }, (_, i) => 'S' + String(i + 1).padStart(2, '0')),
  );
  const pendingDrafts = (await f.drafts.list()).filter(({ status }) => status === 'pending_confirmation');
  const home = await homeActions({
    root,
    raws: f.raws,
    wiki: f.wiki,
    runner: { recoveryJobs: () => [] } as unknown as ExtractionRunner,
  });
  const homeReviewTodos = home.items.filter(({ kind }) => kind === 'draft' || kind === 'raw-task').length;

  // Step 3: read formal results and pin the business topic independently of page content.
  const dealer = (await f.wiki.get(dealerId))!;
  const metric = (await f.wiki.get(metricId!))!;
  assert.equal(dealer.title, '经销商');
  assert.deepEqual(
    dealer.sources,
    ['S02', 'S03', 'S04'].map((id) => submitted.get(id)!.id),
  );
  assert.match(dealer.body, /18,600 元/);
  assert.match(dealer.body, /安全库存覆盖 14 天/);
  assert.match(dealer.body, /移动开单与一物一码/);
  assert.match(metric.body, /门店口径[\s\S]+分母：门店总数/u);
  assert.match(metric.body, /SKU 口径[\s\S]+分母：SKU 总数/u);
  assert.equal(parseAutoBlocks(metric.body)?.size, 2);
  await f.map.movePagePlacement(dealer.id, { baseRevision: dealer.revision, subtopic: '区域经销' });
  const linked = await f.wiki.create(pageInput('渠道资料索引', '业务回查入口 [[经销商]]。', [dealerForWiki.id]));
  const expectedMap = await f.map.pageDetail(dealer.id);
  assert.equal(expectedMap.subtopic, '区域经销');
  assert.ok(expectedMap.backlinks.some(({ id }) => id === linked.id));

  // Step 4: conversation history, narrow to one customer, then preview and confirm D5.
  const { conversationId } = await f.answers.conversations.create({});
  const turns = [];
  for (const question of ['客户 A 金雀订货', 'DMS 覆盖', '客户 B 青铜鹭返利', '哪些适合 AI 门店核查？']) {
    const answer = await ask(f.answers, question, { conversationId, mode: 'kb_first' });
    assert.equal(
      answer.status,
      'completed',
      JSON.stringify({ question, error: answer.error, call: models.requests.at(-1) }).slice(0, 2400),
    );
    turns.push(answer);
  }
  assert.ok(turns[3].historyContextSummary?.includedTurnIds.includes(turns[2].id));
  const narrow = await ask(f.answers, '客户 A 金雀订货，哪些适合 AI？', {
    conversationId,
    mode: 'kb_first',
    scope: { entityRefs: ['客户 A'] },
  });
  assert.equal(narrow.status, 'completed', JSON.stringify(narrow.error));
  assert.ok(narrow.historyContextSummary?.filteredTurnIds.includes(turns[2].id));
  const customerA = submitted.get('S07')!;
  const customerB = submitted.get('S08')!;
  const serialized = JSON.stringify([
    models.requests.at(-1),
    narrow.readRaw,
    narrow.readWiki,
    narrow.sections,
    narrow.citations,
  ]);
  assert.doesNotMatch(serialized, /青铜鹭|客户\s*B/u);
  assert.ok(!serialized.includes(customerB.id));
  assert.ok(narrow.citations.some(({ rawIds }) => rawIds.includes(customerA.id)));
  assert.ok(narrow.citations.every(({ rawIds }) => rawIds.every((id) => id === customerA.id)));
  const save = { key: 'wk07-save-customer-a', title: '客户 A 订货分析回存', resultRevision: narrow.revision };
  const preview = await f.answers.saveKnowledge(narrow.id, save, false);
  assert.ok('knowledge_status' in preview);
  assert.equal(preview.action, 'create');
  assert.equal(preview.knowledge_status, 'inferred');
  const confirmedInput = { ...save, previewDigest: preview.previewDigest };
  const saved = await f.answers.saveKnowledge(narrow.id, confirmedInput, true);
  const repeated = await f.answers.saveKnowledge(narrow.id, confirmedInput, true);
  assert.ok('reused' in saved && 'reused' in repeated);
  assert.equal(saved.wikiId, repeated.wikiId);
  assert.equal(saved.wikiRevision, repeated.wikiRevision);
  assert.equal(repeated.reused, true);
  const savedPage = (await f.wiki.get(saved.wikiId!))!;
  assert.equal(savedPage.knowledge_status, 'inferred');
  assert.deepEqual(savedPage.sources, [customerA.id]);
  assert.equal(savedPage.answerDerivations?.[0]?.answerId, narrow.id);
  assert.equal(savedPage.answerDerivations?.[0]?.containsInference, true);

  // Step 5: unavailable provider, unchanged formal results on restart and S15 fail-closed.
  models.available(false);
  const paused = await saveRaw('待续整理', '故障用例：保留未完成的整理检查点。');
  const missingModel = await ingest(paused);
  assert.equal(missingModel.noteStatus, 'skipped_no_model');
  assert.equal(missingModel.indexStatus.ftsStatus, 'ready');
  assert.ok((await f.index.rawIndex!.retrieve('故障用例')).hits.some(({ recordId }) => recordId === paused.id));
  await assert.rejects(ask(f.answers, '故障用例'), { code: 'LLM_NOT_CONFIGURED' });
  const callsBeforeRestart = { ...models.counters };
  const pagesBeforeRestart = await f.wiki.allRecords();
  await f.close();
  models.available(true);
  const restart = await boot(root, models, cleanup);
  assert.deepEqual(await restart.wiki.allRecords(), pagesBeforeRestart);
  assert.equal((await restart.pipeline.status(paused.id)).noteStatus, 'skipped_no_model');
  const restrictedLeaks = await checkRestricted(restart, restricted);
  const rawBodyRewrites = (
    await Promise.all([...fingerprints].map(async ([id, hash]) => sha((await restart.raws.get(id))!.body) !== hash))
  ).filter(Boolean).length;
  const humanAfter = (await restart.wiki.get(human.id))!;
  const humanParagraphOverwrites = Number(!humanAfter.body.startsWith(human.body));
  assert.deepEqual(models.counters, callsBeforeRestart);
  assert.equal(s01.wikiMaintenanceOutcome?.action, 'update');
  const totals = {
    manualOrganize: manualOrganize.mock.callCount(),
    manualChunkSelections: manualChunkSelections.mock.callCount(),
    forcedApprovals: pendingDrafts.length,
    homeReviewTodos,
    rawBodyRewrites,
    restrictedLeaks,
    duplicateFormalCommits:
      (await restart.wiki.allRecords()).filter(({ title }) => title === '经销商').length -
      1 +
      (await restart.wiki.allRecords()).filter(({ title }) => title === savedPage.title).length -
      1,
    humanParagraphOverwrites,
  };
  assert.ok(
    Object.values(totals).every((value) => value === 0),
    JSON.stringify(totals),
  );
  t.diagnostic(
    JSON.stringify({
      gate: 'WK07-A04',
      ...totals,
      longChars: submitted.get('S10')!.body.length,
      scannedPages: scanned.pdfScan?.recognizedPages.length,
      conversationTurns: turns.length + 1,
    }),
  );

  // Step 6: archive real V2 state, including the disk shape of a queued task after interruption.
  await restart.close();
  const external = path.join(parent, 'linked-modules');
  await seedDataset(external, seedScale);
  for (const directory of [
    'knowledge/raw/articles',
    'knowledge/raw/reports',
    'knowledge/wiki',
    'meetings',
    'prompts',
    'work-items',
    'product-blueprints',
    'weekly-plans',
  ]) {
    await cp(path.join(external, directory), path.join(root, directory), { recursive: true, force: false });
  }
  const refsBeforeRestore = await moduleReferences(root);
  const checkpointFile = 'state/raw-ingest-pipeline/' + paused.id + '.json';
  const checkpoint = await readJson(path.join(root, checkpointFile));
  assert.ok(isRawPipelineState(checkpoint, paused.id));
  checkpoint.noteStatus = 'queued';
  await writeJsonAtomic(path.join(root, checkpointFile), checkpoint);
  const strays = [
    'state/raw-ingest-pipeline/interrupted.tmp',
    'state/knowledge-conversations/interrupted.tmp',
    'state/.wiki-taxonomy.json.wk07.tmp',
  ];
  for (const file of strays) await writeFile(path.join(root, file), 'interrupted write');
  const archive = path.join(parent, 'backup.json');
  const target = path.join(parent, 'restore');
  const exported = await exportWorkspace(root, archive);
  const contents = (await readJson(archive)).files as Array<{ path: string; sha256: string; base64: string }>;
  const byPath = new Map(contents.map((file) => [file.path, file]));
  for (const relative of [
    'knowledge/raw/assets/' + asset.storedFile,
    humanFile,
    'knowledge/wiki/' + dealer.id + '.md',
    'knowledge/wiki/' + metric.id + '.md',
    'knowledge/wiki/' + restricted.derived.id + '.md',
    'state/raw-notes/' + dealerForWiki.id + '.json',
    checkpointFile,
    'state/wiki-auto-policy/policy.json',
    'state/wiki-auto-blocks/' + dealer.id + '.json',
    'state/knowledge-conversations/' + conversationId + '.json',
    'state/wiki-taxonomy.json',
    'state/knowledge-scope/' + customerA.id + '.json',
  ])
    assert.ok(byPath.has(relative), relative);
  assert.ok(contents.some((file) => file.path.startsWith('state/wiki-auto-commits/')));
  assert.ok(contents.every((file) => !file.path.endsWith('.tmp') && !file.path.includes('search-index.sqlite')));
  assert.equal(contents.length, exported.files);
  await restoreWorkspace(archive, target);
  for (const file of contents) {
    assert.equal(sha(Buffer.from(file.base64, 'base64')), file.sha256, file.path);
    assert.equal(sha(await readFile(path.join(root, file.path))), file.sha256, file.path);
    const restored = await readFile(path.join(target, file.path));
    if (file.path === checkpointFile) {
      assert.deepEqual(JSON.parse(restored.toString('utf8')), {
        ...checkpoint,
        noteStatus: 'failed',
        failedStage: 'note',
        error: { code: 'RAW_PIPELINE_RESTORED', message: '备份中的整理未完成，请手动继续。' },
      });
    } else assert.equal(sha(restored), file.sha256, file.path);
  }
  for (const file of strays) await assert.rejects(readFile(path.join(target, file)), { code: 'ENOENT' });
  const restoreModels = instrumentModels();
  const restored = await boot(target, restoreModels, cleanup);
  const recovery = await restored.recovery.scan();
  assert.deepEqual(recovery.items, []);
  assert.equal(recovery.overflow, false);
  assert.deepEqual(restoreModels.counters, { llm: 0, embedding: 0 });
  assert.equal((await restored.pipeline.settle(paused.id)).error?.code, 'RAW_PIPELINE_RESTORED');
  assert.deepEqual(await restored.wiki.get(human.id), humanAfter);
  assert.deepEqual(await restored.wiki.get(metric.id), metric);
  assert.deepEqual(await restored.wiki.get(savedPage.id), savedPage);
  assert.deepEqual(await moduleReferences(target), refsBeforeRestore);
  assert.equal(sha(await readFile(path.join(target, 'knowledge/raw/assets', asset.storedFile))), sha(bytes));
  assert.ok((await restored.pipeline.note(dealerForWiki.id)).note?.facts.some(({ quote }) => quote.includes(s02)));
  assert.deepEqual((await restored.answers.read(narrow.id))?.scope, narrow.scope);
  const restoredConversation = await restored.answers.conversationDetail(conversationId);
  assert.equal(restoredConversation.conversation.turns.length, 5);
  assert.deepEqual(restoredConversation.unavailableTurns, {});
  assert.equal(await checkRestricted(restored, restricted), 0);
  assert.deepEqual(await restored.map.pageDetail(dealer.id), expectedMap);
  const basis = async (instance: typeof f) => {
    const result = await ask(instance.answers, orderQuestion, { mode: 'strict_kb' });
    assert.equal(result.status, 'completed', JSON.stringify(result.error));
    assert.ok(result.readRaw.some(({ rawId, quote }) => rawId === dealerForWiki.id && quote.includes(s02)));
    assert.ok(result.candidateWikiIds.includes(dealer.id));
    assert.ok(result.citations.some(({ quote }) => quote.includes('18,600 元')));
    return {
      raw: result.readRaw.map(({ rawId, quote }) => [rawId, quote]),
      wiki: result.candidateWikiIds,
      backlinks: (await instance.map.pageDetail(dealer.id)).backlinks,
    };
  };
  const beforeRebuild = await basis(restored);
  await restored.close();
  for (const suffix of ['', '-wal', '-shm', '-journal'])
    await rm(path.join(target, 'state/search-index.sqlite' + suffix), { force: true });
  const rebuildCalls = { ...restoreModels.counters };
  const rebuilt = await boot(target, restoreModels, cleanup);
  assert.deepEqual(restoreModels.counters, rebuildCalls);
  assert.deepEqual(await basis(rebuilt), beforeRebuild);
  assert.equal(
    rebuilt.index.read((db) => db.prepare('SELECT COUNT(*) FROM raw_vectors').pluck().get()),
    0,
  );
  assert.equal((await rebuilt.index.rawIndex!.status(dealerForWiki.id))?.vectorStatus, 'not_authorized');
  assert.deepEqual(
    await readdir(path.join(target, 'state/raw-vector-permissions')).catch((error: NodeJS.ErrnoException) =>
      error.code === 'ENOENT' ? [] : Promise.reject(error),
    ),
    [],
  );
  assert.deepEqual(restoreModels.counters, { llm: 2, embedding: 0 });
  t.diagnostic(
    JSON.stringify({
      gate: 'WK07-A02',
      archiveFiles: exported.files,
      archiveBytes: exported.bytes,
      paused: 1,
      excludedTemporaries: strays.length,
      recoveryIssues: recovery.items.length,
      automaticModelCalls: 0,
      explicitQaCalls: restoreModels.counters.llm,
    }),
  );
});

async function isolatedModel(cleanup: Array<() => Promise<unknown>>) {
  const calls = { llm: 0, embedding: 0 };
  const server = createServer((req, res) => {
    if (req.url?.endsWith('/embeddings')) calls.embedding++;
    else calls.llm++;
    req.resume();
    res
      .writeHead(503, { 'Content-Type': 'application/json' })
      .end('{"error":{"message":"Unexpected WK07 read-time model dispatch"}}');
  }).listen(0, '127.0.0.1');
  cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, 'listening');
  return { calls, url: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1' };
}

async function product(
  root: string,
  engine: 'sqlite_fts' | 'legacy_scan',
  modelUrl: string,
  cleanup: Array<() => Promise<unknown>>,
) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(FMCG_|EMBEDDING_|SEARCH_)/iu.test(key)),
  );
  const child = fork('server/index.ts', [], {
    silent: true,
    env: {
      ...env,
      FMCG_DATA_DIR: root,
      FMCG_PORT: '0',
      FMCG_LLM_CONFIG_FILE: path.join(root, 'absent.env'),
      SEARCH_ENGINE: engine,
      FMCG_LLM_BASE_URL: modelUrl,
      FMCG_LLM_MODEL: 'wk07-read-probe',
      FMCG_LLM_API_KEY: 'wk07-fixture-only',
      EMBEDDING_BASE_URL: modelUrl,
      EMBEDDING_MODEL: 'wk07-read-probe',
      EMBEDDING_API_KEY: 'wk07-fixture-only',
      EMBEDDING_DIMENSIONS: '2',
    },
    execArgv: ['--import', 'tsx', '--import', new URL('../scripts/core02-edge-port.mjs', import.meta.url).href],
  });
  let stderr = '';
  child.stderr?.on('data', (chunk) => {
    stderr += String(chunk);
  });
  child.stdout?.resume();
  const exit = once(child, 'exit');
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exit;
  };
  cleanup.push(close);
  const [{ port }] = await Promise.race([
    once(child, 'message'),
    exit.then(() => {
      throw Error('WK07 Express process exited: ' + stderr);
    }),
  ]);
  return { base: 'http://127.0.0.1:' + port, close };
}

async function get(base: string, route: string) {
  const response = await fetch(base + route, { signal: AbortSignal.timeout(15_000) });
  const text = await response.text();
  assert.equal(response.status, 200, route + ' ' + text.slice(0, 600));
  return { text, body: JSON.parse(text) };
}

test('WK07-A03 real Express module routes, seven search categories and idempotent PIPE01 news promotion', async (t) => {
  const { parent: root, cleanup } = await sandbox(t);
  await seedDataset(root, seedScale);
  const raws = new RawStore(root);
  const wiki = new WikiStore(root, raws);
  const restricted = await seedRestricted(raws, wiki);
  const models = instrumentModels();
  const fixture = await boot(root, models, cleanup);
  const { conversationId } = await fixture.answers.conversations.create({ title: 'WK07 渠道问答' });
  await fixture.close();
  const workFile = path.join(root, 'work-items', ids.work + '.json');
  await writeJsonAtomic(workFile, { ...(await readJson(workFile)), status: 'triage' });
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const time = date + 'T00:00:00.000Z';
  const newsId = 'wk07-single-promotion';
  const edition: NewsEdition = {
    schemaVersion: 1,
    date,
    updatedAt: time,
    sections: {
      fmcg: {
        status: 'ready',
        attempt: 1,
        startedAt: time,
        sources: [],
        items: [
          {
            id: newsId,
            title: 'WK07 资讯入库',
            sourceId: 'wk07-fixture',
            sourceName: '合成资讯',
            url: 'https://wk07.example.test/local-news',
            publishedAt: date,
            fetchedAt: time,
            excerpt: '测试渠道试点新增三家门店，按日补货。',
            evidenceKind: 'article_excerpt',
          },
        ],
      },
    },
  };
  await writeJsonAtomic(path.join(root, 'state/news', date + '.json'), edition);
  const sentinel = await isolatedModel(cleanup);
  const app = await product(root, 'sqlite_fts', sentinel.url, cleanup);
  const search = await get(app.base, '/api/workspace/search-summary');
  const searchRows = search.body as Array<{ kind: string; id: string }>;
  const reference = {
    raw: ids.raw,
    wiki: ids.wiki,
    work: ids.work,
    blueprint: ids.blueprint,
    prompt: ids.prompt,
    week: ids.week,
  };
  const meeting = searchRows.find(({ kind }) => kind === 'meeting');
  assert.ok(meeting);
  assert.deepEqual(new Set(searchRows.map(({ kind }) => kind)), new Set([...Object.keys(reference), 'meeting']));
  for (const [kind, id] of Object.entries(reference))
    assert.ok(
      searchRows.some((row) => row.kind === kind && row.id === id),
      kind,
    );
  const refs = Object.entries({ ...reference, meeting: meeting.id }).map(
    ([kind, id]) => (kind === 'week' ? 'weekly-plan' : kind) + ':' + id,
  );
  refs.push('raw:' + restricted.raw.id, 'wiki:' + restricted.derived.id);
  const routes = [
    ['/api/home/today', ids.work],
    ['/api/home/recent?refs=' + encodeURIComponent(refs.join(',')), ids.wiki],
    ['/api/raw?summary=true', ids.raw],
    ['/api/wiki?summary=true&limit=4', ids.wiki],
    ['/api/wiki/map', ids.wiki],
    ['/api/knowledge/conversations', conversationId],
    ['/api/prompts', ids.prompt],
    ['/api/work-items', ids.work],
    ['/api/product-blueprints', ids.blueprint],
    ['/api/meetings', meeting.id],
    ['/api/news/today', newsId],
  ];
  const pages = await Promise.all(
    routes.map(async ([route, id]) => {
      const result = await get(app.base, route);
      assert.ok(result.text.includes(id), route);
      return result;
    }),
  );
  assert.deepEqual(
    new Set(pages[1].body.items.map(({ id }: { id: string }) => id)),
    new Set([...Object.values(reference), meeting.id]),
  );
  for (const result of [search, ...pages])
    for (const marker of [s15, restricted.raw.id, restricted.direct.id, restricted.derived.id])
      assert.ok(!result.text.includes(marker), marker);
  assert.deepEqual(sentinel.calls, { llm: 0, embedding: 0 });
  await app.close();

  // Mount the production PIPE01 / news routers with only the article acquisition replaced.
  const pipeModels = instrumentModels();
  const f = await boot(root, pipeModels, cleanup);
  const register = t.mock.method(f.pipeline, 'register');
  const states = new RawStateStore(root);
  await states.initialize();
  const clock = () => new Date(time);
  const scheduler = new AutomationScheduler({
    root,
    tasks: [],
    authorizedTypes: [organizeType],
    clock: () => clock().getTime(),
    instance: { pid: process.pid, port: 0, mode: 'development', startedAt: time, hostname: 'wk07-fixture' },
  });
  cleanup.push(() => scheduler.stop());
  await scheduler.initialize();
  const news = new NewsService({
    root,
    clock,
    rawStore: f.raws,
    rawSave: newsRawFixture,
    aiEnabled: false,
    providerFactory: async () => pipeModels.provider(),
    readSources: async () => ({ items: [], sources: [] }),
  });
  const rejectLegacy = () => assert.fail('PIPE01 launched legacy draft extraction');
  const pipe = new NewsPipeline({
    root,
    clock,
    news,
    wiki: f.wiki,
    states,
    scheduler,
    ingest: f.pipeline,
    withProvider: (work) => work(),
    runner: { start: rejectLegacy, readJob: rejectLegacy, waitForSettlement: rejectLegacy },
  });
  await pipe.initialize();
  const [candidate] = await pipe.stageEdition(edition);
  assert.ok(candidate);
  assert.equal(register.mock.callCount(), 0);
  const api = express();
  registerAutomationRoutes(api, scheduler, pipe);
  registerNewsRoutes(api, news);
  const server = api.listen(0, '127.0.0.1');
  cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const {
    body: { writeToken },
  } = await get(base, '/api/automation/status');
  const requestId = randomUUID();
  const confirm = async (key: string) => {
    const response = await fetch(base + '/api/automation/candidates/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-fmcg-automation-token': writeToken },
      body: JSON.stringify({ requestId: key, candidateIds: [candidate.id], organize: true, mode: 'standard' }),
    });
    assert.equal(response.status, 202, (await response.text()).slice(0, 600));
  };
  await Promise.all([confirm(requestId), confirm(requestId)]);
  let row: Awaited<ReturnType<typeof pipe.list>>['items'][number] | undefined;
  for (let attempt = 0; attempt < 100; attempt++) {
    await pipe.tick();
    [row] = (await pipe.list(date)).items;
    if (row.execution?.phase === 'saved') break;
    assert.notEqual(row.execution?.phase, 'organize_failed', JSON.stringify(row.execution));
    await delay(25);
  }
  assert.equal(row?.execution?.phase, 'saved');
  const promotedId = row!.execution!.rawId!;
  await confirm(randomUUID());
  await pipe.tick();
  assert.equal((await pipe.list(date)).items[0].execution?.runId, row!.execution!.runId);
  assert.equal(register.mock.callCount(), 1);
  assert.equal(register.mock.calls[0].arguments[0], promotedId);
  assert.equal(pipeModels.requests.filter(({ stage }) => stage === 'raw_note_segment').length, 1);
  assert.equal((await f.pipeline.status(promotedId)).noteStatus, 'ready');
  assert.deepEqual(
    (await f.raws.list()).filter(({ url }) => url === edition.sections.fmcg!.items[0].url).map(({ id }) => id),
    [promotedId],
  );
  t.diagnostic(
    JSON.stringify({
      gate: 'WK07-A03',
      reads: routes.length + 1,
      searchCategories: 7,
      restrictedLeaks: 0,
      newsRegistrations: register.mock.callCount(),
      newsNoteCalls: pipeModels.counters.llm,
    }),
  );
});

test('WK07-A05 paired same-machine benchmark: 100 Raw, 200 Wiki, 30 hot HTTP queries per engine', async (t) => {
  const { parent, cleanup } = await sandbox(t);
  const original = path.join(parent, 'dataset');
  const scale = { ...SCALES[0], raws: 100, wikis: 200 };
  await seedDataset(original, scale);
  const probes = await isolatedModel(cleanup);
  const models = instrumentModels();
  const payloads = {
    wikiPreview: '/api/wiki?summary=true&limit=4',
    rawSummary: '/api/raw?summary=true',
    homeToday: '/api/home/today',
    map: '/api/wiki/map',
  };
  const observations = [];
  for (const engine of ['sqlite_fts', 'legacy_scan'] as const) {
    const root = path.join(parent, engine);
    await cp(original, root, { recursive: true });
    const raws = new RawStore(root);
    const wiki = new WikiStore(root, raws);
    const index = new WikiSearchIndexer(
      root,
      {
        provider: async () => models.embedding,
        authorize: (page) => assertWikiSourcesAllowed(wiki, raws, page),
      },
      raws,
      engine === 'legacy_scan',
    );
    cleanup.push(() => index.close());
    const started = performance.now();
    assert.equal(await index.reconcileOnStartup(), true);
    const firstLocalIndexMs = +(performance.now() - started).toFixed(2);
    const wikiIndexed = index.read((db) => db.prepare('SELECT COUNT(*) FROM pages').pluck().get());
    const rawIndexed = index.read((db) => db.prepare('SELECT COUNT(*) FROM raw_docs').pluck().get());
    assert.equal(wikiIndexed, engine === 'sqlite_fts' ? scale.wikis : 0);
    assert.equal(rawIndexed, scale.raws);
    await index.close();
    const app = await product(root, engine, probes.url, cleanup);
    const query = async (i: number) => {
      const q = encodeURIComponent('快消渠道主题 ' + i);
      const result = await get(app.base, '/api/wiki?summary=true&q=' + q);
      assert.ok(result.body.items.some(({ title }: { title: string }) => title === '快消渠道主题 ' + i));
      return result;
    };
    for (let i = 150; i < 155; i++) await query(i);
    const hot: number[] = [];
    for (let i = 150; i < 180; i++) {
      const begin = performance.now();
      await query(i);
      hot.push(performance.now() - begin);
    }
    hot.sort((a, b) => a - b);
    const percentile = (p: number) => +hot[Math.ceil(hot.length * p) - 1].toFixed(2);
    const sizes: Record<string, number> = {};
    for (const [label, route] of Object.entries(payloads)) {
      const result = await get(app.base, route);
      assert.doesNotMatch(result.text, /"body"\s*:|终端动销与门店执行核对台账显示|门店货架动销率同比提升18%/u, route);
      sizes[label] = Buffer.byteLength(result.text);
      if (label === 'wikiPreview') assert.equal(result.body.items.length, 4);
      if (label === 'rawSummary') assert.equal(result.body.items.length, scale.raws);
    }
    assert.ok(sizes.wikiPreview <= 32 * 1024 && sizes.homeToday <= 32 * 1024, JSON.stringify(sizes));
    assert.deepEqual(probes.calls, { llm: 0, embedding: 0 });
    assert.deepEqual(models.counters, { llm: 0, embedding: 0 });
    observations.push({
      engine,
      firstLocalIndexMs,
      rawIndexed,
      wikiIndexed,
      hotQueries: hot.length,
      hotP50Ms: percentile(0.5),
      hotP95Ms: percentile(0.95),
      payloadBytes: sizes,
      modelCalls: { ...probes.calls },
    });
    await app.close();
  }
  assert.deepEqual(observations[0].payloadBytes, observations[1].payloadBytes);
  t.diagnostic(JSON.stringify({ gate: 'WK07-A05', rawRecords: scale.raws, wikiRecords: scale.wikis, observations }));
});
