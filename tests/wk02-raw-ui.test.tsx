import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import type { Raw } from '../app/api';
import type { RawNote, RawPipelineStatus } from '../app/api/wiki';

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
  File: window.File,
  FormData: window.FormData,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
window.HTMLElement.prototype.scrollIntoView = () => {};

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { ImportDialog } = await import('../app/pages/raw/ImportDialog.tsx');
const { QuickCaptureDialog } = await import('../app/components/QuickCaptureDialog.tsx');
const { RawDetail } = await import('../app/pages/raw/RawDetail.tsx');
const { RawPage } = await import('../app/pages/RawPage.tsx');
const { LlmAvailabilityProvider } = await import('../app/hooks/llmAvailability.tsx');
const { MAX_UPLOAD_BYTES } = await import('../services/raw/limits.ts');

const uuid = (n: number) => '30000000-0000-4000-8000-' + String(n).padStart(12, '0');
const sha = (char: string) => char.repeat(64);
const now = '2026-12-24T08:00:00.000Z';
const noop = () => {};
const asyncNoop = async () => {};
const json = (value: unknown, status = 200) => Response.json(value, { status });
const errJson = (code: string, message: string, status: number) => json({ error: { code, message } }, status);
const text = () => document.body.textContent ?? '';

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

const setInputValue = (el: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    setter?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });

const setChecked = (el: HTMLInputElement, checked: boolean) =>
  act(async () => {
    el.click();
    if (el.checked !== checked) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set?.call(el, checked);
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });

const setFiles = (input: HTMLInputElement, files: File[]) =>
  act(async () => {
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });

async function mount(t: TestContext, content: React.ReactNode) {
  document.body.innerHTML = '<div id="root"></div>';
  const root = createRoot(document.querySelector('#root')!);
  await act(async () => root.render(content));
  t.after(async () => act(async () => root.unmount()));
  return root;
}

test.after(() => dom.window.close());

