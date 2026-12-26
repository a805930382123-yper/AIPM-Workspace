import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import type { Raw } from '../app/api';
import type {
  AutoWikiMode,
  RawNote,
  RawPipelineStatus,
  WikiAutoPolicyView,
  WikiMaintenanceOutcome,
} from '../app/api/wiki';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
const { window } = dom;
for (const [name, value] of Object.entries({
  window,
  document: window.document,
  history: window.history,
  location: window.location,
  navigator: window.navigator,
  HTMLElement: window.HTMLElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLTextAreaElement: window.HTMLTextAreaElement,
  CustomEvent: window.CustomEvent,
  Event: window.Event,
  MouseEvent: window.MouseEvent,
  KeyboardEvent: window.KeyboardEvent,
  Node: window.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
window.HTMLElement.prototype.scrollIntoView = () => {};

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { SettingsPage } = await import('../app/pages/SettingsPage.tsx');
const { HomePage } = await import('../app/pages/HomePage.tsx');
const { RawPage } = await import('../app/pages/RawPage.tsx');
const { RawDetail } = await import('../app/pages/raw/RawDetail.tsx');
const { LlmAvailabilityProvider } = await import('../app/hooks/llmAvailability.tsx');

const uuid = (n: number) => '40000000-0000-4000-8000-' + String(n).padStart(12, '0');
const sha = (char: string) => char.repeat(64);
const now = '2026-12-24T08:00:00.000Z';
const noop = () => {};
const asyncNoop = async () => {};
const json = (value: unknown, status = 200) => Response.json(value, { status });
const errJson = (code: string, message: string, status: number, details?: unknown) =>
  json({ error: { code, message, ...(details === undefined ? {} : { details }) } }, status);
const text = () => document.body.textContent ?? '';

const modes = {
  auto_wiki: '索引新资料、生成来源笔记，并自动维护合规的 Wiki 主题页。',
  note_only: '索引新资料并生成来源笔记。',
  local_only: '新资料仅在本机归档和索引。',
};
const disclosureSummary =
  '全自动维护会向已配置的模型发送合规新资料的来源笔记及相关 Wiki 上下文。可能新建、融合或补充 Wiki 来源。人工修改的内容受保护，可在最近维护中撤回符合条件的一次写入。';

const makePolicy = (
  mode: AutoWikiMode,
  revision: number,
  acknowledgedAt: string | null,
  writeToken: string,
): WikiAutoPolicyView => ({
  policy: {
    policyVersion: 1,
    mode,
    acknowledgedAt,
    disclosureSummary,
    updatedAt: now,
    revision,
  },
  firstEnableRequired: acknowledgedAt === null,
  modes,
  writeToken,
});

const makeOutcome = (overrides: Partial<WikiMaintenanceOutcome> = {}): WikiMaintenanceOutcome => ({
  operationId: uuid(101),
  authorizationMode: 'auto_approved',
  policyVersion: 1,
  rawId: uuid(1),
  rawTitle: '经销商周报资料',
  status: 'ready',
  actions: [
    {
      changeId: 'c1',
      action: 'create',
      targetWikiId: uuid(201),
      baseRevision: null,
      targetRevision: 1,
      blockIds: ['blk-1'],
      status: 'applied',
      evidence: [{ source: 'raw', quote: '按周补货。', start: 0, end: 5 }],
    },
  ],
  action: 'create',
  targetWikiId: uuid(201),
  targetRevision: 1,
  blockIds: ['blk-1'],
  sourceRawIds: [uuid(1)],
  targetPages: [{ id: uuid(201), title: '经销商主题页', revision: 1 }],
  summary: '已维护 1 页，暂缓 0 项。',
  rollbackAvailable: true,
  rolledBackAt: null,
  createdAt: now,
  completedAt: now,
  ...overrides,
});

const makeRaw = (overrides: Partial<Raw> = {}): Raw => ({
  id: uuid(1),
  title: '经销商周报资料',
  sourceType: 'report',
  sourceName: '市场部',
  author: '',
  publishedAt: '2026-12-20',
  importedAt: now,
  url: '',
  tags: [],
  body: '按周补货。',
  bodySha256: sha('a'),
  bodyRevision: 0,
  status: 'unprocessed',
  ...overrides,
});

const makeStatus = (rawId: string, overrides: Partial<RawPipelineStatus> = {}): RawPipelineStatus => ({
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
    chunkCount: 1,
    vectorChunkCount: 0,
    unlocatedPages: [],
    updatedAt: now,
  },
  noteStatus: 'ready',
  wikiMaintenanceStatus: 'disabled_mode',
  availableActions: [],
  updatedAt: now,
  ...overrides,
});

const makeNote = (rawId: string): RawNote => ({
  contractVersion: 1,
  id: rawId,
  rawId,
  bodySha256: sha('a'),
  bodyRevision: 0,
  strategy: 'standard',
  stale: false,
  facts: [{ id: 's0-f1', source: 'raw', text: '按周补货。', quote: '按周补货。', start: 0, end: 5 }],
  organizedSections: [{ title: '补货', text: '按周补货。', factIds: ['s0-f1'] }],
  inferences: [],
  openQuestions: [],
  candidates: [
    {
      title: '经销商补货',
      type: 'concept',
      category: 'channel',
      summary: '按周补货',
      factIds: ['s0-f1'],
      scope: { scopeType: 'industry', confirmed: true },
    },
  ],
  segments: [{ segmentIndex: 0, fingerprint: sha('b'), globalStart: 0, globalEnd: 5 }],
  coverage: { totalSegments: 1, completedSegments: [0], failedSegments: [], missingRanges: [] },
  updatedAt: now,
});

const baseLlmConfig = {
  provider: 'openai-compatible',
  baseUrlHost: null,
  baseUrl: '',
  model: null,
  keyConfigured: false,
  keyMask: '••••••••••••',
  configured: false,
  source: 'none',
  missing: ['FMCG_LLM_BASE_URL'],
  configFile: '.env.local',
  envNames: { baseUrl: 'FMCG_LLM_BASE_URL', model: 'FMCG_LLM_MODEL', apiKey: 'FMCG_LLM_API_KEY' },
  revision: 'r1',
  writeToken: 'cfg-token',
  environmentLocked: false,
};

const emptyStats = {
  rawCount: 1,
  wikiCount: 1,
  thisWeekNewCount: 1,
  pendingConfirmationCount: 0,
  openAuditCount: 0,
  promptCount: 0,
  weekStartsOn: '',
};

const emptyToday = {
  dateKey: '2026-12-24',
  currentWeek: '2026-W52',
  sources: {
    actions: { status: 'ok' },
    'weekly-plan': { status: 'ok' },
    'work-items': { status: 'ok' },
    reminders: { status: 'ok' },
    verifications: { status: 'ok' },
  },
  buckets: {
    'weekly-plan': [],
    'work-items': [],
    verifications: [],
    actions: {
      items: [],
      sources: {
        draft: { status: 'ok' },
        'raw-task': { status: 'ok' },
        workflow: { status: 'ok' },
        audit: { status: 'ok' },
      },
    },
  },
};

async function until(check: () => unknown, label: string) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await act(async () => delay(15));
  }
  assert.fail(label);
}

