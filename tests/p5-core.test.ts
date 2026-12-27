import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import express, { type ErrorRequestHandler } from 'express';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { registerCollaborationRoutes } from '../server/collaboration-api.ts';
import { createModelTask } from '../services/collaboration/content.ts';
import { collaborationDirectory, readCollaboration, writeCollaboration } from '../services/collaboration/record.ts';
import { CollaborationStore } from '../services/collaboration/store.ts';
import type {
  CollaborationInput,
  CollaborationPreview,
  CollaborationView,
  DeliverableKind,
  HandoffPreview,
} from '../services/collaboration/types.ts';
import { LlmAttemptLedger, resolveRouterConfig } from '../services/llm/provider-router.ts';
import { MeetingStore } from '../services/meeting/store.ts';
import { NewsService } from '../services/news/service.ts';
import { PlannerStore } from '../services/planner/store.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { PromptStore } from '../services/prompt/store.ts';
import { RawStore } from '../services/raw/store.ts';
import { RecoveryRegistry } from '../services/storage/recovery.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { WikiStore } from '../services/wiki/store.ts';
import { WorkItemStore } from '../services/work-items/store.ts';
import { workspaceVisibility } from '../services/workspace/visibility.ts';
import { createSpaceContext } from '../services/workspaces/context.ts';
import { readWorkspace, writeWorkspace } from '../services/workspaces/record.ts';
import { spaceRefKey } from '../services/workspaces/sources.ts';
import { WorkspaceStore } from '../services/workspaces/store.ts';
import type { SpaceCommand, SpaceView } from '../services/workspaces/types.ts';

