import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
});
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
  MouseEvent: window.MouseEvent,
  CustomEvent: window.CustomEvent,
  Node: window.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
window.HTMLElement.prototype.scrollIntoView = () => {};
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { WikiPage } = await import('../app/pages/WikiPage.tsx');
const { InspectorDrawer } = await import('../app/components/InspectorDrawer.tsx');
const { REVOKED_MESSAGE, RECHECKING_MESSAGE } = await import('../services/wiki/metric-compare.ts');

const id = {
  r1: '11111111-1111-4111-8111-111111111111',
  r2: '22222222-2222-4222-8222-222222222222',
  r3: '33333333-3333-4333-8333-333333333333',
  rB: '44444444-4444-4444-8444-444444444444',
};
// A surrogate pair before the formula proves offsets are UTF-16 code units, not bytes or code points.
const bodyStore = '📈 动销率 = 售出商品的门店数 / 总铺货门店数。统计对象：门店。统计周期：月度。';
const bodySku = '动销率 = 售出 SKU 数 / 在架总 SKU 数\n统计对象：SKU\n渠道：现代渠道 KA';
const repeated = '动销率口径重复句。中间说明。动销率口径重复句。';
const raws: Record<string, { title: string; body: string }> = {
  [id.r1]: { title: '门店占比材料', body: bodyStore },
  [id.r2]: { title: 'SKU 占比材料', body: bodySku },
  [id.r3]: { title: '重复引文材料', body: repeated },
  [id.rB]: { title: '派生底层材料', body: '动销率 = 售出门店数 / 总门店数' },
};
const wiki = (key: string, type: string, title: string, body: string, sources: string[] = []) => ({
  id: key,
  title,
  type,
  domain: 'fmcg',
  category: 'metric',
  aliases: [],
  tags: [],
  sources,
  created: '2026-12-18T00:00:00Z',
  updated: '2026-12-18T00:00:00Z',
  knowledge_status: 'needs_verification',
  confidence: 'low',
  source_level: 'D',
  review_status: 'reviewed',
  revision: 1,
  body,
  links: [],
});
const wikiA = wiki(
  'wiki-a',
  'metric',
  '动销率（门店口径）',
  [
    '---',
    'id: wiki-a',
    'title: 动销率（门店口径）',
    '---',
    '## 定义',
    '',
    '动销率指售出门店占总铺货门店数的比例。',
    '',
    '## 计算方式',
    '',
    `#### 来源摘录（用户归位）`,
    '',
    `- 证据 e1 · Raw ${id.r1} [2, 25)`,
    '动销率 = 售出商品的门店数 / 总铺货门店数',
    '',
    '#### 人工说明',
    '',
    '统计周期：每周（人工说明不应被提取）',
    '',
    '## 适用范围',
    '',
    '统计对象：门店',
    '',
    '## 常见误区',
    '',
    '统计对象：门店和 SKU 混用（不应被提取）',
    '',
  ].join('\n'),
  [id.r1],
);
const wikiB = wiki(
  'wiki-b',
  'metric',
  '动销率（SKU 口径）',
  '## 计算方式\n\n动销率 = 售出 SKU 数 / 在架总 SKU 数\n\n## 适用范围\n\n统计对象：SKU',
  [id.rB],
);
const wikiC = wiki('wiki-c', 'concept', '概念页（独立可见）', '## 定义\n\n独立概念正文哨兵C');
const wikiD = wiki(
  'wiki-d',
  'metric',
  '重复引文指标',
  [
    '## 计算方式',
    '',
    '#### 来源摘录（用户归位）',
    '',
    `- 证据 e1 · Raw ${id.r3} [0, 8)`,
    '动销率口径重复句',
    '',
    '#### 来源摘录（人工归位）',
    '',
    `- 证据 e2 · Raw ${id.r3} [14, 22)`,
    '动销率口径重复句',
  ].join('\n'),
  [id.r3],
);
const wikiDerived = {
  ...wiki('wiki-derived', 'metric', '递归派生指标页', '## 定义\n\n派生正文哨兵D', []),
  answerDerivations: [
    {
      answerId: '11111111-aaaa-4aaa-8aaa-111111111111',
      answerRevision: 1,
      wikiIds: ['wiki-b'],
      rawIds: [],
      manualWikiIds: [],
      containsInference: false,
    },
  ],
};
const pages: Record<string, ReturnType<typeof wiki>> = {
  'wiki-a': wikiA,
  'wiki-b': wikiB,
  'wiki-c': wikiC,
  'wiki-d': wikiD,
  'wiki-derived': wikiDerived as ReturnType<typeof wiki>,
};
const schema = {
  types: [
    { id: 'metric', label: '指标' },
    { id: 'concept', label: '概念' },
  ],
  categories: [{ id: 'metric', label: '指标' }],
  pageTemplates: {
    metric: {
      sections: [
        { key: 'definition', label: '定义' },
        { key: 'formula', label: '计算方式' },
      ],
    },
  },
  enums: {
    knowledge_status: ['needs_verification'],
    confidence: ['low'],
    source_level: ['D'],
    review_status: ['reviewed'],
  },
  sourcePolicy: { levels: [], guidance: '' },
  freshnessEnabled: false,
};
const summaryOf = (page: ReturnType<typeof wiki>) => ({ ...page, body: undefined });
const summaryHits = () => [
  { kind: 'raw', id: id.r1, title: raws[id.r1]!.title },
  { kind: 'raw', id: id.r2, title: raws[id.r2]!.title },
  { kind: 'raw', id: id.r3, title: raws[id.r3]!.title },
  { kind: 'wiki', id: 'wiki-a', title: wikiA.title },
  { kind: 'wiki', id: 'wiki-b', title: wikiB.title },
  { kind: 'wiki', id: 'wiki-c', title: wikiC.title },
  { kind: 'wiki', id: 'wiki-d', title: wikiD.title },
  { kind: 'wiki', id: 'wiki-derived', title: wikiDerived.title },
];
const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const denied = (status = 403) =>
  reply({ error: { code: 'MEETING_SOURCE_RESTRICTED', message: '来源不可用。' } }, status);
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function wait(check: () => boolean, label: string) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (check()) return;
    await act(async () => {
      await tick(10);
    });
  }
  assert.fail(`等待超时：${label}`);
}
async function click(target: Element | undefined | null, label = '') {
  assert(target, label);
  await act(async () => {
    target.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await tick();
  });
}
async function select(target: HTMLSelectElement, value: string) {
  await act(async () => {
    target.value = value;
    target.dispatchEvent(new window.Event('change', { bubbles: true }));
    await tick();
  });
}
async function input(target: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const prototype =
      target instanceof window.HTMLTextAreaElement
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(target, value);
    target.dispatchEvent(new window.Event('input', { bubbles: true }));
    await tick();
  });
}
const button = (scope: ParentNode, text: string, exact = true) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find((node) =>
    exact ? node.textContent?.trim() === text : node.textContent?.includes(text),
  );
