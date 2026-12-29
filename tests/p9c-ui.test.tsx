import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import type { ReactNode } from 'react';
import type { PlannerView } from '../services/planner/types';
import type { SpaceView } from '../services/workspaces/types';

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
const { FeedbackDialog } = await import('../app/pages/wecom/FeedbackDialog');
const { HomeCalendarSection } = await import('../app/pages/home/HomeCalendarSection');
const { WorkspacePage } = await import('../app/pages/WorkspacePage');

function setup(t: TestContext, respond?: (url: URL) => Response) {
  const originalFetch = globalThis.fetch;
  const root = createRoot(document.getElementById('root')!);
  const writes: string[] = [];
  const requests: string[] = [];
  window.sessionStorage.clear();
  const clipboard = (write: (count: number) => Promise<void>) => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (value: string) => {
          writes.push(value);
          return write(writes.length);
        },
      },
    });
  };
  clipboard(async () => {});
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), window.location.href);
    requests.push(url.pathname);
    if (respond) return respond(url);
    throw Error('Unexpected request: ' + url.pathname);
  };
  t.after(async () => {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    Reflect.deleteProperty(navigator, 'clipboard');
  });
  return {
    writes,
    requests,
    clipboard,
    render: (node: ReactNode) => act(async () => root.render(node)),
  };
}

const modal = () => document.querySelector<HTMLDialogElement>('dialog.feedback-dialog[open]');
const source = () => modal()!.querySelector<HTMLTextAreaElement>('textarea[aria-describedby$="-length"]')!;
const editor = (label: string) => modal()!.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!;
function button(label: string, scope: ParentNode = modal() ?? document) {
  const found = [...scope.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === label);
  assert.ok(found, label);
  return found;
}
const click = (label: string, scope?: ParentNode) => act(async () => button(label, scope).click());
const escape = (options?: KeyboardEventInit, prevented = true) =>
  act(async () => {
    const event = new dom.window.KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
      ...options,
    });
    assert.equal(document.activeElement!.dispatchEvent(event), !prevented);
  });
const edit = (field: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });

test('群回复优先出现，两个稿件和首次打开的跟进安排各自保留编辑', async (t) => {
  const ui = setup(t);
  await ui.render(<FeedbackDialog onClose={() => {}} />);
  assert.equal(document.activeElement, source());
  assert.equal(button('生成群回复').disabled, true);
  await click('用虚构示例');
  assert.match(source().value, /^【虚构示例】.*采购月报/u);
  await click('生成群回复');
  assert.match(editor('群回复').value, /^【虚构示例】/u);
  assert.ok(modal()!.textContent!.includes('新增需求待评估'));
  assert.equal(modal()!.querySelector('input'), null);
  assert.equal(document.activeElement, editor('群回复'));

  const editedReply = '  【虚构示例】我先核对采购月报条件。\n补充后回群聊。  ';
  await edit(editor('群回复'), editedReply);
  await click('复制群回复');
  assert.deepEqual(ui.writes, [editedReply]);
  assert.match(modal()!.textContent!, /已复制群回复/u);
  await click('技术核对');
  await edit(editor('技术核对'), '【虚构示例】核对时间范围和筛选复用。');
  await click('复制技术核对');
  assert.deepEqual(ui.writes, [editedReply, '【虚构示例】核对时间范围和筛选复用。']);
  await click('安排跟进');
  const title = modal()!.querySelector<HTMLInputElement>('input[maxlength]')!;
  assert.match(title.value, /^【虚构示例】/u);
  await edit(title, '【虚构示例】跟进月报设置');
  await click('群回复');
  assert.equal(editor('群回复').value, editedReply);
  assert.ok(title.closest('[hidden]'));
  await click('技术核对');
  assert.equal(editor('技术核对').value, ui.writes[1]);
  await click('安排跟进');
  assert.equal(modal()!.querySelector('input[maxlength]'), title);
  assert.equal(title.value, '【虚构示例】跟进月报设置');
  assert.equal(title.closest('[hidden]'), null);
  assert.deepEqual(ui.requests, []);
  assert.equal(window.sessionStorage.length, 0);
});

