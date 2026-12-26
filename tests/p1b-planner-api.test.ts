import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import express, { type ErrorRequestHandler } from 'express';
import test from 'node:test';
import { registerPlannerRoutes } from '../server/planner-api.ts';
import { registerWeeklyPlanRoutes } from '../server/weekly-plans-api.ts';
import { runInAutomationContext } from '../services/automation/context.ts';
import { PlannerStore } from '../services/planner/store.ts';
import type { PlannerView } from '../services/planner/types.ts';
import { fixture } from './support/pb02-fixture.ts';

test('P1b planner API shares the weekly session and rejects cross-site, non-JSON and oversized writes', async (t) => {
  const f = await fixture(t);
  const app = express();
  const store = new PlannerStore(f.root, f.store);
  registerPlannerRoutes(app, store, registerWeeklyPlanRoutes(app, f.store));
  const sendError: ErrorRequestHandler = (error: { status?: number; code?: string }, _req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.status ?? 500).json({ error: { code: error.code } });
  };
  app.use(sendError);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const live = app.listen(0, '127.0.0.1', () => resolve(live));
    live.once('error', reject);
  });
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  const planner = origin + '/api/planner';

  const query = planner + '?from=2026-12-21&to=2027-01-31';
  const initial = await fetch(query);
  assert.equal(initial.status, 200);
  assert.equal(initial.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await readdir(f.root), []);
  const view = (await initial.json()) as PlannerView;
  const session = await fetch(origin + '/api/weekly-plans/session');
  const { writeToken } = (await session.json()) as { writeToken: string };
  assert.ok(writeToken);
  const command = {
    baseRevision: view.revision,
    baseWeeklyRevision: view.weeklyRevision,
    operationId: randomUUID(),
    command: { type: 'create', title: '隔离日程', date: '2026-12-26' },
  };
  const write = (headers: HeadersInit, body = JSON.stringify(command)) =>
    fetch(planner + '/commands', { method: 'POST', headers, body });
  const json = { 'content-type': 'application/json' };
  const authorized = { ...json, 'x-fmcg-weekly-plan-token': writeToken };
  assert.equal((await fetch(query, { headers: { origin: 'https://cross-site.invalid' } })).status, 403);
  assert.equal((await write({ ...authorized, origin: 'https://cross-site.invalid' })).status, 403);
  assert.equal((await write(json)).status, 403);
  assert.equal((await write({ ...authorized, 'content-type': 'text/plain' })).status, 415);
  assert.equal((await write(authorized, '{')).status, 400);
  assert.equal((await write(authorized, JSON.stringify('a'.repeat(3 * 1024 * 1024)))).status, 413);
  await assert.rejects(
    runInAutomationContext(
      { runId: randomUUID(), usage: { requests: 0, unknownUsageCount: 0, inputTokens: 0, outputTokens: 0 } },
      () => store.execute(command),
    ),
    { code: 'AUTOMATION_FORMAL_WRITE_FORBIDDEN', status: 403 },
  );
  assert.deepEqual(await readdir(f.root), []);

  const saved = await write(authorized);
  assert.equal(saved.status, 200);
  assert.equal(saved.headers.get('cache-control'), 'no-store');
  const { id } = (await saved.json()) as { id: string };
  const retry = await write(authorized);
  assert.deepEqual(await retry.json(), { replayed: true, id });
  const fresh = (await (await fetch(query)).json()) as PlannerView;
  assert.deepEqual(
    fresh.items.map((item) => item.id),
    [id],
  );
});
