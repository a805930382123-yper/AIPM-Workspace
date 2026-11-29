import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs, { readFile, readdir, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import { currentWeek, validWeekKey } from '../services/weekly-plans/week.ts';
import { blueprint, editTask, fixture, NEXT, NOW, PAST, statusError, WEEK } from './support/pb02-fixture.ts';

test('PB02 ISO weeks follow Shanghai midnight, validate real weeks, and reads never create records', async (t) => {
  assert.equal(currentWeek(new Date('2026-11-29T15:59:59Z')), '2026-W48');
  assert.equal(currentWeek(new Date('2026-11-29T16:00:00Z')), '2026-W49');
  assert.equal(currentWeek(new Date('2027-01-03T15:59:59Z')), '2026-W53');
  assert.equal(currentWeek(new Date('2027-01-03T16:00:00Z')), '2027-W01');
  for (const week of ['2026-W53', '2027-W01', '2020-W53']) assert.equal(validWeekKey(week), true, week);
  for (const week of ['2025-W53', '2026-W00', '2026-W54', '../2026-W48', '2026-W1'])
    assert.equal(validWeekKey(week), false, week);
  const f = await fixture(t);
  for (const week of [PAST, WEEK, NEXT, '2027-W01']) {
    const view = await f.store.get(week, NOW);
    assert.equal(view.weekKey, week);
    assert.equal(view.currentWeek, WEEK);
    assert.deepEqual(view.tasks, []);
    assert.equal(view.availableDays, null);
    assert.equal(view.summary.overloaded, null);
  }
  await assert.rejects(f.store.get('2025-W53', NOW), statusError(400));
  await assert.rejects(f.store.get('../2026-W48', NOW), statusError(400));
  assert.deepEqual(await readdir(f.root), []);
});

test('PB02 settings, task fields, stable snapshot revision, and invalid commands preserve bytes', async (t) => {
  const f = await fixture(t);
  for (const availableDays of [0, 0.5, 7]) {
    const result = await f.command(WEEK, { type: 'set_week', goal: '个人目标', availableDays });
    assert.equal(result.view.availableDays, availableDays);
  }
  const task = await f.create(WEEK, '跨产品任务', 0.5);
  const saved = await f.command(WEEK, editTask(task, { status: 'done', actualOutput: '实际产出' }));
  const restart = await f.restart().get(WEEK, NOW);
  assert.equal(restart.goal, '个人目标');
  assert.equal(restart.tasks[0].actualOutput, '实际产出');
  assert.equal(restart.summary.done, 1);
  assert.equal(restart.summary.plannedDays, 0.5);
  assert.equal(restart.revision, saved.view.revision);
  const before = await readFile(f.file());
  const invalid = [
    { type: 'set_week', goal: '', availableDays: -0.5 },
    { type: 'set_week', goal: '', availableDays: 0.1 },
    { type: 'set_week', goal: '', availableDays: 7.5 },
    { type: 'set_week', goal: '', availableDays: Number.NaN },
    { type: 'set_week', goal: '', availableDays: Number.POSITIVE_INFINITY },
    { type: 'set_week', goal: 'a'.repeat(4001), availableDays: 5 },
    { type: 'create_task', title: '', expectedOutput: '', actualOutput: '', estimateDays: 1, links: {} },
    { type: 'create_task', title: 'a'.repeat(121), expectedOutput: '', actualOutput: '', estimateDays: 1, links: {} },
    { type: 'create_task', title: '任务', expectedOutput: '', actualOutput: '', estimateDays: 0, links: {} },
    { type: 'create_task', title: '任务', expectedOutput: '', actualOutput: '', estimateDays: 0.25, links: {} },
    { ...editTask(task), scheduledWeek: NEXT },
    { ...editTask(task), actualOutput: 'a'.repeat(4001) },
  ];
  for (const command of invalid) {
    await assert.rejects(
      f.store.execute(WEEK, { operationId: randomUUID(), baseRevision: restart.revision, command }, NOW),
      statusError(400),
    );
    assert.deepEqual(await readFile(f.file()), before);
  }
  for (const operationId of ['', '../bad', 'not-a-uuid'])
    await assert.rejects(
      f.store.execute(
        WEEK,
        { operationId, baseRevision: restart.revision, command: { type: 'set_week', goal: '', availableDays: 5 } },
        NOW,
      ),
      statusError(400),
    );
});

test('PB02 retry receipt survives restart; same-revision commands across different weeks serialize', async (t) => {
  const f = await fixture(t);
  const request = {
    operationId: randomUUID(),
    baseRevision: (await f.store.get(WEEK, NOW)).revision,
    command: {
      type: 'create_task',
      title: '唯一任务',
      expectedOutput: '',
      actualOutput: '',
      estimateDays: 1,
      links: {},
    },
  };
  const outcomes = await Promise.all([f.store.execute(WEEK, request, NOW), f.store.execute(WEEK, request, NOW)]);
  assert.deepEqual(outcomes[0].taskIds, outcomes[1].taskIds);
  assert.deepEqual(outcomes.map((r) => r.replayed).sort(), [false, true]);
  const before = await readFile(f.file());
  const replay = await f.restart().execute(WEEK, { ...request, baseRevision: 'stale' }, NOW);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.taskIds, outcomes[0].taskIds);
  assert.deepEqual(await readFile(f.file()), before);
  await assert.rejects(
    f.store.execute(WEEK, { ...request, command: { ...request.command, title: '不同请求' } }, NOW),
    statusError(409),
  );
  const revision = replay.view.revision;
  const competing = await Promise.allSettled(
    [WEEK, NEXT].map((week) =>
      f.store.execute(
        week,
        {
          operationId: randomUUID(),
          baseRevision: revision,
          command: { type: 'set_week', goal: week, availableDays: 5 },
        },
        NOW,
      ),
    ),
  );
  assert.equal(competing.filter((r) => r.status === 'fulfilled').length, 1);
  const failed = competing.find((r) => r.status === 'rejected');
  assert.ok(failed?.status === 'rejected');
  statusError(409)(failed.reason);
  assert.equal((await f.store.get(WEEK, NOW)).tasks.length, 1);
});

