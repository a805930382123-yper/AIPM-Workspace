import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { MeetingStore } from '../services/meeting/store.ts';
import { PlannerStore } from '../services/planner/store.ts';
import type { PlannerCommand, PlannerRequest, PlannerView } from '../services/planner/types.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { PromptStore } from '../services/prompt/store.ts';
import { RawStore } from '../services/raw/store.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { WikiStore } from '../services/wiki/store.ts';
import { WorkItemStore } from '../services/work-items/store.ts';
import { workspaceVisibility } from '../services/workspace/visibility.ts';
import { editTask, NEXT, NOW, WEEK } from './support/pb02-fixture.ts';

test('P1b original weekly commands reject a known task ID after its source becomes restricted', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-p1b-week-visibility-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const raws = new RawStore(root);
  await raws.initialize();
  const wiki = new WikiStore(root, raws);
  const work = new WorkItemStore(root, raws);
  const blueprints = new ProductBlueprintStore(root, raws, wiki, work);
  const visibility = workspaceVisibility({
    raws,
    wiki,
    work,
    blueprints,
    meetings: new MeetingStore(root),
    prompts: new PromptStore(root, wiki),
  });
  const store = new WeeklyPlanStore(root, blueprints, work, undefined, visibility);
  const source = await work.create({ title: '合成来源', feedback: '测试周任务撤权' });
  const saved = await store.execute(
    WEEK,
    {
      operationId: randomUUID(),
      baseRevision: (await store.get(WEEK, NOW)).revision,
      command: {
        type: 'create_task',
        title: '撤权周任务哨兵',
        expectedOutput: '',
        actualOutput: '',
        estimateDays: 1,
        links: { workItemId: source.id },
      },
    },
    NOW,
  );
  const task = saved.view.tasks[0]!;
  const id = 'weekly:' + task.id;
  const day = '2026-11-29';
  const planner = new PlannerStore(root, store);
  const view = () => planner.get(day, day, NOW);
  const request = (view: PlannerView, command: PlannerCommand): PlannerRequest => ({
    baseRevision: view.revision,
    baseWeeklyRevision: view.weeklyRevision,
    operationId: randomUUID(),
    command,
  });
  await planner.execute(request(await view(), { type: 'move', id, date: day }), NOW);
  await planner.execute(request(await view(), { type: 'create', title: '独立个人事项', date: day }), NOW);
  const shown = await view();
  assert.deepEqual(
    shown.items.map(({ title }) => title),
    [task.title, '独立个人事项'],
  );
  const pending = request(shown, { type: 'complete', id, done: true });
  const { record: restricted } = await raws.createMeetingRegistration({
    id: randomUUID(),
    title: '合成会议来源',
    body: '测试来源正文',
    importedAt: NOW.toISOString(),
    sourceName: '测试',
    tags: [],
    origin: {
      kind: 'meeting',
      meeting_id: randomUUID(),
      import_id: randomUUID(),
      original_sha256: 'a'.repeat(64),
      registered_confidentiality: 'Restricted',
      processing_policy: 'meeting_local_only',
    },
  });
  const file = path.join(root, 'weekly-plans', WEEK + '.json');
  const before = await readFile(file);
  const revoked = await work.update(source.id, { baseRevision: source.revision, rawIds: [restricted.id] });
  assert.deepEqual((await store.get(WEEK, NOW)).tasks, []);
  assert.deepEqual((await store.plannerSnapshot()).tasks, []);
  const hidden = await view();
  assert.deepEqual(
    hidden.items.map(({ title }) => title),
    ['独立个人事项'],
  );
  assert.deepEqual(hidden.unscheduled, []);
  assert.deepEqual(hidden.overdue, []);
  assert.equal(hidden.stats.todayOpen, 1);
  await assert.rejects(planner.execute(pending, NOW), (error: Error) => {
    assert.doesNotMatch(error.message, /撤权周任务哨兵/u);
    return true;
  });
  const revision = (await store.get(WEEK, NOW)).revision;
  for (const command of [
    editTask(task, { status: 'done' }),
    { type: 'carry_task', ownerWeek: WEEK, taskId: task.id, targetWeek: NEXT, reason: '安排到下周' },
  ]) {
    await assert.rejects(store.execute(WEEK, { operationId: randomUUID(), baseRevision: revision, command }, NOW), {
      code: 'WEEKLY_TASK_NOT_FOUND',
      status: 404,
      message: '没有找到这项周计划任务。',
    });
  }
  assert.deepEqual(await readFile(file), before);

  const allowed = await work.update(source.id, { baseRevision: revoked.revision, rawIds: [] });
  assert.deepEqual(
    (await view()).items.map(({ title }) => title),
    [task.title, '独立个人事项'],
  );
  await work.delete(allowed.id, allowed.revision, () => false);
  const repaired = await store.execute(
    WEEK,
    {
      operationId: randomUUID(),
      baseRevision: (await store.get(WEEK, NOW)).revision,
      command: editTask(task, { links: {} }),
    },
    NOW,
  );
  assert.deepEqual(repaired.view.tasks[0]?.links, {});
});
