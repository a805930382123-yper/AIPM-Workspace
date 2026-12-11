import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<main></main>', { url: 'http://localhost/' });
for (const [key, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, value });
const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { WeeklyPlanHomeCard } = await import('../app/components/home/WeeklyPlanHomeCard');
const { WeeklyPlanPanel } = await import('../app/pages/weekly-plan/WeeklyPlanPanel');
const { PeriodReview } = await import('../app/components/PeriodReview');
const { AutomationPage } = await import('../app/pages/AutomationPage');
const { ToastProvider, FloatingToastViewport } = await import('../app/motion');
const noop = () => {};
const plan = {
  weekKey: '2026-W48',
  currentWeek: '2026-W48',
  goal: '',
  revision: 'one',
  availableDays: 5,
  tasks: [],
  overdueTasks: [],
  departures: [],
  warnings: [],
  summary: { total: 4, done: 2, plannedDays: 3, availableDays: 5, overloaded: false },
};
test.after(() => dom.window.close());
test('weekly home progress renders empty, partial and capped rings with exact counts', async (t) => {
  for (const [done, total, segments, lit] of [
    [0, 0, 1, 0],
    [2, 4, 4, 2],
    [27, 36, 12, 9],
  ]) {
    t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ ...plan, summary: { ...plan.summary, done, total } }),
    );
    const root = createRoot(document.querySelector('main')!);
    try {
      await act(async () => root.render(h(WeeklyPlanHomeCard, { onOpenWeeklyPlan: noop })));
      assert.equal(document.querySelectorAll('.weekly-progress-ring circle').length, segments);
      assert.equal(document.querySelectorAll('circle[stroke="var(--ok)"]').length, lit);
      assert.ok(document.body.textContent?.includes(`已完成 ${done} / ${total}`));
    } finally {
      await act(async () => root.unmount());
      t.mock.restoreAll();
    }
  }
});
test('weekly task completion and custom carry show the saved status, order and destination', async (t) => {
  const task = {
    id: 'task-a',
    title: '先完成',
    scheduledWeek: plan.weekKey,
    estimateDays: 1,
    status: 'doing',
    links: {},
    linkLabels: {},
    history: [],
  };
  const next = { ...task, id: 'task-b', title: '后续任务' };
  const initial = { ...plan, tasks: [task, next], summary: { ...plan.summary, done: 0, total: 2 } };

  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, init?: RequestInit) =>
    Response.json(
      String(url).endsWith('/session')
        ? { writeToken: 'fixture' }
        : init?.method === 'POST'
          ? {
              view: {
                ...initial,
                tasks:
                  JSON.parse(String(init.body)).command.type === 'carry_task'
                    ? [{ ...task, status: 'done' }]
                    : [{ ...task, status: JSON.parse(String(init.body)).command.status }, next],
                summary: { ...initial.summary, done: 1 },
              },
              replayed: false,
            }
          : String(url).endsWith('/sources')
            ? { blueprints: [], workItems: [], errors: [] }
            : initial,
    ),
  );
  const root = createRoot(document.querySelector('main')!);
  try {
    await act(async () =>
      root.render(
        h(ToastProvider, {
          children: [
            h(WeeklyPlanPanel, { key: 'panel', onBusyChange: noop, onDirtyChange: noop }),
            h(FloatingToastViewport, { key: 'toast' }),
          ],
        }),
      ),
    );
    const click = async (text: string) =>
      act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === text)!.click());
    await click('编辑任务');
    const status = [...document.querySelectorAll('label')]
      .find((el) => el.textContent?.includes('任务状态'))!
      .querySelector('select')!;
    await act(async () => {
      status.value = 'done';
      status.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
    await click('保存任务');
    assert.deepEqual(
      [...document.querySelectorAll('.weekly-task h3')].map((el) => el.textContent),
      ['后续任务', '先完成'],
    );
    assert.ok(document.querySelector('.weekly-task:last-child .weekly-status-done'));
    assert.match(document.querySelector('.weekly-summary')!.textContent!, /已完成 1 \/ 2/);
    assert.match(document.querySelector('.floating-toast')!.textContent!, /周计划已更新/);
    await click('顺延');
    const week = document.querySelector<HTMLInputElement>('.weekly-editor input[type=week]')!;
    const reason = document.querySelector<HTMLTextAreaElement>('.weekly-editor textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(week, '2027-W05');
      week.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(
        reason,
        '调整交付时间',
      );
      reason.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await click('确认顺延任务');
    assert.equal(document.querySelector('.floating-toast > span')!.textContent, '已顺延至 2027-W05');
  } finally {
    await act(async () => root.unmount());
  }
});
test('review and automation keyboard navigation move the indicator, panel and focus together', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 503 }));
  const root = createRoot(document.querySelector('main')!);
  try {
    for (const [element, first, last] of [
      [
        h(PeriodReview, { onClose: noop, onOpenWiki: noop, onOpenAction: noop }),
        'period-review-tab-realtime',
        'period-review-tab-weekly',
      ],
      [h(AutomationPage, { onOpenRaw: noop, onOpenDraft: noop }), 'automation-tab-workflows', 'automation-tab-runs'],
    ] as const) {
      await act(async () => root.render(element));
      const start = document.getElementById(first)!,
        end = document.getElementById(last)!;
      assert.ok(start.querySelector('.sliding-indicator'));
      await act(async () =>
        start.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true })),
      );
      assert.equal(document.activeElement, end);
      assert.ok(end.querySelector('.sliding-indicator'));
      assert.equal(start.querySelector('.sliding-indicator'), null);
      assert.equal(document.getElementById(end.getAttribute('aria-controls')!)!.hidden, false);
    }
  } finally {
    await act(async () => root.unmount());
  }
});
test('automation drawer restores its trigger and inbox filters retain their pressed state', async (t) => {
  const ts = '2026-12-01T00:00:00Z';
  const run = {
    id: 'test-run',
    type: 'system.selfcheck',
    trigger: 'schedule',
    scheduledAt: ts,
    startedAt: ts,
    endedAt: ts,
    status: 'succeeded',
    steps: [],
    artifacts: { rawIds: [], draftIds: [], jobIds: [] },
    usage: { requests: 0, inputTokens: 0, outputTokens: 0, unknownUsageCount: 0 },
  };
  const schedule = { enabled: true, plan: { kind: 'interval', minutes: 60 }, revision: 1, nextRunAt: ts, budget: null };
  const responses: Record<string, unknown> = {
    '/api/automation/schedules': {
      items: [
        { ...schedule, type: 'system.selfcheck', name: '自检', lastRun: run },
        { ...schedule, type: 'news.daily', name: '每日资讯' },
      ],
    },
    '/api/automation/runs/test-run': run,
    '/api/automation/reminders': { revision: 1, settings: {}, items: [], unreadCount: 0, issues: [] },
    '/api/automation/candidates': {
      date: '2026-12-01',
      dates: [],
      items: [],
      counts: { fetched: 0, pending: 0, organizing: 0, drafts: 0, failed: 0 },
    },
  };
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL) => {
    const path = new URL(String(url), 'http://localhost').pathname;
    return Response.json(responses[path] ?? {}, { status: path in responses ? 200 : 503 });
  });
  const root = createRoot(document.querySelector('main')!);
  const click = async (selector: string) => {
    const item = document.querySelector<HTMLButtonElement>(selector);
    assert.ok(item, selector);
    await act(async () => item.click());
    return item;
  };
  try {
    await act(async () => root.render(h(AutomationPage, { onOpenRaw: noop, onOpenDraft: noop, onOpenWorkItem: noop })));
    const trigger = await click('.automation-workflow-card dd button');
    const drawer = document.querySelector('aside[role=dialog]');
    assert.ok(drawer);
    assert.equal(document.activeElement, drawer.querySelector('#automation-run-detail'));
    await act(async () =>
      drawer.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    assert.equal(document.activeElement, trigger);
    assert.equal(document.querySelector('aside[role=dialog]'), null);
    await click('#automation-tab-inbox');
    const stage = await click('.automation-funnel-stage:nth-child(2)');
    assert.equal(stage.getAttribute('aria-pressed'), 'true');
    await click('#automation-subtab-reminders');
    const chip = await click('.automation-filter-chip:nth-child(2)');
    assert.equal(chip.getAttribute('aria-pressed'), 'true');
  } finally {
    await act(async () => root.unmount());
  }
});
test('acknowledged reminders move below unread rows; snoozed reminders retain navigation inside a closed disclosure', async (t) => {
  const { WorkRemindersPanel } = await import('../app/components/automation/WorkRemindersPanel');
  const { useState } = await import('react');
  const first = {
    id: 'one',
    dedupeKey: 'one',
    itemId: 'work-one',
    itemTitle: '首条提醒',
    kind: 'due_follow_up',
    itemKind: 'customer_issue',
    summary: '待处理',
    status: 'unread',
    deliveryStatus: 'delivered',
    firstDetectedAt: '2026-12-01',
    lastDetectedAt: '2026-12-01',
  } as const;
  const initial: import('../app/api').ReminderView = {
    revision: 1,
    settings: {
      desktopNotificationsEnabled: false,
      quietHoursStart: '22:00',
      quietHoursEnd: '08:00',
      staleDays: 7,
      maxToastsPerRun: 3,
    },
    issues: [],
    unreadCount: 2,
    items: [first, { ...first, id: 'two', itemTitle: '次条提醒' }],
  };
  let opened = '';
  function Panel() {
    const [view, setView] = useState(initial);
    return h(WorkRemindersPanel, {
      view,
      token: 'fixture',
      readError: '',
      focusTick: 0,
      onChanged: noop,
      onViewChange: setView,
      onOpenSettings: noop,
      onOpenWorkItem: (id) => {
        opened = id;
      },
    });
  }
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL) => {
    const status = String(url).endsWith('/ack') ? 'acknowledged' : 'snoozed';
    return Response.json({ ...initial, unreadCount: 1, items: [{ ...first, status }, initial.items[1]] });
  });
  const root = createRoot(document.querySelector('main')!);
  try {
    await act(async () =>
      root.render(
        h(ToastProvider, { children: [h(Panel, { key: 'panel' }), h(FloatingToastViewport, { key: 'toast' })] }),
      ),
    );
    const rows = () => [...document.querySelectorAll<HTMLElement>('.automation-reminder-list > li')];
    const click = async (row: Element, label: string) =>
      act(async () => [...row.querySelectorAll('button')].find((b) => b.textContent === label)!.click());
    await click(rows()[0], '已读');
    assert.deepEqual(
      rows().map((el) => el.dataset.status),
      ['unread', 'acknowledged'],
    );
    assert.equal(rows()[1].dataset.tone, 'muted');
    assert.equal(rows()[1].querySelector('[role=status]'), null);
    assert.match(document.querySelector('.floating-toast')!.textContent!, /提醒已标为已读/);
    await click(rows()[1], '延后一天');
    assert.deepEqual(
      rows().map((el) => el.getAttribute('aria-label')),
      ['次条提醒'],
    );
    const folded = document.querySelector<HTMLDetailsElement>('.automation-snoozed')!;
    assert.equal(folded.open, false);
    assert.equal(folded.querySelector('summary')!.textContent, '已延后（1）');
    assert.match(document.querySelector('.floating-toast')!.textContent!, /提醒已延后一天/);
    folded.open = true;
    await click(folded, '打开事项');
    assert.equal(opened, 'work-one');
  } finally {
    await act(async () => root.unmount());
  }
});
