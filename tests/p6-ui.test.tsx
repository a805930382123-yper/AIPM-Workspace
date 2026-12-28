import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import type {
  CollaborationPreview,
  CollaborationPreviewRequest,
  CollaborationView,
} from '../services/collaboration/types';
import { buildModelRecap, buildRecap } from '../services/workspaces/recap';
import {
  emptyQuestionText,
  type Ask,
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
const model: ModelOption = { endpoint: 'backup', tier: 'heavy', label: '备用端点专业', model: '离线夹具' };
const month = '采购月报每月要重新选择门店。账期以出库日还是对账日为准？';
const outage = '库存缺货排查需要同日切。周末到货有几小时延迟？';
const ticket = '交接登记用工单号关联照片。谁确认照片已归档？';
const unsent = '本标签页尚未发出的补充文字';
const originalBody = '# 人工原稿';
const originalQuestion = '旧问题还需要回复。';
const draft = { body: originalBody, questions: originalQuestion, revision: 'draft-original', cursor: 0 };
const note = (id: string, text: string): SpaceMessage => ({ id, at: date, role: 'user', text });
const modelAnswer = (recapIds: string[]): SpaceMessage => ({
  role: 'assistant',
  id: 'model-result',
  at: date,
  mode: 'organize',
  recapIds,
  draftRevision: 'draft-original',
  model,
  refs: [],
  answer: {
    facts: [],
    summary: '本次模型提炼观察到明确的复用范围。',
    inferences: [],
    questions: ['需要为周末记录单设规则吗？'],
    suggestion: '先取一笔合成历史记录独立对账。',
  },
});

function setup(
  t: TestContext,
  {
    messages = [],
    models = [],
    holdAsk = false,
  }: {
    messages?: SpaceMessage[];
    models?: ModelOption[];
    holdAsk?: boolean;
  } = {},
) {
  const id = 'p6-synthetic';
  const apiPath = `/api/workspaces/${id}`;
  const collaborationPath = `/api/collaboration/${id}`;
  const source = {
    ref: { kind: 'raw' as const, id: 'local-fixture' },
    title: '未选资料',
    excerpt: '本机资料片段',
    sendable: true,
  };
  let view: SpaceView = {
    id,
    title: '合成工作空间',
    updatedAt: date,
    revision: 'initial',
    messages,
    sources: [source],
    draft,
    calls: 0,
    limit: 5,
  };
  const commands: SpaceCommand[] = [];
  const previews: Ask[] = [];
  const sends: Ask[] = [];
  const handovers: CollaborationPreviewRequest[] = [];
  let askSignal: AbortSignal | null | undefined;
  let releaseAsk: (() => void) | undefined;
  const originalFetch = globalThis.fetch;
  window.sessionStorage.clear();
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path === '/api/weekly-plans/session') return Response.json({ writeToken: 'offline-fixture' });
    if (path === '/api/workspaces/models') return Response.json({ options: models });
    if (path === apiPath) return Response.json(view);
    if (path === '/api/workspaces/other-p6')
      return Response.json({ ...view, title: '另一个空间', messages: [], draft, sources: [] });
    if (path === collaborationPath) {
      return Response.json({
        spaceRevision: view.revision,
        contextRevision: 'fixture-context',
        blocked: false,
        runs: [],
        hasLastNote: true,
        recommendation: { kinds: ['brief'], perspectives: ['business'] },
        handoffs: [],
      } satisfies CollaborationView);
    }
    if (path === `${collaborationPath}/preview`) {
      const request = JSON.parse(String(init?.body)) as CollaborationPreviewRequest;
      handovers.push(request);
      const { input } = request;
      return Response.json({
        proof: 'fixture-p5-proof',
        method: 'local',
        kinds: input.kinds,
        perspectives: input.perspectives,
        context: {
          input: input.text,
          draft: input.useDraft ? view.draft.body : '',
          questions: input.useQuestions ? view.draft.questions : '',
          perspectives: input.perspectives,
          materials: [],
        },
        payloads: [],
        estimatedCalls: 0,
        remainingCalls: 5,
        cost: '本机整理',
      } satisfies CollaborationPreview);
    }
    assert.equal(new Headers(init?.headers).get('X-FMCG-Weekly-Plan-Token'), 'offline-fixture');
    const input = JSON.parse(String(init?.body)) as {
      revision: string;
      operationId: string;
      proof?: string;
      ask: Ask;
      command: SpaceCommand;
    };
    if (input.revision !== view.revision) {
      return Response.json(
        { error: { code: 'WORKSPACE_CONFLICT', message: '版本已更新，请先重新核对。' } },
        { status: 409 },
      );
    }
    if (path === `${apiPath}/commands`) {
      const command = input.command;
      assert.match(input.operationId, /^[\da-f-]{36}$/u);
      commands.push(command);
      const revision = `command-${commands.length}`;
      if (command.type === 'note') {
        view = {
          ...view,
          revision,
          messages: [
            ...view.messages,
            { ...note(revision, command.text), localMode: command.localMode } as SpaceMessage,
          ],
        };
      } else if (command.type === 'save') {
        view = { ...view, revision, draft: { ...command.draft, revision } };
      } else {
        assert.equal(command.type, 'adoptRecap');
        const recap = command.messageId ? buildModelRecap(view, command.messageId) : buildRecap(view, command.recapIds);
        assert.ok(recap.body || recap.questions);
        const body = [view.draft.body, recap.body].filter(Boolean).join('\n\n');
        const questions = [view.draft.questions, recap.questions].filter(Boolean).join('\n\n');
        view = {
          ...view,
          revision,
          draft: { body, questions, cursor: body.length, revision },
          recappedTurnIds: [...(view.recappedTurnIds ?? []), ...recap.turnIds],
        };
      }
      return Response.json(view);
    }
    if (path === `${apiPath}/preview`) {
      previews.push(input.ask);
      return Response.json({
        model,
        proof: 'fixture-proof',
        content: buildRecap(view, input.ask.recapIds!).material,
        cost: '模拟价格未知',
        endpointUrl: 'http://127.0.0.1:43123/fixture/chat/completions',
      });
    }
    assert.equal(path, `${apiPath}/ask`);
    assert.equal(input.proof, 'fixture-proof');
    assert.match(input.operationId, /^[\da-f-]{36}$/u);
    sends.push(input.ask);
    view = { ...view, revision: 'quota-reserved', calls: view.calls + 1 };
    const result = {
      ...view,
      revision: 'model-finished',
      messages: [...view.messages, note('model-placeholder', emptyQuestionText), modelAnswer(input.ask.recapIds!)],
    };
    askSignal = init?.signal;
    if (holdAsk) {
      return new Promise<Response>((resolve, reject) => {
        releaseAsk = () => resolve(Response.json(result));
        askSignal?.addEventListener('abort', () => reject(askSignal?.reason));
      });
    }
    view = result;
    return Response.json(view);
  };
  const root = createRoot(document.querySelector('#root')!);
  t.after(async () => {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
  });
  return {
    commands,
    previews,
    sends,
    handovers,
    render: (spaceId = id) =>
      act(async () =>
        root.render(<WorkspacePage spaceId={spaceId} onOpen={() => {}} onNew={() => {}} onSettings={() => {}} />),
      ),
    change: (update: Partial<SpaceView>) => {
      view = { ...view, ...update };
    },
    get signal() {
      return askSignal;
    },
    release: () => releaseAsk?.(),
  };
}