test('切换后的剪贴板回执失效，拒绝或不可用时可选中文字和重试', async (t) => {
  const ui = setup(t);
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  ui.clipboard(async (count) => {
    if (count === 1) await pending;
    else if (count === 2) throw Error('clipboard denied');
  });
  await ui.render(<FeedbackDialog initialText="【虚构示例】同一门店的库存可配量对不上。" onClose={() => {}} />);
  await click('生成群回复');
  const first = editor('群回复').value;
  await click('复制群回复');
  assert.equal(button('复制群回复').disabled, true);
  await click('技术核对');
  await act(async () => finish());
  assert.doesNotMatch(modal()!.textContent!, /已复制/u);
  await click('复制技术核对');
  assert.match(modal()!.textContent!, /无法复制.*手动选择/u);
  await click('选择文字');
  assert.equal(editor('技术核对').selectionEnd, editor('技术核对').value.length);
  await click('复制技术核对');
  assert.match(modal()!.textContent!, /已复制技术核对/u);
  assert.deepEqual(ui.writes, [first, editor('技术核对').value, editor('技术核对').value]);
  await edit(editor('技术核对'), '   \n');
  assert.equal(button('复制技术核对').disabled, true);
  assert.doesNotMatch(modal()!.textContent!, /已复制技术核对/u);
  await edit(editor('技术核对'), '【虚构示例】仅供内部核对。');
  Reflect.deleteProperty(navigator, 'clipboard');
  await click('复制技术核对');
  assert.match(modal()!.textContent!, /无法复制/u);
  assert.equal(ui.writes.length, 3);
  assert.deepEqual(ui.requests, []);
});

test('关闭和更换反馈有明确确认，返回保留改稿，继续下一条彻底重置', async (t) => {
  const ui = setup(t);
  let closed = 0;
  await ui.render(<FeedbackDialog initialText="【虚构示例】库存页面偶发报错。" onClose={() => closed++} />);
  await click('生成群回复');
  await edit(editor('群回复'), '【虚构示例】我手改的回复。');
  await act(async () => {
    const cancel = new dom.window.Event('cancel', { cancelable: true });
    assert.equal(modal()!.dispatchEvent(cancel), false);
  });
  assert.equal(closed, 0);
  assert.equal(document.activeElement, button('继续处理'));
  await click('继续处理');
  assert.equal(editor('群回复').value, '【虚构示例】我手改的回复。');
  await click('修改原反馈');
  assert.match(modal()!.textContent!, /清除已经编辑/u);
  await click('放弃并修改原反馈');
  assert.match(source().value, /库存页面偶发报错/u);
  await edit(source(), '【虚构示例】采购月报的净销售额和对账明细对不上。');
  await click('生成群回复');
  assert.match(editor('群回复').value, /净销售额/u);
  assert.doesNotMatch(editor('群回复').value, /我手改的回复/u);
  await click('处理下一条');
  await click('放弃并处理下一条');
  assert.equal(source().value, '');
  assert.equal(editor('群回复'), null);
  assert.equal(button('生成群回复').disabled, true);
  await click('关闭');
  assert.equal(closed, 1);
});

test('超长原文完整留在输入框，缩到上限后可生成，粘贴的文字仍有离开保护', async (t) => {
  const ui = setup(t);
  await ui.render(<FeedbackDialog onClose={() => assert.fail('粘贴的原文需先确认放弃')} />);
  assert.equal(source().hasAttribute('maxlength'), false);
  const withinLimit = '我'.repeat(4000);
  const longText = withinLimit + '\n尾段仍在';
  await edit(source(), longText);
  assert.equal(source().value, longText);
  assert.equal(source().getAttribute('aria-invalid'), 'true');
  assert.equal(button('生成群回复').disabled, true);
  assert.match(modal()!.textContent!, /4005 \/ 4000 字，超过上限，请缩短后再生成/u);
  await act(async () => {
    source().form!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  });
  assert.equal(editor('群回复'), null);
  await edit(source(), withinLimit);
  assert.equal(source().hasAttribute('aria-invalid'), false);
  assert.equal(button('生成群回复').disabled, false);
  await click('生成群回复');
  assert.ok(editor('群回复').value);
  await click('关闭');
  assert.ok(button('继续处理'));
});

test('连续 Escape 由反馈窗口处理，跟进日期手改一直保留', async (t) => {
  const ui = setup(t);
  await ui.render(<FeedbackDialog onClose={() => assert.fail('手改的跟进需要确认')} />);
  await escape({ isComposing: true }, false);
  await click('用虚构示例');
  await click('生成群回复');
  await click('安排跟进');
  const today = button('今天');
  today.focus();
  await click('今天');
  const date = modal()!.querySelector<HTMLInputElement>('input[type="date"]')!;
  const editedDate = date.value;
  assert.ok(editedDate);
  await escape();
  assert.equal(document.activeElement, button('继续处理'));
  await escape({ repeat: true });
  assert.equal(document.activeElement, button('继续处理'));
  await escape();
  assert.equal(date.closest('[hidden]'), null);
  assert.equal(date.value, editedDate);
  await escape();
  assert.equal(document.activeElement, button('继续处理'));
  await escape();
  assert.equal(date.closest('[hidden]'), null);
  assert.equal(date.value, editedDate);
});

test('未编辑的内置虚构示例可以直接换条或关闭', async (t) => {
  const ui = setup(t);
  let closed = 0;
  await ui.render(<FeedbackDialog onClose={() => closed++} />);
  await click('用虚构示例');
  await click('生成群回复');
  await click('处理下一条');
  assert.equal(source().value, '');
  assert.equal(editor('群回复'), null);
  assert.doesNotMatch(modal()!.textContent!, /继续处理/u);
  await click('用虚构示例');
  await click('生成群回复');
  await escape();
  assert.equal(closed, 1);
});

