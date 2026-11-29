import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { desktopToastXml, type DesktopNotice } from '../services/automation/desktop-notify.ts';
import { defaultReminderSettings, RemindersStore } from '../services/automation/reminders.ts';
import { scanWorkReminders } from '../services/automation/tasks/work-reminders.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import type { WeeklyPlanRecord, WeeklyTask } from '../services/weekly-plans/types.ts';
import type { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import type { WorkItemStore } from '../services/work-items/store.ts';

async function fixture(t: TestContext, initial = '2026-11-28T15:59:59.999Z') {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb03-reminders-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let now = Date.parse(initial);
  const plans = new WeeklyPlanStore(root, {} as ProductBlueprintStore, {} as WorkItemStore);
  const task = (status: WeeklyTask['status'] = 'todo', scheduledWeek = '2026-W48'): WeeklyTask => ({
    id: randomUUID(),
    ownerWeek: '2026-W48',
    scheduledWeek,
    title: '<合成 & 周任务>',
    status,
    expectedOutput: 'EXPECTED_PRIVATE_SENTINEL',
    actualOutput: 'ACTUAL_PRIVATE_SENTINEL',
    estimateDays: 1,
    links: { workItemId: randomUUID() },
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
    history: [],
  });
  const record: WeeklyPlanRecord = {
    schemaVersion: 1,
    weekKey: '2026-W48',
    revision: 1,
    goal: 'GOAL_PRIVATE_SENTINEL',
    availableDays: 5,
    tasks: [],
    operations: [],
  };
  const file = path.join(root, 'weekly-plans', '2026-W48.json');
  const save = async () => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(record));
  };
  const notices: DesktopNotice[] = [];
  const reminders = () =>
    new RemindersStore(
      root,
      {
        send: async (notice) => {
          notices.push(notice);
          return { deliveryStatus: 'delivered' };
        },
      },
      () => now,
    );
  let store = reminders();
  let workClosed = false;
  const workId = randomUUID();
  const deps: Parameters<typeof scanWorkReminders>[0] = {
    root,
    weeklyPlans: plans,
    items: {
      scanForReminders: async () => ({
        items: [
          {
            id: workId,
            title: '正常工作事项',
            kind: 'customer_issue',
            status: workClosed ? 'closed' : 'in_progress',
            followUpOn: '2026-11-29',
            updatedAt: '2026-11-28T00:00:00.000Z',
            rawIds: [],
          },
        ],
        issues: [],
        partial: false,
      }),
    } as unknown as Pick<WorkItemStore, 'scanForReminders'>,
    analysis: { reminderBasis: async () => assert.fail('No analysis read') },
    raws: { get: async () => assert.fail('No Raw read') },
  };
  const scan = () =>
    store.scan(
      (settings, at) => scanWorkReminders(deps, settings, at, new AbortController().signal),
      new AbortController().signal,
    );
  return {
    root,
    record,
    file,
    task,
    save,
    plans,
    notices,
    deps,
    scan,
    get store() {
      return store;
    },
    setNow: (value: string) => {
      now = Date.parse(value);
    },
    restart: () => {
      store = reminders();
    },
    closeWork: () => {
      workClosed = true;
    },
  };
}

test('PB03-01 Shanghai Sunday/Monday and ISO-year reminder boundaries are read-only', async (t) => {
  const f = await fixture(t);
  f.record.tasks = ['todo', 'doing', 'done', 'abandoned', 'split'].map((status) =>
    f.task(status as WeeklyTask['status']),
  );
  f.record.tasks.push(f.task('todo', '2026-W49'));
  await f.save();
  const before = createHash('sha256')
    .update(await readFile(f.file))
    .digest('hex');
  const scan = (at: string) =>
    scanWorkReminders(f.deps, defaultReminderSettings, Date.parse(at), new AbortController().signal);
  assert.equal(
    (await scan('2026-11-28T15:59:59.999Z')).candidates.filter((r) => r.itemKind === 'weekly_task').length,
    0,
  );
  const sunday = (await scan('2026-11-28T16:00:00.000Z')).candidates.filter((r) => r.itemKind === 'weekly_task');
  assert.equal(sunday.length, 2);
  assert(sunday.every((r) => r.summary.includes('本周到期')));
  const monday = (await scan('2026-11-29T16:00:00.000Z')).candidates.filter((r) => r.itemKind === 'weekly_task');
  assert.equal(monday.length, 2);
  assert(monday.every((r) => r.summary.includes('已逾期')));
  assert.deepEqual(
    monday.map((r) => r.dedupeKey),
    sunday.map((r) => r.dedupeKey),
  );
  assert.equal(
    createHash('sha256')
      .update(await readFile(f.file))
      .digest('hex'),
    before,
  );
  f.record.tasks = [f.task('todo', '2026-W53'), f.task('doing', '2027-W01')];
  await f.save();
  assert.equal(
    (await scan('2027-01-02T15:59:59.999Z')).candidates.filter((r) => r.itemKind === 'weekly_task').length,
    0,
  );
  assert.equal(
    (await scan('2027-01-02T16:00:00.000Z')).candidates.filter((r) => r.itemKind === 'weekly_task').length,
    1,
  );
  assert.equal(
    (await scan('2027-01-03T16:00:00.000Z')).candidates.filter((r) => r.itemKind === 'weekly_task').length,
    1,
  );
  // The read did not alter the original record; fixture writes above are deliberate changes.
  f.record.tasks = [];
  const bytes = await readFile(f.file);
  await f.plans.automationSnapshot();
  assert.deepEqual(await readFile(f.file), bytes);
  assert.equal(f.notices.length, 0);
});

