import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import type {
  WeeklyPlanCommand,
  WeeklyPlanRequest,
  WeeklyPlanView,
  WeeklyTaskView,
} from '../services/weekly-plans/types.ts';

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
const { WeeklyPlanPanel } = await import('../app/pages/weekly-plan/WeeklyPlanPanel.tsx');
const { TaskResolution } = await import('../app/pages/weekly-plan/TaskResolution.tsx');
const { WeeklyPlanHomeCard } = await import('../app/components/home/WeeklyPlanHomeCard.tsx');

function view(): WeeklyPlanView {
  return {
    weekKey: '2026-W48',
    currentWeek: '2026-W48',
    revision: 'revision-1',
    goal: '',
    availableDays: null,
    tasks: [],
    overdueTasks: [],
    departures: [],
    warnings: [],
    summary: { total: 0, done: 0, plannedDays: 0, availableDays: null, overloaded: null },
  };
}
function task(): WeeklyTaskView {
  return {
    id: randomUUID(),
    ownerWeek: '2026-W47',
    scheduledWeek: '2026-W47',
    title: '往周任务',
    expectedOutput: '预期',
    actualOutput: '中间产出',
    estimateDays: 3,
    status: 'doing',
    links: {},
    linkLabels: {},
    createdAt: '2026-11-22T00:00:00Z',
    updatedAt: '2026-11-22T00:00:00Z',
    history: [],
  };
}
async function click(text: string) {
  const button = [...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === text);
  assert.ok(button, 'button: ' + text);
  await act(async () => button.click());
}
async function set(label: string, value: string) {
  const input = [...document.querySelectorAll('label')]
    .find((item) => item.textContent?.startsWith(label))
    ?.querySelector('input,textarea,select') as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  assert.ok(input, 'label: ' + label);
  const prototype =
    input instanceof dom.window.HTMLTextAreaElement
      ? dom.window.HTMLTextAreaElement.prototype
      : input instanceof dom.window.HTMLSelectElement
        ? dom.window.HTMLSelectElement.prototype
        : dom.window.HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(
      new dom.window.Event(input instanceof dom.window.HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
    );
  });
}

test('PB02 UI works without products; network retries reuse operation ID and conflict refresh preserves changed input', async () => {
  window.history.replaceState({ appPage: 'blueprint' }, '', '/?blueprintTab=weekly&week=2026-W48&keep=yes#plan');
  const requests: WeeklyPlanRequest[] = [];
  const dirty: boolean[] = [],
    busy: boolean[] = [];
  let revision = 'revision-1';
  globalThis.fetch = (async (url, init) => {
    if (String(url).endsWith('/session')) return Response.json({ writeToken: 'pb02-test-token' });
    if (init?.method === 'POST') {
      assert.equal(new Headers(init.headers).get('X-FMCG-Weekly-Plan-Token'), 'pb02-test-token');
      requests.push(JSON.parse(String(init.body)));
      if (requests.length === 1) throw Error('网络连接中断');
      if (requests.length === 2)
        return Response.json({ error: { code: 'WEEKLY_PLAN_CONFLICT', message: '版本冲突' } }, { status: 409 });
      return Response.json({ view: { ...view(), revision: 'revision-3' }, taskIds: [randomUUID()], replayed: false });
    }
    if (String(url).endsWith('/sources')) return Response.json({ blueprints: [], workItems: [], errors: [] });
    return Response.json({ ...view(), revision });
  }) as typeof fetch;
  const root = createRoot(document.getElementById('root')!);
  const originalConfirm = window.confirm;
  const confirmations: string[] = [];
  window.confirm = (message) => {
    confirmations.push(message ?? '');
    return false;
  };
  try {
    await act(async () =>
      root.render(
        createElement(WeeklyPlanPanel, {
          onDirtyChange: (value: boolean) => dirty.push(value),
          onBusyChange: (value: boolean) => busy.push(value),
        }),
      ),
    );
    assert.match(document.body.textContent!, /建议 5 天，尚未设置|容量未设置/);
    assert.match(document.body.textContent!, /无需先创建产品构想/);
    await click('新建任务');
    await set('任务标题', '保留我的任务');
    await set('预期产出', '保留我的产出');
    assert.equal(dirty.at(-1), true);
    const unload = new dom.window.Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    assert.equal(unload.defaultPrevented, true);
    await click('创建任务');
    assert.match(document.body.textContent!, /网络连接中断/);
    assert.equal(document.querySelector<HTMLInputElement>('.weekly-editor input')!.value, '保留我的任务');
    await click('创建任务');
    assert.equal(requests[0].operationId, requests[1].operationId);
    assert.equal(requests[0].baseRevision, requests[1].baseRevision);
    assert.match(document.body.textContent!, /版本冲突.*输入已保留/);
    await set('任务标题', '冲突后调整的任务');
    await set('计划周', '2026-W49');
    await click('打开所选周');
    assert.equal(confirmations.length, 1);
    assert.equal(new URLSearchParams(window.location.search).get('week'), '2026-W48');
    revision = 'revision-2';
    await click('读取最新版本');
    assert.equal(document.querySelector<HTMLInputElement>('.weekly-editor input')!.value, '冲突后调整的任务');
    assert.match(document.body.textContent!, /未保存输入仍保留/);
    await click('创建任务');
    assert.notEqual(requests[2].operationId, requests[1].operationId);
    assert.equal(requests[2].baseRevision, 'revision-2');
    assert.equal(requests[2].command.type, 'create_task');
    assert.equal((requests[2].command as { title: string }).title, '冲突后调整的任务');
    assert.equal(dirty.at(-1), false);
    assert.equal(busy.at(-1), false);
    assert.equal(document.querySelector('.weekly-editor'), null);
    assert.equal(window.location.hash, '#plan');
    assert.equal(new URLSearchParams(window.location.search).get('keep'), 'yes');
  } finally {
    await act(async () => root.unmount());
    window.confirm = originalConfirm;
    window.history.replaceState({}, '', '/');
  }
});

