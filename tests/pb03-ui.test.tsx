import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import type { ReminderView, WeeklyReview, WeeklyReviewTarget } from '../app/api';
import { emptyWeeklyReviewUsage } from '../services/automation/weekly-review-store.ts';
import { weeklyReviewPeriod } from '../services/automation/weekly-review-snapshot.ts';

const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
for (const [name, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
  HTMLSelectElement: dom.window.HTMLSelectElement,
  Event: dom.window.Event,
  MouseEvent: dom.window.MouseEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
test.after(() => dom.window.close());
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { WorkRemindersPanel } = await import('../app/components/automation/WorkRemindersPanel.tsx');
const { PeriodReview } = await import('../app/components/PeriodReview.tsx');
const { App } = await import('../app/App.tsx');
const now = '2026-11-29T01:00:00.000Z';
const weeklyId = '11111111-1111-4111-8111-111111111111';
const workId = '22222222-2222-4222-8222-222222222222';
const remId = '33333333-3333-4333-8333-333333333333';

function reminders(): ReminderView {
  const common = {
    dedupeKey: 'synthetic',
    status: 'unread' as const,
    firstDetectedAt: now,
    lastDetectedAt: now,
    deliveryStatus: 'suppressed_disabled' as const,
  };
  return {
    revision: 1,
    settings: {
      desktopNotificationsEnabled: false,
      quietHoursStart: '22:00',
      quietHoursEnd: '08:00',
      staleDays: 7,
      maxToastsPerRun: 3,
    },
    items: [
      {
        ...common,
        id: remId,
        itemId: weeklyId,
        itemKind: 'weekly_task',
        kind: 'weekly_task_due',
        itemTitle: '合成周任务',
        summary: '2026-W47 · 已逾期',
        ownerWeek: '2026-W46',
        scheduledWeek: '2026-W47',
      },
      {
        ...common,
        id: workId,
        itemId: workId,
        itemKind: 'customer_issue',
        kind: 'due_follow_up',
        itemTitle: '旧工作事项',
        summary: '到期跟进',
      },
    ],
    unreadCount: 2,
    issues: [],
  };
}
function review(): WeeklyReview {
  return {
    weekKey: '2026-W47',
    period: weeklyReviewPeriod(Date.parse(now), '2026-W47'),
    revision: 1,
    status: 'draft',
    aiStatus: 'facts_only',
    draft: null,
    userMarkdown: '',
    generatedAt: now,
    updatedAt: now,
    usage: emptyWeeklyReviewUsage(),
    snapshot: {
      hasActivity: true,
      sections: [
        {
          key: 'weekly-plan',
          title: '所选周计划与实际（生成时点）',
          scope: 'current',
          status: 'ok',
          weeklyPlan: { weekKey: '2026-W47', goal: '本地周目标哨兵', availableDays: 5, capturedAt: now },
          metrics: [
            { ref: 'metric:weekly-plan:planned', label: '有效计划任务数', count: 2 },
            { ref: 'metric:weekly-plan:completionRate', label: '完成率', count: 50 },
          ],
          entries: [
            {
              ref: `weekly-task:${weeklyId}`,
              title: '合成完成任务',
              status: 'done',
              expectedOutput: '预期输出哨兵',
              actualOutput: '实际输出哨兵\n第二行',
              estimateDays: 1.5,
              target: { kind: 'weekly-plan', id: weeklyId, weekKey: '2026-W47' },
            },
            {
              ref: `weekly-task:${workId}`,
              title: '实际为空的任务',
              status: 'doing',
              expectedOutput: '不能冒充实际产出',
              actualOutput: '',
              estimateDays: 2,
            },
            {
              ref: `weekly-task-operation:op-1:${weeklyId}`,
              title: '合成顺延任务',
              status: '顺延离开 · 2026-W47 → 2026-W48',
              date: '2026-11-21',
              target: { kind: 'weekly-plan', id: weeklyId, weekKey: '2026-W49' },
            },
          ],
        },
      ],
    },
  };
}
function button(label: string, parent: ParentNode = document): HTMLButtonElement {
  const found = [...parent.querySelectorAll('button')].find((item) => item.textContent?.trim() === label);
  assert.ok(found, `button: ${label}`);
  return found;
}
async function click(label: string, parent?: ParentNode) {
  await act(async () => button(label, parent).click());
}
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

test('PB03 reminders filter weekly tasks and preserve read/snooze APIs and legacy work navigation', async () => {
  const view = reminders();
  const weeks: string[] = [],
    work: string[] = [],
    writes: string[] = [];
  globalThis.fetch = (async (url, init) => {
    writes.push(String(url));
    assert.equal(new Headers(init?.headers).get('X-FMCG-Automation-Token'), 'synthetic-token');
    return Response.json(view);
  }) as typeof fetch;
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () =>
      root.render(
        createElement(WorkRemindersPanel, {
          token: 'synthetic-token',
          view,
          readError: '',
          focusTick: 1,
          onViewChange: () => {},
          onChanged: () => {},
          onOpenSettings: () => {},
          onOpenWeeklyPlan: (week) => weeks.push(week),
          onOpenWorkItem: (id) => work.push(id),
        }),
      ),
    );
    assert.equal(document.activeElement?.id, 'automation-reminders');
    const chip = [...document.querySelectorAll<HTMLButtonElement>('.automation-filter-chip')].find((item) =>
      item.textContent?.startsWith('周任务到期'),
    )!;
    chip.focus();
    await act(async () => chip.click());
    assert.equal(chip.getAttribute('aria-pressed'), 'true');
    assert.equal(document.querySelectorAll('.automation-reminder-list > li').length, 1);
    assert.doesNotMatch(document.querySelector('.automation-reminder-list')!.textContent!, /旧工作事项/);
    await click('打开周计划');
    assert.deepEqual(weeks, ['2026-W47'], 'navigate scheduledWeek, not ownerWeek');
    assert.deepEqual(work, []);
    await click('已读');
    await click('延后一天');
    assert.deepEqual(writes, [`/api/automation/reminders/${remId}/ack`, `/api/automation/reminders/${remId}/snooze`]);
    await act(async () => document.querySelector<HTMLButtonElement>('.automation-filter-chip')!.click());
    await click('打开事项');
    assert.deepEqual(work, [workId]);
  } finally {
    await act(async () => root.unmount());
  }
});