const panel = (container: ParentNode) => container.querySelector<HTMLElement>('#wiki-view-metric-compare')!;
const panelText = (container: ParentNode) => panel(container).textContent ?? '';
const side = (container: ParentNode, key: 'A' | 'B') =>
  container.querySelector<HTMLElement>(`[data-metric-side="${key}"]`)!;
const sideText = (container: ParentNode, key: 'A' | 'B') => side(container, key).textContent ?? '';
const cell = (container: ParentNode, key: string) =>
  container.querySelector<HTMLElement>(`[data-metric-cell="${key}"]`)!;

type Intercept = (route: string) => Promise<Response> | undefined;
async function harness(options: { intercept?: Intercept; drawer?: boolean } = {}) {
  const nativeFetch = globalThis.fetch;
  const calls: Array<{ route: string; method: string }> = [];
  let intercept: Intercept = options.intercept ?? (() => undefined);
  globalThis.fetch = async (url, init = {}) => {
    const route = String(url),
      method = init.method ?? 'GET';
    calls.push({ route, method });
    const overridden = intercept(route);
    if (overridden) return overridden;
    if (route === '/api/wiki/schema') return reply(schema);
    if (route === '/api/wiki-learning-map')
      return reply({
        revision: 0,
        steps: [],
        summary: { completedSteps: 0, totalSteps: 4, learnedCount: 0, totalVisibleCount: 0 },
        resumeTarget: null,
        stockoutTarget: null,
      });
    if (route.startsWith('/api/raw?') || route.startsWith('/api/drafts?') || route === '/api/knowledge/workflows')
      return reply({ items: [] });
    if (route === '/api/wiki?summary=true')
      return reply({ items: Object.values(pages).map(summaryOf), categoryCounts: { metric: 4, concept: 1 } });
    if (route.startsWith('/api/wiki?')) {
      const q = new URL(route, 'http://localhost/').searchParams.get('q') ?? '';
      const items = Object.values(pages).filter((page) => !q || page.title.includes(q));
      return reply({ items: items.map(summaryOf), categoryCounts: { metric: items.length } });
    }
    if (route === '/api/workspace/search-summary') return reply(summaryHits());
    const rawRead = /^\/api\/raw\/([^?]+)\?inspector=true$/u.exec(route);
    if (rawRead)
      return raws[rawRead[1]!]
        ? reply({ id: rawRead[1], ...raws[rawRead[1]!] })
        : reply({ error: { message: '没有找到' } }, 404);
    const rawOther = /^\/api\/raw\/([^?]+)$/u.exec(route);
    if (rawOther)
      return raws[rawOther[1]!]
        ? reply({ id: rawOther[1], ...raws[rawOther[1]!] })
        : reply({ error: { message: '没有找到' } }, 404);
    const wikiRead = /^\/api\/wiki\/([^/?]+)$/u.exec(route);
    if (wikiRead)
      return pages[wikiRead[1]!] ? reply(pages[wikiRead[1]!]) : reply({ error: { message: '没有找到' } }, 404);
    if (route.startsWith('/api/audits')) return reply({ items: [] });
    if (route.endsWith('/references')) return reply({ items: [] });
    return reply({ error: { message: '隔离未知页面' } }, 404);
  };
  const container = window.document.getElementById('root')!;
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <div>
        <WikiPage onOpenRaw={() => {}} onChanged={() => {}} />
        {options.drawer === false ? null : <InspectorDrawer onNavigate={() => false} />}
      </div>,
    );
    await tick();
  });
  return {
    container,
    calls,
    intercept: (next: Intercept) => {
      intercept = next;
    },
    count: (route: string) => calls.filter((call) => call.route === route).length,
    clean: async () => {
      await act(async () => {
        root.unmount();
        await tick();
      });
      globalThis.fetch = nativeFetch;
    },
  };
}
async function openCompare(f: Awaited<ReturnType<typeof harness>>) {
  await click(f.container.querySelector<HTMLElement>('#wiki-tab-metric-compare'), '口径对比 tab');
  await wait(() => f.container.querySelector('[data-metric-catalog-status="ready"]') !== null, '可见目录');
}
const selectBox = (f: Awaited<ReturnType<typeof harness>>, key: 'A' | 'B') =>
  f.container.querySelector<HTMLSelectElement>(`[aria-label="口径 ${key} 来源"]`)!;

