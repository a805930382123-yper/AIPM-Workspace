import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import type { HomeAction } from '../services/home/actions.ts';
import type { TodayResponse } from '../services/home/today-model.ts';
import type { WeeklyPlanView } from '../services/weekly-plans/types.ts';
import type { Prompt } from '../app/api.ts';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
for (const [name, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
  Event: dom.window.Event,
  MouseEvent: dom.window.MouseEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
test.after(() => dom.window.close());

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { App } = await import('../app/App.tsx');
const { HomePage } = await import('../app/pages/HomePage.tsx');
const { ProductBlueprintPage } = await import('../app/pages/ProductBlueprintPage.tsx');
const { PeriodReview } = await import('../app/components/PeriodReview.tsx');
const { PromptLibraryPage } = await import('../app/pages/PromptLibraryPage.tsx');
const { readRecentTargets, recordRecentTarget } = await import('../app/pages/home/recentTargets.ts');

const noop = () => {};
const updatedAt = '2026-12-20T00:00:00Z';
const stats = {
  rawCount: 0,
  wikiCount: 0,
  thisWeekNewCount: 0,
  pendingConfirmationCount: 9,
  openAuditCount: 9,
  promptCount: 1,
  weekStartsOn: '',
};
const fallback = () => Response.json({}, { status: 404 });
const mkAction = (title: string, status: HomeAction['status']): HomeAction => ({
  id: randomUUID(),
  kind: 'draft',
  title,
  status,
  updatedAt,
  priority: 1,
  action: '继续审核',
  result: '已保存',
  problem: '',
  target: {},
  versionToken: 'fixture-version',
});
const overdue = { id: randomUUID(), title: '逾期周任务', updatedAt, scheduledWeek: '2026-W50' };
const follow = { id: randomUUID(), title: '今日跟进', updatedAt, status: 'in_progress', followUpOn: '2026-12-20' };
const verification = {
  blueprintId: randomUUID(),
  source: { kind: 'pain' as const, id: randomUUID() },
  workItemId: follow.id,
  title: '待回填验证',
  updatedAt,
  readyToBackfill: true,
};
const today: TodayResponse = {
  dateKey: '2026-12-20',
  currentWeek: '2026-W51',
  sources: {
    actions: { status: 'ok' },
    'weekly-plan': { status: 'ok' },
    'work-items': { status: 'ok' },
    reminders: { status: 'error', message: '读取失败，请重试。' },
    verifications: { status: 'ok' },
  },
  buckets: {
    'weekly-plan': [overdue],
    'work-items': [follow],
    verifications: [verification],
    actions: {
      items: [mkAction('暂缓草稿', 'deferred'), mkAction('待审草稿甲', 'review')],
      sources: {
        draft: { status: 'ok' },
        'raw-task': { status: 'ok' },
        workflow: { status: 'ok' },
        audit: { status: 'ok' },
      },
    },
  },
};

const homeProps = {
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
};

function setup(t: TestContext, handle: (url: string) => Response | Promise<Response>, expectPlanner = false) {
  window.history.replaceState({}, '', '/?keep=yes#anchor');
  window.localStorage.clear();
  const fetch = globalThis.fetch;
  const confirm = window.confirm;
  const plannerMethods: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith('/api/planner')) {
      plannerMethods.push(init?.method ?? 'GET');
      const { searchParams } = new URL(url, window.location.href);
      return Response.json({
        from: searchParams.get('from'),
        to: searchParams.get('to'),
        today: today.dateKey,
        revision: 'empty-fixture',
        weeklyRevision: 'weekly-fixture',
        items: [],
        overdue: [],
        unscheduled: [],
        stats: { todayOpen: 0, todayMeetings: 0, weekDone: 0 },
      });
    }
    return handle(url);
  };
  const root = createRoot(document.getElementById('root')!);
  t.after(async () => {
    await act(async () => root.unmount());
    globalThis.fetch = fetch;
    window.confirm = confirm;
    if (expectPlanner) assert.ok(plannerMethods.length > 0);
    assert.ok(plannerMethods.every((method) => method === 'GET'));
  });
  return root;
}

