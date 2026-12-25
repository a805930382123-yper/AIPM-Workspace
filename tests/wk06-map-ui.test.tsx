import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import type { WikiSchema, WikiSummary } from '../app/api';
import type {
  KnowledgeMapSnapshot,
  WikiMapDomain,
  WikiMapLegacyCategory,
  WikiMapMoveResult,
  WikiMapPageDetail,
} from '../app/api/wiki-map';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
const { window } = dom;
for (const [name, value] of Object.entries({
  window,
  document: window.document,
  history: window.history,
  location: window.location,
  navigator: window.navigator,
  sessionStorage: window.sessionStorage,
  localStorage: window.localStorage,
  HTMLElement: window.HTMLElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLSelectElement: window.HTMLSelectElement,
  HTMLTextAreaElement: window.HTMLTextAreaElement,
  HTMLButtonElement: window.HTMLButtonElement,
  Event: window.Event,
  MouseEvent: window.MouseEvent,
  KeyboardEvent: window.KeyboardEvent,
  Node: window.Node,
  requestAnimationFrame: (cb: FrameRequestCallback) => window.setTimeout(() => cb(Date.now()), 0),
  cancelAnimationFrame: (id: number) => window.clearTimeout(id),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
}
window.HTMLElement.prototype.scrollIntoView = () => {};

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { WikiMapView } = await import('../app/pages/wiki/WikiMapView.tsx');

const uuid = (n: number) => '60000000-0000-4000-8000-' + String(n).padStart(12, '0');
const now = '2026-12-25T09:00:00.000Z';
const DISCLAIMER = '以下为基于当前资料与链接生成的知识缺口建议，并非已确认的业务事实，也不会自动写入正式 Wiki。';
const json = (value: unknown, status = 200) => Response.json(value, { status });

async function flush(turns = 6) {
  for (let i = 0; i < turns; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function mount(t: TestContext, element: React.ReactElement) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(element);
  });
  await flush(6);
  t.after(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });
  return host;
}

function setInputValue(element: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto =
    element instanceof window.HTMLSelectElement
      ? window.HTMLSelectElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new window.Event('input', { bubbles: true }));
  element.dispatchEvent(new window.Event('change', { bubbles: true }));
}

function buttonByText(container: Element, label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find((btn) => btn.textContent?.trim() === label);
  assert.ok(found, `Expected button "${label}" in:\n${container.textContent}`);
  return found;
}

const sampleSchema: WikiSchema = {
  freshnessEnabled: true,
  domain: 'fmcg',
  types: [{ id: 'concept', label: '概念', description: '' }],
  categories: [
    { id: 'industry_basics', label: '行业基础' },
    { id: 'channel', label: '渠道' },
    { id: 'distributor', label: '经销商' },
  ],
  enums: {},
  pageTemplates: {
    source: { sections: [] },
    concept: { sections: [] },
    entity: { sections: [] },
    business_process: { sections: [] },
    metric: { sections: [] },
    synthesis: { sections: [] },
  },
  sourcePolicy: { levels: [], guidance: '' },
};

const baseLegacyCategories: WikiMapLegacyCategory[] = [
  { id: 'industry_basics', label: '行业基础', domainId: 'industry_model', count: 0 },
  { id: 'category', label: '品类', domainId: 'industry_model', count: 0 },
  { id: 'channel', label: '渠道', domainId: 'channel_sales', count: 1 },
  { id: 'sales', label: '销售', domainId: 'channel_sales', count: 0 },
  { id: 'distributor', label: '经销商', domainId: 'channel_sales', count: 1 },
  { id: 'store', label: '门店', domainId: 'retail_store', count: 0 },
  { id: 'product', label: '商品', domainId: 'product_marketing', count: 0 },
  { id: 'supply_chain', label: '供应链', domainId: 'supply_chain_fulfillment', count: 0 },
  { id: 'metric', label: '指标', domainId: 'data_metrics', count: 0 },
  { id: 'company_business', label: '公司业务', domainId: 'enterprise_digital', count: 1 },
  { id: 'customer', label: '客户项目', domainId: 'enterprise_digital', count: 0 },
  { id: 'ai_application', label: 'AI 应用', domainId: 'ai_product_app', count: 0 },
  { id: 'other', label: '其他', domainId: 'unclassified', count: 1 },
];