test('今日工作首屏从空白打开，保留日历原导入入口和焦点', async (t) => {
  const ui = setup(t, (url) => {
    assert.equal(url.pathname, '/api/planner');
    return Response.json({
      from: url.searchParams.get('from')!,
      to: url.searchParams.get('to')!,
      today: '2026-12-29',
      revision: 'planner',
      weeklyRevision: 'week',
      items: [],
      unscheduled: [],
      overdue: [],
      stats: { todayOpen: 0, todayMeetings: 0, weekDone: 0 },
    } satisfies PlannerView);
  });
  const render = (accessDenied = false) =>
    ui.render(
      <HomeCalendarSection
        today={{ dateKey: '2026-12-29', currentWeek: '2026-W53', sources: {}, buckets: {} }}
        todayError=""
        lastRefreshedAt={null}
        sourceErrors={[]}
        actions={null}
        accessDenied={accessDenied}
      />,
    );
  await render();
  const entry = button('企微反馈', document.querySelector('.home-focus-hero')!);
  entry.focus();
  await act(async () => entry.click());
  assert.ok(modal());
  assert.equal(source().value, '');
  assert.equal(document.activeElement, source());
  await click('关闭');
  assert.equal(document.activeElement, entry);
  await act(async () => entry.click());
  await click('用虚构示例');
  await render(true);
  assert.equal(modal(), null);
  assert.equal(entry.disabled, true);
  await render();
  await act(async () => entry.click());
  assert.equal(source().value, '');
  await click('关闭');
  assert.ok(button('企微导入'));
  assert.ok(ui.requests.every((request) => request === '/api/planner'));
});

test('工作空间只带当前输入，群反馈用本机规则，撤权恢复及换空间不沿用窗口内容', async (t) => {
  const workspace: SpaceView = {
    id: 'p9c-first',
    title: '虚构工作空间',
    revision: 'space',
    updatedAt: '2026-12-29T05:00:00Z',
    calls: 0,
    limit: null,
    messages: [{ role: 'user', id: 'history', text: '历史群反馈', at: '2026-12-29T05:00:00Z', localMode: 'feedback' }],
    draft: { body: '工作手稿文本', questions: '', cursor: 0, revision: 'draft' },
    sources: [{ ref: { kind: 'raw', id: 'sample' }, title: '已有资料', excerpt: '资料原文', sendable: true }],
  };
  const ui = setup(t, (url) => {
    if (url.pathname === '/api/workspaces/models') {
      return Response.json({ options: [{ endpoint: 'primary', tier: 'light', label: '测试', model: 'test-only' }] });
    }
    if (url.pathname === '/api/workspaces/p9c-first') return Response.json(workspace);
    assert.equal(url.pathname, '/api/workspaces/p9c-second');
    return Response.json({ ...workspace, id: 'p9c-second', sources: [], messages: [] });
  });
  const render = (spaceId = 'p9c-first') =>
    ui.render(<WorkspacePage spaceId={spaceId} onOpen={() => {}} onNew={() => {}} onSettings={() => {}} />);
  const chooseFeedback = () =>
    act(async () => {
      const select = document.querySelector<HTMLSelectElement>('.p3-task-bar select')!;
      select.value = 'feedback';
      select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
  const composer = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="讨论输入"]')!;
  await render();
  await chooseFeedback();
  await click('处理群反馈');
  assert.equal(source().value, '');
  await click('关闭');
  const input = '【虚构示例】库存可配量有差异。\n原群链接：https://example.invalid/private';
  await edit(composer(), input);
  await click('处理群反馈');
  assert.equal(source().value, input);
  await click('生成群回复');
  assert.doesNotMatch(editor('群回复').value, /example\.invalid|历史群反馈|工作手稿文本|资料原文/u);
  await click('关闭');
  assert.equal(composer().value, input);

  await click('处理群反馈');
  await edit(source(), '【虚构示例】仅在窗口里的反馈。');
  workspace.blocked = true;
  await act(async () => window.dispatchEvent(new dom.window.Event('focus')));
  assert.equal(modal(), null);
  workspace.blocked = false;
  await act(async () => window.dispatchEvent(new dom.window.Event('focus')));
  assert.equal(modal(), null);
  await click('处理群反馈');
  assert.equal(source().value, input);
  await render('p9c-second');
  assert.equal(modal(), null);
  await chooseFeedback();
  await click('处理群反馈');
  assert.equal(source().value, '');
  assert.deepEqual(
    new Set(ui.requests),
    new Set(['/api/workspaces/models', '/api/workspaces/p9c-first', '/api/workspaces/p9c-second']),
  );
});
