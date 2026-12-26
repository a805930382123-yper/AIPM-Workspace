import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { PlannerStore } from '../services/planner/store.ts';
import type { PlannerCommand, PlannerRequest } from '../services/planner/types.ts';
import { StorageError } from '../services/storage/files.ts';
import { RecoveryRegistry } from '../services/storage/recovery.ts';
import type { WeeklyTask } from '../services/weekly-plans/types.ts';

const now = new Date('2026-12-27T16:00:00Z');
const today = '2026-12-28';

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-p1b-planner-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const weekly = {
    tasks: [] as WeeklyTask[],
    available: true,
    async plannerSnapshot(): Promise<{ revision: string; tasks: WeeklyTask[] }> {
      if (!this.available) throw new Error('sensitive internal path');
      return { revision: 'week-1', tasks: this.tasks };
    },
    async execute(): Promise<never> {
      assert.fail('local commands must never mutate the weekly plan');
    },
  };
  const reopen = () => new PlannerStore(root, weekly);
  const store = reopen();
  const view = () => store.get('2026-12-22', '2027-01-08', now);
  async function request(command: PlannerCommand): Promise<PlannerRequest> {
    const { revision, weeklyRevision } = await view();
    return { baseRevision: revision, baseWeeklyRevision: weeklyRevision, operationId: randomUUID(), command };
  }
  const run = async (command: PlannerCommand) => store.execute(await request(command), now);
  return { root, store, reopen, view, request, run, weekly };
}

const fails = (status: number) => (error: unknown) => error instanceof StorageError && error.status === status;

test('P1b empty calendar reads do not write, and new local items survive a restart and duplicate submit', async (t) => {
  const f = await fixture(t);
  const empty = await f.view();
  assert.equal(empty.today, today);
  assert.deepEqual(empty.items, []);
  assert.deepEqual(empty.stats, { todayOpen: 0, todayMeetings: 0, weekDone: 0 });
  assert.deepEqual(await readdir(f.root), []);

  const input = await f.request({ type: 'create', title: '  核对报表  ', date: today });
  const [first, retry] = await Promise.all([f.store.execute(input, now), f.store.execute(input, now)]);
  assert.equal(first.replayed, false);
  assert.ok(first.id);
  assert.deepEqual(retry, { replayed: true, id: first.id });
  assert.deepEqual(await f.reopen().execute(input, now), retry);
  await assert.rejects(
    f.store.execute({ ...input, command: { type: 'create', title: '其他', date: today } }, now),
    fails(409),
  );

  const view = await f.reopen().get(today, today, now);
  assert.deepEqual(view.items, [
    {
      id: first.id,
      title: '核对报表',
      source: 'local',
      date: today,
      time: null,
      kind: 'task',
      done: false,
      completedAt: null,
    },
  ]);
  assert.deepEqual(view.stats, { todayOpen: 1, todayMeetings: 0, weekDone: 0 });
});

