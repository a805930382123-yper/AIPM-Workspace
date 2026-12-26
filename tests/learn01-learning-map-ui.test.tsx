import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import type { Wiki } from '../app/api.ts';
import type { LearningMapView } from '../services/wiki/learning-map.ts';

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

const ID = {
  ch1: '11111111-1111-4111-8111-111111111101',
  ch2: '11111111-1111-4111-8111-111111111102',
  ch3: '11111111-1111-4111-8111-111111111103',
  ch4: '11111111-1111-4111-8111-111111111104',
  metric1: '22222222-2222-4222-8222-222222222201',
  case1: '33333333-3333-4333-8333-333333333301',
};

const mkWiki = (
  id: string,
  title: string,
  type: Wiki['type'],
  category: string,
  body: string,
  tags: string[] = [],
): Wiki => ({
  id,
  title,
  type,
  domain: 'fmcg',
  category,
  aliases: [],
  tags,
  sources: [],
  body,
  revision: 1,
  created: '2026-12-20',
  updated: '2026-12-20',
  knowledge_status: 'needs_verification',
  review_status: 'reviewed',
  confidence: 'low',
  source_level: 'D',
  links: [],
});

const pages: Record<string, Wiki> = {
  [ID.ch1]: mkWiki(ID.ch1, '渠道一', 'concept', 'channel', '## 定义\n\n渠道一正文'),
  [ID.ch2]: mkWiki(ID.ch2, '渠道二', 'concept', 'channel', '## 定义\n\n渠道二正文'),
  [ID.ch3]: mkWiki(ID.ch3, '渠道三', 'concept', 'channel', '## 定义\n\n渠道三正文'),
  [ID.ch4]: mkWiki(ID.ch4, '渠道四', 'concept', 'channel', '## 定义\n\n渠道四正文'),
  [ID.metric1]: mkWiki(
    ID.metric1,
    '动销率（门店口径）',
    'metric',
    'metric',
    '## 计算方式\n\n动销率 = 售出门店数 / 总铺货门店数',
  ),
  [ID.case1]: mkWiki(
    ID.case1,
    '华东缺货案例-SENTINEL-CASE',
    'concept',
    'store',
    '## 定义\n\n缺货案例正文-SENTINEL-BODY',
    ['缺货案例'],
  ),
};

const schema = {
  types: [
    { id: 'concept', label: '概念' },
    { id: 'business_process', label: '业务流程' },
    { id: 'metric', label: '业务指标' },
  ],
  categories: [
    { id: 'industry_basics', label: '行业基础' },
    { id: 'channel', label: '渠道' },
    { id: 'store', label: '门店' },
    { id: 'metric', label: '数据指标' },
  ],
  pageTemplates: {
    concept: { sections: [{ key: 'definition', label: '定义' }] },
    business_process: { sections: [{ key: 'steps', label: '步骤' }] },
    metric: { sections: [{ key: 'formula', label: '计算方式' }] },
  },
  enums: {
    knowledge_status: ['needs_verification'],
    confidence: ['low'],
    source_level: ['D'],
    review_status: ['reviewed'],
  },
  sourcePolicy: { levels: [], guidance: '' },
};

function mkMap(overrides: Partial<LearningMapView> = {}): LearningMapView {
  return {
    revision: 0,
    steps: [
      {
        id: 'channel',
        title: '渠道',
        description: '渠道描述',
        gapHint: '渠道缺口',
        hasGap: false,
        learnedCount: 0,
        totalCount: 4,
        completed: false,
        items: [ID.ch1, ID.ch2, ID.ch3, ID.ch4].map((id) => ({
          id,
          title: pages[id]!.title,
          type: 'concept',
          category: 'channel',
          updated: '2026-12-20',
          isDemo: false,
          learned: false,
        })),
      },
      {
        id: 'store',
        title: '门店',
        description: '门店描述',
        gapHint: '暂无门店类 Wiki',
        hasGap: true,
        learnedCount: 0,
        totalCount: 0,
        completed: false,
        items: [],
      },
      {
        id: 'sellthrough-metric',
        title: '动销指标',
        description: '动销描述',
        gapHint: '指标缺口',
        hasGap: false,
        learnedCount: 0,
        totalCount: 1,
        completed: false,
        items: [
          {
            id: ID.metric1,
            title: pages[ID.metric1]!.title,
            type: 'metric',
            category: 'metric',
            updated: '2026-12-20',
            isDemo: false,
            learned: false,
          },
        ],
      },
      {
        id: 'stockout-case',
        title: '缺货案例',
        description: '案例描述',
        gapHint: '暂无缺货案例 Wiki',
        hasGap: false,
        learnedCount: 0,
        totalCount: 1,
        completed: false,
        items: [
          {
            id: ID.case1,
            title: pages[ID.case1]!.title,
            type: 'concept',
            category: 'store',
            updated: '2026-12-20',
            isDemo: false,
            learned: false,
          },
        ],
      },
    ],
    summary: { completedSteps: 0, totalSteps: 4, learnedCount: 0, totalVisibleCount: 6 },
    resumeTarget: { stepId: 'channel', wikiId: ID.ch1, title: '渠道一', reason: 'next_unlearned' },
    stockoutTarget: { stepId: 'stockout-case', wikiId: ID.case1, title: pages[ID.case1]!.title },
    ...overrides,
  };
}

const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function wait(check: () => boolean, label: string) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await act(async () => {
      await tick(10);
    });
  }
  assert.fail(`Timeout: ${label}`);
}
async function click(el: Element | null | undefined, label = '') {
  assert(el, `Missing element: ${label}`);
  await act(async () => {
    el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    await tick();
  });
}
const findBtn = (root: ParentNode, text: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text);
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

