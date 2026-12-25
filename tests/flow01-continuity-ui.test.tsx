import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import type { Prompt } from '../app/api';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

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
  KeyboardEvent: window.KeyboardEvent,
  Node: window.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
window.HTMLElement.prototype.scrollIntoView = () => {};
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { App } = await import('../app/App.tsx');
const { InspectorDrawer, inspectSource } = await import('../app/components/InspectorDrawer.tsx');
const { ProductBlueprintPage } = await import('../app/pages/ProductBlueprintPage.tsx');
const { WikiQuestionPanel } = await import('../app/components/WikiQuestionPanel.tsx');
const { wikiQuestionResumeKey, wikiQuestionTrackedKey } = await import('../app/api/wiki.ts');

const id = (n: number) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const noop = () => {};
const json = (value: unknown, status = 200) => Response.json(value, { status });
const denied = (status: number) => json({ error: { code: 'RESTRICTED', message: '' } }, status);
const text = () => document.body.textContent ?? '';
const clock = '2026-12-14T00:00:00.000Z';
const fallback = (url: string) => {
  if (url.startsWith('/api/raw?')) return json({ items: [] });
  if (url === '/api/llm/config') return json({ enabled: true });
  if (url === '/api/stats')
    return json({
      rawCount: 0,
      wikiCount: 0,
      thisWeekNewCount: 0,
      pendingConfirmationCount: 0,
      openAuditCount: 0,
      promptCount: 0,
      weekStartsOn: '',
    });
  if (
    url.includes('/versions') ||
    url.includes('/feedback') ||
    /\/(wiki|work-items|raw-processing|drafts)([?]|$)/.test(url)
  )
    return json({ items: [], categoryCounts: {} });
  return denied(404);
};
async function until(check: () => unknown, label: string) {
  for (let i = 0; i < 130; i++) {
    if (check()) return;
    await act(async () => delay(20));
  }
  assert.fail(label);
}
function element<T extends HTMLElement = HTMLElement>(query: string): T {
  const node = document.querySelector<T>(query);
  assert(node, query);
  return node;
}
function button(label: string, selector = 'button') {
  const node = [...document.querySelectorAll<HTMLButtonElement>(selector)].find((b) => b.textContent?.trim() === label);
  assert(node, label);
  return node;
}
const click = (node: HTMLElement | string) =>
  act(async () => {
    const target = typeof node === 'string' ? button(node) : node;
    target.focus();
    target.click();
    await delay(0);
  });
