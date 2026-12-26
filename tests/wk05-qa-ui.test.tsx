import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import type {
  KnowledgeConversation,
  KnowledgeConversationDetail,
  KnowledgeConversationSummary,
  SaveAnswerKnowledgePreview,
  SaveAnswerKnowledgeResult,
  ScopedKnowledgeAnswer,
} from '../app/api/llm';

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
  HTMLSelectElement: window.HTMLSelectElement,
  HTMLButtonElement: window.HTMLButtonElement,
  CustomEvent: window.CustomEvent,
  Event: window.Event,
  MouseEvent: window.MouseEvent,
  KeyboardEvent: window.KeyboardEvent,
  Node: window.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
}
window.HTMLElement.prototype.scrollIntoView = () => {};

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { WikiQuestionPanel } = await import('../app/components/WikiQuestionPanel.tsx');
const { LlmAvailabilityProvider } = await import('../app/hooks/llmAvailability.tsx');

const uuid = (n: number) => '60000000-0000-4000-8000-' + String(n).padStart(12, '0');
const sha = (ch: string) => ch.repeat(64);
const now = '2026-12-25T10:00:00.000Z';
const noop = () => {};
const json = (value: unknown, status = 200) => Response.json(value, { status });
const errJson = (code: string, message: string, status: number, details?: unknown) =>
  json({ error: { code, message, ...(details ? { details } : {}) } }, status);
const text = () => document.body.textContent ?? '';

async function until(check: () => unknown, label: string) {
  for (let i = 0; i < 120; i++) {
    if (check()) return;
    await act(async () => delay(15));
  }
  assert.fail(label);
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

function buttonByText(label: string, container: ParentNode = document) {
  const found = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    (btn) => btn.textContent?.trim() === label,
  );
  assert.ok(found, `Expected button "${label}"`);
  return found;
}

function convButtonByTitle(title: string) {
  const found = [...document.querySelectorAll<HTMLButtonElement>('.wk05-conv-select')].find(
    (btn) => btn.querySelector('.wk05-conv-title')?.textContent?.trim() === title,
  );
  assert.ok(found, `Expected conversation button "${title}"`);
  return found;
}

const click = (node: HTMLElement | string, container: ParentNode = document) =>
  act(async () => {
    const target = typeof node === 'string' ? buttonByText(node, container) : node;
    target.focus();
    target.click();
    await delay(0);
  });

async function mount(t: TestContext, content: React.ReactNode) {
  document.body.innerHTML = '<div id="root"></div>';
  const root = createRoot(document.querySelector('#root')!);
  await act(async () => root.render(content));
  t.after(async () => {
    await act(async () => root.unmount());
    window.sessionStorage.clear();
  });
  return root;
}

test.after(() => dom.window.close());

const makeAnswer = (
  id: string,
  question: string,
  overrides: Partial<ScopedKnowledgeAnswer> = {},
): ScopedKnowledgeAnswer => ({
  version: 1,
  id,
  revision: 2,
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
  rawSnapshots: [{ id: uuid(91), bodySha256: sha('a') }],
  sections: [{ id: 'sec-fact', kind: 'fact', text: '客户 A 每周二核对门店库存。', citationIds: ['raw-0'] }],
  citations: [
    {
      id: 'raw-0',
      kind: 'raw',
      recordId: uuid(91),
      title: '客户 A 库存纪要',
      bodySha256: sha('a'),
      start: 0,
      end: 13,
      quote: '客户 A 每周二核对门店库存。',
      rawIds: [uuid(91)],
      manualWikiIds: [],
    },
  ],
  usedWikiIds: [],
  usedRawIds: [uuid(91)],
  independentRawIds: [uuid(91)],
  supportingRawIds: [uuid(91)],
  authorizedRawIds: [uuid(91)],
  manualWikiIds: [],
  saves: [],
  mode: 'kb_first',
  scope: { preset: 'all' },
  kbZeroHit: false,
  ...overrides,
});

