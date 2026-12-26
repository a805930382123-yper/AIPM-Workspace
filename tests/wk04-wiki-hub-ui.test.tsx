import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createRef, StrictMode } from 'react';
import { JSDOM } from 'jsdom';
import type { KnowledgeWorkflowSummary, RawSummary, WikiSchema, WikiSummary } from '../app/api';
import type { AutoWikiPolicy, RawPipelineStatus, WikiMaintenanceOutcome } from '../app/api/wiki';
import type { KnowledgeAnswer, KnowledgeAnswerSummary } from '../services/llm/knowledge-answers';
import type { LlmAvailability } from '../services/llm/provider-router';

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
  HTMLTextAreaElement: window.HTMLTextAreaElement,
  HTMLButtonElement: window.HTMLButtonElement,
  File: window.File,
  CustomEvent: window.CustomEvent,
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
const { WikiHub } = await import('../app/pages/wiki/WikiHub.tsx');
const { WikiMapView } = await import('../app/pages/wiki/WikiMapView.tsx');
const { WikiManagePanel } = await import('../app/pages/wiki/WikiManagePanel.tsx');
const { WikiPage } = await import('../app/pages/WikiPage.tsx');
const { App } = await import('../app/App.tsx');
const { wikiQuestionResumeKey } = await import('../app/api/wiki.ts');
const { LlmAvailabilityProvider } = await import('../app/hooks/llmAvailability.tsx');

const uuid = (n: number) => '50000000-0000-4000-8000-' + String(n).padStart(12, '0');
const sha = (ch: string) => ch.repeat(64);
const now = '2026-12-25T06:00:00.000Z';
const earlier = '2026-12-24T06:00:00.000Z';
const json = (value: unknown, status = 200) => Response.json(value, { status });
const noop = () => {};
const asyncNoop = async () => {};

async function flush(turns = 5) {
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
  await flush(4);
  t.after(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    window.sessionStorage.clear();
  });
  return host;
}

