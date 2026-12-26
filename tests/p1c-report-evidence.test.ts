import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { weeklyReviewPeriod } from '../services/automation/weekly-review-snapshot.ts';
import { MeetingStore } from '../services/meeting/store.ts';
import { PersonalWeeklyStore } from '../services/planner/personal-weekly.ts';
import { PlannerStore } from '../services/planner/store.ts';
import type { PlannerCommand } from '../services/planner/types.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { PromptStore } from '../services/prompt/store.ts';
import { RawStore } from '../services/raw/store.ts';
import { RecoveryRegistry } from '../services/storage/recovery.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import type { WeeklyPlanCommand } from '../services/weekly-plans/types.ts';
import { WikiStore } from '../services/wiki/store.ts';
import { WorkItemStore } from '../services/work-items/store.ts';
import { workspaceVisibility } from '../services/workspace/visibility.ts';
import { editTask } from './support/pb02-fixture.ts';

function open(root: string) {
  const raws = new RawStore(root);
  const wiki = new WikiStore(root, raws);
  const workItems = new WorkItemStore(root, raws);
  const blueprints = new ProductBlueprintStore(root, raws, wiki, workItems);
  const visibility = workspaceVisibility({
    raws,
    wiki,
    work: workItems,
    blueprints,
    meetings: new MeetingStore(root),
    prompts: new PromptStore(root, wiki),
  });
  const weeklyPlans = new WeeklyPlanStore(root, blueprints, workItems, undefined, visibility);
  const planner = new PlannerStore(root, weeklyPlans);
  return {
    raws,
    workItems,
    weeklyPlans,
    planner,
    report: new PersonalWeeklyStore(root, { planner, weeklyPlans, workItems, raws }, () => Date.now()),
  };
}

