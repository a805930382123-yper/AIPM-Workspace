import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { registerProductBlueprintRoutes } from '../server/product-blueprints-api.ts';
import { BlueprintAiAdoption } from '../services/product-blueprints/ai-adoption.ts';
import { BlueprintAiRuns } from '../services/product-blueprints/ai-runs.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { BlueprintStudioRuns, type StudioEvent } from '../services/product-blueprints/studio-runs.ts';
import { RawStore } from '../services/raw/store.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { WikiStore } from '../services/wiki/store.ts';
import { WorkItemStore } from '../services/work-items/store.ts';
import { StorageError } from '../services/storage/files.ts';

test('PB06 Express enforces studio gates and persists resolved evidence through explicit batch adoption', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pb06-http-'));
  for (const key of Object.keys(process.env)) if (/^(FMCG_LLM_|EMBEDDING_)/.test(key)) delete process.env[key];
  process.env.FMCG_DATA_DIR = root;
  process.env.FMCG_LLM_CONFIG_FILE = path.join(root, 'absent.env');
  t.after(() => rm(root, { recursive: true, force: true }));
  const raws = new RawStore(root);
  await raws.initialize();
  const raw = await raws.create({
    title: '门店记录',
    sourceName: 'fixture',
    sourceType: 'note',
    body: '周二到货晚。',
    tags: [],
  });
  const wiki = new WikiStore(root, raws);
  await wiki.initialize();
  const work = new WorkItemStore(root, raws);
  const store = new ProductBlueprintStore(root, raws, wiki, work);
  const getBlueprint = (id: string) => store.getForAi(id);
  const legacy = new BlueprintAiRuns(root, getBlueprint, raws, async () => undefined);
  const adoption = new BlueprintAiAdoption(store, new WeeklyPlanStore(root, store, work), legacy);
  let calls = 0;
  const studio = new BlueprintStudioRuns(root, getBlueprint, raws, wiki, work, async () => ({
    name: 'fixture',
    model: 'fixture',
    complete: async () => assert.fail('stream expected'),
    async *stream() {
      calls++;
      yield (
        JSON.stringify({
          kind: 'pain',
          data: { kind: 'fact', text: '收货延误', severity: 'medium', evidence: { rawId: raw.id, quote: '错误引文' } },
        }) + '\n'
      );
    },
  }));
  const app = express();
  app.use(express.json());
  const token = 'local-http-fixture';
  registerProductBlueprintRoutes(
    app,
    store,
    legacy,
    adoption,
    (req) => req.get('x-fmcg-weekly-plan-token') === token,
    work,
    studio,
  );
  app.use((error: Error, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!(error instanceof StorageError)) return next(error);
    res.status(error.status).json({ code: error.code });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port + '/api/product-blueprints';
  const headers = { 'content-type': 'application/json', 'x-fmcg-weekly-plan-token': token };
  const post = (url: string, body: unknown, overrides: Record<string, string> = {}) =>
    fetch(url, { method: 'POST', headers: { ...headers, ...overrides }, body: JSON.stringify(body) });
  const created = await post(base, { title: '到货提醒' });
  assert.equal(created.status, 201);
  const { blueprint } = await created.json();
  const bpUrl = base + '/' + blueprint.id;
  const runs = bpUrl + '/ai-runs';
  const request = {
    capability: 'synthesize_draft',
    baseRevision: blueprint.revision,
    brief: '根据记录整理到货流程',
    rawIds: [raw.id],
  };
  for (const [overrides, status] of [
    [{ 'x-fmcg-weekly-plan-token': '' }, 403],
    [{ origin: 'https://external.invalid' }, 403],
    [{ 'content-type': 'text/plain' }, 415],
  ] as const) {
    assert.equal((await post(runs + '/stream', request, { ...overrides })).status, status);
  }
  assert.equal(calls, 0);
  const response = await post(runs + '/stream', request);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /application\/x-ndjson/);
  const events: StudioEvent[] = (await response.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    events.map((e) => e.type),
    ['start', 'item', 'done'],
  );
  const start = events[0];
  assert.ok(start.type === 'start');
  const runUrl = bpUrl + '/ai-runs-v2/' + start.runId;
  const actions = runs + '/' + start.runId;
  assert.equal((await fetch(runUrl)).status, 403);
  const read = await fetch(runUrl, { headers });
  assert.equal(read.status, 200);
  const run = await read.json();
  assert.equal(run.status, 'completed');
  const [item] = run.items;
  assert.equal(item.status, 'evidence_pending');
  const batch = { baseRevision: blueprint.revision, itemIds: [item.id] };
  const fix = { itemId: item.id, action: 'correct', rawId: raw.id, quote: '周二到货晚。' };
  for (const [suffix, body] of [
    ['/adopt-batch', batch],
    ['/resolve', fix],
  ] as const)
    assert.equal((await post(actions + suffix, body, { 'x-fmcg-weekly-plan-token': '' })).status, 403);
  const rejected = await post(actions + '/adopt-batch', batch);
  assert.equal(rejected.status, 400);
  assert.equal((await rejected.json()).code, 'INVALID_PRODUCT_BLUEPRINT');
  assert.equal((await (await fetch(bpUrl)).json()).blueprint.revision, blueprint.revision);
  const resolved = await post(actions + '/resolve', fix);
  assert.equal(resolved.status, 200);
  assert.equal((await resolved.json()).items[0].status, 'ready');
  assert.deepEqual((await (await fetch(runUrl, { headers })).json()).items[0].data.evidence, {
    rawId: raw.id,
    quote: fix.quote,
  });
  const adopted = await post(actions + '/adopt-batch', batch);
  assert.equal(adopted.status, 200);
  assert.equal((await adopted.json()).detail.blueprint.revision, blueprint.revision + 1);
  const persisted = (await (await fetch(bpUrl)).json()).blueprint;
  assert.deepEqual(persisted.pains[0].evidence, { rawId: raw.id, quote: fix.quote });
  assert.equal(calls, 1);
});
