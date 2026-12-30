import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import mammoth from 'mammoth';
import { renderBundle } from '../services/collaboration/files.ts';
import { CollaborationStore } from '../services/collaboration/store.ts';
import type { CollaborationInput } from '../services/collaboration/types.ts';
import { LlmAttemptLedger, resolveRouterConfig } from '../services/llm/provider-router.ts';
import { MeetingStore } from '../services/meeting/store.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { PromptStore } from '../services/prompt/store.ts';
import { RawStore } from '../services/raw/store.ts';
import { WikiStore } from '../services/wiki/store.ts';
import { WorkItemStore } from '../services/work-items/store.ts';
import { workspaceVisibility } from '../services/workspace/visibility.ts';
import { createSpaceContext } from '../services/workspaces/context.ts';
import { recapTurns } from '../services/workspaces/recap.ts';
import { WorkspaceStore } from '../services/workspaces/store.ts';
import type { Ask, SpaceCommand, SpaceView } from '../services/workspaces/types.ts';

test('P10 takes a purchase report from an approved discussion to an edited Word deliverable offline', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'aipm-p10-workflow-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const raws = new RawStore(root);
  await raws.initialize();
  const wiki = new WikiStore(root, raws);
  const work = new WorkItemStore(root, raws);
  const visibility = workspaceVisibility({
    raws,
    wiki,
    work,
    blueprints: new ProductBlueprintStore(root, raws, wiki, work),
    meetings: new MeetingStore(root),
    prompts: new PromptStore(root, wiki),
  });
  const unused = async () => assert.fail('Unexpected lookup outside the synthetic report');
  const gptBase = 'https://api.openai.com/v1';
  const glmBase = 'https://open.bigmodel.cn/api/paas/v4';
  const gptModel = 'gpt-6.1-terra';
  const glmModel = 'glm-5.3-flash';
  const gptUrl = `${gptBase}/chat/completions`;
  const glmUrl = `${glmBase}/chat/completions`;
  const gpt = { endpoint: 'primary', tier: 'heavy' } as const;
  const glm = { endpoint: 'backup', tier: 'light' } as const;
  const llmAttempts = new LlmAttemptLedger(root);
  const deps = {
    visibility,
    news: { edition: unused },
    planner: { getLocal: unused },
    weeklyPlans: { readSnapshot: unused },
    llmAttempts,
    loadRouting: async () =>
      resolveRouterConfig(
        { baseUrl: gptBase, model: gptModel, apiKey: 'fixture-gpt-credential', source: 'env' },
        {},
        {
          FMCG_LLM_BACKUP_ENABLED: 'true',
          FMCG_LLM_BACKUP_BASE_URL: glmBase,
          FMCG_LLM_BACKUP_MODEL: glmModel,
          FMCG_LLM_BACKUP_API_KEY: 'fixture-glm-credential',
        },
      ),
  };
  const open = () => {
    const spaces = new WorkspaceStore(root, createSpaceContext(deps), (id): Promise<number> => collab.modelCalls(id));
    const collab = new CollaborationStore(root, spaces, deps);
    return { spaces, collab };
  };
  const { spaces, collab } = open();

  const title = '十一月采购月报样表';
  const excerpt = '采购月报复用门店和品类筛选，只替换自然月账期。';
  const question = '采购月报每月都重输筛选，怎样先试用固定筛选模板？';
  const pending = '补跑旧报表时比较期从哪一张账期表取？';
  const reviewNote = '下一步：由财务拿两期人工月报对账。';
  const noteToKeepLocal = '独留侧记：会后询问其他项目的排班。';
  const discussion = {
    facts: [`【资料 1】${excerpt}`],
    summary: '先把门店和品类做成可改模板，账期每次独立选择。',
    inferences: [],
    questions: [pending],
    suggestion: '按门店和品类找一行可回查的月报明细。',
  };
  const refinement = {
    ...discussion,
    summary: '试点先对照两期采购月报的筛选与金额。',
    suggestion: '先请财务复核金额和补跑口径，再决定扩大范围。',
  };
  const brief = {
    evidence: [{ source: '1', quote: excerpt }],
    summary: '小范围试跑采购月报模板。',
    inferences: [],
    questions: [pending],
    sections: [
      { title: '一句话建议', text: '请批准采购岗位试用固定筛选模板。' },
      { title: '当前依据与缺口', text: '门店和品类可复用，补跑的比较期还需核对。' },
      { title: '试点范围与风险', text: '财务用两期人工明细复核金额，差异先回到原表。' },
      { title: '请决策', text: '先选试点岗位和财务复核人。' },
    ],
  };
  const replies = new Map<string, unknown>([
    [`${glmUrl} 围绕问题讨论`, discussion],
    [`${gptUrl} 整理选定的多轮讨论`, refinement],
    [`${gptUrl} brief`, brief],
  ]);
  type WireRequest = {
    model: string;
    messages: { role: string; content: string }[];
    response_format: { type: string; json_schema?: { name: string; strict: boolean } };
    reasoning_effort?: string;
  };
  const sent: { url: string; body: WireRequest }[] = [];
  const fetchStub = t.mock.method(globalThis, 'fetch', async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    assert.equal(typeof url, 'string');
    assert.equal(init?.method, 'POST');
    const body = JSON.parse(String(init?.body)) as WireRequest;
    const { task } = JSON.parse(body.messages[1].content) as { task: string };
    const reply = replies.get(`${url} ${task}`);
    assert.ok(reply, `Unexpected model request: ${url} ${task}`);
    sent.push({ url: String(url), body });
    return Response.json({
      choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
    });
  });

  const raw = await raws.create({ title, body: excerpt, sourceType: 'report', sourceName: '合成测试', tags: [] });
  const unselected = await raws.create({
    title: '备用审批名单',
    body: '另一个部门的排班标记。',
    sourceType: 'report',
    sourceName: '合成测试',
    tags: [],
  });
  const ref = { kind: 'raw', id: raw.id } as const;
  const signal = new AbortController().signal;
  const command = (view: SpaceView, command: SpaceCommand) =>
    spaces.command(view.id, { revision: view.revision, operationId: randomUUID(), command });
  const prepare = (view: SpaceView, ask: Ask) => spaces.preview(view.id, { revision: view.revision, ask });
  const confirm = (view: SpaceView, ask: Ask, proof: string) =>
    spaces.ask(view.id, { revision: view.revision, ask, proof, operationId: randomUUID() }, signal);

  let view = await spaces.create({ operationId: randomUUID(), idea: '采购月报试点' });
  view = await command(view, { type: 'attach', ref });
  view = await command(view, { type: 'attach', ref: { kind: 'raw', id: unselected.id } });
  view = await command(view, { type: 'limit', limit: 3 });
  view = await command(view, { type: 'save', draft: { body: '手写范围：先试采购岗位。', questions: '', cursor: 0 } });
  const originalDraft = view.draft;
  const ask: Ask = { mode: 'discuss', target: glm, text: question, refs: [ref], history: false };
  const discussionPreview = await prepare(view, ask);
  assert.deepEqual(JSON.parse(discussionPreview.content), {
    task: '围绕问题讨论',
    question,
    sources: [{ number: 1, ref, title, excerpt }],
    history: [],
  });
  await assert.rejects(confirm(view, { ...ask, target: gpt }, discussionPreview.proof), { status: 409 });
  assert.equal(fetchStub.mock.callCount(), 0);
  assert.equal((await spaces.get(view.id)).calls, 0);
  assert.deepEqual((await llmAttempts.read()).attempts, []);
  view = await confirm(view, ask, discussionPreview.proof);
  const discussed = view.messages.at(-1);
  assert.ok(discussed?.role === 'assistant');
  assert.deepEqual(discussed.answer, discussion);
  assert.equal(discussed.usage?.totalTokens, 30);
  assert.deepEqual(view.draft, originalDraft);

  view = await command(view, { type: 'note', text: reviewNote });
  view = await command(view, { type: 'note', text: noteToKeepLocal });
  const recapIds = recapTurns(view)
    .filter(({ text }) => text === question || text === reviewNote)
    .map(({ id }) => id);
  assert.equal(recapIds.length, 2);
  const recapAsk: Ask = { mode: 'organize', target: gpt, text: '', refs: [], history: false, recapIds };
  const recapPreview = await prepare(view, recapAsk);
  assert.match(recapPreview.content, /怎样先试用固定筛选模板[\s\S]*由财务拿两期人工月报对账/u);
  assert.equal(fetchStub.mock.callCount(), 1);
  view = await confirm(view, recapAsk, recapPreview.proof);
  const refined = view.messages.at(-1);
  assert.ok(refined?.role === 'assistant');
  assert.deepEqual(refined.answer, refinement);
  assert.deepEqual(view.draft, originalDraft);
  view = await command(view, { type: 'adoptRecap', recapIds, messageId: refined.id });
  assert.ok(view.draft.body.startsWith(originalDraft.body));
  assert.ok(view.draft.body.includes(refinement.suggestion));
  assert.ok(view.draft.questions.includes(pending));

  const input: CollaborationInput = {
    text: '为采购月报模板试点写一页汇报。',
    useLastNote: false,
    useDraft: true,
    useQuestions: true,
    refs: [ref],
    kinds: ['brief'],
    perspectives: ['business', 'data'],
    target: { method: 'model', model: gpt },
  };
  const request = { spaceRevision: view.revision, input };
  const preview = await collab.preview(view.id, request);
  assert.equal(preview.estimatedCalls, 1);
  assert.equal(preview.remainingCalls, 1);
  assert.deepEqual(JSON.parse(preview.payloads[0].content), {
    task: 'brief',
    question: input.text,
    selectedText: `【已保存手稿】\n${view.draft.body}\n\n【已保存问题】\n${view.draft.questions}`,
    sources: [{ number: 1, title, excerpt }],
  });
  assert.equal(fetchStub.mock.callCount(), 2);
  const runId = randomUUID();
  let collaboration = await collab.execute(view.id, { ...request, proof: preview.proof, operationId: runId });
  for (
    let attempt = 0;
    attempt < 150 && ['queued', 'running'].includes(collaboration.runs[0].items[0].status);
    attempt++
  ) {
    await setTimeout(20);
    collaboration = await collab.get(view.id);
  }
  const [item] = collaboration.runs[0].items;
  assert.equal(item.status, 'succeeded', item.error);
  assert.ok(item.result);
  assert.match(item.result.markdown, /请批准采购岗位试用固定筛选模板。/u);
  const manualEdit = '人工补充：保留一份原始对账样本。';
  const edited = await collab.edit(view.id, {
    runId,
    kind: item.kind,
    revision: item.result.revision,
    markdown: `${item.result.markdown}\n\n${manualEdit}`,
    operationId: randomUUID(),
  });

  const reopened = open();
  const saved = await reopened.spaces.get(view.id);
  assert.deepEqual(saved.draft, view.draft);
  assert.deepEqual(saved.recappedTurnIds, recapIds);
  assert.equal(saved.calls, 3);
  const next = await reopened.spaces.preview(view.id, { revision: saved.revision, ask });
  await assert.rejects(
    reopened.spaces.ask(
      view.id,
      { revision: saved.revision, ask, proof: next.proof, operationId: randomUUID() },
      signal,
    ),
    { code: 'SPACE_CALL_LIMIT' },
  );
  const [savedItem] = (await reopened.collab.get(view.id)).runs[0].items;
  assert.deepEqual(savedItem.result, edited.runs[0].items[0].result);
  assert.ok(savedItem.result?.edited);
  const bundle = await reopened.collab.bundle(view.id, {
    runId,
    format: 'office',
    items: [{ kind: savedItem.kind, revision: savedItem.result.revision }],
  });
  const file = await renderBundle(bundle, 'office');
  assert.match(file.filename, /\.docx$/u);
  const { value: exported } = await mammoth.extractRawText({ buffer: file.bytes });
  for (const text of [title, excerpt, pending, manualEdit]) assert.ok(exported.includes(text), text);

  assert.equal(fetchStub.mock.callCount(), 3);
  assert.deepEqual(
    sent.map(({ url, body }) => [url, body.model, body.messages[1].content]),
    [
      [glmUrl, glmModel, discussionPreview.content],
      [gptUrl, gptModel, recapPreview.content],
      [gptUrl, gptModel, preview.payloads[0].content],
    ],
  );
  assert.doesNotMatch(JSON.stringify(sent), /备用审批名单|另一个部门的排班标记|独留侧记/u);
  assert.deepEqual(sent[0].body.response_format, { type: 'json_object' });
  assert.equal(sent[0].body.reasoning_effort, 'low');
  for (const [index, schema] of ['workspace_reply', 'workspace_business_reply'].entries()) {
    const { body } = sent[index + 1];
    assert.equal(body.response_format.type, 'json_schema');
    assert.equal(body.response_format.json_schema?.name, schema);
    assert.equal(body.response_format.json_schema?.strict, true);
    assert.equal(Object.hasOwn(body, 'temperature'), false);
  }
  const { endpoints: attempts } = await new LlmAttemptLedger(root).read();
  assert.deepEqual([attempts.primary.attempts, attempts.backup.attempts], [2, 1]);
  assert.equal((await raws.get(raw.id))?.body, excerpt);
});