function button(text: string, parent: ParentNode = document) {
  const value = [...parent.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  assert.ok(value, text);
  return value;
}
const click = (text: string, parent?: ParentNode) =>
  act(async () => {
    button(text, parent).click();
  });
const titles = () =>
  [...document.querySelectorAll('#home-actions [role=tabpanel]:not([hidden]) article')].map((node) =>
    node.getAttribute('aria-label'),
  );
async function until(predicate: () => boolean) {
  for (let attempt = 0; attempt < 60 && !predicate(); attempt++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  assert.ok(predicate());
}

test('home retries only the failed source, deduplicates, keeps counts aligned, and reloads when the response crosses dates', async (t) => {
  const paths: string[] = [];
  let release!: (result: Response) => void;
  let full = today;
  const root = setup(
    t,
    (url) => {
      if (url === '/api/wiki?summary=true&limit=4') return Response.json({ items: [] });
      paths.push(url);
      if (url === '/api/home/today?source=reminders')
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      if (url === '/api/home/today') return Response.json(full);
      return fallback();
    },
    true,
  );
  await act(async () => root.render(createElement(HomePage, homeProps)));
  assert.equal(titles()[0], overdue.title);
  assert.equal(titles()[1], follow.title);
  assert.equal(button('今日到期 1').getAttribute('aria-pressed'), 'false');
  assert.equal(button('待审草稿 1').getAttribute('aria-pressed'), 'false');
  await click('重试');
  assert.equal(button('重试中…').disabled, true);
  await act(async () =>
    release(
      Response.json({
        dateKey: today.dateKey,
        currentWeek: today.currentWeek,
        sources: { reminders: { status: 'ok' } },
        buckets: { reminders: [{ kind: 'weekly_task', task: overdue, reason: 'weekly_task_due', unread: true }] },
      }),
    ),
  );
  assert.deepEqual(paths, ['/api/home/today', '/api/home/today?source=reminders']);
  assert.equal(titles().filter((title) => title === overdue.title).length, 1);
  assert.match(document.getElementById('home-actions')!.textContent!, /未读提醒/u);
  await click('今日到期 1');
  assert.deepEqual(titles(), [follow.title]);
  await click('稍后处理 1');
  assert.deepEqual(titles(), ['暂缓草稿']);
  assert.equal(document.querySelector('.home-categories'), null);
  await click('审核草稿查看待审核事项›');
  assert.deepEqual(titles(), ['待审草稿甲']);
  await click('刷新');
  await click('重试');
  full = { ...today, dateKey: '2026-12-21', currentWeek: '2026-W52', buckets: { ...today.buckets, 'work-items': [] } };
  await act(async () =>
    release(
      Response.json({
        dateKey: full.dateKey,
        currentWeek: full.currentWeek,
        sources: { reminders: { status: 'ok' } },
        buckets: { reminders: [] },
      }),
    ),
  );
  assert.deepEqual(paths.slice(-3), ['/api/home/today', '/api/home/today?source=reminders', '/api/home/today']);
  assert.ok(button('今日到期 0'));
  assert.equal(document.querySelector('.work-due'), null);
});

test('home surfaces non-404 errors and does not use the legacy action endpoint', async (t) => {
  const paths: string[] = [];
  const root = setup(
    t,
    (url) => {
      if (url === '/api/wiki?summary=true&limit=4') return Response.json({ items: [] });
      paths.push(url);
      return Response.json({ error: { message: 'server fixture failure' } }, { status: 500 });
    },
    true,
  );
  await act(async () => root.render(createElement(HomePage, homeProps)));
  assert.match(document.body.textContent!, /行动事项读取失败/u);
  assert.deepEqual(paths, ['/api/home/today']);
});

const prompt = (name: string): Prompt => ({
  id: randomUUID(),
  name,
  category: 'customer',
  scenario: '',
  body: '合成模板正文',
  variables: [],
  inputRequirements: '',
  outputRequirements: '',
  relatedWikiIds: [],
  examples: '',
  tags: [],
  favorite: false,
  createdAt: updatedAt,
  updatedAt,
  version: 1,
  source: 'manual',
});
const first = prompt('首个模板');
const target = prompt('合成直达模板');
function promptResponse(url: string) {
  if (url === '/api/prompts') return Response.json({ items: [first, target], categoryCounts: {} });
  if (url === '/api/prompts/schema') return Response.json({ categories: [{ id: 'customer', label: '客户' }] });
  for (const prompt of [first, target])
    if (url === '/api/prompts/' + prompt.id) return Response.json({ prompt, wikiLinks: [] });
  if (url.endsWith('/versions') || url.includes('/feedback')) return Response.json({ items: [] });
  return fallback();
}

test('App resumes a verified pointer, prunes revoked records and preserves all home filters on back', async (t) => {
  const revoked = randomUUID();
  const detailReads: string[] = [];
  const root = setup(t, (url) => {
    if (url === '/api/home/today') return Response.json(today);
    if (url.startsWith('/api/home/recent?'))
      return Response.json({ items: [{ kind: 'prompt', id: target.id, title: target.name }] });
    if (url === '/api/stats') return Response.json(stats);
    if (url === '/api/news/today')
      return Response.json({ date: today.dateKey, edition: null, fallbacks: {}, aiEnabled: false });
    if (url === '/api/automation/candidates') return Response.json({ items: [], counts: {} });
    if (['/api/wiki?summary=true&limit=4', '/api/raw?summary=true', '/api/raw-processing'].includes(url))
      return Response.json({ items: [] });
    if ([first.id, target.id].some((id) => url.endsWith('/' + id))) detailReads.push(url);
    return promptResponse(url);
  });
  recordRecentTarget('prompt', target.id);
  recordRecentTarget('raw', revoked);
  await act(async () => root.render(createElement(App)));
  await until(() => !!document.querySelector('.home-recent-targets li'));
  assert.deepEqual(
    readRecentTargets().map(({ id }) => id),
    [target.id],
  );
  await click('今日到期 1');
  await click('最近导入');
  await click('稍后处理 1');
  const link = document.querySelector<HTMLButtonElement>('.home-recent-targets li button')!;
  await act(async () => link.click());
  await until(() => document.querySelector('.prompt-list-item.selected')?.textContent?.includes(target.name) === true);
  assert.deepEqual(detailReads, ['/api/prompts/' + target.id]);
  assert.equal(window.history.state.appPage, 'prompt');
  assert.equal(window.location.search, '?keep=yes');
  assert.equal(window.location.hash, '#anchor');
  const stored = JSON.parse(window.localStorage.getItem('aipm.recentTargets')!);
  assert.deepEqual(Object.keys(stored[0]).sort(), ['accessedAt', 'id', 'kind']);
  await act(async () => window.history.back());
  await until(() => document.querySelector('#home-tab-later')?.getAttribute('aria-selected') === 'true');
  assert.equal(button('最近导入').getAttribute('aria-selected'), 'true');
  await click('待处理 1');
  assert.equal(button('今日到期 1').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(titles(), [follow.title]);
});

test('a new Prompt target replaces an open selection and is recorded only after its detail loads', async (t) => {
  let release!: (response: Response) => void;
  const root = setup(t, (url) =>
    url === '/api/prompts/' + target.id
      ? new Promise<Response>((resolve) => {
          release = resolve;
        })
      : promptResponse(url),
  );
  const render = (id: string, selectionRequest: number) =>
    root.render(
      createElement(PromptLibraryPage, {
        onChanged: noop,
        onOpenWiki: noop,
        selectId: id,
        selectionRequest,
      }),
    );
  await act(async () => render(first.id, 1));
  assert.equal(readRecentTargets()[0]?.id, first.id);
  await act(async () => render(target.id, 2));
  assert.equal(readRecentTargets()[0]?.id, first.id);
  await act(async () => release(promptResponse('/api/prompts/' + target.id)));
  assert.equal(readRecentTargets()[0]?.id, target.id);
});

const past = '2024-W52';
const future = '2099-W01';
const product = {
  id: verification.blueprintId,
  revision: 1,
  title: '合成关联构想',
  oneLiner: '',
  status: 'exploring',
  createdAt: updatedAt,
  updatedAt,
  context: { background: '', businessGoal: '', constraints: '' },
  links: { rawIds: [], wikiIds: [], workItemIds: [] },
  personas: [],
  scenarios: [],
  pains: [],
  alternatives: [],
  values: [],
  features: [],
  vision: { northStar: '', targetScope: '', outOfScope: '', metrics: [], risks: [] },
  milestones: [],
};
function plan(weekKey: string): WeeklyPlanView {
  return {
    weekKey,
    currentWeek: '2026-W52',
    goal: '',
    availableDays: 5,
    revision: 'fixture',
    overdueTasks: [],
    departures: [],
    warnings: [],
    summary: { total: 1, done: 0, plannedDays: 1, availableDays: 5, overloaded: false },
    tasks: [
      {
        ...overdue,
        ownerWeek: weekKey,
        scheduledWeek: weekKey,
        status: 'todo',
        expectedOutput: '',
        actualOutput: '',
        estimateDays: 1,
        history: [],
        createdAt: updatedAt,
        links: {
          blueprintId: product.id,
          milestoneId: randomUUID(),
          featureId: randomUUID(),
          hypothesisId: randomUUID(),
          workItemId: follow.id,
        },
        linkLabels: {
          blueprintId: { available: true, title: product.title },
          milestoneId: { available: true, title: '合成里程碑' },
          featureId: { available: true, title: '合成功能' },
          hypothesisId: { available: false, message: '合成不可用假设' },
          workItemId: { available: true, title: follow.title },
        },
      },
    ],
  };
}

test('historical weekly plan targets the selected review week and guards link navigation from unsaved edits', async (t) => {
  const root = setup(t, (url) => {
    if (url === '/api/weekly-plans/' + past) return Response.json(plan(past));
    if (url === '/api/weekly-plans/' + future) return Response.json(plan(future));
    if (url === '/api/weekly-plans/sources') return Response.json({ blueprints: [], workItems: [], errors: [] });
    if (url.startsWith('/api/product-blueprints/sources')) return Response.json({ raw: [], wiki: [], workItems: [] });
    if (url === '/api/product-blueprints') return Response.json({ items: [product] });
    if (url === '/api/product-blueprints/' + product.id)
      return Response.json({ blueprint: product, checks: [], sources: { raw: [], wiki: [], workItems: [] } });
    return fallback();
  });
  const reviews: string[] = [];
  const works: string[] = [];
  const render = (generation: number) =>
    root.render(
      createElement(ProductBlueprintPage, {
        onOpenRaw: noop,
        onOpenWeeklyReview: (week) => reviews.push(week),
        onOpenWorkItem: (id) => works.push(id),
        onDirtyChange: noop,
        onBusyChange: noop,
        navigationGeneration: generation,
      }),
    );
  window.history.replaceState({}, '', '/?blueprintTab=weekly&week=' + past + '&keep=yes#anchor');
  await act(async () => render(0));
  await click('打开该周回顾（' + past + '）');
  await click(follow.title);
  assert.deepEqual(reviews, [past]);
  assert.deepEqual(works, [follow.id]);
  assert.equal(readRecentTargets()[0]?.id, past);
  assert.equal(
    [...document.querySelectorAll('button')].some((b) => b.textContent === '合成不可用假设'),
    false,
  );
  const form = document.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(form, '临时未保存');
    form.dispatchEvent(new Event('input', { bubbles: true }));
  });
  window.confirm = () => false;
  await click('合成功能');
  assert.equal(new URLSearchParams(window.location.search).get('week'), past);
  window.confirm = () => true;
  await click('合成功能');
  const params = new URLSearchParams(window.location.search);
  assert.equal(params.get('blueprint'), product.id);
  assert.equal(params.get('blueprintSection'), 'features');
  assert.equal(params.get('keep'), 'yes');
  assert.equal(window.location.hash, '#anchor');
  assert.equal(button('功能').getAttribute('aria-pressed'), 'true');
  await click('使用者');
  assert.equal(new URLSearchParams(window.location.search).get('blueprintSection'), 'users');
  window.history.replaceState({}, '', '/?blueprintTab=weekly&week=' + future);
  await act(async () => render(1));
  const review = button('打开该周回顾（' + future + '）');
  assert.equal(review.disabled, true);
  assert.equal(review.title, '未来周尚无周期回顾');
});

test('an already mounted period review switches to the requested week and disables future generation', async (t) => {
  const root = setup(t, (url) => {
    if (url === '/api/automation/status') return Response.json({ writeToken: 'test-write-token' });
    if (url === '/api/automation/weekly-reviews')
      return Response.json({ settings: { aiSummaryEnabled: false }, items: [], issues: [] });
    return fallback();
  });
  const render = (initialWeekKey?: string, weekRequest?: number) =>
    root.render(
      createElement(PeriodReview, {
        onClose: noop,
        onOpenWiki: noop,
        onOpenAction: noop,
        initialWeekKey,
        weekRequest,
      }),
    );
  await act(async () => render());
  await act(async () => render(past, 1));
  assert.equal(button('自动周报草稿').getAttribute('aria-selected'), 'true');
  const input = document.querySelector<HTMLInputElement>('#period-review-weekly input[type=week]')!;
  assert.equal(input.value, past);
  await click('实时周期查询');
  await act(async () => render(future, 2));
  assert.equal(button('自动周报草稿').getAttribute('aria-selected'), 'true');
  assert.equal(input.value, future);
  assert.equal(button('生成该周周报').disabled, true);
});