const nav = (label: string) => click(button(label, '.nav-item'));
const change = (node: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value')!.set!.call(node, value);
    node.dispatchEvent(new window.Event(node.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
async function mount(t: TestContext, content: React.ReactNode, page = 'home', search = '/') {
  window.sessionStorage.clear();
  window.history.replaceState({ appPage: page }, '', search);
  const root = createRoot(element('#root'));
  await act(async () => root.render(content));
  t.after(async () => act(async () => root.unmount()));
  return root;
}
test.after(() => dom.window.close());

test('Inspector restores the original editor selection and outer scroll after nested previews and denies stale content', async (t) => {
  const late = deferred<Response>();
  t.mock.method(globalThis, 'fetch', async (url: unknown) =>
    String(url).includes(id(1))
      ? json({ title: '旧来源', body: '合成原句在此' })
      : String(url).includes(id(2))
        ? late.promise
        : denied(403),
  );
  await mount(
    t,
    <>
      <main className="main">
        <textarea defaultValue="未提交编辑" />
        <button type="button">触发</button>
      </main>
      <InspectorDrawer />
    </>,
  );
  const editor = element<HTMLTextAreaElement>('textarea');
  const main = element('.main');
  editor.focus();
  editor.setSelectionRange(1, 4);
  main.scrollTop = 270;
  main.scrollLeft = 12;
  button('触发').focus();
  await act(async () => {
    inspectSource({ kind: 'raw', id: id(1), quote: '原句', start: 2 });
  });
  assert.equal(element('mark').textContent, '原句');
  await act(async () => {
    inspectSource({ kind: 'wiki', id: id(2) });
  });
  assert(!text().includes('合成原句在此'));
  await act(async () => {
    inspectSource({ kind: 'raw', id: id(3) });
  });
  await act(async () => late.resolve(json({ title: '迟到记录', body: '不应覆盖当前来源' })));
  assert.match(element('[role=alert]').textContent!, /来源/);
  assert(!text().includes('迟到记录'));
  main.scrollTop = 0;
  main.scrollLeft = 0;
  await click('关闭');
  assert.equal(document.activeElement, editor);
  assert.deepEqual([editor.selectionStart, editor.selectionEnd, main.scrollTop, main.scrollLeft], [1, 4, 270, 12]);
  assert.equal(editor.value, '未提交编辑');
});

test('Prompt stays on dirty tab and cancels browser back with the full latest entry, while copying clears the leave guard', async (t) => {
  const prompt: Prompt = {
    id: id(10),
    name: '合成模板',
    category: 'customer',
    body: '合成 {{变量}}',
    variables: ['变量'],
    scenario: '',
    inputRequirements: '',
    outputRequirements: '',
    relatedWikiIds: [id(11)],
    examples: '',
    tags: [],
    favorite: false,
    createdAt: clock,
    updatedAt: clock,
    version: 1,
    source: 'manual',
  };
  const writes: string[] = [];
  const copied: string[] = [];
  Object.defineProperty(window.navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (value: string) => copied.push(value) },
  });
  const confirm = t.mock.method(window, 'confirm', () => false);
  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (init?.method && init.method !== 'GET') writes.push(url);
    if (url === '/api/prompts/schema') return json({ categories: [{ id: 'customer', label: '客户' }] });
    if (url === '/api/prompts' || url.startsWith('/api/prompts?'))
      return json({ items: [prompt], categoryCounts: { customer: 1 } });
    if (url === '/api/prompts/' + prompt.id)
      return json({ prompt, wikiLinks: [{ id: id(11), title: '关联依据', status: 'resolved' }] });
    if (url === '/api/wiki/' + id(11)) return json({ title: '关联依据', body: '合成Wiki依据正文' });
    if (url.endsWith('/render')) return json({ id: prompt.id, version: 1, body: '合成 示例', missingVariables: [] });
    return fallback(url);
  });
  await mount(t, <App />, 'prompt');
  await until(() => document.querySelector('.prompt-list-item'), 'Prompt list');
  await click(element('.prompt-list-item'));
  await until(() => document.querySelector('.prompt-fields input'), 'variable field');
  const variable = element<HTMLInputElement>('.prompt-fields input');
  variable.focus();
  await change(variable, '示例');
  variable.setSelectionRange(0, 1);
  await click('打开 Wiki ›');
  assert.match(element('.source-inspector').textContent!, /合成Wiki依据正文/);
  await click(button('关闭', '.source-inspector button'));
  assert.equal(variable.value, '示例');
  assert.equal(document.activeElement, variable);
  await click(button('生成', '.prompt-tabs button'));
  await nav('今日工作');
  assert.equal(confirm.mock.callCount(), 2);
  assert.equal(element<HTMLInputElement>('.prompt-fields input').value, '示例');
  assert.equal(window.dispatchEvent(new window.Event('beforeunload', { cancelable: true })), false);
  window.history.replaceState({ appPage: 'home' }, '', '/?previous=1');
  const state = { appPage: 'prompt', extra: { kept: 7 } };
  window.history.pushState(state, '', '/?latest=1#keep');
  let propagated = false;
  const sawPop = () => {
    propagated = true;
  };
  window.addEventListener('popstate', sawPop, { once: true });
  await act(async () => {
    window.history.back();
    await delay(60);
  });
  window.removeEventListener('popstate', sawPop);
  assert.equal(confirm.mock.callCount(), 3);
  assert.equal(propagated, false);
  assert.deepEqual(window.history.state, state);
  assert.equal(window.location.search + window.location.hash, '?latest=1#keep');
  await click('生成最终正文');
  await click('复制最终正文');
  assert.deepEqual(copied, ['合成 示例']);
  assert.equal(window.dispatchEvent(new window.Event('beforeunload', { cancelable: true })), true);
  await nav('今日工作');
  assert.equal(confirm.mock.callCount(), 3);
  assert.deepEqual(
    writes.filter((url) => !url.startsWith('/api/news/')),
    ['/api/prompts/' + prompt.id + '/render'],
  );
});

