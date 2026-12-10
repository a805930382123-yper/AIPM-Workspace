import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import cases from '../evals/fixtures/core02-heldout.json' with { type: 'json' };
import { WikiSearchIndexer } from '../services/search/indexer.ts';
import { rankWikiChunks } from '../services/search/fts-retriever.ts';
import { WikiStore, type WikiRecord } from '../services/wiki/store.ts';
import { RawStore } from '../services/raw/store.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'core02-heldout-'));
for (const key of Object.keys(process.env)) if (/^(FMCG_LLM_|EMBEDDING_)/.test(key)) delete process.env[key];
process.env.FMCG_DATA_DIR = root;
process.env.FMCG_LLM_CONFIG_FILE = path.join(root, 'absent.env');
const index = new WikiSearchIndexer(root);
try {
  const wiki = new WikiStore(root, new RawStore(root));
  const dir = path.join(root, 'knowledge/wiki');
  await mkdir(dir, { recursive: true });
  for (const [i, [, title, body]] of cases.entries()) {
    if (!title || !body) continue;
    const page: WikiRecord = {
      id: 'ac020000-0000-4000-8000-' + String(i).padStart(12, '0'),
      title,
      body,
      type: 'concept',
      domain: 'fmcg',
      category: 'channel',
      sources: [],
      tags: [],
      aliases: [],
      revision: 1,
      knowledge_status: 'verified',
      confidence: 'high',
      source_level: 'D',
      review_status: 'unreviewed',
      created: '2026-12-10',
      updated: '2026-12-10',
    };
    await writeFile(path.join(dir, page.id + '.md'), wiki.pageContent(page));
  }
  await index.rebuildAll();
  let pass = 0;
  for (const [question, title, body] of cases) {
    assert.ok(question);
    const start = performance.now();
    const hits = rankWikiChunks(index, [{ title: question, content: question, tags: [] }], {});
    const ok = body ? hits[0]?.chunk.pageTitle === title && hits[0].chunk.rawText.includes(body) : !hits.length;
    console.log(JSON.stringify({ question, ok, firstMs: performance.now() - start }));
    pass += Number(ok);
  }
  console.log(pass + '/' + cases.length);
  if (pass !== cases.length) process.exitCode = 1;
} finally {
  await index.close();
  await rm(root, { recursive: true, force: true });
}