function setTextValue(element: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const proto =
    element instanceof window.HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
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

const makeRawSummary = (n: number, overrides: Partial<RawSummary> = {}): RawSummary => ({
  id: uuid(n),
  title: `原始资料-${n}`,
  sourceType: 'report',
  sourceName: '市场部',
  author: '',
  publishedAt: '2026-12-20',
  importedAt: now,
  url: '',
  tags: [],
  bodyRevision: 0,
  status: 'unprocessed',
  bodyLength: 120,
  ...overrides,
});

const makePipeline = (rawId: string, overrides: Partial<RawPipelineStatus> = {}): RawPipelineStatus => ({
  contractVersion: 1,
  rawId,
  bodySha256: sha('a'),
  bodyRevision: 0,
  localOnly: false,
  strategy: 'standard',
  indexStatus: {
    rawId,
    bodySha256: sha('a'),
    bodyRevision: 0,
    ftsStatus: 'ready',
    vectorStatus: 'disabled',
    chunkCount: 2,
    vectorChunkCount: 0,
    unlocatedPages: [],
    updatedAt: now,
  },
  noteStatus: 'ready',
  wikiMaintenanceStatus: 'ready',
  availableActions: [],
  updatedAt: now,
  ...overrides,
});

const makeOutcome = (overrides: Partial<WikiMaintenanceOutcome> = {}): WikiMaintenanceOutcome => ({
  operationId: uuid(901),
  authorizationMode: 'auto_approved',
  policyVersion: 1,
  rawId: uuid(1),
  rawTitle: '经销商周报资料',
  status: 'ready',
  actions: [
    {
      changeId: 'c1',
      action: 'update',
      targetWikiId: uuid(201),
      baseRevision: 1,
      targetRevision: 2,
      blockIds: ['blk-1'],
      status: 'applied',
      evidence: [{ source: 'raw', quote: '按周补货。', start: 0, end: 5 }],
    },
  ],
  action: 'update',
  targetWikiId: uuid(201),
  targetRevision: 2,
  blockIds: ['blk-1'],
  sourceRawIds: [uuid(1)],
  targetPages: [{ id: uuid(201), title: '经销商补货机制', revision: 2 }],
  summary: '已增量融合 1 页，暂缓 0 项。',
  rollbackAvailable: true,
  rolledBackAt: null,
  createdAt: now,
  completedAt: now,
  ...overrides,
});

const sampleSchema: WikiSchema = {
  freshnessEnabled: true,
  domain: 'fmcg',
  types: [{ id: 'concept', label: '概念', description: '' }],
  categories: [
    { id: 'channel', label: '渠道与终端' },
    { id: 'supply', label: '供应链与补货' },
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

const makeWikiSummary = (n: number, category: string, overrides: Partial<WikiSummary> = {}): WikiSummary => ({
  id: uuid(200 + n),
  title: `知识主题-${n}`,
  type: 'concept',
  domain: 'fmcg',
  category,
  created: earlier,
  updated: `2026-12-2${Math.min(n, 9)}T08:00:00.000Z`,
  sources: [],
  tags: [],
  knowledge_status: 'source_supported',
  confidence: 'medium',
  source_level: 'secondary',
  review_status: 'unreviewed',
  aliases: [],
  revision: 1,
  ...overrides,
});

const baseHubProps = () => ({
  recentImports: [],
  recentUpdates: [],
  recentMaintenance: [],
  topics: [],
  recentAnswers: [],
  stats: { rawCount: 2, wikiCount: 3, processingCount: 1, deferredCount: 0 },
  loading: false,
  errors: [],
  submitting: false,
  submitError: '',
  submitNotice: '',
  onRetry: noop,
  onAsk: noop,
  onImportAndAsk: asyncNoop,
  onImport: asyncNoop,
  onSaveMaterial: asyncNoop,
  onOpenImport: noop,
  onOpenRaw: noop,
  onOpenWiki: noop,
  onSelectCategory: noop,
  onOpenMap: noop,
  onOpenAnswer: noop,
});

test('WK04 WikiHub 统一输入框四态意图消歧、快捷提示与只读槽位', async (t) => {
  const calls: Array<{ type: string; payload: unknown }> = [];
  const host = await mount(
    t,
    <WikiHub
      {...baseHubProps()}
      onAsk={(question) => calls.push({ type: 'ask', payload: question })}
      onImport={async (source) => {
        calls.push({ type: 'import', payload: source });
      }}
      onImportAndAsk={async (source, question) => {
        calls.push({ type: 'importAndAsk', payload: { source, question } });
      }}
      onSaveMaterial={async (body) => {
        calls.push({ type: 'saveMaterial', payload: body });
      }}
    />,
  );

  // 首屏标题与 WK05 只读预留槽位
  assert.match(host.textContent ?? '', /今天想了解什么？/);
  assert.match(host.textContent ?? '', /全部可用知识/);
  assert.match(host.textContent ?? '', /知识库优先/);

  const textarea = host.querySelector('textarea') as HTMLTextAreaElement;
  const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement;

  // 状态 4a：快捷场景标签点击填充并聚焦
  await act(async () => {
    buttonByText(host, '行业学习').click();
  });
  assert.ok(textarea.value.includes('快消行业'));
  assert.equal(document.activeElement, textarea);

  // 状态 4b：普通问题仅提问不入库，旁侧提供「存为资料」
  await act(async () => {
    setTextValue(textarea, '参考 https://example.com 总结下核心渠道变化');
  });
  const sendBtn = buttonByText(host, '发送提问');
  assert.equal(sendBtn.disabled, false);
  await act(async () => {
    sendBtn.click();
  });
  assert.deepEqual(calls.at(-1), { type: 'ask', payload: '参考 https://example.com 总结下核心渠道变化' });

  await act(async () => {
    buttonByText(host, '存为资料').click();
  });
  assert.deepEqual(calls.at(-1), { type: 'saveMaterial', payload: '参考 https://example.com 总结下核心渠道变化' });

  // 状态 3：纯单行 URL → 「导入网页」+「导入并提问」+「按问题直接提问」
  const targetUrl = 'https://example.com/fmcg-report';
  await act(async () => {
    setTextValue(textarea, targetUrl);
  });
  assert.ok(buttonByText(host, '导入网页'));
  assert.ok(buttonByText(host, '按问题直接提问'));
  await act(async () => {
    buttonByText(host, '导入网页').click();
  });
  assert.deepEqual(calls.at(-1), { type: 'import', payload: { url: targetUrl } });

  await act(async () => {
    buttonByText(host, '按问题直接提问').click();
  });
  assert.deepEqual(calls.at(-1), { type: 'ask', payload: targetUrl });

  await act(async () => {
    buttonByText(host, '导入并提问').click();
  });
  const followUpInput = host.querySelector('#wiki-hub-url-question') as HTMLInputElement;
  assert.ok(followUpInput, 'Clicking 导入并提问 for URL should reveal follow-up input');
  assert.equal(buttonByText(host, '导入并提问').disabled, true);
  await act(async () => {
    setTextValue(followUpInput, '这篇报告的核心数据是什么？');
  });
  await act(async () => {
    buttonByText(host, '导入并提问').click();
  });
  assert.deepEqual(calls.at(-1), {
    type: 'importAndAsk',
    payload: { source: { url: targetUrl }, question: '这篇报告的核心数据是什么？' },
  });

  // 状态 1：有文件 + 输入为空 → 「导入资料」
  const sampleFile = new window.File(['渠道测试正文'], 'channel.md', { type: 'text/markdown' });
  await act(async () => {
    setTextValue(textarea, '');
    Object.defineProperty(fileInput, 'files', { value: [sampleFile], configurable: true });
    fileInput.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  assert.match(host.textContent ?? '', /channel\.md/);
  await act(async () => {
    buttonByText(host, '导入资料').click();
  });
  assert.equal(calls.at(-1)?.type, 'import');
  assert.equal((calls.at(-1)?.payload as { file?: File }).file?.name, 'channel.md');

  // 状态 2：有文件 + 有问题 → 「导入并提问」+ 「仅导入资料」
  await act(async () => {
    setTextValue(textarea, '总结其中的渠道痛点');
  });
  assert.ok(buttonByText(host, '仅导入资料'));
  await act(async () => {
    buttonByText(host, '导入并提问').click();
  });
  assert.equal(calls.at(-1)?.type, 'importAndAsk');
  assert.deepEqual((calls.at(-1)?.payload as { question: string }).question, '总结其中的渠道痛点');

  await act(async () => {
    buttonByText(host, '移除文件').click();
  });
  assert.ok(!host.textContent?.includes('channel.md'));
});

test('WK04 WikiHub 空库引导与加载失败分态及等待错误反馈', async (t) => {
  let retried = 0;
  let openedImport = 0;
  const emptyHost = await mount(
    t,
    <WikiHub
      {...baseHubProps()}
      stats={{ rawCount: 0, wikiCount: 0, processingCount: 0, deferredCount: 0 }}
      onOpenImport={() => {
        openedImport += 1;
      }}
    />,
  );
  assert.match(emptyHost.textContent ?? '', /资料库还是空的/);
  await act(async () => {
    buttonByText(emptyHost, '＋ 导入第一份资料').click();
  });
  assert.equal(openedImport, 1);
  assert.equal(emptyHost.querySelector('[role="alert"]'), null);

  const errorHost = await mount(
    t,
    <WikiHub
      {...baseHubProps()}
      stats={{ rawCount: 0, wikiCount: 0, processingCount: 0, deferredCount: 0 }}
      errors={['最近问答读取失败。']}
      submitting
      submitNotice="正在等待本地索引…"
      submitError="索引失败"
      onRetry={() => {
        retried += 1;
      }}
    />,
  );
  assert.ok(!errorHost.textContent?.includes('资料库还是空的'), 'Errors must not render empty-library card');
  assert.match(errorHost.textContent ?? '', /最近问答读取失败/);
  assert.equal(errorHost.querySelector('fieldset')?.disabled, true);
  assert.match(errorHost.querySelector('[role="status"]')?.textContent ?? '', /正在等待本地索引/);
  assert.match(errorHost.textContent ?? '', /索引失败/);
  await act(async () => {
    buttonByText(errorHost, '重试').click();
  });
  assert.equal(retried, 1);
});

test('WK04 WikiHub 最近导入、最近更新、主题、最近问答与统计精准直达', async (t) => {
  const rawReady = makeRawSummary(1, { title: 'KA 渠道复盘' });
  const rawLocal = makeRawSummary(2, {
    title: '内部会议纪要',
    origin: {
      kind: 'meeting',
      meeting_id: uuid(99),
      import_id: uuid(98),
      original_sha256: sha('c'),
      registered_confidentiality: 'Internal',
      processing_policy: 'meeting_local_only',
    },
  });
  const answer: KnowledgeAnswerSummary = {
    id: uuid(701),
    question: '动销率怎么计算？',
    status: 'completed',
    stage: 'completed',
    createdAt: now,
    updatedAt: now,
  };
  const opened: string[] = [];

  const host = await mount(
    t,
    <WikiHub
      {...baseHubProps()}
      recentImports={[
        { raw: rawReady, pipeline: makePipeline(rawReady.id) },
        {
          raw: rawLocal,
          pipeline: makePipeline(rawLocal.id, { noteStatus: 'local_only' }),
        },
      ]}
      recentUpdates={[{ id: uuid(201), title: '经销商补货机制', updatedAt: now }]}
      recentMaintenance={[makeOutcome()]}
      topics={[{ id: 'channel', label: '渠道与终端', count: 4 }]}
      recentAnswers={[answer]}
      stats={{ rawCount: 12, wikiCount: 7, processingCount: 2, deferredCount: 1 }}
      onOpenRaw={(id) => opened.push('raw:' + id)}
      onOpenWiki={(id) => opened.push('wiki:' + id)}
      onSelectCategory={(id) => opened.push('cat:' + id)}
      onOpenMap={() => opened.push('map')}
      onOpenAnswer={(id) => opened.push('ans:' + id)}
    />,
  );

  assert.match(host.textContent ?? '', /已可问答/);
  assert.match(host.textContent ?? '', /仅本地归档/);
  assert.match(host.textContent ?? '', /本机专用/);
  assert.match(host.textContent ?? '', /增量融合/);
  assert.match(host.textContent ?? '', /原始资料 12/);
  assert.match(host.textContent ?? '', /Wiki 主题 7/);
  assert.match(host.textContent ?? '', /后台处理中 2 \/ 暂缓待处理 1/);

  await act(async () => {
    host.querySelectorAll<HTMLButtonElement>('.wiki-hub-item-link')[0]?.click();
  });
  await act(async () => {
    host.querySelectorAll<HTMLButtonElement>('.wiki-hub-item-link')[2]?.click();
  });
  await act(async () => {
    host.querySelector<HTMLButtonElement>('.wiki-hub-topic-card')?.click();
  });
  await act(async () => {
    buttonByText(host, '查看地图 →').click();
  });
  await act(async () => {
    host.querySelectorAll<HTMLButtonElement>('.wiki-hub-item-link')[3]?.click();
  });

  assert.deepEqual(opened, ['raw:' + rawReady.id, 'wiki:' + uuid(201), 'cat:channel', 'map', 'ans:' + answer.id]);
});

test('WK04 WikiMapView 真实分类上限与 WikiManagePanel 四工具及维护操作接线', async (t) => {
  const mapEvents: string[] = [];
  const channelPages = [1, 2, 3, 4, 5, 6].map((n) => makeWikiSummary(n, 'channel'));
  const mapHost = await mount(
    t,
    <WikiMapView
      schema={sampleSchema}
      items={channelPages}
      categoryCounts={{ channel: 6, supply: 0 }}
      onOpenWiki={(id) => mapEvents.push('wiki:' + id)}
      onSelectCategory={(id) => mapEvents.push('cat:' + id)}
    />,
  );
  assert.match(mapHost.textContent ?? '', /6 页/);
  assert.match(mapHost.textContent ?? '', /已显示最近 5 篇/);
  assert.match(mapHost.textContent ?? '', /WK06/);
  assert.equal(mapHost.querySelectorAll('.wiki-map-page-link').length, 5);
  await act(async () => {
    mapHost.querySelector<HTMLButtonElement>('.wiki-map-page-link')?.click();
    mapHost.querySelector<HTMLButtonElement>('.wiki-map-all-link')?.click();
  });
  assert.deepEqual(mapEvents, ['wiki:' + uuid(206), 'cat:channel']);

  const manageEvents: string[] = [];
  const policy: AutoWikiPolicy = {
    policyVersion: 1,
    mode: 'auto_wiki',
    acknowledgedAt: now,
    disclosureSummary: '',
    updatedAt: now,
    revision: 1,
  };
  const deferredOutcome = makeOutcome({
    operationId: uuid(902),
    rawId: uuid(55),
    rawTitle: '待核查经销商文档',
    status: 'deferred',
    actions: [
      {
        changeId: 'd1',
        action: 'deferred',
        targetWikiId: null,
        baseRevision: null,
        blockIds: [],
        status: 'deferred',
        deferredReason: 'human_content_protected',
        suggestion: '请人工核对后决定是否合并',
        evidence: [],
      },
    ],
    targetPages: [],
    summary: '已暂缓 1 项。',
    rollbackAvailable: false,
  });
  const recentOutcome = makeOutcome({ operationId: uuid(903), rawId: uuid(66), rawTitle: '新品资料' });
  const pendingWorkflow: KnowledgeWorkflowSummary = {
    id: uuid(801),
    kind: 'synthesis',
    status: 'pending_confirmation',
    title: '多来源综合草稿',
    revision: 1,
    createdAt: now,
    updatedAt: now,
    targetWikiId: null,
    lastCommitError: null,
    commitOperationId: null,
  };

  const manageHost = await mount(
    t,
    <WikiManagePanel
      view="overview"
      onViewChange={(view) => manageEvents.push('view:' + view)}
      focusRef={createRef()}
      policy={policy}
      recent={[recentOutcome]}
      deferred={[deferredOutcome]}
      pipeline={{
        [uuid(55)]: makePipeline(uuid(55), { availableActions: ['retry_wiki_maintenance'] }),
      }}
      additionalRetries={[{ id: uuid(77), title: '重试资料-77' }]}
      loading={false}
      errors={[]}
      notice=""
      busyId={null}
      onReload={() => manageEvents.push('reload')}
      onOpenSettings={() => manageEvents.push('settings')}
      onOpenReview={() => manageEvents.push('review')}
      onOpenRaw={(id) => manageEvents.push('raw:' + id)}
      onOpenWiki={(id) => manageEvents.push('wiki:' + id)}
      onRetryMaintenance={(id) => manageEvents.push('retry:' + id)}
      onRollback={(id) => manageEvents.push('rollback:' + id)}
      lint={{ result: null, busy: false, error: '', editingDisabled: false, onRun: noop, onEdit: noop }}
      inspection={{ items: [], currentWikiId: null, onOpenWiki: noop, onOpenRaw: noop, onOpenDraft: noop }}
      generator={{ workspace: { raws: [] } as never, onImport: noop }}
      pendingDrafts={[{ id: uuid(802), rawId: uuid(1), rawTitle: '经销商周报', title: '旧草稿标题', updatedAt: now }]}
      pendingWorkflows={[pendingWorkflow]}
      onOpenDraft={(id) => manageEvents.push('draft:' + id)}
      onOpenWorkflow={(id) => manageEvents.push('workflow:' + id)}
    />,
  );

  assert.match(manageHost.textContent ?? '', /全自动维护/);
  assert.match(manageHost.textContent ?? '', /人工内容受保护/);
  assert.match(manageHost.textContent ?? '', /重试资料-77/);
  await act(async () => {
    buttonByText(manageHost, '前往设置调整').click();
    buttonByText(manageHost, '打开复核工作台').click();
    buttonByText(manageHost, '撤回').click();
    manageHost.querySelector<HTMLButtonElement>('#wiki-manage-tab-lint')?.click();
    manageHost.querySelectorAll<HTMLButtonElement>('.wiki-manage-legacy-item')[0]?.click();
    manageHost.querySelectorAll<HTMLButtonElement>('.wiki-manage-legacy-item')[1]?.click();
    buttonByText(manageHost, '重试维护').click();
  });
  assert.ok(manageEvents.includes('settings'));
  assert.ok(manageEvents.includes('review'));
  assert.ok(manageEvents.includes('rollback:' + uuid(903)));
  assert.ok(manageEvents.includes('view:lint'));
  assert.ok(manageEvents.includes('draft:' + uuid(802)));
  assert.ok(manageEvents.includes('workflow:' + uuid(801)));
  assert.ok(manageEvents.includes('retry:' + uuid(55)));
});

const emptyLearningMap = {
  revision: 0,
  steps: [],
  summary: { completedSteps: 0, totalSteps: 4, learnedCount: 0, totalVisibleCount: 0 },
  resumeTarget: null,
  stockoutTarget: null,
};

test('WK04 WikiPage 默认概览仅拉取轻量摘要且显式目标不被恢复键劫持', async (t) => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  globalThis.fetch = async (input) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const parsed = new URL(rawUrl, 'http://localhost');
    const pathWithSearch = parsed.pathname + parsed.search;
    requestedUrls.push(pathWithSearch);

    if (parsed.pathname === '/api/wiki' && parsed.searchParams.get('summary') === 'true') {
      return json({
        items: [makeWikiSummary(1, 'channel')],
        categoryCounts: { channel: 1 },
      });
    }
    if (parsed.pathname === '/api/wiki-learning-map') return json(emptyLearningMap);
    if (parsed.pathname === '/api/wiki/schema') return json(sampleSchema);
    if (parsed.pathname === '/api/wiki/auto-maintenance/recent') return json({ items: [] });
    if (parsed.pathname === '/api/wiki/auto-maintenance/deferred') return json({ items: [] });
    if (parsed.pathname === '/api/knowledge/answers') return json({ items: [], latestSuccessfulId: null });
    if (parsed.pathname === '/api/raw/pipeline') return json({ items: [] });
    if (parsed.pathname === '/api/raw/drafts') return json({ items: [] });
    if (parsed.pathname === '/api/knowledge-workflows') return json({ items: [] });
    if (parsed.pathname === '/api/wiki/auto-maintenance/policy')
      return json({
        policy: {
          policyVersion: 1,
          mode: 'note_only',
          acknowledgedAt: now,
          disclosureSummary: '',
          updatedAt: now,
          revision: 1,
        },
        firstEnableRequired: false,
        modes: {},
        writeToken: 'tok',
      });
    if (parsed.pathname === '/api/raw' && parsed.searchParams.get('summary') === 'true') {
      return json({ items: [makeRawSummary(1)] });
    }
    if (/^\/api\/raw\/[0-9a-f-]{36}$/i.test(parsed.pathname)) {
      return json({ ...makeRawSummary(1), body: '这是用于测试的原始资料正文。', bodySha256: sha('a') });
    }
    if (/^\/api\/raw\/[0-9a-f-]{36}\/pipeline$/i.test(parsed.pathname)) {
      return json(makePipeline(uuid(1)));
    }
    if (/^\/api\/raw\/[0-9a-f-]{36}\/note$/i.test(parsed.pathname)) {
      return json({ rawId: uuid(1), status: makePipeline(uuid(1)), note: null });
    }
    if (/^\/api\/raw\/[0-9a-f-]{36}\/index-status$/i.test(parsed.pathname)) {
      return json(makePipeline(uuid(1)).indexStatus);
    }
    if (/^\/api\/raw\/[0-9a-f-]{36}\/references$/i.test(parsed.pathname)) {
      return json({ references: [] });
    }
    if (parsed.pathname === '/api/llm/config') {
      return json({ configured: false, provider: 'openai-compatible', model: null, missing: [] });
    }
    return json({ items: [] });
  };

  const summary = {
    raws: [makeRawSummary(1)],
    stats: {
      rawCount: 1,
      wikiCount: 1,
      thisWeekNewCount: 1,
      pendingConfirmationCount: 0,
      openAuditCount: 0,
      promptCount: 0,
      weekStartsOn: '',
    },
    loading: false,
    error: '',
    revision: 0,
  };

  const host = await mount(
    t,
    <LlmAvailabilityProvider>
      <WikiPage onOpenRaw={noop} onChanged={noop} summary={summary} />
    </LlmAvailabilityProvider>,
  );
  await flush(8);

  // 默认进入「概览」视图，仅请求轻量摘要，零全库正文或单页 Wiki 正文请求
  assert.equal(host.querySelector('#wiki-tab-hub')?.getAttribute('aria-selected'), 'true');
  assert.ok(requestedUrls.some((url) => url.startsWith('/api/wiki?summary=true')));
  assert.equal(
    requestedUrls.some((url) => url === '/api/wiki' || url === '/api/raw'),
    false,
    `Must not request full corpus bodies: ${requestedUrls.join(', ')}`,
  );
  assert.equal(
    requestedUrls.some((url) => /^\/api\/wiki\/[0-9a-f-]{36}$/i.test(url.split('?')[0])),
    false,
    `Overview must not request single Wiki page body: ${requestedUrls.join(', ')}`,
  );

  // 即使存在 wikiQuestionResumeKey，显式打开 Raw 视图也不得被劫持
  await act(async () => {
    host.remove();
  });
  window.sessionStorage.setItem(wikiQuestionResumeKey, '1');
  const rawRedirectHost = await mount(
    t,
    <LlmAvailabilityProvider>
      <WikiPage
        entry={{ view: 'raw', rawId: uuid(1) }}
        onOpenRaw={noop}
        onChanged={noop}
        summary={summary}
        rawPageProps={{
          items: [makeRawSummary(1)],
          selectedId: uuid(1),
          onSelected: noop,
          onOpenImport: noop,
          onCommitted: asyncNoop,
          openImport: false,
          onCloseImport: noop,
          onDeleted: asyncNoop,
          processing: {},
          job: null,
          onJobStarted: noop,
          onOpenDraft: noop,
          onRefresh: asyncNoop,
        }}
      />
    </LlmAvailabilityProvider>,
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
  await flush(8);
  const rawTab = rawRedirectHost.querySelector('#wiki-tab-raw');
  assert.ok(rawTab);
  assert.equal(rawTab.getAttribute('aria-selected'), 'true');
  assert.equal(rawRedirectHost.querySelector('#wiki-tab-ask')?.getAttribute('aria-selected'), 'false');
});

test('WK04-A02 自动维护收敛后刷新一次，概览统计和主题篇数对齐', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let hidden = false;
  t.mock.getter(document, 'visibilityState', () => (hidden ? 'hidden' : 'visible'));
  const raw = makeRawSummary(1);
  let running = true;
  const calls = { summaries: 0, maintenance: 0, pipeline: 0 };
  const onChanged = t.mock.fn();
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    switch (String(input)) {
      case '/api/wiki?summary=true':
        calls.summaries++;
        return json({
          items: running
            ? [makeWikiSummary(1, 'channel')]
            : [makeWikiSummary(1, 'channel'), makeWikiSummary(2, 'supply')],
          categoryCounts: running ? { channel: 2 } : { channel: 2, supply: 2 },
        });
      case '/api/wiki-learning-map':
        return json(emptyLearningMap);
      case '/api/wiki/schema':
        return json(sampleSchema);
      case '/api/wiki/auto-maintenance/recent?limit=6':
        calls.maintenance++;
        return json({ items: running ? [] : [makeOutcome({ action: 'create' })] });
      case '/api/raw/pipeline':
        calls.pipeline++;
        return json({ items: [makePipeline(raw.id, { wikiMaintenanceStatus: running ? 'running' : 'ready' })] });
      default:
        return json({ items: [] });
    }
  });
  const host = await mount(
    t,
    <WikiPage
      onOpenRaw={noop}
      onChanged={onChanged}
      summary={{
        raws: [raw],
        stats: {
          rawCount: 1,
          wikiCount: 3,
          thisWeekNewCount: 1,
          pendingConfirmationCount: 0,
          openAuditCount: 0,
          promptCount: 0,
          weekStartsOn: '',
        },
        loading: false,
        error: '',
        revision: 0,
      }}
    />,
  );
  const wikiCount = () => host.querySelectorAll('.wiki-hub-stats-bar strong')[1]?.textContent;
  const tick = (ms: number) => act(async () => t.mock.timers.tick(ms));
  const visibility = (value: boolean) =>
    act(async () => {
      hidden = value;
      document.dispatchEvent(new window.Event('visibilitychange'));
    });
  assert.equal(wikiCount(), '3', '加载时沿用顶层统计');
  await tick(0);
  assert.equal(wikiCount(), '2', '成功读取后采用分类计数');
  assert.equal(calls.pipeline, 1);
  assert.equal(onChanged.mock.callCount(), 0);
  await visibility(true);
  running = false;
  await tick(61_000);
  assert.equal(calls.pipeline, 1);
  assert.equal(onChanged.mock.callCount(), 0);
  await visibility(false);
  await tick(0);

  assert.equal(wikiCount(), '4');
  assert.deepEqual(
    [...host.querySelectorAll('.wiki-hub-topic-count')].map((element) => element.textContent),
    ['2 页', '2 页'],
  );
  assert.equal(onChanged.mock.callCount(), 1);
  assert.equal(calls.summaries, 2);
  assert.equal(calls.maintenance, 2);
  const pipelineReads = calls.pipeline;
  await tick(12_000);
  assert.equal(calls.pipeline, pipelineReads, '所有处理结束后停止轮询');
  assert.equal(onChanged.mock.callCount(), 1);
});

test('WK04 R2-01 App 异步更新顶层统计后，各摘要只读取一次', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const previousState = window.history.state;
  window.history.replaceState({ appPage: 'wiki' }, '');
  t.after(() => window.history.replaceState(previousState, ''));
  const raw = makeRawSummary(1);
  const requests: string[] = [];
  const summaries = [
    '/api/stats',
    '/api/wiki?summary=true',
    '/api/wiki/auto-maintenance/recent?limit=6',
    '/api/wiki/auto-maintenance/deferred',
    '/api/knowledge/answers?limit=5',
  ];
  let running = true;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const path = String(input);
    requests.push(path);
    switch (path) {
      case '/api/raw?summary=true':
        return json({ items: [raw] });
      case '/api/stats':
        if (!running) await new Promise<void>((resolve) => setTimeout(resolve, 250));
        return json({
          rawCount: 1,
          wikiCount: running ? 3 : 4,
          thisWeekNewCount: 1,
          pendingConfirmationCount: 0,
          openAuditCount: 0,
          promptCount: 0,
          weekStartsOn: '',
        });
      case '/api/wiki?summary=true':
        return json({ items: [], categoryCounts: running ? { channel: 3 } : { channel: 3, supply: 1 } });
      case '/api/wiki-learning-map':
        return json(emptyLearningMap);
      case '/api/wiki/schema':
        return json(sampleSchema);
      case '/api/raw/pipeline':
        return json({ items: [makePipeline(raw.id, { wikiMaintenanceStatus: running ? 'running' : 'idle' })] });
      default:
        return json({ items: [] });
    }
  });
  const host = await mount(t, <App />);
  const tick = (ms: number) => act(async () => t.mock.timers.tick(ms));
  const readCount = (path: string) => requests.filter((request) => request === path).length;
  const wikiCount = () => host.querySelectorAll('.wiki-hub-stats-bar strong')[1]?.textContent;
  await tick(0);
  assert.equal(wikiCount(), '3');
  assert.equal(readCount('/api/raw/pipeline'), 1);
  const before = summaries.map(readCount);
  assert.ok(before.every((count) => count > 0));
  const increments = () => summaries.map((path, index) => readCount(path) - before[index]);

  running = false;
  await tick(4000);
  await tick(249);
  assert.deepEqual(increments(), [1, 0, 0, 0, 0], '等待顶层请求时不发起本地摘要读取');
  await tick(1);
  await tick(0);
  assert.deepEqual(increments(), [1, 1, 1, 1, 1]);
  assert.equal(wikiCount(), '4');
  const settledPipelineReads = readCount('/api/raw/pipeline');
  await tick(12_000);
  assert.deepEqual(increments(), [1, 1, 1, 1, 1]);
  assert.equal(readCount('/api/raw/pipeline'), settledPipelineReads);
});