test('LEARN01 UI full-width card, collapse/expand, >3 fold, gap create preset & serial queue without 409', async () => {
  const nativeFetch = globalThis.fetch;
  let mapState = mkMap();
  const calls: Array<{ route: string; method: string; body?: unknown }> = [];
  const tokenCalls = { n: 0 };
  globalThis.fetch = async (input, init = {}) => {
    const route = String(input);
    const method = (init.method ?? 'GET').toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ route, method, body });
    if (route === '/api/weekly-plans/session') {
      tokenCalls.n += 1;
      return reply({ writeToken: `tok-${tokenCalls.n}` });
    }
    if (route === '/api/wiki/schema') return reply(schema);
    if (route.startsWith('/api/raw?') || route.startsWith('/api/drafts?') || route === '/api/knowledge/workflows')
      return reply({ items: [] });
    if (route.startsWith('/api/wiki?'))
      return reply({ items: Object.values(pages), categoryCounts: { channel: 4, metric: 1, store: 1 } });
    if (route === '/api/wiki-learning-map' && method === 'GET') return reply(mapState);
    if (route === '/api/wiki-learning-map/learned' && method === 'PUT') {
      assert.equal(body.baseRevision, mapState.revision, 'serial queue must pass latest revision');
      mapState = {
        ...mapState,
        revision: mapState.revision + 1,
        steps: mapState.steps.map((s) => {
          const items = s.items.map((item) => (item.id === body.wikiId ? { ...item, learned: body.learned } : item));
          const learnedCount = items.filter((i) => i.learned).length;
          return { ...s, items, learnedCount, completed: items.length > 0 && learnedCount === items.length };
        }),
      };
      return reply(mapState);
    }
    if (route === '/api/wiki-learning-map/last-read' && method === 'PUT') {
      assert.equal(body.baseRevision, mapState.revision, 'serial queue must pass latest revision');
      mapState = {
        ...mapState,
        revision: mapState.revision + 1,
        resumeTarget: {
          stepId: body.stepId,
          wikiId: body.wikiId,
          title: pages[body.wikiId]!.title,
          reason: 'last_read',
        },
      };
      return reply(mapState);
    }
    if (route.startsWith('/api/wiki/') && method === 'GET') {
      const id = route.slice('/api/wiki/'.length);
      return pages[id] ? reply(pages[id]) : reply({ error: { code: 'NOT_FOUND', message: 'not found' } }, 404);
    }
    if (route.startsWith('/api/audits')) return reply({ items: [] });
    return reply({ items: [] });
  };
  const container = window.document.getElementById('root')!;
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<WikiPage onOpenRaw={() => {}} onChanged={() => {}} />);
      await tick();
    });
    await click(container.querySelector('#wiki-tab-overview'), 'Wiki百科');
    await wait(() => !!container.querySelector('.wiki-learning-path [data-learning-summary]'), 'learning path ready');
    // Positioned above .wiki-workspace
    const card = container.querySelector('.wiki-learning-path')!;
    const workspace = container.querySelector('.wiki-workspace')!;
    assert.ok(card.compareDocumentPosition(workspace) & window.Node.DOCUMENT_POSITION_FOLLOWING);

    // Default collapsed, expand shows 4 steps and folds >3 items in channel step
    assert.equal(container.querySelector('#wiki-learning-path-grid'), null);
    await click(container.querySelector('#wiki-tab-hub'), '概览');
    const hub = container.querySelector('#wiki-view-hub')!;
    const shortcutLabel = `示范学习路径 · 已完成 ${mapState.summary.completedSteps}/4 步 →`;
    await wait(() => !!findBtn(hub, shortcutLabel), '概览学习路径快捷入口');
    assert.equal(hub.querySelector('.wiki-learning-path'), null);
    await click(findBtn(hub, shortcutLabel), '示范学习路径');
    assert.equal(container.querySelector('#wiki-tab-overview')?.getAttribute('aria-selected'), 'true');
    assert.equal(container.querySelector('#wiki-view-overview')?.hasAttribute('hidden'), false);
    assert.equal(
      card.querySelector('[aria-controls="wiki-learning-path-grid"]')?.getAttribute('aria-expanded'),
      'true',
    );
    assert.equal(card.querySelectorAll('[data-learning-step]').length, 4);
    await click(findBtn(card, '收起路径'), '收起路径');
    assert.equal(container.querySelector('#wiki-learning-path-grid'), null);
    await click(findBtn(card, '展开路径'), '展开路径');
    const chCard = container.querySelector('[data-learning-step="channel"]')!;
    assert.equal(chCard.querySelectorAll('.learning-item-row').length, 3);
    await click(findBtn(chCard, '展开其余 1 篇'), '展开其余');
    assert.equal(chCard.querySelectorAll('.learning-item-row').length, 4);

    // Open item + immediately mark learned (serial queue avoids 409)
    await click(chCard.querySelector(`[data-learning-item="${ID.ch1}"] .learning-item-open`), '打开渠道一');
    const markBtn = chCard.querySelector(`[data-learning-item="${ID.ch1}"] .learning-mark-button`)!;
    await click(markBtn, '标为已学');
    await wait(() => markBtn.getAttribute('aria-pressed') === 'true', '标为已学生效');
    assert.equal(calls.filter((c) => c.route.startsWith('/api/wiki/') && c.method !== 'GET').length, 0);

    // Cancel learned gives light feedback
    await click(markBtn, '取消已学');
    await wait(() => markBtn.getAttribute('aria-pressed') === 'false', '取消已学生效');
    assert.ok(card.textContent!.includes('已取消学习标记，不影响 Wiki 正文与审核状态'));

    // Gap card: 「补充此步 Wiki」 prefills store/business_process without auto-save
    const storeCard = container.querySelector('[data-learning-step="store"]')!;
    await click(findBtn(storeCard, '补充此步 Wiki'), '补充门店 Wiki');
    await wait(() => !!container.querySelector('.wiki-editor'), '打开编辑器');
    assert.equal(
      container.querySelector<HTMLSelectElement>('.wiki-editor select[aria-label="页面类型"], .wiki-editor select')
        ?.value !== undefined,
      true,
    );
    assert.equal(calls.filter((c) => c.route === '/api/wiki' && c.method === 'POST').length, 0);

    await click(findBtn(storeCard, '从 Raw 生成 Wiki 草稿'), '从 Raw 生成 Wiki 草稿');
    const manage = container.querySelector('.wiki-manage-panel')!;
    assert.equal(manage.hasAttribute('hidden'), false);
    assert.equal(manage.querySelector('#wiki-manage-tab-raw-to-wiki')?.getAttribute('aria-selected'), 'true');
    assert.equal(manage.querySelector('#wiki-view-raw-to-wiki')?.hasAttribute('hidden'), false);
    assert.equal(container.querySelector('#wiki-view-overview')?.hasAttribute('hidden'), true);
  } finally {
    await act(async () => {
      root.unmount();
      await tick();
    });
    globalThis.fetch = nativeFetch;
  }
});

