import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import type { SearchHit } from '../app/api/search.ts';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
const { window } = dom;
for (const [key, value] of Object.entries({
  window,
  document: window.document,
  history: window.history,
  location: window.location,
  navigator: window.navigator,
  HTMLElement: window.HTMLElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLTextAreaElement: window.HTMLTextAreaElement,
  KeyboardEvent: window.KeyboardEvent,
  CustomEvent: window.CustomEvent,
  Event: window.Event,
  Node: window.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { InspectorDrawer, inspectSource, openWorkspaceSearch } = await import('../app/components/InspectorDrawer.tsx');
const { App } = await import('../app/App.tsx');

test.after(() => dom.window.close());

const hits: SearchHit[] = [
  { kind: 'raw', id: 'raw-one', title: '示例原文' },
  { kind: 'wiki', id: 'wiki-one', title: '示例知识' },
  { kind: 'work', id: 'work-one', title: '示例事项' },
  { kind: 'blueprint', id: 'blueprint-one', title: '示例构想' },
  { kind: 'week', id: '2026-W51', title: '2026-W51' },
  { kind: 'meeting', id: 'meeting-one', title: '示例会议' },
  { kind: 'prompt', id: 'prompt-one', title: '示例模板' },
];
function el<T extends HTMLElement = HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector);
  assert(node, selector);
  return node;
}
function button(label: string) {
  const node = [...document.querySelectorAll<HTMLButtonElement>('.source-inspector button')].find(
    (b) => b.textContent?.trim() === label,
  );
  assert(node, label);
  return node;
}
const click = (node: HTMLElement) =>
  act(async () => {
    node.focus();
    node.click();
  });
const type = (text: string) =>
  act(async () => {
    const input = el<HTMLInputElement>('[aria-label="搜索工作区"]');
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
const key = (key: string, ctrlKey = false) =>
  act(async () => {
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key, ctrlKey, cancelable: true }));
  });
async function mount(t: TestContext, content: React.ReactNode) {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState({}, '', '/');
  const root = createRoot(el('#root'));
  await act(async () => root.render(content));
  t.after(async () => act(async () => root.unmount()));
}
const dialogText = () => el('.source-inspector').textContent ?? '';

test('quick search shows the four list states exclusively, counts categories and can reset', async (t) => {
  let reply!: (value: Response) => void;
  t.mock.method(
    globalThis,
    'fetch',
    () =>
      new Promise<Response>((resolve) => {
        reply = resolve;
      }),
  );
  await mount(t, <InspectorDrawer />);
  await key('k', true);
  assert.match(dialogText(), /正在读取工作区索引/);
  assert.doesNotMatch(dialogText(), /没有|重试/);
  await act(async () => reply(Response.json({ error: { message: '底层错误哨兵' } }, { status: 500 })));
  assert.match(dialogText(), /无法读取搜索结果/);
  assert.doesNotMatch(dialogText(), /底层错误哨兵|没有|正在读取/);
  await click(button('重试'));
  await act(async () => reply(Response.json([])));
  assert.match(dialogText(), /当前工作区还没有可搜索的内容/);
  assert.doesNotMatch(dialogText(), /没有匹配|重试|正在读取/);
  await key('Escape');
  await key('k', true);
  await act(async () => reply(Response.json(hits)));
  const filters = [...el('[role=group][aria-label="按类型筛选"]').querySelectorAll('button')];
  assert.equal(filters.length, 8);
  assert.equal(filters[0].textContent, '全部（7）');
  for (const filter of filters.slice(1)) assert.match(filter.textContent!, /（1）$/u);
  await type('示例知识');
  await click(button('Raw（0）'));
  assert.match(dialogText(), /没有匹配的搜索结果/);
  await click(button('查看全部分类（1）'));
  assert(button('Wiki · 示例知识'));
  await type('搜不到');
  await click(button('清空搜索词'));
  assert(button('周计划 · 2026-W51'));
  assert([...document.querySelectorAll('.source-inspector button')].every((b) => b.getAttribute('type') === 'button'));
});

