import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { PlannerStore } from '../services/planner/store.ts';
import type { PlannerCommand } from '../services/planner/types.ts';
import type { WecomInput, WecomPreview } from '../services/planner/wecom-types.ts';
import type { WeeklyTask } from '../services/weekly-plans/types.ts';

const now = new Date('2026-12-27T16:00:00Z');
const day = '2026-12-28';

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-p1c-import-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let tasks: WeeklyTask[] = [];
  const reopen = () =>
    new PlannerStore(root, {
      async plannerSnapshot() {
        return { revision: 'weekly', tasks };
      },
      async execute(): Promise<never> {
        assert.fail('local calendar must leave weekly records intact');
      },
    });
  const store = reopen();
  const view = () => store.get(day, '2027-01-10', now);
  const run = async (command: PlannerCommand) => {
    const { revision, weeklyRevision } = await view();
    return store.execute(
      { baseRevision: revision, baseWeeklyRevision: weeklyRevision, operationId: randomUUID(), command },
      now,
    );
  };
  const preview = (text: string, kind: WecomInput['kind'] = 'task') => store.previewWecom({ text, kind }, now);
  return {
    root,
    store,
    reopen,
    view,
    run,
    preview,
    setTasks: (input: WeeklyTask[]) => {
      tasks = input;
    },
  };
}

function confirmInput(
  text: string,
  preview: WecomPreview,
  selected = preview.rows.filter((row) => row.selected).map((row) => row.index),
) {
  return {
    text,
    kind: 'task' as const,
    revision: preview.revision,
    today: preview.today,
    operationId: randomUUID(),
    selected,
  };
}

test('field blocks retain only titles and starts, and ambiguous times and repeating series require correction', async (t) => {
  const f = await fixture(t);
  const text = [
    '会议主题：区域对齐 [ID:private-source]',
    '日期：12月31日',
    '开始时间：9：05',
    '结束时间：10:15',
    '地点：私人地点',
    '参会人：私人参会人',
    '联系方式：private@example.test',
    '',
    '本周日 联系团队',
    '2026-12-30 21:00-02:00 跨日事项',
    '每周一10:00 明确重复系列',
    '2026-12-31 10:00至2027-01-01 11:00 两日',
    '2026-12-31 9:65 时间写错',
    '标题：销售讨论',
    '时间：2026-12-31 10:00-2026-12-31 11:00',
    '2026-12-31 10:00 每周四 复盘',
  ].join('\n');
  const preview = await f.preview(text);
  assert.deepEqual(
    preview.rows.map(({ index, title, status }) => [index, title, status]),
    [
      [1, '区域对齐', 'new'],
      [9, '联系团队', 'new'],
      [10, '跨日事项', 'invalid'],
      [11, '每周一10:00 明确重复系列', 'invalid'],
      [12, '两日', 'invalid'],
      [13, '时间写错', 'invalid'],
      [14, '销售讨论', 'new'],
      [16, '每周四 复盘', 'invalid'],
    ],
  );
  assert.equal(preview.rows[0].date, '2026-12-31');
  assert.equal(preview.rows[0].time, '09:05');
  assert.match(preview.rows[0].message, /开始时间/);
  assert.equal(preview.rows[1].date, '2027-01-03');
  const request = confirmInput(text, preview);
  assert.equal((await f.store.confirmWecom(request, now)).added, 3);
  const persisted = await readFile(path.join(f.root, 'state', 'planner', 'calendar.json'), 'utf8');
  for (const privateField of [
    '私人地点',
    '私人参会人',
    'private@example.test',
    'private-source',
    '10:15',
    '跨日事项',
  ]) {
    assert.ok(!persisted.includes(privateField));
  }
});