function button(label: string) {
  const node = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label);
  assert(node, `button not found: ${label}`);
  return node;
}

const click = (node: HTMLElement | string) =>
  act(async () => {
    const target = typeof node === 'string' ? button(node) : node;
    target.focus();
    target.click();
    await delay(0);
  });

async function mount(t: TestContext, content: React.ReactNode) {
  document.body.innerHTML = '<div id="root"></div>';
  const root = createRoot(document.querySelector('#root')!);
  await act(async () => root.render(content));
  t.after(async () => act(async () => root.unmount()));
  return root;
}

test.after(() => dom.window.close());

test('SettingsPage enforces first-enable disclosure confirmation, mode switching, and 409/403 refresh', async (t) => {
  let current = makePolicy('note_only', 0, null, 'tok-v1');
  let nextError: Response | null = null;
  const posts: Array<{ body: Record<string, unknown>; token: string | null }> = [];
  let policyGetCount = 0;

  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (url === '/api/llm/config') return json(baseLlmConfig);
    if (url === '/api/llm/availability') return json({});
    if (url === '/api/demo') return json({ version: 1, imported: false, items: [], exampleTask: null });
    if (url === '/api/wiki/auto-maintenance/policy' && method === 'GET') {
      policyGetCount++;
      return json(current);
    }
    if (url === '/api/wiki/auto-maintenance/policy' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      posts.push({ body, token: new Headers(init?.headers).get('x-fmcg-wiki-auto-token') });
      if (nextError) {
        const res = nextError;
        nextError = null;
        return res;
      }
      current = makePolicy(
        body.mode as AutoWikiMode,
        current.policy.revision + 1,
        body.mode === 'auto_wiki' ? (current.policy.acknowledgedAt ?? now) : current.policy.acknowledgedAt,
        `tok-v${current.policy.revision + 2}`,
      );
      return json(current);
    }
    return errJson('NOT_FOUND', 'not mocked', 404);
  });

  await mount(t, <SettingsPage />);
  await until(() => text().includes('Wiki 自动维护策略') && text().includes(modes.note_only), 'policy card loaded');
  assert.ok(text().includes('尚未完成首次启用确认'));

  // Select auto_wiki before checking disclosure box -> save button must remain disabled
  const autoRadio = document.querySelector<HTMLInputElement>('input[name="wiki-auto-mode"][value="auto_wiki"]')!;
  await click(autoRadio);
  assert.ok(text().includes(disclosureSummary));
  assert.equal(button('保存策略').disabled, true, 'must block auto_wiki submit without acknowledgement');
  assert.equal(posts.length, 0);

  // Check acknowledgement box -> submit succeeds
  const ackCheckbox = document.querySelector<HTMLInputElement>('.wiki-auto-ack-checkbox input[type="checkbox"]')!;
  await click(ackCheckbox);
  assert.equal(button('保存策略').disabled, false);
  await click('保存策略');
  await until(() => text().includes('已切换处理模式为「全自动维护 Wiki」'), 'auto_wiki saved');
  assert.deepEqual(posts[0], {
    body: { mode: 'auto_wiki', revision: 0, acknowledge: true },
    token: 'tok-v1',
  });

  // Subsequent free switch to local_only does not require disclosure box
  const localRadio = document.querySelector<HTMLInputElement>('input[name="wiki-auto-mode"][value="local_only"]')!;
  await click(localRadio);
  assert.equal(document.querySelector('.wiki-auto-disclosure'), null);
  await click('保存策略');
  await until(() => text().includes('已切换处理模式为「仅本地归档」'), 'local_only saved');
  assert.deepEqual(posts[1], {
    body: { mode: 'local_only', revision: 1 },
    token: 'tok-v2',
  });

  // 409 REVISION_CONFLICT triggers alert and refreshes policy + token
  const getsBeforeConflict = policyGetCount;
  const noteRadio = document.querySelector<HTMLInputElement>('input[name="wiki-auto-mode"][value="note_only"]')!;
  await click(noteRadio);
  current = makePolicy('auto_wiki', 5, now, 'tok-fresh-5');
  nextError = errJson('REVISION_CONFLICT', '设置已变化', 409, { currentRevision: 5 });
  await click('保存策略');
  await until(
    () => text().includes('已自动刷新最新策略与令牌') && policyGetCount > getsBeforeConflict,
    '409 refreshed policy',
  );

  // 403 WIKI_AUTO_TOKEN_INVALID triggers alert and refreshes policy + token
  const getsBeforeTokenErr = policyGetCount;
  const localRadio2 = document.querySelector<HTMLInputElement>('input[name="wiki-auto-mode"][value="local_only"]')!;
  await click(localRadio2);
  current = makePolicy('auto_wiki', 5, now, 'tok-fresh-6');
  nextError = errJson('WIKI_AUTO_TOKEN_INVALID', '令牌无效', 403);
  await click('保存策略');
  await until(
    () => text().includes('安全令牌已过期，已自动刷新最新策略与令牌') && policyGetCount > getsBeforeTokenErr,
    '403 refreshed policy',
  );
});