const distributorPage = {
  id: uuid(1),
  title: '经销商',
  type: 'concept' as const,
  revision: 2,
  updated: now,
  domainId: 'channel_sales' as const,
  domainLabel: '渠道与销售',
  legacyCategory: 'distributor',
  legacyCategoryLabel: '经销商',
  subtopic: '经销商',
  scopeHint: null,
  sourceCount: 3,
};

const rebatePage = {
  id: uuid(2),
  title: '经销商返利',
  type: 'concept' as const,
  revision: 1,
  updated: now,
  domainId: 'channel_sales' as const,
  domainLabel: '渠道与销售',
  legacyCategory: 'channel',
  legacyCategoryLabel: '渠道',
  subtopic: '经销商',
  scopeHint: null,
  sourceCount: 1,
};

const companyPage = {
  id: uuid(3),
  title: '总部数字化台账',
  type: 'entity' as const,
  revision: 1,
  updated: now,
  domainId: 'enterprise_digital' as const,
  domainLabel: '企业数字化',
  legacyCategory: 'company_business',
  legacyCategoryLabel: '公司业务',
  subtopic: null,
  scopeHint: 'company' as const,
  sourceCount: 1,
};

const unclassifiedPage = {
  id: uuid(4),
  title: '待确认概念草图',
  type: 'concept' as const,
  revision: 1,
  updated: now,
  domainId: 'unclassified' as const,
  domainLabel: '待分类',
  legacyCategory: 'other',
  legacyCategoryLabel: '其他',
  subtopic: null,
  scopeHint: null,
  sourceCount: 1,
};

function makeDomains(pages = [distributorPage, rebatePage, companyPage, unclassifiedPage]): WikiMapDomain[] {
  const specs: Array<Pick<WikiMapDomain, 'id' | 'label' | 'description' | 'legacyCategoryIds'>> = [
    {
      id: 'industry_model',
      label: '行业与商业模式',
      description: '快消行业基础、品类与商业模式。',
      legacyCategoryIds: ['industry_basics', 'category'],
    },
    {
      id: 'channel_sales',
      label: '渠道与销售',
      description: '渠道经营、销售管理与经销商。',
      legacyCategoryIds: ['channel', 'sales', 'distributor'],
    },
    { id: 'retail_store', label: '零售与门店', description: '零售经营与门店执行。', legacyCategoryIds: ['store'] },
    {
      id: 'product_marketing',
      label: '商品与营销',
      description: '商品规划、品牌与营销活动。',
      legacyCategoryIds: ['product'],
    },
    {
      id: 'supply_chain_fulfillment',
      label: '供应链与履约',
      description: '供应链协同、库存及履约。',
      legacyCategoryIds: ['supply_chain'],
    },
    {
      id: 'data_metrics',
      label: '数据指标',
      description: '指标定义、计算口径与业务分析。',
      legacyCategoryIds: ['metric'],
    },
    {
      id: 'enterprise_digital',
      label: '企业数字化',
      description: '公司业务、数字化能力与客户项目。',
      legacyCategoryIds: ['company_business', 'customer'],
    },
    {
      id: 'ai_product_app',
      label: 'AI 与产品应用',
      description: 'AI 能力、应用场景与产品实践。',
      legacyCategoryIds: ['ai_application'],
    },
    { id: 'unclassified', label: '待分类', description: '等待确认业务归属的页面。', legacyCategoryIds: ['other'] },
  ];
  return specs.map((spec) => {
    const matched = pages.filter((page) => page.domainId === spec.id);
    const subtopicMap = new Map<string, string[]>();
    for (const page of matched) {
      if (!page.subtopic) continue;
      const list = subtopicMap.get(page.subtopic) ?? [];
      list.push(page.id);
      subtopicMap.set(page.subtopic, list);
    }
    return {
      ...spec,
      count: matched.length,
      sourceCount: matched.reduce((sum, page) => sum + page.sourceCount, 0),
      subtopics: [...subtopicMap.entries()].map(([label, pageIds]) => ({
        label,
        count: pageIds.length,
        sourceCount: 3,
        pageIds,
      })),
      pages: matched,
    };
  });
}