const makeConvSummary = (conv: KnowledgeConversation): KnowledgeConversationSummary => ({
  conversationId: conv.conversationId,
  title: conv.title,
  createdAt: conv.createdAt,
  updatedAt: conv.updatedAt,
  currentMode: conv.currentMode,
  currentScope: conv.currentScope,
  turnCount: conv.turns.length,
});

test('WK05-A01 & A02 & A03 & A11 default mode kb_first, conversation CRUD, multi-turn follow-up, session restore with 0 LLM calls and 0 wiki writes', async (t) => {
  window.sessionStorage.clear();
  const conv1Id = uuid(1);
  const conv2Id = uuid(2);
  const ans1Id = uuid(101);
  const ans2Id = uuid(102);

  const ans1 = makeAnswer(ans1Id, '客户 A 每周如何核对库存？', { conversationId: conv1Id, turnId: ans1Id });
  const ans2 = makeAnswer(ans2Id, '公司 DMS 如何覆盖这个步骤？', {
    conversationId: conv1Id,
    turnId: ans2Id,
    sections: [{ id: 'sec-2', kind: 'fact', text: 'DMS 每周二自动同步渠道库存。', citationIds: ['raw-0'] }],
  });

  const store = new Map<string, KnowledgeConversationDetail>([
    [
      conv1Id,
      {
        conversation: {
          version: 1,
          conversationId: conv1Id,
          title: '客户 A 库存复盘',
          createdAt: now,
          updatedAt: now,
          currentMode: 'kb_first',
          currentScope: { preset: 'all' },
          turns: [
            {
              turnId: ans1Id,
              requestId: ans1Id,
              mode: 'kb_first',
              scopeSnapshot: { preset: 'all' },
              permissionVerifiedAt: now,
              question: ans1.question,
              answerId: ans1Id,
              status: 'completed',
              answerPreview: '客户 A 每周二核对门店库存。',
              citationRefs: [],
              createdAt: now,
              updatedAt: now,
            },
          ],
        },
        answers: { [ans1Id]: ans1 },
        unavailableTurns: {},
      },
    ],
  ]);

  let askCalls: Array<{ conversationId?: string; mode?: string; scope?: unknown; question: string }> = [];
  let saveCalls = 0;

  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url === '/api/llm/availability') return json({ heavy: { available: true } });
    if (url === '/api/knowledge/answers/current') return json(null);
    if (url.startsWith('/api/knowledge/answers?')) return json({ items: [], latestSuccessfulId: null });
    if (url.includes('/save-knowledge/')) {
      saveCalls++;
      return errJson('UNEXPECTED', 'should not auto save', 500);
    }
    if (url === '/api/knowledge/conversations' && method === 'GET') {
      return json({ items: [...store.values()].map((d) => makeConvSummary(d.conversation)) });
    }
    if (url === '/api/knowledge/conversations' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}'));
      const created: KnowledgeConversation = {
        version: 1,
        conversationId: conv2Id,
        title: body.title ?? '新知识对话',
        createdAt: now,
        updatedAt: now,
        currentMode: body.currentMode ?? 'kb_first',
        currentScope: body.currentScope ?? { preset: 'all' },
        turns: [],
      };
      store.set(conv2Id, { conversation: created, answers: {}, unavailableTurns: {} });
      return json(created, 201);
    }
    const convMatch = url.match(/^\/api\/knowledge\/conversations\/([a-f0-9-]+)$/i);
    if (convMatch) {
      const id = convMatch[1];
      const existing = store.get(id);
      if (!existing) return errJson('CONVERSATION_MISSING', '找不到该知识对话。', 404);
      if (method === 'GET') return json(existing);
      if (method === 'PATCH') {
        const body = JSON.parse(String(init?.body ?? '{}'));
        existing.conversation = { ...existing.conversation, title: body.title ?? existing.conversation.title };
        return json(makeConvSummary(existing.conversation));
      }
      if (method === 'DELETE') {
        store.delete(id);
        return json({ conversationId: id, deleted: true });
      }
    }
    if (url === '/api/knowledge/answers' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}'));
      askCalls.push(body);
      const target = store.get(body.conversationId);
      if (target) {
        const nextAns = { ...ans2, question: body.question, mode: body.mode, scope: body.scope };
        target.conversation.turns.push({
          turnId: nextAns.id,
          requestId: body.requestId,
          mode: body.mode,
          scopeSnapshot: body.scope,
          permissionVerifiedAt: now,
          question: body.question,
          answerId: nextAns.id,
          status: 'completed',
          answerPreview: 'DMS 每周二自动同步渠道库存。',
          citationRefs: [],
          createdAt: now,
          updatedAt: now,
        });
        target.answers[nextAns.id] = nextAns;
        return json(nextAns);
      }
      return json(ans1);
    }
    return errJson('NOT_FOUND', url, 404);
  });

  // Restore active conversation from sessionStorage with 0 LLM calls
  window.sessionStorage.setItem('aipm.wk05.activeConversationId', conv1Id);
  await mount(
    t,
    <LlmAvailabilityProvider>
      <WikiQuestionPanel onOpenWiki={noop} onOpenRaw={noop} onOpenDraft={noop} />
    </LlmAvailabilityProvider>,
  );

  await until(() => text().includes('客户 A 每周二核对门店库存。'), 'restored turn rendered');
  assert.equal(askCalls.length, 0, 'Restoring conversation must trigger 0 LLM calls');

  // Default mode must be kb_first
  const kbFirstRadio = document.querySelector<HTMLButtonElement>('button[role="radio"][aria-checked="true"]');
  assert.equal(kbFirstRadio?.textContent?.trim(), '知识库优先');

  // Ask follow-up question in the active conversation
  const input = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="知识库问题"]')!;
  await act(async () => {
    setTextValue(input, '公司 DMS 如何覆盖这个步骤？');
  });
  await click('提问');
  await until(() => text().includes('DMS 每周二自动同步渠道库存。'), 'follow-up turn rendered');
  assert.equal(askCalls.length, 1);
  assert.equal(askCalls[0].conversationId, conv1Id);
  assert.equal(askCalls[0].mode, 'kb_first');
  assert.deepEqual(askCalls[0].scope, { preset: 'all' });
  assert.equal(saveCalls, 0, 'Ordinary multi-turn QA must not write Wiki');

  // Create new conversation
  await click(document.querySelector<HTMLButtonElement>('.wk05-new-conv-btn')!);
  await until(() => text().includes('已开启新对话'), 'new conversation empty state');
  assert.equal(window.sessionStorage.getItem('aipm.wk05.activeConversationId'), conv2Id);

  // Switch back to conv1
  await click(convButtonByTitle('客户 A 库存复盘'));
  await until(() => text().includes('客户 A 每周二核对门店库存。'), 'switched back to conv1');

  // Rename conv2
  const renameBtn = document.querySelector<HTMLButtonElement>('button[aria-label="重命名对话 新知识对话"]')!;
  await click(renameBtn);
  const renameInput = document.querySelector<HTMLInputElement>('input[aria-label="编辑对话标题"]')!;
  await act(async () => setTextValue(renameInput, 'DMS 专题讨论'));
  await click('保存名称');
  await until(() => text().includes('DMS 专题讨论'), 'renamed conversation shown');

  // Delete conv2 (2-step confirm)
  await click(document.querySelector<HTMLButtonElement>('button[aria-label="删除对话 DMS 专题讨论"]')!);
  await click(document.querySelector<HTMLButtonElement>('button[aria-label="确认删除对话 DMS 专题讨论"]')!);
  await until(() => !text().includes('DMS 专题讨论'), 'deleted conversation removed');
});

