import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import test from 'node:test';
import { plannerWeekCommand, weeklyCompletedAt } from '../services/planner/weekly.ts';
import { editTask, fixture, NOW, WEEK } from './support/pb02-fixture.ts';

test('P1b reads a weekly snapshot without creating data and uses its revision for original commands', async (t) => {
  const f = await fixture(t);
  const empty = await f.store.plannerSnapshot();
  assert.deepEqual(empty.tasks, []);
  assert.deepEqual(await readdir(f.root), []);
  const linkedWork = f.workItems[0]!.id;
  const task = await f.create(WEEK, '保留周任务内容', 2.5, { workItemId: linkedWork });
  await f.command(WEEK, editTask(task, { actualOutput: '已有实际产出' }));
  const started = await f.store.plannerSnapshot();
  assert.equal(started.revision, (await f.store.get(WEEK, NOW)).revision);
  const startedTask = started.tasks.find(({ id }) => id === task.id)!;
  assert.equal(startedTask.status, 'doing');

  const finishedAt = new Date('2026-11-29T15:59:00.000Z');
  const complete = {
    operationId: randomUUID(),
    baseRevision: started.revision,
    command: plannerWeekCommand(startedTask, { done: true }),
  };
  await f.store.execute(WEEK, complete, finishedAt);
  const completed = await f.store.plannerSnapshot();
  const completedTask = completed.tasks.find(({ id }) => id === task.id)!;
  assert.equal(weeklyCompletedAt(completedTask), finishedAt.toISOString());
  assert.equal(completedTask.status, 'done');
  assert.equal(completedTask.title, task.title);
  assert.equal(completedTask.expectedOutput, task.expectedOutput);
  assert.equal(completedTask.actualOutput, '已有实际产出');
  assert.equal(completedTask.estimateDays, 2.5);
  assert.deepEqual(completedTask.links, { workItemId: linkedWork });
  const replay = await f.store.execute(WEEK, complete, new Date('2026-11-30T03:00:00.000Z'));
  assert.equal(replay.replayed, true);
  assert.equal(weeklyCompletedAt(replay.view.tasks[0]!), finishedAt.toISOString());

  await f.store.execute(
    WEEK,
    {
      operationId: randomUUID(),
      baseRevision: completed.revision,
      command: editTask(completedTask, { status: 'done', title: '完成后补充标题' }),
    },
    new Date('2026-11-30T03:00:00.000Z'),
  );
  const edited = await f.store.plannerSnapshot();
  const editedTask = edited.tasks[0]!;
  assert.equal(weeklyCompletedAt(editedTask), finishedAt.toISOString());
  const legacy = { ...editedTask, history: startedTask.history };
  assert.equal(weeklyCompletedAt(legacy), null);
  const undoLegacy = plannerWeekCommand(legacy, { done: false });
  assert.ok(undoLegacy.type === 'update_task');
  assert.equal(undoLegacy.status, 'todo');

  await f.store.execute(
    WEEK,
    {
      operationId: randomUUID(),
      baseRevision: edited.revision,
      command: plannerWeekCommand(editedTask, { done: false }),
    },
    new Date('2026-11-30T03:00:00.000Z'),
  );
  const reopened = (await f.store.plannerSnapshot()).tasks[0]!;
  assert.equal(reopened.status, 'doing');
  assert.equal(weeklyCompletedAt(reopened), null);
  assert.deepEqual(reopened.history.slice(0, -1), editedTask.history);
});