test('preview keeps filters, discards revoked titles and only closes after accepted navigation', async (t) => {
  let complete!: (response: Response) => void;
  let accept = false;
  let summaries = 0;
  const navigate = t.mock.fn(() => accept);
  t.mock.method(globalThis, 'fetch', (url: string) => {
    if (url.endsWith('/search-summary')) {
      summaries++;
      return Promise.resolve(Response.json(hits));
    }
    return new Promise<Response>((resolve) => {
      complete = resolve;
    });
  });
  await mount(
    t,
    <>
      <main className="main">
        <textarea defaultValue="正在编辑" />
        <button id="launch">快搜</button>
      </main>
      <InspectorDrawer onNavigate={navigate} />
    </>,
  );
  const trigger = el('#launch');
  const editor = el<HTMLTextAreaElement>('textarea');
  trigger.focus();
  await act(async () => openWorkspaceSearch(trigger));
  await type('示例');
  await click(button('Wiki（1）'));
  await click(button('Wiki · 示例知识'));
  assert.equal(document.activeElement, button('返回搜索结果'));
  assert.equal(button('直达所在页面').disabled, true);
  await act(async () => complete(Response.json({ title: '示例知识', body: '短暂预览哨兵' })));
  assert.match(dialogText(), /短暂预览哨兵/);
  assert.equal(window.localStorage.length + window.sessionStorage.length, 0);
  await click(button('直达所在页面'));
  assert.equal(navigate.mock.callCount(), 1);
  assert.match(dialogText(), /短暂预览哨兵/);
  assert.equal(editor.value, '正在编辑');
  await key('k', true);
  const input = el<HTMLInputElement>('[aria-label="搜索工作区"]');
  assert.equal(input.value, '示例');
  assert.equal(input.selectionEnd, input.value.length);
  assert.equal(button('Wiki（1）').getAttribute('aria-pressed'), 'true');
  assert.equal(summaries, 1);
  await click(button('Wiki · 示例知识'));
  await act(async () => complete(Response.json({}, { status: 403 })));
  assert.match(dialogText(), /来源已受限/);
  assert(!document.querySelector('.source-inspector pre'));
  await click(button('返回搜索结果'));
  assert.doesNotMatch(dialogText(), /示例知识/);
  await key('Escape');
  assert.equal(document.activeElement, trigger);

  editor.focus();
  await act(async () => {
    inspectSource({ kind: 'raw', id: hits[0].id }, trigger);
  });
  await act(async () => complete(Response.json({ title: '示例原文', body: '正文' })));
  await key('k', true);
  assert.equal(summaries, 2);
  assert.equal(el<HTMLInputElement>('[aria-label="搜索工作区"]').value, '');
  await click(button('Raw · 示例原文'));
  await act(async () => complete(Response.json({ title: '示例原文', body: '正文' })));
  accept = true;
  await click(button('直达所在页面'));
  assert(!document.querySelector('.source-inspector'));
  assert.notEqual(document.activeElement, editor);
});

test('the visible App entry directs to the selected week and clears its query on exit', async (t) => {
  const week = '2026-W51';
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/search-summary')) return Response.json(hits);
    if (url.endsWith('/inspect-week/' + week)) return Response.json({ weekKey: week, goal: '', tasks: [] });
    if (url.includes('/weekly-plans/'))
      return Response.json({
        weekKey: week,
        currentWeek: week,
        revision: 'r',
        goal: '',
        availableDays: 5,
        tasks: [],
        overdueTasks: [],
        departures: [],
        warnings: [],
        summary: { total: 0 },
        blueprints: [],
        workItems: [],
        errors: [],
      });
    if (url === '/api/stats') return Response.json({ recentChanges: [], rawCount: 0, wikiCount: 0 });
    if (url.startsWith('/api/raw?')) return Response.json({ items: [] });
    if (url === '/api/home/recent') return Response.json({ items: [] });
    return Response.json({}, { status: 404 });
  });
  await mount(t, <App />);
  const topbar = el<HTMLButtonElement>('.topbar-search-btn[aria-label="打开快搜"]');
  assert(!topbar.textContent?.includes('搜索工作区'));
  await click(topbar);
  await click(button('周计划 · ' + week));
  await click(button('直达所在页面'));
  assert.equal(new URLSearchParams(window.location.search).get('week'), week);
  const home = [...document.querySelectorAll<HTMLElement>('.nav-item')].find(
    (b) => b.textContent?.trim() === '今日工作',
  );
  assert(home);
  await click(home);
  assert.equal(new URLSearchParams(window.location.search).get('week'), null);
});
