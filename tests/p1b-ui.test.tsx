import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import type { PlannerItem, PlannerRequest, PlannerView } from '../services/planner/types.ts';
import { todaySources, type TodayResponse } from '../services/home/today-model.ts';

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

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { HomeCalendarSection } = await import('../app/pages/home/HomeCalendarSection.tsx');
const today = {
  dateKey: '2026-12-28',
  currentWeek: '2026-W53',
  sources: Object.fromEntries(todaySources.map((source) => [source, { status: 'ok' }])),
  buckets: {},
} satisfies TodayResponse;
const tomorrow = '2026-12-29';

function setup(t: TestContext, overrides: Partial<PlannerView> = {}) {
  let view: PlannerView = {
    from: today.dateKey,
    to: '2027-01-03',
    today: today.dateKey,
    revision: 'before',
    weeklyRevision: 'weekly-before',
    items: [],
    overdue: [],
    unscheduled: [],
    stats: { todayOpen: 0, todayMeetings: 0, weekDone: 0 },
    ...overrides,
  };
  const original = globalThis.fetch;
  const writes: PlannerRequest[] = [];
  let read: ((url: URL) => Response | Promise<Response>) | undefined;
  let write: (request: PlannerRequest) => Response | Promise<Response> = () => Response.json({ replayed: false });
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), dom.window.location.href);
    if (url.pathname === '/api/planner') {
      return read
        ? read(url)
        : Response.json({
            ...view,
            from: url.searchParams.get('from'),
            to: url.searchParams.get('to'),
            items: view.items.filter(
              ({ date }) => date >= url.searchParams.get('from')! && date <= url.searchParams.get('to')!,
            ),
          });
    }
    if (url.pathname === '/api/weekly-plans/session') return Response.json({ writeToken: 'sample-token' });
    if (url.pathname === '/api/planner/commands') {
      assert.equal(init?.method, 'POST');
      assert.equal(new Headers(init?.headers).get('x-fmcg-weekly-plan-token'), 'sample-token');
      const request = JSON.parse(String(init?.body)) as PlannerRequest;
      writes.push(request);
      return write(request);
    }
    throw Error('Unexpected request ' + url.pathname);
  };
  const root = createRoot(document.getElementById('root')!);
  t.after(async () => {
    await act(async () => root.unmount());
    globalThis.fetch = original;
  });
  return {
    writes,
    update: (values: Partial<PlannerView>) => (view = { ...view, ...values }),
    onRead: (get: typeof read) => (read = get),
    onWrite: (post: typeof write) => (write = post),
    render: () =>
      act(async () =>
        root.render(
          <HomeCalendarSection today={today} todayError="" lastRefreshedAt={null} sourceErrors={[]} actions={null} />,
        ),
      ),
  };
}

function item(id: string, title: string, date = tomorrow): PlannerItem {
  return { id, title, date, source: 'local', kind: 'task', time: null, done: false, completedAt: null };
}

function button(name: string, parent: ParentNode = document) {
  const result = [...parent.querySelectorAll('button')].find(
    (candidate) => candidate.getAttribute('aria-label') === name || candidate.textContent?.trim() === name,
  );
  assert.ok(result, name);
  return result;
}
const click = (name: string, parent?: ParentNode) => act(async () => button(name, parent).click());
const quickTitle = () => document.querySelector<HTMLInputElement>('input[aria-label="事项标题"]')!;
const weekCell = (date: string) => document.querySelector<HTMLElement>('.home-focus-week [data-date="' + date + '"]')!;
const text = () => document.body.textContent!;
const submit = (input: HTMLInputElement) => input.form!.requestSubmit();
function inputValue(input: HTMLInputElement, value: string) {
  return act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
}

test('从空周历格进入时标题获得焦点，单行提交只创建一次选中日的全天安排', async (t) => {
  const ui = setup(t);
  let release!: (result: Response) => void;
  ui.onWrite(() => new Promise((resolve) => (release = resolve)));
  await ui.render();
  assert.equal(ui.writes.length, 0);
  await act(async () => weekCell(tomorrow).querySelector('button')!.click());
  assert.equal(document.activeElement, quickTitle());
  await inputValue(quickTitle(), '  核对报价  ');
  await act(async () => {
    submit(quickTitle());
    submit(quickTitle());
  });
  assert.equal(ui.writes.length, 1);
  assert.deepEqual(ui.writes[0].command, { type: 'create', title: '核对报价', date: tomorrow });
  assert.equal(ui.writes[0].baseRevision, 'before');
  ui.update({ revision: 'after', items: [item('first', '核对报价')] });
  await act(async () => release(Response.json({ replayed: false, id: 'first' })));
  assert.equal(quickTitle().value, '');
  assert.match(weekCell(tomorrow).textContent!, /核对报价/);
  assert.match(text(), /已添加/);
});