test('FMCG01 UI compare catalog is lazy and independent of overview filters; metric detail prefills 口径 A', async () => {
  const f = await harness();
  try {
    const primaryTabs = f.container.querySelector('[aria-label="Wiki资料库视图"]')!;
    assert.deepEqual(
      [...primaryTabs.querySelectorAll('[role="tab"]')].map((tab) => tab.id),
      ['wiki-tab-hub', 'wiki-tab-ask', 'wiki-tab-overview', 'wiki-tab-raw', 'wiki-tab-map'],
    );
    const compareButton = f.container.querySelector<HTMLButtonElement>('#wiki-tab-metric-compare')!;
    const utilities = f.container.querySelector('[role="group"][aria-label="Wiki 工具"]')!;
    assert.equal(compareButton.parentElement, utilities);
    assert.equal(button(utilities, '管理')?.parentElement, utilities);
    assert.equal(compareButton.getAttribute('aria-controls'), 'wiki-view-metric-compare');
    assert.equal(compareButton.getAttribute('aria-pressed'), 'false');
    assert.equal(f.container.querySelector('#wiki-view-metric-compare')?.hasAttribute('hidden'), true);
    await click(f.container.querySelector('#wiki-tab-overview'), 'Wiki百科');
    await wait(() => (f.container.querySelector('.wiki-detail')?.textContent ?? '').includes(wikiA.title), '总览详情');
    assert.equal(f.count('/api/workspace/search-summary'), 0);
    assert.equal(f.container.querySelector('#wiki-view-metric-compare .wiki-metric-compare'), null);
    await input(f.container.querySelector<HTMLInputElement>('[aria-label="搜索 Wiki"]')!, '动销率');
    await wait(() => f.container.querySelectorAll('.wiki-list-item').length === 2, '总览筛选后仅两条');
    await click(
      [...f.container.querySelectorAll<HTMLButtonElement>('.wiki-list-item')].find((node) =>
        node.textContent!.includes(wikiA.title),
      ),
      '指标页',
    );
    await wait(
      () => (f.container.querySelector('.wiki-detail')?.textContent ?? '').includes('动销率指售出门店'),
      '指标页详情',
    );
    await click(button(f.container.querySelector('.wiki-detail')!, '口径对比'), '口径对比按钮');
    assert.equal(compareButton.getAttribute('aria-pressed'), 'true');
    await wait(() => f.container.querySelector('[data-metric-catalog-status="ready"]') !== null, '可见目录');
    assert.equal(f.count('/api/workspace/search-summary'), 1);
    await wait(() => side(f.container, 'A').getAttribute('data-metric-status') === 'ready', '预填口径 A');
    assert(sideText(f.container, 'A').includes(wikiA.title));
    assert(sideText(f.container, 'B').includes('未选择口径 B'));
    assert(panelText(f.container).includes('已选择口径 A，请选择口径 B 开始对比'));
    assert.equal(f.container.querySelector('[data-metric-table]'), null);
    assert.equal(sideText(f.container, 'B').includes('未说明'), false, '未选侧不填充 6 个未说明');
    assert.equal(panelText(f.container).includes('missingFields'), false);
    const options = [...selectBox(f, 'A').querySelectorAll('option')].map((option) => option.textContent);
    assert(options.includes(wikiC.title), '对比目录独立于总览筛选');
    assert.equal([...f.container.querySelectorAll('.wiki-list-item')].length, 2, '总览筛选保持');
    assert.deepEqual(
      [...selectBox(f, 'A').querySelectorAll('optgroup')].map((group) => group.label),
      ['指标页', '其他可见 Wiki', 'Raw'],
    );
    assert(selectBox(f, 'A').querySelector('optgroup[label="指标页"]')!.textContent!.includes(wikiB.title));
    assert(selectBox(f, 'A').querySelector('optgroup[label="其他可见 Wiki"]')!.textContent!.includes(wikiC.title));
    // Wiki whitelist: 人工说明 and 常见误区 never feed the parser; the user-placed quote binds to its Raw hint.
    assert(sideText(f.container, 'A').includes('出处：Raw · 门店占比材料'));
    assert.equal(sideText(f.container, 'A').includes('每周'), false);
    assert.equal(sideText(f.container, 'A').includes('混用'), false);
  } finally {
    await f.clean();
  }
});