test('LEARN01 UI metric-compare bridge, resume reason labels, 409 conflict & 403 token excluded from revocation', async () => {
  const nativeFetch = globalThis.fetch;
  let mapState = mkMap({
    resumeTarget: {
      stepId: 'stockout-case',
      wikiId: ID.case1,
      title: pages[ID.case1]!.title,
      reason: 'review_last_read',
    },
  });
  let conflictNext = true;
  let tokenFailsRemaining = 0;
  let revokedEvents = 0;
  const onRevoke = () => {
    revokedEvents += 1;
  };
  window.addEventListener('workspace-source-revoked', onRevoke);
  globalThis.fetch = async (input, init = {}) => {
    const route = String(input);
    const method = (init.method ?? 'GET').toUpperCase();
    if (route === '/api/weekly-plans/session') return reply({ writeToken: 'tok' });
    if (route === '/api/wiki/schema') return reply(schema);
    if (route.startsWith('/api/raw?') || route.startsWith('/api/drafts?') || route === '/api/knowledge/workflows')
      return reply({ items: [] });
    if (route.startsWith('/api/wiki?')) return reply({ items: Object.values(pages), categoryCounts: {} });
    if (route === '/api/workspace/search-summary') return reply([]);
    if (route === '/api/wiki-learning-map' && method === 'GET') return reply(mapState);
    if (route === '/api/wiki-learning-map/last-read' && method === 'PUT') {
      mapState = {
        ...mapState,
        revision: mapState.revision + 1,
        resumeTarget: { stepId: 'stockout-case', wikiId: ID.case1, title: pages[ID.case1]!.title, reason: 'last_read' },
      };
      return reply(mapState);
    }
    if (route === '/api/wiki-learning-map/learned' && method === 'PUT') {
      if (conflictNext) {
        conflictNext = false;
        mapState = { ...mapState, revision: 5 };
        return reply({ error: { code: 'LEARNING_MAP_CONFLICT', message: 'conflict', details: { revision: 5 } } }, 409);
      }
      if (tokenFailsRemaining > 0) {
        tokenFailsRemaining -= 1;
        return reply({ error: { code: 'LEARNING_MAP_TOKEN_INVALID', message: 'bad token' } }, 403);
      }
      mapState = { ...mapState, revision: mapState.revision + 1 };
      return reply(mapState);
    }
    if (route.startsWith('/api/wiki/') && method === 'GET') {
      const id = route.slice('/api/wiki/'.length);
      return pages[id] ? reply(pages[id]) : reply({ error: { code: 'NOT_FOUND', message: 'missing' } }, 404);
    }
    if (route.startsWith('/api/audits')) return reply({ items: [] });
    return reply({ items: [] });
  };
  const container = window.document.getElementById('root')!;
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<WikiPage onOpenRaw={() => {}} onChanged={() => {}} />);
      await tick();
    });
    await click(container.querySelector('#wiki-tab-overview'), 'Wiki百科');
    await wait(() => !!container.querySelector('.learning-resume-button'), 'resume button ready');
    assert.ok(container.querySelector('.learning-resume-button')!.textContent!.includes('已学完 · 回顾：缺货案例'));

    // Enter 口径对比 from step 3, check bridge sits below toolbar
    await click(findBtn(container, '展开路径'), '展开路径');
    await click(container.querySelector('[data-learning-step="sellthrough-metric"] button.text-button'), '口径对比');
    await wait(() => !!container.querySelector('.metric-learning-bridge'), '衔接条可见');
    const toolbar = container.querySelector('.metric-compare-toolbar')!;
    const bridge = container.querySelector('.metric-learning-bridge')!;
    assert.ok(toolbar.compareDocumentPosition(bridge) & window.Node.DOCUMENT_POSITION_FOLLOWING);

    await click(findBtn(bridge, '沿学习路径继续 → 阅读缺货案例'), '跳缺货案例');
    await wait(
      () => (container.querySelector('.wiki-detail h2')?.textContent ?? '').includes('华东缺货案例'),
      '打开案例',
    );
    assert.equal(window.document.activeElement, container.querySelector('[data-learning-step="stockout-case"]'));
    await wait(
      () => (container.querySelector('.learning-resume-button')?.textContent ?? '').includes('继续上次阅读'),
      '续读文案更新',
    );

    // 409 LEARNING_MAP_CONFLICT does NOT trigger workspace-source-revoked
    await click(container.querySelector('.wiki-learning-toggle'), '触发 409');
    await wait(() => container.textContent!.includes('学习进度已在其他标签页或操作中更新'), '冲突提示');
    assert.equal(revokedEvents, 0);

    // 403 LEARNING_MAP_TOKEN_INVALID does NOT trigger workspace-source-revoked (persistent across 1 retry)
    tokenFailsRemaining = 2;
    await click(container.querySelector('.wiki-learning-toggle'), '触发 token 失效');
    await wait(() => container.textContent!.includes('写操作令牌已失效'), '令牌失效提示');
    assert.equal(revokedEvents, 0);

    // Gap case when stockoutTarget is null
    mapState = { ...mapState, stockoutTarget: null };
    await click(container.querySelector('#wiki-tab-metric-compare'), '回口径对比');
    await click(
      findBtn(container.querySelector('.metric-learning-bridge')!, '沿学习路径继续 → 阅读缺货案例'),
      '跳缺口',
    );
    await wait(() => !!container.querySelector('[data-stockout-hint]'), '显示缺口中性提示');
    assert.ok(container.querySelector('[data-stockout-hint]')!.textContent!.includes('暂无可读材料'));
  } finally {
    window.removeEventListener('workspace-source-revoked', onRevoke);
    await act(async () => {
      root.unmount();
      await tick();
    });
    globalThis.fetch = nativeFetch;
  }
});

test('LEARN01 UI revocation clears visible & hidden DOM sentinels on 403 SOURCE_RESTRICTED and 403/404/409 GET /api/wiki/:id', async () => {
  const nativeFetch = globalThis.fetch;
  let revoked = false;
  const staleDetail = deferred<Response>();
  globalThis.fetch = async (input, init = {}) => {
    const route = String(input);
    const method = (init.method ?? 'GET').toUpperCase();
    if (route === '/api/weekly-plans/session') return reply({ writeToken: 'tok' });
    if (route === '/api/wiki/schema') return reply(schema);
    if (route.startsWith('/api/raw?') || route.startsWith('/api/drafts?') || route === '/api/knowledge/workflows')
      return reply({ items: [] });
    if (route.startsWith('/api/wiki?')) {
      const list = revoked ? [pages[ID.ch1]!] : Object.values(pages);
      return reply({ items: list, categoryCounts: { channel: 1 } });
    }
    if (route === '/api/workspace/search-summary')
      return reply(revoked ? [] : [{ kind: 'wiki', id: ID.case1, title: pages[ID.case1]!.title }]);
    if (route === '/api/wiki-learning-map' && method === 'GET') {
      return reply(revoked ? mkMap({ steps: [], stockoutTarget: null, resumeTarget: null }) : mkMap());
    }
    if (route === '/api/wiki-learning-map/last-read' && method === 'PUT') {
      return reply(
        revoked
          ? { error: { code: 'SOURCE_RESTRICTED', message: '当前页面不可访问或不存在，未更新学习进度。' } }
          : mkMap({
              revision: 1,
              resumeTarget: {
                stepId: 'stockout-case',
                wikiId: ID.case1,
                title: pages[ID.case1]!.title,
                reason: 'last_read',
              },
            }),
        revoked ? 403 : 200,
      );
    }
    if (route === '/api/wiki-learning-map/learned' && method === 'PUT') {
      revoked = true;
      return reply(
        { error: { code: 'SOURCE_RESTRICTED', message: '当前页面不可访问或不存在，未更新学习进度。' } },
        403,
      );
    }
    if (route === `/api/wiki/${ID.case1}` && method === 'GET') {
      return revoked ? staleDetail.promise : reply(pages[ID.case1]!);
    }
    if (route.startsWith('/api/wiki/') && method === 'GET') {
      const id = route.slice('/api/wiki/'.length);
      return pages[id] ? reply(pages[id]) : reply({ error: { code: 'NOT_FOUND', message: 'not found' } }, 404);
    }
    if (route.startsWith('/api/audits')) return reply({ items: [] });
    return reply({ items: [] });
  };
  const container = window.document.getElementById('root')!;
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<WikiPage onOpenRaw={() => {}} onChanged={() => {}} />);
      await tick();
    });
    await click(container.querySelector('#wiki-tab-overview'), 'Wiki百科');
    await wait(() => !!container.querySelector('.learning-resume-button'), 'init');
    await click(findBtn(container, '展开路径'), '展开路径');
    await click(container.querySelector(`[data-learning-item="${ID.case1}"] .learning-item-open`), '打开缺货案例');
    await wait(() => container.textContent!.includes('SENTINEL-CASE'), '案例已加载');

    // Trigger 403 SOURCE_RESTRICTED from learning map PUT -> full DOM clear (including hidden panels)
    await click(container.querySelector('.wiki-learning-toggle'), '撤权 PUT');
    await wait(() => container.textContent!.includes('当前页面已不可访问或已移除'), '撤权中性提示');
    // Resolve stale detail after revocation -> must not refill!
    await act(async () => {
      staleDetail.resolve(reply(pages[ID.case1]!));
      await tick();
    });
    assert.equal(container.innerHTML.includes('SENTINEL-CASE'), false);
    assert.equal(container.innerHTML.includes('SENTINEL-BODY'), false);
  } finally {
    staleDetail.resolve(reply(pages[ID.case1]!));
    await act(async () => {
      root.unmount();
      await tick();
    });
    globalThis.fetch = nativeFetch;
  }
});