test('WK05-A04 & A05 & A06 & A07 & A08 strict_kb insufficient, kb_first zero-hit & layering, scope filter bar, history filter notice, and fail-closed unavailableTurns', async (t) => {
  window.sessionStorage.clear();
  const convId = uuid(10);
  const rawAId = uuid(201);
  const wikiAId = uuid(301);
  const restrictedTurnId = uuid(401);
  const validTurnId = uuid(402);

  const detail: KnowledgeConversationDetail = {
    conversation: {
      version: 1,
      conversationId: convId,
      title: '多范围防泄露测试',
      createdAt: now,
      updatedAt: now,
      currentMode: 'kb_first',
      currentScope: { preset: 'custom', scopeTypes: ['customer_project'], entityRefs: ['客户 A'] },
      turns: [
        {
          turnId: restrictedTurnId,
          requestId: restrictedTurnId,
          mode: 'strict_kb',
          scopeSnapshot: { preset: 'all' },
          permissionVerifiedAt: now,
          question: 'SECRET_MEETING_QUESTION_SHOULD_NOT_SHOW',
          answerId: restrictedTurnId,
          status: 'completed',
          answerPreview: 'SECRET_MEETING_BODY_SHOULD_NOT_SHOW',
          citationRefs: [],
          createdAt: now,
          updatedAt: now,
        },
        {
          turnId: validTurnId,
          requestId: validTurnId,
          mode: 'kb_first',
          scopeSnapshot: { preset: 'custom', scopeTypes: ['customer_project'], entityRefs: ['客户 A'] },
          permissionVerifiedAt: now,
          question: '客户 A 补货规律是什么？',
          answerId: validTurnId,
          status: 'partial',
          answerPreview: '',
          citationRefs: [],
          createdAt: now,
          updatedAt: now,
        },
      ],
    },
    answers: {
      [validTurnId]: makeAnswer(validTurnId, '客户 A 补货规律是什么？', {
        status: 'partial',
        kbZeroHit: true,
        scope: { preset: 'custom', scopeTypes: ['customer_project'], entityRefs: ['客户 A'] },
        sections: [
          { id: 's-zero', kind: 'insufficient', text: '当前选定范围内没有直接命中记录。', citationIds: [] },
          { id: 's-sup', kind: 'model_supplement', text: '行业通常按周复核安全库存。', citationIds: [] },
        ],
        citations: [],
        historyContextSummary: {
          totalPriorTurns: 1,
          includedTurnIds: [],
          filteredTurnIds: [restrictedTurnId],
          filterReasons: { [restrictedTurnId]: 'outside_current_scope' },
        },
      }),
    },
    unavailableTurns: { [restrictedTurnId]: 'MEETING_SOURCE_RESTRICTED' },
  };

  let capturedAsk: { mode?: string; scope?: Record<string, unknown> } | null = null;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/llm/availability') return json({ heavy: { available: true } });
    if (url === '/api/knowledge/answers/current') return json(null);
    if (url.startsWith('/api/knowledge/answers?')) return json({ items: [], latestSuccessfulId: null });
    if (url === '/api/knowledge/conversations') return json({ items: [makeConvSummary(detail.conversation)] });
    if (url === `/api/knowledge/conversations/${convId}`) return json(detail);
    if (url === '/api/knowledge/answers' && init?.method === 'POST') {
      capturedAsk = JSON.parse(String(init.body));
      const strictAns = makeAnswer(uuid(499), '未知内部代号是什么？', {
        mode: 'strict_kb',
        status: 'insufficient',
        stage: 'insufficient',
        scope: capturedAsk?.scope as ScopedKnowledgeAnswer['scope'],
        sections: [{ id: 's-ins', kind: 'insufficient', text: '所选资料中未找到相关依据。', citationIds: [] }],
        citations: [],
      });
      return json(strictAns);
    }
    return errJson('NOT_FOUND', url, 404);
  });

  window.sessionStorage.setItem('aipm.wk05.activeConversationId', convId);
  await mount(
    t,
    <LlmAvailabilityProvider>
      <WikiQuestionPanel
        onOpenWiki={noop}
        onOpenRaw={noop}
        onOpenDraft={noop}
        availableRaws={[{ id: rawAId, title: '客户 A 资料' }]}
        availableWikis={[{ id: wikiAId, title: '客户 A 知识页' }]}
      />
    </LlmAvailabilityProvider>,
  );

  await until(
    () => text().includes('该轮次关联的原始来源已不可用或受限，内容已隐藏。'),
    'fail-closed turn placeholder',
  );
  assert.ok(!text().includes('SECRET_MEETING_QUESTION_SHOULD_NOT_SHOW'), 'restricted question leaked');
  assert.ok(!text().includes('SECRET_MEETING_BODY_SHOULD_NOT_SHOW'), 'restricted answer leaked');
  assert.match(text(), /范围缩小后已自动过滤 1 轮不匹配的历史上下文/);
  assert.match(text(), /当前选定范围内未检索到直接匹配的内部资料/);
  assert.match(text(), /模型通用补充（非内部事实）/);
  assert.ok(document.querySelector('[data-answer-kind="model_supplement"]'), 'supplement visually isolated');

  // Switch to strict_kb, add entity, pick category, raw & wiki
  await click('严格知识库');
  const entityInput = document.querySelector<HTMLInputElement>('input[aria-label="添加客户或项目对象"]')!;
  await act(async () => setTextValue(entityInput, '项目 Alpha'));
  await click('添加');
  await click('供应链与库存');
  const rawCheckbox = [...document.querySelectorAll<HTMLLabelElement>('.wk05-doc-check')]
    .find((el) => el.textContent?.includes('客户 A 资料'))!
    .querySelector('input')!;
  const wikiCheckbox = [...document.querySelectorAll<HTMLLabelElement>('.wk05-doc-check')]
    .find((el) => el.textContent?.includes('客户 A 知识页'))!
    .querySelector('input')!;
  await click(rawCheckbox);
  await click(wikiCheckbox);

  const qInput = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="知识库问题"]')!;
  await act(async () => setTextValue(qInput, '未知内部代号是什么？'));
  await click('提问');
  await until(() => capturedAsk !== null, 'strict_kb scoped ask submitted');
  assert.equal(capturedAsk!.mode, 'strict_kb');
  assert.deepEqual(capturedAsk!.scope, {
    preset: 'custom',
    scopeTypes: ['customer_project'],
    entityRefs: ['客户 A', '项目 Alpha'],
    categories: ['supply_chain'],
    rawIds: [rawAId],
    wikiIds: [wikiAId],
  });

  // Reset to all
  await click('重置为全库');
  assert.ok(text().includes('范围：全库'));
});

