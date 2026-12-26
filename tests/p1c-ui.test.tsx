import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import type { PersonalWeekly } from '../services/planner/personal-types';
import type { PlannerRequest, PlannerView } from '../services/planner/types';
import type { WecomConfirm, WecomPreview } from '../services/planner/wecom-types';
import { todaySources, type TodayResponse } from '../services/home/today-model';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
for (const [name, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  Event: dom.window.Event,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
dom.window.HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute('open', '');
};
dom.window.HTMLDialogElement.prototype.close = function () {
  this.removeAttribute('open');
};
test.after(() => dom.window.close());

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { HomeCalendarSection } = await import('../app/pages/home/HomeCalendarSection');
const today = {
  dateKey: '2026-12-28',
  currentWeek: '2026-W53',
  sources: Object.fromEntries(todaySources.map((source) => [source, { status: 'ok' }])),
  buckets: {},
} satisfies TodayResponse;

const report: PersonalWeekly = {
  weekKey: '2026-W53',
  start: '2026-12-28',
  end: '2027-01-03',
  partialWeek: true,
  basis: 'basis-1',
  revision: 'revision-1',
  note: '手工已保存内容',
  lines: ['这周完成的事项'],
  facts: [{ id: '1', title: '这周完成的事项', date: '2026-12-28', kind: 'task' }],
  warnings: [],
  changed: false,
};

function setup(t: TestContext) {
  const original = globalThis.fetch;
  const requests: Array<{ url: URL; init?: RequestInit }> = [];
  let handle: (url: URL, init?: RequestInit) => Response | Promise<Response> = (url) => {
    throw Error('Unexpected request ' + url.pathname);
  };
  let planner: PlannerView = {
    from: today.dateKey,
    to: '2027-01-03',
    today: today.dateKey,
    revision: 'planner-1',
    weeklyRevision: 'weekly-1',
    stats: { todayOpen: 0, todayMeetings: 0, weekDone: 0 },
    items: [],
    overdue: [],
    unscheduled: [],
  };
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), dom.window.location.href);
    requests.push({ url, init });
    if (url.pathname === '/api/planner') {
      return Response.json({ ...planner, from: url.searchParams.get('from'), to: url.searchParams.get('to') });
    }
    if (url.pathname === '/api/weekly-plans/session') return Response.json({ writeToken: 'sample-token' });
    return handle(url, init);
  };
  const root = createRoot(document.getElementById('root')!);
  t.after(async () => {
    await act(async () => root.unmount());
    globalThis.fetch = original;
  });
  return {
    requests,
    setPlanner: (value: Partial<PlannerView>) => (planner = { ...planner, ...value }),
    respond: (handler: typeof handle) => (handle = handler),
    render: () =>
      act(async () =>
        root.render(
          <HomeCalendarSection today={today} todayError="" lastRefreshedAt={null} sourceErrors={[]} actions={null} />,
        ),
      ),
  };
}

const dialog = () => document.querySelector('dialog')!;
function button(name: string, parent: ParentNode = document) {
  const result = [...parent.querySelectorAll('button')].find(
    (candidate) => candidate.getAttribute('aria-label') === name || candidate.textContent?.trim() === name,
  );
  assert.ok(result, name);
  return result;
}
const click = (name: string, parent?: ParentNode) => act(async () => button(name, parent).click());
const openWecom = () =>
  act(async () => {
    button('企微导入').focus();
    button('企微导入').click();
    await import('../app/pages/home/WecomImport');
  });
const textarea = () => dialog().querySelector('textarea')!;
function inputText(value: string) {
  return act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea(), value);
    textarea().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
}

test('个人周报按需只读打开，显示上海周的完整日期且可以切到上周', async (t) => {
  const ui = setup(t);
  ui.respond((url) => {
    assert.equal(url.pathname, '/api/planner/personal-weekly');
    return Response.json(
      url.searchParams.get('week') === '2026-W52'
        ? { ...report, weekKey: '2026-W52', start: '2026-12-21', end: '2026-12-27', partialWeek: false }
        : report,
    );
  });
  await ui.render();
  assert.deepEqual(
    ui.requests.map(({ url }) => url.pathname),
    ['/api/planner'],
  );
  await click('周报预览');
  assert.match(dialog().textContent!, /2026-12-28.*2027-01-03/s);
  assert.match(dialog().textContent!, /截至/);
  assert.match(dialog().textContent!, /这周完成的事项/);
  await click('上周', dialog());
  assert.match(dialog().textContent!, /2026-12-21.*2026-12-27/s);
  assert.doesNotMatch(dialog().textContent!, /截至/);
  assert.equal(ui.requests.filter(({ url }) => url.pathname.endsWith('/personal-weekly')).length, 2);
  assert.ok(ui.requests.every(({ init }) => init?.method !== 'POST'));
});

