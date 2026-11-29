import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildWeeklyPlanReviewSection,
  weeklyReviewPeriod,
  type WeeklyReviewSnapshot,
} from '../services/automation/weekly-review-snapshot.ts';
import { generateWeeklyReviewDraft, weeklyReviewModelInput } from '../services/automation/tasks/weekly-review.ts';
import { WeeklyReviewStore, weeklyReviewMarkdown } from '../services/automation/weekly-review-store.ts';
import type { LlmProvider } from '../services/llm/provider.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import type { WeeklyPlanRecord, WeeklyTask } from '../services/weekly-plans/types.ts';
import type { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import type { WorkItemStore } from '../services/work-items/store.ts';

const now = Date.parse('2026-11-29T01:00:00.000Z');
const period = weeklyReviewPeriod(now, '2026-W48');
const task = (status: WeeklyTask['status'], scheduledWeek = '2026-W48'): WeeklyTask => ({
  id: randomUUID(),
  ownerWeek: '2026-W48',
  scheduledWeek,
  title: '合成任务 ' + status,
  status,
  expectedOutput: 'EXPECTED_PRIVATE_SENTINEL',
  actualOutput: status === 'done' ? 'ACTUAL_PRIVATE_SENTINEL' : '',
  estimateDays: 1.5,
  links: { blueprintId: randomUUID() },
  history: [],
  createdAt: new Date(now).toISOString(),
  updatedAt: new Date(now).toISOString(),
});
const record = (tasks: WeeklyTask[]): WeeklyPlanRecord => ({
  schemaVersion: 1,
  weekKey: '2026-W48',
  revision: 1,
  goal: 'GOAL_PRIVATE_SENTINEL',
  availableDays: 4.5,
  tasks,
  operations: [],
});

test('PB03-03 production aggregation counts selected-week tasks, departures and split children exactly once', async () => {
  const done = task('done'),
    doing = task('doing'),
    emptyDone = task('done');
  emptyDone.actualOutput = '';
  const split = task('split'),
    abandoned = task('abandoned'),
    child = task('todo');
  child.parentId = split.id;
  const moved = task('todo', '2026-W49');
  const operationId = randomUUID();
  moved.history.push({
    operationId,
    type: 'carry_task',
    at: '2026-11-28T18:00:00.000Z',
    fromWeek: '2026-W48',
    toWeek: '2026-W49',
    reason: 'REASON_PRIVATE_SENTINEL',
  });
  // Duplicated history copies represent one ID + operation receipt, not repeated work.
  moved.history.push({ ...moved.history[0]! });
  const records = [record([done, doing, emptyDone, split, abandoned, child, moved])];
  const source = { automationSnapshot: async () => ({ revision: 'synthetic', records }) };
  const section = await buildWeeklyPlanReviewSection(source, period, now);
  assert.equal(section.status, 'ok');
  assert.equal(section.scope, 'current');
  const metrics = Object.fromEntries(section.metrics.map((m) => [m.ref.split(':').at(-1), m.count]));
  assert.deepEqual(metrics, {
    planned: 4,
    done: 2,
    incomplete: 2,
    abandoned: 1,
    split: 1,
    plannedDays: 6,
    departures: 1,
    completionRate: 50,
  });
  assert.equal(section.entries.length, 7);
  assert.equal(
    section.entries.find((e) => e.ref === 'weekly-task:' + done.id)?.actualOutput,
    'ACTUAL_PRIVATE_SENTINEL',
  );
  assert.equal(section.entries.find((e) => e.ref === 'weekly-task:' + emptyDone.id)?.actualOutput, '');
  const departure = section.entries.find((e) => e.ref === 'weekly-task-operation:' + operationId + ':' + moved.id)!;
  assert.equal(departure.status, '顺延离开 · 2026-W48 → 2026-W49');
  assert.equal(departure.date, '2026-11-29');
  assert.deepEqual(departure.target, { kind: 'weekly-plan', id: moved.id, weekKey: '2026-W49' });
  const target = await buildWeeklyPlanReviewSection(
    source,
    weeklyReviewPeriod(Date.parse('2026-12-07T01:00:00.000Z'), '2026-W49'),
    now,
  );
  assert.equal(target.metrics.find((m) => m.ref.endsWith(':planned'))?.count, 1);
  assert.equal(target.weeklyPlan?.availableDays, null);
  assert.equal(section.weeklyPlan?.goal, 'GOAL_PRIVATE_SENTINEL');
  const past = await buildWeeklyPlanReviewSection(source, period, Date.parse('2026-12-15T01:00:00.000Z'));
  assert.equal(past.title, section.title);
  assert.equal(past.entries[0]?.status, 'done');
});

test('PB03-03 read-only automationSnapshot freezes persisted facts and never loads linked sources', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb03-review-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const plans = new WeeklyPlanStore(
    root,
    { list: async () => assert.fail('Do not read linked products') } as unknown as ProductBlueprintStore,
    { list: async () => assert.fail('Do not read linked work') } as unknown as WorkItemStore,
  );
  const data = record([task('done'), task('todo')]);
  const file = path.join(root, 'weekly-plans', '2026-W48.json');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(data));
  const original = await readFile(file);
  const first = await plans.automationSnapshot();
  first.records[0]!.goal = 'mutated detached result';
  assert.equal((await plans.automationSnapshot()).records[0]?.goal, data.goal);
  assert.deepEqual(await readFile(file), original);
  const section = await buildWeeklyPlanReviewSection(plans, period, now);
  const store = new WeeklyReviewStore(root, () => now);
  const facts = await store.writeFacts(period, 0, { sections: [section], hasActivity: true });
  data.tasks[0]!.actualOutput = 'NEW_ACTUAL_AFTER_FREEZE';
  await writeFile(file, JSON.stringify(data));
  const frozen = await store.get(period.weekKey);
  assert.equal(frozen.snapshot.sections[0]?.entries[0]?.actualOutput, 'ACTUAL_PRIVATE_SENTINEL');
  assert.equal(frozen.snapshot.sections[0]?.weeklyPlan?.capturedAt, new Date(now).toISOString());
  const markdown = weeklyReviewMarkdown(frozen);
  for (const text of [
    'ACTUAL_PRIVATE_SENTINEL',
    'EXPECTED_PRIVATE_SENTINEL',
    'GOAL_PRIVATE_SENTINEL',
    '实际产出：未填写',
    '不是周初承诺',
    '顺延离开记录',
  ])
    assert(markdown.replaceAll('\\_', '_').includes(text), text);
  await store.patch(period.weekKey, facts.revision, { userMarkdown: '人工备注' });
  assert.equal(await store.prepare(period.weekKey), null);
  await assert.rejects(
    store.prepare(period.weekKey, { weekKey: period.weekKey, baseRevision: 2, overwriteEdited: false }),
    { code: 'WEEKLY_REVIEW_CONFIRM_OVERWRITE' },
  );
  await writeFile(file, '{broken');
  const broken = await buildWeeklyPlanReviewSection(plans, period, now);
  assert.equal(broken.status, 'error');
  assert.deepEqual(broken.metrics, []);
  assert.deepEqual(broken.entries, []);
  assert.equal(await readFile(file, 'utf8'), '{broken');
});