test('P1b local moves append, time edits keep order, completion leaves a restorable calendar entry', async (t) => {
  const f = await fixture(t);
  const oldDate = '2026-12-27';
  const { id: work } = await f.run({ type: 'create', title: '核对报表', date: today });
  const { id: meeting } = await f.run({ type: 'create', title: '同步会', date: today, kind: 'meeting' });
  const { id: overdue } = await f.run({ type: 'create', title: '上周安排', date: oldDate });
  assert.ok(work && meeting && overdue);
  assert.deepEqual(
    (await f.view()).overdue.map(({ id }) => id),
    [overdue],
  );
  assert.deepEqual((await f.view()).stats, { todayOpen: 2, todayMeetings: 1, weekDone: 0 });
  const entryIds = async () => (await f.reopen().get(today, today, now)).items.map(({ id }) => id);

  const stale = await f.request({ type: 'edit', id: work, title: '旧编辑', date: today, time: null, kind: 'task' });
  await f.run({ type: 'order', date: today, ids: [meeting, work] });
  await assert.rejects(f.store.execute(stale, now), fails(409));
  await f.run({ type: 'edit', id: work, title: '核报表', date: today, time: '06:30', kind: 'task' });
  assert.deepEqual(await entryIds(), [meeting, work]);

  await f.run({ type: 'move', id: overdue, date: today });
  await f.run({ type: 'complete', id: work, done: true });
  assert.deepEqual(await entryIds(), [meeting, work, overdue]);
  const done = await f.view();
  assert.equal(done.items.find(({ id }) => id === work)?.completedAt, '2026-12-27T16:00:00.000Z');
  assert.deepEqual(done.stats, { todayOpen: 2, todayMeetings: 1, weekDone: 1 });

  await assert.rejects(f.run({ type: 'order', date: today, ids: [meeting, work, overdue] }), fails(409));
  await f.run({ type: 'order', date: today, ids: [overdue, meeting] });
  await f.run({ type: 'complete', id: work, done: false });
  assert.deepEqual(await entryIds(), [overdue, work, meeting]);
  await f.run({ type: 'remove', id: overdue });
  assert.deepEqual(await entryIds(), [work, meeting]);
  assert.deepEqual((await f.view()).stats, { todayOpen: 2, todayMeetings: 1, weekDone: 0 });
});

test('P1b malformed local storage is reported for recovery and a failed write preserves its bytes', async (t) => {
  const f = await fixture(t);
  await f.run({ type: 'create', title: '备份日程', date: today });
  const cached = await f.request({ type: 'create', title: '第二条日程', date: today });
  const directory = path.join(f.root, 'state', 'planner');
  const [name] = await readdir(directory);
  const filename = path.join(directory, name);
  const backup = await readFile(filename);
  const registry = new RecoveryRegistry(f.root);
  for (const [contents, reason] of [
    ['{"schemaVersion":1}', 'shape'],
    ['{', 'parse'],
  ] as const) {
    await writeFile(filename, contents);
    const detected = await registry.scan();
    assert.ok(detected.items.some((issue) => issue.kind === 'planner' && issue.reason === reason));
    await assert.rejects(f.view(), fails(500));
    await assert.rejects(f.store.execute(cached, now), fails(500));
    assert.equal(await readFile(filename, 'utf8'), contents);
  }
  await writeFile(filename, backup);
  assert.deepEqual((await registry.scan()).items, []);
  assert.deepEqual(
    (await f.reopen().get(today, today, now)).items.map(({ title }) => title),
    ['备份日程'],
  );
});

test('P1b preserves a damaged calendar under a noncanonical filename on case-sensitive and case-insensitive disks', async (t) => {
  const f = await fixture(t);
  const create = await f.request({ type: 'create', title: '不可覆盖损坏记录', date: today });
  const directory = path.join(f.root, 'state', 'planner');
  await mkdir(directory, { recursive: true });
  const filename = path.join(directory, 'calendar.JSON');
  const damaged = '{damaged';
  await writeFile(filename, damaged);

  await assert.rejects(f.store.execute(create, now), fails(500));
  await assert.rejects(f.view(), fails(500));
  assert.equal(await readFile(filename, 'utf8'), damaged);
  assert.deepEqual(await readdir(directory), ['calendar.JSON']);
  const registry = new RecoveryRegistry(f.root);
  assert.ok((await registry.scan()).items.some(({ kind, reason }) => kind === 'planner' && reason === 'parse'));

  await rm(filename);
  assert.deepEqual((await registry.scan()).items, []);
  assert.deepEqual((await f.view()).items, []);
  assert.equal((await f.store.execute(create, now)).replayed, false);
  assert.deepEqual(await readdir(directory), ['calendar.json']);
});