test('PB03 persisted review shows local plan/actual, empty actual, generated scope and separate departures', async () => {
  const value = review();
  const targets: WeeklyReviewTarget[] = [];
  globalThis.fetch = (async (url) => {
    if (String(url) === '/api/automation/weekly-reviews')
      return Response.json({ items: [value], settings: { revision: 1, aiSummaryEnabled: false }, issues: [] });
    if (String(url) === '/api/automation/status') return Response.json({ writeToken: 'synthetic-token' });
    assert.equal(String(url), '/api/automation/weekly-reviews/2026-W47');
    return Response.json(value);
  }) as typeof fetch;
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () =>
      root.render(
        createElement(PeriodReview, {
          initialWeekKey: value.weekKey,
          onClose: () => {},
          onOpenWiki: () => {},
          onOpenAction: () => {},
          onOpenReference: (target) => targets.push(target),
        }),
      ),
    );
    await settle();
    assert.match(document.body.textContent!, /本地周目标哨兵/);
    assert.match(document.body.textContent!, /查看过去周时，重新生成会读取当时可见的最新状态/);
    assert.match(document.body.textContent!, /生成于.*上海时间/);
    assert.match(document.body.textContent!, /完成率50%/);
    const details = [...document.querySelectorAll('details')];
    assert.equal(details.length, 2);
    assert.equal(details[0].open, true);
    assert.match(details[0].querySelector('summary')!.textContent!, /任务明细（2 项）/);
    assert.match(details[0].textContent!, /实际输出哨兵\n第二行/);
    assert.match(details[0].textContent!, /合成完成任务已完成/);
    assert.match(details[0].textContent!, /实际为空的任务进行中/);
    const emptyActual = [...details[0].querySelectorAll('li')].find((item) =>
      item.textContent?.includes('实际为空的任务'),
    )!;
    assert.match(emptyActual.textContent!, /实际产出未填写/);
    assert.match(details[1].textContent!, /顺延离开记录（1 项）.*2026-W47 → 2026-W48/s);
    await click('打开周计划', details[1]);
    assert.deepEqual(targets, [{ kind: 'weekly-plan', id: weeklyId, weekKey: '2026-W49' }]);
    assert.equal(
      document.querySelector<HTMLAnchorElement>('a[download]')!.getAttribute('href'),
      '/api/automation/weekly-reviews/2026-W47/export',
    );
  } finally {
    await act(async () => root.unmount());
  }
});

test('PB03 source error is visible without zero metrics', async () => {
  const value = review();
  value.snapshot.sections = [
    {
      key: 'weekly-plan',
      title: '所选周计划与实际（生成时点）',
      scope: 'current',
      status: 'error',
      message: '周计划来源无法读取',
      metrics: [],
      entries: [],
    },
  ];
  globalThis.fetch = (async (url) => {
    if (String(url) === '/api/automation/weekly-reviews')
      return Response.json({ items: [value], settings: { revision: 1, aiSummaryEnabled: false }, issues: [] });
    if (String(url) === '/api/automation/status') return Response.json({ writeToken: 'synthetic-token' });
    return Response.json(value);
  }) as typeof fetch;
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () =>
      root.render(
        createElement(PeriodReview, {
          initialWeekKey: value.weekKey,
          onClose: () => {},
          onOpenWiki: () => {},
          onOpenAction: () => {},
        }),
      ),
    );
    await settle();
    assert.match(document.querySelector('[role="alert"]')!.textContent!, /周计划来源无法读取/);
    assert.equal(document.querySelector('.weekly-review-metrics'), null);
  } finally {
    await act(async () => root.unmount());
  }
});