function makeSnapshot(overrides: Partial<KnowledgeMapSnapshot> = {}): KnowledgeMapSnapshot {
  return {
    generatedAt: now,
    summary: {
      totalWikiCount: 4,
      activeDomainCount: 2,
      totalRawCount: 5,
      coveredRawCount: 4,
      uncoveredRawCount: 1,
      unclassifiedCount: 1,
      linkCount: 2,
      gapSuggestionCount: 4,
    },
    domains: makeDomains(),
    legacyCategories: baseLegacyCategories,
    clusters: [
      {
        clusterId: 'topic:dealer',
        label: '经销商',
        domainId: 'channel_sales',
        pageIds: [distributorPage.id, rebatePage.id],
        pages: [
          {
            id: distributorPage.id,
            title: distributorPage.title,
            domainId: 'channel_sales',
            legacyCategory: 'distributor',
          },
          { id: rebatePage.id, title: rebatePage.title, domainId: 'channel_sales', legacyCategory: 'channel' },
        ],
        sourceRawIds: [uuid(101), uuid(102), uuid(103)],
        sourceCount: 3,
        reason: '同一子主题的页面引用了共同来源，可核对后整理。',
        kind: 'merge_suggestion',
        isSuggestion: true,
        disclaimer: DISCLAIMER,
      },
    ],
    gaps: [
      {
        gapId: 'missing:二批商',
        kind: 'suggestion',
        type: 'missing_link_target',
        title: '二批商',
        linkText: '二批商',
        label: '建议',
        reason: '可见 Wiki 引用了这个主题，可核对链接或补充主题页。',
        pageIds: [rebatePage.id],
        sourceRawIds: [],
        isSuggestion: true,
        disclaimer: DISCLAIMER,
      },
      {
        gapId: 'unclassified:all',
        kind: 'suggestion',
        type: 'unclassified_pages',
        title: '存在待分类页面',
        label: '建议',
        reason: '有 1 篇页面尚未归入正式业务目录。',
        pageIds: [unclassifiedPage.id],
        sourceRawIds: [],
        isSuggestion: true,
        disclaimer: DISCLAIMER,
      },
      {
        gapId: 'uncovered:105',
        kind: 'suggestion',
        type: 'uncovered_raw',
        title: '未覆盖原始资料',
        label: '建议',
        reason: '有 1 份原始资料尚未关联任何 Wiki 页面。',
        pageIds: [],
        sourceRawIds: [uuid(105)],
        isSuggestion: true,
        disclaimer: DISCLAIMER,
      },
      {
        gapId: 'domain:retail_store',
        kind: 'suggestion',
        type: 'empty_domain',
        domainId: 'retail_store',
        title: '零售与门店',
        label: '建议',
        reason: '此目录暂无可见 Wiki，可按业务需要补充。',
        pageIds: [],
        sourceRawIds: [],
        isSuggestion: true,
        disclaimer: DISCLAIMER,
      },
    ],
    edges: [
      { kind: 'link', sourceId: rebatePage.id, targetId: distributorPage.id, linkText: '经销商' },
      {
        kind: 'shared_source',
        sourceId: distributorPage.id,
        targetId: rebatePage.id,
        sharedRawIds: [uuid(101)],
        sharedRawCount: 1,
      },
    ],
    ...overrides,
  };
}

