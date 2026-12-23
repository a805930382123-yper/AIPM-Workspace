import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import express, { type ErrorRequestHandler } from 'express';
import yaml from 'js-yaml';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { registerProductBlueprintRoutes } from '../server/product-blueprints-api.ts';
import { registerWorkInsightBoundary, registerWorkInsightRoutes } from '../server/work-insights-api.ts';
import { registerWorkItemRoutes } from '../server/work-items-api.ts';
import { RemindersStore } from '../services/automation/reminders.ts';
import { scanWorkReminders } from '../services/automation/tasks/work-reminders.ts';
import { homeToday } from '../services/home/today.ts';
import { exportBlueprint } from '../services/product-blueprints/export.ts';
import { exportPrd } from '../services/product-blueprints/prd.ts';
import { BlueprintSnapshotStore } from '../services/product-blueprints/snapshots.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { RawStore } from '../services/raw/store.ts';
import { readJsonFile, StorageError, writeJsonAtomic } from '../services/storage/files.ts';
import { WikiStore } from '../services/wiki/store.ts';
import { WorkAnalysisRuns } from '../services/work-items/analysis-runs.ts';
import { matchesInsightCustomer } from '../services/work-items/insights-logic.ts';
import { jsonSha, validInsightOperation, type InsightOperation } from '../services/work-items/insights-operations.ts';
import { WorkInsightStore } from '../services/work-items/insights-store.ts';
import { WorkItemStore } from '../services/work-items/store.ts';
import { workspaceVisibility } from '../services/workspace/visibility.ts';

const SENTINEL = 'PRIVATE-INSIGHT-SENTINEL';
const tokenHeader = { 'x-fmcg-weekly-plan-token': 'local-fixture' };
const origin = {
  kind: 'meeting',
  meeting_id: randomUUID(),
  import_id: randomUUID(),
  original_sha256: '0'.repeat(64),
  registered_confidentiality: 'Public',
  processing_policy: 'meeting_local_only',
};

async function fixture(t: TestContext) {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'aipm-insight-test-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'data');
  const raws = new RawStore(root);
  await raws.initialize();
  const wiki = new WikiStore(root, raws);
  const work = new WorkItemStore(root, raws);
  const blueprints = new ProductBlueprintStore(root, raws, wiki, work);
  const visibility = workspaceVisibility({ raws, wiki, work, blueprints, meetings: {} as never, prompts: {} as never });
  const makeStore = () => new WorkInsightStore(root, raws, work, blueprints, visibility);
  const store = makeStore();
  await store.initialize();
  const snapshots = new BlueprintSnapshotStore(root, blueprints, raws, wiki, work);
  const raw = (title = '门店库存') =>
    raws.create({ title, sourceType: 'note', sourceName: 'INSIGHT01', tags: ['库存'], body: '库存库存 原文' });
  const item = async (rawIds: string[], customer?: string) => {
    const entry = await work.create({ title: '门店库存', feedback: '库存不足 ' + SENTINEL });
    return work.update(entry.id, { baseRevision: entry.revision, rawIds, customer });
  };
  const topic = (workItemIds: string[], directRawIds: string[] = [], title = '主题 ' + SENTINEL) =>
    store.create({ title, note: '备注 ' + SENTINEL, workItemIds, directRawIds });
  const topicFile = (id: string) => path.join(root, 'work-items', 'insights', id + '.json');
  const opFile = (id: string) => path.join(root, 'work-items', 'insights', '.ops', id + '.json');
  const pendingFile = (id: string) => path.join(root, 'work-items', 'insights', '.ops', 'pending', id + '.json');
  const interrupt = async (id: string, op: unknown) => {
    await rm(opFile(id), { force: true });
    await writeJsonAtomic(pendingFile(id), op);
  };
  const stagingFile = (id: string) => path.join(root, 'work-items', 'insights', '.staging', id + '.json');
  const workFile = (id: string) => path.join(root, 'work-items', id + '.json');
  const bpFile = (id: string) => path.join(root, 'product-blueprints', id + '.json');
  const rawFile = (id: string) => path.join(root, 'knowledge', 'raw', 'notes', id + '.md');
  const sources = new Map<string, 'restricted' | 'broken' | 'missing' | 'invalid'>();
  const diskGet = raws.get.bind(raws);
  t.mock.method(raws, 'get', async (id: string) => {
    const state = sources.get(id);
    if (state === 'broken') throw Object.assign(new Error('synthetic I/O error'), { code: 'EIO' });
    if (state === 'missing') return undefined;
    const value = await diskGet(id);
    if (!value || !state) return value;
    return { ...value, origin: state === 'restricted' ? origin : {} } as typeof value;
  });
  let providerCalls = 0;
  const analysis = new WorkAnalysisRuns(root, work.get.bind(work), raws, async () => {
    providerCalls++;
    return undefined;
  });
  async function serve() {
    const app = express();
    const canWrite = (req: express.Request) =>
      req.get('x-fmcg-weekly-plan-token') === tokenHeader['x-fmcg-weekly-plan-token'];
    registerWorkInsightBoundary(app, canWrite);
    app.use(express.json());
    registerWorkInsightRoutes(app, store);
    registerWorkItemRoutes(app, work, analysis);
    registerProductBlueprintRoutes(app, blueprints, {} as never, {} as never, canWrite, work);
    const error: ErrorRequestHandler = (e, _req, res, next) => {
      if (res.headersSent) return next(e);
      res.status(e instanceof StorageError ? e.status : Number(e.status) || 500).json({ error: { code: e.code } });
    };
    app.use(error);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
    return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  }
  return {
    temp,
    root,
    raws,
    wiki,
    work,
    blueprints,
    visibility,
    snapshots,
    makeStore,
    store,
    raw,
    item,
    topic,
    topicFile,
    opFile,
    pendingFile,
    interrupt,
    stagingFile,
    workFile,
    bpFile,
    rawFile,
    sources,
    serve,
    providerCalls: () => providerCalls,
  };
}

