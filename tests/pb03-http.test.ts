import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import express from 'express';
import { registerAutomationRoutes } from '../server/automation-api.ts';
import { AutomationScheduler } from '../services/automation/scheduler.ts';
import { RemindersStore } from '../services/automation/reminders.ts';
import { createWeeklyReview } from '../services/automation/tasks/weekly-review.ts';
import { scanWorkReminders } from '../services/automation/tasks/work-reminders.ts';
import { WeeklyReviewStore } from '../services/automation/weekly-review-store.ts';
import type { WeeklyReviewSources } from '../services/automation/weekly-review-snapshot.ts';
import { weeklyReviewPeriod } from '../services/automation/weekly-review-snapshot.ts';
import type { LlmProvider } from '../services/llm/provider.ts';
import { RawStore } from '../services/raw/store.ts';
import { WikiStore } from '../services/wiki/store.ts';
import { PromptStore } from '../services/prompt/store.ts';
import { DraftStore } from '../services/wiki/drafts.ts';
import { WorkItemStore } from '../services/work-items/store.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import type { ExtractionRunner } from '../services/llm/jobs.ts';

test('PB03-04 HTTP keeps revision/edit/archive protections and exposes frozen plan facts through existing routes', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb03-http-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const now = Date.parse('2026-11-29T01:00:00.000Z');
  const raws = new RawStore(root);
  await raws.initialize();
  const wiki = new WikiStore(root, raws);
  await wiki.initialize();
  const prompts = new PromptStore(root, wiki);
  await prompts.initialize();
  const drafts = new DraftStore(root);
  await drafts.initialize();
  const work = new WorkItemStore(root, raws);
  const plans = new WeeklyPlanStore(root, new ProductBlueprintStore(root, raws, wiki, work), work);
  let view = await plans.get('2026-W48', new Date(now));
  const result = await plans.execute(
    '2026-W48',
    {
      operationId: randomUUID(),
      baseRevision: view.revision,
      command: {
        type: 'create_task',
        title: 'HTTP 合成计划',
        expectedOutput: 'HTTP_EXPECTED_PRIVATE',
        actualOutput: '',
        estimateDays: 1,
        links: {},
      },
    },
    new Date(now),
  );
  view = result.view;
  const reminders = new RemindersStore(
    root,
    { send: async () => ({ deliveryStatus: 'suppressed_non_windows' }) },
    () => now,
  );
  const store = new WeeklyReviewStore(root, () => now);
  const sources: WeeklyReviewSources = {
    root,
    raws,
    wiki,
    prompts,
    runner: { recoveryJobs: () => [] } as unknown as ExtractionRunner,
    workItems: work,
    weeklyPlans: plans,
    news: {
      edition: async () => null,
      rawSaves: () => ({ confirmedBetween: async () => 0 }),
    } as unknown as WeeklyReviewSources['news'],
    lint: { get: async () => assert.fail('No lint records') },
    inspections: { get: async () => assert.fail('No inspections') },
    get automation() {
      return scheduler;
    },
  };
  const task = createWeeklyReview(store, sources, () => now);
  let provider: LlmProvider | undefined = undefined;
  const scheduler = new AutomationScheduler({
    root,
    clock: () => now,
    instance: {
      pid: process.pid,
      port: 0,
      mode: 'development',
      hostname: os.hostname(),
      startedAt: new Date(now).toISOString(),
    },
    tasks: [task.task],
    withProvider: async (execute) => execute(() => provider),
  });
  await scheduler.initialize();
  t.after(() => scheduler.stop());
  const app = express();
  registerAutomationRoutes(app, scheduler, undefined, undefined, reminders, { store, task });
  app.use(
    (
      error: { status?: number; code?: string },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      void _next;
      res.status(error.status ?? 500).json({ code: error.code });
    },
  );
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  const base = 'http://127.0.0.1:' + addr.port + '/api/automation';
  const headers = { 'content-type': 'application/json', 'x-fmcg-automation-token': scheduler.status().writeToken };
  const send = (route: string, body: unknown, method = 'POST') =>
    fetch(base + route, { headers, method, body: JSON.stringify(body) });
  const run = async (response: Response, status = 'succeeded') => {
    assert.equal(response.status, 202);
    const queued = await response.json();
    for (let i = 0; i < 300; i++) {
      const record = await scheduler.getRun(queued.id);
      if (record.endedAt) {
        assert.equal(record.status, status);
        return;
      }
      await sleep(10);
    }
    assert.fail('isolated review run timed out');
  };
  await reminders.scan(
    (settings, at) =>
      scanWorkReminders(
        {
          root,
          items: work,
          weeklyPlans: plans,
          raws,
          analysis: { reminderBasis: async () => assert.fail('No product analysis') },
        },
        settings,
        at,
        new AbortController().signal,
      ),
    new AbortController().signal,
  );
  const reminderView = await (await fetch(base + '/reminders')).json();
  assert.equal(reminderView.items[0].itemKind, 'weekly_task');
  assert.equal(reminderView.items[0].scheduledWeek, '2026-W48');
  assert.equal((await send('/reminders/' + reminderView.items[0].id + '/ack', {})).status, 200);
  assert.equal((await send('/reminders/' + reminderView.items[0].id + '/snooze', { until: '2026-11-30' })).status, 200);
  await run(await send('/weekly-reviews/2026-W48/regenerate', { baseRevision: 0, overwriteEdited: false }));
  const first = await (await fetch(base + '/weekly-reviews/2026-W48')).json();
  assert.equal(first.aiStatus, 'facts_only');
  assert.equal(first.snapshot.hasActivity, true);
  const section = first.snapshot.sections.find((s: { key: string }) => s.key === 'weekly-plan');
  assert.equal(section.entries[0].expectedOutput, 'HTTP_EXPECTED_PRIVATE');
  assert.equal(section.entries[0].actualOutput, '');
  const markdown = await (await fetch(base + '/weekly-reviews/2026-W48/export')).text();
  assert(markdown.replaceAll('\\_', '_').includes('HTTP_EXPECTED_PRIVATE'));
  assert(markdown.includes('实际产出：未填写'));
  assert(markdown.includes('待开始'));
  assert.equal(
    (await send('/weekly-reviews/2026-W48', { baseRevision: 1, userMarkdown: '人工备注' }, 'PATCH')).status,
    200,
  );
  assert.equal((await send('/weekly-reviews/2026-W48', { baseRevision: 1, status: 'reviewed' }, 'PATCH')).status, 409);
  assert.equal(
    (await send('/weekly-reviews/2026-W48/regenerate', { baseRevision: 2, overwriteEdited: false })).status,
    409,
  );
  await plans.execute(
    '2026-W48',
    {
      operationId: randomUUID(),
      baseRevision: view.revision,
      command: {
        type: 'update_task',
        ownerWeek: '2026-W48',
        taskId: result.taskIds[0],
        title: '后来更改',
        expectedOutput: '后来产出',
        actualOutput: '后来完成',
        estimateDays: 1,
        links: {},
        status: 'done',
      },
    },
    new Date(now),
  );
  assert.equal(
    (await (await fetch(base + '/weekly-reviews/2026-W48')).json()).snapshot.sections.find(
      (s: { key: string }) => s.key === 'weekly-plan',
    ).entries[0].title,
    'HTTP 合成计划',
  );
  assert.equal((await send('/weekly-reviews/2026-W48', { baseRevision: 2, status: 'reviewed' }, 'PATCH')).status, 200);
  assert.equal(await store.prepare('2026-W48'), null);
  assert.equal((await fetch(base + '/weekly-reviews/2026-W48/export')).status, 200);
  assert.equal((await fetch(base + '/weekly-reviews')).status, 200);
  // Old facts without PB03 fields remain editable, archivable and exportable without migration.
  const oldPeriod = weeklyReviewPeriod(now, '2026-W47');
  const old = await store.writeFacts(oldPeriod, 0, { sections: [], hasActivity: false });
  assert.equal(
    (
      await send(
        '/weekly-reviews/2026-W47',
        { baseRevision: old.revision, userMarkdown: '旧周报', status: 'reviewed' },
        'PATCH',
      )
    ).status,
    200,
  );
  assert((await (await fetch(base + '/weekly-reviews/2026-W47/export')).text()).includes('旧周报'));
  let fakeCalls = 0;
  provider = {
    name: 'local-fake',
    model: 'synthetic',
    complete: async (request) => {
      fakeCalls++;
      assert(!request.user.includes('后来产出'));
      assert(!request.user.includes('后来完成'));
      throw Error('synthetic failure');
    },
  };
  let settings = (await store.list()).settings;
  await store.updateSettings(settings.revision, false);
  let current = await store.get('2026-W48');
  await run(
    await send('/weekly-reviews/2026-W48/regenerate', { baseRevision: current.revision, overwriteEdited: true }),
  );
  assert.equal(fakeCalls, 0);
  assert.equal((await store.get('2026-W48')).aiStatus, 'facts_only');
  settings = (await store.list()).settings;
  await store.updateSettings(settings.revision, true);
  current = await store.get('2026-W48');
  await run(
    await send('/weekly-reviews/2026-W48/regenerate', { baseRevision: current.revision, overwriteEdited: true }),
    'failed',
  );
  const failed = await store.get('2026-W48');
  assert.equal(fakeCalls, 1);
  assert.equal(failed.aiStatus, 'ai_failed');
  assert.equal(failed.snapshot.sections.find((s) => s.key === 'weekly-plan')?.entries[0]?.actualOutput, '后来完成');
});
