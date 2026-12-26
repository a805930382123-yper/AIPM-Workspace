import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<main></main>', { url: 'http://localhost/', pretendToBeVisual: true });
for (const [name, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, name, { configurable: true, value });

const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { HomePage } = await import('../app/pages/HomePage.tsx');
const { useAutomationPolling } = await import('../app/pages/automation/useAutomationPolling.ts');
const candidate = '/api/automation/candidates';
let hidden = false;
Object.defineProperty(document, 'visibilityState', { get: () => (hidden ? 'hidden' : 'visible') });
const visibility = (value: boolean) =>
  act(async () => {
    hidden = value;
    document.dispatchEvent(new dom.window.Event('visibilitychange'));
  });
test.after(() => dom.window.close());

test('PERF01 Home requests four Wiki previews and resumes polling even while an aborted request settles', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const root = createRoot(document.querySelector('main')!);
  let mounted = true;
  t.after(async () => {
    if (mounted) await act(async () => root.unmount());
  });
  const urls: string[] = [];
  let pendingSignal: AbortSignal | null | undefined;
  let finishAborted = () => {};
  let failNext = false;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const route = String(input);
    urls.push(route);
    if (route === candidate) {
      if (urls.filter((url) => url === candidate).length === 2) {
        pendingSignal = init?.signal;
        return new Promise<Response>((_resolve, reject) => {
          finishAborted = () => reject(new DOMException('aborted', 'AbortError'));
        });
      }
      if (failNext) {
        failNext = false;
        throw Error('temporary failure');
      }
      return Response.json({ items: [], counts: {} });
    }
    if (route === '/api/home/today') return Response.json({ dateKey: '2026-01-06', sources: {}, buckets: {} });
    return Response.json({ items: [] });
  });
  const tick = (ms: number) => act(async () => t.mock.timers.tick(ms));
  const count = () => urls.filter((url) => url === candidate).length;
  const noop = () => {};
  const alert = () => document.body.textContent?.includes('无法读取今日资讯流水线。');
  await visibility(true);
  await act(async () =>
    root.render(
      h(HomePage, {
        stats: {
          rawCount: 0,
          wikiCount: 0,
          thisWeekNewCount: 0,
          pendingConfirmationCount: 0,
          openAuditCount: 0,
          promptCount: 0,
          weekStartsOn: '',
        },
        items: [],
        onOpenRaw: noop,
        onOpenWiki: noop,
        onOpenPrompt: noop,
        onImport: noop,
        onCreateWiki: noop,
        onCreatePrompt: noop,
        onGeneratePrompt: noop,
        onLint: noop,
        onOpenPipeline: noop,
      }),
    ),
  );
  assert.ok(urls.includes('/api/wiki?summary=true&limit=4'));
  assert.ok(!urls.includes('/api/wiki'));
  assert.equal(urls.filter((url) => url.startsWith('/api/wiki-learning-map')).length, 0);
  await tick(60_000);
  assert.equal(count(), 0);
  await visibility(false);
  assert.equal(count(), 1);
  await tick(3999);
  assert.equal(count(), 1);
  await tick(1);
  assert.equal(count(), 2);
  await visibility(true);
  assert.equal(pendingSignal?.aborted, true);
  await tick(60_000);
  assert.equal(count(), 2);
  await visibility(false);
  await visibility(false);
  assert.equal(count(), 3);
  await act(async () => finishAborted());
  assert.ok(!alert());
  await tick(4000);
  assert.equal(count(), 4);
  await visibility(true);
  failNext = true;
  await visibility(false);
  assert.equal(count(), 5);
  assert.ok(alert());
  await visibility(true);
  await visibility(false);
  assert.equal(count(), 6);
  assert.ok(!alert());
  await visibility(true);
  failNext = true;
  await visibility(false);
  assert.equal(count(), 7);
  await tick(4000);
  assert.equal(count(), 8);
  assert.ok(!alert());
  await act(async () => root.unmount());
  mounted = false;
  await tick(60_000);
  assert.equal(count(), 8);
});

test('PERF01 all seven automation pollers suspend, ignore aborts, and resume in cadence', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const root = createRoot(document.querySelector('main')!);
  let mounted = true;
  t.after(async () => {
    if (mounted) await act(async () => root.unmount());
  });
  const routes = [
    'status',
    'schedules',
    'knowledge-health',
    'reminders?status=active',
    'candidates',
    'weekly-reviews',
    'runs?limit=20',
    'runs/test-run',
  ];
  const reads = new Map<string, number>();
  const aborts: AbortSignal[] = [];
  const rejectAborts: (() => void)[] = [];
  let hold = false;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const route = String(input).replace('/api/automation/', '');
    reads.set(route, (reads.get(route) ?? 0) + 1);
    if (hold && routes.includes(route)) {
      aborts.push(init?.signal as AbortSignal);
      return new Promise<Response>((_resolve, reject) => {
        rejectAborts.push(() => reject(new DOMException('aborted', 'AbortError')));
      });
    }
    return Response.json(
      route === 'schedules' ? { items: [{ type: 'news.daily' }, { type: 'review.weekly' }] } : { items: [] },
    );
  });
  function Harness() {
    const { readErrors } = useAutomationPolling({
      showHealth: true,
      showReminders: true,
      refresh: 0,
      remindersRevision: 0,
      pipelineRevision: 0,
      pipelineSettingsRevision: 0,
      weeklyRevision: 0,
      typeFilter: '',
      statusFilter: '',
      limit: 20,
      selectedRunId: 'test-run',
    });
    return h('output', null, Object.values(readErrors).join(''));
  }
  const counts = () => routes.map((route) => reads.get(route) ?? 0);
  const tick = (ms: number) => act(async () => t.mock.timers.tick(ms));
  await visibility(false);
  await act(async () => root.render(h(Harness)));
  assert.deepEqual(counts(), Array(8).fill(1));
  hold = true;
  await tick(3000);
  assert.deepEqual(counts(), Array(8).fill(2));
  await visibility(true);
  assert.equal(aborts.length, 8);
  assert.ok(aborts.every((signal) => signal.aborted));
  await tick(60_000);
  assert.deepEqual(counts(), Array(8).fill(2));
  hold = false;
  await visibility(false);
  await visibility(false);
  assert.deepEqual(counts(), Array(8).fill(3));
  await act(async () => rejectAborts.forEach((reject) => reject()));
  assert.equal(document.querySelector('output')?.textContent, '');
  await tick(3000);
  assert.deepEqual(counts(), Array(8).fill(4));
  await act(async () => root.unmount());
  mounted = false;
  await tick(60_000);
  assert.deepEqual(counts(), Array(8).fill(4));
});