test('weekday annotations agree with the date, marker-only lines are separate prefixes, and bare links are discarded', async (t) => {
  const f = await fixture(t);
  const text = [
    '2026-12-28（周一） 10:00 产品访谈 https://example.test/confidential',
    '[ID:another]',
    '主题：业务演示',
    '时间：2026年12月28日(Mon.) 14:30-15:30',
    '邀请人：产品同事',
    '[ID:cancel] [已取消]',
    '2026-12-28（周二） 10:00 矛盾星期',
    '2026-12-28 (不明字段) 10:00 不能按全天',
  ].join('\n');
  const preview = await f.preview(text);
  assert.deepEqual(
    preview.rows.map(({ index, status, time }) => [index, status, time]),
    [
      [1, 'new', '10:00'],
      [2, 'new', '14:30'],
      [6, 'cancelled', null],
      [7, 'invalid', '10:00'],
      [8, 'invalid', null],
    ],
  );
  assert.deepEqual(
    preview.rows.slice(0, 2).map(({ title }) => title),
    ['产品访谈', '业务演示'],
  );
  await f.store.confirmWecom(confirmInput(text, preview), now);
  const repeated = await f.preview('2026-12-29 14:30 更新演示 [ID:another]');
  assert.equal(repeated.rows[0].previous?.title, '业务演示');
});

test('the original no-ID import is recognized after a hand edit and can be added after an explicit removal', async (t) => {
  const f = await fixture(t);
  const text = '明天 9:00 读客户记录';
  await f.store.confirmWecom(confirmInput(text, await f.preview(text)), now);
  const [entry] = (await f.view()).items;
  await f.run({ type: 'edit', id: entry.id, title: '已补上用户标题', kind: 'task', time: '10:00', date: day });
  const repeated = await f.preview('2026-12-29 09:00 读客户记录');
  assert.equal(repeated.rows[0].status, 'existing');
  assert.equal(repeated.rows[0].action, null);
  assert.equal((await f.view()).items[0].title, '已补上用户标题');
  await f.run({ type: 'remove', id: entry.id });
  assert.equal((await f.preview(text)).rows[0].status, 'new');
});

test('attachments cannot hide cancellation or contradictory source and instance markers', async (t) => {
  const f = await fixture(t);
  const seeded = [
    '明天 9:00 跟进试点 [ID:a01]',
    '明天 9:00 第一场 [ID:series] [实例:2026-12-29]',
    '明天 9:00 第二场 [ID:series] [实例:2027-01-05]',
  ].join('\n');
  await f.store.confirmWecom(confirmInput(seeded, await f.preview(seeded)), now);
  const cases = [
    { text: '明天 09:00 例会 地点：上海 [ID:b01] [已取消]', status: 'cancelled', action: null },
    { text: '明天 10:00 新标题 [ID:a01] 地点：上海 [ID:b02]', status: 'invalid', action: null },
    { text: '主题：新标题 [ID:a01]\n时间：明天 10:00\n地点：上海 [ID:b02]', status: 'invalid', action: null },
    {
      text: '明天 10:00 新标题 [ID:series] [实例:2026-12-29] 地点：上海 [实例:2027-01-05]',
      status: 'invalid',
      action: null,
    },
    { text: '明天 10:00 新标题 [ID:a01] 地点：上海 [已取消', status: 'invalid', action: null },
    { text: '明天 10:00 新标题 https://example.test/[ID:a01]', status: 'invalid', action: null },
    { text: '地点：上海 [ID:a01]\n明天 10:00 无关联新行', status: 'invalid', action: null },
  ];
  for (const { text, status, action } of cases) {
    const preview = await f.preview(text);
    assert.deepEqual(
      [preview.rows[0].status, preview.rows[0].action, preview.rows[0].selected],
      [status, action, false],
      text,
    );
    await assert.rejects(f.store.confirmWecom(confirmInput(text, preview, [1]), now), { status: 409 });
  }
  const contradictory = '明天 10:00 新标题 [ID:a01] 地点：上海 [ID:b02]\n明天 9:00 新加 [ID:b02]';
  assert.equal((await f.preview(contradictory)).rows[1].action, null);
  const cancel = '会议标题：第二场 [ID:series]\n开始时间：明天 9:00\n会议地点：上海 [实例:2027-01-05] [已取消]';
  const cancelPreview = await f.preview(cancel);
  assert.deepEqual(
    [
      cancelPreview.rows[0].status,
      cancelPreview.rows[0].action,
      cancelPreview.rows[0].selected,
      cancelPreview.rows[0].previous?.title,
    ],
    ['cancelled', 'remove', false, '第二场'],
  );
  assert.equal((await f.store.confirmWecom(confirmInput(cancel, cancelPreview, [1]), now)).removed, 1);
  assert.deepEqual(
    (await f.view()).items.map(({ title }) => title),
    ['跟进试点', '第一场'],
  );
});

