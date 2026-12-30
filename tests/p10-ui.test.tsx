import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import type {
  CollaborationPreview,
  CollaborationPreviewRequest,
  CollaborationView,
} from '../services/collaboration/types';
import { buildRecap } from '../services/workspaces/recap';
import type {
  Ask,
  ModelOption,
  Preview,
  SpaceCommand,
  SpaceMessage,
  SpaceView,
  Target,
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
const { WorkspaceEditor } = await import('../app/pages/workspaces/WorkspaceEditor');

const id = 'p10-synthetic';
const path = `/api/workspaces/${id}`;
const collaboration = `/api/collaboration/${id}`;
const at = '2026-12-30T00:00:00Z';
const question = '采购月报的门店按签收日还是出库日统计？';
const view: SpaceView = {
  id,
  title: '采购月报',
  revision: 'space-1',
  updatedAt: at,
  messages: [{ role: 'user', id: 'one-note', text: question, at }],
  sources: [],
  draft: { revision: 'draft-1', body: '', questions: '', cursor: 0 },
  calls: 1,
  limit: 4,
};
const sharedModel = /轻量和专业使用同一模型/u;
const models: ModelOption[] = [
  { endpoint: 'primary', tier: 'light', model: 'fixture-shared', label: '测试 · primary.invalid' },
  { endpoint: 'primary', tier: 'heavy', model: 'fixture-shared', label: '测试 · primary.invalid' },
  { endpoint: 'backup', tier: 'light', model: 'fixture-other', label: '测试 · backup.invalid' },
  { endpoint: 'backup', tier: 'heavy', model: 'fixture-shared', label: '测试 · backup.invalid' },
];
const cost = '夹具价格未知。';
const rateLimit = '所选模型暂时限制调用。请稍后重试。';
const totalCheck = '工作台未复算合计，采纳前请对照明细。';

async function render(
  t: TestContext,
  options: ModelOption[],
  { waitForAsk, messages = view.messages }: { waitForAsk?: Promise<void>; messages?: SpaceMessage[] } = {},
) {
  let workspace = { ...view, messages };
  const writes: string[] = [];
  const asks: Ask[] = [];
  const commands: SpaceCommand[] = [];
  const collaborationPreviews: CollaborationPreviewRequest[] = [];
  const optionFor = ({ endpoint, tier }: Target) => {
    const model = options.find((option) => option.endpoint === endpoint && option.tier === tier);
    assert.ok(model);
    return model;
  };
  const originalFetch = globalThis.fetch;
  window.sessionStorage.clear();
  globalThis.fetch = async (url, init) => {
    const request = String(url);
    if (request === '/api/weekly-plans/session') return Response.json({ writeToken: 'offline-fixture' });
    if (request === '/api/workspaces') return Response.json({ items: [], warnings: [] });
    if (request === '/api/workspaces/models') return Response.json({ options });
    if (request === path) return Response.json(workspace);
    if (request === `${path}/evidence`) return Response.json({ kind: 'empty' });
    if (request === collaboration) {
      return Response.json({
        spaceRevision: view.revision,
        contextRevision: 'context',
        blocked: false,
        hasLastNote: true,
        runs: [],
        handoffs: [],
        recommendation: { kinds: ['brief'], perspectives: ['business'] },
      } satisfies CollaborationView);
    }
    writes.push(request);
    const body = JSON.parse(String(init?.body));
    if (request === `${path}/preview`) {
      const ask = body.ask as Ask;
      asks.push(ask);
      return Response.json({ model: optionFor(ask.target), proof: 'local', cost, content: question } satisfies Preview);
    }
    if (request === `${path}/ask`) {
      assert.equal(body.proof, 'local');
      assert.equal(body.ask.text, question);
      await waitForAsk;
      return Response.json({ error: { code: 'SPACE_MODEL_RATE_LIMITED', message: rateLimit } }, { status: 429 });
    }
    if (request === `${path}/commands`) {
      const command = body.command as SpaceCommand;
      commands.push(command);
      if (command.type === 'save') {
        workspace = { ...workspace, draft: { ...command.draft, revision: 'draft-2' } };
      } else if (command.type === 'adopt') {
        const reply = workspace.messages.find((message) => message.id === command.messageId);
        assert.ok(reply?.role === 'assistant');
        workspace = {
          ...workspace,
          messages: workspace.messages.map((message) => (message === reply ? { ...reply, adopted: true } : message)),
          draft: { ...workspace.draft, body: reply.answer.suggestion, revision: 'draft-2' },
        };
      } else {
        assert.equal(command.type, 'adoptRecap');
        const recap = buildRecap(workspace, command.recapIds);
        workspace = {
          ...workspace,
          recappedTurnIds: recap.turnIds,
          draft: { ...workspace.draft, body: recap.body, questions: recap.questions, revision: 'draft-2' },
        };
      }
      workspace = { ...workspace, revision: 'space-2' };
      return Response.json(workspace);
    }
    assert.equal(request, `${collaboration}/preview`);
    const preview = body as CollaborationPreviewRequest;
    collaborationPreviews.push(preview);
    const { target, kinds, perspectives, text } = preview.input;
    assert.equal(target.method, 'model');
    return Response.json({
      proof: 'local',
      method: 'model',
      kinds,
      perspectives,
      model: optionFor(target.model),
      context: { input: text, perspectives, materials: [] },
      payloads: [],
      estimatedCalls: 1,
      remainingCalls: 3,
      cost,
    } satisfies CollaborationPreview);
  };
  const root = createRoot(document.querySelector('#root')!);
  t.after(async () => {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
  });
  await act(async () =>
    root.render(
      <WorkspaceEditor
        spaceId={id}
        collaborationScratch={new Map([[id, { text: question, edits: {} }]])}
        onOpen={() => {}}
        onNew={() => {}}
        onSettings={() => {}}
      />,
    ),
  );
  return { writes, asks, commands, collaborationPreviews };
}

const dialog = () => document.querySelector<HTMLDialogElement>('dialog[open]')!;

async function click(label: string, context: ParentNode = document) {
  const button = [...context.querySelectorAll('button')].find(
    (item) => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label,
  );
  assert.ok(button, label);
  assert.equal(button.disabled, false, label);
  await act(async () => button.click());
}

const choose = (field: HTMLSelectElement, value: string) =>
  act(async () => {
    field.value = value;
    field.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });

const edit = (label: string, value: string) =>
  act(async () => {
    const input = document.querySelector<HTMLTextAreaElement>(`[aria-label="${label}"]`)!;
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });

test('讨论与提炼只把同端点的同名轻重档标为共用模型', async (t) => {
  const ui = await render(t, models);
  const chooser = document.querySelector('.p2-model-options')!;
  const field = chooser.querySelector('select')!;
  const summary = chooser.querySelector('summary')!;
  assert.equal(field.value, 'primary/heavy');
  assert.match(summary.textContent!, sharedModel);
  await choose(field, 'backup/heavy');
  assert.match(summary.textContent!, /备用端点 \/ 专业 \/ fixture-shared/u);
  assert.doesNotMatch(summary.textContent!, sharedModel);
  await choose(field, 'primary/light');
  assert.deepEqual(ui.writes, []);
  await edit('讨论输入', question);
  await click('预览发送');
  assert.deepEqual(ui.asks[0].target, { endpoint: 'primary', tier: 'light' });
  assert.match(dialog().textContent!, /主端点 \/ 轻量 \/ fixture-shared.*夹具价格未知/su);
  await click('取消', dialog());
  await click('整理成草稿');
  await click('预览模型提炼', dialog());
  assert.deepEqual(ui.asks[1].target, ui.asks[0].target);
  assert.deepEqual(ui.asks[1].recapIds, ['one-note']);
  assert.match(dialog().textContent!, /主端点.*轻量.*fixture-shared/su);
  assert.match(dialog().textContent!, sharedModel);
  assert.match(dialog().textContent!, /空间剩余 3 次 · 夹具价格未知/u);
  await click('返回本机预览', dialog());
  assert.deepEqual(ui.writes, [`${path}/preview`, `${path}/preview`]);
});

test('讨论发送失败就地提示并保留输入，再次发送同一错误依然可见', async (t) => {
  const ui = await render(t, models);
  const composer = document.querySelector('.p2-composer')!;
  const input = composer.querySelector('textarea')!;
  await edit('讨论输入', question);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await click('预览发送', composer);
    assert.equal(document.querySelector('[role="alert"]'), null);
    assert.equal(ui.writes.filter((request) => request === `${path}/ask`).length, attempt);
    await click('确认发送', dialog());
    assert.equal(dialog(), null);
    assert.equal(input.value, question);
    const alerts = document.querySelectorAll('[role="alert"]');
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].textContent, rateLimit);
    assert.ok(composer.contains(alerts[0]));
    assert.match(document.querySelector('.p6-pane-title')!.textContent!, /已配置模型/u);
  }
  assert.deepEqual(ui.writes, [`${path}/preview`, `${path}/ask`, `${path}/preview`, `${path}/ask`]);
});

