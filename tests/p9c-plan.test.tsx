import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import { PlannerStore } from '../services/planner/store';
import type { PlannerCommand } from '../services/planner/types';
import type { WecomConfirm, WecomInput } from '../services/planner/wecom-types';
import { StorageError } from '../services/storage/files';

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
test.after(() => dom.window.close());

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { FeedbackPlan } = await import('../app/pages/wecom/FeedbackPlan');

const date = '2027-01-02';
const rootNode = document.querySelector('#root')!;
const content = () => rootNode.textContent!;
const button = (label: string) => [...rootNode.querySelectorAll('button')].find((node) => node.textContent === label);
const field = (type: string) => rootNode.querySelector<HTMLInputElement>(`input[type="${type}"]`)!;
const titleField = () => rootNode.querySelector<HTMLInputElement>('input:not([type])')!;
const change = (element: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });

async function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-31T16:00:00Z') });
  const directory = await mkdtemp(path.join(os.tmpdir(), 'aipm-p9c-plan-'));
  const store = new PlannerStore(directory, {
    plannerSnapshot: async () => ({ tasks: [], revision: 'weekly' }),
    execute: async () => assert.fail('Follow-up scheduling must leave weekly tasks intact'),
  });
  const view = () => store.get('2027-01-01', '2027-01-03');
  const run = async (command: PlannerCommand) => {
    const { revision, weeklyRevision } = await view();
    return store.execute({
      baseRevision: revision,
      baseWeeklyRevision: weeklyRevision,
      operationId: randomUUID(),
      command,
    });
  };
  const previews: WecomInput[] = [];
  const confirmations: WecomConfirm[] = [];
  const busy: boolean[] = [];
  const saved: Array<string | null> = [];
  const dirty: number[] = [];
  const originalFetch = globalThis.fetch;
  const network = { dropNextConfirmation: false };
  let pending: Promise<Response> | undefined;
  globalThis.fetch = async (url, init) => {
    if (url === '/api/weekly-plans/session') return Response.json({ writeToken: 'isolated-token' });
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('X-FMCG-Weekly-Plan-Token'), 'isolated-token');
    assert.equal(new Headers(init?.headers).get('Content-Type'), 'application/json');
    const body = JSON.parse(String(init?.body));
    if (url === '/api/planner/wecom/preview') {
      previews.push(body);
      pending = store.previewWecom(body).then((result) => Response.json(result));
    } else {
      assert.equal(url, '/api/planner/wecom/confirm');
      confirmations.push(body);
      pending = store.confirmWecom(body).then((result) => {
        if (network.dropNextConfirmation) {
          network.dropNextConfirmation = false;
          throw new TypeError('simulated lost response');
        }
        return Response.json(result);
      });
    }
    try {
      return await pending;
    } catch (problem) {
      if (!(problem instanceof StorageError)) throw problem;
      return Response.json({ error: { code: problem.code, message: problem.message } }, { status: problem.status });
    }
  };

  const root = createRoot(rootNode);
  let key = 0;
  t.after(async () => {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    await rm(directory, { recursive: true, force: true });
  });
  return {
    directory,
    store,
    view,
    run,
    previews,
    confirmations,
    busy,
    saved,
    dirty,
    network,
    render: (initialTitle: string) =>
      act(async () => {
        root.render(
          <FeedbackPlan
            key={++key}
            initialTitle={initialTitle}
            onBusyChange={(value) => busy.push(value)}
            onDirty={() => dirty.push(1)}
            onSaved={(value) => saved.push(value)}
          />,
        );
      }),
    click: (label: string, times = 1) =>
      act(async () => {
        const target = button(label);
        assert.ok(target, label);
        for (let count = 0; count < times; count++) target.click();
        await setImmediate();
        await pending?.catch(() => undefined);
      }),
  };
}