test('HomePage renders recent auto-maintenance, deferred anomalies separately from drafts, rollback and 409 conflict', async (t) => {
  let policy = makePolicy('note_only', 0, null, 'home-tok-1');
  let recent: WikiMaintenanceOutcome[] = [makeOutcome()];
  let deferred: WikiMaintenanceOutcome[] = [
    makeOutcome({
      operationId: uuid(102),
      rawId: uuid(2),
      rawTitle: '冲突保护资料',
      status: 'partial',
      action: 'deferred',
      rollbackAvailable: false,
      summary: '已维护 0 页，暂缓 2 项。',
      conflictReason: '检测到人工编辑块，已暂停覆写。',
      actions: [
        {
          changeId: 'd1',
          action: 'deferred',
          targetWikiId: uuid(202),
          baseRevision: 2,
          blockIds: ['blk-2'],
          status: 'deferred',
          deferredReason: 'human_content_protected',
          suggestion: '请人工核对口径差异。',
          evidence: [],
        },
        {
          changeId: 'd2',
          action: 'deferred',
          targetWikiId: null,
          baseRevision: null,
          blockIds: [],
          status: 'deferred',
          deferredReason: 'dependency_deferred',
          suggestion: '等待前置项处理。',
          evidence: [],
        },
      ],
    }),
  ];
  let rollbackConflict = false;
  const openedRaws: string[] = [];
  const openedWikis: string[] = [];
  let settingsOpened = 0;

  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (url === '/api/home/today') return json(emptyToday);
    if (url === '/api/wiki?summary=true&limit=4') return json({ items: [] });
    if (url === '/api/wiki/auto-maintenance/policy') return json(policy);
    if (url.startsWith('/api/wiki/auto-maintenance/recent')) return json({ items: recent });
    if (url === '/api/wiki/auto-maintenance/deferred') return json({ items: deferred });
    if (url === `/api/wiki/auto-maintenance/${uuid(101)}/rollback` && method === 'POST') {
      assert.equal(new Headers(init?.headers).get('x-fmcg-wiki-auto-token'), 'home-tok-1');
      if (rollbackConflict) {
        return errJson('ROLLBACK_CONFLICT', '页面已被人工修改', 409, {
          pages: [{ id: uuid(201), title: '经销商主题页' }],
        });
      }
      const rolled = makeOutcome({ status: 'rolled_back', rollbackAvailable: false, rolledBackAt: now });
      recent = [rolled];
      deferred = [];
      return json(rolled);
    }
    return errJson('NOT_FOUND', 'not mocked', 404);
  });

  await mount(
    t,
    <HomePage
      stats={emptyStats}
      items={[]}
      onOpenRaw={(id) => id && openedRaws.push(id)}
      onOpenWiki={(id) => id && openedWikis.push(id)}
      onOpenPrompt={noop}
      onOpenSettings={() => settingsOpened++}
      onImport={noop}
      onCreateWiki={noop}
      onCreatePrompt={noop}
      onGeneratePrompt={noop}
      onLint={noop}
    />,
  );

  await until(
    () => text().includes('Wiki 自动维护动态') && text().includes('经销商主题页'),
    'auto wiki section loaded',
  );
  // Normal auto maintenance does not enter today draft count
  assert.ok(text().includes('待审草稿 0'));
  // First-enable guide button works
  await click('前往设置启用');
  assert.equal(settingsOpened, 1);

  // Deferred section is visible and separated from old drafts
  assert.ok(text().includes('暂缓与待处理异常'));
  assert.ok(text().includes('与历史人工待审草稿分开显示'));
  assert.ok(text().includes('人工内容受保护'));
  assert.ok(text().includes('依赖项暂缓'));
  assert.ok(text().includes('请人工核对口径差异。'));
  assert.ok(text().includes('检测到人工编辑块，已暂停覆写。'));

  // Raw and Wiki links navigate properly
  await click('经销商周报资料');
  await click('经销商主题页');
  assert.deepEqual(openedRaws, [uuid(1)]);
  assert.deepEqual(openedWikis, [uuid(201)]);

  // 409 ROLLBACK_CONFLICT surfaces modified page name cleanly
  rollbackConflict = true;
  await click('撤回本次自动写入');
  await until(
    () => text().includes('无法撤回：以下页面已被人工修改，已保护人工内容未被覆盖：经销商主题页'),
    'rollback conflict alert shown',
  );

  // Successful rollback updates card to rolled_back and hides rollback button + empty deferred section disappears
  rollbackConflict = false;
  await click('撤回本次自动写入');
  await until(
    () => text().includes('已撤回「经销商周报资料」的本次自动写入。') && !text().includes('暂缓与待处理异常'),
    'rollback succeeded and deferred cleared',
  );
  assert.equal(text().includes('撤回本次自动写入'), false);
  assert.ok(text().includes('已撤回'));
});