test('日视图按时间浏览，重点仍按手排，完成后可从日历恢复', async (t) => {
  const first = { ...item('first', '下午核算'), time: '15:00' };
  const second = { ...item('second', '晨会'), time: '09:00', kind: 'meeting' as const };
  let items = [first, second];
  const ui = setup(t, { items });
  ui.onWrite(({ command }) => {
    if (command.type === 'order') items = command.ids.map((id) => items.find((entry) => entry.id === id)!);
    if (command.type === 'complete')
      items = items.map((entry) => (entry.id === command.id ? { ...entry, done: command.done } : entry));
    ui.update({ revision: 'written', items });
    return Response.json({ replayed: false });
  });
  await ui.render();
  await act(async () => weekCell(tomorrow).querySelector('button')!.click());
  await click('日');
  const focus = () => document.querySelector('.home-planner-focus')!;
  assert.match(document.querySelector('.home-focus-day')!.textContent!, /晨会.*下午核算/);
  assert.match(focus().textContent!, /下午核算.*晨会/);
  await click('上移「晨会」');
  assert.deepEqual(ui.writes[0].command, { type: 'order', date: tomorrow, ids: ['second', 'first'] });
  assert.match(focus().textContent!, /晨会.*下午核算/);
  await act(async () => document.querySelector<HTMLInputElement>('input[aria-label="完成「晨会」"]')!.click());
  assert.doesNotMatch(focus().textContent!, /晨会/);
  await click('晨会，已完成', document.querySelector('.home-focus-day')!);
  await click('恢复待办');
  assert.deepEqual(
    ui.writes.map(({ command }) => command.type),
    ['order', 'complete', 'complete'],
  );
  assert.match(focus().textContent!, /晨会/);
});

test('周任务跨周需要确认，取消零写，部分失败重读后可再次安排日期', async (t) => {
  const original = { id: 'weekly:wk', title: '核对旧周账', scheduledWeek: '2026-W52' };
  const ui = setup(t, { unscheduled: [original] });
  ui.onWrite(({ command }) => {
    assert.equal(command.type, 'move');
    if (command.confirmCarry) {
      ui.update({ weeklyRevision: 'carried', unscheduled: [{ ...original, scheduledWeek: '2026-W53' }] });
      return Response.json({ error: { code: 'PLANNER_CARRY_PARTIAL' } }, { status: 409 });
    }
    ui.update({
      revision: 'scheduled',
      items: [{ ...item(original.id, original.title, today.dateKey), source: 'weekly', scheduledWeek: '2026-W53' }],
      unscheduled: [],
    });
    return Response.json({ replayed: false });
  });
  await ui.render();
  await act(async () => document.querySelector<HTMLElement>('.home-planner-pool summary')!.click());
  await click('排日「核对旧周账」');
  await click('保存');
  assert.match(text(), /从 2026-W52 顺延到 2026-W53/);
  await click('取消');
  assert.equal(ui.writes.length, 0);
  await click('保存');
  await click('确认顺延');
  assert.deepEqual(ui.writes[0].command, { type: 'move', id: original.id, date: today.dateKey, confirmCarry: true });
  assert.match(text(), /周任务已顺延，日期未保存/);
  assert.equal(document.querySelector<HTMLInputElement>('.home-planner-editor input[type=date]')!.value, today.dateKey);
  await click('保留我的修改，继续编辑');
  await click('保存');
  assert.equal(ui.writes[1].baseWeeklyRevision, 'carried');
  assert.deepEqual(ui.writes[1].command, { type: 'move', id: original.id, date: today.dateKey });
  assert.match(weekCell(today.dateKey).textContent!, /核对旧周账/);
});