test('ambiguous meridiems, overflowing date digits and trailing recurrence remain unselectable', async (t) => {
  const f = await fixture(t);
  const text = [
    '今天 9:00 PM 例会',
    '今天 9:00(AM) 例会',
    '今天 9:00–10:00 p.m. 例会',
    '2026-12-280 例会',
    '今天 09:00 例会 每周重复',
    '今天 09:00 正常例会',
  ].join('\n');
  const preview = await f.preview(text);
  assert.deepEqual(
    preview.rows.map(({ status, action, selected }) => [status, action, selected]),
    [
      ['invalid', null, false],
      ['invalid', null, false],
      ['invalid', null, false],
      ['invalid', null, false],
      ['invalid', null, false],
      ['new', 'add', true],
    ],
  );
  assert.equal((await f.store.confirmWecom(confirmInput(text, preview), now)).added, 1);
  assert.deepEqual(
    (await f.view()).items.map(({ title }) => title),
    ['正常例会'],
  );
});

test('a change of kind for the same source is shown in both directions and only applied when selected', async (t) => {
  const f = await fixture(t);
  const text = '今天 9:00 例会 [ID:kinds]';
  const initial = await f.preview(text, 'meeting');
  await f.store.confirmWecom({ ...confirmInput(text, initial), kind: 'meeting' }, now);
  const toTask = await f.preview(text);
  assert.deepEqual(
    toTask.rows.map(({ status, action, selected }) => [status, action, selected]),
    [['changed', 'update', false]],
  );
  assert.match(toTask.rows[0].message, /日程.*待办/u);
  assert.equal((await f.view()).items[0].kind, 'meeting');
  await f.store.confirmWecom(confirmInput(text, toTask, [1]), now);
  assert.equal((await f.view()).items[0].kind, 'task');
  const toMeeting = await f.preview(text, 'meeting');
  assert.equal(toMeeting.rows[0].selected, false);
  assert.match(toMeeting.rows[0].message, /待办.*日程/u);
});

test('source changes and cancellations protect hand edits and completion history and respect local order', async (t) => {
  const f = await fixture(t);
  const text = [
    '2026-12-28 9:00 核对表格 [ID:sheet]',
    '2026-12-28 10:00 工具工作 [ID:tools]',
    '2026-12-28 11:00 可取消会议 [ID:cancel]',
    '2026-12-28 12:00 已勾选会议 [ID:done]',
    '2026-12-28 14:00 周会 [ID:series] [实例:2026-12-28]',
    '2026-12-28 14:00 周会 [ID:series] [实例:2027-01-04]',
  ].join('\n');
  assert.equal((await f.store.confirmWecom(confirmInput(text, await f.preview(text)), now)).added, 6);
  const [sheet, tools, cancel, done, firstInstance, secondInstance] = (await f.view()).items;
  const { id: existing } = await f.run({ type: 'create', title: '先排好的安排', date: '2026-12-29' });
  await f.run({
    type: 'order',
    date: day,
    ids: [done.id, cancel.id, sheet.id, tools.id, firstInstance.id, secondInstance.id],
  });
  await f.run({ type: 'edit', id: tools.id, title: '用户已改', date: day, kind: 'task', time: tools.time });
  await f.run({ type: 'complete', id: done.id, done: true });
  await f.run({ type: 'complete', id: done.id, done: false });
  const changed = [
    '2026-12-28 9:30 核对表格 [ID:sheet]',
    '2026-12-29 10:00 工具工作 [ID:tools]',
    '[ID:cancel] [已取消]',
    '[ID:done] [已取消]',
    '2026-12-29 14:00 周会 [ID:series] [实例:2027-01-04]',
  ].join('\n');
  const preview = await f.preview(changed);
  assert.deepEqual(
    preview.rows.map(({ status, action, selected }) => [status, action, selected]),
    [
      ['changed', 'update', false],
      ['conflict', null, false],
      ['cancelled', 'remove', false],
      ['conflict', null, false],
      ['changed', 'update', false],
    ],
  );
  assert.deepEqual(preview.rows[0].previous, { title: '核对表格', date: day, time: '09:00' });
  assert.deepEqual(preview.rows[2].previous, { title: '可取消会议', date: day, time: '11:00' });
  const request = confirmInput(changed, preview, [1, 3, 5]);
  const [result, retry] = await Promise.all([f.store.confirmWecom(request, now), f.store.confirmWecom(request, now)]);
  assert.deepEqual(result, { added: 0, updated: 2, removed: 1, pending: 0, skipped: 2, replayed: false });
  assert.deepEqual(retry, { ...result, replayed: true });
  assert.deepEqual(await f.reopen().confirmWecom(request, new Date('2027-01-10')), retry);
  assert.deepEqual(
    (await f.view()).items.map(({ id, title, time }) => [id, title, time]),
    [
      [done.id, '已勾选会议', '12:00'],
      [sheet.id, '核对表格', '09:30'],
      [tools.id, '用户已改', '10:00'],
      [firstInstance.id, '周会', '14:00'],
      [existing, '先排好的安排', null],
      [secondInstance.id, '周会', '14:00'],
    ],
  );
});