test('P1b validates complete dates, optional clock times and the inclusive range before any write', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.store.get('2028-02-29', '2028-02-29', now)).from, '2028-02-29');
  assert.equal((await f.store.get('2026-12-25', '2026-12-26', new Date('2026-12-25T15:59:59Z'))).today, '2026-12-25');
  assert.equal((await f.store.get('2026-12-25', '2026-12-26', new Date('2026-12-25T16:00:00Z'))).today, '2026-12-26');
  for (const [from, to] of [
    ['2026-02-29', today],
    ['2026-12-1', today],
    [today, '2026-12-25'],
    ['2026-12-21', '2027-02-01'],
  ])
    await assert.rejects(f.store.get(from, to, now), fails(400));

  const valid = await f.request({ type: 'create', title: '本地安排', date: today, time: '23:59' });
  for (const change of [
    { date: '2026-12-32' },
    { title: '  ' },
    { time: '24:00' },
    { time: '9:05' },
    { time: '12:30\n' },
    { time: '12:30Z' },
    { kind: 'reminder' },
    { completedAt: now.toISOString() },
  ])
    await assert.rejects(f.store.execute({ ...valid, command: { ...valid.command, ...change } }, now), fails(400));
  assert.deepEqual(await readdir(f.root), []);
  assert.equal((await f.store.execute(valid, now)).replayed, false);
});

test('P1b mixed order rechecks visible tasks and remains usable without weekly sources', async (t) => {
  const f = await fixture(t);
  const task: WeeklyTask = {
    id: randomUUID(),
    ownerWeek: '2026-W53',
    scheduledWeek: '2026-W53',
    title: '已撤权时不可出现的标题',
    expectedOutput: '',
    actualOutput: '',
    estimateDays: 1,
    links: {},
    status: 'todo',
    history: [],
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  const weeklyId = 'weekly:' + task.id;
  f.weekly.tasks = [task];
  const { id: first } = await f.run({ type: 'create', title: '第一项', date: today });
  await f.run({ type: 'move', id: weeklyId, date: today });
  const { id: last } = await f.run({ type: 'create', title: '第三项', date: today });
  assert.ok(first && last);
  assert.deepEqual(
    (await f.view()).items.map(({ id }) => id),
    [first, weeklyId, last],
  );
  const staleOrder = await f.request({ type: 'order', date: today, ids: [last, first, weeklyId] });
  const directory = path.join(f.root, 'state', 'planner');
  const [name] = await readdir(directory);
  assert.ok(!(await readFile(path.join(directory, name), 'utf8')).includes(task.title));

  f.weekly.tasks = [];
  await assert.rejects(f.store.execute(staleOrder, now), fails(409));
  assert.ok(!JSON.stringify(await f.view()).includes(task.title));
  await assert.rejects(f.run({ type: 'move', id: weeklyId, date: '2026-12-29' }), fails(409));

  f.weekly.available = false;
  const degraded = await f.view();
  assert.equal(degraded.weeklyRevision, null);
  assert.ok(degraded.weeklyError);
  assert.ok(!degraded.weeklyError.includes('sensitive internal path'));
  assert.deepEqual(degraded.stats, { todayOpen: 2, todayMeetings: 0, weekDone: 0 });
  await f.run({ type: 'order', date: today, ids: [last, first] });
  await f.run({ type: 'edit', id: last, title: '仍可编辑', date: today, time: '09:00', kind: 'meeting' });
  await assert.rejects(f.run({ type: 'complete', id: weeklyId, done: true }), fails(503));

  f.weekly.tasks = [{ ...task, title: '恢复后的源标题' }];
  f.weekly.available = true;
  const restored = await f.view();
  assert.deepEqual(
    restored.items.map(({ id, title }) => [id, title]),
    [
      [last, '仍可编辑'],
      [weeklyId, '恢复后的源标题'],
      [first, '第一项'],
    ],
  );
  assert.deepEqual(restored.stats, { todayOpen: 3, todayMeetings: 1, weekDone: 0 });
  await f.run({ type: 'remove', id: weeklyId });
  const unscheduled = await f.view();
  assert.deepEqual(
    unscheduled.items.map(({ id }) => id),
    [last, first],
  );
  assert.deepEqual(unscheduled.unscheduled, [{ id: weeklyId, title: '恢复后的源标题', scheduledWeek: '2026-W53' }]);
});
