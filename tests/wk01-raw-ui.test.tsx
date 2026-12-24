import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import type { Raw } from '../app/api';
import type { RawIndexStatus } from '../app/api/wiki';
import type { KnowledgeAnswer } from '../services/llm/knowledge-answers';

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
const { App } = await import('../app/App.tsx');
const { RawDetail } = await import('../app/pages/raw/RawDetail.tsx');
const { WikiQuestionPanel } = await import('../app/components/WikiQuestionPanel.tsx');
const { pdfOriginalPageUrl } = await import('../app/api');
const { LlmAvailabilityProvider } = await import('../app/hooks/llmAvailability.tsx');

const uuid = (n: number) => '20000000-0000-4000-8000-' + String(n).padStart(12, '0');
const sha = (char: string) => char.repeat(64);
const noop = () => {};
const json = (value: unknown, status = 200) => Response.json(value, { status });
const errJson = (code: string, message: string, status: number) => json({ error: { code, message } }, status);
const text = () => document.body.textContent ?? '';
const now = '2026-12-23T08:00:00.000Z';

async function until(check: () => unknown, label: string) {
  for (let i = 0; i < 120; i++) {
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
  window.sessionStorage.clear();
  document.body.innerHTML = '<div id="root"></div>';
  const root = createRoot(document.querySelector('#root')!);
  await act(async () => root.render(content));
  t.after(async () => act(async () => root.unmount()));
  return root;
}

test.after(() => dom.window.close());

const makeRaw = (overrides: Partial<Raw> = {}): Raw => ({
  id: uuid(2),
  title: 'S02 华东试点经销商政策',
  sourceType: 'report',
  sourceName: '渠道部',
  author: '',
  publishedAt: '2026-12-01',
  importedAt: now,
  url: '',
  tags: [],
  body: '华东试点经销商的首次订货最低金额为 18,600 元。\n第二段补充说明结算周期为月结 30 天。',
  bodySha256: sha('a'),
  bodyRevision: 0,
  status: 'unprocessed',
  ...overrides,
});

const makeStatus = (rawId: string, overrides: Partial<RawIndexStatus> = {}): RawIndexStatus => ({
  rawId,
  bodySha256: sha('a'),
  bodyRevision: 0,
  ftsStatus: 'ready',
  vectorStatus: 'disabled',
  chunkCount: 2,
  vectorChunkCount: 0,
  unlocatedPages: [],
  updatedAt: now,
  ...overrides,
});

test('RawDetail renders pending, ready, empty_body, failed+rebuild states and keeps meetingOnly zero-request', async (t) => {
  const raw = makeRaw();
  let mode: 'pending' | 'ready' | 'empty_body' | 'failed' | '403' | '404' | '409' = 'pending';
  let rebuildCalls = 0;
  let statusCalls = 0;
  let askClicked = 0;

  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/llm/availability') return json({ heavy: { available: true } });
    if (url === `/api/raw/${encodeURIComponent(raw.id)}/note`) {
      if (mode === '403') return errJson('RESTRICTED', '来源受限', 403);
      if (mode === '404') return errJson('NOT_FOUND', '未找到', 404);
      if (mode === '409') return errJson('CONFLICT', '版本冲突', 409);
      statusCalls++;
      const indexStatus =
        mode === 'pending'
          ? makeStatus(raw.id, { ftsStatus: 'pending', chunkCount: 0 })
          : mode === 'ready'
            ? makeStatus(raw.id, { ftsStatus: 'ready', chunkCount: 3 })
            : mode === 'empty_body'
              ? makeStatus(raw.id, { ftsStatus: 'empty_body', chunkCount: 0, unlocatedPages: [1, 2] })
              : makeStatus(raw.id, {
                  ftsStatus: 'failed',
                  chunkCount: 0,
                  error: { code: 'RAW_INDEX_FAILED', message: '原文索引失败，请重试。' },
                });
      return json({
        note: null,
        status: {
          contractVersion: 1,
          rawId: raw.id,
          bodySha256: raw.bodySha256,
          bodyRevision: raw.bodyRevision ?? 0,
          localOnly: false,
          strategy: 'light',
          indexStatus,
          noteStatus: 'idle',
          wikiMaintenanceStatus: 'deferred_to_wk03',
          availableActions: [],
          updatedAt: now,
        },
      });
    }
    if (url === `/api/raw/${encodeURIComponent(raw.id)}/index-rebuild` && init?.method === 'POST') {
      rebuildCalls++;
      mode = 'ready';
      return json(makeStatus(raw.id, { ftsStatus: 'ready', chunkCount: 2 }));
    }
    return errJson('NOT_FOUND', 'not mocked', 404);
  });

  const renderDetail = (item: Raw, key: string) => (
    <LlmAvailabilityProvider>
      <RawDetail
        key={key}
        item={item}
        initialTranslation={null}
        job={null}
        busy={false}
        error=""
        onStorageReconciled={noop}
        onStartAi={noop}
        onReimport={noop}
        onDelete={noop}
        onOpenDraft={noop}
        onBodySaved={noop}
        onOpenAsk={() => {
          askClicked++;
        }}
      />
    </LlmAvailabilityProvider>
  );

  const root = await mount(t, renderDetail(raw, 'pending'));
  await until(() => text().includes('索引中'), 'pending badge');

  mode = 'ready';
  await act(async () => root.render(renderDetail(raw, 'ready')));
  await until(() => text().includes('已可检索问答') && text().includes('3 个检索分块'), 'ready badge and count');
  await click('向知识库提问');
  assert.equal(askClicked, 1);

  mode = 'empty_body';
  await act(async () => root.render(renderDetail(raw, 'empty')));
  await until(
    () =>
      text().includes('无可用正文（仅链接/扫描件）') &&
      text().includes('2 页未定位到文字层') &&
      text().includes('第 1、2 页') &&
      text().includes('无法直接作为正文依据回答'),
    'empty_body with unlocated pages',
  );

  mode = 'failed';
  await act(async () => root.render(renderDetail(raw, 'failed')));
  await until(() => text().includes('索引失败') && text().includes('原文索引失败，请重试。'), 'failed state');
  await click('重试索引');
  await until(() => rebuildCalls === 1 && text().includes('已可检索问答'), 'rebuild transitions to ready');

  for (const status of ['403', '404', '409'] as const) {
    mode = status;
    await act(async () => root.render(renderDetail(raw, `err-${status}`)));
    await until(() => text().includes('只读提示'), `safe hint for ${status}`);
  }

  const beforeMeeting = statusCalls;
  const meetingRaw = makeRaw({
    id: uuid(99),
    title: '本机会议纪要',
    origin: {
      meeting_id: 'm-1',
      import_id: 'i-1',
      original_sha256: sha('m'),
      processing_policy: 'meeting_local_only',
    } as Raw['origin'],
  });
  await act(async () => root.render(renderDetail(meetingRaw, 'meeting')));
  await until(() => text().includes('本机专用 · 不进入问答检索索引'), 'meeting local-only notice');
  assert.equal(statusCalls, beforeMeeting, 'meetingOnly must not request index-status');
});