test('WK05-A09 & A10 enhanced_research trace, safe external links, and failed search disclosure', async (t) => {
  window.sessionStorage.clear();
  const ansSuccess = makeAnswer(uuid(501), '快消行业库存最佳实践是什么？', {
    mode: 'enhanced_research',
    sections: [
      { id: 'f1', kind: 'fact', text: '客户 A 每周二核对门店库存。', citationIds: ['raw-0'] },
      {
        id: 'm1',
        kind: 'model_supplement',
        text: '公开行业报告建议结合动销率设置安全库存。',
        citationIds: [],
        externalCitationIds: ['ext-0', 'ext-unsafe'],
      },
    ],
    externalCitations: [
      {
        id: 'ext-0',
        url: 'https://example.com/inventory-guide',
        title: '公开库存报告',
        snippet: '每周盘点库存有助于降低断货率。',
        retrievedAt: now,
        domain: 'example.com',
      },
      {
        id: 'ext-unsafe',
        url: 'javascript:alert(1)',
        title: '被拦截来源',
        snippet: '不应生成可点击链接。',
        retrievedAt: now,
        domain: 'invalid',
      },
    ],
    externalSearchTrace: {
      query: '库存 最佳实践',
      sanitizedQuery: '库存 最佳实践',
      status: 'failed',
      retrievedAt: now,
      sources: [
        {
          url: 'https://example.com/inventory-guide',
          title: '公开库存报告',
          status: 'completed',
          fetchedAt: now,
        },
        {
          url: '',
          title: '内网地址',
          status: 'failed',
          error: 'URL_FETCH_BLOCKED',
        },
      ],
      disclosure: '部分公开检索源因安全策略被拦截，本地知识库事实不受影响。',
    },
  });

  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/llm/availability') return json({ heavy: { available: true } });
    if (url === '/api/knowledge/conversations') return json({ items: [] });
    if (url === '/api/knowledge/answers/current') return json(ansSuccess);
    if (url.startsWith('/api/knowledge/answers?'))
      return json({ items: [ansSuccess], latestSuccessfulId: ansSuccess.id });
    if (url === `/api/knowledge/answers/${ansSuccess.id}`) return json(ansSuccess);
    return errJson('NOT_FOUND', url, 404);
  });

  await mount(
    t,
    <LlmAvailabilityProvider>
      <WikiQuestionPanel onOpenWiki={noop} onOpenRaw={noop} onOpenDraft={noop} />
    </LlmAvailabilityProvider>,
  );

  await until(() => text().includes('公开检索轨迹'), 'external search trace rendered');
  assert.match(text(), /脱敏搜索词：库存 最佳实践/);
  assert.match(text(), /部分公开检索源因安全策略被拦截/);
  assert.match(text(), /URL_FETCH_BLOCKED/);
  assert.match(text(), /客户 A 每周二核对门店库存。/);

  const validLink = document.querySelector<HTMLAnchorElement>(
    '.wk05-external-citations a[href="https://example.com/inventory-guide"]',
  );
  assert.ok(validLink, 'valid https external citation link rendered');
  assert.equal(validLink.getAttribute('target'), '_blank');
  assert.equal(validLink.getAttribute('rel'), 'noopener noreferrer');
  assert.equal(
    document.querySelector('a[href^="javascript:"]'),
    null,
    'unsafe javascript URL must never become a link',
  );
});