test('PB03-04 no-denominator and source errors do not fabricate 100%, local fields never enter fake provider payload', async () => {
  const empty = await buildWeeklyPlanReviewSection(
    { automationSnapshot: async () => ({ revision: 's', records: [record([task('split'), task('abandoned')])] }) },
    period,
    now,
  );
  assert.equal(empty.message, '无有效计划任务');
  assert(!empty.metrics.some((m) => m.ref.endsWith(':completionRate')));
  const section = await buildWeeklyPlanReviewSection(
    { automationSnapshot: async () => ({ revision: 's', records: [record([task('done')])] }) },
    period,
    now,
  );
  const snapshot: WeeklyReviewSnapshot = { sections: [section], hasActivity: true };
  const input = JSON.stringify(weeklyReviewModelInput(period, snapshot));
  for (const text of [
    'EXPECTED_PRIVATE_SENTINEL',
    'ACTUAL_PRIVATE_SENTINEL',
    'GOAL_PRIVATE_SENTINEL',
    'weeklyPlan',
    'target',
    'estimateDays',
    'links',
  ])
    assert(!input.includes(text));
  let calls = 0;
  const provider: LlmProvider = {
    name: 'pb03-local-fake',
    model: 'synthetic',
    secrets: [],
    complete: async (request) => {
      calls++;
      assert.equal(request.user, input);
      const text = JSON.stringify({
        executiveSummary: 'AI 整理：合成计划',
        highlights: [{ text: '一项已完成', refs: [section.entries[0]!.ref] }],
        risksAndBlockers: [],
        nextWeekFocus: [],
        openQuestions: [],
      });
      return { text, bytes: Buffer.byteLength(text), finishReason: 'stop' };
    },
  };
  assert.equal((await generateWeeklyReviewDraft(provider, period, snapshot)).highlights.length, 1);
  assert.equal(calls, 1);
  const bad: LlmProvider = {
    ...provider,
    complete: async () => ({
      text: JSON.stringify({
        executiveSummary: '合成',
        highlights: [{ text: '伪造', refs: ['weekly-task:forged'] }],
        risksAndBlockers: [],
        nextWeekFocus: [],
        openQuestions: [],
      }),
      bytes: 200,
      finishReason: 'stop',
    }),
  };
  await assert.rejects(generateWeeklyReviewDraft(bad, period, snapshot), { code: 'WEEKLY_REVIEW_INVALID_DRAFT' });
});