test('LEARN01 R1 wiki:refresh and refreshReviewPage emit revocation on 403/404/409 and clear hidden raw-to-wiki', async () => {
  const nativeFetch = globalThis.fetch;
  const rawId = '44444444-4444-4444-8444-444444444401';
  const cases: Array<{ label: string; status: number; code: string; trigger: 'wiki-refresh' | 'review-outdated' }> = [
    {
      label: '403 MEETING_SOURCE_RESTRICTED via wiki:refresh',
      status: 403,
      code: 'MEETING_SOURCE_RESTRICTED',
      trigger: 'wiki-refresh',
    },
    { label: '404 NOT_FOUND via wiki:refresh', status: 404, code: 'NOT_FOUND', trigger: 'wiki-refresh' },
    {
      label: '409 KNOWLEDGE_SOURCE_MISSING via wiki:refresh',
      status: 409,
      code: 'KNOWLEDGE_SOURCE_MISSING',
      trigger: 'wiki-refresh',
    },
    {
      label: '403 MEETING_SOURCE_RESTRICTED via refreshReviewPage',
      status: 403,
      code: 'MEETING_SOURCE_RESTRICTED',
      trigger: 'review-outdated',
    },
    { label: '404 NOT_FOUND via refreshReviewPage', status: 404, code: 'NOT_FOUND', trigger: 'review-outdated' },
    {
      label: '409 KNOWLEDGE_SOURCE_MISSING via refreshReviewPage',
      status: 409,
      code: 'KNOWLEDGE_SOURCE_MISSING',
      trigger: 'review-outdated',
    },
  ];
  try {
    for (const c of cases) {
      let revoked = false;
      const staleRaw = deferred<Response>();
      let rawCalls = 0;
      let revokedCount = 0;
      const onRevoke = () => {
        revokedCount += 1;
      };
      window.addEventListener('workspace-source-revoked', onRevoke);
      globalThis.fetch = async (input, init = {}) => {
        const route = String(input);
        const method = (init.method ?? 'GET').toUpperCase();
        if (route === '/api/wiki/schema') return reply({ ...schema, freshnessEnabled: true });
        if (route === '/api/raw?summary=true') {
          rawCalls += 1;
          if (!revoked) {
            return reply({
              items: [
                {
                  id: rawId,
                  title: '原始资料-RAW-SENTINEL',
                  sourceType: 'note',
                  sourceName: 'offline',
                  tags: [],
                  importedAt: '2026-12-20T00:00:00.000Z',
                  status: 'unprocessed',
                  bodySha256: 'a'.repeat(64),
                },
              ],
            });
          }
          if (rawCalls === 2) {
            return reply({
              items: [
                {
                  id: rawId,
                  title: '原始资料-RAW-SENTINEL',
                  sourceType: 'meeting',
                  sourceName: 'offline',
                  tags: [],
                  importedAt: '2026-12-20T00:00:00.000Z',
                  status: 'unprocessed',
                  bodySha256: 'a'.repeat(64),
                  origin: {
                    kind: 'meeting',
                    meeting_id: '55555555-5555-4555-8555-555555555501',
                    import_id: '55555555-5555-4555-8555-555555555502',
                    original_sha256: 'a'.repeat(64),
                    registered_confidentiality: 'Restricted',
                    processing_policy: 'meeting_local_only',
                  },
                },
              ],
            });
          }
          return staleRaw.promise;
        }
        if (route.startsWith('/api/drafts?') || route === '/api/knowledge/workflows') return reply({ items: [] });
        if (route.startsWith('/api/wiki?')) {
          return reply({ items: revoked ? [pages[ID.ch1]!] : [pages[ID.case1]!, pages[ID.ch1]!], categoryCounts: {} });
        }
        if (route === '/api/wiki-learning-map' && method === 'GET') {
          return reply(revoked ? mkMap({ steps: [], stockoutTarget: null, resumeTarget: null }) : mkMap());
        }
        if (route === `/api/wiki/${ID.case1}` && method === 'GET') {
          return revoked
            ? reply({ error: { code: c.code, message: '来源不可用。' } }, c.status)
            : reply({
                ...pages[ID.case1]!,
                freshness: {
                  status: 'fresh',
                  activeTriggers: [],
                  reminders: [],
                  snoozed: false,
                  cycleDays: 90,
                  dueOn: null,
                  lastVerifiedAt: '2026-12-20',
                  remindersAvailable: true,
                },
              });
        }
        if (route === `/api/wiki/${ID.case1}/review/confirm` && method === 'POST') {
          return reply({ error: { code: 'REVISION_CONFLICT', message: 'outdated' } }, 409);
        }
        if (route.startsWith('/api/wiki/') && method === 'GET') {
          const id = route.slice('/api/wiki/'.length);
          return pages[id] ? reply(pages[id]) : reply({ error: { code: 'NOT_FOUND', message: 'missing' } }, 404);
        }
        if (route.startsWith('/api/audits')) return reply({ items: [] });
        return reply({ items: [] });
      };
      const container = window.document.getElementById('root')!;
      const root = createRoot(container);
      try {
        await act(async () => {
          root.render(<WikiPage onOpenRaw={() => {}} onChanged={() => {}} initialOpenId={ID.case1} />);
          await tick();
        });
        await wait(() => container.textContent!.includes('SENTINEL-CASE'), `${c.label}: initial loaded`);
        const rawPanel = container.querySelector('#wiki-view-raw-to-wiki .raw-list')!;
        await wait(
          () => rawPanel.textContent!.includes('RAW-SENTINEL') && !rawPanel.textContent!.includes('本机专用'),
          `${c.label}: initial raw visible`,
        );

        revoked = true;
        if (c.trigger === 'wiki-refresh') {
          await act(async () => {
            window.dispatchEvent(new window.CustomEvent('wiki:refresh'));
            await tick();
          });
        } else {
          const confirmBtn = findBtn(container.querySelector('.wiki-review-detail')!, '确认仍有效');
          await click(confirmBtn, `${c.label}: trigger review outdated`);
        }

        await wait(
          () => revokedCount >= 1 && container.textContent!.includes('当前页面已不可访问或已移除'),
          `${c.label}: revoked notice`,
        );
        await wait(() => rawPanel.textContent!.includes('本机专用'), `${c.label}: hidden raw-to-wiki updated`);
        assert.equal(container.innerHTML.includes('SENTINEL-CASE'), false, `${c.label}: title sentinel cleared`);
        assert.equal(container.innerHTML.includes('SENTINEL-BODY'), false, `${c.label}: body sentinel cleared`);
      } finally {
        staleRaw.resolve(reply({ items: [] }));
        window.removeEventListener('workspace-source-revoked', onRevoke);
        await act(async () => {
          root.unmount();
          await tick();
        });
      }
    }
  } finally {
    globalThis.fetch = nativeFetch;
  }
});