const makeRaw = (overrides: Partial<Raw> = {}): Raw => ({
  id: uuid(1),
  title: '渠道复盘资料',
  sourceType: 'report',
  sourceName: '市场部',
  author: '',
  publishedAt: '2026-12-20',
  importedAt: now,
  url: '',
  tags: [],
  body: '试点周期为五天。经销商反馈动销提升 12%。',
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
    chunkCount: 2,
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

const makeNote = (rawId: string, overrides: Partial<RawNote> = {}): RawNote => ({
  contractVersion: 1,
  id: rawId,
  rawId,
  bodySha256: sha('a'),
  bodyRevision: 0,
  strategy: 'standard',
  stale: false,
  facts: [
    { id: 's0-f1', source: 'raw', text: '试点周期为五天。', quote: '试点周期为五天。', start: 0, end: 8 },
    { id: 'p2-f1', source: 'pdf_scan', text: '华南渠道铺货率 78%。', quote: '华南渠道铺货率 78%', pageNumber: 2 },
  ],
  organizedSections: [{ title: '试点节奏', text: '按五天周期试点补货。', factIds: ['s0-f1'] }],
  inferences: ['缩短周期可能减少断货风险。'],
  openQuestions: ['是否推广到全国经销商？'],
  candidates: [
    {
      title: '试点补货周期',
      type: 'metric',
      category: 'channel',
      summary: '华东试点按五天补货。',
      factIds: ['s0-f1'],
      scope: { scopeType: 'industry', confirmed: true },
    },
  ],
  segments: [{ segmentIndex: 0, fingerprint: sha('b'), globalStart: 0, globalEnd: 20 }],
  coverage: { totalSegments: 1, completedSegments: [0], failedSegments: [], missingRanges: [] },
  updatedAt: now,
  ...overrides,
});

test('ImportDialog supports default auto-ingest, localOnly option and URL translation guard', async (t) => {
  const capturedBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
  const committed: Raw[] = [];
  const opened: Raw[] = [];

  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/llm/availability') return json({ heavy: { available: true } });
    if (url === '/api/raw' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      capturedBodies.push({ url, body });
      return json(
        makeRaw({ id: uuid(capturedBodies.length), title: String(body.title), body: String(body.body) }),
        201,
      );
    }
    if (url === '/api/raw/import' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      capturedBodies.push({ url, body });
      return json(
        {
          kind: 'url',
          raw: makeRaw({ id: uuid(99), title: '网页文章' }),
          extraction: { parser: 'url', note: '', bodyChars: 10 },
        },
        201,
      );
    }
    return errJson('NOT_FOUND', 'not mocked', 404);
  });

  await mount(
    t,
    <LlmAvailabilityProvider>
      <ImportDialog
        onClose={noop}
        onCommitted={async (raw) => {
          committed.push(raw);
        }}
        onOpen={(raw) => opened.push(raw)}
      />
    </LlmAvailabilityProvider>,
  );

  // Zero forced choice: old draft button is removed
  assert.equal(text().includes('保存并生成 Wiki 草稿'), false);

  const inputs = document.querySelectorAll<HTMLInputElement>('input');
  await setInputValue(inputs[0], '默认自动入库测试');
  await setInputValue(inputs[1], '内部调研');
  await setInputValue(document.querySelector<HTMLTextAreaElement>('textarea')!, '正文测试内容');
  await click('导入资料');
  await until(() => committed.length === 1 && opened.length === 1, 'default paste import committed');
  assert.equal(capturedBodies[0].url, '/api/raw');
  assert.equal(capturedBodies[0].body.localOnly, false);

  // Remount for URL + localOnly test
  await mount(
    t,
    <LlmAvailabilityProvider>
      <ImportDialog
        onClose={noop}
        onCommitted={async (raw) => {
          committed.push(raw);
        }}
        onOpen={(raw) => opened.push(raw)}
      />
    </LlmAvailabilityProvider>,
  );

  await click(
    [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((el) =>
      el.textContent?.includes('网页链接'),
    )!,
  );
  const urlInput = document.querySelector<HTMLInputElement>('input[type="url"]')!;
  await setInputValue(urlInput, 'https://example.com/article');
  const translateCheckbox = document.querySelector<HTMLInputElement>('.raw-translate-choice input[type="checkbox"]')!;
  const localOnlyCheckbox = document.querySelector<HTMLInputElement>('.raw-local-only-choice input[type="checkbox"]')!;
  assert.equal(translateCheckbox.checked, true);
  await setChecked(localOnlyCheckbox, true);
  assert.equal(translateCheckbox.checked, false);
  assert.equal(translateCheckbox.disabled, true);
  await click('从网页仅本地归档');
  await until(() => capturedBodies.length === 2, 'url localOnly submitted');
  assert.equal(capturedBodies[1].body.localOnly, true);
  assert.equal(capturedBodies[1].body.translateToChinese, false);
});

test('ImportDialog handles multi-file batch 207 partial failure, oversized guard, retry and continue-pdf', async (t) => {
  const retryCalls: Array<{ id: string; stage: string }> = [];
  const continueCalls: string[] = [];
  const opened: Raw[] = [];
  const r1 = makeRaw({ id: uuid(21), title: 'scan.pdf' });
  const r2 = makeRaw({ id: uuid(22), title: 'pending.md' });

  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/llm/availability') return json({ heavy: { available: true } });
    if (url === '/api/raw/import' && init?.method === 'POST') {
      assert(init.body instanceof FormData, 'batch upload uses FormData');
      assert.equal(init.body.getAll('files').length, 3);
      return json(
        {
          kind: 'batch',
          items: [
            {
              fileName: 'scan.pdf',
              raw: r1,
              asset: {
                id: 'a1',
                fileName: 'scan.pdf',
                format: 'pdf',
                byteSize: 100,
                sha256: sha('1'),
                storedFile: 'scan.pdf',
              },
              extraction: { parser: 'pdf', note: '', bodyChars: 0 },
            },
            {
              fileName: 'pending.md',
              error: {
                code: 'IMPORT_LINK_PENDING',
                message: '关联记录待恢复',
                details: { committed: true, rawId: r2.id, raw: r2 },
              },
            },
            {
              fileName: 'bad.bin',
              error: { code: 'UNSUPPORTED_FORMAT', message: '暂不支持此格式' },
            },
          ],
        },
        207,
      );
    }
    if (url === `/api/raw/${r1.id}/pipeline`) {
      return json(
        makeStatus(r1.id, {
          noteStatus: 'partial',
          indexStatus: { ...makeStatus(r1.id).indexStatus, ftsStatus: 'empty_body' },
          pdfScan: {
            isScanned: true,
            pageCount: 12,
            autoCap: 10,
            recognizedPages: [1, 2, 4, 6, 7, 8, 9, 10],
            unprocessedPages: [11, 12],
            failedPages: [5],
            blankPages: [3],
          },
          availableActions: ['retry_pdf', 'continue_pdf'],
        }),
      );
    }
    if (url === `/api/raw/${r2.id}/pipeline`) {
      return json(
        makeStatus(r2.id, {
          noteStatus: 'failed',
          failedStage: 'note',
          error: { code: 'LLM_FAILED', message: '模型超时' },
          availableActions: ['retry_note'],
        }),
      );
    }
    if (url === `/api/raw/${r1.id}/pipeline/continue-pdf` && init?.method === 'POST') {
      continueCalls.push(r1.id);
      return json(makeStatus(r1.id, { noteStatus: 'queued', availableActions: [] }), 202);
    }
    if (url === `/api/raw/${r2.id}/pipeline/retry` && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { stage: string };
      retryCalls.push({ id: r2.id, stage: body.stage });
      return json(makeStatus(r2.id, { noteStatus: 'queued', availableActions: [] }), 202);
    }
    return errJson('NOT_FOUND', 'not mocked', 404);
  });

  await mount(
    t,
    <LlmAvailabilityProvider>
      <ImportDialog onClose={noop} onCommitted={asyncNoop} onOpen={(raw) => opened.push(raw)} />
    </LlmAvailabilityProvider>,
  );

  await click(
    [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((el) =>
      el.textContent?.includes('上传文件'),
    )!,
  );
  const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  assert.equal(fileInput.multiple, true);

  // Oversized file guard
  const big = new File(['x'], 'huge.txt', { type: 'text/plain' });
  Object.defineProperty(big, 'size', { value: MAX_UPLOAD_BYTES + 1 });
  await setFiles(fileInput, [big]);
  await until(() => text().includes('超过') && button('导入资料').disabled, 'oversized file blocked');
  await click(document.querySelector<HTMLButtonElement>('button[aria-label="移除 huge.txt"]')!);

  // 3 files batch
  await setFiles(fileInput, [
    new File(['pdf'], 'scan.pdf', { type: 'application/pdf' }),
    new File(['md'], 'pending.md', { type: 'text/markdown' }),
    new File(['bin'], 'bad.bin', { type: 'application/octet-stream' }),
  ]);
  await click('导入 3 个文件并自动整理');

  await until(
    () =>
      text().includes('批量导入部分完成') &&
      text().includes('IMPORT_LINK_PENDING') &&
      text().includes('UNSUPPORTED_FORMAT') &&
      text().includes('已自动识别前 10 页，剩余 2 页可按需续识'),
    'batch 207 result rendered with gap summary',
  );

  const retryBtns = [...document.querySelectorAll<HTMLButtonElement>('button')].filter(
    (b) => b.textContent?.trim() === '重试失败阶段',
  );
  assert.equal(retryBtns.length, 2);
  await click(retryBtns[1]);
  await until(() => retryCalls.length === 1 && retryCalls[0].stage === 'note', 'batch retry note called');

  await click('继续识别剩余页');
  await until(() => continueCalls.length === 1 && continueCalls[0] === r1.id, 'batch continue-pdf called');

  await click(document.querySelectorAll<HTMLButtonElement>('.batch-item-actions button')[0]);
  assert.equal(opened[0]?.id, r1.id);
});