test('local grouping, customer filtering, direct and indirect membership, backup round trip', async (t) => {
  const f = await fixture(t);
  const raw = await f.raw();
  const one = await f.item([raw.id], '直营店');
  const two = await f.item([raw.id], '直营店');
  const alias = await f.item([], '直营店（别名）');
  const missing = await f.item([]);
  const work = (await f.store.sources()).workItems;
  assert.equal(work.filter((item) => matchesInsightCustomer(item, 'all')).length, 4);
  assert.deepEqual(
    work.filter((item) => matchesInsightCustomer(item, 'missing')).map(({ id }) => id),
    [missing.id],
  );
  assert.equal(work.filter((item) => matchesInsightCustomer(item, { keyword: ' 直营 ' })).length, 3);
  assert.equal(work.find(({ id }) => id === alias.id)?.customer, '直营店（别名）');
  const selected = { workItemIds: [one.id, two.id], directRawIds: [raw.id] };
  const [suggestion] = await f.store.suggest(selected);
  assert.equal(suggestion.uniqueWorkItemCount, 2);
  assert.equal(suggestion.uniqueRawCount, 1);
  assert.deepEqual(suggestion.directRawIds, [raw.id]);
  assert.doesNotMatch(JSON.stringify(suggestion), /customerCount|customerCoverage/i);
  assert.equal((await f.store.list()).insights.length, 0);
  const [indirect] = await f.store.suggest({ ...selected, directRawIds: [] });
  assert.deepEqual(indirect.directRawIds, []);
  const saved = await f.store.create({
    ...indirect,
    title: indirect.suggestedTitle,
    directRawIds: indirect.directRawIds,
    workItemIds: indirect.workItemIds,
  });
  const split = {
    operationId: randomUUID(),
    baseRevision: saved.revision,
    newTitle: '拆开主题',
    moveWorkItemIds: [one.id],
    moveRawIds: [],
  };
  await assert.rejects(f.store.split(saved.id, { ...split, moveRawIds: [raw.id] }), { status: 400 });
  const parts = await f.store.split(saved.id, split);
  assert.deepEqual(parts.created.directRawIds, []);
  assert.deepEqual(parts.original.indirectRawIds, [raw.id]);
  const archive = path.join(f.temp, 'archive');
  const restored = path.join(f.temp, 'restored');
  const completed = await readJsonFile<InsightOperation>(f.opFile(split.operationId));
  await writeJsonAtomic(f.pendingFile(split.operationId), { ...completed, stage: 'committed_primary' });
  await exportWorkspace(f.root, archive);
  await restoreWorkspace(archive, restored);
  for (const file of [
    f.topicFile(saved.id),
    f.topicFile(parts.created.id),
    f.opFile(split.operationId),
    f.pendingFile(split.operationId),
  ]) {
    assert.deepEqual(await readFile(path.join(restored, path.relative(f.root, file))), await readFile(file));
  }
  assert.doesNotMatch(
    await readFile(f.topicFile(saved.id), 'utf8'),
    /直营店|库存不足|PRIVATE-INSIGHT-SENTINEL|matchedKeywords/,
  );
});

test('revocation closes histories, distinguishes real read failures, and limits batch deletion', async (t) => {
  const f = await fixture(t);
  const [a, b, c, missing, damaged] = await Promise.all([f.raw(), f.raw(), f.raw(), f.raw(), f.raw()]);
  const one = await f.item([a.id]);
  const two = await f.item([b.id]);
  const saved = await f.topic([one.id, two.id]);
  await f.work.update(two.id, { baseRevision: two.revision, rawIds: [] });
  f.sources.set(b.id, 'restricted');
  const current = await f.store.get(saved.id);
  assert.equal(current.title, '来源受限的主题（待清理）');
  assert.equal(current.titleRedacted, true);
  assert.equal(current.noteRedacted, true);
  assert.equal(current.uniqueRawCount, 1);
  assert.doesNotMatch(JSON.stringify(current), new RegExp(SENTINEL));
  await assert.rejects(
    f.store.update(saved.id, saved.revision, { title: '不允许更新', workItemIds: [one.id], directRawIds: [] }),
    { status: 409 },
  );
  await assert.rejects(f.store.pruneUnavailable(saved.id, saved.revision), { status: 400 });
  const pruned = await f.store.pruneUnavailable(saved.id, saved.revision, '新标题');
  assert.equal(pruned.note, undefined);
  assert.doesNotMatch(await readFile(f.topicFile(saved.id), 'utf8'), new RegExp(SENTINEL));
  await f.work.update(one.id, { baseRevision: one.revision, rawIds: [a.id, c.id] });
  f.sources.set(c.id, 'invalid');
  await assert.rejects(f.store.get(saved.id), { status: 403 });
  f.sources.set(c.id, 'missing');
  await assert.rejects(f.store.get(saved.id), { status: 403 });
  await assert.rejects(f.store.feedback(one.id), { status: 403 });
  const gone = await f.topic([], [missing.id]);
  const error = await f.topic([], [damaged.id]);
  f.sources.set(damaged.id, 'broken');
  f.sources.set(missing.id, 'missing');
  await assert.rejects(f.store.get(gone.id), { status: 404 });
  await assert.rejects(f.store.get(error.id), { status: 403 });
  const first = await f.store.list();
  assert.equal(first.readErrorCount, 1);
  assert.equal(first.hiddenCount, 2);
  f.sources.set(damaged.id, 'missing');
  await assert.rejects(
    f.store.pruneHidden({ operationId: randomUUID(), hiddenBatchToken: first.hiddenBatchToken, expectedCount: 2 }),
    { code: 'HIDDEN_SET_CHANGED' },
  );
  f.sources.set(damaged.id, 'broken');
  const prune = { operationId: randomUUID(), hiddenBatchToken: first.hiddenBatchToken, expectedCount: 2 };
  assert.deepEqual(await f.store.pruneHidden(prune), { deletedCount: 2 });
  assert.deepEqual(await f.store.pruneHidden(prune), { deletedCount: 2 });
  assert.ok(await readFile(f.topicFile(error.id)));
});

