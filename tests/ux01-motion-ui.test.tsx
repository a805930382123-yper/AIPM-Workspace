import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import type { LearningMapView } from '../services/wiki/learning-map';

const { window } = new JSDOM('<div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
const document = window.document;
for (const [name, value] of Object.entries({
  window,
  document,
  navigator: window.navigator,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
window.scrollTo = () => {};
window.HTMLElement.prototype.scrollIntoView = () => {};
const { act, useState, createRef } = await import('react');
const { createRoot } = await import('react-dom/client');
const {
  SlidingTabs,
  BlurSwap,
  AnimatedNumber,
  SmoothCollapse,
  MotionDialog,
  MotionDrawer,
  useToast,
  ToastProvider,
  FloatingToastViewport,
  isMotionDisabled,
} = await import('../app/motion');
const { App } = await import('../app/App');
function query<T extends HTMLElement = HTMLElement>(selector: string) {
  const el = document.querySelector<T>(selector);
  assert.ok(el, selector);
  return el;
}
const click = (el: HTMLElement) =>
  act(async () => {
    el.focus();
    el.click();
  });
const key = (el: HTMLElement, value: string) =>
  act(async () => {
    el.dispatchEvent(new window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
  });

test('降级时切换标签立即替换内容、数值与折叠区，方向键与首尾键同步焦点', async (t) => {
  const root = createRoot(query('#root'));
  t.after(() => act(async () => root.unmount()));
  assert.equal(isMotionDisabled(), true);
  function View() {
    const [value, setValue] = useState('甲');
    return (
      <>
        <SlidingTabs
          label="目录"
          tabs={['甲', '乙', '丙'].map((id) => ({ id, label: id }))}
          value={value}
          onChange={setValue}
        />
        <article>
          <BlurSwap swapKey={value}>{value}</BlurSwap>
          <AnimatedNumber value={value === '甲' ? 11 : 22} />
          <SmoothCollapse open={value === '甲'}>详情</SmoothCollapse>
        </article>
      </>
    );
  }
  await act(async () => root.render(<View />));
  assert.equal(query('article').textContent, '甲11详情');
  const tabs = document.querySelectorAll<HTMLButtonElement>('[role=tab]');
  await click(tabs[1]);
  assert.equal(query('article').textContent, '乙22');
  for (const [pressed, expected] of [
    ['End', 2],
    ['ArrowRight', 0],
    ['ArrowLeft', 2],
    ['Home', 0],
  ] as const) {
    await key(query('[aria-selected=true]'), pressed);
    assert.equal(document.activeElement, tabs[expected]);
    assert.equal(query('[aria-selected=true]'), tabs[expected]);
  }
});

test('弹窗及抽屉透传名称、ref 和关闭事件', async (t) => {
  const root = createRoot(query('#root'));
  t.after(() => act(async () => root.unmount()));
  for (const Panel of [MotionDialog, MotionDrawer]) {
    const ref = createRef<HTMLElement>();
    let closed = false;
    await act(async () =>
      root.render(
        <Panel
          ref={ref}
          aria-label="来源"
          aria-modal="true"
          onKeyDown={(e) => {
            if (e.key === 'Escape') closed = true;
          }}
        />,
      ),
    );
    assert.equal(ref.current, query('[role=dialog][aria-label="来源"][aria-modal=true]'));
    await key(ref.current!, 'Escape');
    assert.equal(closed, true);
  }
});

test('悬浮通知可执行操作或单独关闭', async (t) => {
  const root = createRoot(query('#root'));
  t.after(() => act(async () => root.unmount()));
  let actions = 0;
  function Trigger() {
    const show = useToast();
    return (
      <button
        id="trigger"
        onClick={() =>
          show({ message: '已保存', tone: 'success', action: { label: '查看', onClick: () => actions++ } })
        }
      >
        保存
      </button>
    );
  }
  await act(async () =>
    root.render(
      <ToastProvider>
        <Trigger />
        <FloatingToastViewport />
      </ToastProvider>,
    ),
  );
  await click(query('#trigger'));
  assert.match(query('[role=status][aria-live=polite]').textContent!, /已保存查看/);
  await click(query('.floating-toast button'));
  assert.equal(actions, 1);
  assert.equal(document.querySelector('.floating-toast'), null);
  await click(query('#trigger'));
  await click(query('[aria-label="关闭通知"]'));
  assert.equal(actions, 1);
  assert.equal(document.querySelector('.floating-toast'), null);
});

test('壳层导航保持唯一空胶囊，快速捕获保留键盘、回执与回焦', async (t) => {
  const root = createRoot(query('#root'));
  t.after(() => act(async () => root.unmount()));
  window.history.replaceState({ appPage: 'raw' }, '');
  let refreshFails = false;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path === '/api/raw' && init?.method === 'POST')
      return Response.json({ id: 'captured', title: '现场速记', sourceType: 'note', sourceName: '测试', tags: [] });
    if (refreshFails && path === '/api/raw?summary=true') return new Response(null, { status: 503 });
    if (path === '/api/meeting-catalog') return Response.json({ types: [], tags: [] });
    if (path === '/api/wiki-learning-map')
      return Response.json({
        revision: 0,
        steps: [],
        summary: { completedSteps: 0, totalSteps: 4, learnedCount: 0, totalVisibleCount: 0 },
        resumeTarget: null,
        stockoutTarget: null,
      } satisfies LearningMapView);
    return Response.json({ items: [] });
  });
  await act(async () => root.render(<App />));
  function active(title: string) {
    assert.equal(document.querySelectorAll('.nav-item-pill').length, 1);
    const indicator = query('.nav-item.active .nav-item-pill[aria-hidden=true]');
    assert.equal(indicator.textContent, '');
    assert.equal(indicator.parentElement?.textContent, title);
    assert.ok(query('.breadcrumb').textContent?.endsWith(title));
  }
  active('Wiki资料库');
  assert.equal(query('#wiki-tab-raw').getAttribute('aria-selected'), 'true');
  const meeting = [...document.querySelectorAll<HTMLButtonElement>('.nav-item')].find(
    (b) => b.textContent === '会议档案',
  )!;
  await click(meeting);
  active('会议档案');
  assert.equal(query('.workspace-route h1').textContent, '会议档案');
  const trigger = query('.topbar-capture-btn');
  for (const partial of [false, true]) {
    await click(trigger);
    await key(query('#quick-capture-tab-note'), 'End');
    assert.equal(document.activeElement, query('#quick-capture-tab-url'));
    await key(query('#quick-capture-tab-url'), 'Home');
    const note = query<HTMLTextAreaElement>('[aria-label="速记内容"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(note, '现场速记');
      note.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    refreshFails = partial;
    await click(query('.quick-capture-dialog button[type=submit]'));
    assert.equal(query('.quick-capture-result h3').textContent, '已保存到 Raw');
    assert.equal(query('.floating-toast').dataset.tone, partial ? 'default' : 'success');
    if (partial) assert.match(query('.floating-toast').textContent!, /列表未能刷新/);
    await key(query('.quick-capture-dialog'), 'Escape');
    assert.equal(document.activeElement, trigger);
  }
});
