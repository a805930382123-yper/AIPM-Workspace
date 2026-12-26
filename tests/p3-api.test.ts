import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express, { type ErrorRequestHandler } from 'express';
import { registerWorkspaceRoutes } from '../server/workspaces-api.ts';
import { LlmAttemptLedger, resolveRouterConfig } from '../services/llm/provider-router.ts';
import { MeetingStore } from '../services/meeting/store.ts';
import { NewsService } from '../services/news/service.ts';
import { PlannerStore } from '../services/planner/store.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { PromptStore } from '../services/prompt/store.ts';
import { RawStore } from '../services/raw/store.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { WikiStore } from '../services/wiki/store.ts';
import { WorkItemStore } from '../services/work-items/store.ts';
import { workspaceVisibility } from '../services/workspace/visibility.ts';
import { businessModes } from '../services/workspaces/business.ts';
import { createSpaceContext } from '../services/workspaces/context.ts';
import { WorkspaceStore } from '../services/workspaces/store.ts';
import type { Ask, Preview, SpaceCommand, SpaceView } from '../services/workspaces/types.ts';

test('P3 HTTP confirms exact review inputs and protects old, unadopted and source-revoked suggestions', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'aipm-p3-api-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const raws = new RawStore(root);
  await raws.initialize();
  const wiki = new WikiStore(root, raws);
  const work = new WorkItemStore(root, raws);
  const blueprints = new ProductBlueprintStore(root, raws, wiki, work);
  const meetings = new MeetingStore(root);
  const visibility = workspaceVisibility({
    raws,
    wiki,
    work,
    blueprints,
    meetings,
    prompts: new PromptStore(root, wiki),
  });
  const weeklyPlans = new WeeklyPlanStore(root, blueprints, work, undefined, visibility);
  const ledger = new LlmAttemptLedger(root);
  let base = '';
  const context = createSpaceContext({
    visibility,
    weeklyPlans,
    planner: new PlannerStore(root, weeklyPlans),
    news: new NewsService({
      root,
      clock: () => new Date('2026-12-26T10:00:00Z'),
      aiEnabled: false,
      readSources: async () => ({ items: [], sources: [] }),
      providerFactory: async () => undefined,
    }),
    llmAttempts: ledger,
    loadRouting: async () =>
      resolveRouterConfig(
        { baseUrl: `${base}/fake/v1`, model: 'p3-synthetic', apiKey: 'p3-loopback-token', source: 'env' },
        {},
        {},
      ),
  });
  const store = new WorkspaceStore(root, context);
  const app = express();
  const requests: Array<{ model: string; messages: { content: string }[] }> = [];
  const original = '原判断：高频月报可能适合固定筛选。';
  const quote = '只有三个周期的脱敏样本。';
  const knownSource = await raws.create({
    sourceType: 'report',
    sourceName: '回环夹具',
    tags: [],
    title: '匿名报表记录',
    body: quote,
  });
  const hiddenSource = await raws.create({
    sourceType: 'report',
    sourceName: '回环夹具',
    tags: [],
    title: '未选资料',
    body: '禁止外送的未选资料 2816',
  });
  const { types } = await meetings.getCatalog();
  const { meeting } = await meetings.create({
    requestId: randomUUID(),
    title: '仅限本机的会议 5137',
    meeting_date: '2026-12-26',
    meeting_type: types[0].id,
    confidentiality: 'Public',
  });
  let fabricate = false;
  app.post('/fake/v1/chat/completions', express.json(), (req, res) => {
    requests.push(req.body);
    const reply = {
      evidence: [
        { source: 'selection', quote: original },
        { source: '1', quote: fabricate ? '编造的结论。' : quote },
      ],
      summary: '先核对固定筛选条件与周期变化。',
      inferences: ['三个周期存在偏差风险。'],
      questions: ['按非典型月份能否重跑同一口径？'],
      sections: businessModes.review.sections.map((title) => ({
        title,
        text: '提取一份非典型月份报表与人工结果对账。',
      })),
    };
    res.json({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }] });
  });
  const writeHeader = 'x-fmcg-weekly-plan-token';
  registerWorkspaceRoutes(app, store, (req) => req.get(writeHeader) === 'synthetic');
  const sendError: ErrorRequestHandler = (error: { status?: number; code?: string }, _req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.status ?? 500).json({ code: error.code });
  };
  app.use(sendError);
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  base = `http://127.0.0.1:${address.port}`;

  const uri = `${base}/api/workspaces`;
  const post = (suffix: string, value: unknown) =>
    fetch(uri + suffix, {
      method: 'POST',
      body: JSON.stringify(value),
      headers: { 'content-type': 'application/json', [writeHeader]: 'synthetic' },
    });
  const ok = async <T>(response: Promise<Response>): Promise<T> => {
    const res = await response;
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    return body as T;
  };
  const command = (view: SpaceView, command: SpaceCommand) =>
    post(`/${view.id}/commands`, { revision: view.revision, operationId: randomUUID(), command });
  const ref = { kind: 'raw', id: knownSource.id } as const;
  const unselected = { kind: 'raw', id: hiddenSource.id } as const;
  const localOnly = { kind: 'meeting', id: meeting.meeting_id } as const;
  const concept = await ok<SpaceView>(post('', { operationId: randomUUID(), idea: '继续核对匿名月报 9146' }));
  let view = await ok<SpaceView>(command(concept, { type: 'attach', ref }));
  view = await ok<SpaceView>(command(view, { type: 'attach', ref: unselected }));
  view = await ok<SpaceView>(command(view, { type: 'attach', ref: localOnly }));
  const local = '这段保留本机 7512\n';
  const draft = { body: local + original + '\n未选文字 8721', questions: '用户原问题保持原字句', cursor: 0 };
  view = await ok<SpaceView>(command(view, { type: 'save', draft }));
  const route = `/${view.id}`;
  const review: Ask = {
    mode: 'review',
    text: '',
    target: { endpoint: 'primary', tier: 'heavy' },
    refs: [ref],
    history: false,
    selection: { start: local.length, end: local.length + original.length },
  };
  const preview = (view: SpaceView, ask = review) => post(`${route}/preview`, { revision: view.revision, ask });
  const confirm = async (view: SpaceView) => {
    const approved = await ok<Preview>(preview(view));
    return { revision: view.revision, proof: approved.proof, ask: review, operationId: randomUUID() };
  };

  assert.equal((await preview(view, { ...review, selection: undefined, refs: [], history: true })).status, 400);
  assert.equal((await preview(view, { ...review, mode: 'debrief' })).status, 400);
  assert.equal((await preview(view, { ...review, refs: [localOnly] })).status, 403);
  assert.equal((await preview(view, { ...review, selection: { start: 0, end: 10000 } })).status, 400);
  assert.equal((await preview(view, { ...review, refs: [ref], selection: undefined })).status, 200);
  const approved = await ok<Preview>(preview(view));
  assert.equal(requests.length, 0);
  assert.equal(JSON.parse(approved.content).selectedText, original);
  assert.doesNotMatch(approved.content, /7512|8721|2816|9146|5137/u);
  assert.equal(
    (
      await post(`${route}/ask`, {
        revision: view.revision,
        proof: approved.proof,
        operationId: randomUUID(),
        ask: { ...review, text: '改动本轮输入' },
      })
    ).status,
    409,
  );
  assert.equal(requests.length, 0);

  fabricate = true;
  const rejected = await post(`${route}/ask`, await confirm(view));
  assert.equal(rejected.status, 502);
  assert.deepEqual(await rejected.json(), { code: 'SPACE_MODEL_INVALID_REPLY' });
  assert.equal(requests[0].messages[1].content, approved.content);
  assert.equal(requests[0].model, 'p3-synthetic');
  view = await ok<SpaceView>(fetch(uri + route));
  assert.equal(view.calls, 1);
  assert.deepEqual(view.messages, concept.messages);

  fabricate = false;
  const confirmation = await confirm(view);
  view = await ok<SpaceView>(post(`${route}/ask`, confirmation));
  assert.deepEqual(await ok<SpaceView>(post(`${route}/ask`, confirmation)), view);
  assert.equal(requests.length, 2);
  const reply = view.messages.at(-1);
  assert.ok(reply?.role === 'assistant');
  assert.equal(reply.mode, 'review');
  assert.equal(reply.selection, undefined);
  assert.equal(reply.draftRevision, view.draft.revision);
  assert.equal(view.draft.body, draft.body);
  const exported = (view: SpaceView) => post(`${route}/export`, { revision: view.revision });
  assert.doesNotMatch((await ok<{ markdown: string }>(exported(view))).markdown, /须由人复核/u);

  const revised = { ...draft, body: draft.body + '\n人工追加' };
  view = await ok<SpaceView>(command(view, { type: 'save', draft: revised }));
  assert.equal((await command(view, { type: 'adopt', messageId: reply.id })).status, 409);
  assert.equal((await ok<SpaceView>(fetch(uri + route))).draft.body, revised.body);
  view = await ok<SpaceView>(post(`${route}/ask`, await confirm(view)));
  view = await ok<SpaceView>(command(view, { type: 'adopt', messageId: view.messages.at(-1)!.id }));
  assert.ok(view.draft.body.startsWith(revised.body + '\n\n'));
  const markdown = (await ok<{ markdown: string }>(exported(view))).markdown;
  assert.match(markdown, /输入摘录[\s\S]*匿名报表记录[\s\S]*只有三个周期的脱敏样本。/u);
  assert.match(markdown, /用户原问题保持原字句/u);
  assert.equal((await preview(view, { ...review, refs: [] })).status, 403);

  view = await ok<SpaceView>(command(view, { type: 'detach', ref }));
  const reopened = new WorkspaceStore(root, context);
  assert.equal((await reopened.get(view.id)).draft.body, view.draft.body);
  assert.equal((await preview(view)).status, 403);
  await raws.delete(knownSource.id);
  const revoked = await reopened.get(view.id);
  assert.equal(revoked.blocked, true);
  assert.deepEqual(revoked.messages, []);
  assert.equal(revoked.draft.body, '');
  assert.equal((await exported(view)).status, 403);
  assert.equal((await ledger.read()).endpoints.primary.attempts, 3);
});