test('verification guards survive unlinking and exclude cross-blueprint, analysis and snapshot disclosure', async (t) => {
  const f = await fixture(t);
  const [a, b, clean] = await Promise.all([f.raw(), f.raw(), f.raw()]);
  const one = await f.item([a.id, b.id]);
  const saved = await f.topic([one.id]);
  await f.work.update(one.id, { baseRevision: one.revision, rawIds: [a.id] });
  const { blueprint } = await f.blueprints.create({ title: '构想 A' });
  const input = {
    operationId: randomUUID(),
    insightBaseRevision: saved.revision,
    blueprintBaseRevision: blueprint.revision,
    blueprintId: blueprint.id,
    questionText: SENTINEL,
    severity: 'medium' as const,
  };
  const [started, replay] = await Promise.all([
    f.store.startVerification(saved.id, input),
    f.store.startVerification(saved.id, input),
  ]);
  assert.deepEqual(started, replay);
  await assert.rejects(f.store.startVerification(saved.id, { ...input, questionText: '异负载' }), {
    code: 'OPERATION_CONFLICT',
  });
  const id = started.verificationWorkItemId!;
  const item = await f.work.get(id);
  assert.deepEqual(item.rawIds, [a.id]);
  assert.deepEqual(new Set(item.guardRawIds), new Set([a.id, b.id]));
  const work = await f.work.update(id, {
    baseRevision: item.revision,
    rawIds: [clean.id],
    guardRawIds: [clean.id],
    followUpOn: '2026-12-21',
  });
  assert.deepEqual(work.guardRawIds, item.guardRawIds);
  const copy = await f.blueprints.get(blueprint.id);
  const pain = copy.blueprint.pains[0];
  await f.blueprints.update(blueprint.id, {
    section: 'pains',
    baseRevision: copy.blueprint.revision,
    data: [{ ...pain, sourceRawIds: [clean.id] }],
  });
  assert.deepEqual((await f.blueprints.get(blueprint.id)).blueprint.pains[0].sourceRawIds, pain.sourceRawIds);
  const { blueprint: other } = await f.blueprints.create({ title: '构想 B' });
  const linked = await f.blueprints.update(other.id, {
    section: 'links',
    baseRevision: other.revision,
    data: { rawIds: [], wikiIds: [], workItemIds: [id] },
  });
  const snapshot = await f.snapshots.create(other.id, { baseRevision: linked.blueprint.revision, review: SENTINEL });
  const http = await f.serve();
  const analysis = (rawIds: string[]) =>
    fetch(http + '/api/work-items/' + id + '/analysis-runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseRevision: work.revision, rawIds }),
    });
  assert.equal((await analysis([b.id])).status, 400);
  let mockCalls = 0;
  const localAnalysis = new WorkAnalysisRuns(f.root, f.work.get.bind(f.work), f.raws, async () => ({
    name: 'offline',
    model: 'fixture',
    async complete() {
      mockCalls++;
      const text = JSON.stringify({
        observations: [],
        suggestions: [],
        openQuestions: ['核对现有来源'],
        roundSummary: '暂待验证',
        themes: [
          {
            title: '库存',
            conclusion: null,
            evidence: [],
            counterEvidence: [],
            openQuestions: ['是否缺货'],
            nextSteps: [],
            confirmedConflict: null,
          },
        ],
      });
      return { text, bytes: Buffer.byteLength(text), finishReason: 'stop' };
    },
  }));
  const run = await localAnalysis.start(id, { baseRevision: work.revision, rawIds: [clean.id], outputVersion: 2 });
  assert.equal(run.status, 'completed');
  assert.deepEqual(new Set(run.sourceRawIds), new Set([clean.id, a.id, b.id]));
  assert.deepEqual(
    run.input.sources.map(({ rawId }) => rawId),
    [clean.id],
  );
  const today = () =>
    homeToday(
      { root: f.root, raws: f.raws, wiki: f.wiki, runner: {} as never, workItems: f.work },
      'work-items',
      new Date('2026-12-21T09:00:00Z'),
    );
  assert.match(JSON.stringify(await today()), new RegExp(SENTINEL));
  const reminderSignal = new AbortController().signal;
  const reminders = new RemindersStore(
    f.root,
    { send: async () => ({ deliveryStatus: 'delivered' }) },
    () => Date.parse('2026-12-21T09:00:00Z'),
    undefined,
    (id) =>
      f.work.get(id).then(
        () => true,
        () => false,
      ),
  );
  const reminderDeps = { root: f.root, items: f.work, analysis: localAnalysis, raws: f.raws };
  await reminders.scan(
    (settings, now) => scanWorkReminders(reminderDeps, settings, now, reminderSignal),
    reminderSignal,
  );
  assert.match(JSON.stringify(await reminders.read(true)), new RegExp(SENTINEL));

  const workUrl = http + '/api/work-items/' + id;
  const historyUrl = workUrl + '/analysis-runs';
  assert.match(await (await fetch(historyUrl)).text(), new RegExp(SENTINEL));
  f.sources.set(clean.id, 'broken');
  const unavailableHistory = await fetch(historyUrl);
  assert.equal(unavailableHistory.status, 403);
  assert.deepEqual(await unavailableHistory.json(), { error: { code: 'SOURCE_RESTRICTED' } });
  f.sources.delete(clean.id);

  const proof = await readFile(f.rawFile(b.id), 'utf8');
  await writeFile(f.rawFile(b.id), proof.replace('---\n', '---\n' + yaml.dump({ origin })));
  assert.equal((await f.raws.get(b.id))?.origin?.processing_policy, 'meeting_local_only');
  const listing = await fetch(http + '/api/work-items');
  assert.equal(listing.status, 200);
  const listText = await listing.text();
  assert.doesNotMatch(listText, new RegExp(SENTINEL + '|' + id));
  for (const [url, method] of [
    [workUrl, 'GET'],
    [workUrl, 'PUT'],
    [workUrl, 'DELETE'],
    [historyUrl, 'GET'],
    [historyUrl + '/' + run.id + '/basis-review', 'POST'],
    [workUrl + '/screenshots/' + randomUUID(), 'GET'],
  ]) {
    const response = await fetch(url, {
      method,
      ...(method !== 'GET'
        ? {
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(method === 'POST' ? {} : { baseRevision: 1 }),
          }
        : {}),
    });
    assert.equal(response.status, 403, method);
    const body = await response.text();
    assert.deepEqual(JSON.parse(body), { error: { code: 'SOURCE_RESTRICTED' } });
    assert.doesNotMatch(body, new RegExp(SENTINEL + '|currentRevision'));
  }
  const uploaded = await fetch(workUrl + '/screenshots', { method: 'POST', body: new FormData() });
  assert.equal(uploaded.status, 403);
  assert.deepEqual(await uploaded.json(), { error: { code: 'SOURCE_RESTRICTED' } });
  assert.doesNotMatch(JSON.stringify(await reminders.read(true)), new RegExp(SENTINEL));
  await reminders.scan(
    (settings, now) => scanWorkReminders(reminderDeps, settings, now, reminderSignal),
    reminderSignal,
  );
  assert.doesNotMatch(JSON.stringify(await reminders.read(true)), new RegExp(SENTINEL));
  assert.equal((await f.work.getStored(id)).revision, work.revision);
  await assert.rejects(localAnalysis.basisReviews.start(id, run.id, {}), { status: 403 });
  assert.equal(mockCalls, 1);
  assert.doesNotMatch(JSON.stringify(await today()), new RegExp(SENTINEL));
  const forbidden = await analysis([clean.id]);
  assert.equal(forbidden.status, 403);
  assert.equal(f.providerCalls(), 0);
  const second = await (await fetch(http + '/api/product-blueprints/' + other.id)).json();
  assert.deepEqual(second.sources.workItems, [{ id, available: false }]);
  assert.doesNotMatch(JSON.stringify(second), new RegExp(SENTINEL));
  const restricted = await f.blueprints.get(blueprint.id);
  for (const payload of [
    JSON.stringify(restricted),
    exportPrd(restricted),
    exportBlueprint(restricted),
    JSON.stringify((await f.visibility.weeklySources()).sources),
    JSON.stringify(await f.snapshots.get(other.id, snapshot.id)),
  ])
    assert.doesNotMatch(payload, new RegExp(SENTINEL));
  assert.equal((await f.snapshots.get(other.id, snapshot.id)).available, false);
  await assert.rejects(f.store.feedback(id), { status: 403 });
  assert.deepEqual((await f.work.scanForReminders()).items.find((entry) => entry.id === id)?.rawIds, [
    clean.id,
    a.id,
    b.id,
  ]);
});