test('WK05-A12 SaveAnswerDrawer previews create/noop, handles 409 conflict reload, confirms and opens saved Wiki', async (t) => {
  window.sessionStorage.clear();
  const ans = makeAnswer(uuid(601), '库存每周复核要点', {
    sections: [
      { id: 'sec-fact', kind: 'fact', text: '客户 A 每周二核对门店库存。', citationIds: ['raw-0'] },
      { id: 'sec-sup', kind: 'model_supplement', text: '建议配合安全库存预警。', citationIds: [] },
    ],
  });
  const savedWikiId = uuid(701);
  let previewMode: 'create' | 'noop' = 'create';
  let confirmConflictOnce = true;
  let openedWiki = '';
  let changedCalls = 0;
  let previewCalls = 0;
  let confirmBodies: Array<Record<string, unknown>> = [];

  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/llm/availability') return json({ heavy: { available: true } });
    if (url === '/api/knowledge/conversations') return json({ items: [] });
    if (url === '/api/knowledge/answers/current') return json(ans);
    if (url.startsWith('/api/knowledge/answers?')) return json({ items: [ans], latestSuccessfulId: ans.id });
    if (url === `/api/knowledge/answers/${ans.id}`) return json(ans);
    if (url === `/api/knowledge/answers/${ans.id}/save-knowledge/preview`) {
      previewCalls++;
      const body = JSON.parse(String(init?.body ?? '{}'));
      const response: SaveAnswerKnowledgePreview =
        previewMode === 'noop'
          ? {
              action: 'noop',
              reason: '所选回答没有可沉淀的实质内容。',
              answerId: ans.id,
              resultRevision: ans.revision,
              key: body.key ?? 'k-noop',
              previewDigest: sha('d'),
              targetWikiId: null,
              targetRevision: null,
              title: body.title ?? '库存每周复核',
              category: body.category ?? 'supply_chain',
              tags: body.tags ?? [],
              internalFacts: [],
              inferencesAndSupplements: [],
              sources: [],
              answerDerivation: {
                answerId: ans.id,
                answerRevision: ans.revision,
                wikiIds: [],
                rawIds: [],
                manualWikiIds: [],
                containsInference: false,
              },
              knowledge_status: 'ai_organized',
              markdown: '',
            }
          : {
              action: 'create',
              reason: '以所选回答内容建立新知识页。',
              answerId: ans.id,
              resultRevision: ans.revision,
              key: body.key ?? 'k-create',
              previewDigest: sha('e'),
              targetWikiId: null,
              targetRevision: null,
              title: body.title ?? '库存每周复核',
              category: body.category ?? 'supply_chain',
              tags: body.tags ?? [],
              internalFacts: [ans.sections[0]],
              inferencesAndSupplements: [ans.sections[1]],
              sources: [uuid(91)],
              answerDerivation: {
                answerId: ans.id,
                answerRevision: ans.revision,
                wikiIds: [],
                rawIds: [uuid(91)],
                manualWikiIds: [],
                containsInference: true,
              },
              knowledge_status: 'inferred',
              markdown: '## 内部事实\n- 客户 A 每周二核对门店库存。',
            };
      return json(response);
    }
    if (url === `/api/knowledge/answers/${ans.id}/save-knowledge/confirm`) {
      confirmBodies.push(JSON.parse(String(init?.body ?? '{}')));
      if (confirmConflictOnce) {
        confirmConflictOnce = false;
        return errJson('REVISION_CONFLICT', '目标 Wiki 或保存内容已变化，请重新预览。', 409, {
          currentRevision: 5,
          expectedRevision: 4,
        });
      }
      const result: SaveAnswerKnowledgeResult = {
        action: 'create',
        reason: '以所选回答内容建立新知识页。',
        key: String(confirmBodies.at(-1)?.key ?? 'k-create'),
        previewDigest: sha('e'),
        wikiId: savedWikiId,
        wikiRevision: 1,
        reused: false,
      };
      return json(result);
    }
    return errJson('NOT_FOUND', url, 404);
  });

  await mount(
    t,
    <LlmAvailabilityProvider>
      <WikiQuestionPanel
        onOpenWiki={(id) => {
          openedWiki = id;
        }}
        onOpenRaw={noop}
        onOpenDraft={noop}
        onChanged={() => {
          changedCalls++;
        }}
      />
    </LlmAvailabilityProvider>,
  );

  await until(() => text().includes('保存为知识'), 'save knowledge button rendered');
  await click('保存为知识');
  await until(() => text().includes('新建知识主题') && text().includes('含推断/补充（待核验）'), 'preview loaded');
  assert.match(text(), /内部资料事实（含已核验来源）/);
  assert.match(text(), /推断与模型补充（非内部来源，保留推断属性）/);
  assert.match(text(), /客户 A 库存纪要/);

  // First confirm hits 409 conflict
  await click('确认保存');
  await until(() => text().includes('版本冲突：'), '409 conflict banner shown');
  assert.equal(buttonByText('确认保存').disabled, true);

  // Reload preview and confirm successfully
  const beforeReload = previewCalls;
  await click('重新预览');
  await until(() => previewCalls === beforeReload + 1 && !buttonByText('确认保存').disabled, 'reloaded preview');
  await click('确认保存');
  await until(() => text().includes('已新建知识页') && text().includes('打开已保存 Wiki →'), 'save succeeded');
  assert.equal(confirmBodies.at(-1)?.previewDigest, sha('e'));
  assert.equal(changedCalls, 1);

  await click('打开已保存 Wiki →');
  assert.equal(openedWiki, savedWikiId);

  // Verify noop disables confirm and explains reason
  previewMode = 'noop';
  await click('保存为知识');
  await until(() => text().includes('所选回答没有可沉淀的实质内容。'), 'noop reason shown');
  assert.equal(buttonByText('确认保存').disabled, true);
});

