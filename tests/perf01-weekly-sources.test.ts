import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { seedDataset, SCALES } from '../scripts/bench-opt-seed.mts';
import { WikiSearchIndexer } from '../services/search/indexer.ts';
import type { Blueprint } from '../services/product-blueprints/types.ts';

test('PERF01 weekly batch verifies lineage and prioritizes unavailable sources on every route', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-perf01-weekly-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  await seedDataset(root, SCALES[0]!);
  const date = '2026-W02';
  const rawId = '11111111-0000-4000-8000-000000000001';
  const workId = '66666666-0000-4000-8000-000000000001';
  const productId = '77777777-0000-4000-8000-000000000001';
  const rawFile = path.join(root, 'knowledge', 'raw', 'articles', rawId + '.md');
  const planFile = path.join(root, 'weekly-plans', date + '.json');
  const workFile = path.join(root, 'work-items', workId + '.json');
  const blueprintFile = (id: string) => path.join(root, 'product-blueprints', id + '.json');
  const rawText = await readFile(rawFile, 'utf8');
  const workText = await readFile(workFile, 'utf8');
  const productText = await readFile(blueprintFile(productId), 'utf8');
  const product: Blueprint = JSON.parse(productText);
  const blankLinks = { rawIds: [], wikiIds: [], workItemIds: [] };
  const restrictedRaw = rawText.replace(
    '---\n',
    `---\norigin:
  kind: meeting
  meeting_id: ${randomUUID()}
  import_id: ${randomUUID()}
  original_sha256: '${'a'.repeat(64)}'
  registered_confidentiality: Restricted
  processing_policy: meeting_local_only
`,
  );
  const makeBlueprint = async (fields: Partial<Blueprint>) => {
    const id = randomUUID();
    await writeFile(
      blueprintFile(id),
      JSON.stringify({
        ...product,
        id,
        pains: [],
        values: [],
        features: [],
        milestones: [],
        links: blankLinks,
        ...fields,
      }),
    );
    return id;
  };
  const studio = await makeBlueprint({
    batchAdoptions: [
      {
        runId: randomUUID(),
        itemId: randomUUID(),
        revision: 1,
        sources: { ...blankLinks, rawIds: [rawId] },
      },
    ],
  });
  const indirect = await makeBlueprint({
    verifications: [{ source: { kind: 'pain', id: randomUUID() }, workItemId: workId }],
  });
  const evidence = await makeBlueprint({ pains: product.pains });
  const throughWiki = await makeBlueprint({ links: { ...blankLinks, wikiIds: [product.links.wikiIds[0]!] } });

  // Seed an old-style row keyed by the exact current file stamp and confirm it is replaced.
  const index = new WikiSearchIndexer(root);
  await index.reconcileOnStartup();
  try {
    const file = blueprintFile(evidence);
    const s = await stat(file, { bigint: true });
    index.read((db) =>
      db.prepare('INSERT OR REPLACE INTO blueprint_meta (file_path,file_stamp,summary_json) VALUES (?,?,?)').run(
        path.relative(root, file),
        [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':'),
        JSON.stringify({
          id: evidence,
          updatedAt: product.updatedAt,
          weekly: { id: evidence, title: 'old cached projection' },
          workIds: [],
          wikiIds: [],
        }),
      ),
    );
  } finally {
    await index.close();
  }

  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(FMCG_LLM_|EMBEDDING_)/.test(key)));
  const child = fork('server/index.ts', [], {
    silent: true,
    env: {
      ...env,
      FMCG_DATA_DIR: root,
      FMCG_PORT: '0',
      FMCG_LLM_CONFIG_FILE: path.join(root, 'absent.env'),
      SEARCH_ENGINE: 'sqlite_fts',
    },
    execArgv: ['--import', 'tsx', '--import', new URL('../scripts/bench-opt-probe.mjs', import.meta.url).href],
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
    const request = (route: string, init?: RequestInit) =>
      fetch('http://127.0.0.1:' + port + '/api/weekly-plans/' + route, init);
    async function get(route: string, status = 200) {
      const response = await request(route);
      const text = await response.text();
      assert.equal(response.status, status, route + ' ' + text);
      return JSON.parse(text);
    }
    const sources = (await get('sources')) as import('../services/weekly-plans/types.ts').WeeklyPlanSources;
    assert.deepEqual(sources.errors, []);
    for (const id of [productId, evidence, studio, indirect, throughWiki])
      assert.equal(sources.blueprints.find((entry) => entry.id === id)?.title, product.title);
    assert.ok(sources.workItems.some(({ id }) => id === workId));
    const current = await get('current');
    child.send('count');
    const [{ reads: before }] = await once(child, 'message');
    assert.deepEqual(await get('current'), current);
    child.send('count');
    const [{ reads: after }] = await once(child, 'message');
    assert.ok(after - before < 300, 'weekly file reads ' + (after - before));
    const { writeToken } = await get('session');
    const command = (baseRevision: string, goal: string) => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-FMCG-Weekly-Plan-Token': writeToken },
      body: JSON.stringify({
        operationId: randomUUID(),
        baseRevision,
        command: { type: 'set_week', goal, availableDays: 4 },
      }),
    });
    const replay = command(current.revision, current.goal);
    const saved = await request(date + '/commands', replay);
    assert.equal(saved.status, 200);
    const pending = command((await saved.json()).view.revision, 'must reject');
    const planText = await readFile(planFile, 'utf8');
    async function sourceError(ids: string[]) {
      const report = (await get('sources')) as import('../services/weekly-plans/types.ts').WeeklyPlanSources;
      for (const id of ids)
        assert.ok(
          report.errors.some((error) => error.id === id),
          JSON.stringify(report.errors),
        );
      for (const route of ['current', date])
        assert.equal((await get(route, 500)).error.code, 'WEEKLY_PLAN_SOURCE_ERROR');
      for (const attempted of [pending, replay]) {
        const write = await request(date + '/commands', attempted);
        assert.equal(write.status, 500);
        assert.equal((await write.json()).error.code, 'WEEKLY_PLAN_SOURCE_ERROR');
      }
      assert.equal(await readFile(planFile, 'utf8'), planText);
    }

    await writeFile(rawFile, restrictedRaw);
    const restricted = (await get('sources')) as import('../services/weekly-plans/types.ts').WeeklyPlanSources;
    assert.deepEqual(restricted.errors, []);
    assert.ok(!restricted.workItems.some(({ id }) => id === workId));
    for (const id of [productId, evidence, studio, indirect, throughWiki])
      assert.ok(!restricted.blueprints.some((entry) => entry.id === id), id);
    await get('current');

    const missingRaw = randomUUID();
    const missingWiki = await makeBlueprint({ links: { ...blankLinks, wikiIds: [randomUUID()] } });
    await writeFile(workFile, JSON.stringify({ ...JSON.parse(workText), rawIds: [rawId, missingRaw] }));
    await writeFile(
      blueprintFile(productId),
      JSON.stringify({ ...product, links: { ...product.links, rawIds: [rawId, missingRaw] } }),
    );
    await sourceError([workId, productId, indirect, missingWiki]);
    await rm(blueprintFile(missingWiki));
    await writeFile(workFile, workText);
    await writeFile(blueprintFile(productId), productText);

    await writeFile(rawFile, rawText.replace('---\n', '---\norigin: invalid\n'));
    await sourceError([workId, productId, evidence, studio, throughWiki]);
    await writeFile(rawFile, rawText);
    const linkedRaw = '11111111-0000-4000-8000-000000000002';
    const linkedFile = path.join(root, 'knowledge', 'raw', 'reports', linkedRaw + '.md');
    const linkedText = await readFile(linkedFile, 'utf8');
    await writeFile(rawFile, restrictedRaw);
    await writeFile(linkedFile, linkedText + 'broken body digest');
    await writeFile(workFile, JSON.stringify({ ...JSON.parse(workText), rawIds: [rawId, linkedRaw] }));
    await sourceError([workId, productId, indirect]);
    await writeFile(rawFile, rawText);
    await writeFile(linkedFile, linkedText);

    await writeFile(workFile, '{');
    await writeFile(blueprintFile(productId), '{');
    await sourceError(['workItems', productId, indirect]);
    await writeFile(workFile, workText);
    await writeFile(blueprintFile(productId), productText);
    await get('current');

    await writeFile(planFile, '{');
    assert.equal((await get('current', 500)).error.code, 'WEEKLY_PLAN_STORAGE_ERROR');
    assert.equal((await get(date, 500)).error.code, 'WEEKLY_PLAN_STORAGE_ERROR');
    const write = await request(date + '/commands', pending);
    assert.equal(write.status, 500);
    assert.equal((await write.json()).error.code, 'WEEKLY_PLAN_STORAGE_ERROR');
    assert.equal(await readFile(planFile, 'utf8'), '{');
  } finally {
    if (child.exitCode === null) child.kill();
    await exit;
  }
});
