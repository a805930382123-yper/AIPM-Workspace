import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<main></main>', { url: 'http://localhost/' });
for (const [name, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, name, { value, configurable: true });
const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { WikiQuestionPanel } = await import('../app/components/WikiQuestionPanel');
const { ProductBlueprintPage } = await import('../app/pages/ProductBlueprintPage');
const { ToastProvider, FloatingToastViewport } = await import('../app/motion');
const noop = () => {};
const text = () => document.body.textContent ?? '';
const click = async (label: string) => {
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  assert.ok(button, label);
  await act(async () => button.click());
};
test.after(() => dom.window.close());
test('问答状态更新后，行内引用展开对应的逐字引文和实际读取范围', async (t) => {
  let status = 'partial';
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      id: 'answer-1',
      question: '本周情况？',
      status,
      sections: [{ id: 's', kind: 'inference', text: '本周结论', citationIds: ['c'] }],
      citations: [{ id: 'c', kind: 'raw', title: '周报', quote: '逐字摘录', recordId: 'raw-1', start: 0, end: 4 }],
      candidateWikiIds: [],
      readWiki: [],
      readRaw: [],
      usedWikiIds: [],
      usedRawIds: ['raw-1'],
      independentRawIds: ['raw-1'],
      manualWikiIds: [],
      saves: [],
      attempts: 1,
    }),
  );
  const root = createRoot(document.querySelector('main')!);
  const render = (reviewChange: number) =>
    act(async () =>
      root.render(h(WikiQuestionPanel, { reviewChange, onOpenWiki: noop, onOpenRaw: noop, onOpenDraft: noop })),
    );
  try {
    await render(0);
    assert.match(text(), /部分回答/);
    status = 'completed';
    await render(1);
    assert.match(text(), /回答完成/);
    const link = document.querySelector<HTMLAnchorElement>('.answer-inline-citations a')!;
    assert.equal(link.hash, '#answer-citation-0');
    const target = document.getElementById('answer-citation-0')!;
    const scroll = t.mock.fn();
    target.scrollIntoView = scroll;
    const event = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
    await act(async () => {
      link.dispatchEvent(event);
    });
    assert.equal(event.defaultPrevented, true);
    assert.deepEqual(scroll.mock.calls[0].arguments, [{ behavior: 'auto', block: 'nearest' }]);
    assert.equal(document.activeElement, target);
    assert.equal(document.querySelector('#answer-citation-0 blockquote')?.textContent, '逐字摘录');
    await click('逐字引文');
    assert.equal(document.querySelector('#answer-citation-0 blockquote'), null);
    const trace = document.querySelector<HTMLButtonElement>('.answer-trace-toggle')!;
    await act(async () => trace.click());
    assert.match(document.querySelector('#answer-reading-trace')!.textContent!, /实引 Raw 1/);
  } finally {
    await act(async () => root.unmount());
  }
});
test('构想五区的滑块跟随选中项，逐条忽略或采纳后仅收起对应草稿并显示回执', async (t) => {
  const id = '11111111-1111-4111-8111-111111111111';
  const path = '/api/product-blueprints/' + id;
  const sources = { raw: [], wiki: [], workItems: [] };
  const blueprint = {
    id,
    title: '合成构想',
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
  };
  const run = {
    id: 'run',
    status: 'completed',
    capability: 'extract_roles_pains',
    provider: { name: 'fake', model: 'fake' },
    baseRevision: 1,
    input: { blueprint },
    items: ['甲', '乙'].map((id) => ({
      id,
      type: 'pain',
      references: [],
      data: { text: id, kind: 'fact', severity: 'low' },
    })),
  };
  const writes: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET') writes.push(init.method);
    if (String(url).endsWith('/session')) return Response.json({ writeToken: 'fixture' });
    if (String(url).endsWith('/adopt')) {
      const receipt = { itemId: '乙', runId: run.id, target: 'pains', id: 'accepted', at: '2026-12-01' };
      assert.deepEqual(JSON.parse(String(init?.body)), { itemId: '乙', baseRevision: 1 });
      return Response.json({
        receipt,
        run: { ...run, receipts: [receipt] },
        detail: { blueprint: { ...blueprint, revision: 2 }, sources, checks: [] },
      });
    }
    return Response.json(
      String(url) === path
        ? { blueprint, sources, checks: [] }
        : String(url).endsWith('/ai-runs')
          ? { items: [run] }
          : String(url).endsWith('/sources')
            ? sources
            : { items: [], errors: [] },
    );
  });
  window.history.replaceState({}, '', '?blueprint=' + id);
  const root = createRoot(document.querySelector('main')!);
  try {
    await act(async () =>
      root.render(
        h(ToastProvider, {
          children: [
            h(ProductBlueprintPage, { key: 'page', onOpenRaw: noop, onDirtyChange: noop, onBusyChange: noop }),
            h(FloatingToastViewport, { key: 'toast' }),
          ],
        }),
      ),
    );
    for (const label of ['背景', '使用者', '价值', '功能', '构想', 'AI 草稿']) {
      await click(label);
      const pills = document.querySelectorAll('.pb-tabs .sliding-indicator');
      assert.equal(pills.length, 1);
      assert.equal(pills[0].parentElement?.textContent, label);
    }
    const ignore = document.querySelector('.pb-ai-result')!.querySelectorAll('button');
    await act(async () =>
      Array.from(ignore)
        .find((b) => b.textContent === '本次忽略')!
        .click(),
    );
    assert.equal(document.querySelectorAll('.pb-ai-result').length, 1);
    assert.match(document.querySelector('.pb-ai-result')!.textContent!, /乙/);
    assert.match(document.querySelector('.floating-toast')!.textContent!, /忽略/);
    assert.deepEqual(writes, []);
    await click('采纳此条');
    assert.equal(document.querySelector('.pb-ai-adopted strong')?.textContent, '已采纳');
    assert.equal(document.querySelector('.pb-ai-result blockquote,.pb-ai-result .pb-ai-sources'), null);
    assert.match(document.querySelector('.floating-toast')!.textContent!, /已采纳到产品构想/);
    assert.deepEqual(writes, ['POST']);
  } finally {
    await act(async () => root.unmount());
  }
});

