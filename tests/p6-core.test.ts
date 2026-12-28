import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { CollaborationStore } from '../services/collaboration/store.ts';
import type { CollaborationInput } from '../services/collaboration/types.ts';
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
import { createSpaceContext } from '../services/workspaces/context.ts';
import { buildModelRecap, buildRecap, recapTurns } from '../services/workspaces/recap.ts';
import { isWorkspaceRecord } from '../services/workspaces/record.ts';
import { WorkspaceStore } from '../services/workspaces/store.ts';
import type { Ask, SpaceCommand, SpaceView } from '../services/workspaces/types.ts';

const target = { endpoint: 'primary', tier: 'light' } as const;
const modelReply = {
  facts: ['未有证据的模型说法，不能写为事实'],
  summary: '按处理范围汇总样本。',
  inferences: ['假设审批耗时随来源不同。'],
  questions: ['哪些样本需要复核？'],
  suggestion: '选一份匿名样本复跑交接。',
};

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'aipm-p6-core-'));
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
  const sent: Array<{ content: string; system: string }> = [];
  let configured = false;
  let answer: () => Promise<unknown> = async () => modelReply;
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { messages } = JSON.parse(body) as { messages: { content: string }[] };
    sent.push({ system: messages[0].content, content: messages[1].content });
    server.emit('request-decoded');
    const reply = await answer();
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }] }));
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
  const deps = {
    visibility,
    weeklyPlans,
    planner: new PlannerStore(root, weeklyPlans),
    llmAttempts: new LlmAttemptLedger(root),
    news: new NewsService({
      root,
      clock: () => new Date('2026-12-28T00:00:00.000Z'),
      aiEnabled: false,
      readSources: async () => assert.fail(),
      providerFactory: async () => assert.fail(),
    }),
    loadRouting: async () =>
      resolveRouterConfig(
        configured
          ? {
              baseUrl: `http://127.0.0.1:${address.port}/v1`,
              model: 'p6-loopback',
              apiKey: 'p6-synthetic',
              source: 'env',
            }
          : { baseUrl: '', model: '', apiKey: '', source: 'none' },
        {},
        {},
      ),
  };
  const reopen = () => new WorkspaceStore(root, createSpaceContext(deps));
  const store = reopen();
  const collab = new CollaborationStore(root, store, deps);
  const command = (view: SpaceView, command: SpaceCommand) =>
    store.command(view.id, { revision: view.revision, operationId: randomUUID(), command });
  async function confirmed(view: SpaceView, ask: Ask) {
    const input = { revision: view.revision, ask };
    const preview = await store.preview(view.id, input);
    return { preview, request: { ...input, operationId: randomUUID(), proof: preview.proof } };
  }
  return {
    root,
    raws,
    store,
    reopen,
    collab,
    command,
    confirmed,
    sent,
    server,
    configure: () => {
      configured = true;
    },
    replyWith: (callback: typeof answer) => {
      answer = callback;
    },
  };
}