test('duplicate or conflicted rows cannot bypass per-row selection or a stale preview', async (t) => {
  const f = await fixture(t);
  await f.run({ type: 'create', title: '手排既有', date: day, time: '09:00' });
  const text = [
    '今天 9:00 手排既有',
    '明天 9:00 手排既有',
    '明天 10:00 可新增',
    '明天 10:00 可新增',
    '明天 独立来源 [ID:x1]',
    '[ID:x1] [已取消]',
    '明天 周会 [实例:2026-12-29]',
    '[ID:unknown] [已取消]',
  ].join('\n');
  const preview = await f.preview(text);
  assert.deepEqual(
    preview.rows.map(({ status, action, selected }) => [status, action, selected]),
    [
      ['existing', null, false],
      ['review', 'add', false],
      ['new', 'add', true],
      ['existing', null, false],
      ['conflict', null, false],
      ['conflict', null, false],
      ['invalid', null, false],
      ['cancelled', null, false],
    ],
  );
  await assert.rejects(f.store.confirmWecom(confirmInput(text, preview, [3, 4]), now), { status: 409 });
  const request = confirmInput(text, preview, [2, 3]);
  await assert.rejects(f.store.confirmWecom({ ...request, text: text.replace('可新增', '不在预览里') }, now), {
    status: 409,
  });
  await assert.rejects(f.store.confirmWecom(request, new Date('2026-12-28T16:00:00Z')), { status: 409 });
  await f.run({ type: 'create', title: '另一人更新', date: day });
  await assert.rejects(f.store.confirmWecom(request, now), { status: 409 });
  const updated = confirmInput(text, await f.preview(text), [3]);
  assert.equal((await f.store.confirmWecom(updated, now)).added, 1);
  await assert.rejects(f.store.confirmWecom({ ...updated, selected: [2] }, now), { status: 409 });
  const refreshed = await f.preview(text);
  assert.equal(refreshed.rows[2].status, 'existing');
  assert.deepEqual(
    (await f.view()).items.map(({ title }) => title),
    ['手排既有', '另一人更新', '可新增'],
  );
});