async function mountWithDelayedModel(t: TestContext, initialTier: LlmAvailability['heavy'] = { available: true }) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const delayed = new Promise<void>((resolve) => setTimeout(resolve, 1200));
  let tier = initialTier;
  const asked: string[] = [];
  const operations: string[] = [];
  const raw = { ...makeRawSummary(7), body: '用于离线测试的网页正文。', bodySha256: sha('a') };
  let answer: KnowledgeAnswer | null = null;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path === '/api/llm/availability') {
      await delayed;
      return json({
        primary: { configuration: 'unconfigured' },
        backup: { configuration: 'unconfigured' },
        heavy: tier,
        light: tier,
      } satisfies LlmAvailability);
    }
    if (path === '/api/raw/import' && init?.method === 'POST') {
      operations.push('import');
      return json({ kind: 'url', raw }, 201);
    }
    if (path === `/api/raw/${raw.id}/index-status`) {
      operations.push('index');
      return json(makePipeline(raw.id).indexStatus);
    }
    if (path === '/api/knowledge/answers' && init?.method === 'POST') {
      const { requestId, question } = JSON.parse(String(init.body)) as { requestId: string; question: string };
      asked.push(question);
      operations.push('ask');
      answer = {
        version: 1,
        id: requestId,
        revision: 1,
        question,
        status: 'completed',
        stage: 'completed',
        createdAt: now,
        updatedAt: now,
        provider: { name: 'local-stub', model: 'stub' },
        attempts: 1,
        candidateWikiIds: [],
        readWiki: [],
        readRaw: [],
        rawSnapshots: [],
        usedWikiIds: [],
        usedRawIds: [],
        independentRawIds: [],
        manualWikiIds: [],
        sections: [],
        citations: [],
        saves: [],
      };
      return json(answer);
    }
    if (path.startsWith('/api/knowledge/answers/')) return json(answer);
    if (path === '/api/wiki-learning-map') return json(emptyLearningMap);
    if (path === '/api/wiki?summary=true') return json({ items: [], categoryCounts: {} });
    return json({ items: [], latestSuccessfulId: null });
  });
  const host = await mount(
    t,
    <StrictMode>
      <LlmAvailabilityProvider>
        <WikiPage onOpenRaw={noop} onChanged={noop} />
      </LlmAvailabilityProvider>
    </StrictMode>,
  );
  return {
    host,
    asked,
    operations,
    tick: (ms: number) => act(async () => t.mock.timers.tick(ms)),
    questionInput: () => host.querySelector<HTMLTextAreaElement>('textarea[aria-label="知识库问题"]')!,
    enableModel: () =>
      act(async () => {
        tier = { available: true };
        window.dispatchEvent(new window.Event('focus'));
      }),
  };
}

