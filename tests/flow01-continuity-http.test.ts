import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import { registerKnowledgeRoutes } from '../server/knowledge-api.ts';
import { registerProductBlueprintRoutes } from '../server/product-blueprints-api.ts';
import { BlueprintAiAdoption } from '../services/product-blueprints/ai-adoption.ts';
import { BlueprintAiRuns } from '../services/product-blueprints/ai-runs.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { BlueprintStudioRuns } from '../services/product-blueprints/studio-runs.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { WorkItemStore } from '../services/work-items/store.ts';
import type { KnowledgeAnswer } from '../services/llm/knowledge-answers.ts';
import { lw02Fixture } from './lw02-fixture.ts';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-flow01-http-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const key of Object.keys(process.env)) if (/^(FMCG_LLM_|EMBEDDING_)/i.test(key)) delete process.env[key];
  process.env.FMCG_DATA_DIR = root;
  process.env.FMCG_LLM_CONFIG_FILE = path.join(root, 'absent.env');
  return lw02Fixture(root);
}

async function listen(t: TestContext, app: express.Express) {
  app.use(
    (
      error: Error & { status?: number; code?: string },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      res.status(error.status ?? 500).json({ code: error.code });
    },
  );
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert(address && typeof address !== 'string');
  return 'http://127.0.0.1:' + address.port;
}

function meetingRaw(f: Awaited<ReturnType<typeof fixture>>) {
  return f.rawStore.createMeetingRegistration({
    id: randomUUID(),
    title: '合成受限资料',
    sourceName: 'fixture',
    body: 'restricted-marker',
    tags: [],
    importedAt: new Date().toISOString(),
    origin: {
      kind: 'meeting',
      meeting_id: randomUUID(),
      import_id: randomUUID(),
      original_sha256: 'a'.repeat(64),
      registered_confidentiality: 'Restricted',
      processing_policy: 'meeting_local_only',
    },
  });
}