test('PB02 carry keeps ownership and status; split/abandon preserve history and terminal states', async (t) => {
  const f = await fixture(t);
  await f.command(PAST, { type: 'set_week', goal: '旧周独立目标', availableDays: 2.5 });
  const original = await f.create(PAST, '同名任务', 3);
  await f.command(PAST, editTask(original, { status: 'doing', actualOutput: '中间产出' }));
  await f.create(PAST, '同名任务', 0.5);
  const carried = await f.command(WEEK, {
    type: 'carry_task',
    ownerWeek: PAST,
    taskId: original.id,
    targetWeek: WEEK,
    reason: '调整优先级',
  });
  assert.equal(carried.view.weekKey, WEEK);
  assert.equal(carried.view.tasks[0].id, original.id);
  assert.equal(carried.view.tasks[0].ownerWeek, PAST);
  assert.equal(carried.view.tasks[0].status, 'doing');
  assert.equal(carried.view.tasks[0].actualOutput, '中间产出');
  assert.equal(carried.view.goal, '');
  assert.equal(carried.view.availableDays, null);
  const old = await f.store.get(PAST, NOW);
  assert.equal(old.goal, '旧周独立目标');
  assert.equal(old.availableDays, 2.5);
  assert.equal(old.tasks.length, 1);
  assert.ok(old.departures.some((h) => h.taskId === original.id && h.fromWeek === PAST && h.toWeek === WEEK));
  assert.equal((await f.store.get(NEXT, NOW)).overdueTasks.length, 1);
  assert.deepEqual((await readdir(f.root + '/weekly-plans')).sort(), [PAST + '.json']);
  await assert.rejects(
    f.command(WEEK, { type: 'carry_task', ownerWeek: PAST, taskId: original.id, targetWeek: WEEK, reason: '无效同周' }),
    statusError(400),
  );
  const split = await f.command(WEEK, {
    type: 'split_task',
    ownerWeek: PAST,
    taskId: original.id,
    reason: '拆细并调整总投入',
    children: [
      { title: '子任务一', expectedOutput: '交付一', estimateDays: 1, scheduledWeek: WEEK },
      { title: '子任务二', expectedOutput: '交付二', estimateDays: 1.5, scheduledWeek: NEXT },
    ],
  });
  const record = await f.record(PAST);
  const parent = record.tasks.find((x: { id: string }) => x.id === original.id);
  assert.equal(parent.status, 'split');
  const children = record.tasks.filter((x: { parentId?: string }) => x.parentId === original.id);
  assert.equal(children.length, 2);
  assert.equal(split.taskIds.length, 2);
  for (const child of children) {
    assert.equal(child.ownerWeek, PAST);
    assert.equal(child.status, 'todo');
    assert.equal(child.actualOutput, '');
    assert.deepEqual(child.links, original.links);
    assert.ok(child.history.some((h: { parentId?: string }) => h.parentId === original.id));
  }
  assert.equal(split.view.summary.plannedDays, 1);
  assert.ok(split.view.tasks.some((item) => item.id === original.id && item.status === 'split'));
  await f.command(NEXT, editTask(children[1], { status: 'done' }));
  await f.command(WEEK, { type: 'abandon_task', ownerWeek: PAST, taskId: children[0].id, reason: '不再需要' });
  for (const task of [parent, children[0]]) {
    await assert.rejects(f.command(WEEK, editTask(task)), statusError(409));
    await assert.rejects(
      f.command(WEEK, { type: 'carry_task', ownerWeek: PAST, taskId: task.id, targetWeek: NEXT, reason: '不能复活' }),
      statusError(409),
    );
  }
  const before = await readFile(f.file(PAST));
  await f.store.current(new Date('2026-11-29T16:00:00Z'));
  await f.restart().get(PAST, new Date('2026-11-30T04:00:00Z'));
  assert.deepEqual(await readFile(f.file(PAST)), before);
});