test('P1c report keeps actual completion evidence, merges linked outcomes and drops revoked or reopened sources', async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'aipm-p1c-report-evidence-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'data');
  const f = open(root);
  await f.raws.initialize();
  const owner = '2026-W52';
  const week = '2026-W53';
  const day = '2026-12-24';
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-24T04:00:00Z') });
  const close = async (id: string, baseRevision: number) =>
    f.workItems.update(id, { baseRevision, status: 'closed', closureReason: 'WORK_HISTORY_BODY_SENTINEL' });
  const work = await f.workItems.create({ title: '关联工作事项', feedback: 'WORK_FEEDBACK_BODY_SENTINEL' });
  const unrelated = await f.workItems.create({ title: '梳理产品反馈', feedback: '仅同名的独立工作事项' });
  const reopened = await f.workItems.create({ title: '后来重开的事项', feedback: '合成事项' });
  const weekly = async (command: WeeklyPlanCommand) =>
    f.weeklyPlans.execute(owner, {
      baseRevision: (await f.weeklyPlans.get(owner)).revision,
      operationId: randomUUID(),
      command,
    });
  const local = async (command: PlannerCommand) => {
    const view = await f.planner.get(day, day);
    return f.planner.execute({
      baseRevision: view.revision,
      baseWeeklyRevision: view.weeklyRevision,
      operationId: randomUUID(),
      command,
    });
  };
  const created = await weekly({
    type: 'create_task',
    title: '梳理产品反馈',
    expectedOutput: '仅预期哨兵',
    actualOutput: '',
    estimateDays: 1,
    links: { workItemId: work.id },
  });
  const task = created.view.tasks[0]!;
  await local({ type: 'move', id: 'weekly:' + task.id, date: day });
  const meeting = await local({ type: 'create', title: '演示复盘', kind: 'meeting', date: day });
  const tooEarly = await local({ type: 'create', title: '上周结束前完成', date: day });
  await local({ type: 'create', title: '没有完成的安排', date: day });
  assert.ok(meeting.id && tooEarly.id);
  t.mock.timers.setTime(Date.parse('2026-12-27T15:59:59.999Z'));
  await local({ type: 'complete', id: tooEarly.id, done: true });
  t.mock.timers.setTime(Date.parse('2026-12-27T16:00:00.000Z'));
  await weekly(editTask(task, { actualOutput: '反馈清单', status: 'done' }));
  await local({ type: 'complete', id: meeting.id, done: true });
  const closed = await close(work.id, work.revision);
  await close(unrelated.id, unrelated.revision);
  const laterReopened = await close(reopened.id, reopened.revision);
  await f.workItems.update(reopened.id, { baseRevision: laterReopened.revision, reopen: true });
  t.mock.timers.setTime(Date.parse('2027-01-03T16:00:01.000Z'));

  const preview = await f.report.get(week);
  assert.equal(preview.start, '2026-12-28');
  assert.equal(preview.end, '2027-01-03');
  assert.equal(preview.partialWeek, false);
  assert.deepEqual(preview.warnings, []);
  assert.deepEqual(preview.facts.map(({ kind }) => kind).sort(), ['meeting', 'weekly', 'work', 'work']);
  assert.ok(preview.facts.every(({ date }) => date === '2026-12-28'));
  assert.ok(preview.lines.includes('完成「梳理产品反馈」，产出「反馈清单」'));
  assert.ok(preview.lines.includes('关闭工作事项「梳理产品反馈」'));
  assert.ok(preview.lines.includes('已勾选会议安排「演示复盘」'));
  assert.equal(preview.lines.length, 3);
  assert.doesNotMatch(preview.lines.join(), /上周结束前|没有完成|关联工作事项|仅预期|后来重开|出席/u);
  const input = { weekKey: week, basis: preview.basis, revision: preview.revision, note: '本人补充保留' };
  const saved = await f.report.save(input);
  const { record: restricted } = await f.raws.createMeetingRegistration({
    id: randomUUID(),
    title: 'MEETING_TITLE_SENTINEL',
    body: 'MEETING_BODY_SENTINEL',
    importedAt: new Date().toISOString(),
    sourceName: '仅用于测试',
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
  await f.workItems.update(closed.id, { baseRevision: closed.revision, rawIds: [restricted.id] });
  const revoked = await f.report.get(week);
  assert.deepEqual([...revoked.lines].sort(), ['关闭工作事项「梳理产品反馈」', '已勾选会议安排「演示复盘」'].sort());
  assert.equal(
    revoked.facts.some(({ id }) => id === 'weekly:' + task.id || id === 'work:' + work.id),
    false,
  );
  assert.equal(revoked.note, input.note);
  assert.equal(revoked.changed, true);
  assert.doesNotMatch(JSON.stringify(revoked), /MEETING_(TITLE|BODY)|WORK_(FEEDBACK|HISTORY)_BODY|反馈清单/u);
  await assert.rejects(f.report.save({ ...input, revision: saved.revision }), {
    code: 'PERSONAL_WEEKLY_CONFLICT',
    status: 409,
  });

  await f.report.prepare(weeklyReviewPeriod(Date.now(), week), new AbortController().signal);
  const beforeBackup = await f.report.get(week);
  assert.equal(beforeBackup.preparedAt, new Date().toISOString());
  assert.equal(beforeBackup.changed, true);
  const archive = path.join(temp, 'backup.json');
  const restoredRoot = path.join(temp, 'restored');
  await exportWorkspace(root, archive);
  await restoreWorkspace(archive, restoredRoot);
  const restored = open(restoredRoot);
  const fresh = await restored.report.get(week);
  assert.deepEqual(fresh, beforeBackup);
  const manualFile = path.join(restoredRoot, 'state', 'personal-weekly', week + '.json');
  const restoredRecord = await readFile(manualFile, 'utf8');
  assert.doesNotMatch(restoredRecord, /演示复盘|反馈清单|MEETING_/u);
  assert.match(restoredRecord, new RegExp(meeting.id, 'u'));
  assert.doesNotMatch(restoredRecord, new RegExp(task.id, 'u'));
  const calendar = path.join(restoredRoot, 'state', 'planner', 'calendar.json');
  await writeFile(calendar, '{ broken calendar');
  const partial = await restored.report.get(week);
  assert.equal(partial.note, input.note);
  assert.deepEqual(partial.lines, ['关闭工作事项「梳理产品反馈」']);
  assert.match(partial.warnings.join(), /工作日历读取失败/u);
  assert.equal(await readFile(calendar, 'utf8'), '{ broken calendar');
  await writeFile(manualFile, '{ broken note');
  await assert.rejects(restored.report.get(week), { code: 'STORAGE_CORRUPT' });
  await assert.rejects(restored.report.save({ ...input, revision: saved.revision }), { code: 'STORAGE_CORRUPT' });
  assert.equal(await readFile(manualFile, 'utf8'), '{ broken note');
  const recovery = await new RecoveryRegistry(restoredRoot).scan();
  assert.ok(recovery.items.some(({ kind, reason }) => kind === 'personal-weekly' && reason === 'parse'));
});