test('Maintenance verifies evidence without disabling the editor and guards overlay returns until editing is cancelled', async (t) => {
  const draftId = id(51),
    rawId = id(52),
    answerId = id(53),
    evidenceId = id(54);
  const citation = {
    id: evidenceId,
    kind: 'raw',
    title: '合成来源',
    recordId: rawId,
    quote: '合成原句',
    start: 0,
    end: 4,
    bodySha256: 'a'.repeat(64),
    rawIds: [rawId],
    manualWikiIds: [],
  };
  const draft = {
    id: draftId,
    revision: 1,
    status: 'pending_confirmation',
    pages: [],
    input: {
      kind: 'question_answer',
      resultId: answerId,
      question: '合成问题',
      citations: [citation],
      preview: { conclusion: '合成结论', inferences: '' },
      rawSnapshots: [],
    },
    maintenance: {
      context: [],
      changes: [
        {
          changeId: 'change',
          action: 'create',
          decision: 'defer',
          candidate: { title: '合成维护候选', body: '候选原正文', sources: [rawId], knowledge_status: 'ai_organized' },
          reason: '核验',
          questions: [],
          summary: [],
          dependsOn: [],
        },
      ],
    },
  };
  const action = {
    id: draftId,
    kind: 'draft',
    title: '合成行动事项',
    problem: '待核',
    result: '草稿',
    action: '查看合成草稿',
    target: { draftId },
    versionToken: 'v1',
    updatedAt: clock,
  };
  const evidence = deferred<Response>();
  const confirm = t.mock.method(window, 'confirm', () => false);
  const writes: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (init?.method && init.method !== 'GET' && !url.startsWith('/api/news/')) writes.push(url);
    if (url === '/api/home/actions') return json({ items: [action], sources: { draft: { status: 'ok' } } });
    if (url.startsWith('/api/home/actions/draft/')) return json(action);
    if (url === '/api/drafts/' + draftId) return json(draft);
    if (url.endsWith('/citations/' + evidenceId)) return evidence.promise;
    if (url === '/api/raw/' + rawId + '?inspector=true') return json({ title: '合成来源', body: '合成原句。' });
    return fallback(url);
  });
  await mount(t, <App />);
  await until(
    () => [...document.querySelectorAll('button')].some((item) => item.textContent?.trim() === '查看合成草稿'),
    'home draft action',
  );
  await click('查看合成草稿');
  await until(() => text().includes('编辑候选正文'), 'loaded maintenance editor');
  await click('编辑候选正文');
  const editor = element<HTMLTextAreaElement>('.draft-page textarea');
  editor.focus();
  await change(editor, '未提交的候选正文');
  editor.setSelectionRange(1, 4);
  const sourceButton = button('打开真实依据');
  sourceButton.closest('details')!.open = true;
  await click(sourceButton);
  assert.equal(editor.disabled, false);
  await act(async () => evidence.resolve(json(citation)));
  assert.equal(element('.source-inspector mark').textContent, '合成原句');
  await click(button('关闭', '.source-inspector button'));
  assert.equal(document.activeElement, editor);
  assert.deepEqual([editor.selectionStart, editor.selectionEnd], [1, 4]);
  await nav('今日工作');
  await click(element('.breadcrumb-back'));
  await click('返回工作台');
  assert.equal(confirm.mock.callCount(), 3);
  assert.equal(editor.value, '未提交的候选正文');
  await click('取消编辑');
  await nav('今日工作');
  assert.equal(confirm.mock.callCount(), 3);
  assert.deepEqual(writes, []);
});