test('PB02 source projections reject wrong ownership and redact invalid historical links without rewriting sources', async (t) => {
  const a = blueprint('产品一'),
    b = blueprint('产品二');
  const f = await fixture(t, [a, b]);
  const links = {
    blueprintId: a.id,
    milestoneId: a.milestones[0].id,
    featureId: a.features[0].id,
    hypothesisId: a.values[0].id,
    workItemId: f.workItems[0].id,
  };
  const sourceBefore = JSON.stringify(f.products);
  const task = await f.create(WEEK, '关联任务', 1, links);
  await f.create(WEEK, '第二产品', 1, { blueprintId: b.id });
  await f.create(WEEK, '独立任务', 1);
  assert.equal(task.linkLabels.blueprintId?.title, a.title);
  await assert.rejects(
    f.create(WEEK, '错归属', 1, { blueprintId: a.id, featureId: b.features[0].id }),
    statusError(400),
  );
  await assert.rejects(f.create(WEEK, '缺父关联', 1, { featureId: a.features[0].id }), statusError(400));
  assert.equal(JSON.stringify(f.products), sourceBefore);
  f.reads.list = 0;
  f.reads.work = 0;
  f.reads.details.clear();
  await f.store.get(WEEK, NOW);
  assert.equal(f.reads.list, 1);
  assert.equal(f.reads.work, 1);
  assert.deepEqual([...f.reads.details.values()], [1, 1]);
  a.values[0].confidence = 'verified';
  a.features.length = 0;
  f.workItems.length = 0;
  let hidden = (await f.store.get(WEEK, NOW)).tasks.find((x) => x.id === task.id)!;
  for (const field of ['featureId', 'hypothesisId', 'workItemId'] as const) {
    assert.equal(hidden.linkLabels[field]?.available, false);
    assert.equal(hidden.linkLabels[field]?.title, undefined);
    assert.equal(hidden.links[field], links[field]);
  }
  assert.match(hidden.linkLabels.hypothesisId?.message ?? '', /假设/);
  await f.command(WEEK, editTask(hidden, { title: '仍可编辑正文' }));
  f.products.splice(0, 1);
  hidden = (await f.store.get(WEEK, NOW)).tasks.find((x) => x.id === task.id)!;
  assert.equal(hidden.linkLabels.blueprintId?.available, false);
  assert.doesNotMatch(JSON.stringify(hidden.linkLabels), /产品一|价值假设|工作事项|功能/);
  const changed = await f.command(WEEK, editTask(hidden, { links: {} }));
  assert.deepEqual(changed.view.tasks.find((x) => x.id === task.id)?.links, {});
  const disk = await readFile(f.file(), 'utf8');
  assert.doesNotMatch(disk, /linkLabels|产品一|价值假设|工作事项/);
});