test('operation log reconciles completion, before state and unrelated edits using disk bytes', async (t) => {
  const f = await fixture(t);
  const [raw, other] = await Promise.all([f.raw(), f.raw()]);
  const target = await f.topic([], [raw.id], '目标');
  const source = await f.topic([], [other.id], '来源');
  const originalBytes = await readFile(f.topicFile(target.id));
  const sourceBytes = await readFile(f.topicFile(source.id));
  const merge = {
    operationId: randomUUID(),
    targetId: target.id,
    sourceIds: [source.id],
    title: '合并',
    baseRevisions: { [target.id]: target.revision, [source.id]: source.revision },
  };
  await f.store.merge(merge);
  const op = await readJsonFile<InsightOperation>(f.opFile(merge.operationId));
  assert.equal(op?.kind, 'merge');
  if (op?.kind !== 'merge') assert.fail();
  await f.interrupt(merge.operationId, { ...op, stage: 'prepared' });
  await f.makeStore().initialize();
  assert.equal((await readJsonFile<InsightOperation>(f.opFile(merge.operationId)))?.stage, 'applied');
  assert.equal((await f.store.merge(merge)).uniqueRawCount, 2);
  await writeFile(f.topicFile(target.id), originalBytes);
  await writeFile(f.topicFile(source.id), sourceBytes);
  await f.interrupt(merge.operationId, { ...op, stage: 'prepared' });
  await f.makeStore().initialize();
  assert.equal((await readJsonFile<InsightOperation>(f.opFile(merge.operationId)))?.stage, 'aborted');
  const merged = await f.store.merge(merge);
  const edited = { ...JSON.parse(sourceBytes.toString()), revision: 2 };
  await writeJsonAtomic(f.topicFile(source.id), edited);
  const done = await readJsonFile<InsightOperation>(f.opFile(merge.operationId));
  await f.interrupt(merge.operationId, { ...done, stage: 'prepared' });
  await f.makeStore().initialize();
  assert.equal((await readJsonFile<InsightOperation>(f.opFile(merge.operationId)))?.stage, 'conflict');
  assert.equal(
    await readFile(f.topicFile(source.id), 'utf8')
      .then(JSON.parse)
      .then(({ revision }) => revision),
    2,
  );

  const input = {
    operationId: randomUUID(),
    baseRevision: merged.revision,
    newTitle: '拆开',
    moveWorkItemIds: [],
    moveRawIds: [raw.id],
  };
  const before = await readFile(f.topicFile(target.id));
  const split = await f.store.split(target.id, input);
  const splitOp = await readJsonFile<InsightOperation>(f.opFile(input.operationId));
  assert.equal(splitOp?.kind, 'split');
  for (const stage of ['prepared', 'committed_primary']) {
    await writeFile(f.topicFile(target.id), before);
    await f.interrupt(input.operationId, { ...splitOp, stage });
    await f.makeStore().get(target.id);
    assert.deepEqual(await f.store.split(target.id, input), split);
  }
  await f.interrupt(input.operationId, { ...splitOp, stage: 'committed_primary' });
  await f.makeStore().initialize();
  assert.equal((await readJsonFile<InsightOperation>(f.opFile(input.operationId)))?.stage, 'applied');
});

