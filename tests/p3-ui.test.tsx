import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import {
  emptyQuestionText,
  type Ask,
  type ModelOption,
  type SpaceCommand,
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

const heavy: ModelOption = { endpoint: 'primary', tier: 'heavy', label: '专业', model: 'fixture-heavy' };
const light: ModelOption = { endpoint: 'primary', tier: 'light', label: '轻量', model: 'fixture-light' };
const at = '2026-12-26T04:00:00Z';
const draft = {
  body: '# 采购手稿\n当前认为缺货只影响城西仓。\n无关段落不得外送。',
  questions: '供应商排期待核对。',
  cursor: 0,
  revision: 'draft-one',
};
const idea = '想做一份采购缺货晨报，先访谈值班采购。';

function setup(
  t: TestContext,
  { models = [], changes = {} }: { models?: ModelOption[]; changes?: Partial<SpaceView> } = {},
) {
  let view: SpaceView = {
    id: 'p3-fixture',
    title: '采购晨报',
    revision: 'initial',
    updatedAt: at,
    messages: [{ role: 'user', id: 'original-idea', text: idea, at }],
    sources: [],
    draft,
    calls: 0,
    limit: null,
    ...changes,
  };
  const previews: Ask[] = [];
  const sends: Ask[] = [];
  const commands: SpaceCommand[] = [];
  const originalFetch = globalThis.fetch;
  window.sessionStorage.clear();
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path === '/api/weekly-plans/session') return Response.json({ writeToken: 'fixture-token' });
    if (path === '/api/workspaces') return Response.json({ items: [], warnings: [] });
    if (path === '/api/workspaces/models') return Response.json({ options: models });
    if (path === '/api/workspaces/p3-fixture') return Response.json(view);
    const input = JSON.parse(String(init?.body));
    assert.equal(input.revision, view.revision);
    if (path.endsWith('/commands')) {
      const command = input.command as SpaceCommand;
      commands.push(command);
      assert.equal(command.type, 'save');
      const revision =
        command.draft.body === view.draft.body && command.draft.questions === view.draft.questions
          ? view.draft.revision
          : `draft-${commands.length}`;
      view = { ...view, revision: `saved-${commands.length}`, draft: { ...command.draft, revision } };
      return Response.json(view);
    }
    const ask = input.ask as Ask;
    if (path.endsWith('/preview')) {
      previews.push(ask);
      return Response.json({
        model: models.find(({ endpoint, tier }) => endpoint === ask.target.endpoint && tier === ask.target.tier),
        proof: 'fixture-proof',
        cost: '本次发起 1 次调用，测试价格未知。',
        content: JSON.stringify({
          ...ask,
          selectedText: ask.selection && view.draft.body.slice(ask.selection.start, ask.selection.end),
        }),
      });
    }
    assert.ok(path.endsWith('/ask'));
    assert.equal(input.proof, 'fixture-proof');
    sends.push(ask);
    view = { ...view, revision: `sent-${sends.length}`, calls: sends.length };
    return Response.json(view);
  };
  const root = createRoot(document.querySelector('#root')!);
  t.after(async () => {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
  });
  return {
    previews,
    sends,
    commands,
    render: (spaceId: string | null = view.id) =>
      act(async () =>
        root.render(
          <WorkspacePage spaceId={spaceId ?? undefined} onOpen={() => {}} onNew={() => {}} onSettings={() => {}} />,
        ),
      ),
    update: (changes: Partial<SpaceView>) => {
      view = { ...view, ...changes };
    },
  };
}

function button(label: string, parent: ParentNode = document) {
  const target = [...parent.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === label);
  assert.ok(target, label);
  return target;
}

function dialog() {
  const target = document.querySelector('dialog[open]');
  assert.ok(target);
  return target;
}