test('周报复制核验同周权限和依据，只能复制最新结果并保留未保存的个人输入', async (t) => {
  const ui = setup(t);
  const clipboard: string[] = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (value: string) => clipboard.push(value) },
  });
  let current = report;
  let denied = false;
  ui.respond((_url, init) => {
    assert.equal(init?.cache, 'no-store');
    return denied ? Response.json({}, { status: 403 }) : Response.json(current);
  });
  await ui.render();
  await click('周报预览');
  await inputText('保留这一段手写的补充');
  current = {
    ...report,
    basis: 'basis-2',
    lines: ['当前可见事项'],
    facts: [{ id: '2', title: '当前可见事项', date: '2026-12-30', kind: 'weekly' }],
    warnings: ['工作事项来源暂时不可用。'],
  };
  await click('复制周报', dialog());
  assert.deepEqual(clipboard, []);
  assert.equal(ui.requests.at(-1)!.url.searchParams.get('week'), report.weekKey);
  assert.doesNotMatch(dialog().textContent!, /这周完成的事项/);
  assert.match(dialog().textContent!, /新增 1 条，移出 1 条/);
  assert.match(dialog().textContent!, /当前可见事项/);
  assert.equal(textarea().value, '保留这一段手写的补充');
  await click('复制周报', dialog());
  assert.equal(clipboard.length, 1);
  assert.match(clipboard[0], /当前可见事项[\s\S]*保留这一段手写的补充[\s\S]*工作事项来源暂时不可用/);
  denied = true;
  await click('复制周报', dialog());
  assert.equal(clipboard.length, 1);
  assert.doesNotMatch(dialog().textContent!, /当前可见事项|这周完成的事项/);
  assert.match(dialog().textContent!, /访问权限已失效/);
  denied = false;
  await click('刷新周报', dialog());
  assert.equal(textarea().value, '保留这一段手写的补充');
});

test('周报补充保存冲突会保留本人的输入和已保存版本，重新核对后才可提交', async (t) => {
  const ui = setup(t);
  let current = report;
  const writes: unknown[] = [];
  ui.respond((url, init) => {
    if (init?.method !== 'POST') return Response.json(current);
    assert.equal(url.pathname, '/api/planner/personal-weekly');
    assert.equal(new Headers(init.headers).get('X-FMCG-Weekly-Plan-Token'), 'sample-token');
    const body = JSON.parse(String(init.body));
    writes.push(body);
    if (writes.length === 1) {
      current = { ...report, revision: 'revision-2', note: '另一个窗口已保存的内容' };
      return Response.json({}, { status: 409 });
    }
    current = { ...current, revision: 'revision-3', note: body.note };
    return Response.json(current);
  });
  await ui.render();
  await click('周报预览');
  await inputText('我的个人补充');
  await click('保存个人补充', dialog());
  assert.equal(textarea().value, '我的个人补充');
  assert.match(dialog().textContent!, /另一个窗口已保存的内容/);
  assert.equal(button('保存个人补充', dialog()).disabled, true);
  await click('保留我的输入', dialog());
  await click('保存个人补充', dialog());
  assert.deepEqual(writes, [
    { weekKey: report.weekKey, basis: report.basis, revision: report.revision, note: '我的个人补充' },
    { weekKey: report.weekKey, basis: report.basis, revision: 'revision-2', note: '我的个人补充' },
  ]);
  await click('关闭', dialog());
  await click('周报预览');
  assert.equal(textarea().value, '我的个人补充');
});