test('RawDetail highlights PDF citation pageNumber and hides old page link after manual edit', async (t) => {
  const quote = '华东试点经销商的首次订货最低金额为 18,600 元。';
  const pdfRaw = makeRaw({
    id: uuid(11),
    title: 'S11 合成 PDF 报告',
    assetId: 'asset-11',
    assetFormat: 'pdf',
    assetFileName: 's11.pdf',
    body: quote,
    bodySha256: sha('p'),
    bodyRevision: 0,
  });
  t.mock.method(globalThis, 'fetch', async (input: unknown) => {
    const url = String(input);
    if (url === '/api/llm/availability') return json({ heavy: { available: true } });
    if (url.endsWith('/note')) {
      return json({
        note: null,
        status: {
          contractVersion: 1,
          rawId: pdfRaw.id,
          bodySha256: sha('p'),
          bodyRevision: 0,
          localOnly: false,
          strategy: 'light',
          indexStatus: makeStatus(pdfRaw.id, { bodySha256: sha('p') }),
          noteStatus: 'idle',
          wikiMaintenanceStatus: 'deferred_to_wk03',
          availableActions: [],
          updatedAt: now,
        },
      });
    }
    if (url.includes('/pdf/')) return json({ pages: [] });
    return json({});
  });

  const citation = {
    rawId: pdfRaw.id,
    start: 0,
    end: quote.length,
    quote,
    bodySha256: sha('p'),
    pageNumber: 3,
  };
  const root = await mount(
    t,
    <LlmAvailabilityProvider>
      <RawDetail
        item={pdfRaw}
        initialCitation={citation}
        initialTranslation={null}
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
  await until(() => text().includes('第 3 页'), 'pdf citation page label');
  const link = document.querySelector<HTMLAnchorElement>('.raw-citation-notice a');
  assert(link, 'pdf original page link rendered');
  assert.equal(link.getAttribute('href'), pdfOriginalPageUrl(pdfRaw.id, 3));

  const editedPdf = { ...pdfRaw, bodyRevision: 1, body: quote + '人工修订', bodySha256: sha('q') };
  await act(async () =>
    root.render(
      <LlmAvailabilityProvider>
        <RawDetail
          item={editedPdf}
          initialCitation={citation}
          initialTranslation={null}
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
    ),
  );
  await until(() => text().includes('引用位置或原文版本已变化'), 'stale citation warning');
  assert.equal(document.querySelector('.raw-citation-notice a'), null, 'old PDF page link must be omitted after edit');
});

test('WikiQuestionPanel renders empty-Wiki Raw answer, multi-fragment readRaw, PDF page jump-back, image citation, counts and unconfigured model notice', async (t) => {
  const quote1 = '华东试点经销商的首次订货最低金额为 18,600 元。';
  const quote2 = '结算周期为月结 30 天。';
  const rawId = uuid(2);
  const imgRawId = uuid(3);
  const mediaId = sha('1');
  const textSha256 = sha('2');
  const answerId = uuid(50);
  const answer: KnowledgeAnswer = {
    version: 1,
    id: answerId,
    revision: 1,
    question: '首次订货最低金额和结算周期是多少？',
    status: 'completed',
    stage: 'completed',
    createdAt: now,
    updatedAt: now,
    provider: { name: 'local-stub', model: 'stub' },
    attempts: 1,
    candidateWikiIds: [],
    readWiki: [],
    readRaw: [
      {
        rawId,
        title: 'S02 华东试点经销商政策',
        bodySha256: sha('a'),
        start: 0,
        end: quote1.length,
        quote: quote1,
        pageNumber: 2,
        reason: '命中首次订货金额',
      },
      {
        rawId,
        title: 'S02 华东试点经销商政策',
        bodySha256: sha('a'),
        start: 40,
        end: 40 + quote2.length,
        quote: quote2,
        pageNumber: 3,
        reason: '命中结算周期',
      },
    ],
    rawSnapshots: [
      { id: rawId, bodySha256: sha('a') },
      { id: imgRawId, bodySha256: sha('b') },
      { id: uuid(4), bodySha256: sha('c') },
    ],
    sections: [
      { id: 's1', kind: 'fact', text: '首次订货最低金额为 18,600 元，月结 30 天。', citationIds: ['c1', 'c2'] },
    ],
    citations: [
      {
        id: 'c1',
        kind: 'raw',
        recordId: rawId,
        title: 'S02 华东试点经销商政策',
        bodySha256: sha('a'),
        start: 0,
        end: quote1.length,
        quote: quote1,
        pageNumber: 2,
        rawIds: [rawId],
        manualWikiIds: [],
      },
      {
        id: 'c2',
        kind: 'raw',
        recordId: imgRawId,
        title: '网页配图原文',
        bodySha256: sha('b'),
        start: 0,
        end: 10,
        quote: '图表显示增长 12%',
        media: { mediaId, imageIndex: 2, textSha256 },
        rawIds: [imgRawId],
        manualWikiIds: [],
      },
    ],
    usedWikiIds: [],
    usedRawIds: [rawId, imgRawId],
    independentRawIds: [rawId, imgRawId],
    supportingRawIds: [rawId],
    authorizedRawIds: [rawId, imgRawId, uuid(4)],
    manualWikiIds: [],
    saves: [],
  };

  let openedRaw: { id: string; target?: unknown } | null = null;
  const openedWiki: string[] = [];
  let inspected = 0;
  const onInspect = () => {
    inspected++;
  };
  window.addEventListener('workspace-inspect', onInspect);
  t.after(() => window.removeEventListener('workspace-inspect', onInspect));
  const second = {
    ...answer,
    id: uuid(51),
    question: '另一个历史问题',
    sections: [{ id: 's2', kind: 'fact', text: '答案 B 的正文', citationIds: [] }],
    citations: [],
  };
  let pendingCitation: { resolve: (response: Response) => void; signal?: AbortSignal | null } | undefined;
  let pauseCitation = false;
  let availabilityReason: string | undefined = 'unconfigured';
  let citationStatus = 200;
  const consoleErrors: string[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => {
    consoleErrors.push(args.map(String).join(' '));
  };
  t.after(() => {
    console.error = origError;
  });

  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/llm/availability')
      return json(
        availabilityReason
          ? { heavy: { available: false, reason: availabilityReason } }
          : { heavy: { available: true } },
      );
    if (url.endsWith('/answers/current')) return json(answer);
    if (url.includes('/answers?')) return json({ items: [answer, second], latestSuccessfulId: answer.id });
    if (url.endsWith('/citations/c1')) {
      if (pauseCitation)
        return new Promise<Response>((resolve) => {
          pendingCitation = { resolve, signal: init?.signal };
        });
      if (citationStatus !== 200) return errJson('RESTRICTED', '来源不可访问', citationStatus);
      return json(answer.citations[0]);
    }
    if (url.endsWith('/' + answer.id)) return json(answer);
    if (url.endsWith('/' + second.id)) return json(second);
    return errJson('NOT_FOUND', 'not mocked', 404);
  });

  await mount(
    t,
    <LlmAvailabilityProvider>
      <WikiQuestionPanel
        onOpenWiki={(id) => openedWiki.push(id)}
        onOpenRaw={(id, target) => {
          openedRaw = { id, target };
        }}
        onOpenDraft={noop}
      />
    </LlmAvailabilityProvider>,
  );

  await until(() => text().includes('18,600 元'), 'raw answer rendered');
  assert.match(text(), /可直接基于已导入的 Raw 原文与 Wiki 知识页提问/);
  assert.match(text(), /原文已建立本地检索索引，可进行关键词查找；配置问答模型后可生成综合回答/);
  assert.match(text(), /PDF · 第 2 页/);
  assert.match(text(), /来源图片 2/);
  const imgLink = document.querySelector<HTMLAnchorElement>('.answer-citations a[href*="/media/"]');
  assert(imgLink, 'media citation link rendered');
  assert.equal(imgLink.getAttribute('href'), `/api/raw/${imgRawId}/media/${mediaId}?textSha256=${textSha256}`);

  await until(() => text().includes('底层 Raw 1 份'), 'supportingRawIds used in badge');
  assert.match(text(), /候选 Wiki 0 页 · 实读 Wiki 0 页 · 实读 Raw 2 段/);
  const traceToggle = document.querySelector<HTMLButtonElement>('.answer-trace-toggle')!;
  await click(traceToggle);
  await until(() => text().includes('实际支持底层 Raw 1 份 · 本次鉴权读取根 Raw 3 份'), 'trace counts rendered');
  assert.match(text(), /第 2 页/);
  assert.match(text(), /第 3 页/);
  assert.equal(
    consoleErrors.some((msg) => /same key|duplicate key/i.test(msg)),
    false,
    'multi-fragment readRaw must not emit duplicate React key warnings',
  );

  await click('打开原文');
  await until(() => openedRaw !== null, 'onOpenRaw called');
  assert.deepEqual(openedRaw, {
    id: rawId,
    target: {
      rawId,
      start: 0,
      end: quote1.length,
      quote: quote1,
      bodySha256: sha('a'),
      pageNumber: 2,
    },
  });

  openedRaw = null;
  pauseCitation = true;
  for (const [trigger, response] of [
    [button('打开原文'), json(answer.citations[0])],
    ['preview', errJson('RESTRICTED', '旧引文请求错误', 403)],
    ['preview', json(answer.citations[0])],
  ] as const) {
    const previewTrigger = document.querySelector<HTMLButtonElement>('.answer-citation-heading button')!;
    await click(trigger === 'preview' ? previewTrigger : trigger);
    const pending = pendingCitation!;
    assert(pending.signal && !pending.signal.aborted);
    await click(second.question);
    await until(() => text().includes('答案 B 的正文'), 'answer B rendered');
    assert(pending.signal.aborted);
    await act(async () => pending.resolve(response));
    assert.equal(openedRaw, null);
    assert.deepEqual(openedWiki, []);
    assert.equal(inspected, 0);
    assert(!text().includes('旧引文请求错误'));
    assert(text().includes('答案 B 的正文'));
    pendingCitation = undefined;
    await click('回到当前问答');
    await until(() => text().includes('18,600 元'), 'current answer restored');
  }
  pauseCitation = false;

  // 404 hides restricted answer content and shows error
  citationStatus = 404;
  await click('打开原文');
  await until(() => text().includes('来源不可访问'), '404 citation error shown');
  assert(!text().includes('18,600 元'), 'answer hidden after 404 citation error');
});