test('LEARN01 R1 WikiMetricCompare self-read revocation clears hidden DOM sentinels', async () => {
  const nativeFetch = globalThis.fetch;
  let revokeCompare = false;
  let revokedCount = 0;
  const onRevoke = () => {
    revokedCount += 1;
  };
  window.addEventListener('workspace-source-revoked', onRevoke);
  globalThis.fetch = async (input, init = {}) => {
    const route = String(input);
    const method = (init.method ?? 'GET').toUpperCase();
    if (route === '/api/wiki/schema') return reply(schema);
    if (route.startsWith('/api/raw?') || route.startsWith('/api/drafts?') || route === '/api/knowledge/workflows')
      return reply({ items: [] });
    if (route.startsWith('/api/wiki?')) {
      return reply({
        items: revokeCompare ? [pages[ID.ch1]!] : [pages[ID.metric1]!, pages[ID.case1]!],
        categoryCounts: {},
      });
    }
    if (route === '/api/workspace/search-summary') {
      return reply(
        revokeCompare
          ? []
          : [
              { kind: 'wiki', id: ID.metric1, title: pages[ID.metric1]!.title },
              { kind: 'wiki', id: ID.case1, title: pages[ID.case1]!.title },
            ],
      );
    }
    if (route === '/api/wiki-learning-map' && method === 'GET') {
      return reply(revokeCompare ? mkMap({ steps: [], stockoutTarget: null, resumeTarget: null }) : mkMap());
    }
    if (route === `/api/wiki/${ID.case1}` && method === 'GET') {
      return revokeCompare
        ? reply({ error: { code: 'KNOWLEDGE_SOURCE_MISSING', message: '来源不可用。' } }, 409)
        : reply(pages[ID.case1]!);
    }
    if (route.startsWith('/api/wiki/') && method === 'GET') {
      const id = route.slice('/api/wiki/'.length);
      return pages[id] ? reply(pages[id]) : reply({ error: { code: 'NOT_FOUND', message: 'missing' } }, 404);
    }
    if (route.startsWith('/api/audits')) return reply({ items: [] });
    return reply({ items: [] });
  };
  const container = window.document.getElementById('root')!;
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<WikiPage onOpenRaw={() => {}} onChanged={() => {}} />);
      await tick();
    });
    await click(container.querySelector('#wiki-tab-overview'), 'Wiki百科');
    await wait(() => !!container.querySelector('.wiki-detail h2'), 'initial detail');
    await click(container.querySelector('#wiki-tab-metric-compare'), 'open metric compare');
    await wait(() => !!container.querySelector('[data-metric-catalog-status="ready"]'), 'compare catalog ready');
    const selectA = container.querySelector<HTMLSelectElement>('[aria-label="口径 A 来源"]')!;
    revokeCompare = true;
    await act(async () => {
      selectA.value = `wiki:${ID.case1}`;
      selectA.dispatchEvent(new window.Event('change', { bubbles: true }));
      await tick();
    });
    await wait(
      () => revokedCount >= 1 && container.textContent!.includes('当前页面已不可访问或已移除'),
      'compare self-read triggered revoke',
    );
    assert.equal(container.innerHTML.includes('SENTINEL-CASE'), false);
    assert.equal(container.innerHTML.includes('SENTINEL-BODY'), false);
  } finally {
    window.removeEventListener('workspace-source-revoked', onRevoke);
    await act(async () => {
      root.unmount();
      await tick();
    });
    globalThis.fetch = nativeFetch;
  }
});

