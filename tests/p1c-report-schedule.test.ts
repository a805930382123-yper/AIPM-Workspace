import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AutomationScheduler } from '../services/automation/scheduler.ts';
import { createWeeklyReview, weeklyReviewType } from '../services/automation/tasks/weekly-review.ts';
import { WikiLintSnapshots } from '../services/automation/tasks/wiki-lint.ts';
import { WeeklyReviewStore } from '../services/automation/weekly-review-store.ts';
import type { ExtractionRunner } from '../services/llm/jobs.ts';
import type { LlmProvider } from '../services/llm/provider.ts';
import { NewsRawSave } from '../services/news/raw-save.ts';
import { PersonalWeeklyStore } from '../services/planner/personal-weekly.ts';
import { PlannerStore } from '../services/planner/store.ts';
import { PromptStore } from '../services/prompt/store.ts';
import { RawStore } from '../services/raw/store.ts';
import { WikiStore } from '../services/wiki/store.ts';
import { fixture } from './support/pb02-fixture.ts';

test('P1c existing weekly catch-up prepares only planned prior-week references and isolates the legacy model', async (t) => {
  const f = await fixture(t);
  const lastWeek = '2026-W01';
  const restrictedId = randomUUID();
  const completion = new Date('2026-01-04T15:20:00Z');
  let now = completion.getTime() + 1;
  const raws = new RawStore(f.root);
  const wiki = new WikiStore(f.root, raws);
  const prompts = new PromptStore(f.root, wiki);
  const planner = new PlannerStore(f.root, f.store);
  const day = '2025-12-24';
  const readPlanner = () => planner.get(day, day, completion);
  const create = await readPlanner();
  const saved = await planner.execute(
    {
      baseRevision: create.revision,
      baseWeeklyRevision: create.weeklyRevision,
      operationId: randomUUID(),
      command: { type: 'create', date: day, title: 'PRIVATE_CALENDAR_SENTINEL' },
    },
    completion,
  );
  assert.ok(saved.id);
  const pending = await readPlanner();
  await planner.execute(
    {
      baseRevision: pending.revision,
      baseWeeklyRevision: pending.weeklyRevision,
      operationId: randomUUID(),
      command: { type: 'complete', id: saved.id, done: true },
    },
    completion,
  );
  const old = new WeeklyReviewStore(f.root, () => now);
  const workItems = { scanForWeeklyReview: async () => ({ items: [], issues: [] }) };
  const personal = new PersonalWeeklyStore(f.root, { planner, weeklyPlans: f.store, workItems, raws }, () => now);
  const preview = await personal.get();
  const note = 'PRIVATE_PERSONAL_NOTE_SENTINEL';
  await personal.save({ weekKey: preview.weekKey, basis: preview.basis, revision: preview.revision, note });
  const legacyInputs: string[] = [];
  const provider: LlmProvider = {
    name: 'isolated-test',
    model: 'isolated-test',
    async complete({ user }) {
      legacyInputs.push(user);
      const text = JSON.stringify({
        executiveSummary: '合成旧周报',
        highlights: [],
        risksAndBlockers: [],
        nextWeekFocus: [],
        openQuestions: [],
      });
      return { text, bytes: Buffer.byteLength(text), finishReason: 'stop' };
    },
  };
  const taskSnapshot = {
    id: restrictedId,
    ownerWeek: lastWeek,
    scheduledWeek: lastWeek,
    title: 'REVOKED_WEEKLY_TITLE_SENTINEL',
    expectedOutput: '',
    actualOutput: '',
    estimateDays: 1,
    status: 'todo' as const,
    links: {},
    createdAt: completion.toISOString(),
    updatedAt: completion.toISOString(),
    history: [],
  };
  function scheduler() {
    const task = createWeeklyReview(
      old,
      {
        root: f.root,
        raws,
        wiki,
        prompts,
        runner: { recoveryJobs: () => [] } as unknown as ExtractionRunner,
        news: {
          async edition() {
            throw new Error('模拟旧资讯来源失败以触发合成模型调用');
          },
          rawSaves: () => new NewsRawSave(f.root, raws, () => new Date(now)),
        },
        workItems,
        lint: new WikiLintSnapshots(f.root),
        inspections: { get: async () => undefined },
        weeklyPlans: {
          async automationSnapshot() {
            return {
              revision: 'same-source',
              records: [
                {
                  schemaVersion: 1,
                  weekKey: lastWeek,
                  revision: 1,
                  goal: '保留旧周计划目标',
                  availableDays: 4,
                  tasks: [taskSnapshot],
                  operations: [],
                },
              ],
            };
          },
          visibleSnapshot: async () => ({ revision: 'same-source', tasks: [] }),
        },
        personal,
        get automation() {
          return instance;
        },
      },
      () => now,
    );
    const instance = new AutomationScheduler({
      root: f.root,
      instance: {
        pid: process.pid,
        port: 0,
        mode: 'development',
        hostname: os.hostname(),
        startedAt: new Date(now).toISOString(),
      },
      tasks: [task.task],
      clock: () => now,
      withProvider: (execute) => execute(() => provider),
    });
    return instance;
  }
  const initial = scheduler();
  await initial.initialize();
  await initial.stop();
  now = Date.parse('2026-01-11T16:05:00Z');
  const restarted = scheduler();
  t.after(() => restarted.stop());
  await restarted.initialize();
  const wait = async (id: string) => {
    for (let i = 0; i < 100; i++) {
      const run = await restarted.getRun(id);
      if (run.endedAt) return run;
      await delay(20);
    }
    assert.fail('周报任务未完成');
  };
  const catchUp = (await restarted.listRuns({ type: weeklyReviewType, limit: 1 })).items[0];
  assert.ok(catchUp);
  const run = await wait(catchUp.id);
  assert.equal(run.status, 'succeeded');
  assert.equal(run.trigger, 'catch-up');
  assert.equal(run.scheduledAt, '2026-01-05T01:00:00.000Z');
  assert.equal(legacyInputs.length, 1);
  assert.doesNotMatch(
    legacyInputs[0]!,
    /PRIVATE_CALENDAR_SENTINEL|PRIVATE_PERSONAL_NOTE_SENTINEL|REVOKED_WEEKLY_TITLE_SENTINEL/u,
  );
  const prepared = await personal.get(lastWeek);
  assert.equal(prepared.preparedAt, new Date(now).toISOString());
  assert.equal(prepared.note, note);
  assert.equal(prepared.changed, false);
  assert.equal((await personal.get('2026-W02')).preparedAt, undefined);
  assert.match(prepared.lines.join(), /PRIVATE_CALENDAR_SENTINEL/u);
  const preparedFile = path.join(f.root, 'state', 'personal-weekly', lastWeek + '.json');
  const data = await readFile(preparedFile, 'utf8');
  assert.match(data, new RegExp(saved.id, 'u'));
  assert.doesNotMatch(data, /PRIVATE_CALENDAR_SENTINEL/u);
  const legacy = await old.get(lastWeek);
  assert.doesNotMatch(JSON.stringify(legacy), /REVOKED_WEEKLY_TITLE_SENTINEL/u);
  const plan = legacy.snapshot.sections.find(({ key }) => key === 'weekly-plan')?.weeklyPlan;
  assert.equal(plan?.goal, '保留旧周计划目标');
  assert.equal(plan?.availableDays, 4);
  await old.patch(lastWeek, legacy.revision, { status: 'reviewed', userMarkdown: '旧人工原文' });
  const oldBefore = await old.get(lastWeek);
  // Recheck the same selected week after the user reviews the old report.
  now = Date.parse('2026-01-05T02:00:00Z');
  const rerun = await restarted.runNow(weeklyReviewType);
  assert.equal((await wait(rerun.id)).status, 'succeeded');
  assert.deepEqual(await old.get(lastWeek), oldBefore);
  assert.deepEqual(await personal.get(lastWeek), prepared);
  assert.equal(legacyInputs.length, 1);
});