const click = (label: string, parent?: ParentNode) => act(async () => button(label, parent).click());
const task = () => document.querySelector<HTMLSelectElement>('.p3-task-bar select')!;
const model = () => document.querySelector<HTMLSelectElement>('.p2-model-options select')!;
const composer = () => document.querySelector<HTMLTextAreaElement>('[aria-label="讨论输入"]')!;
const editor = () => document.querySelector<HTMLTextAreaElement>('[aria-label="编辑 Markdown 草稿"]')!;
const choose = (field: HTMLSelectElement, value: string) =>
  act(async () => {
    field.value = value;
    field.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
const edit = (field: HTMLTextAreaElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });

test('无模型可从一句话预览业务提纲，只有手动追加才保存，刷新可续读', async (t) => {
  const ui = setup(t, {
    changes: {
      messages: [
        { role: 'user', id: 'original-idea', text: idea, at },
        { role: 'user', id: 'empty-question', text: emptyQuestionText, at },
      ],
    },
  });
  await ui.render();
  assert.equal(task().value, 'discuss');
  assert.deepEqual(
    [...task().querySelectorAll<HTMLOptionElement>('optgroup option')].map((item) => item.value),
    ['prepare', 'debrief', 'feedback', 'fit', 'concept', 'demo', 'brief'],
  );
  await choose(task(), 'prepare');
  await click('预览本机建议');
  assert.match(dialog().textContent!, /最近一条有文字的记录/u);
  assert.ok(dialog().textContent!.includes(idea));
  assert.doesNotMatch(dialog().textContent!, /本轮未补充问题/u);
  assert.match(dialog().textContent!, /岗位与任务假设|岗位假设/u);
  assert.equal(editor().value, draft.body);
  await click('取消', dialog());
  assert.equal(ui.commands.length, 0);

  await edit(composer(), '先核对配送交接的异常邮件。');
  await choose(task(), 'feedback');
  await click('预览本机建议');
  assert.match(dialog().textContent!, /当前讨论输入/u);
  assert.match(dialog().textContent!, /先核对配送交接的异常邮件/u);
  assert.match(dialog().textContent!, /群回复草稿/u);
  assert.doesNotMatch(dialog().textContent!, /想做一份采购缺货晨报/u);
  await click('取消', dialog());
  assert.equal(composer().value, '先核对配送交接的异常邮件。');
  await click('预览本机建议');
  await click('追加到草稿', dialog());
  assert.equal(ui.commands.length, 1);
  assert.ok(editor().value.startsWith(`${draft.body}\n\n`));
  assert.match(editor().value, /群反馈 · 本机建议（未验证）/u);
  assert.equal((ui.commands[0] as Extract<SpaceCommand, { type: 'save' }>).draft.questions, draft.questions);
  assert.equal(composer().value, '先核对配送交接的异常邮件。');
  await ui.render(null);
  await ui.render();
  assert.match(editor().value, /群回复草稿/u);
  assert.deepEqual(ui.previews, []);
  assert.deepEqual(ui.sends, []);
});

test('选段评审明确标示段落，模型只预览显式选段或当前问题', async (t) => {
  const ui = setup(t, { models: [light, heavy] });
  await ui.render();
  const original = '当前认为缺货只影响城西仓。';
  const start = draft.body.indexOf(original);
  await act(async () => {
    editor().focus();
    editor().setSelectionRange(start, start + original.length);
    editor().dispatchEvent(new dom.window.KeyboardEvent('keyup', { bubbles: true, key: 'ArrowRight' }));
  });
  await click('评审选段');
  assert.match(document.querySelector('.p3-review-target')!.textContent!, /草稿第 2 行.*缺货只影响城西仓/u);
  await click('预览发送');
  assert.deepEqual(ui.previews[0], {
    mode: 'review',
    target: { endpoint: 'primary', tier: 'heavy' },
    text: '',
    refs: [],
    history: false,
    selection: { start, end: start + original.length },
  });
  const wire = dialog().querySelector('[aria-label="实际发送内容"]')!;
  assert.ok(wire.textContent!.includes(original));
  assert.doesNotMatch(wire.textContent!, /采购手稿|无关段落|排期待核对/u);
  await click('取消', dialog());
  assert.equal(ui.sends.length, 0);

  await click('改评问题');
  assert.equal(document.querySelector('.p3-review-target'), null);
  await edit(composer(), '城西仓的数据能代表其他仓吗？');
  await choose(model(), 'primary/light');
  await click('预览发送');
  assert.deepEqual(ui.previews[1], {
    mode: 'review',
    target: { endpoint: 'primary', tier: 'light' },
    text: '城西仓的数据能代表其他仓吗？',
    refs: [],
    history: false,
  });
  await click('取消', dialog());
  assert.equal(composer().value, '城西仓的数据能代表其他仓吗？');
  await click('预览发送');
  await click('确认发送', dialog());
  assert.deepEqual(ui.sends, [ui.previews[1]]);
  assert.equal(editor().value, draft.body);
});

test('带资料的业务模型预览仅包含手选可外送项，本机建议不占剩余额度', async (t) => {
  const shareable = {
    ref: { kind: 'wiki', id: 'shareable' },
    title: '可发资料',
    excerpt: '模拟可发文字',
    sendable: true,
  } as const;
  const local = {
    ref: { kind: 'wiki', id: 'local-only' },
    title: '本机资料',
    excerpt: '模拟仅本机文字',
    sendable: false,
  } as const;
  const ui = setup(t, { models: [heavy], changes: { sources: [shareable, local] } });
  await ui.render();
  await choose(task(), 'fit');
  assert.equal(button('预览发送').disabled, true);
  assert.equal(document.querySelector('[aria-label="本轮发送 本机资料"]'), null);
  const checkbox = document.querySelector<HTMLInputElement>('[aria-label="本轮发送 可发资料"]')!;
  await act(async () => checkbox.click());
  await click('预览发送');
  assert.deepEqual(ui.previews[0], {
    mode: 'fit',
    text: '',
    target: { endpoint: 'primary', tier: 'heavy' },
    refs: [shareable.ref],
    history: false,
  });
  await click('取消', dialog());
  assert.equal(checkbox.checked, true);
  assert.equal(ui.sends.length, 0);

  ui.update({ limit: 1, calls: 1, revision: 'at-limit' });
  await act(async () => window.dispatchEvent(new dom.window.Event('focus')));
  assert.equal(button('预览发送').disabled, true);
  await click('预览本机建议');
  assert.match(dialog().textContent!, /产品适配 · 本机建议/u);
  assert.doesNotMatch(dialog().textContent!, /模拟可发文字|模拟仅本机文字/u);
  assert.equal(ui.previews.length, 1);
  assert.equal(ui.commands.length, 0);
});

test('已过期深度评审保留阅读入口，关闭一键追加', async (t) => {
  const ui = setup(t, {
    changes: {
      messages: [
        {
          role: 'assistant',
          id: 'review-result',
          at,
          mode: 'review',
          model: heavy,
          refs: [],
          draftRevision: 'obsolete',
          answer: {
            facts: [],
            summary: '检查过期范围',
            inferences: [],
            questions: [],
            suggestion: '### 待验证\n对照两个仓库',
          },
        },
      ],
    },
  });
  await ui.render();
  assert.match(document.body.textContent!, /针对旧稿/u);
  await click('查看建议');
  assert.match(dialog().textContent!, /重新评审/u);
  assert.match(dialog().textContent!, /对照两个仓库/u);
  assert.doesNotMatch(dialog().textContent!, /追加到草稿/u);
  assert.deepEqual(ui.commands, []);
});

test('参考来源撤权会隐藏本机预览及旧记录', async (t) => {
  const source = {
    ref: { kind: 'wiki', id: 'private-fixture' },
    title: '受限标题',
    excerpt: '受限正文',
    sendable: false,
  } as const;
  const ui = setup(t, { changes: { sources: [source] } });
  await ui.render();
  await choose(task(), 'brief');
  await click('预览本机建议');
  assert.ok(dialog().textContent!.includes(idea));
  ui.update({ blocked: true, sources: [{ ...source, title: '', excerpt: '', unavailable: true }] });
  await act(async () => window.dispatchEvent(new dom.window.Event('focus')));
  assert.equal(document.querySelector('dialog'), null);
  assert.doesNotMatch(document.body.textContent!, /受限标题|想做一份采购缺货晨报/u);
  assert.equal(ui.commands.length, 0);
});
