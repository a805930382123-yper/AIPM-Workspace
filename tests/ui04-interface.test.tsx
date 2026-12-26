import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import type { Raw } from '../app/api';
import type { RawNote, RawPipelineStatus } from '../app/api/wiki';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
const w = dom.window;
for (const [name, value] of Object.entries({
  window: w,
  document: w.document,
  navigator: w.navigator,
  HTMLElement: w.HTMLElement,
  HTMLInputElement: w.HTMLInputElement,
  HTMLTextAreaElement: w.HTMLTextAreaElement,
  Event: w.Event,
  Node: w.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });

const { act, createElement, useState } = await import('react');
const { createRoot } = await import('react-dom/client');
const { RawPage } = await import('../app/pages/RawPage');
const noop = () => {};
const settled = async () => {};
const raw: Raw = {
  id: '11111111-1111-4111-8111-111111111111',
  title: '虚构',
  sourceType: 'article',
  sourceName: '来源',
  body: '原文\n\n第二段',
  tags: [],
  importedAt: '2026-01-01T00:00:00.000Z',
  status: 'unprocessed',
  bodySha256: 'a'.repeat(64),
};
const { id: rawId, bodySha256, importedAt: updatedAt } = raw;
const bodyRevision = 0;
const note: RawNote = {
  contractVersion: 1,
  id: rawId,
  rawId,
  bodySha256,
  bodyRevision,
  strategy: 'light',
  stale: false,
  facts: [],
  organizedSections: [{ title: '整理结果', text: '来源笔记，另存于原文之外。', factIds: [] }],
  inferences: [],
  openQuestions: [],
  candidates: [],
  segments: [],
  coverage: { totalSegments: 0, completedSegments: [], failedSegments: [], missingRanges: [] },
  updatedAt,
};
const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const click = (text: string) =>
  act(async () => {
    const scope = w.document.querySelector('[role="dialog"]') ?? w.document;
    const button = [...scope.querySelectorAll('button')].find((item) => item.textContent?.trim() === text);
    assert(button, text);
    button.click();
  });

for (const localOnly of [true, false]) {
  test(
    localOnly ? '粘贴后仅本地归档，直接打开已可检索的原始资料' : '粘贴后来源笔记出错，用户可在同一资料显式重试失败阶段',
    async (t) => {
      const expectedImport = {
        route: '/api/raw',
        body: {
          title: raw.title,
          sourceType: 'article',
          sourceName: raw.sourceName,
          tags: [],
          body: raw.body,
          localOnly,
        },
      };
      const posts: Array<{ route: string; body: unknown }> = [];
      const commits: Raw[] = [];
      const selections: string[] = [];
      const retryRoute = `/api/raw/${rawId}/pipeline/retry`;
      let status: RawPipelineStatus = {
        contractVersion: 1,
        rawId,
        bodySha256,
        bodyRevision,
        localOnly,
        strategy: localOnly ? null : 'light',
        indexStatus: {
          rawId,
          bodySha256,
          bodyRevision,
          ftsStatus: 'ready',
          vectorStatus: 'disabled',
          chunkCount: 1,
          vectorChunkCount: 0,
          unlocatedPages: [],
          updatedAt,
        },
        noteStatus: localOnly ? 'local_only' : 'failed',
        wikiMaintenanceStatus: 'disabled_mode',
        availableActions: localOnly ? [] : ['retry_note'],
        updatedAt,
        ...(localOnly ? {} : { failedStage: 'note', error: { code: 'FIXTURE_FAILURE', message: '虚构整理失败' } }),
      };
      t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const route = String(input);
        if (init?.method === 'POST') {
          posts.push({ route, body: JSON.parse(String(init.body)) });
          if (route === '/api/raw') return reply(raw, 201);
          if (route === retryRoute) {
            status = { ...status, noteStatus: 'ready', error: undefined, failedStage: undefined, availableActions: [] };
            return reply(status, 202);
          }
          assert.fail(`Unexpected POST ${route}`);
        }
        if (route === `/api/raw/${rawId}/note`)
          return reply({ note: status.noteStatus === 'ready' ? note : null, status });
        return reply({ items: [] });
      });
      function Harness() {
        const [items, setItems] = useState<Raw[]>([]);
        const [selectedId, setSelectedId] = useState<string | null>(null);
        const [openImport, setOpenImport] = useState(true);
        return createElement(RawPage, {
          items,
          selectedId,
          onSelected: (id) => {
            if (id) selections.push(id);
            setSelectedId(id);
          },
          openImport,
          onOpenImport: () => setOpenImport(true),
          onCloseImport: () => setOpenImport(false),
          onCommitted: async (saved) => {
            commits.push(saved);
            setItems([saved]);
          },
          onDeleted: settled,
          processing: {},
          job: null,
          onJobStarted: noop,
          onOpenDraft: noop,
          onRefresh: settled,
        });
      }
      const root = createRoot(w.document.getElementById('root')!);
      try {
        await act(async () => root.render(createElement(Harness)));
        for (const [selector, value] of [
          ['input[placeholder*="经销商订货"]', raw.title],
          ['input[placeholder*="客户访谈"]', raw.sourceName],
          ['textarea', raw.body],
        ] as const) {
          const field = w.document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
          await act(async () => {
            const prototype =
              field instanceof w.HTMLTextAreaElement ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
            Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value);
            field.dispatchEvent(new w.Event('input', { bubbles: true }));
          });
        }
        if (localOnly) {
          await act(async () => w.document.querySelector<HTMLInputElement>('.raw-local-only-choice input')!.click());
        }
        await click(localOnly ? '仅本地归档' : '导入资料');
        assert.deepEqual(posts, [expectedImport]);
        assert.deepEqual(commits, [raw]);
        assert.deepEqual(selections, [rawId]);
        assert.equal(w.document.querySelector('.raw-body')?.textContent, raw.body);
        assert.match(w.document.body.textContent!, /已可检索问答/);
        if (localOnly) {
          await click('AI 来源笔记');
          assert.match(w.document.body.textContent!, /已仅本地归档，未调用外部模型/);
          assert.doesNotMatch(w.document.body.textContent!, /重试整理/);
          assert.deepEqual(posts, [expectedImport]);
        } else {
          assert.match(w.document.body.textContent!, /虚构整理失败/);
          await click('重试整理');
          assert.deepEqual(posts, [expectedImport, { route: retryRoute, body: { stage: 'note' } }]);
          assert.doesNotMatch(w.document.body.textContent!, /虚构整理失败/);
          assert.equal(w.document.querySelector('.raw-body')?.textContent, raw.body);
          await click('AI 来源笔记');
          assert.match(w.document.body.textContent!, /来源笔记，另存于原文之外/);
          assert.deepEqual(commits, [raw]);
        }
      } finally {
        await act(async () => root.unmount());
      }
    },
  );
}