test('verification staging is invisible before commit and verified before publishing', async (t) => {
  const f = await fixture(t);
  const raw = await f.raw();
  const topic = await f.topic([], [raw.id], '验证主题');
  const { blueprint } = await f.blueprints.create({ title: '验证构想' });
  const bpBefore = await readFile(f.bpFile(blueprint.id));
  const topicBefore = await readFile(f.topicFile(topic.id));
  const request = {
    operationId: randomUUID(),
    insightBaseRevision: topic.revision,
    blueprintId: blueprint.id,
    blueprintBaseRevision: blueprint.revision,
    questionText: SENTINEL,
    severity: 'low' as const,
  };
  const first = await f.store.startVerification(topic.id, request);
  const op = (await readJsonFile<InsightOperation>(f.opFile(request.operationId)))!;
  assert.equal(op.kind, 'start-verification');
  if (op.kind !== 'start-verification') assert.fail();
  const id = first.verificationWorkItemId!;
  const workBytes = await readFile(f.workFile(id));
  assert.equal(jsonSha(JSON.parse(workBytes.toString())), op.expectedWorkItemSha256);
  assert.doesNotMatch(await readFile(f.opFile(request.operationId), 'utf8'), new RegExp(SENTINEL));
  const blueprintCommitted = await readFile(f.bpFile(blueprint.id));
  await writeFile(f.topicFile(topic.id), topicBefore);
  await writeFile(f.bpFile(blueprint.id), bpBefore);
  await rm(f.workFile(id));
  await writeJsonAtomic(f.stagingFile(request.operationId), JSON.parse(workBytes.toString()));
  assert.equal((await f.work.list()).length, 0);
  await f.interrupt(request.operationId, { ...op, stage: 'prepared' });
  await f.makeStore().initialize();
  assert.equal((await readJsonFile<InsightOperation>(f.opFile(request.operationId)))?.stage, 'aborted');
  await assert.rejects(readFile(f.stagingFile(request.operationId)), { code: 'ENOENT' });
  await assert.rejects(readFile(f.workFile(id)), { code: 'ENOENT' });

  await writeFile(f.bpFile(blueprint.id), blueprintCommitted);
  for (const useStaging of [true, false]) {
    await rm(f.workFile(id), { force: true });
    await writeFile(f.topicFile(topic.id), topicBefore);
    await f.interrupt(request.operationId, { ...op, stage: 'prepared' });
    if (useStaging) await writeJsonAtomic(f.stagingFile(request.operationId), JSON.parse(workBytes.toString()));
    await f.makeStore().initialize();
    assert.deepEqual(await readFile(f.workFile(id)), workBytes);
    assert.deepEqual(await f.store.startVerification(topic.id, request), first);
  }
  await f.interrupt(request.operationId, { ...op, stage: 'committed_primary' });
  await f.makeStore().initialize();
  assert.equal((await readJsonFile<InsightOperation>(f.opFile(request.operationId)))?.stage, 'applied');

  await writeFile(f.topicFile(topic.id), topicBefore);
  await f.interrupt(request.operationId, { ...op, stage: 'prepared' });
  await writeJsonAtomic(f.workFile(id), { ...JSON.parse(workBytes.toString()), title: '归属不符' });
  await f.makeStore().initialize();
  assert.equal((await readJsonFile<InsightOperation>(f.opFile(request.operationId)))?.stage, 'conflict');
  assert.match(await readFile(f.workFile(id), 'utf8'), /归属不符/);
});

test('HTTP gates precede JSON parsing and protect suggest, delete and guarded feedback', async (t) => {
  const f = await fixture(t);
  const raw = await f.raw();
  const item = await f.item([raw.id], '客户');
  const saved = await f.topic([item.id]);
  const base = (await f.serve()) + '/api/work-insights';
  const cross = await fetch(base + '/suggest', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://out-of-scope.invalid', ...tokenHeader },
    body: '{',
  });
  assert.equal(cross.status, 403);
  assert.equal(cross.headers.get('cache-control'), 'no-store');
  assert.equal((await fetch(base + '/sources')).status, 200);
  assert.equal((await fetch(base + '/work-items/' + item.id)).status, 200);
  for (const [method, suffix] of [
    ['POST', '/suggest'],
    ['DELETE', '/' + saved.id],
  ]) {
    assert.equal((await fetch(base + suffix, { method, body: '{}', headers: tokenHeader })).status, 415);
    assert.equal(
      (await fetch(base + suffix, { method, body: '{}', headers: { 'content-type': 'application/json' } })).status,
      403,
    );
  }
  f.sources.set(raw.id, 'restricted');
  const forbidden = await fetch(base + '/work-items/' + item.id);
  assert.equal(forbidden.status, 403);
  assert.doesNotMatch(await forbidden.text(), new RegExp(SENTINEL));
  const deleted = await fetch(base + '/' + saved.id, {
    method: 'DELETE',
    headers: { ...tokenHeader, 'content-type': 'application/json' },
    body: JSON.stringify({ baseRevision: saved.revision }),
  });
  assert.deepEqual(await deleted.json(), { deleted: true });
  assert.ok(await f.work.get(item.id));
});

