import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { PlannerStore } from '../services/planner/store.ts';
import type { PlannerCommand, PlannerRequest, PlannerView } from '../services/planner/types.ts';
import { editTask, fixture, NEXT, NOW, PAST, statusError, WEEK } from './support/pb02-fixture.ts';

const SUNDAY = '2026-11-29';
const MONDAY = '2026-11-30';
const TUESDAY = '2026-12-01';
const RANGE_START = '2026-11-23';
const BEFORE_MIDNIGHT = new Date('2026-11-29T15:59:59.000Z');
const AFTER_MIDNIGHT = new Date('2026-11-29T16:00:00.000Z');

function request(view: PlannerView, command: PlannerCommand): PlannerRequest {
  return { baseRevision: view.revision, baseWeeklyRevision: view.weeklyRevision, operationId: randomUUID(), command };
}

test('P1b planner completes and reopens the original task with Shanghai completion counts', async (t) => {
  const f = await fixture(t);
  const task = await f.create(WEEK, '当周进度', 1.5);
  await f.command(WEEK, editTask(task, { actualOutput: '此前手工录入的产出' }));
  const id = 'weekly:' + task.id;
  const planner = new PlannerStore(f.root, f.store);
  const view = (now = NOW) => planner.get(RANGE_START, TUESDAY, now);
  const empty = await view();
  assert.deepEqual(empty.items, []);
  assert.deepEqual(empty.unscheduled, [{ id, title: task.title, scheduledWeek: WEEK }]);

  const beforeScheduling = await readFile(f.file());
  await planner.execute(request(empty, { type: 'move', id, date: SUNDAY }), NOW);
  let scheduled = await view();
  assert.deepEqual(await readFile(f.file()), beforeScheduling);
  assert.deepEqual(
    scheduled.items.map(({ id, date, done }) => ({ id, date, done })),
    [{ id, date: SUNDAY, done: false }],
  );
  assert.deepEqual(scheduled.unscheduled, []);
  assert.deepEqual(scheduled.stats, { todayOpen: 1, todayMeetings: 0, weekDone: 0 });
  await planner.execute(request(scheduled, { type: 'remove', id }), NOW);
  const unscheduled = await view();
  assert.deepEqual(unscheduled.items, []);
  assert.deepEqual(unscheduled.unscheduled, empty.unscheduled);
  assert.deepEqual(await readFile(f.file()), beforeScheduling);
  await planner.execute(request(unscheduled, { type: 'move', id, date: SUNDAY }), NOW);
  scheduled = await view();

  const finish = request(scheduled, { type: 'complete', id, done: true });
  await planner.execute(finish, BEFORE_MIDNIGHT);
  const done = await view(BEFORE_MIDNIGHT);
  assert.equal(done.items[0]?.completedAt, BEFORE_MIDNIGHT.toISOString());
  assert.deepEqual(done.stats, { todayOpen: 0, todayMeetings: 0, weekDone: 1 });
  const atMidnight = await view(AFTER_MIDNIGHT);
  assert.equal(atMidnight.today, MONDAY);
  assert.equal(atMidnight.stats.weekDone, 0);
  const committed = await readFile(f.file());
  const restarted = new PlannerStore(f.root, f.restart());
  assert.equal((await restarted.execute(finish, AFTER_MIDNIGHT)).replayed, true);
  assert.deepEqual(await readFile(f.file()), committed);
  const calendarFile = path.join(f.root, 'state', 'planner', 'calendar.json');
  const calendarBefore = await readFile(calendarFile);
  const reusedId = request(atMidnight, { type: 'create', title: '冲突的请求', date: MONDAY });
  await assert.rejects(
    restarted.execute({ ...reusedId, operationId: finish.operationId }, AFTER_MIDNIGHT),
    statusError(409),
  );
  assert.deepEqual(await readFile(calendarFile), calendarBefore);
  assert.deepEqual(await readFile(f.file()), committed);

  await restarted.execute(request(atMidnight, { type: 'complete', id, done: false }), AFTER_MIDNIGHT);
  const live = (await f.store.get(WEEK, AFTER_MIDNIGHT)).tasks[0]!;
  assert.equal(live.status, 'doing');
  assert.equal(live.actualOutput, '此前手工录入的产出');
  assert.equal(live.estimateDays, 1.5);
  const reopened = await restarted.get(RANGE_START, TUESDAY, AFTER_MIDNIGHT);
  assert.equal(reopened.items[0]?.completedAt, null);
  assert.deepEqual(
    reopened.overdue.map((item) => item.id),
    [id],
  );

  await restarted.execute(request(reopened, { type: 'complete', id, done: true }), AFTER_MIDNIGHT);
  assert.equal((await restarted.get(MONDAY, TUESDAY, AFTER_MIDNIGHT)).stats.weekDone, 1);
  assert.deepEqual((await view(AFTER_MIDNIGHT)).overdue, []);
});

