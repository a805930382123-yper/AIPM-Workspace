import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { LlmAttemptLedger, resolveRouterConfig } from '../services/llm/provider-router.ts';
import { createSpaceContext } from '../services/workspaces/context.ts';
import { WorkspaceStore } from '../services/workspaces/store.ts';
import type { Ask, SpaceCommand, SpaceMessage, SpaceRef, SpaceReply, SpaceView } from '../services/workspaces/types.ts';

const target = { endpoint: 'primary', tier: 'light' } as const;
const answer: SpaceReply = {
  facts: [],
  summary: '先试可改的模板。',
  inferences: [],
  questions: ['哪些筛选每次都相同？', '另一条问题哨兵'],
  suggestion: '带同一期结果和一行明细对照。',
};
const ask: Ask = { mode: 'discuss', text: '做采购月报，要直接上长期记忆吗？', refs: [], history: false, target };

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'aipm-p7-discuss-'));
  const requests: Array<{ system: string; content: string }> = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const { messages } = JSON.parse(raw) as { messages: { content: string }[] };
    requests.push({ system: messages[0].content, content: messages[1].content });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }] }));
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const first: SpaceRef = { kind: 'local', id: randomUUID() };
  const second: SpaceRef = { kind: 'local', id: randomUUID() };
  let firstTitle = '前轮手选资料';
  const llmAttempts = new LlmAttemptLedger(root);
  const ctx = createSpaceContext({
    visibility: { raw: unused, wiki: unused, work: unused, blueprint: unused, meeting: unused },
    news: { edition: unused },
    planner: {
      getLocal: async (id) => ({
        title: id === first.id ? firstTitle : '这轮新增的对照资料',
        kind: 'task',
        date: '2026-12-28',
        time: null,
        completedAt: null,
      }),
    },
    weeklyPlans: { readSnapshot: unused },
    llmAttempts,
    loadRouting: async () =>
      resolveRouterConfig(
        {
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          model: 'p7-loopback',
          apiKey: 'p7-synthetic',
          source: 'env',
        },
        {},
        {},
      ),
  });
  const store = new WorkspaceStore(root, ctx);
  const command = (view: SpaceView, command: SpaceCommand) =>
    store.command(view.id, { revision: view.revision, operationId: randomUUID(), command });
  const preview = (view: SpaceView, ask: Ask) => store.preview(view.id, { revision: view.revision, ask });
  return {
    first,
    second,
    requests,
    llmAttempts,
    ctx,
    store,
    command,
    preview,
    renameFirst: () => (firstTitle += '修订'),
  };
}

async function unused(): Promise<never> {
  assert.fail('Unexpected source lookup');
}