function dialog() {
  const result = document.querySelector('dialog[open]');
  assert.ok(result);
  return result;
}

function button(name: string, parent: ParentNode = document) {
  const result = [...parent.querySelectorAll('button')].find(
    (node) => node.getAttribute('aria-label') === name || node.textContent?.trim() === name,
  );
  assert.ok(result, name);
  return result;
}

function field(label: string) {
  const result = document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`);
  assert.ok(result, label);
  return result;
}

const click = (name: string, parent?: ParentNode) =>
  act(async () => {
    const node = button(name, parent);
    assert.equal(node.disabled, false, name);
    node.focus();
    node.click();
  });
const edit = (label: string, value: string) =>
  act(async () => {
    const node = field(label);
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(node, value);
    node.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
const scopes = () => [...dialog().querySelectorAll<HTMLInputElement>('fieldset[aria-label="选择整理轮次"] input')];
const refresh = () => act(async () => window.dispatchEvent(new dom.window.Event('focus')));

test('多轮本机预览可排除，取消保持未保存内容，一次采纳保留人工编辑并带入深度协作', async (t) => {
  const ui = setup(t, { messages: [note('month', month), note('outage', outage), note('ticket', ticket)] });
  await ui.render();
  await edit('讨论输入', unsent);
  await edit('编辑 Markdown 草稿', `${originalBody}\n人工增加一行。`);
  await click('整理成草稿');
  assert.match(dialog().querySelector('[aria-label="新增正文预览"]')!.textContent!, /采购月报.*库存缺货.*交接登记/su);
  assert.match(dialog().querySelector('[aria-label="新增问题预览"]')!.textContent!, /账期.*周末到货.*照片已归档/su);
  assert.doesNotMatch(dialog().textContent!, /本标签页尚未|人工原稿/u);
  assert.deepEqual(
    scopes().map(({ checked }) => checked),
    [true, true, true],
  );
  await act(async () => dialog().dispatchEvent(new dom.window.Event('cancel', { cancelable: true })));
  assert.equal(document.querySelector('dialog[open]'), null);
  assert.equal(document.activeElement, button('整理成草稿'));
  assert.equal(ui.commands.length, 0);

  await click('整理成草稿');
  await act(async () => scopes()[1].click());
  assert.doesNotMatch(dialog().querySelector('[aria-label="新增正文预览"]')!.textContent!, /库存缺货/u);
  assert.equal(ui.commands.length, 0);
  await click('采纳到草稿', dialog());
  assert.deepEqual(
    ui.commands.map(({ type }) => type),
    ['save', 'adoptRecap'],
  );
  assert.deepEqual(ui.commands.at(-1), { type: 'adoptRecap', recapIds: ['month', 'ticket'] });
  assert.match(field('编辑 Markdown 草稿').value, /^# 人工原稿\n人工增加一行。.*采购月报.*交接登记/su);
  assert.match(field('编辑待确认问题').value, /^旧问题还需要回复。.*账期.*照片已归档/su);
  assert.equal(field('讨论输入').value, unsent);
  assert.equal(document.querySelector('.p2-panes')?.getAttribute('data-pane'), 'draft');

  await click('用此稿深度协作');
  await click('预览本轮范围', dialog());
  assert.equal(ui.handovers[0].input.useDraft, true);
  assert.equal(ui.handovers[0].input.useQuestions, true);
  assert.equal(ui.handovers[0].input.useLastNote, false);
  assert.equal(ui.handovers[0].input.text, '');
  assert.match(dialog().textContent!, /人工增加一行.*账期/su);
  assert.doesNotMatch(dialog().textContent!, /本标签页尚未/u);
  await click('关闭', dialog());
  await ui.render('other-p6');
  await ui.render();
  await click('整理成草稿');
  assert.equal(scopes().length, 1);
  assert.match(dialog().textContent!, /库存缺货/u);
  assert.doesNotMatch(dialog().textContent!, /重新选择门店|交接登记/u);
  assert.equal(field('讨论输入').value, unsent);
  assert.equal(ui.sends.length, 0);
});

test('只有未答问句时可直接看本机下一步，普通保存仍只保存本人文字', async (t) => {
  const ui = setup(t, { messages: [note('question', '怎样核对采购月报的比较期？')] });
  await ui.render();
  assert.match(document.querySelector('.p2-model-warning')!.textContent!, /未配置 AI。可在本机获取建议或整理草稿。/u);
  await click('整理成草稿');
  assert.match(dialog().textContent!, /只有新增待确认问题/u);
  assert.equal(dialog().querySelector('[aria-label="新增正文预览"]'), null);
  await click('查看这条问题的本机下一步', dialog());
  assert.equal(document.querySelector('dialog[open]'), null);
  assert.match(
    document.querySelector('[aria-label="讨论记录"] [aria-labelledby$="-guide"]')!.textContent!,
    /报表.*模板/u,
  );
  assert.equal(ui.commands.length, 0);
  await click('收起本机建议');

  await edit('讨论输入', outage);
  await click('保存并获本机建议');
  assert.deepEqual(ui.commands.at(-1), { type: 'note', text: outage, localMode: 'fit' });
  assert.match(document.querySelector('.p7-discussion-guide')!.textContent!, /可售库存/u);
  await act(async () => {
    const task = document.querySelector<HTMLSelectElement>('.p3-task-bar select')!;
    task.value = 'feedback';
    task.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
  await edit('讨论输入', ticket);
  await click('保存记录');
  assert.deepEqual(ui.commands.at(-1), { type: 'note', text: ticket });
  await click('整理成草稿');
  assert.match(dialog().textContent!, /含本机建议/u);
  assert.match(dialog().querySelector('[aria-label="新增正文预览"]')!.textContent!, /本机建议/u);
  assert.equal(ui.sends.length, 0);
});

test('模型只确认所选已存轮，关闭后可回看上次提炼并采纳，无需再调用', async (t) => {
  const ui = setup(t, { messages: [note('month', month), note('outage', outage)], models: [model] });
  await ui.render();
  await edit('讨论输入', unsent);
  await click('整理成草稿');
  await act(async () => scopes()[1].click());
  await click('预览模型提炼', dialog());
  const payload = dialog().querySelector('[aria-label="实际发送内容"]')!;
  assert.match(payload.textContent!, /采购月报/u);
  assert.doesNotMatch(payload.textContent!, /库存缺货|人工原稿|尚未发出|本机资料片段/u);
  assert.match(
    dialog().textContent!,
    /备用端点.*127\.0\.0\.1:43123\/fixture\/chat\/completions.*本次 1 次.*模拟价格未知/su,
  );
  assert.equal(document.activeElement, payload);
  assert.deepEqual(ui.previews, [
    {
      mode: 'organize',
      text: '',
      target: { endpoint: 'backup', tier: 'heavy' },
      refs: [],
      history: false,
      recapIds: ['month'],
    },
  ]);
  await click('返回本机预览', dialog());
  assert.equal(ui.sends.length, 0);
  assert.deepEqual(
    scopes().map(({ checked }) => checked),
    [true, false],
  );
  await click('预览模型提炼', dialog());
  await click('确认发送', dialog());
  assert.deepEqual(ui.sends, [ui.previews[0]]);
  assert.match(dialog().textContent!, /模型提炼预览.*复用范围.*周末记录单设规则/su);
  assert.equal(ui.commands.length, 0);
  assert.equal(field('讨论输入').value, unsent);
  await click('关闭', dialog());
  assert.doesNotMatch(document.querySelector('.p2-feed')!.textContent!, /本轮未补充问题|复用范围/u);
  await click('整理成草稿');
  assert.deepEqual(
    scopes().map(({ checked }) => checked),
    [true, true],
  );
  await click('查看上次提炼', dialog());
  assert.deepEqual(
    scopes().map(({ checked }) => checked),
    [true, false],
  );
  await click('采纳到草稿', dialog());
  assert.deepEqual(ui.commands, [{ type: 'adoptRecap', recapIds: ['month'], messageId: 'model-result' }]);
  assert.match(field('编辑 Markdown 草稿').value, /模型整理.*复用范围/su);
  assert.equal(ui.sends.length, 1);
});

test('取消提炼后额度刷新仍可本机整理，外部草稿冲突不会覆盖手稿', async (t) => {
  const ui = setup(t, { messages: [note('one', ticket)], models: [model], holdAsk: true });
  await ui.render();
  await edit('讨论输入', unsent);
  await click('整理成草稿');
  await click('预览模型提炼', dialog());
  await click('确认发送', dialog());
  assert.equal(ui.signal?.aborted, false);
  await click('取消调用', dialog());
  assert.equal(ui.signal?.aborted, true);
  assert.match(dialog().textContent!, /已请求取消.*本机整理/su);
  assert.equal(field('讨论输入').value, unsent);
  assert.equal(button('采纳到草稿', dialog()).disabled, false);

  ui.change({ revision: 'new-write', draft: { ...draft, body: '另一标签页的工作稿', revision: 'draft-conflict' } });
  await refresh();
  assert.match(dialog().textContent!, /已更新，请关闭后重新整理/u);
  assert.doesNotMatch(dialog().textContent!, /交接登记|采纳到草稿/u);
  assert.equal(ui.commands.length, 0);
  await click('关闭预览', dialog());
  assert.equal(field('编辑 Markdown 草稿').value, '另一标签页的工作稿');
});

test('准备中的模型提炼随空间切换中止，旧回包不会打开另一空间的结果', async (t) => {
  const ui = setup(t, { messages: [note('month', month)], models: [model], holdAsk: true });
  await ui.render();
  await click('整理成草稿');
  await click('预览模型提炼', dialog());
  await click('确认发送', dialog());
  assert.equal(ui.signal?.aborted, false);
  await ui.render('other-p6');
  assert.equal(ui.signal?.aborted, true);
  await act(async () => ui.release());
  assert.equal(document.querySelector('dialog[open]'), null);
  assert.match(document.body.textContent!, /另一个空间/u);
  assert.doesNotMatch(document.body.textContent!, /采购月报|复用范围/u);
});
