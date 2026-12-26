import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import { todaySources, type TodayResponse } from '../services/home/today-model.ts';
import type { PlannerView } from '../services/planner/types.ts';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
for (const [name, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  Event: dom.window.Event,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
test.after(() => dom.window.close());

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { HomePage } = await import('../app/pages/HomePage.tsx');
const { calendarPeriod, shiftCalendarDate } = await import('../app/pages/home/calendarProjection.ts');

const dateKey = '2026-12-31';
const currentWeek = '2026-W53';
const updatedAt = '2026-12-30T00:00:00Z';
const follow = { id: 'shared-id', title: '合成今日跟进', followUpOn: dateKey, updatedAt, status: 'waiting' };
const task = { id: follow.id, title: '合成本周任务', scheduledWeek: currentWeek, updatedAt };
const late = { ...follow, id: 'late', title: '合成逾期跟进', followUpOn: '2026-12-29' };
const today = {
  dateKey,
  currentWeek,
  sources: Object.fromEntries(todaySources.map((source) => [source, { status: 'ok' }])),
  buckets: {
    'work-items': [follow, late],
    'weekly-plan': [task],
    reminders: [
      { kind: 'work_item', item: follow, reason: 'due_follow_up', unread: true },
      { kind: 'work_item', item: follow, reason: 'due_follow_up', unread: true },
    ],
  },
} satisfies TodayResponse;
const orphan = {
  id: 'stale',
  title: '合成独立久未推进提醒',
  updatedAt,
  status: 'waiting',
};

const stats = {
  rawCount: 0,
  wikiCount: 0,
  thisWeekNewCount: 0,
  pendingConfirmationCount: 0,
  openAuditCount: 0,
  promptCount: 0,
  weekStartsOn: '',
};

function setup(
  t: TestContext,
  response: (url: string, init?: RequestInit) => Response | Promise<Response>,
  news = false,
  plannerTasks: PlannerView['unscheduled'] = [],
) {
  const original = globalThis.fetch;
  const paths: Array<{ url: string; method: string; signal?: AbortSignal | null }> = [];
  const noop = () => {};
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    paths.push({ url, method: init?.method ?? 'GET', signal: init?.signal });
    if (url === '/api/wiki?summary=true&limit=4') return Response.json({ items: [] });
    if (url.startsWith('/api/planner?')) {
      const params = new URL(url, dom.window.location.href).searchParams;
      return Response.json({
        from: params.get('from')!,
        to: params.get('to')!,
        today: dateKey,
        revision: 'planner-test',
        weeklyRevision: 'weekly-test',
        items: [],
        overdue: [],
        unscheduled: plannerTasks,
        stats: { todayOpen: 0, todayMeetings: 0, weekDone: 0 },
      } satisfies PlannerView);
    }
    return response(url, init);
  };
  const root = createRoot(document.getElementById('root')!);
  t.after(async () => {
    await act(async () => root.unmount());
    globalThis.fetch = original;
  });
  return {
    paths,
    render: () =>
      act(async () =>
        root.render(
          createElement(HomePage, {
            stats,
            items: [],
            onOpenRaw: noop,
            onOpenWiki: noop,
            onOpenPrompt: noop,
            onImport: noop,
            onCreateWiki: noop,
            onCreatePrompt: noop,
            onGeneratePrompt: noop,
            onLint: noop,
            onOpenNews: news ? noop : undefined,
          }),
        ),
      ),
  };
}

function button(name: string, parent: ParentNode = document) {
  const result = [...parent.querySelectorAll('button')].find(
    (item) => item.getAttribute('aria-label') === name || item.textContent?.trim() === name,
  );
  assert.ok(result, name);
  return result;
}
const click = (name: string, parent?: ParentNode) => act(async () => button(name, parent).click());
const calendar = () => document.querySelector<HTMLElement>('.home-focus-calendar')!;
const dateInput = () => calendar().querySelector<HTMLInputElement>('input[type=date]')!;
const cell = (date: string) => calendar().querySelector<HTMLElement>('.home-focus-week [data-date="' + date + '"]')!;
const body = () => document.body.textContent!;

test('日历保留跟进日期与提醒去重，切换视图保留跨年周的落点', async (t) => {
  const { paths, render } = setup(t, () => Response.json(today), false, [
    { id: 'weekly:' + task.id, title: task.title, scheduledWeek: task.scheduledWeek },
  ]);
  await render();
  assert.equal(dateInput().value, dateKey);
  assert.deepEqual(
    [...calendar().querySelectorAll('.home-focus-week [data-date]')].map((item) => item.getAttribute('data-date')),
    ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'],
  );
  assert.equal(cell(dateKey).querySelectorAll('li').length, 1);
  assert.match(cell(dateKey).textContent!, /合成今日跟进/);
  assert.match(cell(dateKey).textContent!, /未读提醒/);
  assert.match(cell('2026-12-29').textContent!, /已逾期/);
  assert.match(cell('2027-01-01').textContent!, /添加/);
  assert.doesNotMatch(calendar().querySelector('.home-focus-week')!.textContent!, /合成本周任务/);
  assert.match(document.querySelector('.home-focus-unscheduled')!.textContent!, /本周未排日.*合成本周任务2026-W53/);
  const [pending, follows, tasks] = [...document.querySelectorAll('.home-focus-metrics dd')];
  assert.deepEqual(
    [pending, follows, tasks].map((item) => item.textContent),
    ['0', '0', '0'],
  );

  await act(async () => cell('2026-12-29').querySelector('button')!.click());
  await click('月', calendar());
  assert.equal(dateInput().value, '2026-12-29');
  assert.match(calendar().querySelector('.home-focus-day')!.textContent!, /合成逾期跟进/);
  await click('日', calendar());
  assert.equal(dateInput().value, '2026-12-29');
  await click('下一期', calendar());
  assert.equal(dateInput().value, '2026-12-30');
  assert.match(calendar().querySelector('.home-focus-day')!.textContent!, /暂无可见的跟进/);
  await click('今天', calendar());
  assert.equal(dateInput().value, dateKey);
  assert.equal(paths.filter(({ url }) => url === '/api/home/today').length, 1);
  assert.ok(paths.every(({ method }) => method === 'GET'));
});

test('分来源失败显示不可用，迟到的单源响应补齐已选视图，其他来源保持独立', async (t) => {
  let resolveSource!: (response: Response) => void;
  const fixture: TodayResponse = {
    ...today,
    sources: {
      ...today.sources,
      'work-items': { status: 'error', message: '合成跟进读取失败' },
      verifications: { status: 'error', message: '合成验证读取失败' },
    },
    buckets: {
      ...today.buckets,
      reminders: [...today.buckets.reminders, { kind: 'work_item', item: orphan, reason: 'stale_item', unread: true }],
    },
  };
  const { paths, render } = setup(t, (url) =>
    url === '/api/home/today?source=work-items'
      ? new Promise((resolve) => {
          resolveSource = resolve;
        })
      : Response.json(fixture),
  );
  await render();
  assert.match(cell(dateKey).textContent!, /跟进来源不可用/);
  assert.doesNotMatch(body(), /合成今日跟进/);
  assert.match(document.getElementById('home-actions')!.textContent!, /合成独立久未推进提醒/);
  const failedNames = [...document.querySelectorAll('.home-source-error')].map((error) => error.textContent);
  assert.ok(failedNames.some((value) => value?.includes('合成跟进读取失败')));
  assert.ok(failedNames.some((value) => value?.includes('合成验证读取失败')));
  await act(async () => document.querySelector<HTMLElement>('.home-source-error button')!.click());
  await click('月', calendar());
  await click('下一期', calendar());
  assert.equal(dateInput().value, '2027-01-31');
  await act(async () => resolveSource(Response.json(today)));
  assert.equal(dateInput().value, '2027-01-31');
  assert.match(calendar().querySelector('.home-focus-day')!.textContent!, /暂无安排/);
  await click('今天', calendar());
  assert.match(calendar().querySelector('.home-focus-day')!.textContent!, /合成今日跟进/);
  assert.deepEqual(
    paths.filter(({ url }) => url.startsWith('/api/home/today')).map(({ url }) => url),
    ['/api/home/today', '/api/home/today?source=work-items'],
  );
  assert.equal(document.querySelectorAll('.home-source-error').length, 1);
  assert.match(document.querySelector('.home-source-error')!.textContent!, /合成验证读取失败/);
});

test('访问撤销会清屏，取消的旧读取不能恢复标题', async (t) => {
  let requests = 0;
  let resolvePrevious!: (response: Response) => void;
  const { paths, render } = setup(t, () => {
    requests++;
    if (requests === 1) return Response.json(today);
    if (requests === 2) {
      return new Promise((resolve) => {
        resolvePrevious = resolve;
      });
    }
    return Response.json({}, { status: 403 });
  });
  await render();
  assert.match(body(), /合成今日跟进/);
  await click('刷新');
  assert.doesNotMatch(body(), /合成今日跟进|合成本周任务/);
  await click('日', calendar());
  await click('刷新');
  assert.equal(paths.filter(({ url }) => url === '/api/home/today')[1].signal?.aborted, true);
  await act(async () => resolvePrevious(Response.json(today)));
  assert.doesNotMatch(body(), /合成今日跟进|合成本周任务/);
  assert.match(body(), /不可用/);
});

test('分源重试遇到权限撤销时清除聚合中已显示的标题', async (t) => {
  const { paths, render } = setup(t, (url) =>
    url === '/api/home/today?source=verifications'
      ? Response.json({}, { status: 403 })
      : Response.json({ ...today, sources: { ...today.sources, verifications: { status: 'error' } } }),
  );
  await render();
  assert.match(body(), /合成今日跟进/);
  await click('重试假设验证');
  assert.doesNotMatch(body(), /合成今日跟进|合成本周任务/);
  assert.match(body(), /访问权限已失效/);
  assert.deepEqual(
    paths.filter(({ url }) => url.startsWith('/api/home/today')).map(({ url }) => url),
    ['/api/home/today', '/api/home/today?source=verifications'],
  );
});

test('成功读取空日显示空态，日历边界日期保留网格并限制翻页', async (t) => {
  assert.equal(shiftCalendarDate('month', '2028-01-31', 1), '2028-02-29');
  assert.equal(shiftCalendarDate('month', '0001-01-01', -1), '0001-01-01');
  assert.equal(shiftCalendarDate('day', '0001-01-01', -1), '0001-01-01');
  assert.equal(shiftCalendarDate('week', '9999-12-31', 1), '9999-12-31');
  assert.deepEqual(calendarPeriod('month', '9999-12-31').slice(-3), ['9999-12-31', null, null]);
  const { render } = setup(t, () =>
    Response.json({ ...today, dateKey: '9999-12-31', currentWeek: '9999-W52', buckets: {} }),
  );
  await render();
  assert.equal(dateInput().value, '9999-12-31');
  assert.match(cell('9999-12-31').textContent!, /暂无跟进/);
  assert.equal(button('下一期', calendar()).disabled, true);
  await click('月', calendar());
  assert.equal(button('下一期', calendar()).disabled, true);
  assert.equal(calendar().querySelectorAll('.home-focus-month .home-focus-blank').length, 2);
  await click('上一期', calendar());
  assert.equal(dateInput().value, '9999-11-30');
});

test('首页资讯初载、焦点跨日和可见性恢复只读取，手动准备只发起一次写请求', async (t) => {
  let newsDate = dateKey;
  let releaseRead!: (result: Response) => void;
  let lateRead = false;
  let releasePrepare!: (result: Response) => void;
  const { paths, render } = setup(
    t,
    (url) => {
      if (url === '/api/news/today/ensure')
        return new Promise((resolve) => {
          releasePrepare = resolve;
        });
      if (url === '/api/news/today') {
        if (lateRead)
          return new Promise((resolve) => {
            releaseRead = resolve;
          });
        return Response.json({ date: newsDate, aiEnabled: false, edition: null, fallbacks: {} });
      }
      if (url === '/api/home/today') return Response.json(today);
      return Response.json({}, { status: 404 });
    },
    true,
  );
  await render();
  assert.ok(paths.every(({ method }) => method === 'GET'));
  newsDate = '2027-01-01';
  await act(async () => window.dispatchEvent(new Event('focus')));
  assert.match(document.querySelector('.news-home')!.textContent!, /2027-01-01/);
  lateRead = true;
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  assert.ok(paths.every(({ method }) => method === 'GET'));
  await act(async () => {
    button('准备今日资讯').click();
    button('准备今日资讯').click();
  });
  assert.ok(button('正在准备今日资讯…').disabled);
  assert.deepEqual(
    paths.filter(({ method }) => method !== 'GET').map(({ url, method }) => [url, method]),
    [['/api/news/today/ensure', 'POST']],
  );
  await act(async () =>
    releasePrepare(
      Response.json({
        date: newsDate,
        aiEnabled: false,
        edition: { sections: { fmcg: { status: 'source_only' }, ai: { status: 'empty' } } },
        fallbacks: {},
      }),
    ),
  );
  await act(async () => releaseRead(Response.json({ date: dateKey, aiEnabled: false, edition: null, fallbacks: {} })));
  assert.match(document.querySelector('.news-home')!.textContent!, /2027-01-01.*来源摘录可阅读/);
  assert.doesNotMatch(document.querySelector('.news-home')!.textContent!, /2026-12-31/);
});