test('the same scheduled weekly task is compared while visible, and a visibility change invalidates its preview', async (t) => {
  const f = await fixture(t);
  const task: WeeklyTask = {
    id: randomUUID(),
    ownerWeek: '2026-W53',
    scheduledWeek: '2026-W53',
    title: '周计划的本地排日',
    expectedOutput: '',
    actualOutput: '',
    estimateDays: 1,
    links: {},
    status: 'todo',
    history: [],
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  f.setTasks([task]);
  await f.run({ type: 'move', id: 'weekly:' + task.id, date: day });
  const text = '今天 周计划的本地排日\n明天 可独立导入';
  const preview = await f.preview(text);
  assert.equal(preview.rows[0].status, 'existing');
  f.setTasks([]);
  await assert.rejects(f.store.confirmWecom(confirmInput(text, preview), now), { status: 409 });
  const fresh = await f.preview('明天 可独立导入');
  assert.ok(!JSON.stringify(fresh).includes(task.title));
  await f.store.confirmWecom(confirmInput('明天 可独立导入', fresh), now);
  assert.deepEqual(await f.store.localCompletions(), []);
});

test('local completions report actual completion time independently of the planned date', async (t) => {
  const f = await fixture(t);
  const { id } = await f.run({ type: 'create', title: '已核对', date: '2026-12-15' });
  assert.ok(id);
  assert.deepEqual(await f.store.localCompletions(), []);
  await f.run({ type: 'complete', id, done: true });
  assert.deepEqual(await f.reopen().localCompletions(), [
    { id, title: '已核对', kind: 'task', completedAt: now.toISOString() },
  ]);
  await f.run({ type: 'complete', id, done: false });
  assert.deepEqual(await f.store.localCompletions(), []);
});

test('multiline preview is read-only and confirmation saves just the chosen scheduled and pending entries', async (t) => {
  const f = await fixture(t);
  const input = {
    kind: 'meeting',
    text: '2026-12-28 14:30-15:30 运营复盘\n12月29日 全天 整理访谈\n明天 9:00 跟进试点\n下周三 10:00 查看数据\n待定事项\n2026-02-29 不可用',
  } satisfies WecomInput;
  const preview = await f.store.previewWecom(input, now);
  assert.equal(preview.today, day);
  assert.deepEqual(
    preview.rows.map(({ index, title, date, time, status, action, selected }) => [
      index,
      title,
      date,
      time,
      status,
      action,
      selected,
    ]),
    [
      [1, '运营复盘', day, '14:30', 'new', 'add', true],
      [2, '整理访谈', '2026-12-29', null, 'new', 'add', true],
      [3, '跟进试点', '2026-12-29', '09:00', 'new', 'add', true],
      [4, '查看数据', '2027-01-06', '10:00', 'new', 'add', true],
      [5, '待定事项', null, null, 'review', 'pending', false],
      [6, '不可用', null, null, 'invalid', null, false],
    ],
  );
  assert.deepEqual(await readdir(f.root), []);
  assert.deepEqual(
    await f.store.confirmWecom(
      {
        ...input,
        revision: preview.revision,
        today: preview.today,
        operationId: randomUUID(),
        selected: [1, 3, 5],
      },
      now,
    ),
    { added: 2, updated: 0, removed: 0, pending: 1, skipped: 3, replayed: false },
  );
  const view = await f.view();
  assert.deepEqual(
    view.items.map(({ title, imported }) => [title, imported]),
    [
      ['运营复盘', true],
      ['跟进试点', true],
    ],
  );
  assert.deepEqual(view.stats, { todayOpen: 1, todayMeetings: 1, weekDone: 0 });
  const pending = view.pending?.[0];
  assert.ok(pending);
  assert.deepEqual(pending, { id: pending.id, title: '待定事项', time: null, kind: 'meeting' });
  await f.run({ type: 'move', id: pending.id, date: day });
  assert.deepEqual((await f.view()).pending ?? [], []);
  assert.deepEqual(
    (await f.view()).items.filter(({ date }) => date === day).map(({ title }) => title),
    ['运营复盘', '待定事项'],
  );
  const pendingText = '无需排期就移除';
  await f.store.confirmWecom(confirmInput(pendingText, await f.preview(pendingText), [1]), now);
  const pendingBeforeRemoval = (await f.view()).pending?.[0];
  assert.ok(pendingBeforeRemoval);
  await f.run({ type: 'remove', id: pendingBeforeRemoval.id });
  assert.deepEqual((await f.view()).pending ?? [], []);
  assert.equal((await f.view()).stats.todayOpen, 2);
});