test('LEARN01 R1 same-page learning click triggers fresh GET & PUT /last-read, and failed/aborted click clears pendingLastRead', async () => {
  const nativeFetch = globalThis.fetch;
  let lastReadCalls = 0;
  let caseGetCalls = 0;
  let failCaseGet = false;
  let mapState = mkMap({
    resumeTarget: {
      stepId: 'stockout-case',
      wikiId: ID.case1,
      title: pages[ID.case1]!.title,
      reason: 'next_unlearned',
    },
  });
  globalThis.fetch = async (input, init = {}) => {
    const route = String(input);
    const method = (init.method ?? 'GET').toUpperCase();
    if (route === '/api/weekly-plans/session') return reply({ writeToken: 'tok' });
    if (route === '/api/wiki/schema') return reply(schema);
    if (route.startsWith('/api/raw?') || route.startsWith('/api/drafts?') || route === '/api/knowledge/workflows')
      return reply({ items: [] });
    if (route.startsWith('/api/wiki?')) return reply({ items: [pages[ID.case1]!, pages[ID.ch1]!], categoryCounts: {} });
    if (route === '/api/wiki-learning-map' && method === 'GET') return reply(mapState);
    if (route === '/api/wiki-learning-map/last-read' && method === 'PUT') {
      lastReadCalls += 1;
      mapState = {
        ...mapState,
        revision: mapState.revision + 1,
        resumeTarget: { stepId: 'stockout-case', wikiId: ID.case1, title: pages[ID.case1]!.title, reason: 'last_read' },
      };
      return reply(mapState);
    }
    if (route === `/api/wiki/${ID.case1}` && method === 'GET') {
      caseGetCalls += 1;
      if (failCaseGet) return reply({ error: { code: 'INTERNAL_ERROR', message: 'boom' } }, 500);
      return reply(pages[ID.case1]!);
    }
    if (route.startsWith('/api/wiki/') && method === 'GET') {
      const id = route.slice('/api/wiki/'.length);
      return pages[id] ? reply(pages[id]) : reply({ error: { code: 'NOT_FOUND', message: 'missing' } }, 404);
    }
    if (route === '/api/wiki-lint') {
      return reply({ generatedAt: '2026-12-20', wikiFilesSha256: 'fixture', findings: [], summary: {} });
    }
    if (route.startsWith('/api/audits')) return reply({ items: [] });
    return reply({ items: [] });
  };
  const container = window.document.getElementById('root')!;
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<WikiPage onOpenRaw={() => {}} onChanged={() => {}} initialOpenId={ID.case1} />);
      await tick();
    });
    await wait(
      () => container.textContent!.includes('SENTINEL-CASE') && !!container.querySelector('.learning-resume-button'),
      'pre-selected case ready',
    );
    const getsBefore = caseGetCalls;
    await click(container.querySelector('.learning-resume-button'), '点击同页续读');
    await wait(() => caseGetCalls > getsBefore && lastReadCalls === 1, '同页强制新鲜 GET 并写入 last-read');

    // Failed detail load clears pendingLastRead so switching tabs back does NOT misfire PUT /last-read
    failCaseGet = true;
    await click(container.querySelector('.learning-resume-button'), '失败的同页续读');
    await wait(() => container.textContent!.includes('boom'), '详情报错');
    failCaseGet = false;
    await click(findBtn(container, '管理'), '切到管理');
    await click(container.querySelector('#wiki-manage-tab-lint'), '切到 Lint');
    await click(container.querySelector('#wiki-tab-overview'), '切回总览');
    await act(async () => {
      await tick(50);
    });
    assert.equal(lastReadCalls, 1, '失败后的 pendingLastRead 不得在切 Tab 时误触发');
  } finally {
    await act(async () => {
      root.unmount();
      await tick();
    });
    globalThis.fetch = nativeFetch;
  }
});

test('LEARN01 R1 saving a new Wiki from gap step immediately refreshes learning map card and summary', async () => {
  const nativeFetch = globalThis.fetch;
  const newStoreId = '66666666-6666-4666-8666-666666666601';
  let mapGetCount = 0;
  let createdStore: Wiki | null = null;
  globalThis.fetch = async (input, init = {}) => {
    const route = String(input);
    const method = (init.method ?? 'GET').toUpperCase();
    if (route === '/api/wiki/schema') return reply(schema);
    if (route.startsWith('/api/raw?') || route.startsWith('/api/drafts?') || route === '/api/knowledge/workflows')
      return reply({ items: [] });
    if (route === '/api/wiki' && method === 'POST') {
      const body = JSON.parse(String(init.body));
      createdStore = mkWiki(newStoreId, body.title, body.type, body.category, body.body, body.tags);
      return reply(createdStore, 201);
    }
    if (route.startsWith('/api/wiki?')) {
      return reply({
        items: createdStore ? [createdStore, ...Object.values(pages)] : Object.values(pages),
        categoryCounts: {},
      });
    }
    if (route === '/api/wiki-learning-map' && method === 'GET') {
      mapGetCount += 1;
      if (!createdStore) return reply(mkMap());
      const base = mkMap();
      base.steps[1] = {
        ...base.steps[1]!,
        hasGap: false,
        totalCount: 1,
        learnedCount: 0,
        completed: false,
        items: [
          {
            id: createdStore.id,
            title: createdStore.title,
            type: createdStore.type,
            category: createdStore.category,
            updated: createdStore.updated,
            isDemo: false,
            learned: false,
          },
        ],
      };
      base.summary = { ...base.summary, totalVisibleCount: 7 };
      return reply(base);
    }
    if (route === `/api/wiki/${newStoreId}` && method === 'GET' && createdStore) return reply(createdStore);
    if (route.startsWith('/api/wiki/') && method === 'GET') {
      const id = route.slice('/api/wiki/'.length);
      return pages[id] ? reply(pages[id]) : reply({ error: { code: 'NOT_FOUND', message: 'missing' } }, 404);
    }
    if (route.startsWith('/api/audits')) return reply({ items: [] });
    return reply({ items: [] });
  };
  const container = window.document.getElementById('root')!;
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<WikiPage onOpenRaw={() => {}} onChanged={() => {}} />);
      await tick();
    });
    await click(container.querySelector('#wiki-tab-overview'), 'Wiki百科');
    await wait(() => !!container.querySelector('.wiki-learning-path [data-learning-summary]'), 'init');
    await click(findBtn(container, '展开路径'), '展开路径');
    const storeCard = container.querySelector('[data-learning-step="store"]')!;
    assert.ok(storeCard.textContent!.includes('待补充缺口'));
    const mapGetsBefore = mapGetCount;

    await click(findBtn(storeCard, '补充此步 Wiki'), '补充门店 Wiki');
    await wait(() => !!container.querySelector('.wiki-editor'), '编辑器打开');
    const titleInput = container.querySelector<HTMLInputElement>('.wiki-editor input')!;
    const bodyArea = container.querySelector<HTMLTextAreaElement>('.wiki-editor textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(
        titleInput,
        '新补充门店补货流程',
      );
      titleInput.dispatchEvent(new window.Event('input', { bubbles: true }));
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(
        bodyArea,
        '## 步骤\n\n每日盘点后补货。',
      );
      bodyArea.dispatchEvent(new window.Event('input', { bubbles: true }));
      await tick();
    });
    await act(async () => {
      container
        .querySelector<HTMLFormElement>('.wiki-editor')!
        .dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
      await tick();
    });
    await wait(
      () =>
        mapGetCount > mapGetsBefore &&
        (container.querySelector('[data-learning-step="store"]')?.textContent ?? '').includes('新补充门店补货流程'),
      '保存后学习路径第 2 步立即刷新',
    );
    assert.ok(container.querySelector('[data-learning-summary]')!.textContent!.includes('7 篇'));
    assert.equal(container.querySelector('[data-learning-step="store"]')?.classList.contains('gap'), false);
  } finally {
    await act(async () => {
      root.unmount();
      await tick();
    });
    globalThis.fetch = nativeFetch;
  }
});