test('企微文本只预览不写入，变更和缺日期默认待确认，原样重试沿用操作编号', async (t) => {
  const ui = setup(t);
  const confirmed: WecomConfirm[] = [];
  const preview: WecomPreview = {
    revision: 'import-preview-1',
    today: today.dateKey,
    rows: [
      {
        index: 1,
        title: '运营复盘',
        date: '2026-12-28',
        time: '09:00',
        status: 'new',
        action: 'add',
        selected: true,
        message: '可导入',
      },
      {
        index: 3,
        title: '访谈',
        date: null,
        time: null,
        status: 'review',
        action: 'pending',
        selected: false,
        message: '尚未确定日期',
      },
      {
        index: 6,
        title: '改期后的原事项',
        date: '2026-12-30',
        time: '15:00',
        status: 'changed',
        action: 'update',
        selected: false,
        message: '请核实改期',
        previous: {
          title: '原事项',
          date: '2026-12-29',
          time: '09:30',
        },
      },
    ],
  };
  ui.respond((url, init) => {
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init.headers).get('X-FMCG-Weekly-Plan-Token'), 'sample-token');
    if (url.pathname === '/api/planner/wecom/preview') return Response.json(preview);
    assert.equal(url.pathname, '/api/planner/wecom/confirm');
    confirmed.push(JSON.parse(String(init.body)));
    if (confirmed.length === 1) throw Error('connection interrupted after write');
    return Response.json({ added: 1, updated: 0, removed: 0, pending: 1, skipped: 1, replayed: true });
  });
  await ui.render();
  await openWecom();
  await click('使用演示文本', dialog());
  assert.match(textarea().value, /运营复盘/);
  await click('预览导入', dialog());
  assert.equal(confirmed.length, 0);
  assert.equal(textarea(), null);
  assert.match(dialog().querySelector('footer')!.textContent!, /已选 1 \/ 3 条/);
  assert.match(dialog().textContent!, /原事项.*2026-12-29.*09:30/s);
  assert.match(dialog().textContent!, /改期后的原事项.*2026-12-30.*15:00/s);
  const boxes = [...dialog().querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
  assert.deepEqual(
    boxes.map(({ checked }) => checked),
    [true, false, false],
  );
  await act(async () => boxes[1].click());
  await click('确认导入', dialog());
  assert.equal(confirmed.length, 1);
  assert.deepEqual(confirmed[0].selected, [1, 3]);
  assert.equal(confirmed[0].revision, preview.revision);
  assert.equal(confirmed[0].today, preview.today);
  assert.match(dialog().textContent!, /无法确认导入结果/);
  await click('确认导入', dialog());
  assert.deepEqual(confirmed[1], confirmed[0]);
  assert.match(dialog().textContent!, /新增 1 条.*未排期 1 条.*跳过 1 条/s);
});