function makeDetail(overrides: Partial<WikiMapPageDetail> = {}): WikiMapPageDetail {
  return {
    page: distributorPage,
    domain: {
      id: 'channel_sales',
      label: '渠道与销售',
      description: '渠道经营、销售管理与经销商。',
      legacyCategoryIds: ['channel', 'sales', 'distributor'],
    },
    subtopic: '经销商',
    outgoingLinks: [
      {
        text: '总部台账',
        status: 'found',
        targets: [
          {
            id: companyPage.id,
            title: companyPage.title,
            domainId: 'enterprise_digital',
            legacyCategory: 'company_business',
          },
        ],
      },
      {
        text: '渠道策略',
        status: 'ambiguous',
        targets: [
          { id: rebatePage.id, title: rebatePage.title, domainId: 'channel_sales', legacyCategory: 'channel' },
          {
            id: companyPage.id,
            title: companyPage.title,
            domainId: 'enterprise_digital',
            legacyCategory: 'company_business',
          },
        ],
      },
      {
        text: '二批商',
        status: 'missing',
        targets: [],
      },
    ],
    backlinks: [
      {
        id: rebatePage.id,
        title: rebatePage.title,
        domainId: 'channel_sales',
        legacyCategory: 'channel',
        linkText: '经销商',
      },
    ],
    sharedSourcePages: [{ id: rebatePage.id, title: rebatePage.title, sharedRawIds: [uuid(101)], sharedRawCount: 1 }],
    sources: [{ id: uuid(101), title: '渠道调研 S02', sourceType: 'report', importedAt: now }],
    relatedGaps: [],
    ...overrides,
  };
}

const makeWikiItems = (): WikiSummary[] => [
  {
    id: distributorPage.id,
    title: distributorPage.title,
    type: 'concept',
    domain: 'fmcg',
    category: 'distributor',
    created: now,
    updated: now,
    sources: [uuid(101)],
    tags: [],
    knowledge_status: 'source_supported',
    confidence: 'medium',
    source_level: 'secondary',
    review_status: 'unreviewed',
    aliases: [],
    revision: 2,
  },
];