test('Shanghai shortcuts and explicit inputs create exactly one checked task after confirmation', async (t) => {
  const ui = await setup(t);
  await ui.render('核对报表筛选');
  assert.equal(ui.previews.length, 0);
  await ui.click('今天');
  assert.equal(field('date').value, '2027-01-01');
  await ui.click('明天');
  assert.equal(field('date').value, date);
  await change(field('time'), '09:30');
  await ui.click('预览待办');
  assert.match(content(), /核对新增待办.*核对报表筛选 · 2027-01-02 · 09:30/u);
  assert.deepEqual(await readdir(ui.directory), []);
  assert.equal(ui.busy.length, 0);
  await change(titleField(), '  核对报表筛选范围  ');
  assert.equal(button('确认加入工作日历'), undefined);
  await ui.click('预览待办');
  assert.equal(titleField().value, '核对报表筛选范围');
  await change(field('date'), '2027-01-03');
  assert.equal(button('确认加入工作日历'), undefined);
  await ui.click('预览待办');
  await change(field('time'), '10:15');
  assert.equal(button('确认加入工作日历'), undefined);
  await ui.click('预览待办');
  assert.deepEqual(ui.previews.at(-1), { kind: 'task', text: '标题：核对报表筛选范围\n时间：2027-01-03 10:15' });
  assert.equal(ui.dirty.length, 6);
  await ui.click('确认加入工作日历');
  assert.match(content(), /已加入工作日历.*2027-01-03 · 10:15/u);
  assert.deepEqual(ui.saved, ['2027-01-03']);
  assert.deepEqual(ui.busy, [true, false]);
  assert.deepEqual(ui.confirmations[0].selected, [1]);
  assert.equal(ui.confirmations[0].text, ui.previews.at(-1)?.text);
  assert.deepEqual(
    (await ui.view()).items.map(({ title, date, time, kind }) => ({ title, date, time, kind })),
    [{ title: '核对报表筛选范围', date: '2027-01-03', time: '10:15', kind: 'task' }],
  );
});

test('date-like words in the title stay literal, and an identical unscheduled follow-up is not added again', async (t) => {
  const ui = await setup(t);
  const title = '明天 09:00 核对门店范围';
  await ui.render(title);
  await ui.click('今天');
  await change(field('time'), '16:25');
  await ui.click('未排期');
  assert.equal(rootNode.querySelector('input[type="time"]'), null);
  await ui.click('预览待办');
  assert.deepEqual(ui.previews[0], { kind: 'task', text: `标题：${title}` });
  assert.match(content(), /明天 09:00 核对门店范围 · 未排期/u);
  await ui.click('确认保留为未排期');
  assert.match(content(), /已保留为未排期/u);
  assert.deepEqual(ui.saved, [null]);
  await ui.render(title);
  await ui.click('预览待办');
  assert.match(content(), /已匹配安排记录.*不会重复新增/u);
  assert.equal(button('确认保留为未排期'), undefined);
  assert.equal(ui.confirmations.length, 1);
  assert.deepEqual(
    (await ui.view()).pending?.map(({ title, time, kind }) => [title, time, kind]),
    [[title, null, 'task']],
  );
});

test('same-title follow-up at a different time shows the original and preserves ordering after a separate add', async (t) => {
  const ui = await setup(t);
  const title = '核对库存可配';
  await ui.run({ type: 'create', title, date, time: '11:30' });
  await ui.run({ type: 'create', title: '先复核样本', date, time: '12:30' });
  const previous = (await ui.view()).items;
  await ui.render(title);
  await ui.click('明天');
  await change(field('time'), '08:30');
  await ui.click('预览待办');
  assert.match(content(), /已有同名安排「核对库存可配」 · 2027-01-02 · 11:30/u);
  assert.deepEqual((await ui.view()).items, previous);
  await ui.click('确认另建待办');
  const items = (await ui.view()).items;
  assert.deepEqual(items.slice(0, 2), previous);
  assert.deepEqual(
    items.slice(2).map(({ title, time }) => [title, time]),
    [['核对库存可配', '08:30']],
  );
});