test('等待讨论期间可写草稿，草稿自动保存后仍提示发送失败，切回讨论可继续', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let failAsk!: () => void;
  const ui = await render(t, models, { waitForAsk: new Promise<void>((resolve) => (failAsk = resolve)) });
  await edit('讨论输入', question);
  await click('预览发送');
  await click('确认发送', dialog());
  const panes = document.querySelector('.p2-panes')!;
  const tabs = document.querySelector('[aria-label="工作区视图"]')!;
  const draft = panes.querySelector('.p2-draft')!;
  const editor = draft.querySelector('textarea')!;
  const message = '在等待回复时写入的草稿。';
  assert.match(panes.textContent!, /正在等待模型回复/u);
  await click('工作草稿', tabs);
  await act(async () => editor.focus());
  await edit('编辑 Markdown 草稿', message);
  assert.equal(draft.querySelector('[role="alert"]'), null);
  await act(async () => failAsk());
  assert.equal(panes.getAttribute('data-pane'), 'draft');
  assert.equal(document.activeElement, editor);
  const draftAlert = draft.querySelector('[role="alert"]');
  assert.ok(draftAlert, '草稿视图提示讨论发送失败');
  assert.match(draftAlert.textContent!, /讨论发送失败，输入已保留。所选模型暂时限制调用/u);
  assert.deepEqual(ui.writes, [`${path}/preview`, `${path}/ask`]);
  await act(async () => t.mock.timers.tick(850));
  assert.deepEqual(ui.writes, [`${path}/preview`, `${path}/ask`, `${path}/commands`]);
  assert.equal(draft.querySelector('[role="alert"]'), draftAlert);
  assert.equal(editor.value, message);
  await click('讨论', tabs);
  assert.equal(draft.querySelector('[role="alert"]'), null);
  const composer = panes.querySelector('.p2-composer')!;
  assert.equal(composer.querySelector('[role="alert"]')!.textContent, rateLimit);
  assert.equal(composer.querySelector('textarea')!.value, question);
  await click('预览发送', composer);
  await click('取消', dialog());
  assert.equal(ui.writes.filter((request) => request === `${path}/ask`).length, 1);
});