test('RawDetail shows real wiki maintenance, retries, rolls back with conflict check, polls while running, and isolates meetingOnly', async (t) => {
  const raw = makeRaw({ id: uuid(11), title: '维护联动资料' });
  const openedWikis: string[] = [];
  let retryCalls = 0;
  let rollbackMode: 'ok' | 'conflict' = 'conflict';
  let statusPhase: 'failed' | 'ready' | 'rolled_back' = 'failed';
  let meetingCalls = 0;

  const currentOutcome = (status: RawPipelineStatus['wikiMaintenanceStatus']) =>
    makeOutcome({
      operationId: uuid(301),
      rawId: raw.id,
      rawTitle: raw.title,
      status,
      rollbackAvailable: status === 'ready',
      rolledBackAt: status === 'rolled_back' ? now : null,
      conflictReason: status === 'failed' ? '模型响应中断，可重试。' : undefined,
      actions: [
        {
          changeId: 'p1',
          action: 'deferred',
          targetWikiId: uuid(205),
          baseRevision: 1,
          blockIds: ['b5'],
          status: 'deferred',
          deferredReason: 'scope_or_definition_uncertain',
          suggestion: '请确认适用客户范围。',
          evidence: [],
        },
      ],
      targetPages: [{ id: uuid(205), title: '动销率口径页', revision: 2 }],
    });

  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (url === '/api/llm/availability') return json({ heavy: { available: true } });
    if (url === '/api/knowledge-workflows') return json({ items: [] });
    if (url === `/api/raw/${uuid(99)}/note` || url === `/api/raw/${uuid(99)}/pipeline`) {
      meetingCalls++;
      return errJson('FORBIDDEN', 'meeting blocked', 403);
    }
    if (url === '/api/raw/pipeline') {
      return json({
        items: [
          makeStatus(raw.id, {
            wikiMaintenanceStatus: statusPhase,
            wikiMaintenanceOutcome: currentOutcome(statusPhase),
            availableActions: statusPhase === 'failed' ? ['retry_wiki_maintenance'] : [],
          }),
        ],
      });
    }
    if (url === `/api/raw/${raw.id}`) return json(raw);
    if (url === `/api/raw/${raw.id}/note`) {
      return json({
        note: makeNote(raw.id),
        status: makeStatus(raw.id, {
          wikiMaintenanceStatus: statusPhase,
          wikiMaintenanceOutcome: currentOutcome(statusPhase),
          availableActions: statusPhase === 'failed' ? ['retry_wiki_maintenance'] : [],
          updatedAt: `2026-12-24T08:00:0${retryCalls}.000Z`,
        }),
      });
    }
    if (url === `/api/raw/${raw.id}/pipeline/retry` && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { stage?: string };
      assert.equal(body.stage, 'wiki_maintenance');
      retryCalls++;
      statusPhase = 'ready';
      return json(
        makeStatus(raw.id, {
          wikiMaintenanceStatus: 'ready',
          wikiMaintenanceOutcome: currentOutcome('ready'),
          availableActions: [],
          updatedAt: `2026-12-24T08:00:0${retryCalls}.000Z`,
        }),
        202,
      );
    }
    if (url === '/api/wiki/auto-maintenance/policy') {
      return json(makePolicy('auto_wiki', 2, now, 'raw-tok-fresh'));
    }
    if (url === `/api/wiki/auto-maintenance/${uuid(301)}/rollback` && method === 'POST') {
      assert.equal(new Headers(init?.headers).get('x-fmcg-wiki-auto-token'), 'raw-tok-fresh');
      if (rollbackMode === 'conflict') {
        return errJson('ROLLBACK_CONFLICT', '人工修改冲突', 409, {
          pages: [{ id: uuid(205), title: '动销率口径页' }],
        });
      }
      statusPhase = 'rolled_back';
      return json(currentOutcome('rolled_back'));
    }
    return errJson('NOT_FOUND', 'not mocked', 404);
  });

  await mount(
    t,
    <LlmAvailabilityProvider>
      <RawPage
        items={[raw]}
        selectedId={raw.id}
        onSelected={noop}
        onOpenImport={noop}
        onCommitted={asyncNoop}
        openImport={false}
        onCloseImport={noop}
        onDeleted={asyncNoop}
        processing={{}}
        job={null}
        onJobStarted={noop}
        onOpenDraft={noop}
        onOpenWiki={(id) => openedWikis.push(id)}
        onRefresh={asyncNoop}
      />
    </LlmAvailabilityProvider>,
  );

  await until(
    () => text().includes('维护失败') && text().includes('模型响应中断，可重试。') && text().includes('重试 Wiki 维护'),
    'failed wiki maintenance rendered',
  );
  assert.ok(text().includes('归属或口径待核'));
  assert.ok(text().includes('请确认适用客户范围。'));

  // Target Wiki link works via RawPage -> RawDetail
  await click('动销率口径页（v2）');
  assert.deepEqual(openedWikis, [uuid(205)]);

  // Retry wiki maintenance updates left list badge and shows rollback button
  await click('重试 Wiki 维护');
  await until(
    () =>
      retryCalls === 1 &&
      text().includes('已自动维护') &&
      text().includes('Wiki已维护') &&
      text().includes('撤回本次自动写入'),
    'retry updated status and list badge',
  );

  // Switch to AI note tab and confirm WK03 placeholder is gone
  await click(document.querySelector<HTMLButtonElement>('#raw-view-tab-note')!);
  await until(() => text().includes('已自动维护正式 Wiki'), 'updated section 6 label');
  assert.equal(text().includes('将在 WK03 自动维护阶段接入 Wiki'), false);

  // Rollback 409 conflict displays protected page name
  await click('撤回本次自动写入');
  await until(
    () => text().includes('无法撤回：以下页面已被人工修改，已保护人工内容未被覆盖：动销率口径页'),
    'detail rollback conflict shown',
  );

  // Rollback succeeds
  rollbackMode = 'ok';
  await click('撤回本次自动写入');
  await until(() => text().includes('已撤回本次自动写入。') && text().includes('Wiki已撤回'), 'detail rollback ok');

  // meetingOnly raw makes zero requests
  const meetingRaw = makeRaw({
    id: uuid(99),
    title: '本机会议纪要',
    origin: {
      meeting_id: 'm1',
      import_id: 'i1',
      original_sha256: sha('m'),
      processing_policy: 'meeting_local_only',
    } as Raw['origin'],
  });
  await mount(
    t,
    <LlmAvailabilityProvider>
      <RawDetail
        initialTranslation={null}
        item={meetingRaw}
        job={null}
        busy={false}
        error=""
        onStorageReconciled={noop}
        onStartAi={noop}
        onReimport={noop}
        onDelete={noop}
        onOpenDraft={noop}
        onOpenWiki={noop}
        onBodySaved={noop}
      />
    </LlmAvailabilityProvider>,
  );
  await delay(30);
  assert.equal(meetingCalls, 0);
  assert.equal(text().includes('Wiki 自动维护'), false);
});