test('QuickCaptureDialog supports default auto-ingest and localOnly checkbox', async (t) => {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    requests.push({ url, body });
    return json(makeRaw({ id: uuid(30 + requests.length), title: '速记测试' }), 201);
  });

  await mount(t, <QuickCaptureDialog onClose={noop} onCaptured={asyncNoop} onOpenRaw={noop} />);
  await setInputValue(document.querySelector<HTMLTextAreaElement>('textarea')!, '渠道补货周期五天');
  await click('保存速记');
  await until(() => text().includes('处理进度可在原始资料详情查看'), 'saved result links back to processing status');
  assert.equal(requests[0].body.localOnly, false);

  await click('继续记一条');
  await setInputValue(document.querySelector<HTMLTextAreaElement>('textarea')!, '保密内参只放本地');
  await setChecked(document.querySelector<HTMLInputElement>('.quick-capture-local-only input[type="checkbox"]')!, true);
  await click('仅本地归档');
  await until(() => text().includes('已仅本地归档，未触发外部模型'), 'localOnly result copy');
  assert.equal(requests[1].body.localOnly, true);
});

test('RawDetail renders dual tracks, long-doc segments, D3 pdf actions, stale note guard, meetingOnly zero-request and abort race', async (t) => {
  const raw = makeRaw({ id: uuid(41) });
  const other = makeRaw({ id: uuid(42), title: '另一份资料' });
  const actions: string[] = [];
  let noteMode: 'partial_pdf' | 'ready_note' | 'stale_note' | 'failed_index' = 'partial_pdf';
  let slowResolve: ((res: Response) => void) | undefined;
  let slowSignal: AbortSignal | null | undefined;
  let meetingCalls = 0;

  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/llm/availability') return json({ heavy: { available: true } });
    if (url.includes(uuid(99))) {
      meetingCalls++;
      return errJson('FORBIDDEN', 'must not happen', 403);
    }
    if (url === `/api/raw/${other.id}/note`) {
      slowSignal = init?.signal;
      return new Promise<Response>((resolve) => {
        slowResolve = resolve;
      });
    }
    if (url === `/api/raw/${raw.id}/note`) {
      if (noteMode === 'partial_pdf') {
        return json({
          note: makeNote(raw.id, {
            coverage: {
              totalSegments: 3,
              completedSegments: [0],
              failedSegments: [1],
              missingRanges: [{ segmentIndex: 1, fingerprint: sha('f'), globalStart: 15000, globalEnd: 30000 }],
            },
          }),
          status: makeStatus(raw.id, {
            strategy: 'deep',
            noteStatus: 'partial',
            failedStage: 'pdf_scan',
            error: { code: 'RAW_PDF_SCAN_FAILED', message: '第 5 页识别失败' },
            segments: {
              total: 3,
              completed: 1,
              failed: 1,
              missingRanges: [{ segmentIndex: 1, fingerprint: sha('f'), globalStart: 15000, globalEnd: 30000 }],
            },
            pdfScan: {
              isScanned: true,
              pageCount: 12,
              autoCap: 10,
              recognizedPages: [1, 2, 4, 6, 7, 8, 9, 10],
              unprocessedPages: [11, 12],
              failedPages: [5],
              blankPages: [3],
            },
            availableActions: ['retry_note', 'retry_pdf', 'continue_pdf'],
          }),
        });
      }
      if (noteMode === 'stale_note') {
        return json({
          note: makeNote(raw.id, {
            stale: true,
            bodyRevision: 0,
            facts: [],
            organizedSections: [],
            inferences: [],
            openQuestions: [],
            candidates: [],
          }),
          status: makeStatus(raw.id, { noteStatus: 'idle' }),
        });
      }
      if (noteMode === 'failed_index') {
        return json({
          note: null,
          status: makeStatus(raw.id, {
            noteStatus: 'skipped_no_model',
            indexStatus: {
              ...makeStatus(raw.id).indexStatus,
              ftsStatus: 'failed',
              error: { code: 'IDX', message: '索引异常' },
            },
            availableActions: ['retry_index', 'retry_note'],
          }),
        });
      }
      return json({ note: makeNote(raw.id), status: makeStatus(raw.id, { noteStatus: 'ready' }) });
    }
    if (url === `/api/raw/${raw.id}/pipeline/retry` && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { stage: string };
      actions.push(`retry:${body.stage}`);
      return json(makeStatus(raw.id, { noteStatus: 'ready', availableActions: [] }), 202);
    }
    if (url === `/api/raw/${raw.id}/pipeline/continue-pdf` && init?.method === 'POST') {
      actions.push('continue_pdf');
      return json(makeStatus(raw.id, { noteStatus: 'ready', availableActions: [] }), 202);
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
      />
    </LlmAvailabilityProvider>
  );

  const root = await mount(t, renderDetail(raw, 'p1'));
  await until(
    () =>
      text().includes('已可检索问答') &&
      text().includes('档位：深度') &&
      text().includes('已完成 1 / 3 段') &&
      text().includes('总计 12 页') &&
      text().includes('待按需识别 2 页') &&
      text().includes('继续识别其余扫描页'),
    'dual track with segments and D3 pdf breakdown rendered',
  );

  // Switch to AI note tab and check all 6 sections + no formal wiki button
  await click(document.querySelector<HTMLButtonElement>('#raw-view-tab-note')!);
  await until(
    () =>
      text().includes('① 整理概要与章节') &&
      text().includes('② 来源事实与定位') &&
      text().includes('原文偏移 [0, 8)') &&
      text().includes('扫描页 · 第 2 页') &&
      text().includes('③ 推断与建议') &&
      text().includes('④ 待确认问题') &&
      text().includes('⑤ 覆盖与缺口说明') &&
      text().includes('当前模式未开启自动维护'),
    'all 6 AI note sections rendered',
  );

  await click('继续识别其余扫描页');
  await until(() => actions.includes('continue_pdf'), 'continue_pdf triggered');

  // Re-render partial_pdf to test retry_note and retry_pdf
  await act(async () => root.render(renderDetail(raw, 'p2')));
  await until(() => text().includes('重试整理'), 'retry_note shown');
  await click('重试整理');
  await until(() => actions.includes('retry:note'), 'retry_note triggered');

  await act(async () => root.render(renderDetail(raw, 'p3')));
  await until(() => text().includes('重试失败扫描页'), 'retry_pdf shown');
  await click('重试失败扫描页');
  await until(() => actions.includes('retry:pdf_scan'), 'retry_pdf triggered');

  // Single retry_index button when both indexStatus.ftsStatus=failed and availableActions includes retry_index
  noteMode = 'failed_index';
  await act(async () => root.render(renderDetail(raw, 'p4')));
  await until(() => text().includes('索引失败'), 'index failed shown');
  const retryIdxButtons = [...document.querySelectorAll<HTMLButtonElement>('button')].filter(
    (b) => b.textContent?.trim() === '重试索引',
  );
  assert.equal(retryIdxButtons.length, 1, 'must render only one retry index button');
  await click(retryIdxButtons[0]);
  await until(() => actions.includes('retry:index'), 'retry_index triggered via pipeline endpoint');

  // Stale note warning hides old facts
  noteMode = 'stale_note';
  await act(async () => root.render(renderDetail(raw, 'p5')));
  await until(() => text().includes('AI 来源笔记'), 'note tab visible');
  await click(document.querySelector<HTMLButtonElement>('#raw-view-tab-note')!);
  await until(
    () =>
      text().includes('原文已人工修改，旧来源笔记已失效，不作为当前正文依据') && !text().includes('试点周期为五天。'),
    'stale note alert hides old facts',
  );

  // Switch Raw abort race check
  await act(async () => root.render(renderDetail(other, 'other')));
  await until(() => !!slowSignal, 'slow note request started');
  const meetingRaw = makeRaw({
    id: uuid(99),
    title: '本机受限会议纪要',
    origin: {
      meeting_id: 'm1',
      import_id: 'i1',
      original_sha256: sha('m'),
      processing_policy: 'meeting_local_only',
    } as Raw['origin'],
  });
  await act(async () => root.render(renderDetail(meetingRaw, 'meeting')));
  assert.equal(slowSignal?.aborted, true, 'previous Raw note request aborted on switch');
  await act(async () => {
    slowResolve?.(json({ note: makeNote(other.id), status: makeStatus(other.id) }));
    await delay(0);
  });
  assert.equal(meetingCalls, 0, 'meetingOnly must make zero requests');
  assert.equal(text().includes('华南渠道铺货率'), false, 'stale response must not leak into meeting Raw');
});

