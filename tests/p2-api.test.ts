import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express, { type ErrorRequestHandler } from 'express';
import test from 'node:test';
import { registerWorkspaceRoutes } from '../server/workspaces-api.ts';
import { WorkspaceStore } from '../services/workspaces/store.ts';
import type { SpaceView } from '../services/workspaces/types.ts';

test('P2 HTTP uses local origin and weekly token, and returns latest views with no-store', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-p2-api-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new WorkspaceStore(root, {
    resolve: async () => [],
    models: async () => ({ options: [], warning: '无测试模型' }),
    prepare: async () => assert.fail('no model request is authorized'),
  });
  const app = express();
  registerWorkspaceRoutes(app, store, (req) => req.get('x-fmcg-weekly-plan-token') === 'testing');
  const sendError: ErrorRequestHandler = (error: { status?: number; code?: string }, _req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.status ?? 500).json({ error: { code: error.code } });
  };
  app.use(sendError);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.once('error', reject);
  });
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const uri = `http://127.0.0.1:${address.port}/api/workspaces`;
  const req = await fetch(uri, { headers: { origin: 'https://another-site.invalid' } });
  assert.equal(req.status, 403);
  assert.equal(req.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await (await fetch(uri + '/models')).json(), { options: [], warning: '无测试模型' });
  const body = { idea: '   从一句话开始  ', operationId: randomUUID() };
  const json = { 'content-type': 'application/json' };
  const allowed = { ...json, 'x-fmcg-weekly-plan-token': 'testing' };
  const post = (suffix: string, data: unknown, headers: HeadersInit = allowed) =>
    fetch(uri + suffix, { method: 'POST', headers, body: JSON.stringify(data) });
  assert.equal((await post('', body, json)).status, 403);
  assert.equal((await post('', body, { ...allowed, 'content-type': 'text/plain' })).status, 415);
  assert.equal((await post('', { ...body, operationId: 'not-a-uuid' })).status, 400);
  assert.equal((await fetch(uri, { method: 'POST', headers: allowed, body: '{' })).status, 400);
  const saved = await post('', body);
  assert.equal(saved.status, 200);
  assert.equal(saved.headers.get('cache-control'), 'no-store');
  const view = (await saved.json()) as SpaceView;
  assert.deepEqual(await (await post('', body)).json(), view);
  const draft = { body: '访谈计划', questions: '待确认对象', cursor: 2 };
  const amend = { revision: view.revision, operationId: randomUUID(), command: { type: 'save', draft } };
  const updated = await post(`/${view.id}/commands`, amend);
  const latest = (await updated.json()) as SpaceView;
  assert.notEqual(latest.revision, view.revision);
  assert.equal(latest.draft.body, draft.body);
  assert.equal((await post(`/${view.id}/export`, { revision: view.revision })).status, 409);
  const exported = await post(`/${view.id}/export`, { revision: latest.revision });
  assert.equal(exported.status, 200);
  const output = (await exported.json()) as { markdown: string; title: string };
  assert.equal(output.title, '从一句话开始');
  assert.match(output.markdown, /^# 从一句话开始\n[\s\S]*工作草稿[\s\S]*访谈计划[\s\S]*待确认对象/u);
});

test('P2 HTTP propagates caller cancellation into the outbound model signal', { timeout: 5_000 }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-p2-http-cancel-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const model = { endpoint: 'primary', tier: 'light', label: '合成模型', model: 'fake-light' } as const;
  const events = new EventEmitter();
  const store = new WorkspaceStore(root, {
    resolve: async () => [],
    models: async () => ({ options: [model] }),
    prepare: async (view) => ({
      preview: { proof: view.revision, model, content: '测试取消', cost: '未知' },
      run: async (signal) => {
        signal.addEventListener('abort', () => events.emit('outboundAbort'), { once: true });
        events.emit('outboundStart');
        await once(events, 'outboundAbort');
        throw signal.reason;
      },
    }),
  });
  const app = express();
  registerWorkspaceRoutes(app, store, () => true);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.once('error', reject);
  });
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const view = await store.create({ operationId: randomUUID(), idea: '请求前原话' });
  const ask = {
    mode: 'discuss',
    text: '用户文字',
    target: { endpoint: model.endpoint, tier: model.tier },
    refs: [],
    history: false,
  };
  const preview = await store.preview(view.id, { revision: view.revision, ask });
  const input = { revision: view.revision, ask, operationId: randomUUID(), proof: preview.proof };
  const running = once(events, 'outboundStart');
  const stopped = once(events, 'outboundAbort');
  const controller = new AbortController();
  const result = fetch(`http://127.0.0.1:${address.port}/api/workspaces/${view.id}/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
    signal: controller.signal,
  });
  const rejected = assert.rejects(result, { name: 'AbortError' });
  await running;
  controller.abort();
  await stopped;
  await rejected;
  const latest = await store.get(view.id);
  assert.equal(latest.calls, 1);
  assert.deepEqual(latest.messages, view.messages);
  await assert.rejects(store.ask(view.id, input, new AbortController().signal), { status: 409 });
});