test('深度协作默认本机，同名模型仍能按端点和档位分别选择', async (t) => {
  const ui = await render(t, models);
  await click('深度协作');
  const field = dialog().querySelector<HTMLSelectElement>('select')!;
  const method = field.closest('details')!;
  assert.equal(field.value, 'local');
  assert.doesNotMatch(method.textContent!, sharedModel);
  for (const [value, label] of [
    ['primary/light', /fixture-shared.*主端点.*轻量/u],
    ['primary/heavy', /fixture-shared.*主端点.*专业/u],
    ['backup/heavy', /fixture-shared.*备用端点.*专业/u],
  ] as const) {
    assert.match(field.querySelector(`option[value="${value}"]`)!.textContent!, label);
  }
  await choose(field, 'primary/heavy');
  assert.match(method.textContent!, sharedModel);
  await choose(field, 'backup/heavy');
  assert.doesNotMatch(method.textContent!, sharedModel);
  assert.deepEqual(ui.writes, []);
  await click('预览本轮范围', dialog());
  assert.deepEqual(ui.collaborationPreviews[0].input.target, {
    method: 'model',
    model: { endpoint: 'backup', tier: 'heavy' },
  });
  assert.match(dialog().textContent!, /fixture-shared.*备用端点.*专业.*夹具价格未知/su);
  await click('返回', dialog());
  assert.deepEqual(ui.writes, [`${collaboration}/preview`]);
});

