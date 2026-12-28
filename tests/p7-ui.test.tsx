import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import {
  emptyQuestionText,
  type Ask,
  type Mode,
  type ModelOption,
  type SpaceCommand,
  type SpaceMessage,
  type SpaceView,
} from '../services/workspaces/types';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
for (const [name, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  Event: dom.window.Event,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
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

const date = '2026-12-28T03:00:00Z';
const model: ModelOption = { endpoint: 'backup', tier: 'heavy', label: '备用端点专业', model: '组件夹具' };
const confirmedLabel = `预览返回的配置 · ${'model'.repeat(12)}.${'service'.repeat(8)}.test:43123`;
const draft = { body: '人工保留的草稿', questions: '', revision: 'draft', cursor: 0 };
const note = (id: string, text: string): Extract<SpaceMessage, { role: 'user' }> => ({
  id,
  at: date,
  role: 'user',
  text,
});
const reply = (id: string, mode: Mode, questions: string[]): Extract<SpaceMessage, { role: 'assistant' }> => ({
  role: 'assistant',
  id,
  at: date,
  mode,
  draftRevision: draft.revision,
  model,
  refs: [],
  answer: { facts: [], summary: '组件夹具回复', inferences: [], questions, suggestion: '' },
});

function setup(t: TestContext, messages: SpaceMessage[], models: ModelOption[] = []) {
  const id = 'p7-isolated';
  const path = `/api/workspaces/${id}`;
  let view: SpaceView = {
    id,
    title: '合成空间',
    revision: 'initial',
    updatedAt: date,
    messages,
    sources: [],
    draft,
    calls: 0,
    limit: 5,
  };
  const previews: Ask[] = [];
  const sends: Ask[] = [];
  const commands: SpaceCommand[] = [];
  let settings = 0;
  const realFetch = globalThis.fetch;
  window.sessionStorage.clear();
  globalThis.fetch = async (resource, init) => {
    const url = String(resource);
    if (url === path) return Response.json(view);
    if (url === '/api/workspaces/p7-other')
      return Response.json({ ...view, id: 'p7-other', title: '另一个空间', messages: [], blocked: false });
    if (url === '/api/workspaces/models') return Response.json({ options: models });
    if (url === '/api/weekly-plans/session') return Response.json({ writeToken: 'p7-offline' });
    const request = JSON.parse(String(init?.body)) as {
      ask: Ask;
      proof?: string;
      revision: string;
      command: SpaceCommand;
    };
    assert.equal(request.revision, view.revision);
    if (url === `${path}/commands`) {
      const command = request.command;
      assert.equal(command.type, 'note');
      commands.push(command);
      view = {
        ...view,
        revision: `note-${commands.length}`,
        messages: [
          ...view.messages,
          { ...note(`note-${commands.length}`, command.text), localMode: command.localMode },
        ],
      };
      return Response.json(view);
    }
    if (url === `${path}/preview`) {
      previews.push(request.ask);
      return Response.json({
        model: { ...model, label: confirmedLabel },
        proof: 'p7-proof',
        content: request.ask.text,
        cost: '本次发起 1 次调用。夹具价格未知。',
      });
    }
    assert.equal(url, `${path}/ask`);
    assert.equal(request.proof, 'p7-proof');
    sends.push(request.ask);
    view = {
      ...view,
      revision: 'answered',
      calls: view.calls + 1,
      messages: [
        ...view.messages,
        note('user-sent', request.ask.text),
        reply('fresh-reply', 'discuss', ['哪个月份便于复核？']),
      ],
    };
    return Response.json(view);
  };
  const root = createRoot(document.querySelector('#root')!);
  t.after(async () => {
    await act(async () => root.unmount());
    globalThis.fetch = realFetch;
  });
  return {
    render: (spaceId = id) =>
      act(async () =>
        root.render(
          <WorkspacePage spaceId={spaceId} onOpen={() => {}} onNew={() => {}} onSettings={() => settings++} />,
        ),
      ),
    get settings() {
      return settings;
    },
    previews,
    sends,
    commands,
    replace: (changes: Partial<SpaceView>) => {
      view = { ...view, ...changes };
    },
  };
}

const guide = () => document.querySelector<HTMLElement>('.p7-discussion-guide');
const composer = () => document.querySelector<HTMLTextAreaElement>('[aria-label="讨论输入"]')!;
const task = () => document.querySelector<HTMLSelectElement>('.p3-task-bar select')!;
const byText = (name: string) =>
  [...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === name);
const click = (name: string) =>
  act(async () => {
    const target = byText(name);
    assert.ok(target && !target.disabled, name);
    target.focus();
    target.click();
  });
const edit = (value: string) =>
  act(async () => {
    const target = composer();
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(target, value);
    target.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
const focusFrame = () => act(async () => new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve())));
const refresh = () => act(async () => window.dispatchEvent(new dom.window.Event('focus')));

test('本机建议接续最新普通讨论，跳过评审、改写、整理回执及其他空间', async (t) => {
  const followUp = '门店和品类固定，每月只换月份';
  const ui = setup(t, [
    note('first', '做采购月报，要直接上长期记忆吗？'),
    note('follow-up', followUp),
    note('review-input', '自有品牌包装需要评审'),
    reply('review', 'review', ['审哪个版本？']),
    note('rewrite-input', '改一下包装数据'),
    reply('rewrite', 'rewrite', []),
    note('organize-input', '整理包装版本'),
    reply('organize', 'organize', []),
    note('recap-input', emptyQuestionText),
    { ...reply('recap', 'organize', ['提炼回执中的问题？']), recapIds: ['first'] },
    { id: 'local-review', at: date, role: 'user', localMode: 'review', text: '核对包装的业务工具记录' },
  ]);
  await ui.render();
  assert.equal(guide(), null);
  await click('查看本机下一步');
  assert.match(guide()!.textContent!, /报表模板/u);
  assert.match(guide()!.closest('article')!.textContent!, new RegExp(followUp, 'u'));
  assert.doesNotMatch(guide()!.textContent!, /包装|提炼回执|本轮未补充问题/u);
  assert.equal(document.activeElement, guide()!.querySelector('h4'));
  await edit('未发的包装放行问题');
  assert.match(guide()!.textContent!, /报表模板/u);
  await ui.render('p7-other');
  assert.equal(guide(), null);
  assert.equal(composer().value, '');
  assert.equal(byText('查看本机下一步')!.disabled, true);
  await ui.render();
  assert.equal(composer().value, '未发的包装放行问题');
  assert.equal(guide(), null);
  await click('模型设置');
  assert.equal(ui.settings, 1);
  assert.deepEqual([ui.commands, ui.previews, ui.sends], [[], [], []]);
});

test('转到推荐的故事线保留未发输入并聚焦，返回讨论后仍可只存本人文字', async (t) => {
  const ui = setup(t, [note('demo', '现有采购月报已经能查，想试一下')]);
  await ui.render();
  await click('查看本机下一步');
  assert.match(guide()!.textContent!, /关账月份/u);
  assert.equal(guide()!.querySelectorAll('button').length, 1);
  await edit('后续只想记录这一句。');
  await click('转到「Demo 故事线」');
  await focusFrame();
  assert.equal(task().value, 'demo');
  assert.equal(composer().value, '后续只想记录这一句。');
  assert.equal(document.activeElement, composer());
  assert.equal(guide(), null);
  assert.deepEqual([ui.commands, ui.previews, ui.sends], [[], [], []]);
  await act(async () => {
    task().value = 'discuss';
    task().dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
  assert.equal(task().value, 'discuss');
  await click('保存记录');
  assert.deepEqual(ui.commands, [{ type: 'note', text: '后续只想记录这一句。' }]);
  assert.equal(guide(), null);
  assert.equal(composer().value, '');
  assert.equal(document.querySelector<HTMLTextAreaElement>('[aria-label="编辑 Markdown 草稿"]')!.value, draft.body);
  await click('查看本机下一步');
  assert.doesNotMatch(guide()!.textContent!, /关账月份|报表模板/u);
});

test('优先接着回答模型的具体问题，历史开关与原样预览都由用户控制，撤权后隐藏问答', async (t) => {
  const question = '按出库日还是对账日汇总？';
  const ui = setup(
    t,
    [
      note('older', '核对采购月报门店范围'),
      reply('older-reply', 'discuss', ['门店范围是什么？']),
      note('current', '账期需要统一'),
      reply('latest-reply', 'discuss', [question, '需要记录补跑月份吗？']),
    ],
    [model],
  );
  const source = {
    ref: { kind: 'wiki', id: 'attached' },
    title: '工作资料',
    excerpt: '合成摘录',
    sendable: true,
  } as const;
  ui.replace({ sources: [source] });
  await ui.render();
  assert.equal(document.querySelectorAll('.p2-message-answer button').length, 1);
  assert.equal(byText('查看本机下一步'), undefined);
  assert.equal(guide(), null);
  const descriptionId = composer().getAttribute('aria-describedby')!;
  assert.equal(document.getElementById(descriptionId)!.textContent, question);
  await edit('按对账日汇总。');
  await click('接着回答');
  await focusFrame();
  assert.equal(document.activeElement, composer());
  assert.equal(composer().value, '按对账日汇总。');
  assert.deepEqual([ui.commands, ui.previews, ui.sends], [[], [], []]);
  const history = document.querySelector<HTMLInputElement>('.p7-history input')!;
  assert.equal(history.checked, true);
  await act(async () => history.click());
  await click('预览发送');
  assert.deepEqual(ui.previews, [
    {
      mode: 'discuss',
      text: '按对账日汇总。',
      refs: [],
      history: false,
      target: { endpoint: 'backup', tier: 'heavy' },
    },
  ]);
  const preview = document.querySelector('dialog[open]')!;
  assert.ok(preview.textContent!.includes(`发送到 ${confirmedLabel}`));
  assert.equal(preview.textContent!.split(confirmedLabel).length, 2);
  assert.doesNotMatch(preview.textContent!, /备用端点专业|调用地址/u);
  assert.match(preview.textContent!, /本次发起 1 次.*近期讨论未附上.*已选资料 0 项/su);
  const payload = preview.querySelector('[aria-label="实际发送内容"]')!;
  assert.equal(payload.textContent, '按对账日汇总。');
  assert.equal(document.activeElement, payload);
  assert.equal(ui.sends.length, 0);
  await click('确认发送');
  assert.deepEqual(ui.sends, ui.previews);
  assert.equal(composer().value, '');
  await edit('撤权前未发的新输入');
  ui.replace({ blocked: true, sources: [{ ...source, title: '', excerpt: '', sendable: false, unavailable: true }] });
  await refresh();
  assert.equal(guide(), null);
  assert.equal(byText('接着回答'), undefined);
  assert.doesNotMatch(document.body.textContent!, /哪个月份便于复核|撤权前未发的新输入/u);
  ui.replace({ blocked: false, sources: [source] });
  await refresh();
  assert.equal(composer().value, '撤权前未发的新输入');
});
