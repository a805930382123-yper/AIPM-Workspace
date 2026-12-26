import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { PlannerStore } from '../services/planner/store.ts';
import { JSON_SCAN_BUDGET } from '../services/storage/files.ts';
import { RecoveryRegistry } from '../services/storage/recovery.ts';

const day = '2026-12-28';
const now = new Date('2026-12-27T16:00:00Z');
const relative = path.join('state', 'planner', 'calendar.json');
const input = { text: '明天 巡店 [ID:source-a]\n整理待办', kind: 'task' } as const;

function open(root: string) {
  return new PlannerStore(root, {
    async plannerSnapshot() {
      return { revision: 'week', tasks: [] };
    },
    async execute(): Promise<never> {
      assert.fail('personal import must not mutate weekly records');
    },
  });
}

async function tempRoot(t: TestContext) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'aipm-p1c-import-backup-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

test('a v1 archive can be restored and imported, and a v2 archive keeps manual items, pending, source identities and receipts', async (t) => {
  const folder = await tempRoot(t);
  const root = path.join(folder, 'workspace');
  const store = open(root);
  const old = await store.get(day, day, now);
  const local = {
    baseRevision: old.revision,
    baseWeeklyRevision: old.weeklyRevision,
    operationId: randomUUID(),
    command: { type: 'create', title: '已有个人安排', date: day },
  };
  const { id } = await store.execute(local, now);
  assert.ok(id);
  const planned = await store.get(day, day, now);
  await store.execute(
    {
      baseRevision: planned.revision,
      baseWeeklyRevision: planned.weeklyRevision,
      operationId: randomUUID(),
      command: { type: 'complete', id, done: true },
    },
    now,
  );
  const before = await readFile(path.join(root, relative));
  assert.equal(JSON.parse(before.toString()).schemaVersion, 1);
  const archiveV1 = path.join(folder, 'before.json');
  await exportWorkspace(root, archiveV1);
  const { revision, today } = await store.previewWecom(input, now);
  assert.deepEqual(await readFile(path.join(root, relative)), before);
  const request = { ...input, revision, today, operationId: randomUUID(), selected: [1, 2] };
  const result = await store.confirmWecom(request, now);
  assert.deepEqual(result, { added: 1, updated: 0, removed: 0, pending: 1, skipped: 0, replayed: false });
  assert.equal(JSON.parse(await readFile(path.join(root, relative), 'utf8')).schemaVersion, 2);
  const archiveV2 = path.join(folder, 'after.json');
  await exportWorkspace(root, archiveV2);

  const restoredV2 = path.join(folder, 'restored-after');
  await restoreWorkspace(archiveV2, restoredV2);
  const upgraded = open(restoredV2);
  assert.deepEqual((await new RecoveryRegistry(restoredV2).scan()).items, []);
  assert.deepEqual(await readFile(path.join(restoredV2, relative)), await readFile(path.join(root, relative)));
  assert.deepEqual(await upgraded.get(day, '2026-12-29', now), await store.get(day, '2026-12-29', now));
  assert.deepEqual(await upgraded.localCompletions(), [
    { id, title: '已有个人安排', kind: 'task', completedAt: now.toISOString() },
  ]);
  assert.deepEqual(await upgraded.execute(local, now), { id, replayed: true });
  assert.deepEqual(await upgraded.confirmWecom(request, now), { ...result, replayed: true });
  const change = await upgraded.previewWecom({ ...input, text: '2026-12-30 巡店 [ID:source-a]' }, now);
  assert.equal(change.rows[0].status, 'changed');
  assert.deepEqual(change.rows[0].previous, { title: '巡店', date: '2026-12-29', time: null });

  const restoredV1 = path.join(folder, 'restored-before');
  await restoreWorkspace(archiveV1, restoredV1);
  assert.deepEqual(await readFile(path.join(restoredV1, relative)), before);
  assert.equal((await open(restoredV1).get(day, '2026-12-29', now)).items.length, 1);
  assert.deepEqual(await open(restoredV1).confirmWecom(request, now), result);
});

test('invalid v2 data and noncanonical calendar filenames block import without replacing bytes', async (t) => {
  const root = await tempRoot(t);
  const store = open(root);
  const { revision, today } = await store.previewWecom(input, now);
  const selection = { ...input, revision, today, operationId: randomUUID(), selected: [1] };
  await store.confirmWecom(selection, now);
  const file = path.join(root, relative);
  const valid = await readFile(file, 'utf8');
  const registry = new RecoveryRegistry(root);
  const malformed = JSON.parse(valid);
  malformed.entries[0].wecom = { key: 'raw-source-key' };
  for (const [invalid, reason] of [
    ['{', 'parse'],
    [JSON.stringify(malformed), 'shape'],
    [' '.repeat(JSON_SCAN_BUDGET.fileBytes + 1), 'read'],
  ]) {
    await writeFile(file, invalid);
    await assert.rejects(store.previewWecom(input, now), { status: 500 });
    await assert.rejects(store.confirmWecom(selection, now), { status: 500 });
    assert.equal(await readFile(file, 'utf8'), invalid);
    assert.ok((await registry.scan()).items.some((issue) => issue.kind === 'planner' && issue.reason === reason));
  }
  await writeFile(file, valid);
  const other = path.join(path.dirname(file), 'renaming.tmp');
  const alias = path.join(path.dirname(file), 'Calendar.JSON');
  await rename(file, other);
  await rename(other, alias);
  await assert.rejects(store.previewWecom(input, now), { status: 500 });
  await assert.rejects(store.confirmWecom(selection, now), { status: 500 });
  assert.deepEqual(await readdir(path.dirname(file)), ['Calendar.JSON']);
  assert.equal(await readFile(alias, 'utf8'), valid);
  assert.ok((await registry.scan()).items.some((issue) => issue.kind === 'planner' && issue.reason === 'shape'));
  await rename(alias, other);
  await rename(other, file);
  assert.deepEqual((await registry.scan()).items, []);
  assert.equal((await store.confirmWecom(selection, now)).replayed, true);
});

test('a valid nearly full calendar rejects the entire batch and preserves its existing revision and bytes', async (t) => {
  const root = await tempRoot(t);
  const file = path.join(root, relative);
  await mkdir(path.dirname(file), { recursive: true });
  const entry = { id: randomUUID(), date: day, title: '甲'.repeat(120), time: null, kind: 'task', completedAt: null };
  const state = { schemaVersion: 1, revision: randomUUID(), entries: [entry], operations: [] };
  const pretty = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
  const bytes = Buffer.byteLength(pretty(state));
  const increment = Buffer.byteLength(pretty({ ...state, entries: [entry, entry] })) - bytes;
  const count = 1 + Math.floor((JSON_SCAN_BUDGET.fileBytes - bytes) / increment);
  state.entries = Array.from({ length: count }, () => ({ ...entry, id: randomUUID() }));
  const before = pretty(state);
  await writeFile(file, before);
  const store = open(root);
  const { revision, today } = await store.previewWecom(input, now);
  await assert.rejects(
    store.confirmWecom({ ...input, revision, today, operationId: randomUUID(), selected: [1, 2] }, now),
    { code: 'PLANNER_CAPACITY', status: 409 },
  );
  assert.equal(await readFile(file, 'utf8'), before);
  assert.equal((await store.previewWecom(input, now)).revision, revision);
});
