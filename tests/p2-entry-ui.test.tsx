import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import { todaySources, type TodayResponse } from '../services/home/today-model';
import type { PlannerItem, PlannerView } from '../services/planner/types';
import type { NewsEdition, NewsItem, NewsSection } from '../services/news/types';

const first = 'f5a4b840-0290-44f2-a03f-6029516cfac3';
const second = '82fd4b59-90b8-4da5-88c8-ee14798350fe';
const now = '2026-12-28';
const updatedAt = `${now}T09:00:00+08:00`;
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
test.after(() => dom.window.close());

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { HomeSpaceSection } = await import('../app/pages/home/HomeSpaceSection');
const { SpaceSourceActions } = await import('../app/components/SpaceSourceActions');
const { HomeCalendarSection } = await import('../app/pages/home/HomeCalendarSection');
const { NewsPage } = await import('../app/pages/NewsPage');

function setup(t: TestContext, handle: (path: string, init?: RequestInit) => Response) {
  const original = globalThis.fetch;
  const requests: string[] = [];
  const opened: string[] = [];
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    requests.push(`${init?.method ?? 'GET'} ${path}`);
    if (path === '/api/weekly-plans/session') return Response.json({ writeToken: 'test-only' });
    return handle(path, init);
  };
  const root = createRoot(document.querySelector('#root')!);
  t.after(async () => {
    await act(async () => root.unmount());
    globalThis.fetch = original;
  });
  return {
    requests,
    opened,
    open: (id: string) => opened.push(id),
    render: (node: React.ReactNode) => act(async () => root.render(node)),
  };
}

const click = (label: string, scope: ParentNode = document) =>
  act(async () => {
    const match = [...scope.querySelectorAll('button')].find(
      (button) => (button.getAttribute('aria-label') ?? button.textContent?.trim()) === label,
    );
    assert.ok(match, label);
    match.click();
  });

test('首页只读取最近工作，一句话提交保留原话，受限标题不出现在直达链接', async (t) => {
  const ui = setup(t, (path, init) => {
    assert.equal(path, '/api/workspaces');
    if (!init?.method)
      return Response.json({
        items: [
          { id: first, title: '上周采购工作', updatedAt },
          { id: second, title: '不可显示的旧标题', updatedAt, blocked: true },
        ],
        warnings: [],
      });
    const { idea, operationId } = JSON.parse(String(init.body));
    assert.equal(idea, '  试试供应商评分  ');
    assert.match(operationId, /^[\da-f-]{36}$/);
    return Response.json({ id: second });
  });
  await ui.render(<HomeSpaceSection onOpen={ui.open} />);
  assert.deepEqual(ui.requests, ['GET /api/workspaces']);
  const links = [...document.querySelectorAll('a')];
  assert.equal(
    links.find((link) => link.textContent?.includes('上周采购工作'))?.getAttribute('href'),
    `/?space=${first}`,
  );
  assert.doesNotMatch(document.body.textContent ?? '', /不可显示的旧标题/);
  await act(async () => links[0].click());
  assert.deepEqual(ui.opened, [first]);
  assert.deepEqual(ui.requests, ['GET /api/workspaces']);
  const field = document.querySelector<HTMLInputElement>('input[aria-label="写下一句话"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(
      field,
      '  试试供应商评分  ',
    );
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    field.form!.requestSubmit();
    field.form!.requestSubmit();
  });
  assert.deepEqual(ui.requests, ['GET /api/workspaces', 'GET /api/weekly-plans/session', 'POST /api/workspaces']);
  assert.deepEqual(ui.opened, [first, second]);
});