async function sendOverviewQuestion(host: HTMLElement, question: string) {
  await act(async () => setTextValue(host.querySelector<HTMLTextAreaElement>('#wiki-hub-textarea')!, question));
  await act(async () => buttonByText(host, '发送提问').click());
}

test('WK04-A03 普通提问等待首次模型读取，StrictMode 只提交一次', async (t) => {
  const { host, asked, operations, tick, questionInput } = await mountWithDelayedModel(t);
  const question = '分销渠道有哪些补货方式？';
  await sendOverviewQuestion(host, question);

  assert.equal(questionInput().value, question);
  await tick(1199);
  assert.deepEqual(asked, []);
  await tick(1);
  await flush();
  assert.deepEqual(asked, [question]);
  assert.deepEqual(operations, ['ask']);
});

test('WK04-A03 导入并提问先确认本地索引，再等模型可用且只提交一次', async (t) => {
  const { host, asked, operations, tick, questionInput } = await mountWithDelayedModel(t);
  const question = '这篇资料讲了哪些渠道变化？';
  await act(async () =>
    setTextValue(host.querySelector<HTMLTextAreaElement>('#wiki-hub-textarea')!, 'https://fixture.test/channel'),
  );
  await act(async () => buttonByText(host, '导入并提问').click());
  await act(async () => setTextValue(host.querySelector<HTMLInputElement>('#wiki-hub-url-question')!, question));
  await act(async () => buttonByText(host, '导入并提问').click());
  await flush();

  assert.equal(questionInput().value, question);
  await tick(1199);
  assert.deepEqual(operations, ['import', 'index']);
  assert.deepEqual(asked, []);
  await tick(1);
  await flush();
  assert.deepEqual(asked, [question]);
  assert.deepEqual(operations, ['import', 'index', 'ask']);
});