test('历史日周只列所看周任务，跨月网格含首尾周，区间外逾期任务仍可见', async (t) => {
  const ui = setup(t);
  const tasks = [
    { id: 'weekly:48', title: '更早逾期', scheduledWeek: '2026-W48' },
    { id: 'weekly:49', title: '月格首周', scheduledWeek: '2026-W49' },
    { id: 'weekly:51', title: '历史周任务', scheduledWeek: '2026-W51' },
    { id: 'weekly:52', title: '随后逾期', scheduledWeek: '2026-W52' },
    { id: 'weekly:53', title: '当前周任务', scheduledWeek: '2026-W53' },
  ];
  ui.onRead((url) => {
    const from = url.searchParams.get('from')!;
    const to = url.searchParams.get('to')!;
    return Response.json({
      from,
      to,
      today: today.dateKey,
      revision: 'before',
      weeklyRevision: 'weekly-before',
      items: [],
      overdue: [],
      unscheduled: tasks.filter((task) => task.scheduledWeek < '2026-W53' || to >= today.dateKey),
      stats: { todayOpen: 0, todayMeetings: 0, weekDone: 0 },
    } satisfies PlannerView);
  });
  const groups = () => [...document.querySelectorAll('.home-focus-unscheduled > section')];
  const entries = () =>
    groups().map((group) => [...group.querySelectorAll('li button')].map((entry) => entry.getAttribute('aria-label')));
  const headings = () => groups().map((group) => group.querySelector('h3')?.textContent);
  await ui.render();
  await act(async () => document.querySelector<HTMLElement>('.home-planner-pool summary')!.click());
  assert.deepEqual(entries(), [
    ['排日「当前周任务」'],
    ['排日「更早逾期」', '排日「月格首周」', '排日「历史周任务」', '排日「随后逾期」'],
  ]);
  await click('上一期');
  await click('上一期');
  const historical = [['排日「历史周任务」'], ['排日「更早逾期」', '排日「月格首周」', '排日「随后逾期」']];
  assert.deepEqual(entries(), historical);
  assert.deepEqual(headings(), ['所看周未排日', '其他逾期未排日']);
  await click('日');
  assert.deepEqual(entries(), historical);
  assert.deepEqual(headings(), ['所看周未排日', '其他逾期未排日']);
  await click('月');
  assert.deepEqual(entries(), [
    ['排日「月格首周」', '排日「历史周任务」', '排日「随后逾期」', '排日「当前周任务」'],
    ['排日「更早逾期」'],
  ]);
  assert.deepEqual(headings(), ['月历所含各周未排日', '其他逾期未排日']);
  await click('今天');
  await click('周');
  assert.deepEqual(headings(), ['本周未排日', '其他逾期未排日']);
  assert.equal(ui.writes.length, 0);
});

test('写入冲突保留标题并刷新，只有再次提交才会使用新版本', async (t) => {
  const ui = setup(t);
  ui.onWrite(() => {
    ui.update({ revision: 'changed-elsewhere' });
    return Response.json({ error: { code: 'PLANNER_CONFLICT' } }, { status: 409 });
  });
  await ui.render();
  await inputValue(quickTitle(), '保持这项输入');
  await act(async () => submit(quickTitle()));
  assert.equal(quickTitle().value, '保持这项输入');
  assert.match(text(), /安排已更新/);
  assert.equal(ui.writes.length, 1);
  ui.onWrite(() => Response.json({ replayed: false }));
  await act(async () => submit(quickTitle()));
  assert.equal(ui.writes.length, 2);
  assert.equal(ui.writes[1].baseRevision, 'changed-elsewhere');
  assert.notEqual(ui.writes[1].operationId, ui.writes[0].operationId);
});

test('编辑冲突并排保留输入和最新记录，明确选择后才允许修改或移除', async (t) => {
  const entry = item('first', '原事项', today.dateKey);
  const latest = { ...entry, title: '同事更新的事项', date: tomorrow, time: '14:30', kind: 'meeting' as const };
  const ui = setup(t, { items: [entry] });
  ui.onWrite(() => {
    ui.update({ revision: 'changed-elsewhere', items: [latest] });
    return Response.json({ error: { code: 'PLANNER_CONFLICT' } }, { status: 409 });
  });
  await ui.render();
  await click('原事项', weekCell(today.dateKey));
  const editTitle = () => document.querySelector<HTMLInputElement>('.home-planner-editor input:not([type])')!;
  await inputValue(editTitle(), '我的修改');
  await click('保存');
  assert.equal(ui.writes.length, 1);
  assert.equal(editTitle().value, '我的修改');
  assert.match(document.querySelector('.home-planner-conflict')!.textContent!, /同事更新的事项.*12月29日.*14:30.*会议/);
  assert.equal(button('移除安排').disabled, true);
  assert.equal(button('标记完成').disabled, true);
  await click('载入最新内容');
  assert.equal(editTitle().value, '同事更新的事项');
  assert.equal(document.querySelector<HTMLInputElement>('.home-planner-editor input[type=time]')!.value, '14:30');
  assert.equal(ui.writes.length, 1);
  await click('移除安排');
  await click('取消');
  assert.equal(ui.writes.length, 1);
});