test('PB02 cross-week commands reject invalid identity, empty reasons and split children outside the frozen bounds', async (t) => {
  const f = await fixture(t);
  const task = await f.create(WEEK);
  const before = await readFile(f.file());
  const child = { title: '子任务', expectedOutput: '', estimateDays: 0.5, scheduledWeek: WEEK };
  const invalid = [
    { type: 'carry_task', ownerWeek: WEEK, taskId: '../bad', targetWeek: NEXT, reason: '调整' },
    { type: 'carry_task', ownerWeek: '../bad', taskId: task.id, targetWeek: NEXT, reason: '调整' },
    { type: 'carry_task', ownerWeek: WEEK, taskId: task.id, targetWeek: PAST, reason: '倒退' },
    { type: 'abandon_task', ownerWeek: WEEK, taskId: task.id, reason: ' ' },
    { type: 'abandon_task', ownerWeek: WEEK, taskId: task.id, reason: 'x'.repeat(1001) },
    ...[1, 11].map((count) => ({
      type: 'split_task',
      ownerWeek: WEEK,
      taskId: task.id,
      reason: '拆分',
      children: Array.from({ length: count }, () => ({ ...child })),
    })),
    {
      type: 'split_task',
      ownerWeek: WEEK,
      taskId: task.id,
      reason: '拆分',
      children: [child, { ...child, scheduledWeek: PAST }],
    },
  ];
  for (const command of invalid) {
    await assert.rejects(
      f.store.execute(
        WEEK,
        { operationId: randomUUID(), baseRevision: (await f.store.get(WEEK, NOW)).revision, command },
        NOW,
      ),
      statusError(400),
    );
    assert.deepEqual(await readFile(f.file()), before);
  }
});

test('PB02 capacity deduplicates milestone links across products, counts ordinary work and current done effort', async (t) => {
  const a = blueprint('产品一'),
    b = blueprint('产品二');
  const f = await fixture(t, [a, b]);
  await f.command(WEEK, { type: 'set_week', goal: '', availableDays: 5 });
  const first = await f.create(WEEK, '一', 3, {
    blueprintId: a.id,
    milestoneId: a.milestones[0].id,
    featureId: a.features[0].id,
  });
  await f.create(WEEK, '二', 3, { blueprintId: b.id, milestoneId: b.milestones[0].id });
  let view = await f.store.get(WEEK, NOW);
  assert.equal(view.summary.plannedDays, 6);
  assert.equal(view.summary.overloaded, true);
  let gap = view.warnings.find((w) => w.code === 'capacity_shortfall' && w.targetWeek === WEEK)!;
  assert.ok(gap);
  assert.equal(gap.requiredDays, 6);
  assert.equal(gap.capacityDays, 5);
  assert.equal(new Set(gap.taskIds).size, 2);
  await f.create(WEEK, '其他工作', 1);
  const done = await f.create(WEEK, '本周已完成', 1);
  await f.command(WEEK, editTask(done, { status: 'done' }));
  view = await f.store.get(WEEK, NOW);
  gap = view.warnings.find((w) => w.code === 'capacity_shortfall' && w.targetWeek === WEEK)!;
  assert.equal(gap.requiredDays, 7);
  assert.equal(gap.capacityDays, 4);
  await f.command(WEEK, { type: 'set_week', goal: '', availableDays: 0 });
  assert.equal((await f.store.get(WEEK, NOW)).summary.overloaded, true);
  await f.command(WEEK, {
    type: 'carry_task',
    ownerWeek: WEEK,
    taskId: first.id,
    targetWeek: NEXT,
    reason: '晚于目标',
  });
  view = await f.store.get(NEXT, NOW);
  assert.equal(view.summary.overloaded, null);
  assert.ok(view.warnings.some((w) => w.code === 'milestone_late' && w.taskIds.includes(first.id)));
  gap = view.warnings.find((w) => w.code === 'capacity_shortfall' && w.targetWeek === WEEK)!;
  assert.equal(gap.requiredDays, 7, 'deadline demand includes tasks scheduled after deadline');
});