test('Studio v2 lists legacy and new rounds, redacts only source errors and keeps stale adoption blocked', async (t) => {
  const f = await fixture(t);
  const work = new WorkItemStore(f.root, f.rawStore);
  const store = new ProductBlueprintStore(f.root, f.rawStore, f.wiki, work);
  const legacy = new BlueprintAiRuns(
    f.root,
    (id) => store.getForAi(id),
    f.rawStore,
    async () => undefined,
  );
  const adoption = new BlueprintAiAdoption(store, new WeeklyPlanStore(f.root, store, work), legacy);
  let generated = 0;
  const studio = new BlueprintStudioRuns(
    f.root,
    (id) => store.getForAi(id),
    f.rawStore,
    f.wiki,
    work,
    async () => ({
      ...f.provider,
      async *stream() {
        generated++;
        yield JSON.stringify({ kind: 'question', data: { text: '合成待确认项' } }) + '\n';
      },
    }),
  );
  const app = express();
  app.use(express.json());
  const headers = { 'content-type': 'application/json', 'x-fmcg-weekly-plan-token': 'fixture' };
  registerProductBlueprintRoutes(
    app,
    store,
    legacy,
    adoption,
    (req) => req.get('x-fmcg-weekly-plan-token') === 'fixture',
    work,
    studio,
  );
  const origin = await listen(t, app);
  const { blueprint } = await store.create({ title: '合成构想' });
  const base = origin + '/api/product-blueprints/' + blueprint.id;
  const listUrl = base + '/ai-runs-v2';
  const list = async () => {
    const response = await fetch(listUrl, { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return (await response.json()).items;
  };
  assert.equal((await fetch(listUrl)).status, 403);
  assert.deepEqual(await list(), []);
  const { record: restrictedRaw } = await meetingRaw(f);
  const ordinary = await f.rawStore.create({
    title: '公开合成资料',
    sourceName: 'fixture',
    sourceType: 'note',
    body: '有效引文',
    tags: [],
  });
  const dir = path.join(f.root, 'product-blueprints', 'ai-runs', 'v2', blueprint.id);
  await mkdir(dir, { recursive: true });
  const staleItem = randomUUID();
  const seed = {
    blueprintId: blueprint.id,
    baseRevision: 1,
    capability: 'synthesize_draft',
    status: 'completed',
    sources: { rawIds: [ordinary.id], wikiIds: [], workItemIds: [] },
    selectedRawIds: [ordinary.id],
    rejected: 0,
    items: [
      { id: staleItem, kind: 'question', status: 'ready', data: { text: '旧轮候选' } },
      {
        id: randomUUID(),
        kind: 'pain',
        status: 'ready',
        data: { kind: 'fact', evidence: { rawId: ordinary.id, quote: '无法匹配' } },
      },
    ],
  };
  const save = async (patch: Record<string, unknown> = {}) => {
    const id = randomUUID();
    await writeFile(path.join(dir, id + '.json'), JSON.stringify({ ...seed, id, ...patch }));
    return id;
  };
  const old = await save();
  await utimes(path.join(dir, old + '.json'), 1, 1);
  const interrupted = await save({ status: 'running', items: [], createdAt: '2020-01-01T00:00:00.000Z' });
  const cancelled = await save({ status: 'cancelled', items: [], updatedAt: '2021-01-01T00:00:00.000Z' });
  const restricted = await save({
    sources: { ...seed.sources, rawIds: [restrictedRaw.id] },
    selectedRawIds: [restrictedRaw.id],
    items: [{ id: randomUUID(), status: 'ready', kind: 'question', data: { text: 'restricted-marker' } }],
    updatedAt: '2022-01-01T00:00:00.000Z',
  });
  const refused = await fetch(listUrl + '/' + restricted, { headers });
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).code, 'MEETING_SOURCE_RESTRICTED');
  const missing = await save({
    sources: { ...seed.sources, rawIds: [randomUUID()] },
    selectedRawIds: [],
    createdAt: '2019-01-01T00:00:00.000Z',
  });
  assert.equal((await fetch(listUrl + '/' + missing, { headers })).status, 409);
  const rows = await list();
  assert.deepEqual(
    rows.map((run: { id: string }) => run.id),
    [restricted, cancelled, interrupted, missing, old],
  );
  assert.deepEqual(
    rows.map((run: { status: string }) => run.status),
    ['restricted', 'cancelled', 'interrupted', 'restricted', 'completed'],
  );
  assert.equal(rows[4].pendingCount, 1);
  assert.equal(rows[4].readyCount, 1);
  assert.equal(rows[0].itemCount, 0);
  assert.equal(rows[0].accessible, false);
  assert(!JSON.stringify(rows).includes('restricted-marker'));
  assert.equal(generated, 0);
  const stream = await fetch(base + '/ai-runs/stream', {
    method: 'POST',
    headers,
    body: JSON.stringify({ baseRevision: 1, capability: 'synthesize_draft', brief: '合成场景用于验证正常生成与落盘' }),
  });
  const events = (await stream.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(events.at(-1).type, 'done');
  const latest = (await list())[0];
  assert.equal(latest.id, events[0].runId);
  assert(latest.createdAt && latest.updatedAt);
  assert.equal(generated, 1);
  const updated = await store.update(blueprint.id, {
    baseRevision: 1,
    section: 'background',
    data: {
      meta: { title: '已保存新版本', oneLiner: blueprint.oneLiner, status: blueprint.status },
      context: blueprint.context,
      links: blueprint.links,
    },
  });
  assert.equal(updated.blueprint.revision, 2);
  const conflict = await fetch(base + '/ai-runs/' + old + '/adopt-batch', {
    method: 'POST',
    headers,
    body: JSON.stringify({ baseRevision: 2, itemIds: [staleItem] }),
  });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).code, 'REVISION_CONFLICT');
  assert.equal((await store.get(blueprint.id)).blueprint.title, '已保存新版本');
  await writeFile(path.join(dir, randomUUID() + '.json'), '{');
  const corrupt = await fetch(listUrl, { headers });
  assert.equal(corrupt.status, 500);
  assert.equal((await corrupt.json()).code, 'STORAGE_CORRUPT');
});