test('WK05 late conversation read response is aborted when switching conversations', async (t) => {
  window.sessionStorage.clear();
  const c1 = uuid(801);
  const c2 = uuid(802);
  let resolveC1: ((res: Response) => void) | null = null;
  let signalC1: AbortSignal | null | undefined = null;

  const summary1: KnowledgeConversationSummary = {
    conversationId: c1,
    title: '慢速对话一',
    createdAt: now,
    updatedAt: now,
    currentMode: 'kb_first',
    currentScope: { preset: 'all' },
    turnCount: 1,
  };
  const summary2: KnowledgeConversationSummary = {
    conversationId: c2,
    title: '快速对话二',
    createdAt: now,
    updatedAt: now,
    currentMode: 'strict_kb',
    currentScope: { preset: 'all' },
    turnCount: 1,
  };
  const ans2 = makeAnswer(uuid(812), '对话二问题', {
    mode: 'strict_kb',
    sections: [{ id: 's2', kind: 'fact', text: '对话二的内容。', citationIds: [] }],
    citations: [],
  });

  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/llm/availability') return json({ heavy: { available: true } });
    if (url === '/api/knowledge/answers/current') return json(null);
    if (url.startsWith('/api/knowledge/answers?')) return json({ items: [], latestSuccessfulId: null });
    if (url === '/api/knowledge/conversations') return json({ items: [summary1, summary2] });
    if (url === `/api/knowledge/conversations/${c1}`) {
      signalC1 = init?.signal;
      return new Promise<Response>((resolve) => {
        resolveC1 = resolve;
      });
    }
    if (url === `/api/knowledge/conversations/${c2}`) {
      return json({
        conversation: {
          version: 1,
          ...summary2,
          turns: [
            {
              turnId: ans2.id,
              requestId: ans2.id,
              mode: 'strict_kb',
              scopeSnapshot: { preset: 'all' },
              permissionVerifiedAt: now,
              question: ans2.question,
              answerId: ans2.id,
              status: 'completed',
              answerPreview: '对话二的内容。',
              citationRefs: [],
              createdAt: now,
              updatedAt: now,
            },
          ],
        },
        answers: { [ans2.id]: ans2 },
        unavailableTurns: {},
      } satisfies KnowledgeConversationDetail);
    }
    return errJson('NOT_FOUND', url, 404);
  });

  await mount(
    t,
    <LlmAvailabilityProvider>
      <WikiQuestionPanel onOpenWiki={noop} onOpenRaw={noop} onOpenDraft={noop} />
    </LlmAvailabilityProvider>,
  );

  await until(() => text().includes('慢速对话一'), 'sidebar loaded');
  await click(convButtonByTitle('慢速对话一'));
  await until(() => Boolean(signalC1) && !signalC1!.aborted, 'c1 fetch started');
  await click(convButtonByTitle('快速对话二'));
  await until(() => text().includes('对话二的内容。'), 'c2 rendered');
  assert.equal(signalC1!.aborted, true, 'switching conversation must abort previous read');

  await act(async () => {
    resolveC1?.(
      json({
        conversation: { version: 1, ...summary1, turns: [] },
        answers: {},
        unavailableTurns: {},
      }),
    );
  });
  assert.ok(text().includes('对话二的内容。'), 'stale c1 response must not overwrite c2');
});