test('Workflow evidence is read-only and explicit discard bypasses the dirty return guard', async (t) => {
  const workflowId = id(55),
    rawId = id(56);
  const action = {
    id: workflowId,
    kind: 'workflow',
    title: '合成工作流事项',
    problem: '待核',
    result: '草稿',
    action: '查看合成工作流',
    target: { workflowId },
    versionToken: 'v1',
    updatedAt: clock,
  };
  const workflow = {
    id: workflowId,
    title: '合成综合草稿',
    kind: 'synthesis',
    revision: 1,
    status: 'pending_confirmation',
    provider: { name: 'fixture', model: 'fixture' },
    sections: {
      newSource: '',
      agreement: [],
      suggestedAdditions: [],
      conflicts: [],
      inferences: [],
      openQuestions: [],
      sourceList: [],
    },
    sources: [],
    rawSnapshots: [],
    evidence: [{ rawId, section: '一致观点', start: 0, end: 4, quote: '合成原句' }],
  };
  const confirm = t.mock.method(window, 'confirm', () => false);
  let discards = 0;
  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/home/actions') return json({ items: [action], sources: { workflow: { status: 'ok' } } });
    if (url.startsWith('/api/home/actions/workflow/')) return json(action);
    if (url.endsWith('/workflows/' + workflowId)) {
      if (init?.method === 'DELETE') discards++;
      return json(workflow);
    }
    if (url === '/api/raw/' + rawId + '?inspector=true') return json({ title: '合成来源', body: '合成原句' });
    return fallback(url);
  });
  await mount(t, <App />);
  await until(
    () => [...document.querySelectorAll('button')].some((item) => item.textContent?.trim() === '查看合成工作流'),
    'home workflow action',
  );
  await click('查看合成工作流');
  await until(() => document.querySelector('.workflow-page input'), 'workflow loaded');
  const field = element<HTMLInputElement>('.workflow-page input');
  await change(field, '未保存工作流标题');
  await click('打开原句');
  assert.match(element('.source-inspector').textContent!, /合成原句/);
  await click(button('关闭', '.source-inspector button'));
  await click(element('.breadcrumb-back'));
  assert.equal(confirm.mock.callCount(), 1);
  assert.equal(field.value, '未保存工作流标题');
  await click('放弃');
  assert.equal(discards, 1);
  assert.equal(confirm.mock.callCount(), 1);
  assert(!document.querySelector('.workflow-page'));
});

const bp = (n: number, title: string) => ({
  id: id(n),
  title,
  status: 'exploring',
  revision: 1,
  oneLiner: '',
  context: { background: '', businessGoal: '', constraints: '' },
  links: { rawIds: [], wikiIds: [], workItemIds: [] },
  personas: [],
  scenarios: [],
  pains: [],
  alternatives: [],
  values: [],
  features: [],
  vision: { northStar: '', targetScope: '', outOfScope: '', metrics: [], risks: [] },
  milestones: [],
  updatedAt: clock,
});
const bpSources = { raw: [{ id: id(8), title: '合成资料' }], wiki: [], workItems: [] };
const detail = (blueprint: ReturnType<typeof bp>) => ({ blueprint, sources: bpSources, checks: [] });
const StudioPage = () => <ProductBlueprintPage onBusyChange={noop} onDirtyChange={noop} onOpenRaw={noop} />;
const studioBrief = () => element<HTMLTextAreaElement>('.pb-studio textarea');
const chooseRound = (value: string) => {
  const label = [...document.querySelectorAll('.pb-studio label')].find((l) =>
    l.textContent?.startsWith('历史生成轮次'),
  );
  const select = label?.querySelector('select');
  assert(select, '历史生成轮次');
  return change(select, value);
};