test('复制成功回执行内恢复，Toast 不在按钮中重复占位', async (t) => {
  const { PromptDetail } = await import('../app/pages/prompt/PromptDetail');
  t.mock.method(globalThis, 'fetch', async () => Response.json({ items: [] }));
  const root = createRoot(document.querySelector('main')!);
  try {
    await act(async () =>
      root.render(
        h(ToastProvider, {
          children: [
            h(PromptDetail, {
              key: 'detail',
              prompt: {
                id: 'sample',
                name: '模板',
                category: 'office',
                scenario: '周报',
                body: '生成周报',
                variables: [],
                inputRequirements: '',
                outputRequirements: '',
                relatedWikiIds: [],
                examples: '',
                tags: [],
                favorite: false,
                createdAt: '2026-12-01',
                updatedAt: '2026-12-01',
                version: 1,
                source: 'manual',
              },
              links: [],
              wikiTitle: () => null,
              versions: [],
              busy: false,
              variables: [],
              values: {},
              finalBody: '生成周报',
              missingLive: [],
              shownMissing: [],
              copy: { status: 'done', text: '生成周报', message: '已复制本次最终正文' },
              copyRef: { current: null },
              onValues: noop,
              onRender: noop,
              onCopy: noop,
              onFavorite: noop,
              onEdit: noop,
              onDelete: noop,
              onOpenVersion: noop,
              onOpenWiki: noop,
            }),
            h(FloatingToastViewport, { key: 'viewport' }),
          ],
        }),
      ),
    );
    const button = document.querySelector('.prompt-actions .primary-button')!;
    assert.equal(button.textContent, '✓ 已复制');
    assert.match(document.querySelector('.floating-toast')!.textContent!, /已复制本次最终正文/);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2100));
    });
    assert.equal(button.textContent, '复制最终正文');
  } finally {
    await act(async () => root.unmount());
  }
});
test('历史抽屉 Escape 精确回到打开它的纪要菜单', async (t) => {
  const { MeetingMinutes } = await import('../app/MeetingMinutes');
  const meeting = {
    meeting_id: 'meeting',
    revision: 1,
    imports: [],
    capabilities: { canImportMinutes: true },
  } as unknown as import('../app/api').Meeting;
  const version = {
    version_id: 'v2',
    version_no: 2,
    source_type: 'file',
    filename: '本次.txt',
    sha256: 'f'.repeat(64),
    created_at: '2026-12-01',
    editable_minutes: '本次纪要',
    content_text: '原始纪要',
  };
  const item = {
    id: 'minutes',
    item_id: 'minutes',
    label: '周会',
    sort_order: 1,
    content: version.editable_minutes,
    updatedAt: version.created_at,
    legacyVersionCount: 2,
    current_version_id: 'v2',
    version_count: 2,
    current_version: version,
    versions: [version],
  };
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL) =>
    Response.json(
      String(url).endsWith('/versions')
        ? { versions: [] }
        : { meeting_id: 'meeting', revision: 1, items: [item], item_count: 1, local_minute_version_count: 2 },
    ),
  );
  window.history.replaceState({}, '', '?meeting=meeting');
  const root = createRoot(document.querySelector('main')!);
  try {
    await act(async () => root.render(h(MeetingMinutes, { meeting, onRefresh: noop })));
    const trigger = document.querySelector<HTMLElement>('[aria-label="此份纪要更多操作"]')!;
    await act(async () => trigger.click());
    const history = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('查看历史版本'))!;
    history.focus();
    await act(async () => history.click());
    const drawer = document.querySelector<HTMLElement>('.meeting-minute-history[role="dialog"]')!;
    assert.ok(drawer);
    await act(async () => {
      drawer.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.equal(document.activeElement, trigger);
  } finally {
    await act(async () => root.unmount());
  }
});
