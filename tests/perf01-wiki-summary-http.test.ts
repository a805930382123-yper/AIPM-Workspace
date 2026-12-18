import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { seedDataset, SCALES } from '../scripts/bench-opt-seed.mts';
import { RawStore } from '../services/raw/store.ts';
import type { Wiki, WikiSummary } from '../app/api.ts';
import { WikiStore } from '../services/wiki/store.ts';

test('PERF01 Wiki summary preserves order, category counts, body search and restrictions in both engines', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-perf01-wiki-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  await seedDataset(root, SCALES[1]!);
  const raws = new RawStore(root);
  const wiki = new WikiStore(root, raws);
  const sample = (await wiki.get('22222222-0000-4000-8000-000000000001'))!;
  const { record: restrictedRaw } = await raws.createMeetingRegistration({
    id: randomUUID(),
    title: '受限原文',
    sourceName: '合成输入',
    tags: [],
    body: '受限正文',
    importedAt: '2026-12-02T00:00:00Z',
    origin: {
      kind: 'meeting',
      meeting_id: randomUUID(),
      import_id: randomUUID(),
      original_sha256: 'a'.repeat(64),
      registered_confidentiality: 'Restricted',
      processing_policy: 'meeting_local_only',
    },
  });
  const direct = {
    ...sample,
    id: randomUUID(),
    title: '直接受限',
    updated: '2026-12-02T00:00:00Z',
    sources: [restrictedRaw.id],
  };
  const derived = {
    ...direct,
    id: randomUUID(),
    title: '派生受限',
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
  const marker = {
    ...sample,
    id: randomUUID(),
    title: '正文检索测试',
    body: 'perf01bodyonlymarker',
    updated: direct.updated,
  };
  for (const page of [direct, derived, marker]) {
    await writeFile(path.join(root, 'knowledge', 'wiki', page.id + '.md'), wiki.pageContent(page));
  }

  let indexed;
  for (const engine of ['sqlite_fts', 'legacy_scan']) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(FMCG_LLM_|EMBEDDING_)/.test(key)));
    const child = fork('server/index.ts', [], {
      silent: true,
      env: {
        ...env,
        FMCG_DATA_DIR: root,
        FMCG_PORT: '0',
        FMCG_LLM_CONFIG_FILE: path.join(root, 'absent.env'),
        SEARCH_ENGINE: engine,
      },
      execArgv: ['--import', 'tsx', '--import', new URL('../scripts/core02-edge-port.mjs', import.meta.url).href],
    });
    child.stdout?.resume();
    child.stderr?.resume();
    const exit = once(child, 'exit');
    try {
      const [{ port }] = await Promise.race([
        once(child, 'message'),
        exit.then(() => {
          throw Error('Workspace server exited during startup');
        }),
      ]);
      const get = (query = '') => fetch('http://127.0.0.1:' + port + '/api/wiki' + query);
      const full: { items: Wiki[]; categoryCounts: Record<string, number> } = await (await get()).json();
      assert.equal(full.items.length, 1001);
      const response = await get('?summary=true&limit=4');
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const text = await response.text();
      assert.ok(Buffer.byteLength(text) <= 32768);
      const preview: { items: WikiSummary[]; categoryCounts: Record<string, number> } = JSON.parse(text);
      const snapshot = ({ id, title, sources, updated, freshness }: WikiSummary) => ({
        id,
        title,
        sources,
        updated,
        freshness,
      });
      assert.deepEqual(preview.items.map(snapshot), full.items.slice(0, 4).map(snapshot));
      assert.deepEqual(preview.categoryCounts, full.categoryCounts);
      assert.ok(preview.items.every((item) => !Object.hasOwn(item, 'body')));

      const all: typeof preview = await (await get('?summary=true')).json();
      assert.ok(
        all.items.every((item) => !Object.hasOwn(item, 'body') && item.id !== direct.id && item.id !== derived.id),
      );
      assert.deepEqual(all.items.map(snapshot), full.items.map(snapshot));
      assert.deepEqual(all.categoryCounts, full.categoryCounts);
      const category = await (await get('?summary=true&category=channel&limit=2')).json();
      assert.deepEqual(
        category.items.map(snapshot),
        full.items
          .filter(({ category }) => category === 'channel')
          .slice(0, 2)
          .map(snapshot),
      );
      const searched = await get('?summary=true&q=perf01bodyonlymarker');
      assert.equal(searched.headers.get('cache-control'), 'no-store');
      const match: WikiSummary[] = (await searched.json()).items;
      assert.deepEqual(
        match.map(({ id }) => id),
        [marker.id],
      );
      assert.ok(!Object.hasOwn(match[0], 'body'));
      assert.deepEqual(await (await get('?summary=false')).json(), full);

      for (const [query, code] of [
        ...['0', '-1', 'abc', '101', '1.5'].map((value) => ['?summary=true&limit=' + value, 'INVALID_LIMIT']),
        ['?limit=1', 'INVALID_QUERY'],
        ['?summary=false&limit=1', 'INVALID_QUERY'],
        ['?summary=yes', 'INVALID_QUERY'],
      ]) {
        const invalid = await get(query);
        assert.equal(invalid.status, 400, query);
        assert.equal((await invalid.json()).error.code, code, query);
      }
      if (indexed) assert.deepEqual(all, indexed);
      else indexed = all;
    } finally {
      if (child.exitCode === null) child.kill();
      await exit;
    }
  }
});