test('Answer history filters permissions before limiting and preserves save and answer checkpoints on repeated restarts', async (t) => {
  const f = await fixture(t);
  await f.seed('合成渠道口径', '有效门店按活跃口径统计。');
  const answer = await f.ask();
  assert.equal(answer.status, 'completed');
  const saved = await f.answers.save(answer.id, {
    key: 'fixture-save',
    resultRevision: answer.revision,
    preview: f.preview(answer),
  });
  const old = '2020-01-01T00:00:00.000Z';
  const recent = '2090-01-01T00:00:00.000Z';
  const persist = (row: KnowledgeAnswer) =>
    writeFile(path.join(f.root, 'state', 'knowledge-answers', row.id + '.json'), JSON.stringify(row));
  await persist({
    ...saved.answer,
    updatedAt: old,
    stage: 'saving_draft',
    saves: saved.answer.saves.map((save) => ({ ...save, status: 'planning' })),
  });
  const interrupted = { ...answer, id: randomUUID(), status: 'running', stage: 'answering', attempts: 2 } as const;
  await persist(interrupted);
  await f.newAnswers().initialize();
  await f.newAnswers().initialize();
  const recovered = await f.answers.get(answer.id);
  assert.equal(recovered?.stage, 'completed');
  assert.deepEqual(recovered?.sections, saved.answer.sections);
  assert.deepEqual(
    recovered?.saves[0],
    JSON.parse(JSON.stringify({ ...saved.answer.saves[0], status: 'failed', error: '上次保存中断，原回答已保留。' })),
  );
  assert.equal(recovered?.draftId, saved.draftId);
  const failed = await f.answers.get(interrupted.id);
  assert.equal(failed?.attempts, 2);
  assert.equal(failed?.error?.code, 'ANSWER_INTERRUPTED');
  for (let i = 0; i < 21; i++)
    await persist({ ...answer, id: randomUUID(), status: 'failed', stage: 'failed', sections: [], updatedAt: recent });
  const { record: restricted } = await meetingRaw(f);
  const denied = {
    ...answer,
    id: randomUUID(),
    question: 'restricted-marker',
    updatedAt: '2091-01-01T00:00:00.000Z',
    rawSnapshots: [{ id: restricted.id, bodySha256: restricted.bodySha256 }],
  };
  await persist(denied);
  const missing = { ...denied, id: randomUUID(), rawSnapshots: [{ id: randomUUID(), bodySha256: 'missing' }] };
  await persist(missing);
  const calls = f.requests.length;
  const app = express();
  registerKnowledgeRoutes(app, { ...f, raws: f.rawStore, provider: () => f.provider });
  const base = (await listen(t, app)) + '/api/knowledge/answers';
  const response = await fetch(base);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const result = await response.json();
  assert.equal(result.items.length, 20);
  assert.equal(result.latestSuccessfulId, answer.id);
  assert(result.items.every((row: { status: string }) => row.status === 'failed'));
  assert(!JSON.stringify(result).includes('restricted-marker'));
  assert.equal((await (await fetch(base + '?limit=1')).json()).items.length, 1);
  assert.equal((await fetch(base + '/' + denied.id)).status, 403);
  assert.equal((await fetch(base + '/' + missing.id)).status, 409);
  assert.equal(f.requests.length, calls);
});

test('Accepted streaming answer finishes on disk after client disconnect with one generation', async (t) => {
  const f = await fixture(t);
  await f.seed('合成渠道人工作业', '有效门店按活跃口径统计。');
  const original = f.provider.complete;
  const entered = deferred<void>();
  const release = deferred<void>();
  const signals: AbortSignal[] = [];
  f.provider.stream = async function* (request) {
    if (request.signal) signals.push(request.signal);
    entered.resolve();
    await release.promise;
    request.signal?.throwIfAborted();
    yield (await original(request)).text;
  };
  const app = express();
  app.use(express.json());
  registerKnowledgeRoutes(app, { ...f, raws: f.rawStore, provider: () => f.provider });
  const base = (await listen(t, app)) + '/api/knowledge/answers';
  const id = randomUUID();
  const abort = new AbortController();
  const stream = await fetch(base, {
    method: 'POST',
    signal: abort.signal,
    headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
    body: JSON.stringify({ requestId: id, question: '有效门店统计的口径是什么？' }),
  });
  assert.equal(stream.status, 200);
  const reader = stream.body!.getReader();
  const first = await reader.read();
  assert.equal(new TextDecoder().decode(first.value), JSON.stringify({ type: 'start' }) + '\n');
  reader.releaseLock();
  await entered.promise;
  assert.equal((await (await fetch(base + '/' + id)).json()).status, 'running');
  abort.abort();
  await delay(50);
  release.resolve();
  let persisted: KnowledgeAnswer | undefined;
  for (let i = 0; i < 100; i++) {
    persisted = await (await fetch(base + '/' + id)).json();
    if (persisted?.status !== 'running') break;
    await delay(20);
  }
  assert.equal(persisted?.status, 'completed');
  assert.equal(persisted?.attempts, 1);
  assert.equal(f.requests.length, 1);
  assert.deepEqual(
    signals.map((signal) => signal.aborted),
    [false],
  );
});