test('无模型时保留本机入口，用量与共用模型提示不混入', async (t) => {
  const ui = await render(t, []);
  assert.match(document.querySelector('.p2-model-warning')!.textContent!, /未配置 AI/u);
  assert.doesNotMatch(document.body.textContent!, sharedModel);
  await click('深度协作');
  assert.match(dialog().textContent!, /本机整理（0 次模型调用）/u);
  assert.doesNotMatch(dialog().textContent!, sharedModel);
  assert.deepEqual(ui.writes, []);
});

test('候选建议仅对明确列出数字的合计提示核对，采纳保留建议原文', async (t) => {
  const suggestions = [
    '3 月请先确认合计口径。另请合计 4 月销量。',
    '合计50元',
    '总计 3,500 元',
    '合计为 70',
    '明细为 40 元和 60 元。合计：90。',
  ];
  const messages = suggestions.flatMap((suggestion, index): SpaceMessage[] => [
    { role: 'user', id: `note-${index}`, text: question, at },
    {
      role: 'assistant',
      id: `reply-${index}`,
      at,
      mode: 'discuss',
      model: models[0],
      refs: [],
      draftRevision: view.draft.revision,
      answer: { facts: [], summary: '当前需核对报表明细。', inferences: [], questions: [], suggestion },
    },
  ]);
  const ui = await render(t, [], { messages });
  const candidates = [...document.querySelectorAll('button')].filter((item) => item.textContent?.trim() === '查看建议');
  assert.equal(candidates.length, suggestions.length);
  assert.ok(!document.body.textContent!.includes(totalCheck));
  for (const [index, suggestion] of suggestions.entries()) {
    await act(async () => candidates[index].click());
    const current = dialog();
    assert.equal(current.querySelector('.p2-compare pre')!.textContent, suggestion);
    assert.equal(current.textContent!.split(totalCheck).length - 1, index === 0 ? 0 : 1);
    assert.deepEqual(ui.commands, []);
    if (index < suggestions.length - 1) await click('关闭', current);
  }
  await click('追加到草稿', dialog());
  assert.deepEqual(ui.commands, [{ type: 'adopt', messageId: 'reply-4' }]);
  assert.equal(document.querySelector<HTMLTextAreaElement>('[aria-label="编辑 Markdown 草稿"]')!.value, suggestions[4]);
  assert.deepEqual(ui.writes, [`${path}/commands`]);
});

test('整理预览只核对仍选中的合计，采纳只保存原有增量', async (t) => {
  const messages: SpaceMessage[] = [
    { role: 'user', id: 'total', text: '两笔虚构明细分别是 20 元和 40 元。合计50元。', at },
    { role: 'user', id: 'plain', text: '3 月需要先确认合计口径。', at },
  ];
  const ui = await render(t, [], { messages });
  await click('整理成草稿');
  const current = dialog();
  const increments = current.querySelector('[aria-label="新增正文预览"]')!;
  assert.match(increments.textContent!, /合计50元/u);
  assert.ok(!increments.textContent!.includes(totalCheck));
  assert.equal(current.textContent!.split(totalCheck).length - 1, 1);
  const selection = current.querySelector<HTMLInputElement>('[aria-label="选择整理轮次"] input')!;
  await act(async () => selection.click());
  assert.doesNotMatch(current.querySelector('[aria-label="新增正文预览"]')!.textContent!, /合计50元/u);
  assert.ok(!current.textContent!.includes(totalCheck));
  assert.deepEqual(ui.writes, []);
  await act(async () => selection.click());
  assert.equal(current.textContent!.split(totalCheck).length - 1, 1);
  await click('采纳到草稿', current);
  assert.deepEqual(ui.commands, [{ type: 'adoptRecap', recapIds: ['total', 'plain'] }]);
  assert.equal(
    document.querySelector<HTMLTextAreaElement>('[aria-label="编辑 Markdown 草稿"]')!.value,
    buildRecap({ ...view, messages }, ['total', 'plain']).body,
  );
  assert.deepEqual(ui.writes, [`${path}/commands`]);
});