test('加入已有空间按确认时的修订提交稳定资料引用', async (t) => {
  const ref = { kind: 'news', section: 'ai', id: 'previous-issue-item', date: '2026-12-20' } as const;
  const ui = setup(t, (path, init) => {
    if (path === '/api/workspaces')
      return Response.json({
        items: [
          { id: first, title: '草稿一', updatedAt },
          { id: second, title: '已失效标题', updatedAt, blocked: true },
        ],
        warnings: [],
      });
    if (path === `/api/workspaces/${first}`) return Response.json({ id: first, revision: 'current' });
    assert.equal(path, `/api/workspaces/${first}/commands`);
    const request = JSON.parse(String(init?.body));
    assert.equal(request.revision, 'current');
    assert.deepEqual(request.command, { type: 'attach', ref });
    return Response.json({ id: first });
  });
  await ui.render(<SpaceSourceActions source={ref} onOpen={ui.open} />);
  assert.deepEqual(ui.requests, []);
  await click('加入已有空间');
  assert.deepEqual(ui.requests, ['GET /api/workspaces']);
  assert.doesNotMatch(document.body.textContent ?? '', /已失效标题/);
  const select = document.querySelector<HTMLSelectElement>('select')!;
  await act(async () => {
    select.value = first;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await click('加入并打开');
  assert.deepEqual(ui.requests, [
    'GET /api/workspaces',
    `GET /api/workspaces/${first}`,
    'GET /api/weekly-plans/session',
    `POST /api/workspaces/${first}/commands`,
  ]);
  assert.deepEqual(ui.opened, [first]);
});

test('今日重点打开个人事项和周任务，周任务按原任务 ID 返回已有空间', async (t) => {
  const today = {
    dateKey: now,
    currentWeek: '2026-W53',
    sources: Object.fromEntries(todaySources.map((key) => [key, { status: 'ok' }])),
    buckets: {},
  } satisfies TodayResponse;
  const local: PlannerItem = {
    id: 'local-id',
    title: '本机安排',
    date: now,
    source: 'local',
    kind: 'task',
    time: null,
    done: false,
    completedAt: null,
  };
  const weekly: PlannerItem = {
    ...local,
    id: 'weekly:task-id',
    title: '周计划安排',
    source: 'weekly',
    scheduledWeek: '2026-W53',
  };
  const refs: unknown[] = [];
  const ui = setup(t, (path, init) => {
    if (path.startsWith('/api/planner?')) {
      const params = new URL(path, window.location.href).searchParams;
      return Response.json({
        from: params.get('from')!,
        to: params.get('to')!,
        today: now,
        revision: 'once',
        weeklyRevision: 'week',
        items: [local, weekly],
        overdue: [],
        unscheduled: [],
        stats: { todayOpen: 2, todayMeetings: 0, weekDone: 0 },
      } satisfies PlannerView);
    }
    assert.equal(path, '/api/workspaces');
    const payload = JSON.parse(String(init?.body));
    refs.push(payload.ref);
    return Response.json({ id: payload.ref.kind === 'local' ? first : second });
  });
  await ui.render(
    <HomeCalendarSection
      today={today}
      todayError=""
      lastRefreshedAt={null}
      sourceErrors={[]}
      actions={null}
      onOpenSpace={ui.open}
    />,
  );
  assert.equal(
    ui.requests.some((request) => request.startsWith('POST')),
    false,
  );
  await click('进入「本机安排」');
  await click('进入「周计划安排」');
  await click('进入「周计划安排」');
  assert.deepEqual(refs, [
    { kind: 'local', id: 'local-id' },
    { kind: 'weekly', id: 'task-id' },
    { kind: 'weekly', id: 'task-id' },
  ]);
  assert.deepEqual(ui.opened, [first, second, second]);
});

test('近期精选和 AI 历史回退从实际收录期次打开工作空间', async (t) => {
  const fmcgDate = '2026-12-23';
  const aiDate = '2026-12-24';
  const story: NewsItem = {
    id: 'report',
    sourceId: 'research',
    sourceName: '研究来源',
    publishedAt: '2026-12-19',
    fetchedAt: updatedAt,
    url: 'https://example.com/report',
    title: '近期研报',
    excerpt: '示例',
    evidenceKind: 'source_summary',
  };
  const aiItem: NewsItem = { ...story, id: 'ai-item', title: '回退资讯', sourceId: 'aihot', sourceName: 'AIHOT' };
  const section: NewsSection = { status: 'source_only', attempt: 1, startedAt: updatedAt, sources: [], items: [] };
  const edition: NewsEdition = {
    schemaVersion: 1,
    date: now,
    updatedAt,
    sections: {
      ai: { ...section, status: 'failed' },
      fmcg: { ...section, contentVersion: 'research-v1' },
    },
  };
  const refs: unknown[] = [];
  const ui = setup(t, (path, init) => {
    if (path === '/api/news/today')
      return Response.json({
        date: now,
        edition,
        aiEnabled: false,
        recentFmcg: [{ date: fmcgDate, item: story }],
        fallbacks: { ai: { date: aiDate, section: { ...section, sourceItems: [aiItem] } } },
      });
    if (path === '/api/news/history' || path.endsWith('/saved-raws')) return Response.json({ items: [], errors: [] });
    assert.equal(path, '/api/workspaces');
    refs.push(JSON.parse(String(init?.body)).ref);
    return Response.json({ id: first });
  });
  await ui.render(<NewsPage onOpenSpace={ui.open} />);
  assert.equal(
    ui.requests.some((request) => request.includes('/api/workspaces')),
    false,
  );
  const card = (id: string) => document.querySelector(`article:has(a[href="https://example.com/${id}"])`);
  await click('打开工作空间', card('report')!);
  await click('AI 前沿 (1)');
  const fallbackCard = document.querySelector('.news-article');
  assert.match(fallbackCard?.textContent ?? '', /回退资讯/);
  await click('打开工作空间', fallbackCard!);
  assert.deepEqual(refs, [
    { kind: 'news', id: 'report', section: 'fmcg', date: fmcgDate },
    { kind: 'news', id: 'ai-item', section: 'ai', date: aiDate },
  ]);
});
