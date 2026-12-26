import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import type { InsightList, InsightSources, WorkInsight } from '../services/work-items/insights-types.ts';

const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
const { window } = dom;
for (const [name, value] of Object.entries({
  window,
  document: window.document,
  navigator: window.navigator,
  HTMLElement: window.HTMLElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLTextAreaElement: window.HTMLTextAreaElement,
  HTMLSelectElement: window.HTMLSelectElement,
  Event: window.Event,
  Node: window.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
window.scrollTo = () => {};
window.HTMLElement.prototype.scrollIntoView = () => {};
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { WorkItemsPage } = await import('../app/pages/WorkItemsPage.tsx');
const { InspectorDrawer } = await import('../app/components/InspectorDrawer.tsx');

const sentinel = 'INSIGHT-PRIVATE-SENTINEL';
const prefix = '/api/work-insights';
const date = '2026-12-21T00:00:00.000Z';
const source: InsightSources = {
  workItems: [
    {
      id: 'w1',
      title: '库存一',
      status: 'triage',
      kind: 'customer_issue',
      customer: '店A',
      rawIds: ['r1'],
      updatedAt: date,
    },
    {
      id: 'w2',
      title: '库存二',
      status: 'triage',
      kind: 'customer_issue',
      customer: '店A',
      rawIds: ['r1'],
      updatedAt: date,
    },
    {
      id: 'w3',
      title: '库存三',
      status: 'triage',
      kind: 'customer_issue',
      customer: '店A（别名）',
      rawIds: [],
      updatedAt: date,
    },
    { id: 'w4', title: '没有客户的事项', status: 'triage', kind: 'product_analysis', rawIds: [], updatedAt: date },
  ],
  raws: [{ id: 'r1', title: '原文资料' }],
  blueprints: [{ id: 'b', title: '库存改进', status: 'planning', revision: 1 }],
};
const topic: WorkInsight = {
  id: 'i1',
  revision: 1,
  title: '主题一',
  note: '备注',
  workItemIds: ['w1', 'w2'],
  directRawIds: [],
  indirectRawIds: ['r1'],
  uniqueWorkItemCount: 2,
  uniqueRawCount: 1,
  restrictedClosed: false,
  removedMemberCount: 0,
  blueprintLinks: [],
  createdAt: date,
  updatedAt: date,
};
const safe: InsightList = {
  insights: [
    {
      ...topic,
      id: 'hiddenPartial',
      title: '来源受限的主题（待清理）',
      note: undefined,
      titleRedacted: true,
      noteRedacted: true,
      workItemIds: ['w4'],
      indirectRawIds: [],
      uniqueRawCount: 0,
      uniqueWorkItemCount: 1,
      restrictedClosed: true,
      removedMemberCount: 1,
    },
  ],
  hiddenBatchToken: 'test-token',
  hiddenCount: 2,
  readErrorCount: 1,
};
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const wait = () => new Promise((resolve) => setTimeout(resolve, 0));
const root = () => document.getElementById('root')!;
const button = (label: string, parent: ParentNode = root()) => {
  const item = [...parent.querySelectorAll('button')].find((entry) => entry.textContent?.trim() === label);
  assert.ok(item, label);
  return item;
};
const click = async (element: HTMLElement) =>
  act(async () => {
    element.click();
    await wait();
  });
const elements = () => root().querySelector<HTMLElement>('#work-insights-panel')!;
async function update(selector: string, value: string, parent: ParentNode = root()) {
  const input = parent.querySelector<HTMLInputElement | HTMLSelectElement>(selector);
  assert.ok(input, selector);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
    input.dispatchEvent(
      new window.Event(input instanceof window.HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
    );
    await wait();
  });
}
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
};

async function render(
  t: TestContext,
  custom?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined,
) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const jumps: Array<[string, string | undefined]> = [];
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    calls.push({ url: input, init });
    const given = custom?.(input, init);
    if (given) return given;
    if (input === '/api/work-items') return json({ items: [] });
    if (input === '/api/weekly-plans/session') return json({ writeToken: 'test-only' });
    if (input === prefix + '/sources') return json(source);
    if (input === prefix && !init?.method)
      return json({
        insights: [topic, { ...topic, id: 'i2', title: '主题二' }],
        hiddenBatchToken: '',
        hiddenCount: 0,
        readErrorCount: 0,
      });
    if (input.includes('/suggest'))
      return json([
        {
          suggestedTitle: '库存',
          matchedKeywords: ['库存'],
          workItemIds: ['w1', 'w2'],
          directRawIds: [],
          uniqueWorkItemCount: 2,
          uniqueRawCount: 1,
        },
      ]);
    if (input.includes('/start-verification'))
      return json({ blueprint: { id: 'b', title: '库存改进', revision: 2 }, verificationWorkItemId: 'verification' });
    return json(topic);
  });
  const react = createRoot(root());
  t.after(async () => act(async () => react.unmount()));
  await act(async () => {
    react.render(
      <>
        <WorkItemsPage
          initialId={null}
          raws={[]}
          onOpenRaw={() => undefined}
          onChanged={() => undefined}
          onOpenBlueprint={(id, tab) => jumps.push([id, tab])}
        />
        <InspectorDrawer onNavigate={() => true} />
      </>,
    );
    await wait();
  });
  return { calls, jumps };
}

