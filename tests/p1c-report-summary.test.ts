import assert from 'node:assert/strict';
import test from 'node:test';
import { PersonalWeeklyStore } from '../services/planner/personal-weekly.ts';
import type { WeeklyTask } from '../services/weekly-plans/types.ts';
import { fixture } from './support/pb02-fixture.ts';

const completedAt = '2026-12-30T06:00:00.000Z';
const clock = () => Date.parse('2026-12-30T07:00:00.000Z');

test('P1c captures all seven independent topics in five lines and describes meetings as checked', async (t) => {
  const f = await fixture(t);
  const items = [
    '复核进销存数据',
    '梳理客户反馈',
    '校正报表口径',
    '整理访谈提纲',
    '更新试点材料',
    '提交灰度方案',
    '周度同步会',
  ].map((title, index) => ({
    id: 'report-entry-' + index,
    title,
    completedAt,
    kind: index === 6 ? ('meeting' as const) : ('task' as const),
  }));
  const report = new PersonalWeeklyStore(
    f.root,
    {
      planner: { localCompletions: async () => items },
      weeklyPlans: f.store,
      workItems: { scanForWeeklyReview: async () => ({ items: [], issues: [] }) },
      raws: { sourceSummary: async () => undefined },
    },
    clock,
  );

  const preview = await report.get();
  assert.equal(preview.lines.length, 5);
  const output = preview.lines.join('\n');
  for (const { title } of items) assert.ok(output.includes(title), '周报摘要遗漏 ' + title);
  assert.match(output, /已勾选[^\n]*周度同步会/u);
  assert.doesNotMatch(output, /出席|参加/u);
  assert.equal(preview.facts.length, 7);
});

test('P1c records counts for larger summaries and treats a linked closure as evidence for its theme', async (t) => {
  const f = await fixture(t);
  const workId = 'linked-work';
  const weekKey = '2026-W53';
  const tasks = ['梳理需求', '核对数据', '确认指标'].map((title, index): WeeklyTask => ({
    id: 'linked-task-' + index,
    ownerWeek: weekKey,
    scheduledWeek: weekKey,
    title,
    expectedOutput: '',
    actualOutput: index === 0 ? '可执行需求清单' : '',
    estimateDays: 1,
    status: 'done',
    links: { workItemId: workId },
    createdAt: completedAt,
    updatedAt: completedAt,
    history: [
      {
        at: completedAt,
        type: 'update_task',
        operationId: 'done-' + index,
        fromWeek: weekKey,
        changes: { status: { from: 'doing', to: 'done' } },
      },
    ],
  }));
  const report = new PersonalWeeklyStore(
    f.root,
    {
      planner: {
        localCompletions: async () =>
          Array.from({ length: 12 }, (_, index) => ({
            id: 'local-' + index,
            title: '独立事项 ' + (index + 1),
            kind: 'task' as const,
            completedAt,
          })),
      },
      weeklyPlans: { plannerSnapshot: async () => ({ revision: 'same', tasks }) },
      workItems: {
        scanForWeeklyReview: async () => ({
          items: [
            {
              id: workId,
              kind: 'customer_issue',
              title: '相关关闭记录',
              status: 'closed',
              followUpOn: undefined,
              createdAt: completedAt,
              rawIds: [],
              closedAt: [completedAt],
            },
          ],
          issues: [],
        }),
      },
      raws: { sourceSummary: async () => undefined },
    },
    clock,
  );
  const preview = await report.get();
  assert.equal(preview.lines.length, 5);
  assert.match(preview.lines[0]!, /等\s*3\s*项.*可执行需求清单/u);
  assert.match(preview.lines[4]!, /等\s*9\s*项/u);
  assert.doesNotMatch(preview.lines.join(), /相关关闭记录/u);
  assert.equal(preview.facts.length, 16);
  assert.ok(preview.facts.some(({ title }) => title === '相关关闭记录'));
});