test('FMCG01 UI explicit denominator difference, missing 未说明, same-source notice, swap and tab switch keep manual framing', async () => {
  const f = await harness({ drawer: false });
  try {
    await openCompare(f);
    await select(selectBox(f, 'A'), `raw:${id.r1}`);
    await select(selectBox(f, 'B'), `raw:${id.r2}`);
    await wait(() => f.container.querySelector('[data-metric-table]') !== null, '对比表');
    assert(f.container.querySelector('[data-metric-warning="denominator"]')!.textContent!.includes('分母口径存在差异'));
    assert.equal(
      f.container.querySelector('[data-metric-row="denominator"]')!.getAttribute('data-metric-state'),
      'different',
    );
    assert.equal(
      f.container.querySelector('[data-metric-row="subject"]')!.getAttribute('data-metric-state'),
      'different',
    );
    assert(cell(f.container, 'A:denominator').textContent!.includes('总铺货门店数'));
    assert(cell(f.container, 'B:denominator').textContent!.includes('在架总 SKU 数'));
    assert(cell(f.container, 'A:channel').textContent!.includes('未说明'));
    assert(cell(f.container, 'B:period').textContent!.includes('未说明'));
    assert.equal(
      f.container.querySelector('[data-metric-row="period"]')!.getAttribute('data-metric-state'),
      'incomplete',
    );
    assert.equal(f.container.querySelector('[data-metric-warning="ratio-hint"]'), null);
    assert(panelText(f.container).includes('仅并排展示双方来源口径与手工框选原文，不做自动计算或换算'));
    assert.equal(f.container.querySelector('.metric-same'), null);
    // Same source on both sides: explicit notice, no comparison and no "字面一致".
    await select(selectBox(f, 'B'), `raw:${id.r1}`);
    await wait(() => f.container.querySelector('[data-metric-warning="same-source"]') !== null, '同源提示');
    assert.equal(f.container.querySelector('[data-metric-table]'), null);
    assert.equal(panelText(f.container).includes('字面一致'), false);
    await select(selectBox(f, 'B'), `raw:${id.r2}`);
    await wait(() => f.container.querySelector('[data-metric-table]') !== null, '对比表恢复');
    // Manual framing through the sentence picker feeds the single selection bar, then the field.
    await click(button(side(f.container, 'A'), '展开原文'), '展开原文');
    await click(side(f.container, 'A').querySelector<HTMLElement>('.metric-sentence-picker summary')!, '按句点选');
    await click(
      [...side(f.container, 'A').querySelectorAll<HTMLButtonElement>('.metric-sentence-picker button')].find((node) =>
        node.textContent?.includes('统计对象：门店'),
      ),
      '句点选',
    );
    assert(
      side(f.container, 'A')
        .querySelector('[data-metric-selection="A"]')!
        .textContent!.includes('当前选段：统计对象：门店'),
    );
    assert.equal(f.container.querySelectorAll('[data-metric-selection]').length, 2, '每侧只有一条归位条');
    await click(button(side(f.container, 'A'), '归位为周期'), '归位为周期');
    await wait(() => cell(f.container, 'A:period').textContent!.includes('手工框选'), '手工框选徽标');
    assert(cell(f.container, 'A:period').textContent!.includes('统计对象：门店'));
    // Swap carries manual framing and quotes as a whole; tab switches keep the workbench state.
    await click(button(f.container, '互换左右'), '互换左右');
    assert.equal(selectBox(f, 'A').value, `raw:${id.r2}`);
    assert.equal(selectBox(f, 'B').value, `raw:${id.r1}`);
    assert(cell(f.container, 'B:period').textContent!.includes('手工框选'));
    assert(cell(f.container, 'A:period').textContent!.includes('未说明'));
    await click(f.container.querySelector<HTMLElement>('#wiki-tab-overview'), '返回总览');
    assert.equal(panel(f.container).hidden, true);
    await click(f.container.querySelector<HTMLElement>('#wiki-tab-metric-compare'), '再次打开');
    assert.equal(panel(f.container).hidden, false);
    assert(cell(f.container, 'B:period').textContent!.includes('手工框选'));
    assert.equal(f.count('/api/workspace/search-summary'), 1, '切回 Tab 不重复请求目录');
    await click(button(cell(f.container, 'B:period'), '清除'), '清除手工字段');
    assert(cell(f.container, 'B:period').textContent!.includes('未说明'));
    await click(button(side(f.container, 'B'), '重置为自动提取'), '重置');
    assert(cell(f.container, 'B:period').textContent!.includes('月度'));
    assert.equal(cell(f.container, 'B:period').textContent!.includes('手工框选'), false);
  } finally {
    await f.clean();
  }
});