test('Studio preserves each blueprint and round across section, weekly plan, cancellation and a second reopen', async (t) => {
  window.localStorage.clear();
  const a = bp(20, '合成构想甲');
  const b = bp(21, '合成构想乙');
  const first = id(22),
    second = id(23),
    cancelled = id(24);
  const question = { id: id(25), kind: 'question', status: 'ready', data: { text: '合成候选项' } };
  const evidence = {
    id: id(26),
    kind: 'pain',
    status: 'evidence_pending',
    data: { kind: 'fact', text: '合成待核事实' },
  };
  const run = (id: string) => ({
    id,
    status: id === cancelled ? 'cancelled' : 'completed',
    rejected: 0,
    items: id === cancelled ? [] : [question, evidence],
    selectedRawIds: [id === first || id === second ? bpSources.raw[0].id : ''],
    baseRevision: 1,
  });
  let lists = 0;
  let cancelledStream = false;
  const confirm = t.mock.method(window, 'confirm', () => assert.fail('Studio state should not guard internal tabs'));
  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/session')) return json({ writeToken: 'fixture' });
    if (url === '/api/product-blueprints') return json({ items: [a, b] });
    if (url.startsWith('/api/product-blueprints/sources')) return json(bpSources);
    if (url.endsWith('/' + a.id)) return json(detail(a));
    if (url.endsWith('/' + b.id)) return json(detail(b));
    if (url.endsWith('/ai-runs-v2')) {
      lists++;
      return json({
        items: url.includes(a.id)
          ? (cancelledStream ? [cancelled, second, first] : [first, second]).map((id) => ({
              id,
              capability: 'synthesize_draft',
              accessible: true,
              itemCount: run(id).items.length,
              status: run(id).status,
            }))
          : [],
      });
    }
    if (url.includes('/ai-runs-v2/')) return json(run(url.split('/').at(-1)!));
    if (url.endsWith('/ai-runs/stream'))
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: 'start', runId: cancelled }) + '\n'));
            init?.signal?.addEventListener('abort', () => {
              cancelledStream = true;
              controller.error(new DOMException('cancelled', 'AbortError'));
            });
          },
        }),
      );
    return fallback(url);
  });
  await mount(t, <StudioPage />, 'blueprint', '/?blueprint=' + a.id);
  await until(() => text().includes('合成待核事实'), 'initial historical round');
  await change(studioBrief(), '甲的未提交 Studio 简报');
  await change(
    element<HTMLInputElement>('.pb-studio details input[type=text], .pb-studio details input:not([type])'),
    '合成',
  );
  await click(element('.pb-studio details input[type=checkbox]'));
  await click(element('.pb-studio .pb-card input[type=checkbox]:not([disabled])'));
  await change(element<HTMLTextAreaElement>('.pb-studio .pb-card textarea'), '甲轮手改');
  await chooseRound(second);
  await until(() => document.querySelector('.pb-studio .pb-card textarea'), 'second round');
  assert.equal(element<HTMLTextAreaElement>('.pb-studio .pb-card textarea').value, '');
  assert.equal(element<HTMLInputElement>('.pb-studio .pb-card input[type=checkbox]:not([disabled])').checked, false);
  await change(element<HTMLTextAreaElement>('.pb-studio .pb-card textarea'), '乙轮手改');
  await chooseRound(first);
  await until(() => document.querySelector('.pb-studio .pb-card textarea'), 'first round restored');
  assert.equal(element<HTMLTextAreaElement>('.pb-studio .pb-card textarea').value, '甲轮手改');
  assert.equal(element<HTMLInputElement>('.pb-studio .pb-card input[type=checkbox]:not([disabled])').checked, true);
  await click('假设验证');
  await click('产品全景画布');
  assert.equal(studioBrief().value, '甲的未提交 Studio 简报');
  await click('周计划');
  await click('产品构想');
  await until(
    () => document.querySelector<HTMLTextAreaElement>('.pb-studio textarea')?.value === '甲的未提交 Studio 简报',
    'brief preserved after weekly tab',
  );
  await click('返回列表');
  await click(element('.pb-list-item:nth-of-type(2)'));
  await until(() => text().includes('修订 1'), 'open second blueprint');
  assert.equal(studioBrief().value, '');
  await change(studioBrief(), '乙的简报');
  await click('返回列表');
  await click(element('.pb-list-item'));
  await until(
    () => document.querySelector<HTMLTextAreaElement>('.pb-studio textarea')?.value === '甲的未提交 Studio 简报',
    'blueprint isolation',
  );
  const before = lists;
  await click('基于当前内容继续深化');
  await click('取消生成');
  await until(() => text().includes('切回最近已完成轮次'), 'cancelled round fallback');
  assert(lists > before);
  await click('切回最近已完成轮次');
  await until(() => document.querySelector('.pb-studio .pb-card textarea'), 'recover completed after cancel');
  assert.equal(element<HTMLTextAreaElement>('.pb-studio .pb-card textarea').value, '乙轮手改');
  await click('切换旧表单');
  await click('产品全景画布');
  await until(() => document.querySelector('.pb-studio .pb-card textarea'), 'second reopen');
  assert.equal(element<HTMLTextAreaElement>('.pb-studio .pb-card textarea').value, '乙轮手改');
  assert.equal(confirm.mock.callCount(), 0);
  assert.equal(window.localStorage.length, 1);
  const pointers: Array<{ kind: string; id: string; accessedAt: number }> = JSON.parse(
    window.localStorage.getItem('aipm.recentTargets')!,
  );
  assert.deepEqual(new Set(pointers.map(({ id }) => id)), new Set([a.id, b.id]));
  for (const pointer of pointers) {
    assert.equal(pointer.kind, 'blueprint');
    assert.equal(typeof pointer.accessedAt, 'number');
    assert.deepEqual(Object.keys(pointer).sort(), ['accessedAt', 'id', 'kind']);
  }
});

