import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import type { EvidenceRequest, EvidenceResult } from '../services/workspaces/evidence-types';
import type { Ask, ModelOption, SpaceCommand, SpaceMessage, SpaceView } from '../services/workspaces/types';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
for (const [name, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  Event: dom.window.Event,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
}
dom.window.HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute('open', '');
};
dom.window.HTMLDialogElement.prototype.close = function () {
  this.removeAttribute('open');
};
test.after(() => dom.window.close());

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { WorkspacePage } = await import('../app/pages/WorkspacePage');

const date = '2026-12-29T01:00:00Z';
const draft = { body: '已有人工手稿', questions: '已采纳的核对事项', revision: 'draft', cursor: 2 };
const model: ModelOption = { endpoint: 'primary', tier: 'heavy', label: '本机测试模型', model: 'synthetic' };
const original = '重跑月报时要改哪些条件？';
const hintText = '调区后补跑旧月报，门店范围可能会变。';
const impact = '复用当前门店可能影响历史对账。';
const question = '补跑时按当月门店还是目前门店？';
const nextQuestion = '用一份调区前的月报核对门店清单和合计。';
const sourceTitle = '合成区域交接记录';
const quote = '补跑上月报表时，门店要调回来。<img src=x>';
const earlier = '上一条记录留在副本中。';
const note = (id: string, text: string): Extract<SpaceMessage, { role: 'user' }> => ({
  id,
  at: date,
  role: 'user',
  text,
});
const reply = (
  id: string,
  mode: 'discuss' | 'rewrite' | 'organize',
  questions: string[],
): Extract<SpaceMessage, { role: 'assistant' }> => ({
  id,
  at: date,
  role: 'assistant',
  mode,
  refs: [],
  draftRevision: draft.revision,
  model,
  answer: { facts: [], summary: '合成讨论回复', inferences: [], questions, suggestion: '' },
});