test('ordinary association requires the exact blueprint hash, with existing links and no new work item', async (t) => {
  const f = await fixture(t);
  const raw = await f.raw();
  const topic = await f.topic([], [raw.id]);
  const initial = (await f.blueprints.create({ title: '构想' })).blueprint;
  const { blueprint: before } = await f.blueprints.update(initial.id, {
    section: 'links',
    baseRevision: initial.revision,
    data: { rawIds: [raw.id], wikiIds: [], workItemIds: [] },
  });
  const beforeBytes = await readFile(f.bpFile(before.id));
  const oldTopic = await readFile(f.topicFile(topic.id));
  const args = {
    operationId: randomUUID(),
    blueprintId: before.id,
    blueprintBaseRevision: before.revision,
    insightBaseRevision: topic.revision,
  };
  let release!: () => void;
  let primaryWritten!: () => void;
  const primary = new Promise<void>((resolve) => {
    primaryWritten = resolve;
  });
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const prepare = f.blueprints.prepareInsightLink.bind(f.blueprints);
  const pauseCommit = t.mock.method(
    f.blueprints,
    'prepareInsightLink',
    async (...params: Parameters<typeof prepare>) => {
      const plan = await prepare(...params);
      return {
        ...plan,
        async commit() {
          await plan.commit();
          primaryWritten();
          await hold;
        },
      };
    },
  );
  const linking = f.store.linkBlueprint(topic.id, args);
  await primary;
  let finishedReading = false;
  const reading = f.store.get(topic.id).then((value) => {
    finishedReading = true;
    return value;
  });
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(finishedReading, false);
  } finally {
    release();
  }
  const receipt = await linking;
  assert.equal((await reading).blueprintLinks[0].blueprintId, before.id);
  pauseCommit.mock.restore();
  const committed = await readFile(f.bpFile(before.id));
  const op = await readJsonFile<InsightOperation>(f.opFile(args.operationId));
  await writeFile(f.topicFile(topic.id), oldTopic);
  await writeFile(f.bpFile(before.id), beforeBytes);
  await f.interrupt(args.operationId, { ...op, stage: 'prepared' });
  await f.makeStore().initialize();
  assert.equal((await readJsonFile<InsightOperation>(f.opFile(args.operationId)))?.stage, 'aborted');
  assert.deepEqual(await readFile(f.topicFile(topic.id)), oldTopic);

  await writeFile(f.bpFile(before.id), committed);
  await f.interrupt(args.operationId, { ...op, stage: 'prepared' });
  await f.makeStore().initialize();
  assert.deepEqual(await f.store.linkBlueprint(topic.id, args), receipt);
  assert.deepEqual(await f.work.list(), []);
  assert.equal((await f.store.get(topic.id)).blueprintLinks.length, 1);
  await f.interrupt(args.operationId, { ...op, stage: 'committed_primary' });
  await f.makeStore().initialize();
  assert.equal((await readJsonFile<InsightOperation>(f.opFile(args.operationId)))?.stage, 'applied');

  const safe = await f.raw();
  const after = await f.store.get(topic.id);
  await f.store.update(topic.id, after.revision, { title: after.title, workItemIds: [], directRawIds: [safe.id] });
  f.sources.set(raw.id, 'invalid');
  const restricted = await f.store.get(topic.id);
  assert.equal(restricted.restrictedClosed, true);
  assert.deepEqual(restricted.blueprintLinks, []);
});

test('read errors in present work files stay out of hidden deletion and interrupted batches resume', async (t) => {
  const f = await fixture(t);
  const [raw, secondRaw] = await Promise.all([f.raw(), f.raw()]);
  const item = await f.item([raw.id]);
  const mixed = await f.topic([item.id], [secondRaw.id]);
  const first = await f.topic([], [raw.id]);
  const backup = await readFile(f.topicFile(first.id));
  const second = await f.topic([], [secondRaw.id]);
  const secondBackup = await readFile(f.topicFile(second.id));
  f.sources.set(raw.id, 'restricted');
  f.sources.set(secondRaw.id, 'missing');
  await writeFile(f.workFile(item.id), '{ corrupt');
  const listing = await f.store.list();
  assert.equal(listing.hiddenCount, 2);
  assert.equal(listing.readErrorCount, 1);
  const request = { operationId: randomUUID(), expectedCount: 2, hiddenBatchToken: listing.hiddenBatchToken };
  await f.store.pruneHidden(request);
  const op = await readJsonFile<InsightOperation>(f.opFile(request.operationId));
  for (const count of [2, 1, 0]) {
    if (count > 0) await writeFile(f.topicFile(first.id), backup);
    if (count > 1) await writeFile(f.topicFile(second.id), secondBackup);
    await f.interrupt(request.operationId, { ...op, stage: 'prepared' });
    await f.makeStore().initialize();
    assert.deepEqual(await f.store.pruneHidden(request), { deletedCount: 2 });
    assert.equal((await readJsonFile<InsightOperation>(f.opFile(request.operationId)))?.stage, 'applied');
  }
  assert.ok(await readFile(f.topicFile(mixed.id)));
  assert.deepEqual((await f.store.sources()).workItems, []);
});