test('Studio inline create migrates the draft while a pending old deep link cannot replace or abort the stream', async (t) => {
  const created = bp(29, '内联创建');
  const late = deferred<Response>();
  let signal: AbortSignal | null | undefined;
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/' + id(28))) return late.promise;
    if (url.endsWith('/session')) return json({ writeToken: 'fixture' });
    if (url.startsWith('/api/product-blueprints/sources')) return json(bpSources);
    if (url === '/api/product-blueprints' && init?.method === 'POST') return json(detail(created), 201);
    if (url.endsWith('/ai-runs/stream')) {
      assert(url.includes(created.id));
      signal = init?.signal;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller;
          },
        }),
      );
    }
    if (url === '/api/product-blueprints' || url.endsWith('/ai-runs-v2')) return json({ items: [] });
    return fallback(url);
  });
  await mount(t, <StudioPage />, 'blueprint', '/?blueprint=' + id(28));
  await change(studioBrief(), '起初未关联构想的合成简报');
  await click('生成构想草稿');
  await until(() => stream, 'new blueprint stream');
  await act(async () => late.resolve(json(detail(bp(28, '迟到的旧构想')))));
  assert(!text().includes('迟到的旧构想'));
  assert.equal(signal?.aborted, false);
  assert.equal(studioBrief().value, '起初未关联构想的合成简报');
  assert.equal(new URLSearchParams(window.location.search).get('blueprint'), created.id);
  await act(async () => {
    stream!.enqueue(new TextEncoder().encode(JSON.stringify({ type: 'done', runId: id(30), rejected: 0 }) + '\n'));
    stream!.close();
  });
  await until(() => text().includes('生成完成，可核对并采纳'), 'inline generation completed');
  await click('返回列表');
  assert.equal(studioBrief().value, '');
});

const answerBase = {
  revision: 1,
  candidateWikiIds: [],
  readWiki: [],
  readRaw: [],
  rawSnapshots: [],
  usedWikiIds: [],
  usedRawIds: [],
  independentRawIds: [],
  manualWikiIds: [],
  saves: [],
  attempts: 1,
  citations: [],
};
const previous = {
  ...answerBase,
  id: id(41),
  question: '先前合成问题',
  status: 'completed',
  stage: 'completed',
  sections: [{ id: 'history', kind: 'inference', text: '最近成功答案正文', citationIds: [] }],
};
const questionField = () => element<HTMLTextAreaElement>('textarea[aria-label="知识库问题"]');
const isAsk = () => document.querySelector('#wiki-tab-ask')?.getAttribute('aria-selected') === 'true';