type EvidenceResponder = (request: EvidenceRequest) => EvidenceResult | Promise<EvidenceResult>;
function deferredEvidence() {
  let resolve!: (value: EvidenceResult) => void;
  const promise = new Promise<EvidenceResult>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function setup(
  t: TestContext,
  id: string,
  messages: SpaceMessage[] = [note('first', '采购月报补跑门店怎么选？'), reply('prior-reply', 'discuss', [original])],
) {
  const path = `/api/workspaces/${id}`;
  const proof = `proof-${id}`;
  const key = `opaque-${id}`;
  let view: SpaceView = {
    id,
    revision: 'rev-a',
    title: '合成空间',
    updatedAt: date,
    sources: [],
    messages,
    draft,
    calls: 0,
    limit: 5,
  };
  const hint: EvidenceResult = { kind: 'hint', key, proof, hint: hintText };
  const details: Extract<EvidenceResult, { kind: 'details' }> = {
    kind: 'details',
    key,
    proof,
    scope: 'customer',
    items: [
      {
        ref: { kind: 'meeting', id: 'synthetic-meeting' },
        title: sourceTitle,
        attached: false,
        label: '会议纪要工作副本',
        date: '2026-12-03',
        version: '版本 2',
        before: earlier,
        quote,
        after: '本条记录结束。',
      },
      {
        ref: { kind: 'wiki', id: 'synthetic-wiki' },
        title: '流程资料',
        attached: true,
        label: 'Wiki 转述',
        date: '2026-12-29T17:26:00.553Z',
        version: '',
        before: '',
        quote: '补跑月报前准备门店清单。',
        after: '',
      },
    ],
    guide: { hint: '', impact, question, resolved: false },
  };
  const resumed: EvidenceResult = { ...details, guide: { hint: '', impact, question: nextQuestion, resolved: true } };
  const requests: EvidenceRequest[] = [];
  const commands: SpaceCommand[] = [];
  const previews: Ask[] = [];
  const defaultResponse: EvidenceResponder = (request) =>
    request.step === 'hint' ? hint : request.step === 'resume' ? resumed : details;
  let choose = defaultResponse;
  const realFetch = globalThis.fetch;
  window.localStorage.clear();
  window.sessionStorage.clear();
  globalThis.fetch = async (resource, init) => {
    const url = String(resource);
    if (url === path) return Response.json(view);
    if (url === '/api/workspaces/other')
      return Response.json({ ...view, id: 'other', title: '另一空间', messages: [], sources: [] });
    if (url === '/api/workspaces/models') return Response.json({ options: [model] });
    if (url === '/api/weekly-plans/session') return Response.json({ writeToken: 'p8-offline' });
    assert.equal(new Headers(init?.headers).get('X-FMCG-Weekly-Plan-Token'), 'p8-offline');
    if (url === `${path}/evidence`) {
      const request = JSON.parse(String(init?.body)) as EvidenceRequest;
      requests.push(request);
      return Response.json(await choose(request));
    }
    if (url === `${path}/commands`) {
      const { command } = JSON.parse(String(init?.body)) as { command: SpaceCommand };
      assert.equal(command.type, 'note');
      commands.push(command);
      const id = `saved-${commands.length}`;
      view = {
        ...view,
        revision: id,
        messages: [...view.messages, { ...note(id, command.text), localMode: command.localMode }],
      };
      return Response.json(view);
    }
    if (url === `${path}/preview`) {
      const { ask } = JSON.parse(String(init?.body)) as { ask: Ask };
      previews.push(ask);
      return Response.json({ model, proof, cost: '合成测试', content: ask.text });
    }
    assert.fail(`Unexpected synthetic request: ${url}`);
  };
  const root = createRoot(document.querySelector('#root')!);
  t.after(async () => {
    await act(async () => root.unmount());
    globalThis.fetch = realFetch;
  });
  return {
    hint,
    details,
    key,
    proof,
    requests,
    commands,
    previews,
    render: (spaceId = id) =>
      act(async () =>
        root.render(<WorkspacePage spaceId={spaceId} onOpen={() => {}} onNew={() => {}} onSettings={() => {}} />),
      ),
    respondWith: (responder: EvidenceResponder = defaultResponse) => {
      choose = responder;
    },
    replace: (changes: Partial<SpaceView>) => {
      view = { ...view, ...changes };
    },
  };
}

const composer = () => document.querySelector<HTMLTextAreaElement>('[aria-label="讨论输入"]')!;
const panel = () => document.querySelector<HTMLElement>('.p8-evidence');
const button = (label: string) =>
  [...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === label);
const click = (label: string) =>
  act(async () => {
    const target = button(label);
    assert.ok(target && !target.disabled, label);
    target.focus();
    target.click();
  });
const edit = (value: string) =>
  act(async () => {
    const target = composer();
    target.focus();
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(target, value);
    target.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
const refresh = () => act(async () => window.dispatchEvent(new dom.window.Event('focus')));
const openSources = () => act(async () => document.querySelector<HTMLElement>('.p2-sources summary')!.click());
const frame = () => act(async () => new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve())));

test('已有普通讨论只发轻提醒，编辑和回前台时不会预取原话', async (t) => {
  const ui = setup(t, 'early', [
    note('fit', '采购常用门店与品类，需要记住吗？'),
    reply('fit-reply', 'discuss', [original]),
    note('span', '修改包装细节'),
    reply('rewritten', 'rewrite', ['非普通问题']),
    note('recap', '开始提炼'),
    { ...reply('recapped', 'organize', []), recapIds: ['fit'] },
    { ...note('local-tool', '深度使用产品工具'), localMode: 'review' },
  ]);
  const { promise, resolve } = deferredEvidence();
  ui.respondWith(() => promise);
  await ui.render();
  const input = '仍在输入，尚未发送';
  await edit(input);
  composer().setSelectionRange(1, 4);
  const feed = document.querySelector<HTMLElement>('.p2-feed')!;
  feed.scrollTop = 29;
  assert.deepEqual(ui.requests, [{ step: 'hint', revision: 'rev-a', turnId: 'fit' }]);
  assert.equal(panel(), null);
  await act(async () => resolve(ui.hint));
  assert.match(panel()!.textContent!, new RegExp(hintText));
  assert.doesNotMatch(panel()!.textContent!, /合成区域交接记录|补跑上月报表/);
  assert.equal(document.activeElement, composer());
  assert.equal(composer().value, input);
  assert.deepEqual([composer().selectionStart, composer().selectionEnd, feed.scrollTop], [1, 4, 29]);
  assert.equal(document.getElementById(composer().getAttribute('aria-describedby')!)!.textContent, original);
  await refresh();
  assert.deepEqual(ui.requests, [
    { step: 'hint', revision: 'rev-a', turnId: 'fit' },
    { step: 'hint', revision: 'rev-a', turnId: 'fit' },
  ]);
  assert.deepEqual(ui.commands, []);
});

test('原话和接续要分别点击复核，保存回答后只接续同一证据', async (t) => {
  const ui = setup(t, 'follow');
  const source = {
    ref: { kind: 'wiki', id: 'attached' },
    title: '现有流程资料',
    excerpt: '合成参考资料',
    sendable: true,
  } as const;
  ui.replace({ sources: [source] });
  await ui.render();
  await edit('先留着这一句');
  await click('查看依据');
  await frame();
  assert.equal(document.activeElement, panel());
  assert.match(panel()!.textContent!, /合成区域交接记录.*会议纪要工作副本.*2026-12-03.*版本 2/su);
  assert.match(panel()!.textContent!, /2026年12月30日\s+01:26/u);
  assert.doesNotMatch(panel()!.textContent!, /2026-12-29T17:26:00/u);
  assert.equal(panel()!.querySelector('blockquote')!.textContent, quote);
  assert.equal(panel()!.querySelector('img'), null);
  assert.ok(!panel()!.textContent!.includes(question) && !panel()!.textContent!.includes(earlier));
  assert.equal(document.getElementById(composer().getAttribute('aria-describedby')!)!.textContent, original);
  await click('核对原话');
  assert.equal(panel()!.querySelector('mark')!.textContent, quote);
  assert.ok(panel()!.textContent!.includes(earlier));
  await click('顺着这条讨论');
  assert.equal(composer().value, '先留着这一句');
  assert.ok(document.getElementById(composer().getAttribute('aria-describedby')!)!.textContent!.includes(question));
  assert.equal(panel()!.querySelector('details p')!.textContent, original);
  assert.deepEqual(
    ui.requests.map(({ step }) => step),
    ['hint', 'open', 'open', 'follow'],
  );
  await click('预览发送');
  assert.deepEqual(ui.previews, [
    { mode: 'discuss', text: '先留着这一句', refs: [], history: true, target: { endpoint: 'primary', tier: 'heavy' } },
  ]);
  assert.doesNotMatch(
    document.querySelector('[aria-label="实际发送内容"]')!.textContent!,
    /复用当前门店|合成区域交接记录/u,
  );
  await click('取消');
  assert.deepEqual(ui.commands, []);
  await edit('业务确认按当月历史门店。');
  await click('保存记录');
  assert.deepEqual(ui.commands, [{ type: 'note', text: '业务确认按当月历史门店。' }]);
  assert.deepEqual(ui.requests.at(-1), {
    step: 'resume',
    revision: 'saved-1',
    turnId: 'saved-1',
    key: ui.key,
  });
  assert.ok(panel()!.textContent!.includes(nextQuestion));
  assert.ok(!panel()!.textContent!.includes(question));
  const editor = document.querySelector<HTMLTextAreaElement>('[aria-label="编辑 Markdown 草稿"]')!;
  assert.equal(editor.value, draft.body);
  await click('回到原问题');
  ui.replace({ revision: 'source-edited', sources: [{ ...source, title: '流程资料的新名称' }] });
  await refresh();
  assert.deepEqual(ui.requests.at(-1), { step: 'hint', revision: 'source-edited', turnId: 'saved-1' });
  assert.equal(panel(), null);
});

test('切换、略过与回原问题都能去重，手查仍可展开并撤下依据', async (t) => {
  const ui = setup(t, 'dedup');
  await ui.render();
  await click('略过');
  assert.equal(panel(), null);
  await ui.render('other');
  await ui.render();
  assert.equal(panel(), null);
  await openSources();
  await click('找相关依据');
  assert.equal(ui.requests.at(-1)?.step, 'manual');
  await click('顺着这条讨论');
  await edit('还没发出的采购补充');
  await click('回到原问题');
  assert.equal(panel(), null);
  assert.equal(document.getElementById(composer().getAttribute('aria-describedby')!)!.textContent, original);
  assert.equal(composer().value, '还没发出的采购补充');
  await click('保存记录');
  assert.equal(ui.requests.at(-1)?.step, 'hint');
  assert.equal(panel(), null);
  await click('找相关依据');
  await click('顺着这条讨论');
  const skip = panel()!.querySelector<HTMLButtonElement>(`[aria-label="略过这份 · ${sourceTitle}"]`)!;
  await act(async () => skip.click());
  assert.ok(!panel()!.textContent!.includes(impact));
  assert.ok(!panel()!.textContent!.includes(sourceTitle));
  assert.equal(button('顺着这条讨论'), undefined);
  assert.equal(window.localStorage.length, 1);
  assert.equal(window.localStorage.key(0), `aipm.workspace.evidence.${ui.key}`);
  assert.equal(window.localStorage.getItem(window.localStorage.key(0)!), '1');
});

test('手查区分空结果、链接、失败和变更，撤权及切换不保留原话', async (t) => {
  const ui = setup(t, 'changed');
  ui.respondWith(() => ({ kind: 'failed' }));
  await ui.render();
  assert.equal(panel(), null);
  await openSources();
  for (const [kind, notice] of [
    ['empty', /没有找到能核对的相关原话/],
    ['link', /目前只有链接/],
    ['failed', /暂时无法读取依据/],
    ['changed', /依据或工作空间已变化/],
  ] as const) {
    ui.respondWith(() => ({ kind }));
    await click('找相关依据');
    assert.match(panel()!.textContent!, notice);
  }
  ui.respondWith();
  await click('找相关依据');
  await edit('资料更新前留下的输入');
  const delayed = deferredEvidence();
  ui.respondWith(() => delayed.promise);
  await refresh();
  assert.equal(ui.requests.at(-1)?.step, 'open');
  assert.doesNotMatch(panel()!.textContent!, /合成区域交接记录|补跑上月报表/u);
  await act(async () => delayed.resolve({ kind: 'changed' }));
  assert.match(panel()!.textContent!, /依据或工作空间已变化/u);
  assert.equal(composer().value, '资料更新前留下的输入');
  const late = deferredEvidence();
  ui.respondWith(() => late.promise);
  await click('找相关依据');
  await ui.render('other');
  await act(async () => late.resolve(ui.details));
  assert.equal(panel(), null);
  assert.doesNotMatch(document.body.textContent!, /合成区域交接记录|补跑上月报表|资料更新前留下的输入/u);
});

test('无已保存讨论时保持安静，保存一行后查找且不阻塞下一次保存', async (t) => {
  const ui = setup(t, 'save', []);
  await ui.render();
  await openSources();
  assert.equal(button('找相关依据')?.disabled, true);
  await edit('首行普通讨论');
  assert.deepEqual(ui.requests, []);
  const delayed = deferredEvidence();
  ui.respondWith(({ turnId }) => (turnId === 'saved-1' ? delayed.promise : { kind: 'empty' }));
  await click('保存记录');
  assert.deepEqual(ui.requests, [{ step: 'hint', revision: 'saved-1', turnId: 'saved-1' }]);
  await edit('第二行普通讨论');
  await click('保存记录');
  await act(async () => delayed.resolve(ui.hint));
  assert.deepEqual(ui.requests.at(-1), { step: 'hint', revision: 'saved-2', turnId: 'saved-2' });
  assert.equal(ui.commands.length, 2);
  assert.equal(panel(), null);
});

test('直接接着回答原问题时，同一依据不再主动提醒', async (t) => {
  const ui = setup(t, 'original');
  await ui.render();
  assert.ok(panel()!.textContent!.includes(hintText));
  await edit('按当月口径核对。');
  await click('接着回答');
  await frame();
  assert.equal(panel(), null);
  assert.equal(document.activeElement, composer());
  assert.equal(composer().value, '按当月口径核对。');
  await click('保存记录');
  assert.deepEqual(
    ui.requests.map(({ step }) => step),
    ['hint', 'hint'],
  );
  assert.equal(panel(), null);
});