test('WK06-A01/A02/A03/A04/A07/A09 业务目录树、统计、旧分类兼容、子主题聚合与建议声明渲染', async (t) => {
  const requests: string[] = [];
  const openedCategories: string[] = [];
  const openedWikis: string[] = [];
  const openedRaws: string[] = [];

  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    requests.push(url.pathname + url.search);
    if (url.pathname === '/api/wiki/map') {
      const domainId = url.searchParams.get('domainId');
      const legacy = url.searchParams.get('legacyCategory');
      const q = url.searchParams.get('q');
      const all = [distributorPage, rebatePage, companyPage, unclassifiedPage];
      const filtered = all.filter((page) => {
        if (domainId && page.domainId !== domainId) return false;
        if (legacy && page.legacyCategory !== legacy) return false;
        if (q && !page.title.includes(q)) return false;
        return true;
      });
      return json(makeSnapshot({ domains: makeDomains(filtered) }));
    }
    return json({ error: { code: 'NOT_FOUND', message: 'not found' } }, 404);
  });

  const host = await mount(
    t,
    <WikiMapView
      schema={sampleSchema}
      items={makeWikiItems()}
      categoryCounts={{ distributor: 1, channel: 1 }}
      onOpenWiki={(id) => openedWikis.push(id)}
      onSelectCategory={(id) => openedCategories.push(id)}
      onOpenRaw={(id) => openedRaws.push(id)}
    />,
  );

  const text = host.textContent ?? '';
  // WK04 placeholder aside must be gone in loaded WK06 view.
  assert.ok(!text.includes('后续规划预留'));
  assert.equal(host.querySelector('.wiki-map-future-slot'), null);

  // Summary bar real counts (WK06-A07).
  assert.match(text, /共 4 篇 Wiki/);
  assert.match(text, /2 个有内容业务域/);
  assert.match(text, /来源覆盖 4 \/ 5/);
  assert.match(text, /跨页关联 2/);
  assert.match(text, /待分类 1/);
  assert.match(text, /企业范围/);

  // Canonical 9 domains (8 business + unclassified).
  const domainNames = [...host.querySelectorAll('.wk06-domain-name')].map((el) => el.textContent?.trim());
  assert.deepEqual(domainNames, [
    '行业与商业模式',
    '渠道与销售',
    '零售与门店',
    '商品与营销',
    '供应链与履约',
    '数据指标',
    '企业数字化',
    'AI 与产品应用',
    '待分类',
  ]);

  // Suggestions disclaimer & badge (WK06-A09).
  assert.match(text, /专题聚合与知识缺口（建议）/);
  assert.match(text, /建议 · 非正式业务事实/);
  assert.ok(text.includes(DISCLAIMER));
  assert.match(text, /3 来源/);

  // Legacy category compatibility filter (WK06-A01).
  const legacySelect = host.querySelector('#wk06-legacy-category-select') as HTMLSelectElement;
  assert.equal(legacySelect.querySelectorAll('option').length, 14);
  await act(async () => {
    setInputValue(legacySelect, 'distributor');
  });
  await flush(5);
  assert.ok(requests.includes('/api/wiki/map?legacyCategory=distributor'));
  await act(async () => {
    buttonByText(host, '在百科中按旧分类查看全部 →').click();
  });
  assert.deepEqual(openedCategories, ['distributor']);

  // Subtopic click (`经销商`) & quick reset.
  await act(async () => {
    buttonByText(host, '清空筛选').click();
  });
  await flush(5);
  const subtopicBtn = host.querySelector('.wk06-subtopic-btn') as HTMLButtonElement;
  assert.ok(subtopicBtn?.textContent?.includes('经销商'));
  await act(async () => {
    subtopicBtn.click();
  });
  await flush(5);
  assert.ok(requests.some((r) => r.includes('domainId=channel_sales') && r.includes('subtopic=')));

  // Unclassified quick filter (WK06-A03).
  await act(async () => {
    host.querySelector<HTMLButtonElement>('.wk06-quick-chip.is-warn')?.click();
  });
  await flush(5);
  assert.ok(requests.includes('/api/wiki/map?domainId=unclassified'));
  assert.match(host.textContent ?? '', /待确认概念草图/);

  // Search form submit (`q`).
  const searchInput = host.querySelector('input[type="search"]') as HTMLInputElement;
  await act(async () => {
    setInputValue(searchInput, '返利');
    host
      .querySelector('form[role="search"]')
      ?.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  });
  await flush(5);
  assert.ok(requests.some((r) => r.includes('q=%E8%BF%94%E5%88%A9')));

  // Suggestion gap links open Wiki / Raw.
  await act(async () => {
    buttonByText(host, '查看原始资料 →').click();
  });
  assert.deepEqual(openedRaws, [uuid(105)]);
  assert.equal(openedWikis.length, 0);
});