test('WK04-A07 离开或编辑取消延迟提交，模型不可用时保留问题', async (t) => {
  const question = '渠道库存如何核对？';
  await t.test('离开问答页后，模型可用并返回也不补发', async (scenario) => {
    const { host, asked, tick, questionInput } = await mountWithDelayedModel(scenario);
    await sendOverviewQuestion(host, question);
    assert.equal(questionInput().value, question);
    await act(async () => host.querySelector<HTMLButtonElement>('#wiki-tab-hub')!.click());
    await tick(1200);
    await act(async () => host.querySelector<HTMLButtonElement>('#wiki-tab-ask')!.click());
    assert.deepEqual(asked, []);
  });
  await t.test('手动编辑后保留编辑内容，模型可用也不自动提交', async (scenario) => {
    const { host, asked, tick, questionInput } = await mountWithDelayedModel(scenario);
    await sendOverviewQuestion(host, question);
    await act(async () => setTextValue(questionInput(), '我手动修改的问题'));
    await tick(1200);
    assert.equal(questionInput().value, '我手动修改的问题');
    assert.deepEqual(asked, []);
  });
  await t.test('明确不可用时保留文本和提示，恢复后等待手动提交', async (scenario) => {
    const { host, asked, tick, questionInput, enableModel } = await mountWithDelayedModel(scenario, {
      available: false,
      reason: 'disabled',
    });
    await sendOverviewQuestion(host, question);
    await tick(1200);
    assert.equal(questionInput().value, question);
    assert.match(
      host.querySelector('#wiki-view-ask [role="status"]')?.textContent ?? '',
      /模型已在本机配置中关闭.*手动提交/,
    );
    assert.deepEqual(asked, []);
    await enableModel();
    assert.equal(questionInput().value, question);
    assert.equal(buttonByText(host.querySelector('#wiki-view-ask')!, '提问').disabled, false);
    assert.deepEqual(asked, []);
  });
});

test('WK04 R2-02 无 reason 的不可用状态保留问题，恢复可用也不补发', async (t) => {
  const { host, asked, tick, questionInput, enableModel } = await mountWithDelayedModel(t, { available: false });
  const question = '渠道库存如何核对？';
  await sendOverviewQuestion(host, question);
  await tick(1199);
  assert.equal(questionInput().value, question);
  assert.deepEqual(asked, []);

  await tick(1);
  assert.equal(questionInput().value, question);
  const askView = host.querySelector('#wiki-view-ask')!;
  assert.equal(buttonByText(askView, '提问').disabled, true);
  assert.match(askView.querySelector('[role="status"]')?.textContent ?? '', /当前模型连接不可用.*手动提交/);
  assert.deepEqual(asked, []);

  await enableModel();
  assert.equal(questionInput().value, question);
  assert.equal(buttonByText(askView, '提问').disabled, false);
  assert.deepEqual(asked, []);
});