test('FMCG01 UI strict UTF-16 framing through DOM selection回源 highlights the exact Raw offset and keeps focus and state after closing', async () => {
  const f = await harness();
  try {
    await openCompare(f);
    await select(selectBox(f, 'A'), `raw:${id.r1}`);
    await wait(() => side(f.container, 'A').getAttribute('data-metric-status') === 'ready', '口径 A');
    await click(button(side(f.container, 'A'), '展开原文'), '展开原文');
    const pre = side(f.container, 'A').querySelector<HTMLPreElement>('.metric-source-body')!;
    assert.equal(pre.textContent, bodyStore, '原文区与正文逐字一致');
    const target = '总铺货门店数';
    const start = bodyStore.indexOf(target);
    assert(start > 2, '选区位于代理对之后');
    await act(async () => {
      const node = pre.firstChild!;
      const range = window.document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + target.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      pre.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }));
      await tick();
    });
    const bar = side(f.container, 'A').querySelector('[data-metric-selection="A"]')!;
    assert(bar.textContent!.includes(`当前选段：${target}`));
    await click(button(side(f.container, 'A'), '归位为分母'), '归位为分母');
    const sideDenominator = () =>
      side(f.container, 'A').querySelector<HTMLElement>('[data-metric-side-field="A:denominator"]')!;
    await wait(() => sideDenominator().textContent!.includes('手工框选'), '手工分母');
    // Framing only ever slices the exact range; an inconsistent range is rejected instead of searched.
    assert.equal(sideDenominator().textContent!.includes('总铺货门店数'), true);
    await click(button(sideDenominator(), '回源'), '回源');
    await wait(() => f.container.querySelector('.source-inspector mark') !== null, '抽屉高亮');
    const mark = f.container.querySelector('.source-inspector mark')!;
    assert.equal(mark.textContent, target);
    assert.equal(
      f.container.querySelector('.source-inspector pre')!.textContent,
      bodyStore,
      '高亮前后文本拼回即原文（UTF-16 偏移精确）',
    );
    const trigger = button(sideDenominator(), '回源')!;
    assert.equal(f.container.querySelector('.source-inspector h2')!.textContent, '门店占比材料');
    await click(button(f.container.querySelector('.source-inspector')!, '关闭'), '关闭抽屉');
    assert.equal(f.container.querySelector('.source-inspector'), null);
    assert.equal(window.document.activeElement, trigger, '关闭抽屉后焦点回到回源按钮');
    assert(sideDenominator().textContent!.includes('手工框选'), '关闭抽屉不丢状态');
    // Duplicate quotes at different positions keep their own precise starts and highlight separately.
    await select(selectBox(f, 'B'), 'wiki:wiki-d');
    await wait(() => side(f.container, 'B').getAttribute('data-metric-status') === 'ready', '重复引文 Wiki');
    const evidences = [...cell(f.container, 'B:evidence').querySelectorAll('[data-metric-evidence]')];
    const repeatedItems = evidences.filter((node) => node.textContent!.includes('动销率口径重复句'));
    assert(repeatedItems.length >= 2);
    const rawButtons = repeatedItems.map((node) => button(node, '回源 Raw')!);
    assert.equal(rawButtons.length, 2, '两处引文各自绑定 Raw 偏移');
    await click(rawButtons[1], '第二处引文回源 Raw');
    await wait(() => f.container.querySelector('.source-inspector mark') !== null, '第二处高亮');
    const pre2 = f.container.querySelector('.source-inspector pre')!;
    const before = pre2.firstChild!.textContent!;
    assert.equal(before.length, repeated.indexOf('动销率口径重复句', 1), '高亮位置等于第二次出现的 UTF-16 偏移');
    assert.equal(f.container.querySelector('.source-inspector mark')!.textContent, '动销率口径重复句');
  } finally {
    await f.clean();
  }
});