test('blueprint source, verification slot and pain capacities reject before writing', async (t) => {
  const f = await fixture(t);
  const raw = await f.raw();
  const topic = await f.topic([], [raw.id]);
  const example = await f.item([]);
  const { blueprint } = await f.blueprints.create({ title: '容量测试' });
  const sameRaw = await Promise.all(Array.from({ length: 100 }, (_, i) => f.raw('资料 ' + i)));
  const records = await Promise.all(
    Array.from({ length: 50 }, async () => {
      const id = randomUUID();
      await writeJsonAtomic(f.workFile(id), { ...example, id });
      return id;
    }),
  );
  for (const [tag, links, pains] of [
    ['raw', { rawIds: sameRaw.map(({ id }) => id), wikiIds: [], workItemIds: [] }, []],
    ['work', { rawIds: [], wikiIds: [], workItemIds: records }, []],
    [
      'pain',
      { rawIds: [], wikiIds: [], workItemIds: [] },
      Array.from({ length: 200 }, () => ({ id: randomUUID(), kind: 'question', severity: 'low', text: '手工问题' })),
    ],
  ] as const) {
    await writeJsonAtomic(f.bpFile(blueprint.id), { ...blueprint, links, pains });
    const before = await readFile(f.bpFile(blueprint.id));
    const operationId = randomUUID();
    const input = {
      operationId,
      insightBaseRevision: topic.revision,
      blueprintBaseRevision: blueprint.revision,
      blueprintId: blueprint.id,
      severity: 'medium' as const,
      questionText: SENTINEL,
    };
    await assert.rejects(
      tag === 'raw' ? f.store.linkBlueprint(topic.id, input) : f.store.startVerification(topic.id, input),
      { code: 'INVALID_PRODUCT_BLUEPRINT' },
    );
    assert.deepEqual(await readFile(f.bpFile(blueprint.id)), before);
    await assert.rejects(readFile(f.opFile(operationId)), { code: 'ENOENT' });
  }
  assert.equal((await f.work.list()).length, 51);
});

async function withAppServer(
  t: TestContext,
  f: { root: string; temp: string },
  check: (http: string) => Promise<void>,
) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(FMCG_LLM_|EMBEDDING_)/.test(key)));
  const production = process.env.INSIGHT_PRODUCTION_PROBE === '1';
  const launched = performance.now();
  const child = fork('server/index.ts', production ? ['--production'] : [], {
    execArgv: ['--import', 'tsx', '--import', new URL('../scripts/core02-edge-port.mjs', import.meta.url).href],
    env: { ...env, FMCG_DATA_DIR: f.root, FMCG_PORT: '0', FMCG_LLM_CONFIG_FILE: path.join(f.temp, 'absent.env') },
    silent: true,
  });
  child.stdout?.resume();
  const errors: Buffer[] = [];
  child.stderr?.on('data', (chunk: Buffer) => errors.push(chunk));
  const exited = once(child, 'exit');
  try {
    const [ready] = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(45_000) }),
      exited.then(() => {
        assert.fail('Server exited before startup: ' + Buffer.concat(errors).toString());
      }),
    ]);
    t.diagnostic(
      (production ? 'Production' : 'Development') + ' startup ms: ' + Math.round(performance.now() - launched),
    );
    const http = 'http://127.0.0.1:' + ready.port;
    await check(http);
  } finally {
    child.kill();
    await exited;
  }
}

test('startup only reconciles pending logs when the terminal ledger exceeds the scan budget', async (t) => {
  const f = await fixture(t);
  const at = new Date().toISOString();
  const targets = [{ id: randomUUID(), expectedRevision: 1 }];
  const hiddenBatchToken = jsonSha(targets);
  const terminalId = randomUUID();
  const args = { operationId: terminalId, hiddenBatchToken, expectedCount: 1 };
  const makeOperation = (operationId: string, stage: 'applied' | 'prepared'): InsightOperation => ({
    operationId,
    stage,
    kind: 'prune-hidden',
    updatedAt: at,
    hiddenBatchToken,
    targets,
    requestDigest: jsonSha(['prune-hidden', { ...args, operationId }]),
  });
  const ids = Array.from({ length: 10_000 }, () => randomUUID()).concat(terminalId);
  await mkdir(path.dirname(f.opFile(terminalId)), { recursive: true });
  for (let offset = 0; offset < ids.length; offset += 64) {
    await Promise.all(
      ids.slice(offset, offset + 64).map((id) => {
        const terminal = makeOperation(id, 'applied');
        assert.equal(validInsightOperation(terminal, id), true);
        return writeFile(f.opFile(id), JSON.stringify(terminal));
      }),
    );
  }
  const pendingId = randomUUID();
  await writeJsonAtomic(f.pendingFile(pendingId), makeOperation(pendingId, 'prepared'));
  await writeJsonAtomic(f.pendingFile(terminalId), makeOperation(terminalId, 'prepared'));
  const terminalBytes = await readFile(f.opFile(terminalId));
  const started = performance.now();
  const reboot = f.makeStore();
  await reboot.initialize();
  t.diagnostic('Store initialization ms: ' + Math.round(performance.now() - started));
  assert.equal((await readJsonFile<InsightOperation>(f.opFile(pendingId)))?.stage, 'applied');
  assert.deepEqual(await readdir(path.dirname(f.pendingFile(pendingId))), []);
  assert.deepEqual(await readFile(f.opFile(terminalId)), terminalBytes);
  assert.deepEqual(await reboot.pruneHidden(args), { deletedCount: 1 });

  const onBoot = randomUUID();
  await writeJsonAtomic(f.pendingFile(onBoot), makeOperation(onBoot, 'prepared'));
  await withAppServer(t, f, async (http) => {
    const { writeToken } = await (await fetch(http + '/api/weekly-plans/session')).json();
    const replay = await fetch(http + '/api/work-insights/prune-hidden', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-fmcg-weekly-plan-token': writeToken },
      body: JSON.stringify(args),
    });
    assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), { deletedCount: 1 });
    assert.equal((await readJsonFile<InsightOperation>(f.opFile(onBoot)))?.stage, 'applied');
    assert.deepEqual(await readdir(path.dirname(f.pendingFile(onBoot))), []);
  });

  await writeFile(f.pendingFile(randomUUID()), '{bad JSON');
  await assert.rejects(f.makeStore().initialize(), { code: 'INSIGHT_OPERATIONS_UNAVAILABLE' });
});