test('未排期事项可指定日期加入日历并显示企微来源，移除前需确认', async (t) => {
  const ui = setup(t);
  const first = { id: 'first', title: '等待排期', kind: 'meeting' as const, time: '09:30' };
  const second = { id: 'second', title: '手动移除', kind: 'task' as const, time: null };
  ui.setPlanner({ pending: [first, second] });
  const commands: PlannerRequest['command'][] = [];
  ui.respond((url, init) => {
    assert.equal(url.pathname, '/api/planner/commands');
    const { command } = JSON.parse(String(init?.body)) as PlannerRequest;
    commands.push(command);
    if (command.type === 'move')
      ui.setPlanner({
        revision: 'placed',
        pending: [second],
        items: [
          {
            ...first,
            date: command.date,
            source: 'local',
            imported: true,
            done: false,
            completedAt: null,
          },
        ],
      });
    if (command.type === 'remove') ui.setPlanner({ revision: 'removed', pending: [] });
    return Response.json({ replayed: false });
  });
  await ui.render();
  const pending = [...document.querySelectorAll('details')].find((element) =>
    element.querySelector('summary')?.textContent?.includes('未排期企微事项'),
  );
  assert.ok(pending);
  await act(async () => {
    pending.open = true;
    pending.dispatchEvent(new dom.window.Event('toggle'));
    await import('../app/pages/home/PendingImports');
  });
  await click('排期「等待排期」', pending);
  const date = pending.querySelector('input[type=date]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(date, '2026-12-30');
    date.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    date.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
  await click('排入日历', pending);
  assert.deepEqual(commands, [{ type: 'move', id: 'first', date: '2026-12-30' }]);
  const calendar = document.querySelector('.home-focus-week')!;
  assert.match(calendar.textContent!, /等待排期.*企微导入/s);
  await click('移除「手动移除」', pending);
  assert.equal(commands.length, 1);
  await click('确认移除', pending);
  assert.deepEqual(commands[1], { type: 'remove', id: 'second' });
  assert.doesNotMatch(pending.textContent!, /手动移除/);
});

test('切周后迟到的周报响应无法恢复已失权的标题', async (t) => {
  const ui = setup(t);
  let finish!: (value: Response) => void;
  ui.respond((url) => {
    if (url.searchParams.has('week')) return Response.json({}, { status: 403 });
    return new Promise<Response>((resolve) => (finish = resolve));
  });
  await ui.render();
  await click('周报预览');
  await click('上周', dialog());
  assert.match(dialog().textContent!, /访问权限已失效/);
  await act(async () => finish(Response.json(report)));
  assert.doesNotMatch(dialog().textContent!, /这周完成的事项/);
  assert.equal(dialog().querySelector('textarea'), null);
});

test('Markdown 导出拒绝旧版本，即使只更新了个人补充，再次确认只下载最新文本', async (t) => {
  const ui = setup(t);
  let current = report;
  ui.respond((_url, init) => {
    assert.equal(init?.cache, 'no-store');
    return Response.json(current);
  });
  const downloads: Array<{ file: Blob; name: string }> = [];
  let file!: Blob;
  const createObjectURL = URL.createObjectURL;
  const proto = dom.window.HTMLAnchorElement.prototype;
  const originalClick = proto.click;
  URL.createObjectURL = (value) => {
    assert.ok(value instanceof Blob);
    file = value;
    return 'blob:fake';
  };
  proto.click = function () {
    downloads.push({ file, name: this.download });
  };
  t.after(() => {
    URL.createObjectURL = createObjectURL;
    proto.click = originalClick;
  });
  await ui.render();
  await click('周报预览');
  current = { ...report, revision: 'another-edit', note: '另一处更新后的补充' };
  await click('导出 Markdown', dialog());
  assert.equal(downloads.length, 0);
  assert.equal(textarea().value, '另一处更新后的补充');
  await click('导出 Markdown', dialog());
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].name, '个人周报-2026-W53.md');
  assert.match(await downloads[0].file.text(), /另一处更新后的补充/);
  assert.doesNotMatch(await downloads[0].file.text(), /手工已保存内容/);
});

test('企微导入遇版本冲突必须重新预览，退出或取消选择不会提交', async (t) => {
  const ui = setup(t);
  let previews = 0;
  const confirms: WecomConfirm[] = [];
  ui.respond((url, init) => {
    if (url.pathname.endsWith('/preview')) {
      const { text } = JSON.parse(String(init?.body));
      return Response.json({
        revision: 'preview-' + ++previews,
        today: today.dateKey,
        rows: [
          {
            index: 1,
            title: text,
            date: today.dateKey,
            time: null,
            status: 'new',
            action: 'add',
            selected: true,
            message: '可导入',
          },
        ],
      } satisfies WecomPreview);
    }
    confirms.push(JSON.parse(String(init?.body)));
    return Response.json({}, { status: 409 });
  });
  await ui.render();
  await openWecom();
  await inputText('不会提前写入');
  await click('预览导入', dialog());
  await click('修改原文', dialog());
  assert.equal(textarea().value, '不会提前写入');
  assert.equal(document.activeElement, textarea());
  assert.doesNotMatch(dialog().textContent!, /确认导入/);
  await click('关闭', dialog());
  assert.equal(confirms.length, 0);
  assert.equal(document.activeElement, button('企微导入'));
  await openWecom();
  await inputText('保留冲突原文');
  await click('预览导入', dialog());
  await act(async () => dialog().querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  assert.equal(button('确认导入', dialog()).disabled, true);
  await act(async () => dialog().querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await click('确认导入', dialog());
  assert.equal(confirms.length, 1);
  assert.equal(textarea().value, '保留冲突原文');
  assert.match(dialog().textContent!, /重新预览/);
  assert.doesNotMatch(dialog().textContent!, /确认导入/);
  await click('预览导入', dialog());
  await click('确认导入', dialog());
  assert.notEqual(confirms[1].operationId, confirms[0].operationId);
  assert.notEqual(confirms[1].revision, confirms[0].revision);
});