test('WK06-A05/A08 局部正反链跳转、竞态丢弃与受限页面 403 fail-closed', async (t) => {
  const openedWikis: string[] = [];
  const openedRaws: string[] = [];
  let resolveFirst!: (res: Response) => void;

  t.mock.method(globalThis, 'fetch', (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === '/api/wiki/map') return Promise.resolve(json(makeSnapshot()));
    if (url.pathname === `/api/wiki/map/pages/${distributorPage.id}`) {
      return new Promise<Response>((resolve) => {
        resolveFirst = resolve;
      });
    }
    if (url.pathname === `/api/wiki/map/pages/${rebatePage.id}`) {
      return Promise.resolve(
        json(
          makeDetail({
            page: rebatePage,
            outgoingLinks: [
              {
                text: '经销商',
                status: 'found',
                targets: [
                  {
                    id: distributorPage.id,
                    title: distributorPage.title,
                    domainId: 'channel_sales',
                    legacyCategory: 'distributor',
                  },
                ],
              },
              { text: '尚未建档概念', status: 'missing', targets: [] },
            ],
            backlinks: [],
            sharedSourcePages: [],
            sources: [{ id: uuid(102), title: '经销政策 S03', sourceType: 'note', importedAt: now }],
          }),
        ),
      );
    }
    if (url.pathname === `/api/wiki/map/pages/${unclassifiedPage.id}`) {
      return Promise.resolve(
        json({ error: { code: 'WIKI_MAP_PAGE_UNAVAILABLE', message: '此 Wiki 页面的来源不可用。' } }, 403),
      );
    }
    return Promise.resolve(json({ error: { code: 'NOT_FOUND', message: 'not found' } }, 404));
  });

  const host = await mount(
    t,
    <WikiMapView
      schema={sampleSchema}
      items={makeWikiItems()}
      categoryCounts={{ distributor: 1 }}
      onOpenWiki={(id) => openedWikis.push(id)}
      onSelectCategory={() => {}}
      onOpenRaw={(id) => openedRaws.push(id)}
    />,
  );

  // Trigger rapid page switch: first response resolves late and MUST be ignored.
  const detailButtons = [...host.querySelectorAll('button')].filter(
    (btn) => btn.textContent?.trim() === '查看局部关联',
  );
  await act(async () => {
    detailButtons[0].click(); // distributorPage (pending)
    detailButtons[1].click(); // rebatePage (resolves immediately)
  });
  await flush(5);
  assert.match(host.textContent ?? '', /局部关联：经销商返利/);

  await act(async () => {
    resolveFirst(json(makeDetail()));
  });
  await flush(5);
  assert.match(host.textContent ?? '', /局部关联：经销商返利/);
  assert.ok(
    !host.textContent?.includes('总部数字化台账') ||
      !host.querySelector('.wk06-focus-panel')?.textContent?.includes('局部关联：经销商\n'),
  );

  // Missing outgoing link badge & source link.
  const focusPanel = host.querySelector('.wk06-focus-panel')!;
  assert.match(focusPanel.textContent ?? '', /尚未建页/);
  assert.match(focusPanel.textContent ?? '', /尚未建档概念/);
  await act(async () => {
    buttonByText(focusPanel, '经销政策 S03').click();
  });
  assert.deepEqual(openedRaws, [uuid(102)]);

  // Jump via outgoing found link.
  await act(async () => {
    buttonByText(focusPanel, '经销商').click();
  });
  assert.deepEqual(openedWikis, [distributorPage.id]);

  // 403 restricted page shows safe error without leaking restricted text.
  await act(async () => {
    detailButtons[3].click(); // unclassifiedPage -> 403
  });
  await flush(5);
  assert.match(host.querySelector('.wk06-focus-panel [role="alert"]')?.textContent ?? '', /来源当前不可用/);
  assert.ok(!(host.textContent ?? '').includes('S15'));
  assert.ok(!(host.textContent ?? '').includes('meeting_local_only'));
});

