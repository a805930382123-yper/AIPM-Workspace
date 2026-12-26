import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import express, { type ErrorRequestHandler } from 'express';
import test from 'node:test';
import { registerPersonalWeeklyRoutes } from '../server/personal-weekly-api.ts';
import { registerPlannerRoutes } from '../server/planner-api.ts';
import { registerWeeklyPlanRoutes } from '../server/weekly-plans-api.ts';
import { runInAutomationContext } from '../services/automation/context.ts';
import { emptyWeeklyReviewUsage } from '../services/automation/weekly-review-store.ts';
import { PersonalWeeklyStore } from '../services/planner/personal-weekly.ts';
import type { PersonalWeekly } from '../services/planner/personal-types.ts';
import { PlannerStore } from '../services/planner/store.ts';
import { fixture } from './support/pb02-fixture.ts';

test('P1c report preview is lazy, read-only, and uses the Shanghai year boundary', async (t) => {
  const f = await fixture(t);
  const app = express();
  let reads = 0;
  let completedAt: string | undefined;
  const report = new PersonalWeeklyStore(
    f.root,
    {
      planner: {
        async localCompletions() {
          reads++;
          return completedAt ? [{ id: 'local-1', title: '个人事项标题哨兵', kind: 'task', completedAt }] : [];
        },
      },
      weeklyPlans: f.store,
      workItems: { scanForWeeklyReview: async () => ({ items: [], issues: [] }) },
      raws: { sourceSummary: async () => undefined },
    },
    () => Date.parse('2026-01-04T16:00:00Z'),
  );
  registerPlannerRoutes(app, new PlannerStore(f.root, f.store), registerWeeklyPlanRoutes(app, f.store));
  registerPersonalWeeklyRoutes(app, report);
  const errorHandler: ErrorRequestHandler = (error: { status?: number; code?: string }, _req, res, next) => {
    if (res.headersSent) return next(error);
    return res.status(error.status ?? 500).json({ error: error.code });
  };
  app.use(errorHandler);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const live = app.listen(0, '127.0.0.1', () => resolve(live));
    live.once('error', reject);
  });
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  const url = origin + '/api/planner/personal-weekly';
  const unauthorized = await fetch(url, { headers: { origin: 'https://cross-site.invalid' } });
  assert.equal(unauthorized.status, 403);
  assert.equal(reads, 0);
  const response = await fetch(url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const current = (await response.json()) as PersonalWeekly;
  assert.equal(current.weekKey, '2026-W02');
  assert.equal(current.start, '2026-01-05');
  assert.equal(current.end, '2026-01-11');
  assert.equal(current.partialWeek, true);
  assert.deepEqual(current.lines, []);
  const previous = (await (await fetch(url + '?week=2026-W01')).json()) as PersonalWeekly;
  assert.equal(previous.start, '2025-12-29');
  assert.equal(previous.end, '2026-01-04');
  assert.equal(previous.partialWeek, false);
  assert.equal((await fetch(url + '?week=2026-W01&week=2026-W02')).status, 400);
  assert.equal((await fetch(url + '?week=2026-W03')).status, 400);
  assert.deepEqual(await readdir(f.root), []);

  completedAt = '2026-01-04T15:59:59Z';
  const withFact = (await (await fetch(url + '?week=2026-W01')).json()) as PersonalWeekly;
  assert.deepEqual(withFact.lines, ['完成「个人事项标题哨兵」']);
  const session = await fetch(origin + '/api/weekly-plans/session');
  const { writeToken } = (await session.json()) as { writeToken: string };
  const note = '人工补充\n  保留原文';
  const input = { weekKey: withFact.weekKey, basis: withFact.basis, revision: withFact.revision, note };
  const json = { 'content-type': 'application/json' };
  const authorized = { ...json, 'x-fmcg-weekly-plan-token': writeToken };
  const save = (data: unknown, headers: HeadersInit = authorized) =>
    fetch(url, { method: 'POST', headers, body: JSON.stringify(data) });
  assert.equal((await save(input, json)).status, 403);
  assert.equal((await save(input, { ...authorized, 'content-type': 'text/plain' })).status, 415);
  assert.equal((await save(input, { ...authorized, origin: 'https://cross-site.invalid' })).status, 403);
  assert.equal((await save({ ...input, lines: [] })).status, 400);
  assert.equal((await save({ ...input, note: '字'.repeat(4001) })).status, 400);
  await assert.rejects(
    runInAutomationContext({ runId: 'isolated-personal-write', usage: emptyWeeklyReviewUsage() }, () =>
      report.save(input),
    ),
    { code: 'AUTOMATION_FORMAL_WRITE_FORBIDDEN', status: 403 },
  );
  const savedResponse = await save(input);
  assert.equal(savedResponse.status, 200);
  assert.equal(savedResponse.headers.get('cache-control'), 'no-store');
  const saved = (await savedResponse.json()) as PersonalWeekly;
  assert.equal(saved.note, note);
  assert.equal(saved.changed, false);
  assert.notEqual(saved.revision, input.revision);
  assert.equal((await save({ ...input, note: '旧页面试图覆盖' })).status, 409);
  completedAt = undefined;
  assert.equal((await save({ ...input, revision: saved.revision })).status, 409);
  const changed = (await (await fetch(url + '?week=2026-W01')).json()) as PersonalWeekly;
  assert.deepEqual(changed.lines, []);
  assert.equal(changed.changed, true);
  assert.equal(changed.note, note);
  assert.notEqual(changed.basis, saved.basis);
  assert.equal(changed.revision, saved.revision);
  const concurrent = { ...input, basis: changed.basis, revision: changed.revision };
  const edits = await Promise.all([save(concurrent), save({ ...concurrent, note: '另一个编辑版本' })]);
  assert.deepEqual(edits.map(({ status }) => status).sort(), [200, 409]);
  const confirmed = edits.find(({ status }) => status === 200)!;
  const updated = (await confirmed.json()) as PersonalWeekly;
  assert.equal(updated.changed, false);
  assert.equal(((await (await fetch(url + '?week=2026-W01')).json()) as PersonalWeekly).note, updated.note);
});