test('Wiki returns to the tracked question twice, polls through first-write 404 and previews history without another POST', async (t) => {
  let tracked = '',
    gets = 0,
    posts = 0,
    currentReads = 0;
  let phase = 'running';
  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/knowledge/answers' && init?.method === 'POST') {
      posts++;
      tracked = JSON.parse(String(init.body)).requestId;
      return new Promise<Response>((_resolve, reject) =>
        init.signal?.addEventListener('abort', () => reject(new DOMException('closed', 'AbortError'))),
      );
    }
    if (url.endsWith('/answers/current')) {
      currentReads++;
      return json(null);
    }
    if (url.includes('/answers?')) return json({ items: [previous], latestSuccessfulId: previous.id });
    if (url.endsWith('/' + previous.id)) return json(previous);
    if (tracked && url.endsWith('/' + tracked)) {
      gets++;
      if (gets < 3) return denied(404);
      return json({
        ...answerBase,
        id: tracked,
        question: '合成进行中的问题',
        status: phase,
        stage: phase === 'running' ? 'answering' : 'completed',
        sections:
          phase === 'running' ? [] : [{ id: 'done', kind: 'inference', text: '原请求完成的答案', citationIds: [] }],
      });
    }
    return fallback(url);
  });
  await mount(t, <App />, 'wiki');
  await until(() => document.querySelector('#wiki-tab-ask'), 'knowledge tabs');
  await click(element('#wiki-tab-ask'));
  await change(questionField(), '合成进行中的问题');
  await click('提问');
  assert.equal(posts, 1);
  assert.equal(window.sessionStorage.getItem(wikiQuestionTrackedKey), tracked);
  assert.equal(gets, 0, 'local ask does not poll before leaving the page');
  await nav('今日工作');
  await nav('Wiki资料库');
  await until(
    () => document.querySelector('#wiki-tab-hub')?.getAttribute('aria-selected') === 'true',
    'library opens overview',
  );
  await click(element('#wiki-tab-ask'));
  assert(isAsk());
  await until(() => text().includes('正在依据已读资料生成回答'), 'polled through first-write 404');
  assert.equal(currentReads, 1);
  assert.equal(button('提问').disabled, true);
  await change(questionField(), '另一条手动输入的问题');
  await click('先前合成问题');
  await until(() => text().includes('历史问答 · 只读'), 'history preview');
  const before = gets;
  await until(() => gets > before, 'poll continues when viewing history');
  assert.equal(questionField().value, '另一条手动输入的问题');
  await click('回到当前进行中的问答');
  assert.equal(questionField().value, '另一条手动输入的问题');
  await nav('今日工作');
  phase = 'completed';
  await nav('Wiki资料库');
  await until(
    () => document.querySelector('#wiki-tab-hub')?.getAttribute('aria-selected') === 'true',
    'library opens overview again',
  );
  await click(element('#wiki-tab-ask'));
  await until(() => isAsk() && text().includes('原请求完成的答案'), 'terminal answer from second return');
  assert.equal(posts, 1);
  assert.equal(window.sessionStorage.getItem(wikiQuestionResumeKey), null);
  assert(!JSON.stringify(window.sessionStorage).includes('合成进行中的问题'));
});

test('Wiki differentiates failure, interruption and revocation, preserving the last verified success and clearing old content', async (t) => {
  const tracked = id(42);
  const result = {
    ...previous,
    id: tracked,
    question: '当前合成问题',
    sections: [{ id: 'current', kind: 'inference', text: '后来撤权的正文', citationIds: [] }],
  };
  let mode = 'finished';
  let posts = 0;
  t.mock.method(globalThis, 'fetch', async (url: unknown, init?: RequestInit) => {
    if (init?.method === 'POST') posts++;
    const input = String(url);
    if (input.endsWith('/answers/current')) return json(null);
    if (input.includes('/answers?')) return json({ items: [previous], latestSuccessfulId: previous.id });
    if (input.endsWith('/' + previous.id)) return json(previous);
    if (input.endsWith('/' + tracked)) {
      if (mode === '403' || mode === '409') return denied(Number(mode));
      if (mode === 'finished') return json(result);
      return json({
        ...result,
        status: 'failed',
        stage: 'failed',
        sections: [],
        error: { code: mode, message: '合成问答失败' },
      });
    }
    return fallback(input);
  });
  const panel = (reviewChange: number) => (
    <WikiQuestionPanel reviewChange={reviewChange} onOpenDraft={noop} onOpenRaw={noop} onOpenWiki={noop} />
  );
  const root = await mount(t, panel(0));
  await act(async () => root.render(null));
  window.sessionStorage.setItem(wikiQuestionTrackedKey, tracked);
  await act(async () => root.render(panel(1)));
  await until(() => text().includes('后来撤权的正文'), 'original authorized answer');
  mode = '403';
  await act(async () => root.render(panel(2)));
  assert.match(text(), /问答来源受限/);
  assert(!text().includes('后来撤权的正文'));
  assert.match(text(), /最近成功答案正文/);
  for (const [turn, code, expected] of [
    [3, '409', /问答来源受限/],
    [4, 'ANSWER_INTERRUPTED', /服务中断/],
    [5, 'MODEL_FAILURE', /回答失败/],
  ] as const) {
    mode = code;
    await act(async () => root.render(null));
    await act(async () => root.render(panel(turn)));
    assert.match(text(), expected);
    assert.match(text(), /最近成功答案正文/);
  }
  assert.equal(posts, 0);
});