test('lazy tab, customer filtering keeps selection, local suggestion save, merge, split and verification jump', async (t) => {
  const { calls, jumps } = await render(t);
  assert.equal(calls.filter(({ url }) => url.startsWith(prefix)).length, 0);
  await click(button('共性需求'));
  const tab = elements();
  assert.ok(button('手工建组', tab).disabled);
  const checks = () => [...tab.querySelectorAll<HTMLInputElement>('.insight-source-list input[type="checkbox"]')];
  await click(checks()[0]);
  await click(checks()[1]);
  await click(checks().at(-1)!);
  assert.match(tab.textContent!, /去重事项数 2/);
  assert.match(tab.textContent!, /去重资料数 1/);
  assert.match(tab.textContent!, /店A（别名）/);
  await update('select', 'missing', tab);
  assert.match(tab.textContent!, /已选 3 项（其中 2 项不在当前筛选内）/);
  assert.match(tab.textContent!, /未填写客户/);
  await click(button('生成主题建议', tab));
  await click(button('审阅并保存', tab));
  await click(button('确认保存主题', tab));
  const created = calls.find(({ url, init }) => url === prefix && init?.method === 'POST');
  assert.deepEqual(JSON.parse(String(created?.init?.body)).directRawIds, []);
  assert.ok(!tab.textContent?.includes('审阅并保存'));

  assert.ok(button('合并主题', tab).disabled);
  for (const el of tab.querySelectorAll<HTMLInputElement>('input[aria-label^="合并 "]')) await click(el);
  await click(button('合并主题', tab));
  await click(button('确认合并主题', tab));
  assert.ok(calls.some(({ url }) => url === prefix + '/merge'));
  await click(button('拆开主题', tab));
  const split = tab.querySelector('form[aria-label="拆开主题"]')!;
  assert.ok(button('确认拆开主题', split).disabled);
  await update('input:not([type="checkbox"])', '新主题', split);
  await click(split.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
  await click(button('确认拆开主题', split));
  assert.deepEqual(JSON.parse(String(calls.find(({ url }) => url.endsWith('/split'))?.init?.body)).moveWorkItemIds, [
    'w1',
  ]);

  await click(button('关联构想', tab));
  let form = tab.querySelector('form[aria-label="关联构想"]')!;
  await update('select', 'b', form);
  await click(button('确认关联构想', form));
  assert.ok(calls.some(({ url }) => url.endsWith('/link-blueprint')));
  await click(button('发起验证', tab));
  form = tab.querySelector('form[aria-label="发起验证"]')!;
  await update('select', 'b', form);
  await update('textarea', '待验证问题', form);
  await click(button('确认发起验证', form));
  assert.deepEqual(jumps, [['b', 'verification']]);
  await click(button('编辑主题', tab));
  form = tab.querySelector('form[aria-label="编辑主题"]')!;
  await update('input', '改名主题', form);
  await click(button('确认编辑主题', form));
  const edit = calls.find(({ init }) => init?.method === 'PUT');
  assert.equal(JSON.parse(String(edit?.init?.body)).title, '改名主题');
  await click(button('删除主题', tab));
  assert.ok(!calls.some(({ init }) => init?.method === 'DELETE'));
  assert.match(tab.textContent!, /保留原工作事项与 Raw/);
  await click(button('确认删除主题', tab));
  assert.ok(calls.some(({ init }) => init?.method === 'DELETE'));
});

test('refresh, feedback 403 and opening tab again clear stale DOM and ignore old successes and failures', async (t) => {
  let blocked = false;
  let feedbackReply = deferred<Response>();
  let requestSignal: AbortSignal | null | undefined;
  const { calls } = await render(t, (url, init) => {
    if (url === prefix + '/work-items/w1') {
      requestSignal = init?.signal;
      return feedbackReply.promise;
    }
    if (blocked && url === prefix + '/sources')
      return json({ workItems: [source.workItems[3]], raws: [], blueprints: [] });
    if (blocked && url === prefix && !init?.method) return json(safe);
  });
  await click(button('共性需求'));
  const tab = elements();
  await click(button('回看原反馈', tab));
  blocked = true;
  await click(button('刷新来源与主题', tab));
  assert.equal(requestSignal?.aborted, true);
  await act(async () => {
    feedbackReply.resolve(json({ ...source.workItems[0], feedback: sentinel, history: [], raws: [] }));
    await wait();
  });
  assert.doesNotMatch(root().textContent!, new RegExp(sentinel));
  assert.match(tab.textContent!, /读取异常/);
  await click(button('清理已隐藏主题', tab));
  assert.ok(!calls.some(({ url }) => url.endsWith('/prune-hidden')));
  await click(button('确认批量清理', tab));
  const prune = calls.find(({ url }) => url.endsWith('/prune-hidden'));
  assert.equal(JSON.parse(String(prune?.init?.body)).expectedCount, 2);
  await click(button('清理不可用来源', tab));
  assert.ok(button('确认清理', tab).disabled);
  await update('input[required]', '干净标题', tab);
  await click(button('确认清理', tab));
  assert.equal(
    JSON.parse(String(calls.find(({ url }) => url.endsWith('/prune-unavailable'))?.init?.body)).title,
    '干净标题',
  );

  blocked = false;
  await click(button('刷新来源与主题', tab));
  feedbackReply = deferred<Response>();
  await click(button('回看原反馈', tab));
  blocked = true;
  await act(async () => {
    feedbackReply.resolve(json({ error: { code: 'SOURCE_RESTRICTED' } }, 403));
    await wait();
  });
  assert.match(tab.textContent!, /来源受限的主题/);
  assert.doesNotMatch(tab.textContent!, /原文资料|库存一/);
  blocked = false;
  await click(button('刷新来源与主题', tab));
  feedbackReply = deferred<Response>();
  await click(button('回看原反馈', tab));
  await click(button('刷新来源与主题', tab));
  const reads = calls.filter(({ url }) => url === prefix + '/sources').length;
  await act(async () => {
    feedbackReply.resolve(json({ error: { code: 'SOURCE_RESTRICTED' } }, 403));
    await wait();
  });
  assert.equal(calls.filter(({ url }) => url === prefix + '/sources').length, reads);
  assert.ok(calls.every(({ url }) => !url.startsWith('/api/work-items/')));
});

test('guarded Raw preview hides navigation and 403 purges feedback and inspector', async (t) => {
  let blocked = false;
  let rawResponse = deferred<Response>();
  await render(t, (url, init) => {
    if (url === prefix + '/work-items/w1')
      return json({
        ...source.workItems[0],
        feedback: sentinel,
        history: [],
        raws: source.raws,
      });
    if (url.startsWith('/api/raw/r1?inspector=true')) return rawResponse.promise;
    if (blocked && url === prefix + '/sources') return json({ workItems: [], raws: [], blueprints: [] });
    if (blocked && url === prefix && !init?.method) return json(safe);
  });
  await click(button('共性需求'));
  await click(button('回看原反馈'));
  const feedback = root().querySelector('[aria-label="原反馈"]')!;
  assert.match(feedback.textContent!, new RegExp(sentinel));
  await click(button('原文资料', feedback));
  await act(async () => {
    rawResponse.resolve(json({ title: '原文资料', body: sentinel }));
    await wait();
  });
  assert.ok(root().querySelector('.source-inspector'));
  assert.doesNotMatch(root().textContent!, /直达所在页面/);
  rawResponse = deferred<Response>();
  await click(button('原文资料', feedback));
  blocked = true;
  await act(async () => {
    rawResponse.resolve(json({ error: { code: 'SOURCE_RESTRICTED' } }, 403));
    await wait();
  });
  assert.equal(root().querySelector('.source-inspector'), null);
  assert.doesNotMatch(root().textContent!, new RegExp(sentinel));
});