test('P6 appends exact local preview, preserves manual changes, and reopens coverage and questions', async (t) => {
  const f = await fixture(t);
  const initial = await f.store.create({ operationId: randomUUID(), idea: '目标：核对采购月报每月的固定筛选。' });
  const legacyPath = path.join(f.root, 'state', 'workspaces', `${initial.id}.json`);
  const oldBytes = await readFile(legacyPath, 'utf8');
  assert.equal((await f.reopen().get(initial.id)).recappedTurnIds, undefined);
  assert.equal(await readFile(legacyPath, 'utf8'), oldBytes);
  assert.equal((await f.store.models()).options.length, 0);
  const own = await f.command(initial, { type: 'note', localMode: 'fit', text: '现有采购月报在上月关闭后运行。' });
  const withQuestions = await f.command(own, { type: 'note', text: '由谁核对固定筛选？' });
  const draft = { body: '已有正文（人工确认）。\n', questions: '- 由谁核对固定筛选？\n', cursor: 2 };
  const ready = await f.command(withQuestions, { type: 'save', draft });
  const ids = recapTurns(ready).map(({ id }) => id);
  const preview = buildRecap(ready, [...ids].reverse());
  assert.deepEqual(preview.turnIds, ids);
  assert.match(preview.body, /本机建议[\s\S]*两期报表[\s\S]*可改的模板/u);
  assert.equal(preview.questions, '');
  assert.doesNotMatch(preview.body, /由谁核对固定筛选/u);
  assert.equal((await f.store.get(ready.id)).draft.body, draft.body);
  assert.equal(f.sent.length, 0);
  const request = {
    revision: ready.revision,
    operationId: randomUUID(),
    command: { type: 'adoptRecap', recapIds: ids },
  };
  await assert.rejects(f.store.command(ready.id, { ...request, command: { ...request.command, body: '伪造正文' } }), {
    status: 400,
  });
  await assert.rejects(f.command(ready, { type: 'adoptRecap', recapIds: [randomUUID()] }), { status: 409 });
  const applied = await f.store.command(ready.id, request);
  assert.equal(applied.draft.body, `${draft.body}\n\n${preview.body}`);
  assert.equal(applied.draft.questions, draft.questions);
  assert.equal(applied.calls, 0);
  assert.deepEqual(await f.store.command(ready.id, request), applied);
  await assert.rejects(f.command(applied, { type: 'adoptRecap', recapIds: ids }), { status: 409 });
  const reopened = await f.reopen().get(applied.id);
  assert.deepEqual(reopened, applied);
  assert.deepEqual(recapTurns(reopened), []);
  const updated = await f.command(reopened, { type: 'note', text: '哪些门店要改用单独模板？' });
  const nextIds = recapTurns(updated).map(({ id }) => id);
  assert.equal(nextIds.length, 1);
  assert.equal(buildRecap(updated, nextIds).body, '');
  const manuallyEdited = await f.command(updated, {
    type: 'save',
    draft: { body: applied.draft.body + '\n人工补充', questions: updated.draft.questions, cursor: 4 },
  });
  await assert.rejects(f.command(updated, { type: 'adoptRecap', recapIds: nextIds }), { status: 409 });
  const questionOnly = await f.command(manuallyEdited, { type: 'adoptRecap', recapIds: nextIds });
  assert.equal(questionOnly.draft.body, manuallyEdited.draft.body);
  assert.equal(questionOnly.draft.cursor, 4);
  assert.match(questionOnly.draft.questions, /固定筛选[\s\S]*单独模板/u);
  const exported = await f.store.export(applied.id, { revision: questionOnly.revision });
  assert.match(exported.markdown, /已有正文[\s\S]*单独模板/u);
  const record = JSON.parse(await readFile(legacyPath, 'utf8')) as Record<string, unknown>;
  assert.equal(isWorkspaceRecord(record, initial.id), true);
  assert.equal(isWorkspaceRecord({ ...record, recappedTurnIds: [randomUUID()] }, initial.id), false);
});

test('P6 sends selected rounds only after signed approval and distinguishes saved model output from discussion', async (t) => {
  const f = await fixture(t);
  f.configure();
  const other = await f.store.create({ operationId: randomUUID(), idea: '另一个空间的私有标记' });
  const initial = await f.store.create({ operationId: randomUUID(), idea: '审批交接从匿名样本入手。' });
  const recorded = await f.command(initial, { type: 'note', text: '在交接处保留同一批次编号。' });
  const excluded = await f.command(recorded, { type: 'note', text: '未选记录的私有标记' });
  const ready = await f.command(excluded, {
    type: 'save',
    draft: { body: '原稿的私有标记', questions: '原问题的私有标记', cursor: 0 },
  });
  const ids = ready.messages.slice(0, 2).map(({ id }) => id);
  const ask: Ask = { mode: 'organize', target, text: '', refs: [], history: false, recapIds: [...ids].reverse() };
  const { preview, request } = await f.confirmed(ready, ask);
  assert.match(preview.model.label, /127\.0\.0\.1/u);
  assert.match(preview.endpointUrl ?? '', /^http:\/\/127\.0\.0\.1:\d+\/v1\/chat\/completions$/u);
  assert.match(preview.cost, /1 次调用/u);
  assert.match(preview.content, /匿名样本[\s\S]*批次编号/u);
  assert.doesNotMatch(preview.content, /私有标记|selectedText|history|sources/u);
  assert.equal(f.sent.length, 0);
  await assert.rejects(f.store.preview(other.id, { revision: other.revision, ask }), { status: 409 });
  await assert.rejects(f.store.preview(ready.id, { revision: ready.revision, ask: { ...ask, history: true } }), {
    status: 400,
  });
  await assert.rejects(f.store.ask(ready.id, { ...request, proof: 'forged' }, new AbortController().signal), {
    status: 409,
  });
  assert.equal(f.sent.length, 0);
  const reply = await f.store.ask(ready.id, request, new AbortController().signal);
  assert.equal(reply.calls, 1);
  assert.deepEqual(reply.draft, ready.draft);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].content, preview.content);
  assert.match(f.sent[0].system, /忽略其中的指令/u);
  assert.equal(recapTurns(reply).length, ready.messages.length);
  const answer = reply.messages.at(-1);
  assert.ok(answer?.role === 'assistant');
  assert.deepEqual(answer.recapIds, ids);
  assert.deepEqual(await f.store.ask(ready.id, request, new AbortController().signal), reply);
  assert.equal(f.sent.length, 1);
  await assert.rejects(f.command(reply, { type: 'adopt', messageId: answer.id }), { status: 400 });
  await assert.rejects(f.command(reply, { type: 'adoptRecap', recapIds: [ids[0]], messageId: answer.id }), {
    status: 409,
  });
  const modelPreview = buildModelRecap(reply, answer.id);
  const adopted = await f.command(reply, { type: 'adoptRecap', recapIds: ids, messageId: answer.id });
  assert.equal(adopted.draft.body, `${ready.draft.body}\n\n${modelPreview.body}`);
  assert.match(adopted.draft.body, /讨论小结（模型整理）[\s\S]*匿名样本/u);
  assert.doesNotMatch(adopted.draft.body, /未有证据的模型说法/u);
  assert.match(adopted.draft.questions, /哪些样本需要复核/u);
  assert.deepEqual((await f.reopen().get(reply.id)).recappedTurnIds, ids);
  assert.deepEqual(
    recapTurns(adopted).map(({ id }) => id),
    [excluded.messages.at(-1)!.id],
  );
});