test('PB02 incomplete capacity, overdue/unplanned/undated milestones are explicit and warnings do not write', async (t) => {
  const future = blueprint('未来产品', NEXT),
    overdue = blueprint('延期产品', PAST);
  const unplanned = blueprint('未拆产品'),
    undated = blueprint('空日期产品', '');
  const f = await fixture(t, [future, overdue, unplanned, undated]);
  await f.command(WEEK, { type: 'set_week', goal: '', availableDays: 5 });
  await f.create(NEXT, '未来任务', 1, { blueprintId: future.id, milestoneId: future.milestones[0].id });
  const old = await f.create(PAST, '延期任务', 1, { blueprintId: overdue.id, milestoneId: overdue.milestones[0].id });
  await f.create(WEEK, '空目标任务', 1, { blueprintId: undated.id, milestoneId: undated.milestones[0].id });
  const before = await Promise.all([PAST, WEEK, NEXT].map((week) => readFile(f.file(week))));
  const view = await f.store.get(WEEK, NOW);
  assert.ok(view.warnings.some((w) => w.code === 'capacity_unknown' && w.targetWeek === NEXT));
  assert.ok(!view.warnings.some((w) => w.code === 'capacity_shortfall' && w.targetWeek === NEXT));
  assert.ok(view.warnings.some((w) => w.code === 'milestone_overdue' && w.taskIds.includes(old.id)));
  assert.ok(view.warnings.some((w) => w.code === 'milestone_unplanned' && w.blueprintId === unplanned.id));
  assert.ok(view.warnings.some((w) => w.milestoneId === undated.milestones[0].id && /评估|目标周/.test(w.message)));
  assert.deepEqual(await Promise.all([PAST, WEEK, NEXT].map((week) => readFile(f.file(week)))), before);
});

test('PB02 dependency failures are sanitized and never yield an apparently complete risk assessment', async (t) => {
  const f = await fixture(t, [blueprint('产品')]);
  for (const kind of ['product', 'details', 'work'] as const) {
    f.failures[kind] = true;
    const sources = await f.store.sources();
    assert.ok(sources.errors.length, kind);
    assert.doesNotMatch(JSON.stringify(sources), /secret|C:\/private|stack/i);
    await assert.rejects(f.store.get(WEEK, NOW), (error: unknown) => {
      statusError(500)(error);
      assert.doesNotMatch(String(error), /secret|C:\/private|stack/i);
      return true;
    });
    f.failures[kind] = false;
  }
});