test('FMCG01 UI revocation hides both sides at once, ignores late catalog and body responses, and restores only re-verified items', async () => {
  const staleBody = deferred<Response>();
  const heldCatalog = deferred<Response>();
  const lateCatalog = deferred<Response>();
  let catalogHolds = 0;
  const f = await harness();
  try {
    await openCompare(f);
    await select(selectBox(f, 'A'), 'wiki:wiki-derived');
    await select(selectBox(f, 'B'), 'wiki:wiki-b');
    await wait(
      () =>
        side(f.container, 'A').getAttribute('data-metric-status') === 'ready' &&
        side(f.container, 'B').getAttribute('data-metric-status') === 'ready',
      '双侧就绪',
    );
    assert(sideText(f.container, 'A').includes('派生正文哨兵D'));
    assert(sideText(f.container, 'B').includes('在架总 SKU 数'));
    assert(
      f.calls.some((call) => call.route === `/api/raw/${id.rB}?inspector=true`),
      'Wiki 关联 Raw 经守卫接口校验',
    );
    // A late body response for a re-selection of B and a held catalog must never resurface revoked content.
    // After the server-side revocation the authoritative Wiki catalog no longer lists the basis or the derived page.
    const visibleAfterRevocation = Object.values(pages)
      .filter((page) => page.id !== 'wiki-b' && page.id !== 'wiki-derived')
      .map(summaryOf);
    f.intercept((route) =>
      route === `/api/wiki/wiki-b`
        ? staleBody.promise
        : route === '/api/workspace/search-summary' && catalogHolds++ === 0
          ? heldCatalog.promise
          : route === '/api/wiki?summary=true'
            ? Promise.resolve(reply({ items: visibleAfterRevocation, categoryCounts: { metric: 2, concept: 1 } }))
            : route === '/api/wiki/wiki-derived'
              ? Promise.resolve(denied(403))
              : undefined,
    );
    await select(selectBox(f, 'B'), 'wiki:wiki-b');
    await wait(() => side(f.container, 'B').getAttribute('data-metric-status') === 'loading', 'B 重新读取中');
    await act(async () => {
      window.dispatchEvent(
        new window.CustomEvent('workspace-source-revoked', { detail: { kind: 'wiki', id: 'wiki-b' } }),
      );
      await tick();
    });
    assert.equal(side(f.container, 'B').getAttribute('data-metric-status'), 'revoked');
    assert(sideText(f.container, 'B').includes(REVOKED_MESSAGE));
    assert.equal(side(f.container, 'A').getAttribute('data-metric-status'), 'rechecking', '递归派生 Wiki 立即挂起');
    assert(sideText(f.container, 'A').includes(RECHECKING_MESSAGE));
    assert(!panelText(f.container).includes(wikiDerived.title));
    assert(!button(side(f.container, 'A'), '查看来源全文'));
    assert.equal(panelText(f.container).includes('派生正文哨兵D'), false);
    assert.equal(panelText(f.container).includes('在架总 SKU 数'), false);
    assert.equal(f.container.querySelector('[data-metric-table]'), null);
    assert.equal(
      f.container.querySelector('[data-metric-catalog-status]')!.getAttribute('data-metric-catalog-status'),
      'rechecking',
    );
    assert.equal(selectBox(f, 'A'), null, '复核期间不展示旧目录');
    await act(async () => {
      staleBody.resolve(reply({ ...wikiB, body: '迟到旧正文哨兵' }));
      await tick();
    });
    assert.equal(panelText(f.container).includes('迟到旧正文哨兵'), false);
    assert.equal(side(f.container, 'B').getAttribute('data-metric-status'), 'revoked');
    // The authoritative catalog no longer lists the derived Wiki or its basis; the derived side is cleared for good.
    await act(async () => {
      heldCatalog.resolve(reply(summaryHits().filter((hit) => hit.id !== 'wiki-b' && hit.id !== 'wiki-derived')));
      await tick();
    });
    await wait(() => f.container.querySelector('[data-metric-catalog-status="ready"]') !== null, '权威目录');
    await wait(() => side(f.container, 'A').getAttribute('data-metric-status') === 'revoked', '派生 Wiki 复核后清空');
    assert(sideText(f.container, 'A').includes(REVOKED_MESSAGE));
    assert.equal(panelText(f.container).includes('派生正文哨兵D'), false);
    assert.equal(
      [...selectBox(f, 'B').querySelectorAll('option')].some((option) => option.textContent!.includes('SKU 口径')),
      false,
    );
    assert.equal(
      f.calls.filter((call) => call.route === '/api/wiki/wiki-derived').length,
      1,
      '目录已不含派生项则不再读取',
    );
    // Unaffected visible items load again through the guarded reads after the revocation.
    f.intercept(() => undefined);
    await select(selectBox(f, 'B'), 'wiki:wiki-c');
    await wait(() => side(f.container, 'B').getAttribute('data-metric-status') === 'ready', '独立可见项');
    assert(sideText(f.container, 'B').includes('独立概念正文哨兵C'));
    // A revocation naming an unrelated Wiki suspends both loaded Wiki sides; only the guard re-check restores them.
    await select(selectBox(f, 'A'), 'wiki:wiki-c');
    await select(selectBox(f, 'B'), 'wiki:wiki-d');
    await wait(
      () =>
        side(f.container, 'A').getAttribute('data-metric-status') === 'ready' &&
        side(f.container, 'B').getAttribute('data-metric-status') === 'ready',
      '两侧独立可见项',
    );
    let lateHolds = 0;
    f.intercept((route) =>
      route === '/api/workspace/search-summary' && lateHolds++ === 0 ? lateCatalog.promise : undefined,
    );
    await act(async () => {
      window.dispatchEvent(
        new window.CustomEvent('workspace-source-revoked', { detail: { kind: 'wiki', id: 'wiki-unrelated' } }),
      );
      await tick();
    });
    assert.equal(side(f.container, 'A').getAttribute('data-metric-status'), 'rechecking');
    assert.equal(side(f.container, 'B').getAttribute('data-metric-status'), 'rechecking');
    assert.equal(panelText(f.container).includes('独立概念正文哨兵C'), false);
    assert.equal(panelText(f.container).includes('动销率口径重复句'), false);
    await wait(() => lateHolds === 1, '新一轮目录请求已发出');
    // A second revocation while that catalog is still pending invalidates it; its late answer is dropped.
    await act(async () => {
      window.dispatchEvent(
        new window.CustomEvent('workspace-source-revoked', { detail: { kind: 'wiki', id: 'wiki-unrelated-2' } }),
      );
      await tick();
    });
    await wait(
      () =>
        f.container.querySelector('[data-metric-catalog-status="ready"]') !== null &&
        side(f.container, 'A').getAttribute('data-metric-status') === 'ready' &&
        side(f.container, 'B').getAttribute('data-metric-status') === 'ready',
      '守卫复核恢复',
    );
    assert(sideText(f.container, 'A').includes('独立概念正文哨兵C'));
    assert(sideText(f.container, 'B').includes('动销率口径重复句'));
    assert.equal(panelText(f.container).includes(RECHECKING_MESSAGE), false);
    await act(async () => {
      lateCatalog.resolve(reply([{ kind: 'wiki', id: 'wiki-b', title: '迟到目录哨兵' }, ...summaryHits()]));
      await tick();
    });
    assert.equal(panelText(f.container).includes('迟到目录哨兵'), false, '迟到目录不能恢复已撤销项');
    assert.equal(f.container.querySelector('[data-metric-warning="denominator"]'), null);
  } finally {
    heldCatalog.resolve(reply(summaryHits()));
    lateCatalog.resolve(reply(summaryHits()));
    staleBody.resolve(reply(wikiB));
    await f.clean();
  }
});