test('撤权后迟到的日历读取无法恢复标题，未提交的速记可保留', async (t) => {
  const hidden = item('private', '已失权的安排', today.dateKey);
  const ui = setup(t, { items: [hidden] });
  await ui.render();
  await inputValue(quickTitle(), '尚未保存的输入');
  assert.match(text(), /已失权的安排/);
  let late!: () => void;
  ui.onRead((url) => {
    if (url.searchParams.get('from') === '2026-11-30')
      return new Promise<Response>((resolve) => {
        late = () =>
          resolve(
            Response.json({
              from: '2026-11-30',
              to: '2027-01-03',
              today: today.dateKey,
              revision: 'old',
              weeklyRevision: 'old',
              items: [hidden],
              overdue: [],
              unscheduled: [],
              stats: { todayOpen: 1, todayMeetings: 0, weekDone: 0 },
            } satisfies PlannerView),
          );
      });
    return Response.json({}, { status: 403 });
  });
  await click('月');
  assert.doesNotMatch(text(), /已失权的安排/);
  await click('日');
  assert.match(text(), /日历访问权限已失效/);
  await act(async () => late());
  assert.doesNotMatch(text(), /已失权的安排/);
  assert.equal(quickTitle().value, '尚未保存的输入');
  assert.equal(ui.writes.length, 0);
});

test('桌面拖放把同一安排移到新日期，移除需要另行确认', async (t) => {
  let current = item('drag-me', '拖动同一项', today.dateKey);
  const ui = setup(t, { items: [current] });
  ui.onWrite(({ command }) => {
    if (command.type === 'move') {
      current = { ...current, date: command.date };
      ui.update({ revision: 'moved', items: [current] });
    }
    if (command.type === 'remove') ui.update({ revision: 'removed', items: [] });
    return Response.json({ replayed: false });
  });
  const dataTransfer = { effectAllowed: '', dropEffect: '', setData() {} };
  const drag = (element: Element, type: string) => {
    const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
    return act(async () => element.dispatchEvent(event));
  };
  await ui.render();
  await drag(button('拖动同一项', weekCell(today.dateKey)), 'dragstart');
  await drag(weekCell(tomorrow), 'dragover');
  assert.equal(dataTransfer.dropEffect, 'move');
  await drag(weekCell(tomorrow), 'drop');
  assert.deepEqual(ui.writes[0].command, { type: 'move', id: current.id, date: tomorrow });
  assert.doesNotMatch(weekCell(today.dateKey).textContent!, /拖动同一项/);
  assert.match(weekCell(tomorrow).textContent!, /拖动同一项/);
  await click('拖动同一项', weekCell(tomorrow));
  await click('移除安排');
  assert.equal(ui.writes.length, 1);
  await click('确认移除');
  assert.deepEqual(ui.writes[1].command, { type: 'remove', id: current.id });
  assert.doesNotMatch(text(), /拖动同一项/);
});

test('保存结果未知时，同样的再次提交复用原操作编号', async (t) => {
  const ui = setup(t);
  ui.onWrite(() => {
    ui.update({ revision: 'maybe-committed', items: [item('existing', '同一条速记', today.dateKey)] });
    throw Error('readback interrupted');
  });
  await ui.render();
  await inputValue(quickTitle(), '同一条速记');
  await act(async () => submit(quickTitle()));
  assert.match(text(), /无法确认保存结果/);
  assert.equal(quickTitle().value, '同一条速记');
  ui.onWrite(() => Response.json({ replayed: true, id: 'existing' }));
  await act(async () => submit(quickTitle()));
  assert.deepEqual(ui.writes[0], ui.writes[1]);
  assert.equal(quickTitle().value, '');
});