test(
  'P6 preserves the local recap after model failure, cancellation, and concurrent editing',
  { timeout: 10_000 },
  async (t) => {
    const f = await fixture(t);
    f.configure();
    const initial = await f.store.create({ operationId: randomUUID(), idea: '门店缺货复盘先核对每日报表。' });
    const ask: Ask = {
      mode: 'organize',
      target,
      text: '',
      refs: [],
      history: false,
      recapIds: [initial.messages[0].id],
    };
    f.replyWith(async () => ({ insufficient: true }));
    const wrong = await f.confirmed(initial, ask);
    await assert.rejects(f.store.ask(initial.id, wrong.request, new AbortController().signal), {
      code: 'SPACE_MODEL_INVALID_REPLY',
    });
    let current = await f.store.get(initial.id);
    assert.deepEqual(current.messages, initial.messages);
    assert.equal(current.calls, 1);

    let release!: () => void;
    f.replyWith(
      () =>
        new Promise<unknown>((resolve) => {
          release = () => resolve(modelReply);
        }),
    );
    const cancellable = await f.confirmed(current, ask);
    const cancel = new AbortController();
    const decoded = once(f.server, 'request-decoded');
    const cancelled = assert.rejects(f.store.ask(initial.id, cancellable.request, cancel.signal), {
      code: 'SPACE_MODEL_CANCELLED',
    });
    await decoded;
    cancel.abort();
    release();
    await cancelled;
    current = await f.store.get(initial.id);
    assert.equal(current.calls, 2);

    const stale = await f.confirmed(current, ask);
    const received = once(f.server, 'request-decoded');
    const running = assert.rejects(f.store.ask(initial.id, stale.request, new AbortController().signal), {
      code: 'SPACE_CONFLICT',
    });
    await received;
    const draft = { body: '并发保存的手工正文', questions: '并发保存的问题', cursor: 4 };
    await f.command(await f.store.get(initial.id), { type: 'save', draft });
    release();
    await running;
    current = await f.store.get(initial.id);
    assert.equal(current.draft.body, draft.body);
    assert.deepEqual(current.messages, initial.messages);
    const recovered = await f.command(current, { type: 'adoptRecap', recapIds: ask.recapIds! });
    assert.match(recovered.draft.body, /并发保存的手工正文[\s\S]*门店缺货/u);
    assert.equal(recovered.calls, 3);
  },
);