test('ImportDialog batch polling continues every 1.5s while visible, pauses when hidden, and stops when ready', async (t) => {
  const r1 = makeRaw({ id: uuid(61), title: 'poll-a.md' });
  const r2 = makeRaw({ id: uuid(62), title: 'poll-b.md' });
  let hidden = false;
  const origVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (hidden ? 'hidden' : 'visible'),
  });
  t.after(() => {
    if (origVisibility) Object.defineProperty(document, 'visibilityState', origVisibility);
  });

  let r1Calls = 0;
  let r2Calls = 0;
  let r1State: RawPipelineStatus['noteStatus'] = 'running';
  let r2Fts: 'pending' | 'ready' = 'pending';

  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/llm/availability') return json({ heavy: { available: true } });
    if (url === '/api/raw/import' && init?.method === 'POST') {
      return json(
        {
          kind: 'batch',
          items: [
            {
              fileName: 'poll-a.md',
              raw: r1,
              asset: {
                id: 'pa',
                fileName: 'poll-a.md',
                format: 'markdown',
                byteSize: 10,
                sha256: sha('a'),
                storedFile: 'poll-a.md',
              },
              extraction: { parser: 'md', note: '', bodyChars: 10 },
            },
            {
              fileName: 'poll-b.md',
              raw: r2,
              asset: {
                id: 'pb',
                fileName: 'poll-b.md',
                format: 'markdown',
                byteSize: 10,
                sha256: sha('b'),
                storedFile: 'poll-b.md',
              },
              extraction: { parser: 'md', note: '', bodyChars: 10 },
            },
          ],
        },
        201,
      );
    }
    if (url === `/api/raw/${r1.id}/pipeline`) {
      r1Calls++;
      return json(makeStatus(r1.id, { noteStatus: r1State, updatedAt: now }));
    }
    if (url === `/api/raw/${r2.id}/pipeline`) {
      r2Calls++;
      return json(
        makeStatus(r2.id, {
          noteStatus: 'ready',
          indexStatus: { ...makeStatus(r2.id).indexStatus, ftsStatus: r2Fts },
          updatedAt: now,
        }),
      );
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
      <ImportDialog onClose={noop} onCommitted={asyncNoop} onOpen={noop} />
    </LlmAvailabilityProvider>,
  );
  await act(async () => {
    [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      .find((el) => el.textContent?.includes('上传文件'))!
      .click();
  });
  await flush();
  const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  await setFiles(fileInput, [
    new File(['a'], 'poll-a.md', { type: 'text/markdown' }),
    new File(['b'], 'poll-b.md', { type: 'text/markdown' }),
  ]);
  await act(async () => {
    button('导入 2 个文件并自动整理').click();
  });
  await flush();

  assert.equal(r1Calls, 1, 'initial poll fetches row 1');
  assert.equal(r2Calls, 1, 'initial poll fetches row 2');

  // Visible page keeps polling every ~1.5s while running / fts pending
  await advance(1500);
  assert.equal(r1Calls, 2, 'second poll fires after 1.5s while running');
  assert.equal(r2Calls, 2, 'second poll fires after 1.5s while ftsStatus is pending');
  await advance(1500);
  assert.equal(r1Calls, 3, 'third poll fires after another 1.5s');
  assert.equal(r2Calls, 3, 'third poll fires after another 1.5s');

  // Hidden page pauses polling
  await act(async () => {
    hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await advance(6000);
  assert.equal(r1Calls, 3, 'hidden page must pause polling');
  assert.equal(r2Calls, 3, 'hidden page must pause polling');

  // Becoming visible resumes immediately; once both converge to ready, polling stops
  r1State = 'ready';
  r2Fts = 'ready';
  await act(async () => {
    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await flush();
  assert.equal(r1Calls, 4, 'resuming visibility polls immediately');
  assert.equal(r2Calls, 4, 'resuming visibility polls immediately');

  await advance(6000);
  assert.equal(r1Calls, 4, 'polling stops once all rows converge to ready');
  assert.equal(r2Calls, 4, 'polling stops once all rows converge to ready');
});

test('RawPage syncs left-list pipeline badge immediately when RawDetail retries or refreshes status', async (t) => {
  const raw = makeRaw({ id: uuid(71), title: '同步测试资料' });
  let phase: 'failed' | 'ready' = 'failed';

  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/llm/availability') return json({ heavy: { available: true } });
    if (url === '/api/knowledge-workflows') return json({ items: [] });
    if (url === '/api/raw/pipeline') {
      return json({
        items: [
          makeStatus(raw.id, {
            noteStatus: 'failed',
            failedStage: 'note',
            availableActions: ['retry_note'],
            updatedAt: '2026-12-24T08:00:00.000Z',
          }),
        ],
      });
    }
    if (url === `/api/raw/${raw.id}`) return json(raw);
    if (url === `/api/raw/${raw.id}/note`) {
      if (phase === 'failed') {
        return json({
          note: null,
          status: makeStatus(raw.id, {
            noteStatus: 'failed',
            failedStage: 'note',
            error: { code: 'LLM_ERR', message: '整理失败' },
            availableActions: ['retry_note'],
            updatedAt: '2026-12-24T08:00:00.000Z',
          }),
        });
      }
      return json({
        note: makeNote(raw.id),
        status: makeStatus(raw.id, {
          noteStatus: 'ready',
          availableActions: [],
          updatedAt: '2026-12-24T08:00:05.000Z',
        }),
      });
    }
    if (url === `/api/raw/${raw.id}/pipeline/retry` && init?.method === 'POST') {
      phase = 'ready';
      return json(
        makeStatus(raw.id, {
          noteStatus: 'ready',
          availableActions: [],
          updatedAt: '2026-12-24T08:00:05.000Z',
        }),
        202,
      );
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
        onRefresh={asyncNoop}
      />
    </LlmAvailabilityProvider>,
  );

  const listPanel = () => document.querySelector('.raw-list-panel')?.textContent ?? '';
  await until(() => listPanel().includes('笔记整理失败') && text().includes('重试整理'), 'initial failed badge shown');
  await click('重试整理');
  await until(
    () => listPanel().includes('笔记已完成') && !listPanel().includes('笔记整理失败'),
    'left list badge updates immediately after detail retry',
  );
});