test('RawDetail polls while wikiMaintenanceStatus is queued/running, pauses when hidden, and stops at ready', async (t) => {
  const raw = makeRaw({ id: uuid(51), title: '轮询资料' });
  let hidden = false;
  const origVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (hidden ? 'hidden' : 'visible'),
  });
  t.after(() => {
    if (origVisibility) Object.defineProperty(document, 'visibilityState', origVisibility);
  });

  let polls = 0;
  let wikiState: RawPipelineStatus['wikiMaintenanceStatus'] = 'running';
  t.mock.method(globalThis, 'fetch', async (input: unknown) => {
    const url = String(input);
    if (url === '/api/llm/availability') return json({});
    if (url === `/api/raw/${raw.id}/note`) {
      polls++;
      return json({
        note: makeNote(raw.id),
        status: makeStatus(raw.id, { noteStatus: 'ready', wikiMaintenanceStatus: wikiState }),
      });
    }
    return errJson('NOT_FOUND', 'not mocked', 404);
  });

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const flush = () =>
    act(async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
  const advance = async (ms: number) => {
    await act(async () => {
      t.mock.timers.tick(ms);
    });
    await flush();
  };

  await mount(
    t,
    <LlmAvailabilityProvider>
      <RawDetail
        initialTranslation={null}
        item={raw}
        job={null}
        busy={false}
        error=""
        onStorageReconciled={noop}
        onStartAi={noop}
        onReimport={noop}
        onDelete={noop}
        onOpenDraft={noop}
        onBodySaved={noop}
      />
    </LlmAvailabilityProvider>,
  );
  await flush();
  assert.equal(polls, 1);

  await advance(1500);
  assert.equal(polls, 2, 'polls again while wikiMaintenanceStatus is running');

  hidden = true;
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await advance(6000);
  assert.equal(polls, 2, 'pauses when hidden');

  wikiState = 'ready';
  hidden = false;
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await flush();
  assert.equal(polls, 3, 'resumes immediately on visible');

  await advance(6000);
  assert.equal(polls, 3, 'stops once wikiMaintenanceStatus reaches ready');
});