const defaultInput: CollaborationInput = {
  text: '采购月报复用固定筛选条件并按月更新账期。',
  useDraft: false,
  useQuestions: false,
  useLastNote: false,
  kinds: ['brief'],
  perspectives: ['business', 'data'],
  refs: [],
  target: { method: 'local' },
};
const modelTarget = { endpoint: 'primary', tier: 'light' } as const;
const token = 'x-fmcg-weekly-plan-token';

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'aipm-p5-core-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const raws = new RawStore(root);
  await raws.initialize();
  const wiki = new WikiStore(root, raws);
  const work = new WorkItemStore(root, raws);
  const blueprints = new ProductBlueprintStore(root, raws, wiki, work);
  const meetings = new MeetingStore(root);
  await meetings.initialize();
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
  let model = 'p5-loopback';
  let configured = false;
  let failingKind: DeliverableKind | undefined;
  let evidenceQuote: string | undefined;
  let pauseResponse = false;
  let modelAborted = false;
  const providerCalls: { kind: DeliverableKind | '围绕问题讨论'; content: string; system: string }[] = [];
  const simulated: string[] = [];
  let waitSimulation = false;
  let failSimulation = false;
  let simulationAborted = false;
  const deps = {
    visibility,
    weeklyPlans,
    planner: new PlannerStore(root, weeklyPlans),
    news: new NewsService({
      root,
      clock: () => new Date('2026-12-27T00:00:00.000Z'),
      aiEnabled: false,
      readSources: async () => assert.fail('no source fetching'),
      providerFactory: async () => assert.fail('no news model'),
    }),
    llmAttempts: ledger,
    loadRouting: async () =>
      resolveRouterConfig(
        configured
          ? {
              baseUrl: base + '/fixture/v1',
              apiKey: 'catch-loopback-only',
              model,
              source: 'env',
            }
          : { baseUrl: '', apiKey: '', model: '', source: 'none' },
        {},
        {},
      ),
    simulate: async ({ markdown }: { markdown: string }, signal: AbortSignal) => {
      simulated.push(markdown);
      if (waitSimulation)
        await setTimeout(30_000, undefined, { signal }).catch((error: unknown) => {
          simulationAborted = signal.aborted;
          throw error;
        });
      if (failSimulation) throw new Error('Synthetic simulator failure');
    },
  };
  const make = () => {
    const spaces = new WorkspaceStore(root, createSpaceContext(deps), (id): Promise<number> => collab.modelCalls(id));
    const collab = new CollaborationStore(root, spaces, deps);
    return { spaces, collab };
  };
  const { spaces, collab } = make();
  const app = express();
  app.post('/fixture/v1/chat/completions', express.json(), (req, res) => {
    const { messages } = req.body as { messages: { content: string }[] };
    const content = messages[1].content;
    const kind = JSON.parse(content).task as DeliverableKind | '围绕问题讨论';
    providerCalls.push({ kind, content, system: messages[0].content });
    if (pauseResponse) {
      res.once('close', () => {
        modelAborted = !res.writableEnded;
      });
      return;
    }
    const answer =
      kind === '围绕问题讨论'
        ? {
            facts: [],
            summary: '核对现行手工操作。',
            inferences: [],
            questions: ['输入记录在哪里？'],
            suggestion: '人工草案建议保留验收待确认项。',
          }
        : kind === failingKind
          ? { incomplete: true }
          : {
              evidence: evidenceQuote ? [{ source: '1', quote: evidenceQuote }] : [],
              summary: '先核对选定范围及快照时间。',
              inferences: ['样本覆盖范围待复核。'],
              questions: ['能否从独立明细验证？'],
              sections: createModelTask(kind, []).sections.map((title) => ({
                title,
                text: '选择一份脱敏样例，对照独立结果并记录失败反馈。',
              })),
            };
    res.json({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }] });
  });
  registerCollaborationRoutes(app, collab, (req) => req.get(token) === 'test-token');
  const errors: ErrorRequestHandler = (
    error: { status?: number; code?: string; message?: string },
    _req,
    res,
    next,
  ) => {
    if (res.headersSent) return next(error);
    res.status(error.status ?? 500).json({ code: error.code, message: error.message });
  };
  app.use(errors);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  base = `http://127.0.0.1:${address.port}`;
  const url = (spaceId: string, route = '') => `${base}/api/collaboration/${spaceId}${route}`;
  const post = (spaceId: string, route: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(url(spaceId, route), {
      method: 'POST',
      headers: { [token]: 'test-token', 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  const ok = async <T>(response: Promise<Response>) => {
    const res = await response;
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const payload = await res.json();
    assert.equal(res.status, 200, JSON.stringify(payload));
    return payload as T;
  };
  function preview(view: SpaceView, input: CollaborationInput = defaultInput) {
    return ok<CollaborationPreview>(post(view.id, '/preview', { spaceRevision: view.revision, input }));
  }
  const raw = (title: string, body: string) =>
    raws.create({ title, body, sourceType: 'report', sourceName: '合成测试', tags: [] });
  const space = (idea = 'P5 合成采购报表') => spaces.create({ operationId: randomUUID(), idea });
  const command = (space: SpaceView, command: SpaceCommand) =>
    spaces.command(space.id, { revision: space.revision, operationId: randomUUID(), command });
  const get = (spaceId: string) => ok<CollaborationView>(fetch(url(spaceId)));
  return {
    root,
    raws,
    wiki,
    meetings,
    work,
    spaces,
    collab,
    make,
    ledger,
    providerCalls,
    simulated,
    raw,
    space,
    command,
    get,
    preview,
    post,
    ok,
    url,
    setModel(next: string) {
      configured = true;
      model = next;
    },
    failModel(kind?: DeliverableKind) {
      failingKind = kind;
    },
    quoteEvidence(quote: string) {
      evidenceQuote = quote;
    },
    pauseModel() {
      pauseResponse = true;
    },
    modelAborted: () => modelAborted,
    simulation(hold: boolean, fail = false) {
      waitSimulation = hold;
      failSimulation = fail;
    },
    simulationAborted: () => simulationAborted,
  };
}

async function until<T>(read: () => T | Promise<T>, check: (value: T) => boolean) {
  for (let count = 0; count < 150; count++) {
    const value = await read();
    if (check(value)) return value;
    await setTimeout(20);
  }
  throw new Error('Synthetic operation did not settle');
}

test('P5 HTTP keeps previews read-only, enforces origin, token, schemas and one confirmation', async (t) => {
  const f = await fixture(t);
  const view = await f.space();
  const other = await f.space('另一个合成空间');
  const request = { spaceRevision: view.revision, input: defaultInput };
  const file = path.join(f.root, collaborationDirectory, `${view.id}.json`);
  const originalWorkspace = await readFile(path.join(f.root, 'state', 'workspaces', `${view.id}.json`));
  assert.deepEqual((await f.get(view.id)).runs, []);
  assert.equal((await fetch(f.url(view.id), { headers: { origin: 'https://foreign.invalid' } })).status, 403);
  assert.equal((await f.post(view.id, '/preview', request, { [token]: 'wrong' })).status, 403);
  assert.equal((await f.post(view.id, '/preview', request, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await f.post(view.id, '/preview', { ...request, unknown: true })).status, 400);
  assert.equal(
    (await f.post(view.id, '/preview', { ...request, input: { ...defaultInput, kinds: ['brief', 'brief'] } })).status,
    400,
  );
  assert.equal(
    (await f.post(view.id, '/preview', { ...request, input: { ...defaultInput, text: ' ', useDraft: true } })).status,
    400,
  );
  assert.equal(
    (await f.preview(view, { ...defaultInput, text: '', useLastNote: true })).context.lastNote,
    'P5 合成采购报表',
  );
  const first = await f.preview(view);
  assert.equal(first.estimatedCalls, 0);
  assert.deepEqual(first.context.materials, []);
  assert.deepEqual(first.payloads, []);
  await assert.rejects(stat(file), { code: 'ENOENT' });
  const value = { ...request, proof: first.proof, operationId: randomUUID() };
  assert.equal((await f.post(other.id, '/execute', { ...value, spaceRevision: other.revision })).status, 409);
  const [a, b] = await Promise.all([
    f.post(view.id, '/execute', value),
    f.post(view.id, '/execute', { ...value, operationId: randomUUID() }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  const output = await until(
    () => f.get(view.id),
    ({ runs }) => runs[0]?.items[0].status === 'succeeded',
  );
  const run = output.runs[0];
  const saved = run.items[0].result!;
  assert.match(saved.markdown, /请决策/u);
  const replay = await f.ok<CollaborationView>(
    f.post(view.id, '/execute', a.ok ? value : { ...value, operationId: run.id }),
  );
  assert.equal(replay.runs.length, 1);
  const edit = {
    runId: run.id,
    kind: 'brief',
    revision: saved.revision,
    markdown: '## 人工核对\n\n待回访。',
    operationId: randomUUID(),
  };
  const edited = await f.ok<CollaborationView>(f.post(view.id, '/edit', edit));
  assert.equal(edited.runs[0].items[0].result?.edited, true);
  assert.equal((await f.post(view.id, '/edit', { ...edit, operationId: randomUUID() })).status, 409);
  assert.deepEqual(await readFile(path.join(f.root, 'state', 'workspaces', `${view.id}.json`)), originalWorkspace);
  assert.equal(f.providerCalls.length, 0);
});

test('P5 model uses the exact approved payload once, retains successes and retries only missing work', async (t) => {
  const f = await fixture(t);
  f.setModel('synthetic-v1');
  f.failModel('demo');
  const raw = await f.raw('显式选用的资料', '本次仅有一份合成报表。');
  const hidden = await f.raw('不应外送资料 78591', '未选正文 645231');
  const ref = { kind: 'raw', id: raw.id } as const;
  let view = await f.command(await f.space('未选的上次记录 634732'), { type: 'limit', limit: 3 });
  view = await f.command(view, { type: 'attach', ref });
  view = await f.command(view, { type: 'attach', ref: { kind: 'raw', id: hidden.id } });
  view = await f.command(view, {
    type: 'save',
    draft: { body: '未选手稿 86231', questions: '显式选用问题 857131', cursor: 0 },
  });
  const input: CollaborationInput = {
    ...defaultInput,
    refs: [ref],
    useQuestions: true,
    target: { method: 'model', model: modelTarget },
    kinds: ['brief', 'demo'],
  };
  const before = await f.preview(view, input);
  assert.equal(before.estimatedCalls, 2);
  assert.equal(before.remainingCalls, 3);
  assert.doesNotMatch(JSON.stringify(before), /78591|645231|634732|86231/u);
  assert.match(before.payloads[0].content, /857131/u);
  assert.equal(f.providerCalls.length, 0);
  const value = { spaceRevision: view.revision, input, proof: before.proof, operationId: randomUUID() };
  f.setModel('synthetic-v2');
  assert.equal((await f.post(view.id, '/execute', value)).status, 409);
  assert.equal((await f.spaces.get(view.id)).calls, 0);
  const approved = await f.preview(view, input);
  await f.ok(f.post(view.id, '/execute', { ...value, proof: approved.proof }));
  const partial = await until(
    () => f.get(view.id),
    ({ runs }) => runs[0]?.resumable === true,
  );
  assert.deepEqual(
    partial.runs[0].items.map(({ status }) => status),
    ['succeeded', 'failed'],
  );
  assert.deepEqual(
    f.providerCalls.map(({ content }) => content),
    approved.payloads.map(({ content }) => content),
  );
  assert.match(f.providerCalls[0].system, /业务视角/u);
  assert.equal((await f.spaces.get(view.id)).calls, 2);
  const retry = { spaceRevision: view.revision, runId: partial.runs[0].id, revision: partial.runs[0].revision };
  const fresh = await f.ok<CollaborationPreview>(f.post(view.id, '/retry', retry));
  assert.deepEqual(fresh.kinds, ['demo']);
  const ask = { mode: 'discuss', target: modelTarget, text: '其他任务', refs: [], history: false };
  const discussion = await f.spaces.preview(view.id, { revision: view.revision, ask });
  f.failModel();
  f.pauseModel();
  const freshExecution = randomUUID();
  await f.ok(f.post(view.id, '/execute', { ...retry, proof: fresh.proof, operationId: freshExecution }));
  await until(
    () => f.providerCalls.length,
    (count) => count === 3,
  );
  await assert.rejects(
    f.spaces.ask(
      view.id,
      { revision: view.revision, ask, proof: discussion.proof, operationId: randomUUID() },
      new AbortController().signal,
    ),
    { code: 'SPACE_CALL_LIMIT' },
  );
  assert.equal((await f.get(view.id)).runs[0].execution, freshExecution);
  assert.equal(
    (
      await f.post(view.id, '/cancel', {
        runId: partial.runs[0].id,
        execution: partial.runs[0].execution,
        operationId: randomUUID(),
      })
    ).status,
    409,
  );
  assert.equal((await f.get(view.id)).runs[0].items[1].status, 'running');
  await f.ok(
    f.post(view.id, '/cancel', { runId: partial.runs[0].id, execution: freshExecution, operationId: randomUUID() }),
  );
  await until(f.modelAborted, Boolean);
  const canceled = await f.get(view.id);
  assert.deepEqual(
    canceled.runs[0].items.map(({ status }) => status),
    ['succeeded', 'cancelled'],
  );
  assert.equal(canceled.runs[0].items[0].result?.revision, partial.runs[0].items[0].result?.revision);
  assert.equal((await f.spaces.get(view.id)).messages.filter(({ role }) => role === 'assistant').length, 0);
  assert.equal((await f.spaces.get(view.id)).calls, 3);
  assert.equal(
    await until(
      async () => (await f.ledger.read()).endpoints.primary.attempts,
      (n) => n === 3,
    ),
    3,
  );
});

test('P5 protection rechecks full dependent material, detaches inputs and hides saved output from file and handoff', async (t) => {
  const f = await fixture(t);
  const raw = await f.raw('合成月报依据', '首段为模拟资料。\n' + '背景'.repeat(1_100) + '\nCustomer name: North Star');
  const page = await f.wiki.create({
    title: '已选派生页',
    type: 'concept',
    category: 'company_business',
    sources: [raw.id],
    tags: [],
    aliases: [],
    knowledge_status: 'source_supported',
    confidence: 'medium',
    source_level: 'B',
    review_status: 'unreviewed',
    body: '单页派生摘要不含底层客户字段。',
  });
  const ref = { kind: 'wiki', id: page.id } as const;
  let view = await f.command(await f.space(), { type: 'attach', ref });
  const input = { ...defaultInput, refs: [ref] };
  assert.equal(
    (
      await f.post(view.id, '/preview', {
        spaceRevision: view.revision,
        input: { ...input, text: 'Customer name: North Point' },
      })
    ).status,
    403,
  );
  const prepared = await f.preview(view, input);
  const operationId = randomUUID();
  await f.ok(f.post(view.id, '/execute', { spaceRevision: view.revision, input, proof: prepared.proof, operationId }));
  const run = (
    await until(
      () => f.get(view.id),
      ({ runs }) => runs[0]?.items[0].status === 'succeeded',
    )
  ).runs[0];
  const item = { kind: 'brief', revision: run.items[0].result!.revision } as const;
  const delivery = { runId: run.id, ...item, target: 'feishu' as const };
  const handoff = await f.ok<HandoffPreview>(f.post(view.id, '/handoff/preview', delivery));
  assert.match(handoff.markdown, /未真实发送/u);
  assert.equal(f.simulated.length, 0);
  view = await f.command(view, { type: 'detach', ref });
  assert.equal((await f.get(view.id)).runs[0].blocked, true);
  await assert.rejects(f.collab.bundle(view.id, { runId: run.id, items: [item], format: 'markdown' }), { status: 403 });
  assert.equal((await f.post(view.id, '/file', { runId: run.id, items: [item], format: 'markdown' })).status, 403);
  assert.equal(
    (await f.post(view.id, '/handoff/execute', { ...delivery, proof: handoff.proof, operationId: randomUUID() }))
      .status,
    403,
  );
  view = await f.command(view, { type: 'attach', ref });
  assert.equal((await f.get(view.id)).runs[0].blocked, undefined);
  await f.raws.updateBody(
    raw.id,
    {
      body: raw.body.replace('North Star', 'North Point'),
      expectedBodySha256: raw.bodySha256,
      expectedBodyRevision: raw.bodyRevision ?? 0,
    },
    async () => undefined,
  );
  const protectedView = await f.get(view.id);
  assert.equal(protectedView.runs[0].blocked, true);
  assert.doesNotMatch(JSON.stringify(protectedView), /派生页|North|老板汇报/u);
  assert.equal(f.simulated.length, 0);
});

test('P5 model honors prior P2 usage and requires adopted drafts to retain the selected original basis', async (t) => {
  const f = await fixture(t);
  f.setModel('synthetic-v1');
  const raw = await f.raw('采用稿的原依据', '这是一份范围已确认的匿名测试材料。');
  const ref = { kind: 'raw', id: raw.id } as const;
  let view = await f.command(await f.space('本人记录仅供显式选用 5819927'), { type: 'attach', ref });
  view = await f.command(view, { type: 'limit', limit: 1 });
  const ask = {
    mode: 'discuss',
    target: modelTarget,
    text: '会话问句不得当成上次本人记录 417939',
    refs: [ref],
    history: false,
  } as const;
  const request = { revision: view.revision, ask };
  const previous = await f.spaces.preview(view.id, request);
  view = await f.spaces.ask(
    view.id,
    { ...request, proof: previous.proof, operationId: randomUUID() },
    new AbortController().signal,
  );
  const answer = view.messages.find(({ role }) => role === 'assistant')!;
  view = await f.command(view, { type: 'adopt', messageId: answer.id });
  const input = { ...defaultInput, useDraft: true, useLastNote: true };
  assert.equal((await f.post(view.id, '/preview', { spaceRevision: view.revision, input })).status, 403);
  assert.equal((await f.preview(view, { ...input, refs: [ref] })).context.lastNote, '本人记录仅供显式选用 5819927');
  const modelInput: CollaborationInput = { ...input, refs: [ref], target: { method: 'model', model: modelTarget } };
  const preview = await f.preview(view, modelInput);
  assert.equal(preview.remainingCalls, 0);
  assert.doesNotMatch(preview.payloads[0].content, /417939/u);
  assert.equal(
    (
      await f.post(view.id, '/execute', {
        spaceRevision: view.revision,
        input: modelInput,
        proof: preview.proof,
        operationId: randomUUID(),
      })
    ).status,
    409,
  );
  assert.equal(f.providerCalls.length, 1);
  await f.raws.updateBody(
    raw.id,
    { body: '原引用片段已发生变化。', expectedBodySha256: raw.bodySha256, expectedBodyRevision: raw.bodyRevision ?? 0 },
    async () => undefined,
  );
  assert.equal(
    (await f.post(view.id, '/preview', { spaceRevision: view.revision, input: { ...input, refs: [ref] } })).status,
    403,
  );
});

test('P5 adopted draft requires the original full Wiki dependency and gives older records a manual path', async (t) => {
  const f = await fixture(t);
  f.setModel('synthetic-v1');
  const raw = await f.raw('合成底层依据', '全文资料。\n' + '底层'.repeat(1200) + '\nCustomer name: North Star');
  const wiki = await f.wiki.create({
    title: '仅展示派生页',
    type: 'concept',
    category: 'company_business',
    sources: [raw.id],
    tags: [],
    aliases: [],
    knowledge_status: 'source_supported',
    confidence: 'medium',
    source_level: 'B',
    review_status: 'unreviewed',
    body: '这段摘要保持原样。',
  });
  const ref = { kind: 'wiki', id: wiki.id } as const;
  let view = await f.command(await f.space(), { type: 'attach', ref });
  const ask = { mode: 'discuss', target: modelTarget, text: '检查匿名依据', refs: [ref], history: false };
  const request = { revision: view.revision, ask };
  const approved = await f.spaces.preview(view.id, request);
  view = await f.spaces.ask(
    view.id,
    { ...request, proof: approved.proof, operationId: randomUUID() },
    new AbortController().signal,
  );
  view = await f.command(view, {
    type: 'adopt',
    messageId: view.messages.find(({ role }) => role === 'assistant')!.id,
  });
  const input: CollaborationInput = {
    ...defaultInput,
    refs: [ref],
    useDraft: true,
    target: { method: 'model', model: modelTarget },
  };
  const originalPreview = await f.preview(view, input);
  assert.match(originalPreview.context.draft ?? '', /验收待确认/u);
  const saved = (await readWorkspace(f.root, view.id))!;
  const legacy = structuredClone(saved);
  const assistant = legacy.messages.find((message) => message.role === 'assistant')!;
  const source = view.sources.find(({ ref: candidate }) => candidate.id === ref.id)!;
  assistant.sourceFingerprint = createHash('sha256')
    .update(JSON.stringify([[], [[spaceRefKey(ref), source.title, source.excerpt, assistant.lineage!.sources[0]]]]))
    .digest('hex');
  await writeWorkspace(f.root, legacy);
  const old = await f.spaces.get(view.id);
  assert.equal(old.draft.body, view.draft.body);
  assert.ok(old.messages.some(({ role }) => role === 'assistant'));
  const oldHistory = await f.spaces.preview(view.id, { revision: view.revision, ask: { ...ask, history: true } });
  assert.deepEqual(JSON.parse(oldHistory.content).history, []);
  const rejected = await f.post(view.id, '/preview', { spaceRevision: view.revision, input });
  assert.equal(rejected.status, 403);
  assert.match((await rejected.json()).message, /手工填写已核实/u);
  assert.deepEqual(await readWorkspace(f.root, view.id), legacy);
  assert.ok(await f.preview(view, { ...input, useDraft: false }));
  await writeWorkspace(f.root, saved);
  const latest = await f.raws.updateBody(
    raw.id,
    {
      body: raw.body + '\n同一客户的底层信息更新。',
      expectedBodySha256: raw.bodySha256,
      expectedBodyRevision: raw.bodyRevision ?? 0,
    },
    async () => undefined,
  );
  assert.ok(latest);
  assert.equal((await f.post(view.id, '/preview', { spaceRevision: view.revision, input })).status, 403);
  await f.raws.updateBody(
    latest.id,
    {
      body: raw.body.replace('North Star', 'South Star'),
      expectedBodySha256: latest.bodySha256,
      expectedBodyRevision: latest.bodyRevision ?? 0,
    },
    async () => undefined,
  );
  assert.equal((await f.post(view.id, '/preview', { spaceRevision: view.revision, input })).status, 403);
  assert.equal(
    (
      await f.post(view.id, '/execute', {
        spaceRevision: view.revision,
        input,
        proof: originalPreview.proof,
        operationId: randomUUID(),
      })
    ).status,
    403,
  );
  assert.equal(f.providerCalls.length, 1);
});

test('P5 can quote a customer field from a source with the same customer in the title', async (t) => {
  const f = await fixture(t);
  f.setModel('synthetic-v1');
  const label = '合作方：东海百货';
  const raw = await f.raw(label, `${label}\n安排一次门店盘点。`);
  f.quoteEvidence(label);
  const ref = { kind: 'raw', id: raw.id } as const;
  const view = await f.command(await f.space(), { type: 'attach', ref });
  const input: CollaborationInput = { ...defaultInput, refs: [ref], target: { method: 'model', model: modelTarget } };
  const approved = await f.preview(view, input);
  await f.ok(
    f.post(view.id, '/execute', {
      spaceRevision: view.revision,
      input,
      proof: approved.proof,
      operationId: randomUUID(),
    }),
  );
  const result = (
    await until(
      () => f.get(view.id),
      ({ runs }) => ['succeeded', 'failed'].includes(runs[0]?.items[0].status),
    )
  ).runs[0].items[0];
  assert.equal(result.status, 'succeeded', result.error);
  assert.match(result.result?.markdown ?? '', /东海百货/u);
});

test('P5 saved and legacy Markdown cannot load remote embeds in files or simulated handoffs', async (t) => {
  const f = await fixture(t);
  const view = await f.space();
  const preview = await f.preview(view);
  await f.ok(
    f.post(view.id, '/execute', {
      spaceRevision: view.revision,
      input: defaultInput,
      proof: preview.proof,
      operationId: randomUUID(),
    }),
  );
  const run = (
    await until(
      () => f.get(view.id),
      ({ runs }) => runs[0]?.items[0].status === 'succeeded',
    )
  ).runs[0];
  const saved = run.items[0].result!;
  const item = { kind: 'brief', revision: saved.revision };
  const embeds = [
    '> - ![远程图片](https://example.invalid/img.png)',
    '![远程图片][photo]\n\n[photo]: https://example.invalid/img.png',
    '<img src="https://example.invalid/img.png">',
  ];
  for (const markdown of embeds) {
    const edit = await f.post(view.id, '/edit', { ...item, runId: run.id, markdown, operationId: randomUUID() });
    assert.equal(edit.status, 400);
    assert.match((await edit.json()).message, /改用纯文本或普通链接/u);
  }
  assert.equal((await f.get(view.id)).runs[0].items[0].result?.revision, saved.revision);
  const legacy = await readCollaboration(f.root, view.id);
  legacy.runs[0].items[0].result!.markdown = embeds[0];
  await writeCollaboration(f.root, legacy);
  assert.equal((await f.get(view.id)).runs[0].items[0].result?.markdown, embeds[0]);
  assert.equal((await f.post(view.id, '/file', { runId: run.id, format: 'markdown', items: [item] })).status, 400);
  assert.equal((await f.post(view.id, '/handoff/preview', { runId: run.id, target: 'feishu', ...item })).status, 400);
  const markdown = '普通网址 https://example.invalid/a\n\n[普通链接](https://example.invalid/a)\n\n`<img src=x>`';
  const edited = await f.ok<CollaborationView>(
    f.post(view.id, '/edit', { ...item, runId: run.id, markdown, operationId: randomUUID() }),
  );
  const revision = edited.runs[0].items[0].result!.revision;
  const file = await f.post(view.id, '/file', { runId: run.id, format: 'markdown', items: [{ ...item, revision }] });
  assert.equal(file.status, 200);
  assert.match(await file.text(), /\[普通链接\]\(https:\/\/example.invalid\/a\)/u);
  assert.equal(
    (await f.post(view.id, '/handoff/preview', { runId: run.id, target: 'feishu', ...item, revision })).status,
    200,
  );
});

test('P5 handoff confirms fixed target and saved version, cancels and replays independently of generation', async (t) => {
  const f = await fixture(t);
  const view = await f.space('门店缺货与库存延迟');
  const input = { ...defaultInput, text: '门店缺货与库存快照延迟', kinds: ['demo'] as DeliverableKind[] };
  const preview = await f.preview(view, input);
  await f.ok(
    f.post(view.id, '/execute', {
      spaceRevision: view.revision,
      input,
      proof: preview.proof,
      operationId: randomUUID(),
    }),
  );
  const run = (
    await until(
      () => f.get(view.id),
      ({ runs }) => runs[0]?.items[0].status === 'succeeded',
    )
  ).runs[0];
  const request = { runId: run.id, kind: 'demo', revision: run.items[0].result!.revision, target: 'developer' };
  const approved = await f.ok<HandoffPreview>(f.post(view.id, '/handoff/preview', request));
  const execute = { ...request, proof: approved.proof, operationId: randomUUID() };
  assert.equal((await f.post(view.id, '/handoff/execute', { ...execute, target: 'feishu' })).status, 409);
  f.simulation(true);
  await f.ok(f.post(view.id, '/handoff/execute', execute));
  await until(
    () => f.simulated.length,
    (n) => n === 1,
  );
  await f.ok(f.post(view.id, '/handoff/execute', execute));
  assert.equal((await f.post(view.id, '/handoff/execute', { ...execute, operationId: randomUUID() })).status, 409);
  await f.ok(f.post(view.id, '/handoff/cancel', { id: execute.operationId, operationId: randomUUID() }));
  await until(f.simulationAborted, Boolean);
  const canceled = await f.get(view.id);
  assert.equal(canceled.handoffs[0].status, 'cancelled');
  f.simulation(false, true);
  const failed = await f.ok<HandoffPreview>(f.post(view.id, '/handoff/preview', request));
  await f.ok(f.post(view.id, '/handoff/execute', { ...request, proof: failed.proof, operationId: randomUUID() }));
  await until(
    () => f.get(view.id),
    ({ handoffs }) => handoffs[1]?.status === 'failed',
  );
  f.simulation(false);
  const retried = await f.ok<HandoffPreview>(f.post(view.id, '/handoff/preview', request));
  await f.ok(f.post(view.id, '/handoff/execute', { ...request, proof: retried.proof, operationId: randomUUID() }));
  await until(
    () => f.get(view.id),
    ({ handoffs }) => handoffs[2]?.status === 'simulated',
  );
  assert.equal(f.simulated.length, 3);
  assert.ok(f.simulated.every((body) => body === approved.markdown));
});

test('P5 interrupted and edited records survive restart and v1 backup; corruption is recoverable', async (t) => {
  const f = await fixture(t);
  let view = await f.space();
  const input = { ...defaultInput, kinds: ['brief', 'demo'] as DeliverableKind[] };
  const preview = await f.preview(view, input);
  await f.ok(
    f.post(view.id, '/execute', {
      spaceRevision: view.revision,
      input,
      proof: preview.proof,
      operationId: randomUUID(),
    }),
  );
  await until(
    () => f.get(view.id),
    ({ runs }) => runs[0]?.items.every(({ status }) => status === 'succeeded'),
  );
  const stored = await readCollaboration(f.root, view.id);
  stored.runs[0].items[1] = { kind: 'demo', status: 'running', calls: 0, charged: false };
  await writeCollaboration(f.root, stored);
  const restarted = f.make();
  const {
    runs: [run],
  } = await restarted.collab.get(view.id);
  assert.deepEqual(
    run.items.map(({ status }) => status),
    ['succeeded', 'interrupted'],
  );
  assert.equal(run.resumable, true);
  const saved = run.items[0].result!;
  view = await f.command(view, { type: 'save', draft: { body: 'P4 仍可保存手稿', questions: '', cursor: 0 } });
  const oldProject = await restarted.collab.get(view.id);
  assert.equal(oldProject.runs[0].stale, true);
  assert.equal(oldProject.runs[0].items[0].result?.revision, saved.revision);
  const retry = { runId: run.id, revision: run.revision, spaceRevision: view.revision };
  const rest = await restarted.collab.preview(view.id, retry);
  assert.deepEqual(rest.kinds, ['demo']);
  const folder = await mkdtemp(path.join(tmpdir(), 'aipm-p5-core-backup-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const temp = path.join(f.root, collaborationDirectory, '.interrupted.tmp');
  await writeFile(temp, 'must not enter the backup');
  const archive = path.join(folder, 'backup.json');
  await exportWorkspace(f.root, archive);
  const restored = path.join(folder, 'restored');
  await restoreWorkspace(archive, restored);
  assert.deepEqual(await readCollaboration(restored, view.id), stored);
  await assert.rejects(stat(path.join(restored, collaborationDirectory, '.interrupted.tmp')), { code: 'ENOENT' });
  const file = path.join(restored, collaborationDirectory, `${view.id}.json`);
  await writeFile(file, '{broken');
  await assert.rejects(readCollaboration(restored, view.id), { code: 'STORAGE_CORRUPT' });
  const recovery = await new RecoveryRegistry(restored).scan();
  assert.ok(recovery.items.some(({ kind }) => kind === 'collaboration'));
  assert.equal(await readFile(file, 'utf8'), '{broken');
});