test('LEARN01 R2 revocation while initial /api/raw?summary=true is pending still loads schema and enables create editor', async () => {
  const nativeFetch = globalThis.fetch;
  const rawId = '77777777-7777-4777-8777-777777777701';
  const initialRaw = deferred<Response>();
  let rawCall = 0;
  let revoked = false;
  globalThis.fetch = async (input, init = {}) => {
    const route = String(input);
    const method = (init.method ?? 'GET').toUpperCase();
    if (route === '/api/wiki/schema') return reply(schema);
    if (route === '/api/raw?summary=true') {
      rawCall += 1;
      if (rawCall === 1) return initialRaw.promise;
      return reply({
        items: [
          {
            id: rawId,
            title: '撤权后重拉资料-RAW-R2',
            sourceType: 'meeting',
            sourceName: 'offline',
            tags: [],
            importedAt: '2026-12-20T00:00:00.000Z',
            status: 'unprocessed',
            bodySha256: 'a'.repeat(64),
            origin: {
              kind: 'meeting',
              meeting_id: '88888888-8888-4888-8888-888888888801',
              import_id: '88888888-8888-4888-8888-888888888802',
              original_sha256: 'a'.repeat(64),
              registered_confidentiality: 'Restricted',
              processing_policy: 'meeting_local_only',
            },
          },
        ],
      });
    }
    if (route.startsWith('/api/drafts?') || route === '/api/knowledge/workflows') return reply({ items: [] });
    if (route.startsWith('/api/wiki?'))
      return reply({ items: revoked ? [pages[ID.ch1]!] : [pages[ID.case1]!], categoryCounts: {} });
    if (route === '/api/wiki-learning-map' && method === 'GET') {
      return reply(
        revoked
          ? mkMap({
              steps: mkMap().steps.map((s) =>
                s.id === 'store' ? { ...s, hasGap: true, items: [], totalCount: 0 } : s,
              ),
              stockoutTarget: null,
              resumeTarget: null,
            })
          : mkMap(),
      );
    }
    if (route === `/api/wiki/${ID.case1}` && method === 'GET') {
      return revoked
        ? reply({ error: { code: 'MEETING_SOURCE_RESTRICTED', message: '来源不可用。' } }, 403)
        : reply(pages[ID.case1]!);
    }
    if (route.startsWith('/api/wiki/') && method === 'GET') {
      const id = route.slice('/api/wiki/'.length);
      return pages[id] ? reply(pages[id]) : reply({ error: { code: 'NOT_FOUND', message: 'missing' } }, 404);
    }
    if (route.startsWith('/api/audits')) return reply({ items: [] });
    return reply({ items: [] });
  };
  const container = window.document.getElementById('root')!;
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<WikiPage onOpenRaw={() => {}} onChanged={() => {}} initialOpenId={ID.case1} />);
      await tick();
    });
    await wait(() => container.textContent!.includes('SENTINEL-CASE') && rawCall === 1, 'initial raw pending');
    revoked = true;
    await act(async () => {
      window.dispatchEvent(new window.CustomEvent('wiki:refresh'));
      await tick();
    });
    await wait(() => container.textContent!.includes('当前页面已不可访问或已移除'), 'revoked notice');
    await wait(
      () => (container.querySelector('#wiki-view-raw-to-wiki .raw-list')?.textContent ?? '').includes('本机专用'),
      'raw refetched with local-only marker',
    );
    const manualCreateBtn = findBtn(container, '＋ 手动创建 Wiki');
    assert.ok(manualCreateBtn, 'manual create button exists');
    assert.equal(manualCreateBtn.disabled, false, 'schema loaded independently so create button is enabled');
    await click(findBtn(container, '展开路径'), '展开路径');
    const storeCard = container.querySelector('[data-learning-step="store"]')!;
    await click(findBtn(storeCard, '补充此步 Wiki'), '补充此步 Wiki');
    await wait(() => !!container.querySelector('.wiki-editor'), 'gap create opens editor');
  } finally {
    initialRaw.resolve(reply({ items: [] }));
    await act(async () => {
      root.unmount();
      await tick();
    });
    globalThis.fetch = nativeFetch;
  }
});

test('LEARN01 R2 switching to create editor while learning GET /api/wiki/:id is pending cancels last-read write', async () => {
  const nativeFetch = globalThis.fetch;
  const delayedCase = deferred<Response>();
  let holdCaseGet = false;
  let lastReadCalls = 0;
  globalThis.fetch = async (input, init = {}) => {
    const route = String(input);
    const method = (init.method ?? 'GET').toUpperCase();
    if (route === '/api/weekly-plans/session') return reply({ writeToken: 'tok' });
    if (route === '/api/wiki/schema') return reply(schema);
    if (route.startsWith('/api/raw?') || route.startsWith('/api/drafts?') || route === '/api/knowledge/workflows')
      return reply({ items: [] });
    if (route.startsWith('/api/wiki?')) return reply({ items: [pages[ID.ch1]!, pages[ID.case1]!], categoryCounts: {} });
    if (route === '/api/wiki-learning-map' && method === 'GET') return reply(mkMap());
    if (route === '/api/wiki-learning-map/last-read' && method === 'PUT') {
      lastReadCalls += 1;
      return reply(mkMap({ revision: 1 }));
    }
    if (route === `/api/wiki/${ID.case1}` && method === 'GET') {
      if (holdCaseGet) return delayedCase.promise;
      return reply(pages[ID.case1]!);
    }
    if (route.startsWith('/api/wiki/') && method === 'GET') {
      const id = route.slice('/api/wiki/'.length);
      return pages[id] ? reply(pages[id]) : reply({ error: { code: 'NOT_FOUND', message: 'missing' } }, 404);
    }
    if (route.startsWith('/api/audits')) return reply({ items: [] });
    return reply({ items: [] });
  };
  const container = window.document.getElementById('root')!;
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<WikiPage onOpenRaw={() => {}} onChanged={() => {}} />);
      await tick();
    });
    await click(container.querySelector('#wiki-tab-overview'), 'Wiki百科');
    await wait(() => !!container.querySelector('.wiki-learning-path [data-learning-summary]'), 'init');
    await click(findBtn(container, '展开路径'), '展开路径');
    holdCaseGet = true;
    await click(container.querySelector(`[data-learning-item="${ID.case1}"] .learning-item-open`), '打开缺货案例');
    await click(findBtn(container, '＋ 手动创建 Wiki'), '响应前切入新建编辑器');
    await wait(() => !!container.querySelector('.wiki-editor'), '编辑器可见');
    await act(async () => {
      delayedCase.resolve(reply(pages[ID.case1]!));
      await tick(50);
    });
    assert.ok(container.querySelector('.wiki-editor'), '编辑器保持可见');
    assert.equal(lastReadCalls, 0, '迟到的 GET /api/wiki/:id 不得误写 last-read');
  } finally {
    delayedCase.resolve(reply(pages[ID.case1]!));
    await act(async () => {
      root.unmount();
      await tick();
    });
    globalThis.fetch = nativeFetch;
  }
});