test('WikiQuestionPanel falls back to independentRawIds and rawSnapshots for legacy answers', async (t) => {
  const answerId = uuid(60);
  const legacy: KnowledgeAnswer = {
    version: 1,
    id: answerId,
    revision: 1,
    question: '旧版答案兼容性测试',
    status: 'completed',
    stage: 'completed',
    createdAt: now,
    updatedAt: now,
    provider: { name: 'local-stub', model: 'stub' },
    attempts: 1,
    candidateWikiIds: [],
    readWiki: [],
    readRaw: [],
    rawSnapshots: [
      { id: uuid(71), bodySha256: sha('x') },
      { id: uuid(72), bodySha256: sha('y') },
    ],
    sections: [{ id: 's1', kind: 'fact', text: '旧版答案正文。', citationIds: [] }],
    citations: [],
    usedWikiIds: [],
    usedRawIds: [],
    independentRawIds: [uuid(71)],
    manualWikiIds: [uuid(81)],
    saves: [],
  };

  t.mock.method(globalThis, 'fetch', async (input: unknown) => {
    const url = String(input);
    if (url === '/api/llm/availability') return json({ heavy: { available: true } });
    if (url.endsWith('/answers/current')) return json(legacy);
    if (url.includes('/answers?')) return json({ items: [legacy], latestSuccessfulId: legacy.id });
    if (url.endsWith('/' + answerId)) return json(legacy);
    return errJson('NOT_FOUND', 'not mocked', 404);
  });

  await mount(
    t,
    <LlmAvailabilityProvider>
      <WikiQuestionPanel onOpenWiki={noop} onOpenRaw={noop} onOpenDraft={noop} />
    </LlmAvailabilityProvider>,
  );

  await until(() => text().includes('底层 Raw 1 份 · 人工知识页 1 个'), 'legacy independentRawIds fallback');
  await click(document.querySelector<HTMLButtonElement>('.answer-trace-toggle')!);
  await until(
    () => text().includes('实际支持底层 Raw 1 份 · 本次鉴权读取根 Raw 2 份 · 人工知识页 1 个'),
    'legacy rawSnapshots fallback',
  );
});