test('PB03-02 unified scan keeps ack/snooze/restart, resolves carries/splits and preserves uncertain sources', async (t) => {
  const f = await fixture(t, '2026-11-29T01:00:00.000Z');
  const task = f.task();
  f.record.tasks = [task];
  await f.save();
  await f.scan();
  let active = await f.store.read();
  assert.equal(active.items.length, 2);
  const weekly = active.items.find((r) => r.itemKind === 'weekly_task')!;
  assert.equal(weekly.dedupeKey, JSON.stringify(['weekly-task', task.id, 'weekly_task_due', '2026-W48']));
  await f.store.mark(weekly.id, 'ack');
  task.title = '改标题';
  await f.save();
  f.restart();
  f.setNow('2026-11-30T01:00:00.000Z');
  await f.scan();
  active = await f.store.read();
  assert.equal(active.items.find((r) => r.id === weekly.id)?.status, 'acknowledged');
  await f.store.mark(weekly.id, 'snooze', '2026-12-01');
  await f.scan();
  assert.equal((await f.store.read()).items.find((r) => r.id === weekly.id)?.status, 'snoozed');
  f.setNow('2026-12-01T01:00:00.000Z');
  await f.scan();
  assert.equal((await f.store.read()).items.find((r) => r.id === weekly.id)?.status, 'unread');
  task.scheduledWeek = '2026-W49';
  await f.save();
  await f.scan();
  assert(!(await f.store.read()).items.some((r) => r.itemKind === 'weekly_task'));
  f.setNow('2026-12-06T01:00:00.000Z');
  await f.scan();
  const moved = (await f.store.read()).items.find((r) => r.itemKind === 'weekly_task')!;
  assert.notEqual(moved.id, weekly.id);
  task.status = 'split';
  const child = f.task('doing', '2026-W49');
  child.parentId = task.id;
  f.record.tasks.push(child);
  await f.save();
  await f.scan();
  assert.deepEqual(
    (await f.store.read()).items.filter((r) => r.itemKind === 'weekly_task').map((r) => r.itemId),
    [child.id],
  );
  await writeFile(f.file, '{broken');
  f.closeWork();
  await f.scan();
  const failed = await f.store.read();
  assert.equal(failed.issues.length, 1);
  assert(failed.items.some((r) => r.itemId === child.id));
  assert(!failed.items.some((r) => r.itemKind === 'customer_issue'));
  child.status = 'done';
  await f.save();
  await f.scan();
  assert.equal((await f.store.read()).items.length, 0);
  const payload = JSON.stringify(f.notices);
  for (const sentinel of ['EXPECTED_PRIVATE_SENTINEL', 'ACTUAL_PRIVATE_SENTINEL', 'GOAL_PRIVATE_SENTINEL'])
    assert(!payload.includes(sentinel));
  assert.match(
    desktopToastXml({ kind: 'weekly_task_due', itemTitle: '<合成 & 周任务>', count: 0 }),
    /&lt;合成 &amp; 周任务&gt;/u,
  );
  assert.match(desktopToastXml({ kind: 'weekly_task_due', itemTitle: '任务', count: 1 }), /周任务已逾期/u);
});

test('PB03-02 weekly notifications reuse quiet/disabled/limit controls and old reminder data', async (t) => {
  const f = await fixture(t, '2026-11-29T01:00:00.000Z');
  f.record.tasks = Array.from({ length: 5 }, () => f.task());
  await f.save();
  let view = await f.store.read();
  await f.store.updateSettings(view.revision, { maxToastsPerRun: 2, desktopNotificationsEnabled: false });
  await f.scan();
  assert.equal(f.notices.length, 0);
  view = await f.store.read();
  await f.store.updateSettings(view.revision, {
    desktopNotificationsEnabled: true,
    quietHoursStart: '08:00',
    quietHoursEnd: '10:00',
  });
  await f.scan();
  assert.equal(f.notices.length, 0);
  f.setNow('2026-11-29T03:00:00.000Z');
  await f.scan();
  assert.equal(f.notices.length, 2);
  assert.equal(f.notices[1]?.kind, 'summary');
  await f.scan();
  assert.equal(f.notices.length, 2);
  // Legacy items omit week navigation fields and still pass the same persistence boundary.
  const legacy = (await f.store.read()).items.find((r) => r.itemKind === 'customer_issue')!;
  assert.equal(legacy.ownerWeek, undefined);
  assert.equal(legacy.scheduledWeek, undefined);
  f.restart();
  assert.equal((await f.store.read()).issues.length, 0);
});