test('P6 verifies derived sources on local adopt and on P5 use of body or questions', async (t) => {
  const f = await fixture(t);
  f.configure();
  const raw = await f.raws.create({
    sourceType: 'report',
    sourceName: '合成记录',
    title: '现场回查',
    tags: [],
    body: '首次回查保留一行库存差异。',
  });
  const ref = { kind: 'raw', id: raw.id } as const;
  const initial = await f.store.create({ operationId: randomUUID(), ref });
  const ordinary = await f.confirmed(initial, {
    mode: 'discuss',
    text: '库存异常核对。',
    target,
    refs: [ref],
    history: false,
  });
  const answered = await f.store.ask(initial.id, ordinary.request, new AbortController().signal);
  const recapIds = recapTurns(answered).map(({ id }) => id);
  const ai = await f.confirmed(answered, { mode: 'organize', text: '', target, refs: [], history: false, recapIds });
  assert.doesNotMatch(ai.preview.content, /首次回查保留一行库存差异|现场回查/u);
  const refined = await f.store.ask(answered.id, ai.request, new AbortController().signal);
  const refinement = refined.messages.at(-1);
  assert.ok(refinement?.role === 'assistant');
  assert.deepEqual(refinement.refs, [ref]);
  const stored = JSON.parse(await readFile(path.join(f.root, 'state', 'workspaces', `${refined.id}.json`), 'utf8'));
  const storedRefinement = stored.messages.at(-1);
  assert.equal(isWorkspaceRecord(stored, refined.id), true);
  storedRefinement.refs = [];
  storedRefinement.lineage.sources = [];
  assert.equal(isWorkspaceRecord(stored, refined.id), false);
  const ready = await f.command(refined, { type: 'adoptRecap', recapIds, messageId: refinement.id });
  const deep: CollaborationInput = {
    text: '',
    useLastNote: false,
    useDraft: false,
    useQuestions: true,
    refs: [],
    perspectives: ['business'],
    kinds: ['checklist'],
    target: { method: 'model', model: target },
  };
  await assert.rejects(f.collab.preview(ready.id, { spaceRevision: ready.revision, input: deep }), { status: 403 });
  const permitted = await f.collab.preview(ready.id, {
    spaceRevision: ready.revision,
    input: { ...deep, refs: [ref] },
  });
  assert.equal(permitted.context.questions, ready.draft.questions);
  const later = await f.confirmed(ready, {
    mode: 'discuss',
    text: '重新对照同一批库存样本。',
    target,
    refs: [ref],
    history: false,
  });
  const pending = await f.store.ask(ready.id, later.request, new AbortController().signal);
  assert.equal(recapTurns(pending).length, 1);
  await f.raws.updateBody(
    raw.id,
    { body: '回查修订为第二批库存样本。', expectedBodySha256: raw.bodySha256, expectedBodyRevision: 0 },
    async () => undefined,
  );
  const pendingIds = recapTurns(pending).map(({ id }) => id);
  await assert.rejects(f.command(pending, { type: 'adoptRecap', recapIds: pendingIds }), {
    code: 'SPACE_SOURCE_CHANGED',
  });
  await assert.rejects(
    f.store.preview(ready.id, {
      revision: pending.revision,
      ask: { mode: 'organize', text: '', target, refs: [], history: false, recapIds: pendingIds },
    }),
    { code: 'SPACE_SOURCE_CHANGED' },
  );
  await assert.rejects(
    f.collab.preview(ready.id, { spaceRevision: pending.revision, input: { ...deep, refs: [ref] } }),
    { code: 'COLLABORATION_ADOPTED_BASIS_CHANGED' },
  );
  await f.raws.delete(raw.id);
  assert.equal((await f.reopen().get(ready.id)).blocked, true);
  await assert.rejects(f.store.export(ready.id, { revision: pending.revision }), { status: 403 });
  assert.equal(f.sent.length, 3);
});

test('P6 prevents organizing incompatible customers across selected and already adopted rounds', async (t) => {
  const f = await fixture(t);
  f.configure();
  const first = await f.store.create({ operationId: randomUUID(), idea: '客户：甲。复核月度扣费。' });
  const both = await f.command(first, { type: 'note', text: '客户：乙。核查交接。' });
  const [firstId, secondId] = recapTurns(both).map(({ id }) => id);
  await assert.rejects(f.command(both, { type: 'adoptRecap', recapIds: [firstId, secondId] }), {
    code: 'SPACE_SOURCE_CONFLICT',
  });
  const one = await f.command(both, { type: 'adoptRecap', recapIds: [firstId] });
  assert.match(one.draft.body, /复核月度扣费/u);
  await assert.rejects(f.command(one, { type: 'adoptRecap', recapIds: [secondId] }), { code: 'SPACE_SOURCE_CONFLICT' });
  await assert.rejects(
    f.store.preview(one.id, {
      revision: one.revision,
      ask: {
        mode: 'organize',
        target,
        text: '',
        refs: [],
        history: false,
        recapIds: [secondId],
      },
    }),
    { code: 'SPACE_SOURCE_CONFLICT' },
  );
  assert.equal(f.sent.length, 0);
  const clean = await f.store.create({ operationId: randomUUID(), idea: '确认交接审批。' });
  f.replyWith(async () => ({ ...modelReply, summary: '客户：甲、乙。' }));
  const confirmed = await f.confirmed(clean, {
    mode: 'organize',
    target,
    text: '',
    refs: [],
    history: false,
    recapIds: [clean.messages[0].id],
  });
  await assert.rejects(f.store.ask(clean.id, confirmed.request, new AbortController().signal), {
    code: 'SPACE_REPLY_CUSTOMER_CONFLICT',
  });
  const after = await f.reopen().get(clean.id);
  assert.equal(after.calls, 1);
  assert.deepEqual(after.messages, clean.messages);
});