test('P7 confirms the exact discussion history and renumbered references sent to a loopback model', async (t) => {
  const f = await fixture(t);
  let view = await f.store.create({ operationId: randomUUID(), idea: '本机开场记录哨兵' });
  view = await f.command(view, { type: 'attach', ref: f.first });
  view = await f.command(view, { type: 'attach', ref: f.second });
  view = await f.command(view, { type: 'save', draft: { body: '用户手稿哨兵', questions: '手稿问题哨兵', cursor: 0 } });
  const firstAsk = { ...ask, refs: [f.first] };
  const firstPreview = await f.preview(view, firstAsk);
  assert.equal(f.requests.length, 0);
  const confirm = (view: SpaceView, ask: Ask, proof: string) =>
    f.store.ask(
      view.id,
      { revision: view.revision, ask, proof, operationId: randomUUID() },
      new AbortController().signal,
    );
  view = await confirm(view, firstAsk, firstPreview.proof);
  assert.equal(f.requests[0].content, firstPreview.content);
  assert.match(f.requests[0].system, /先直接回答本轮问题[\s\S]*openQuestion/u);
  assert.match(f.requests[0].system, /已经说清的就别再问[\s\S]*最多一条可具体回答的关键追问/u);
  view = await f.command(view, { type: 'note', text: '仅存本机的讨论旁记哨兵', localMode: 'fit' });

  const followup = { ...ask, text: '门店和品类固定，每月只换月份', refs: [f.second, f.first], history: true };
  const preview = await f.preview(view, followup);
  const noHistory = await f.preview(view, { ...followup, history: false });
  assert.notEqual(preview.proof, noHistory.proof);
  assert.deepEqual(JSON.parse(noHistory.content).history, []);
  assert.deepEqual(JSON.parse(preview.content).history, [
    { question: ask.text, summary: answer.summary, sourceNumbers: [2], openQuestion: answer.questions[0] },
  ]);
  assert.doesNotMatch(preview.content, /哨兵/u);
  assert.deepEqual(JSON.parse((await f.preview(view, { ...followup, refs: [f.second] })).content).history, []);
  assert.equal(f.requests.length, 1);
  await assert.rejects(confirm(view, followup, noHistory.proof), /重新预览/u);
  assert.equal(f.requests.length, 1);
  const next = await confirm(view, followup, preview.proof);
  assert.equal(f.requests[1].content, preview.content);
  assert.deepEqual(next.draft, view.draft);
  assert.equal(next.calls, 2);
  assert.equal((await f.llmAttempts.read()).endpoints.primary.attempts, 2);

  f.renameFirst();
  const staleHistory = await f.preview(next, followup);
  assert.deepEqual(JSON.parse(staleHistory.content).history, []);
  assert.equal(f.requests.length, 2);
});

test('P7 carries one bounded question from the latest eligible discussion and excludes other work', async (t) => {
  const f = await fixture(t);
  const view = await f.store.create({ operationId: randomUUID(), idea: '起始想法' });
  const base = await f.ctx.prepare(view, ask);
  const at = '2026-12-28T00:00:00.000Z';
  type Assistant = Extract<SpaceMessage, { role: 'assistant' }>;
  const pair = (text: string, fields: Partial<Assistant> = {}): SpaceMessage[] => [
    { id: randomUUID(), at, role: 'user', text },
    {
      id: randomUUID(),
      at,
      role: 'assistant',
      draftRevision: view.draft.revision,
      model: base.preview.model,
      mode: 'discuss',
      refs: [],
      sourceFingerprint: base.sourceFingerprint,
      answer,
      ...fields,
    },
  ];
  const current = { ...ask, text: '补充了时间范围', history: true };
  const open = '请核对'.repeat(100) + '尾部哨兵？';
  const messages: SpaceMessage[] = [
    ...pair('超过三轮哨兵'),
    ...pair('前一轮'),
    ...pair('前二轮'),
    ...pair('最近可用轮', { answer: { ...answer, questions: [open, '第二条哨兵'] } }),
    ...pair('受别的客户限制哨兵', { answer: { ...answer, questions: ['客户名称 北海鲜果'] } }),
    ...pair('评审哨兵', { mode: 'review' }),
    ...pair('改写哨兵', { mode: 'rewrite', selection: { start: 0, end: 3, original: '手稿哨兵' } }),
    ...pair('整理哨兵', { mode: 'organize' }),
    ...pair('提炼哨兵', { mode: 'organize', recapIds: [randomUUID()] }),
    { id: randomUUID(), at, role: 'user', text: '独留旁记哨兵' },
  ];
  const withPrior = { ...view, messages };
  const preview = (await f.ctx.prepare(withPrior, current)).preview;
  const history = JSON.parse(preview.content).history;
  assert.deepEqual(
    history.map(({ question }: { question: string }) => question),
    ['前一轮', '前二轮', '最近可用轮'],
  );
  assert.ok(history.slice(0, 2).every((row: object) => !Object.hasOwn(row, 'openQuestion')));
  assert.equal(history[2].openQuestion, open.slice(0, 280));
  assert.doesNotMatch(preview.content, /哨兵/u);
  assert.equal(f.requests.length, 0);
});