test('P1b planner verifies forward carry, stale revisions, or terminal weekly changes', async (t) => {
  const f = await fixture(t);
  const original = await f.create(PAST, '待顺延周任务');
  const id = 'weekly:' + original.id;
  const planner = new PlannerStore(f.root, f.store);
  const view = () => planner.get(RANGE_START, TUESDAY, NOW);
  const initial = await view();
  assert.deepEqual(
    initial.unscheduled.map((item) => item.id),
    [id],
  );
  const ownerBefore = await readFile(f.file(PAST));
  await assert.rejects(planner.execute(request(initial, { type: 'move', id, date: MONDAY }), NOW));
  assert.deepEqual(await readFile(f.file(PAST)), ownerBefore);
  assert.deepEqual(await view(), initial);

  const stale = request(initial, { type: 'move', id, date: MONDAY, confirmCarry: true });
  await f.command(PAST, editTask(original, { title: '来源最新标题' }));
  const ownerEdited = await readFile(f.file(PAST));
  await assert.rejects(planner.execute(stale, NOW), statusError(409));
  assert.deepEqual(await readFile(f.file(PAST)), ownerEdited);

  const move = request(await view(), { type: 'move', id, date: MONDAY, confirmCarry: true });
  await planner.execute(move, NOW);
  const ownerCarried = await readFile(f.file(PAST));
  const carried = await view();
  assert.deepEqual(
    carried.items.map(({ id, date, title, scheduledWeek }) => ({ id, date, title, scheduledWeek })),
    [{ id, date: MONDAY, title: '来源最新标题', scheduledWeek: NEXT }],
  );
  assert.deepEqual(carried.unscheduled, []);
  assert.equal((await planner.execute(move, NOW)).replayed, true);
  await assert.rejects(planner.execute(request(carried, { type: 'move', id, date: SUNDAY, confirmCarry: true }), NOW));
  assert.deepEqual(await readFile(f.file(PAST)), ownerCarried);

  const following = '2026-W50';
  await f.command(NEXT, {
    type: 'carry_task',
    ownerWeek: PAST,
    taskId: original.id,
    targetWeek: following,
    reason: '原计划顺延',
  });
  const migrated = await planner.get(RANGE_START, '2026-12-13', NOW);
  assert.deepEqual(migrated.items, []);
  assert.deepEqual(migrated.unscheduled, [{ id, title: '来源最新标题', scheduledWeek: following }]);

  const split = await f.command(following, {
    type: 'split_task',
    ownerWeek: PAST,
    taskId: original.id,
    reason: '拆为具体动作',
    children: [
      { title: '子任务一', expectedOutput: '', estimateDays: 0.5, scheduledWeek: following },
      { title: '子任务二', expectedOutput: '', estimateDays: 0.5, scheduledWeek: following },
    ],
  });
  const afterSplit = await planner.get(RANGE_START, '2026-12-13', NOW);
  assert.deepEqual(afterSplit.items, []);
  assert.deepEqual(
    new Set(afterSplit.unscheduled.map((task) => task.id)),
    new Set(split.taskIds.map((id) => 'weekly:' + id)),
  );
  assert.equal(afterSplit.unscheduled.length, 2);
  await f.command(following, { type: 'abandon_task', ownerWeek: PAST, taskId: split.taskIds[0]!, reason: '放弃部分' });
  const afterAbandon = await planner.get(RANGE_START, '2026-12-13', NOW);
  assert.deepEqual(
    afterAbandon.unscheduled.map((task) => task.id),
    ['weekly:' + split.taskIds[1]],
  );
  const originalTask = (await f.store.plannerSnapshot()).tasks.find((task) => task.id === original.id)!;
  assert.equal(originalTask.status, 'split');
  assert.equal(originalTask.ownerWeek, PAST);
  assert.deepEqual(
    originalTask.history.map((entry) => entry.type),
    ['create_task', 'update_task', 'carry_task', 'carry_task', 'split_task'],
  );
});