test('App routes from RawDetail ready action straight to Wiki ask view', async (t) => {
  const raw = makeRaw();
  t.mock.method(globalThis, 'fetch', async (input: unknown) => {
    const url = String(input);
    if (url === '/api/llm/availability') return json({ heavy: { available: true } });
    if (url === '/api/raw?summary=true') return json({ items: [raw] });
    if (url === `/api/raw/${raw.id}`) return json(raw);
    if (url === `/api/raw/${raw.id}/note`) {
      return json({
        note: null,
        status: {
          contractVersion: 1,
          rawId: raw.id,
          bodySha256: raw.bodySha256,
          bodyRevision: 0,
          localOnly: false,
          strategy: 'light',
          indexStatus: makeStatus(raw.id, { ftsStatus: 'ready' }),
          noteStatus: 'idle',
          wikiMaintenanceStatus: 'deferred_to_wk03',
          availableActions: [],
          updatedAt: now,
        },
      });
    }
    if (url === '/api/stats')
      return json({
        rawCount: 1,
        wikiCount: 0,
        thisWeekNewCount: 1,
        pendingConfirmationCount: 0,
        openAuditCount: 0,
        promptCount: 0,
        weekStartsOn: '',
      });
    if (url === '/api/raw-processing') return json({ items: [] });
    if (url === '/api/knowledge-workflows') return json({ items: [] });
    if (url === '/api/wiki/schema')
      return json({
        types: [],
        categories: [],
        pageTemplates: {},
        enums: {},
        sourcePolicy: { levels: [], guidance: '' },
      });
    if (url.startsWith('/api/wiki?')) return json({ items: [], categoryCounts: {} });
    if (url === '/api/drafts?status=pending_confirmation') return json({ items: [] });
    if (url.endsWith('/answers/current')) return json(null);
    if (url.includes('/answers?')) return json({ items: [], latestSuccessfulId: null });
    return errJson('NOT_FOUND', 'not mocked', 404);
  });

  window.history.replaceState({ appPage: 'raw' }, '', '/?page=raw');
  await mount(t, <App />);
  await until(() => text().includes('向知识库提问'), 'raw ready action rendered');
  await click('向知识库提问');
  await until(() => Boolean(document.querySelector('#wiki-view-ask')), 'wiki ask view opened');
  assert.equal(document.querySelector<HTMLElement>('#wiki-view-ask')?.hidden, false);
});