test('WK06-A06 安全移动分类、清空子主题、409 并发冲突与空库/错误态', async (t) => {
  const movePayloads: unknown[] = [];
  let moveMode: 'ok' | 'conflict' | 'clear_ok' = 'ok';
  let mapChangedCount = 0;

  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === '/api/wiki/map') return json(makeSnapshot());
    if (url.pathname === `/api/wiki/map/pages/${distributorPage.id}` && !init?.method) {
      return json(makeDetail());
    }
    if (url.pathname === `/api/wiki/map/pages/${distributorPage.id}/move`) {
      movePayloads.push(JSON.parse(String(init?.body ?? '{}')));
      if (moveMode === 'conflict') {
        return json(
          {
            error: {
              code: 'REVISION_CONFLICT',
              message: '页面已经被修改，请刷新后重新编辑。',
              details: { currentRevision: 5 },
            },
          },
          409,
        );
      }
      const movedPage: WikiMapMoveResult['page'] = {
        id: distributorPage.id,
        title: distributorPage.title,
        type: 'concept',
        revision: moveMode === 'clear_ok' ? 2 : 3,
        updated: now,
        domainId: 'retail_store',
        domainLabel: '零售与门店',
        legacyCategory: 'store',
        legacyCategoryLabel: '门店',
        subtopic: moveMode === 'clear_ok' ? null : '门店巡访',
        scopeHint: null,
        sourceCount: 1,
      };
      const result: WikiMapMoveResult = {
        page: movedPage,
        placement: moveMode === 'clear_ok' ? null : { subtopic: '门店巡访', updatedAt: now },
        mapSummary: makeSnapshot().summary,
      };
      return json(result);
    }
    return json({ error: { code: 'NOT_FOUND', message: 'not found' } }, 404);
  });

  const host = await mount(
    t,
    <WikiMapView
      schema={sampleSchema}
      items={makeWikiItems()}
      categoryCounts={{ distributor: 1 }}
      onOpenWiki={() => {}}
      onSelectCategory={() => {}}
      onMapChanged={() => {
        mapChangedCount += 1;
      }}
    />,
  );

  // Open focused page detail.
  await act(async () => {
    host.querySelector<HTMLButtonElement>('.wk06-page-card button')?.click();
  });
  await flush(5);
  assert.match(host.textContent ?? '', /移动分类不会改变页面 ID，原有外部引用与链接保持有效/);

  // 409 conflict path.
  moveMode = 'conflict';
  await act(async () => {
    setInputValue(host.querySelector('#wk06-move-domain') as HTMLSelectElement, 'retail_store');
    setInputValue(host.querySelector('#wk06-move-subtopic') as HTMLInputElement, '门店巡访');
  });
  await act(async () => {
    buttonByText(host, '保存分类与子主题').click();
  });
  await flush(5);
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? '', /r5/);
  assert.ok(buttonByText(host, '刷新最新版本'));
  assert.equal(mapChangedCount, 0);

  // Successful move.
  moveMode = 'ok';
  await act(async () => {
    buttonByText(host, '保存分类与子主题').click();
  });
  await flush(6);
  assert.deepEqual(movePayloads.at(-1), {
    baseRevision: 2,
    domainId: 'retail_store',
    subtopic: '门店巡访',
  });
  assert.match(host.textContent ?? '', /已更新归属（当前版本 r3），页面 ID 未改变/);
  assert.equal(mapChangedCount, 1);

  // Clear subtopic sends subtopic: null.
  moveMode = 'clear_ok';
  await act(async () => {
    buttonByText(host, '清空子主题').click();
  });
  await act(async () => {
    buttonByText(host, '保存分类与子主题').click();
  });
  await flush(6);
  assert.deepEqual(movePayloads.at(-1), { baseRevision: 2, subtopic: null });

  // Empty library state (no error alert).
  t.mock.method(globalThis, 'fetch', async () =>
    json(
      makeSnapshot({
        summary: {
          totalWikiCount: 0,
          activeDomainCount: 0,
          totalRawCount: 0,
          coveredRawCount: 0,
          uncoveredRawCount: 0,
          unclassifiedCount: 0,
          linkCount: 0,
          gapSuggestionCount: 0,
        },
        domains: makeDomains([]),
        clusters: [],
        gaps: [],
        edges: [],
      }),
    ),
  );
  const emptyHost = await mount(
    t,
    <WikiMapView schema={null} items={[]} categoryCounts={{}} onOpenWiki={() => {}} onSelectCategory={() => {}} />,
  );
  assert.match(emptyHost.textContent ?? '', /还没有可展示的知识页面/);
  assert.equal(emptyHost.querySelector('[role="alert"]'), null);

  // Load error state (no empty-library card, explicit retry).
  let retried = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    retried += 1;
    return json({ error: { code: 'STORAGE_READ_FAILED', message: '读取索引失败' } }, 500);
  });
  const errorHost = await mount(
    t,
    <WikiMapView schema={null} items={[]} categoryCounts={{}} onOpenWiki={() => {}} onSelectCategory={() => {}} />,
  );
  assert.match(errorHost.querySelector('[role="alert"]')?.textContent ?? '', /读取索引失败/);
  assert.ok(!errorHost.textContent?.includes('还没有可展示的知识页面'));
  await act(async () => {
    buttonByText(errorHost, '重试').click();
  });
  await flush(5);
  assert.equal(retried, 2);
});
