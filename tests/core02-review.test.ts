import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RawStore } from '../services/raw/store.ts';
import { WikiStore } from '../services/wiki/store.ts';
import { wikiReviewQueue } from '../services/wiki/review-service.ts';
import { wikiReviewDate } from '../services/wiki/freshness.ts';
import { WikiSearchIndexer } from '../services/search/indexer.ts';

test('review metadata and file scan produce identical serialized queues for every view', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'aipm-core02-review-'));
  for (const k of Object.keys(process.env)) if (/^(FMCG_LLM_|EMBEDDING_)/.test(k)) delete process.env[k];
  process.env.FMCG_DATA_DIR = root;
  process.env.FMCG_LLM_CONFIG_FILE = path.join(root, 'absent');
  process.env.SEARCH_ENGINE = 'sqlite_fts';
  const raws = new RawStore(root);
  await raws.initialize();
  const index = new WikiSearchIndexer(root),
    wiki = new WikiStore(root, raws, undefined, index);
  const scan = new WikiStore(root, raws);
  t.after(async () => {
    await index.close();
    await rm(root, { recursive: true, force: true });
  });
  await wiki.initialize();
  const raw = await raws.create({
    title: 'source',
    sourceName: 'fixture',
    sourceType: 'note',
    tags: [],
    body: 'source evidence',
  });
  const ids = Array.from({ length: 8 }, (_, i) => '00000000-0000-4000-8000-00000000000' + i);
  for (const [i, id] of ids.entries()) {
    const text = [
      '---',
      'id: ' + id,
      'title: 页面' + i,
      'type: entity',
      'category: company_business',
      'domain: fmcg',
      'tags: []',
      'aliases: []',
      'sources: [' + (i === 7 ? '00000000-0000-4000-8000-000000000099' : raw.id) + ']',
      'revision: ' + (i + 1),
      'created: "2026-11-25T00:00:00.000Z"',
      'updated: "2026-11-26T00:00:00.000Z"',
      ...(i === 4 ? ['last_verified_at: ' + wikiReviewDate(), 'review_cycle_days: 2'] : []),
      '---',
      '正文',
    ].join('\n');
    await writeFile(path.join(root, 'knowledge', 'wiki', id + '.md'), text);
  }
  await index.reconcileOnStartup();
  await wiki.reviewTriggers.snooze(ids[0], wikiReviewDate());
  await wiki.reviewTriggers.appendEvent([ids[1]], {
    kind: 'source_changed',
    rawId: raw.id,
    date: wikiReviewDate(),
    bodyRevision: 1,
    reason: '原文更新',
  });
  const scanCalls = t.mock.method(wiki, 'allVisibleRecords');
  for (const view of ['pending', 'snoozed', 'unverified', 'due_soon'] as const) {
    const expected = await wikiReviewQueue(scan, raws, view);
    const actual = await wikiReviewQueue(wiki, raws, view);
    assert.equal(JSON.stringify(actual), JSON.stringify(expected));
    assert.ok(actual.items.length);
    assert.ok(!actual.items.some((x) => x.pageId === ids[7]));
  }
  assert.equal(scanCalls.mock.callCount(), 0);
});
