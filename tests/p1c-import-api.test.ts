import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import express, { type ErrorRequestHandler } from 'express';
import test from 'node:test';
import { registerPlannerRoutes } from '../server/planner-api.ts';
import { registerWeeklyPlanRoutes } from '../server/weekly-plans-api.ts';
import { runInAutomationContext } from '../services/automation/context.ts';
import { PlannerStore } from '../services/planner/store.ts';
import type { WecomPreview } from '../services/planner/wecom-types.ts';
import { fixture } from './support/pb02-fixture.ts';

test('WeCom preview and confirmation require local JSON and weekly write token, and only a manual confirmation writes', async (t) => {
  const f = await fixture(t);
  const store = new PlannerStore(f.root, f.store);
  const app = express();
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
  const root = 'http://127.0.0.1:' + address.port;
  const session = await fetch(root + '/api/weekly-plans/session');
  const { writeToken } = (await session.json()) as { writeToken: string };
  const json = { 'content-type': 'application/json' };
  const authorized = { ...json, 'x-fmcg-weekly-plan-token': writeToken };
  const request = (stage: 'preview' | 'confirm', body: unknown, headers: HeadersInit = authorized) =>
    fetch(root + '/api/planner/wecom/' + stage, { method: 'POST', headers, body: JSON.stringify(body) });
  const input = { text: '2026-12-28 13:00 业务复核', kind: 'task' };
  for (const stage of ['preview', 'confirm'] as const) {
    const blocked = await request(stage, input, { ...authorized, origin: 'https://cross-site.invalid' });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.headers.get('cache-control'), 'no-store');
    assert.equal((await request(stage, input, json)).status, 403);
    assert.equal((await request(stage, input, { ...authorized, 'content-type': 'text/plain' })).status, 415);
    assert.equal((await request(stage, { ...input, text: 'a'.repeat(129 * 1024) })).status, 413);
  }
  assert.equal((await request('preview', { ...input, eventId: 'unexpected' })).status, 400);
  assert.equal((await request('preview', { ...input, text: '甲'.repeat(16385) })).status, 400);
  assert.equal((await request('preview', { ...input, text: Array(401).fill('甲').join('\n') })).status, 400);
  assert.equal((await request('preview', { ...input, text: Array(101).fill('甲').join('\n') })).status, 400);
  const previewResponse = await request('preview', input);
  assert.equal(previewResponse.status, 200);
  assert.equal(previewResponse.headers.get('cache-control'), 'no-store');
  const { revision, today } = (await previewResponse.json()) as WecomPreview;
  const confirmation = { ...input, revision, today, selected: [1], operationId: randomUUID() };
  assert.equal((await request('confirm', { ...confirmation, selected: [1, 1] })).status, 400);
  assert.equal((await request('confirm', { ...confirmation, operationId: 'pending' })).status, 400);
  assert.equal((await request('confirm', { ...confirmation, selected: [5] })).status, 409);
  await assert.rejects(
    runInAutomationContext(
      { runId: randomUUID(), usage: { requests: 0, unknownUsageCount: 0, inputTokens: 0, outputTokens: 0 } },
      () => store.confirmWecom(confirmation),
    ),
    { code: 'AUTOMATION_FORMAL_WRITE_FORBIDDEN', status: 403 },
  );
  assert.deepEqual(await readdir(f.root), []);
  const response = await request('confirm', confirmation);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), {
    added: 1,
    pending: 0,
    updated: 0,
    removed: 0,
    skipped: 0,
    replayed: false,
  });
  assert.equal((await (await request('confirm', confirmation)).json()).replayed, true);
});