test('FMCG01 UI hides suspended sources from both catalogs until the latest body guard succeeds', async () => {
  const derivedGuard = deferred<Response>();
  const independentGuard = deferred<Response>();
  const f = await harness();
  const status = (key: 'A' | 'B') => side(f.container, key).getAttribute('data-metric-status');
  const assertHidden = (item: typeof wikiA, key: 'A' | 'B') => {
    assert(!panelText(f.container).includes(item.title));
    for (const sideKey of ['A', 'B'] as const) {
      const select = selectBox(f, sideKey);
      assert.equal(select.querySelectorAll(`option[value="wiki:${item.id}"]`).length, 0);
      assert(!select.querySelector('option:checked')?.textContent?.includes(item.title));
    }
    assert.equal(selectBox(f, key).value, '');
    assert.equal(selectBox(f, key).querySelector('option:checked')?.textContent, RECHECKING_MESSAGE);
  };
  try {
    await openCompare(f);
    await select(selectBox(f, 'A'), 'wiki:wiki-a');
    await select(selectBox(f, 'B'), 'wiki:wiki-derived');
    await wait(() => status('A') === 'ready' && status('B') === 'ready', '双侧初次通过');
    let derivedRevoked = false;
    f.intercept((route) => {
      if (route === '/api/wiki/wiki-a') return Promise.resolve(denied(409));
      if (route === '/api/wiki/wiki-derived') return derivedGuard.promise;
      if (route === '/api/wiki?summary=true')
        return Promise.resolve(
          reply({
            items: Object.values(pages)
              .filter((item) => item.id !== wikiA.id && (!derivedRevoked || item.id !== wikiDerived.id))
              .map(summaryOf),
            categoryCounts: {},
          }),
        );
    });
    await click(button(side(f.container, 'A'), '查看来源全文'), 'A 的 Raw 缺失，抽屉返回 409');
    await wait(() => f.count('/api/wiki/wiki-derived') === 2, '新目录已返回 200，派生守卫延迟');
    assert.equal(status('A'), 'revoked');
    assert.equal(status('B'), 'rechecking');
    assertHidden(wikiDerived, 'B');
    derivedRevoked = true;
    await act(async () => {
      derivedGuard.resolve(denied(403));
      await tick();
    });
    await wait(() => status('B') === 'revoked' && !!selectBox(f, 'A'), '守卫拒绝后刷新目录');
    assert(!panelText(f.container).includes(wikiDerived.title));
    assert.equal(selectBox(f, 'B').value, '');

    f.intercept(() => undefined);
    await select(selectBox(f, 'B'), 'wiki:wiki-c');
    await wait(() => status('B') === 'ready', '独立 Wiki 初次就绪');
    const reads = f.count('/api/wiki/wiki-c');
    f.intercept((route) => (route === '/api/wiki/wiki-c' ? independentGuard.promise : undefined));
    await act(async () => {
      window.dispatchEvent(new window.CustomEvent('workspace-source-revoked', { detail: { kind: 'raw', id: id.rB } }));
      await tick();
    });
    await wait(() => f.count('/api/wiki/wiki-c') > reads, '独立 Wiki 的最新守卫已发起');
    assertHidden(wikiC, 'B');
    await act(async () => {
      independentGuard.resolve(reply(wikiC));
      await tick();
    });
    await wait(() => status('B') === 'ready', '独立 Wiki 复核通过');
    assert.equal(selectBox(f, 'B').value, 'wiki:wiki-c');
    assert.equal(selectBox(f, 'B').querySelector('option:checked')?.textContent, wikiC.title);
    assert.equal(selectBox(f, 'A').querySelector('option[value="wiki:wiki-c"]')?.textContent, wikiC.title);
  } finally {
    derivedGuard.resolve(denied(403));
    independentGuard.resolve(reply(wikiC));
    await f.clean();
  }
});