test('WK05-A08 scope selector hides meeting_local_only and malformed-origin Raws fail-closed', async (t) => {
  window.sessionStorage.clear();
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/llm/availability') return json({ heavy: { available: true } });
    if (url === '/api/knowledge/conversations') return json({ items: [] });
    if (url === '/api/knowledge/answers/current') return json(null);
    if (url.startsWith('/api/knowledge/answers?')) return json({ items: [], latestSuccessfulId: null });
    return errJson('NOT_FOUND', url, 404);
  });

  await mount(
    t,
    <LlmAvailabilityProvider>
      <WikiQuestionPanel
        onOpenWiki={noop}
        onOpenRaw={noop}
        onOpenDraft={noop}
        availableRaws={[
          { id: uuid(901), title: '公开经销商手册' },
          {
            id: uuid(902),
            title: 'S15受限核心高管会议',
            origin: { kind: 'meeting', processing_policy: 'meeting_local_only' },
          },
          {
            id: uuid(903),
            title: '畸形来源受限记录',
            origin: { broken: true },
          },
        ]}
      />
    </LlmAvailabilityProvider>,
  );

  await until(() => Boolean(buttonByText('限定范围')), 'scope toggle ready');
  await click(buttonByText('限定范围'));
  await until(() => text().includes('限定原始资料（Raw）'), 'raw checklist visible');
  assert.ok(text().includes('公开经销商手册'), 'allowed Raw should remain selectable');
  assert.ok(!text().includes('S15受限核心高管会议'), 'meeting_local_only Raw must never render in scope selector');
  assert.ok(!text().includes('畸形来源受限记录'), 'malformed-origin Raw must never render in scope selector');
});