test('PB02 atomic rename failure leaves task, children, history and receipt entirely old; retry commits all', async (t) => {
  const f = await fixture(t);
  const task = await f.create(PAST, '待拆任务', 3);
  const before = await readFile(f.file(PAST));
  const request = {
    operationId: randomUUID(),
    baseRevision: (await f.store.get(WEEK, NOW)).revision,
    command: {
      type: 'split_task',
      ownerWeek: PAST,
      taskId: task.id,
      reason: '故障重试',
      children: [
        { title: '一', expectedOutput: '', estimateDays: 1, scheduledWeek: WEEK },
        { title: '二', expectedOutput: '', estimateDays: 2, scheduledWeek: NEXT },
      ],
    },
  };
  const rename = t.mock.method(fs, 'rename', async () => {
    throw Object.assign(Error('injected rename failure'), { code: 'EIO' });
  });
  syncBuiltinESMExports();
  await assert.rejects(f.store.execute(WEEK, request, NOW));
  rename.mock.restore();
  syncBuiltinESMExports();
  assert.deepEqual(await readFile(f.file(PAST)), before);
  assert.deepEqual(await readdir(f.root + '/weekly-plans'), [PAST + '.json']);
  const result = await f.restart().execute(WEEK, request, NOW);
  assert.equal(result.replayed, false);
  const record = await f.record(PAST);
  assert.equal(record.tasks.length, 3);
  assert.equal(record.tasks[0].status, 'split');
  assert.equal(
    record.operations.filter((o: { operationId: string }) => o.operationId === request.operationId).length,
    1,
  );
  assert.equal((await f.restart().execute(WEEK, request, NOW)).replayed, true);
});

test('PB02 malformed records, mismatched week ownership, and oversized scan input fail without overwriting bytes', async (t) => {
  const f = await fixture(t);
  await f.create();
  const valid = await readFile(f.file(), 'utf8');
  const malformed = JSON.parse(valid);
  malformed.tasks[0].ownerWeek = NEXT;
  for (const bytes of ['{broken', JSON.stringify(malformed), ' '.repeat(2 * 1024 * 1024 + 1)]) {
    await writeFile(f.file(), bytes);
    await assert.rejects(f.store.get(WEEK, NOW), statusError(500));
    await assert.rejects(
      f.store.execute(
        WEEK,
        { operationId: randomUUID(), baseRevision: 'old', command: { type: 'set_week', goal: '', availableDays: 5 } },
        NOW,
      ),
      statusError(500),
    );
    assert.equal(await readFile(f.file(), 'utf8'), bytes);
  }
});

test('PB02 task/receipt/serialized byte limits reject mutations while retaining the authoritative file', async (t) => {
  const f = await fixture(t);
  await f.create();
  const seed = await f.record();
  for (const limit of ['tasks', 'operations', 'bytes']) {
    const record = structuredClone(seed);
    if (limit === 'tasks')
      record.tasks = Array.from({ length: 500 }, () => ({ ...structuredClone(seed.tasks[0]), id: randomUUID() }));
    if (limit === 'operations')
      record.operations = Array.from({ length: 5000 }, () => ({
        ...seed.operations[0],
        operationId: randomUUID(),
      }));
    if (limit === 'bytes') {
      record.tasks = Array.from({ length: 300 }, () => ({
        ...structuredClone(seed.tasks[0]),
        id: randomUUID(),
        expectedOutput: '',
        actualOutput: '',
      }));
      let remaining = 2 * 1024 * 1024 - 1500 - Buffer.byteLength(JSON.stringify(record, null, 2) + '\n');
      for (const task of record.tasks)
        for (const key of ['expectedOutput', 'actualOutput']) {
          const size = Math.min(4000, remaining);
          task[key] = 'x'.repeat(size);
          remaining -= size;
        }
      assert.equal(remaining, 0);
    }
    await writeFile(f.file(), JSON.stringify(record, null, 2) + '\n');
    const view = await f.store.get(WEEK, NOW);
    const before = await readFile(f.file());
    const command =
      limit === 'operations'
        ? { type: 'set_week', goal: '', availableDays: 5 }
        : {
            type: 'create_task',
            title: '达到上限',
            expectedOutput: 'x'.repeat(4000),
            actualOutput: '',
            estimateDays: 1,
            links: {},
          };
    await assert.rejects(
      f.store.execute(WEEK, { operationId: randomUUID(), baseRevision: view.revision, command }, NOW),
    );
    assert.deepEqual(await readFile(f.file()), before, limit);
  }
});