test('FMCG01 UI guides a single blank source and permits guarded full-text inspection', async () => {
  const f = await harness({
    intercept: (route) =>
      route === '/api/workspace/search-summary'
        ? Promise.resolve(reply(summaryHits().filter((entry) => entry.id === id.r3)))
        : route === '/api/wiki?summary=true'
          ? Promise.resolve(reply({ items: [], categoryCounts: {} }))
          : undefined,
  });
  try {
    await openCompare(f);
    assert.match(panelText(f.container), /可见资料不足 2 条/u);
    await select(selectBox(f, 'A'), `raw:${id.r3}`);
    await wait(() => side(f.container, 'A').getAttribute('data-metric-status') === 'ready', '空字段来源');
    assert.match(sideText(f.container, 'A'), /可在原文中手工框选/u);
    assert.equal(side(f.container, 'A').querySelector('pre')?.textContent, repeated);
    assert.match(sideText(f.container, 'B'), /未选择口径 B/u);
    assert.doesNotMatch(sideText(f.container, 'B'), /未说明/u);
    await click(button(side(f.container, 'A'), '查看来源全文'), '查看来源全文');
    await wait(() => f.container.querySelector('.source-inspector pre')?.textContent === repeated, '守卫抽屉原文');
    assert.equal(f.count('/api/raw/' + id.r3 + '?inspector=true'), 2);
  } finally {
    await f.clean();
  }
});

test('FMCG01 UI guarded read failures on the selected source enter the same revocation path as the drawer event', async () => {
  const f = await harness();
  try {
    await openCompare(f);
    f.intercept((route) => (route === `/api/raw/${id.r2}?inspector=true` ? Promise.resolve(denied(403)) : undefined));
    await select(selectBox(f, 'A'), `raw:${id.r2}`);
    await wait(() => side(f.container, 'A').getAttribute('data-metric-status') === 'revoked', '主选 403 统一失效');
    assert(sideText(f.container, 'A').includes(REVOKED_MESSAGE));
    assert.equal(sideText(f.container, 'A').includes(bodySku), false);
    // A Wiki whose associated Raw is denied at read time is cleared through the same path.
    f.intercept((route) => (route === `/api/raw/${id.rB}?inspector=true` ? Promise.resolve(denied(409)) : undefined));
    await select(selectBox(f, 'B'), 'wiki:wiki-b');
    await wait(() => side(f.container, 'B').getAttribute('data-metric-status') === 'revoked', '关联 Raw 409 统一失效');
    assert(sideText(f.container, 'B').includes(REVOKED_MESSAGE));
    assert.equal(sideText(f.container, 'B').includes('在架总 SKU 数'), false);
    // Non-permission failures never display content either and invite a retry.
    f.intercept((route) => (route === `/api/raw/${id.r1}?inspector=true` ? Promise.resolve(denied(500)) : undefined));
    await select(selectBox(f, 'A'), `raw:${id.r1}`);
    await wait(() => side(f.container, 'A').getAttribute('data-metric-status') === 'failed', '非权限失败');
    assert(sideText(f.container, 'A').includes('无法读取来源，请重试'));
    assert.equal(sideText(f.container, 'A').includes(bodyStore), false);
  } finally {
    await f.clean();
  }
});