test('P1b failed planner persistence after real weekly carry is visible and recoverable without duplicate carry', async (t) => {
  const f = await fixture(t);
  const task = await f.create(WEEK, '可恢复顺延');
  const planner = new PlannerStore(f.root, f.store);
  const id = 'weekly:' + task.id;
  const view = () => planner.get(RANGE_START, TUESDAY, NOW);
  await planner.execute(request(await view(), { type: 'move', id, date: SUNDAY }), NOW);
  const attempted = request(await view(), { type: 'move', id, date: MONDAY, confirmCarry: true });

  const plannerDir = path.join(f.root, 'state', 'planner');
  const heldDir = path.join(f.root, 'state', 'planner-held');
  const original = f.store.execute.bind(f.store);
  t.mock.method(
    f.store,
    'execute',
    async (...args: Parameters<typeof original>) => {
      const result = await original(...args);
      await rename(plannerDir, heldDir);
      await writeFile(plannerDir, '合成磁盘故障');
      return result;
    },
    { times: 1 },
  );
  await assert.rejects(planner.execute(attempted, NOW), /顺延/u);
  await rm(plannerDir);
  await rename(heldDir, plannerDir);

  const partial = await view();
  assert.deepEqual(partial.items, []);
  assert.deepEqual(partial.unscheduled, [{ id, title: task.title, scheduledWeek: NEXT }]);
  const weeklyAfterCarry = await readFile(f.file());
  const retry = { ...attempted, baseRevision: partial.revision, baseWeeklyRevision: partial.weeklyRevision };
  await assert.rejects(
    planner.execute({ ...retry, command: { type: 'move', id, date: TUESDAY, confirmCarry: true } }, NOW),
    { status: 409, code: 'PLANNER_CONFLICT' },
  );
  for (const pending of [attempted, retry])
    await assert.rejects(planner.execute(pending, NOW), { status: 409, code: 'PLANNER_CARRY_PARTIAL' });
  assert.deepEqual(await view(), partial);
  const recover = request(partial, { type: 'move', id, date: MONDAY });
  await planner.execute(recover, NOW);
  assert.equal((await planner.execute(recover, NOW)).replayed, true);
  assert.deepEqual(
    (await view()).items.map(({ id, date }) => ({ id, date })),
    [{ id, date: MONDAY }],
  );
  assert.deepEqual(await readFile(f.file()), weeklyAfterCarry);
});

test('P1b corrupt weekly authority leaves local planning available and recovery restores the weekly date', async (t) => {
  const f = await fixture(t);
  const task = await f.create(WEEK, '合成周任务');
  const id = 'weekly:' + task.id;
  const planner = new PlannerStore(f.root, f.store);
  const view = () => planner.get(SUNDAY, SUNDAY, NOW);
  await planner.execute(request(await view(), { type: 'move', id, date: SUNDAY }), NOW);
  await planner.execute(request(await view(), { type: 'create', title: '读取故障前个人事项', date: SUNDAY }), NOW);
  const before = await readFile(f.file());
  const corrupted = '{ synthetically malformed';
  await writeFile(f.file(), corrupted);

  const degraded = await view();
  assert.equal(degraded.weeklyRevision, null);
  assert.match(degraded.weeklyError ?? '', /统计可能不完整/u);
  assert.deepEqual(
    degraded.items.map(({ title }) => title),
    ['读取故障前个人事项'],
  );
  assert.deepEqual(degraded.unscheduled, []);
  await assert.rejects(planner.execute(request(degraded, { type: 'remove', id }), NOW), {
    status: 503,
    code: 'PLANNER_WEEKLY_UNAVAILABLE',
  });
  await planner.execute(request(degraded, { type: 'create', title: '读取故障中个人事项', date: SUNDAY }), NOW);
  assert.equal(await readFile(f.file(), 'utf8'), corrupted);

  await writeFile(f.file(), before);
  const restored = await view();
  assert.equal(restored.weeklyError, undefined);
  assert.deepEqual(
    restored.items.map(({ title }) => title),
    [task.title, '读取故障前个人事项', '读取故障中个人事项'],
  );
  assert.equal(restored.items[0]?.date, SUNDAY);
  assert.equal(restored.stats.todayOpen, 3);
});