async function checkCachedReminderSources(t: TestContext, cases: Array<'deleted' | 'damaged' | 'revoked'>) {
  const f = await fixture(t);
  await withAppServer(t, f, async (http) => {
    const { writeToken: insightsToken } = await (await fetch(http + '/api/weekly-plans/session')).json();
    const { writeToken: automationToken } = await (await fetch(http + '/api/automation/status')).json();
    const request = (route: string, method: string, body: object, headers?: Record<string, string>) =>
      fetch(http + route, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
    const remindersUrl = '/api/automation/reminders';
    const reminderHeaders = { 'x-fmcg-automation-token': automationToken };
    const control = await f.item([]);
    await f.work.update(control.id, { baseRevision: control.revision, followUpOn: '2026-01-01' });

    const guarded = [];
    for (const variant of cases) {
      const [original, clean] = await Promise.all([f.raw(), f.raw()]);
      const topic = await f.topic([], [original.id], '库存测试');
      const blueprint = (await f.blueprints.create({ title: '库存测试' })).blueprint;
      const question = SENTINEL + '-' + variant;
      const started = await request(
        '/api/work-insights/' + topic.id + '/start-verification',
        'POST',
        {
          operationId: randomUUID(),
          insightBaseRevision: topic.revision,
          blueprintId: blueprint.id,
          blueprintBaseRevision: blueprint.revision,
          questionText: question,
          severity: 'medium',
        },
        { 'x-fmcg-weekly-plan-token': insightsToken },
      );
      assert.equal(started.status, 200);
      const { verificationWorkItemId: id } = await started.json();
      const workUrl = '/api/work-items/' + id;
      const updated = await request(workUrl, 'PUT', { baseRevision: 1, rawIds: [clean.id], followUpOn: '2026-01-01' });
      assert.equal(updated.status, 200);
      const work = await updated.json();
      assert.deepEqual(work.rawIds, [clean.id]);
      assert.deepEqual(work.guardRawIds, [original.id]);
      guarded.push({ variant, id, original, workUrl, question, revision: work.revision });
    }

    const reminders = new RemindersStore(f.root, { send: async () => ({ deliveryStatus: 'delivered' }) });
    const analysis = new WorkAnalysisRuns(
      f.root,
      (id) => f.work.get(id),
      f.raws,
      async () => assert.fail('Reminder scanning must remain model-free'),
    );
    const signal = new AbortController().signal;
    await reminders.scan(
      (settings, now) =>
        scanWorkReminders({ root: f.root, items: f.work, raws: f.raws, analysis }, settings, now, signal),
      signal,
    );
    const initialResponse = await fetch(http + remindersUrl);
    assert.equal(initialResponse.status, 200);
    const initial = (await initialResponse.json()) as Awaited<ReturnType<RemindersStore['read']>>;
    const controlReminder = initial.items.find((item) => item.itemId === control.id && item.kind === 'due_follow_up');
    assert.ok(controlReminder);
    const reminderFile = path.join(f.root, 'state', 'automation', 'reminders.json');

    for (const { variant, id, original, workUrl, question, revision } of guarded) {
      const cached = initial.items.find((item) => item.itemId === id && item.kind === 'due_follow_up');
      assert.ok(cached);
      assert.ok(cached.itemTitle.includes(question));
      assert.equal(cached.status, 'unread');
      const before = await readFile(reminderFile);
      if (variant === 'deleted') {
        const deleted = await request(workUrl, 'DELETE', { baseRevision: revision });
        assert.equal(deleted.status, 200);
        assert.equal((await fetch(http + workUrl)).status, 404);
      }
      if (variant === 'damaged') await writeFile(f.workFile(id), '{broken');
      else {
        const rawFile = f.rawFile(original.id);
        const rawText = await readFile(rawFile, 'utf8');
        await writeFile(rawFile, rawText.replace('---\n', '---\n' + yaml.dump({ origin })));
        assert.equal((await f.raws.get(original.id))?.origin?.processing_policy, 'meeting_local_only');
      }

      for (const suffix of ['', '?status=all']) {
        const read = await fetch(http + remindersUrl + suffix);
        assert.equal(read.status, 200);
        const body = await read.text();
        const view = JSON.parse(body) as typeof initial;
        assert.ok(view.items.some((item) => item.id === controlReminder.id));
        assert.ok(view.items.every((item) => item.itemId !== id));
        assert.equal(body.includes(question), false);
      }
      for (const action of ['ack', 'snooze']) {
        const response = await request(remindersUrl + '/' + cached.id + '/' + action, 'POST', {}, reminderHeaders);
        assert.equal(response.status, 403, variant + ' ' + action);
        const body = await response.text();
        assert.equal(JSON.parse(body).error.code, 'SOURCE_RESTRICTED');
        assert.equal(body.includes(question), false);
        assert.deepEqual(await readFile(reminderFile), before);
      }
    }

    const controlAck = await request(remindersUrl + '/' + controlReminder.id + '/ack', 'POST', {}, reminderHeaders);
    assert.equal(controlAck.status, 200);
    const body = await controlAck.text();
    assert.equal(body.includes(SENTINEL), false);
    const view = JSON.parse(body) as typeof initial;
    assert.equal(view.items.find((item) => item.id === controlReminder.id)?.status, 'acknowledged');
  });
}

test('cached reminder HTTP hides deleted and damaged work and forbids stale ID writes', (t) =>
  checkCachedReminderSources(t, ['deleted', 'damaged']));

test('cached reminder HTTP rejects ack and snooze after revocation with work still present', (t) =>
  checkCachedReminderSources(t, ['revoked']));