test('a duplicate preview after a calendar move does not present the old date as the current arrangement', async (t) => {
  const ui = await setup(t);
  const title = '跟进虚构甲';
  await ui.render(title);
  await ui.click('明天');
  await change(field('time'), '09:30');
  await ui.click('预览待办');
  await ui.click('确认加入工作日历');
  const [original] = (await ui.view()).items;
  await ui.run({ type: 'move', id: original.id, date: '2027-01-03' });

  await ui.render(title);
  await ui.click('明天');
  await change(field('time'), '09:30');
  await ui.click('预览待办');

  const status = rootNode.querySelector('[role="status"]')?.textContent ?? '';
  assert.match(status, /已匹配安排记录.*现有或历史安排.*不会重复新增.*实际安排以工作日历为准/u);
  assert.doesNotMatch(status, /2027-01-02|09:30/u);
  assert.equal(field('date').value, date);
  assert.equal(rootNode.querySelector('button.primary-button'), null);
  assert.equal(ui.confirmations.length, 1);
  assert.deepEqual(
    (await ui.view()).items.map(({ id, date }) => [id, date]),
    [[original.id, '2027-01-03']],
  );
});

test('source IDs, cancellation, instance markers and discarded fields never reach confirmation', async (t) => {
  const ui = await setup(t);
  const original = { kind: 'task', text: '2027-01-02 09:00 核对原安排 [ID:synthetic-original]' } as const;
  const { today, revision } = await ui.store.previewWecom(original);
  await ui.store.confirmWecom({ ...original, today, revision, operationId: randomUUID(), selected: [1] });
  const before = await ui.view();
  await ui.render('核对原安排');
  await ui.click('明天');
  for (const title of [
    '核对变更 [ID:synthetic-original]',
    '核对取消 ［ID：synthetic-original］［已取消］',
    '核对实例 [ID:synthetic-original][实例:2027-01-02]',
    '核对新来源 [ID:synthetic-new]',
    '核对原安排；备注：附加文本',
    '核对原安排 https://example.invalid/secret',
  ]) {
    await change(titleField(), title);
    await ui.click('预览待办');
    assert.equal(titleField().value, title);
    assert.match(rootNode.querySelector('[role="alert"]')?.textContent ?? '', /预览与填写的安排不一致/u);
    assert.equal(ui.confirmations.length, 0);
    assert.equal(rootNode.querySelector('button.primary-button')?.textContent, '预览待办');
  }
  assert.deepEqual(await ui.view(), before);
});

test('a real version conflict keeps edits, and a lost response replays the same confirmation after a double click', async (t) => {
  const ui = await setup(t);
  await ui.render('核对异常报错');
  await ui.click('明天');
  await change(field('time'), '09:30');
  await ui.click('预览待办');
  await ui.run({ type: 'create', title: '另一个手动安排', date });
  await ui.click('确认加入工作日历');
  assert.match(content(), /已保留填写内容，请重新预览并核对/u);
  assert.equal(titleField().value, '核对异常报错');
  assert.equal(field('date').value, date);
  assert.equal(field('time').value, '09:30');
  assert.equal(ui.saved.length, 0);
  await ui.click('预览待办');
  ui.network.dropNextConfirmation = true;
  await ui.click('确认加入工作日历', 2);
  assert.equal(ui.confirmations.length, 2);
  assert.match(content(), /暂时无法确认保存结果/u);
  assert.equal(ui.saved.length, 0);
  assert.notEqual(ui.confirmations[0].operationId, ui.confirmations[1].operationId);
  assert.equal((await ui.view()).items.length, 2);
  await ui.click('重试确认');
  assert.deepEqual(ui.confirmations[2], ui.confirmations[1]);
  assert.deepEqual(ui.busy, [true, false, true, false, true, false]);
  assert.deepEqual(ui.saved, [date]);
  assert.equal((await ui.view()).items.length, 2);
});