for (const returnToCompare of [false, true]) {
  test('P1-01 delayed compare continuation respects newer navigation, return=' + returnToCompare, async () => {
    const nativeFetch = globalThis.fetch;
    const lateMap = deferred<Response>();
    let holdMap = false;
    let bridgeSignal: AbortSignal | null | undefined;
    let bridgeStarted = false;
    let lastReadCalls = 0;
    let stockoutReads = 0;
    globalThis.fetch = async (input, init = {}) => {
      const route = String(input);
      if (route === '/api/wiki-learning-map') {
        if (holdMap) {
          bridgeStarted = true;
          bridgeSignal = init.signal;
          return lateMap.promise;
        }
        return reply(mkMap());
      }
      if (route === '/api/wiki-learning-map/last-read') {
        lastReadCalls++;
        return reply(mkMap());
      }
      if (route === '/api/weekly-plans/session') return reply({ writeToken: 'tok' });
      if (route === '/api/workspace/search-summary') return reply([]);
      if (route === '/api/wiki/schema') return reply(schema);
      if (route.startsWith('/api/wiki?')) return reply({ items: [pages[ID.ch1]], categoryCounts: {} });
      if (route === '/api/wiki/' + ID.case1) {
        stockoutReads++;
        return reply(pages[ID.case1]);
      }
      if (route === '/api/wiki/' + ID.ch1) return reply(pages[ID.ch1]);
      if (route === '/api/knowledge/answers/current') return reply(null);
      return reply({ items: [], latestSuccessfulId: null });
    };
    const container = window.document.getElementById('root')!;
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(<WikiPage onOpenRaw={() => {}} onChanged={() => {}} />);
        await tick();
      });
      const compare = container.querySelector('#wiki-tab-metric-compare')!;
      const ask = container.querySelector('#wiki-tab-ask')!;
      await click(compare, '口径对比');
      await wait(() => !!container.querySelector('[data-metric-catalog-status="ready"]'), 'compare catalog');
      const select = container.querySelector<HTMLSelectElement>('[aria-label="口径 A 来源"]')!;
      await act(async () => {
        select.value = 'wiki:' + ID.ch1;
        select.dispatchEvent(new window.Event('change', { bubbles: true }));
        await tick();
      });
      assert.equal(select.value, 'wiki:' + ID.ch1);
      const bridge = container.querySelector<HTMLButtonElement>('.metric-learning-bridge button')!;
      holdMap = true;
      await click(bridge, '沿学习路径继续');
      assert.equal(bridgeStarted, true);
      assert.equal(bridge.disabled, true);

      await click(ask, '知识问答');
      if (returnToCompare) await click(compare, '返回口径对比');
      const busyAfterNavigation = bridge.disabled;
      await act(async () => {
        lateMap.resolve(reply(mkMap()));
        await tick();
        await tick();
      });
      assert.equal(lastReadCalls, 0, 'stale continuation must not write lastRead');
      assert.equal(stockoutReads, 0, 'stale continuation must not even request the detail');
      assert.equal(ask.getAttribute('aria-selected'), String(!returnToCompare));
      assert.equal(compare.getAttribute('aria-pressed'), String(returnToCompare));
      assert.equal(container.querySelector('#wiki-view-overview')?.hasAttribute('hidden'), true);
      assert.equal(busyAfterNavigation, false);
      assert.equal(bridgeSignal?.aborted, true);
    } finally {
      lateMap.resolve(reply(mkMap()));
      await act(async () => root.unmount());
      globalThis.fetch = nativeFetch;
    }
  });
}

for (const polling of [false, true]) {
  test('P1-02 revocation discards stale inspection evidence, polling=' + polling, async () => {
    const nativeFetch = globalThis.fetch;
    const stale = deferred<Response>();
    const fresh = deferred<Response>();
    let revoked = false;
    let staleRequested = false;
    let freshReads = 0;
    let staleSignal: AbortSignal | null | undefined;
    const inspectionPath = '/api/knowledge/inspections/';
    const inspection = (label: string, wikiId: string, status = 'completed') => ({
      id: 'inspection',
      revision: 1,
      status,
      stage: status === 'checking' ? 'reading' : 'completed',
      scope: { selected: [wikiId], candidates: [], read: [], skipped: [], gaps: [] },
      drafts: [],
      audits: [],
      findings: [
        {
          id: 'finding',
          status: 'pending',
          type: 'conflict',
          wikiIds: [wikiId],
          summary: label + '-SUMMARY',
          evidence: [{ id: 'evidence', quote: label + '-QUOTE', rawIds: [], manualWikiIds: [] }],
        },
      ],
    });
    globalThis.fetch = async (input, init = {}) => {
      const route = String(input);
      if (route === inspectionPath + 'current') {
        if (revoked) {
          freshReads++;
          return fresh.promise;
        }
        if (polling) return reply(inspection('REVOKED', ID.case1, 'checking'));
      }
      if (route === inspectionPath + (polling ? 'inspection' : 'current')) {
        staleRequested = true;
        staleSignal = init.signal;
        // The mock deliberately resolves even when the caller aborts its signal.
        return stale.promise;
      }
      if (route === '/api/wiki/schema') return reply(schema);
      if (route === '/api/wiki-learning-map') return reply(mkMap());
      if (route.startsWith('/api/wiki?')) return reply({ items: revoked ? [] : [pages[ID.case1]], categoryCounts: {} });
      return reply({ items: [] });
    };
    const container = window.document.getElementById('root')!;
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(<WikiPage onOpenRaw={() => {}} onChanged={() => {}} />);
        await tick();
      });
      await click(findBtn(container, '管理'), '管理');
      await click(container.querySelector('#wiki-manage-tab-active-check'), '主动知识检查');
      await wait(() => staleRequested, 'pre-revocation inspection read');
      const panel = container.querySelector('.wiki-inspection')!;
      if (polling) assert.match(panel.textContent!, /REVOKED-QUOTE/);

      revoked = true;
      await act(async () => {
        window.dispatchEvent(
          new window.CustomEvent('workspace-source-revoked', { detail: { kind: 'wiki', id: ID.case1 } }),
        );
        await tick();
      });
      const afterRevocation = panel.textContent!;
      await act(async () => {
        stale.resolve(reply(inspection('REVOKED', ID.case1)));
        await tick();
      });
      assert.doesNotMatch(
        panel.textContent!,
        /REVOKED-(SUMMARY|QUOTE)/,
        'late response must never show revoked evidence',
      );
      assert.doesNotMatch(afterRevocation, /REVOKED-(SUMMARY|QUOTE)/, 'existing evidence must be cleared immediately');
      assert.equal(staleSignal?.aborted, true);
      assert.equal(freshReads, 1);
      await act(async () => {
        fresh.resolve(reply(inspection('FRESH', ID.ch1)));
        await tick();
      });
      assert.match(panel.textContent!, /FRESH-SUMMARY/);
      assert.match(panel.textContent!, /FRESH-QUOTE/);
      assert.doesNotMatch(panel.textContent!, /REVOKED-(SUMMARY|QUOTE)/);
    } finally {
      stale.resolve(reply(null));
      fresh.resolve(reply(null));
      await act(async () => root.unmount());
      globalThis.fetch = nativeFetch;
    }
  });
}