test('PB03 legacy review without new fields retains work links, manual editing, archive and export', async () => {
  const value = review();
  value.snapshot.sections = [
    {
      key: 'work',
      title: '旧工作快照',
      scope: 'current',
      status: 'ok',
      metrics: [],
      entries: [{ ref: `work:${workId}`, title: '旧工作事项', status: '进行中', target: { kind: 'work', id: workId } }],
    },
  ];
  const writes: Record<string, unknown>[] = [],
    targets: WeeklyReviewTarget[] = [];
  globalThis.fetch = (async (url, init) => {
    if (String(url) === '/api/automation/weekly-reviews')
      return Response.json({ items: [value], settings: { revision: 1, aiSummaryEnabled: false }, issues: [] });
    if (String(url) === '/api/automation/status') return Response.json({ writeToken: 'synthetic-token' });
    if (init?.method === 'PATCH') {
      const input = JSON.parse(String(init.body));
      writes.push(input);
      Object.assign(value, {
        userMarkdown: input.userMarkdown,
        status: input.status ?? value.status,
        revision: value.revision + 1,
      });
    }
    return Response.json(value);
  }) as typeof fetch;
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () =>
      root.render(
        createElement(PeriodReview, {
          initialWeekKey: value.weekKey,
          onClose: () => {},
          onOpenWiki: () => {},
          onOpenAction: () => {},
          onOpenReference: (target) => targets.push(target),
        }),
      ),
    );
    await settle();
    assert.doesNotMatch(document.body.textContent!, /预期产出|实际产出|周目标/);
    await click('查看来源');
    assert.deepEqual(targets, [{ kind: 'work', id: workId }]);
    const input = document.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(
        input,
        '合成人工备注',
      );
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await click('保存人工备注');
    await click('标记已审阅归档');
    assert.deepEqual(writes, [
      { baseRevision: 1, userMarkdown: '合成人工备注' },
      { baseRevision: 2, userMarkdown: '合成人工备注', status: 'reviewed' },
    ]);
    assert.match(document.body.textContent!, /已审阅归档/);
    assert.equal(document.querySelector<HTMLAnchorElement>('a[download]')!.download, '2026-W47.md');
  } finally {
    await act(async () => root.unmount());
  }
});

test('PB03 App routes weekly reminder to its scheduled week and retains unrelated query and hash', async () => {
  window.history.replaceState({ appPage: 'automation' }, '', '/?keep=pb03#local');
  const reads: string[] = [];
  globalThis.fetch = (async (input) => {
    const url = String(input);
    reads.push(url);
    if (url === '/api/stats')
      return Response.json({
        rawCount: 0,
        wikiCount: 0,
        thisWeekNewCount: 0,
        pendingConfirmationCount: 0,
        openAuditCount: 0,
        promptCount: 0,
        weekStartsOn: '',
      });
    if (url === '/api/automation/status')
      return Response.json({
        paused: false,
        scheduler: { healthy: true },
        failuresLast24Hours: 0,
        nextRunAt: null,
        writeToken: 'synthetic-token',
        instance: { mode: 'development', pid: 1, port: 0 },
      });
    if (url.startsWith('/api/automation/reminders?')) return Response.json(reminders());
    if (url === '/api/automation/knowledge-health') return Response.json({});
    if (url === '/api/settings/llm') return Response.json({ enabled: false });
    if (url.endsWith('/session')) return Response.json({ writeToken: 'synthetic-token' });
    if (url.endsWith('/sources')) return Response.json({ blueprints: [], workItems: [], errors: [] });
    if (url === '/api/weekly-plans/2026-W47')
      return Response.json({
        weekKey: '2026-W47',
        currentWeek: '2026-W48',
        revision: 'synthetic',
        goal: '',
        availableDays: null,
        tasks: [],
        overdueTasks: [],
        departures: [],
        warnings: [],
        summary: { total: 0, done: 0, plannedDays: 0, availableDays: null, overloaded: null },
      });
    return Response.json({ items: [], issues: [] });
  }) as typeof fetch;
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () => root.render(createElement(App)));
    await settle();
    const tab = document.getElementById('automation-tab-inbox')!;
    assert.ok(tab);
    await act(async () => tab.click());
    await click('打开周计划');
    await settle();
    assert.equal(new URLSearchParams(window.location.search).get('blueprintTab'), 'weekly');
    assert.equal(new URLSearchParams(window.location.search).get('week'), '2026-W47');
    assert.equal(new URLSearchParams(window.location.search).get('keep'), 'pb03');
    assert.equal(window.location.hash, '#local');
    assert.equal(document.querySelector('h1')!.textContent, '个人周计划');
    assert.ok(reads.includes('/api/weekly-plans/2026-W47'));
    assert.equal(
      reads.some((url) => url.startsWith('/api/work-items/')),
      false,
    );
  } finally {
    await act(async () => root.unmount());
  }
});