test('Wiki rechecks a selected older answer when the hidden ask tab becomes visible', async (t) => {
  const older = {
    ...previous,
    id: id(43),
    question: '较早的合成问题',
    sections: [{ id: 'older', kind: 'inference', text: '撤权后不得保留的正文', citationIds: [] }],
  };
  let revoked = false;
  let reads = 0;
  let posts = 0;
  const revokedRead = deferred<Response>();
  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/knowledge/answers' && init?.method === 'POST') posts++;
    if (url.endsWith('/answers/current')) return json(null);
    if (url.includes('/answers?'))
      return json({ items: revoked ? [previous] : [previous, older], latestSuccessfulId: previous.id });
    if (url.endsWith('/' + previous.id)) return json(previous);
    if (url.endsWith('/' + older.id)) {
      reads++;
      return revoked ? revokedRead.promise : json(older);
    }
    return fallback(url);
  });
  await mount(t, <App />, 'wiki');
  await until(() => document.querySelector('#wiki-tab-ask'), 'knowledge tabs');
  await click(element('#wiki-tab-ask'));
  await until(() => text().includes(older.question), 'older answer summary');
  await click(older.question);
  await until(() => text().includes(older.sections[0].text), 'authorized older answer');
  const panel = element('#wiki-view-ask');
  await click(element('#wiki-tab-overview'));
  assert.equal(panel.hidden, true);
  revoked = true;
  await click(element('#wiki-tab-ask'));
  await until(() => reads === 2, 'selected history rechecked');
  assert.equal(element('#wiki-view-ask'), panel);
  assert(!panel.textContent?.includes(older.sections[0].text), 'cached text hidden during recheck');
  await act(async () => revokedRead.resolve(denied(403)));
  await until(() => /历史问答来源受限/.test(text()) && text().includes('最近成功答案正文'), 'alert and fallback');
  assert(!panel.textContent?.includes(older.sections[0].text));
  assert(!panel.textContent?.includes(older.question));
  assert.equal(posts, 0);
});

test('A local wiki stream sends no detail GET before start or during streaming', async (t) => {
  let tracked = '';
  let posts = 0;
  let details = 0;
  let persisted = false;
  const openStream = deferred<Response>();
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      stream = controller;
    },
  });
  const result = () => ({
    ...previous,
    id: tracked,
    question: '本次合成问题',
    sections: [{ id: 'new', kind: 'inference', text: '新回答已完成', citationIds: [] }],
  });
  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/knowledge/answers' && init?.method === 'POST') {
      posts++;
      tracked = JSON.parse(String(init.body)).requestId;
      return openStream.promise;
    }
    if (url.endsWith('/answers/current')) return json(null);
    if (url.includes('/answers?')) return json({ items: [], latestSuccessfulId: null });
    if (tracked && url.endsWith('/' + tracked)) {
      details++;
      return persisted ? json(result()) : denied(404);
    }
    return fallback(url);
  });
  await mount(t, <WikiQuestionPanel onOpenDraft={noop} onOpenRaw={noop} onOpenWiki={noop} />);
  await change(questionField(), '本次合成问题');
  await click('提问');
  await act(async () => delay(450));
  assert.equal(posts, 1);
  assert.equal(details, 0, 'no GET before the POST response');
  const send = (event: object) => stream.enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n'));
  await act(async () => {
    openStream.resolve(new Response(body, { headers: { 'content-type': 'application/x-ndjson' } }));
    send({ type: 'start' });
    send({ type: 'section', text: '流中草稿' });
  });
  await until(() => text().includes('流中草稿'), 'stream section rendered');
  assert.equal(details, 0, 'start alone does not prove persistence');
  await act(async () => {
    persisted = true;
    send({ type: 'done', answer: result() });
    stream.close();
  });
  await until(() => details === 1 && text().includes('新回答已完成'), 'persisted answer read');
  assert.equal(posts, 1);
});