test('PB02 UI changing input after a lost response creates a fresh operation ID and keeps unavailable link IDs', async () => {
  const linked = task();
  const blueprintId = randomUUID(),
    hypothesisId = randomUUID();
  linked.scheduledWeek = '2026-W48';
  linked.links = { blueprintId, hypothesisId };
  linked.linkLabels = {
    blueprintId: { available: false },
    hypothesisId: { available: false, message: '已不再是假设' },
  };
  const requests: WeeklyPlanRequest[] = [];
  globalThis.fetch = (async (url, init) => {
    if (String(url).endsWith('/session')) return Response.json({ writeToken: 'pb02-test-token' });
    if (init?.method === 'POST') {
      requests.push(JSON.parse(String(init.body)));
      throw Error('响应丢失');
    }
    if (String(url).endsWith('/sources')) return Response.json({ blueprints: [], workItems: [], errors: [] });
    return Response.json({ ...view(), tasks: [linked] });
  }) as typeof fetch;
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () =>
      root.render(createElement(WeeklyPlanPanel, { onDirtyChange: () => {}, onBusyChange: () => {} })),
    );
    await click('编辑任务');
    assert.match(document.body.textContent!, /关联不可用|已不再是假设/);
    await set('任务标题', '正文仍可编辑');
    await click('保存任务');
    await set('实际产出', '新的实际产出');
    await click('保存任务');
    assert.notEqual(requests[0].operationId, requests[1].operationId);
    assert.deepEqual((requests[1].command as { links: unknown }).links, { blueprintId, hypothesisId });
    await set('产品构想', '');
    await click('保存任务');
    assert.deepEqual((requests[2].command as { links: unknown }).links, {});
  } finally {
    await act(async () => root.unmount());
  }
});

test('PB02 explicit carry, abandon and split forms send stable identity, reason and user-confirmed child weeks', async () => {
  const original = task();
  const commands: WeeklyPlanCommand[] = [];
  const root = createRoot(document.getElementById('root')!);
  try {
    for (const action of ['carry', 'abandon', 'split'] as const) {
      await act(async () =>
        root.render(
          createElement(TaskResolution, {
            key: action,
            task: original,
            action,
            currentWeek: '2026-W48',
            busy: false,
            onSubmit: async (command: WeeklyPlanCommand) => {
              commands.push(command);
              return true;
            },
            onCancel: () => {},
            onDirtyChange: () => {},
            onInputChange: () => {},
          }),
        ),
      );
      await set('处理原因', '明确处理原因');
      if (action === 'carry') {
        assert.equal(document.querySelector<HTMLInputElement>('input[type="week"]')!.value, '2026-W48');
        await set('顺延到周', '2027-W01');
        await click('确认顺延任务');
      } else if (action === 'abandon') await click('确认放弃任务');
      else {
        await set('子任务 1 标题', '确认的子任务一');
        await set('子任务 2 标题', '确认的子任务二');
        await set('子任务 2 计划周', '2026-W49');
        await click('确认拆分任务');
      }
      const command = commands.at(-1)!;
      assert.ok('ownerWeek' in command && 'taskId' in command && 'reason' in command);
      assert.equal(command.ownerWeek, original.ownerWeek);
      assert.equal(command.taskId, original.id);
      assert.equal(command.reason, '明确处理原因');
    }
    assert.equal(commands[0].type, 'carry_task');
    assert.equal(commands[1].type, 'abandon_task');
    assert.equal(commands[2].type, 'split_task');
    if (commands[2].type === 'split_task') {
      assert.deepEqual(
        commands[2].children.map((child) => child.scheduledWeek),
        ['2026-W48', '2026-W49'],
      );
      assert.deepEqual(
        commands[2].children.map((child) => child.title),
        ['确认的子任务一', '确认的子任务二'],
      );
    }
  } finally {
    await act(async () => root.unmount());
  }
});

test('PB02 home summary reports its own loading failure and retries without blocking navigation', async () => {
  let calls = 0,
    opened = 0;
  globalThis.fetch = (async () => {
    calls++;
    if (calls === 1) throw Error('周计划服务不可读');
    return Response.json({
      ...view(),
      goal: '本周交付',
      availableDays: 5,
      overdueTasks: [task()],
      summary: { total: 3, done: 1, plannedDays: 6, availableDays: 5, overloaded: true },
    });
  }) as typeof fetch;
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () =>
      root.render(
        createElement(WeeklyPlanHomeCard, {
          onOpenWeeklyPlan: () => {
            opened++;
          },
        }),
      ),
    );
    assert.match(document.body.textContent!, /周计划服务不可读|周计划.*失败/);
    const retry = [...document.querySelectorAll('button')].find((button) => /重试/.test(button.textContent ?? ''));
    assert.ok(retry);
    await act(async () => retry.click());
    assert.match(document.body.textContent!, /本周交付/);
    assert.match(document.body.textContent!, /超载/);
    assert.match(document.body.textContent!, /6.*5/);
    assert.match(document.body.textContent!, /往周未完成.*1/);
    await click('安排本周');
    assert.equal(opened, 1);
  } finally {
    await act(async () => root.unmount());
  }
});
