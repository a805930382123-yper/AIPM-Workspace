import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import { act, type ReactNode } from 'react';
import { BlueprintCanvas } from '../app/pages/product-blueprint/BlueprintCanvas';
import { BlueprintVerificationPanel } from '../app/pages/product-blueprint/BlueprintVerificationPanel';
import { BlueprintWorkspace } from '../app/pages/product-blueprint/BlueprintWorkspace';
import type { BlueprintDetail, BlueprintVerificationDecision } from '../services/product-blueprints/types';

const question = '门店缺货是否源于缺少补货建议';
const source = { id: 'problem', kind: 'pain' } as const;
const title = '样本标题哨兵';
const quote = '逐字引文哨兵';
const factText = '事实正文哨兵';
const decision: BlueprintVerificationDecision = {
  decisionId: 'decision',
  verdict: 'partial',
  action: 'adopt',
  scope: '适用范围哨兵',
  rationale: '采纳理由哨兵',
  decidedAt: '2026-12-18T00:00:00.000Z',
  blueprintRevision: 5,
};
const detail: BlueprintDetail = {
  blueprint: {
    id: 'blueprint',
    title: '门店补货',
    revision: 5,
    oneLiner: '核对缺货',
    status: 'exploring',
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
    context: { background: '原背景', businessGoal: '', constraints: '' },
    links: { rawIds: ['raw'], wikiIds: [], workItemIds: ['work'] },
    personas: [],
    scenarios: [],
    alternatives: [],
    values: [],
    features: [],
    milestones: [],
    vision: { northStar: '', targetScope: '', outOfScope: '', metrics: [], risks: [] },
    pains: [
      { id: source.id, text: question, kind: 'question', severity: 'high' },
      { id: 'fact', text: factText, kind: 'fact', severity: 'high', evidence: { rawId: 'raw', quote } },
    ],
    verifications: [
      { source, workItemId: 'work', result: { painId: 'fact', blueprintRevision: 4, workItemRevision: 2 } },
    ],
  },
  checks: [],
  sources: {
    raw: [{ id: 'raw', title, available: true }],
    wiki: [],
    workItems: [{ id: 'work', title: '验证事项名称', available: true }],
  },
};
const noop = () => {};
function decided() {
  const next = structuredClone(detail);
  next.blueprint.verifications![0].decision = structuredClone(decision);
  next.blueprint.decisions = [
    {
      id: decision.decisionId,
      title: '验证决策',
      verificationSource: source,
      verdict: decision.verdict,
      action: decision.action,
      rationale: decision.rationale,
      scope: decision.scope,
    },
  ];
  return next;
}
function restricted() {
  const next = decided();
  const entry = next.blueprint.verifications![0];
  entry.sourceRestricted = true;
  for (const row of [entry.decision!, next.blueprint.decisions![0]]) {
    row.rationale = '';
    row.redacted = true;
    delete row.scope;
  }
  Object.assign(next.blueprint.pains[1], { text: '', evidence: { rawId: 'raw' }, evidenceRedacted: true });
  next.sources.raw = [{ id: 'raw', available: false }];
  next.sources.workItems = [{ id: 'work', available: false }];
  return next;
}

async function mount(t: TestContext, url = 'http://localhost/') {
  const dom = new JSDOM('<main></main>', { url });
  const win = dom.window;
  const globals = { window: win, document: win.document, HTMLElement: win.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
  const saved = Object.entries(globals).map(([key, value]) => {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    return { key, before };
  });
  const { createRoot } = await import('react-dom/client');
  const main = win.document.querySelector('main')!;
  const root = createRoot(main);
  t.after(async () => {
    await act(() => root.unmount());
    for (const { key, before } of saved) {
      if (before) Object.defineProperty(globalThis, key, before);
      else Reflect.deleteProperty(globalThis, key);
    }
    win.close();
  });
  const render = (element: ReactNode) => act(async () => root.render(element));
  const button = (label: string) => [...main.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
  const click = (label: string) => {
    const target = button(label);
    assert.ok(target, label + ' button missing');
    assert.equal(target.disabled, false, label + ' is disabled');
    return act(async () => target.click());
  };
  const input = (field: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) =>
    act(async () => {
      assert.ok(field);
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
      field.dispatchEvent(new win.Event('input', { bubbles: true }));
      field.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
  return { main, win, render, button, click, input };
}

test('PB07 verification cards show the four regions and restrict invalid decision options', async (t) => {
  const ui = await mount(t);
  const panel = (state: BlueprintDetail) => (
    <BlueprintVerificationPanel
      key={state.blueprint.revision}
      detail={state}
      dirty={false}
      onDetailChange={noop}
      onBusyChange={noop}
      onOpenWorkItem={noop}
    />
  );
  const missing = structuredClone(detail);
  missing.blueprint.verifications = [];
  await ui.render(panel(missing));
  assert.deepEqual(
    [...ui.main.querySelectorAll('.pb-verification-card > section h3')].map((row) => row.textContent),
    ['原假设', '验证事项', '已回填事实与引文', '人工判断与产品决策'],
  );
  assert.match(ui.main.textContent, /请先创建验证事项/);
  assert.equal(ui.button('记录验证决策'), undefined);
  await ui.render(panel(detail));
  assert.match(ui.main.textContent, /待人工判断/);
  await ui.click('记录验证决策');
  const verdict = ui.main.querySelector('select')!;
  await ui.input(verdict, 'partial');
  assert.match(ui.main.textContent, /适用范围（部分支持建议填写）/);

  const first = decided();
  first.blueprint.revision = 6;
  const entry = first.blueprint.verifications![0];
  delete entry.result;
  entry.decision!.verdict = 'insufficient';
  await ui.render(panel(first));
  assert.equal(ui.button('从已确认结论回填')?.disabled, false);
  await ui.click('更新验证决策');
  assert.equal(ui.main.querySelector('select')?.value, 'insufficient');

  const mismatch = decided();
  mismatch.blueprint.revision = 7;
  mismatch.checks = [{ code: 'C6', collection: 'pains', id: 'fact', message: '引文变更' }];
  const unlinked = structuredClone(mismatch);
  unlinked.blueprint.revision = 8;
  unlinked.blueprint.links.rawIds = [];
  for (const [state, badge] of [
    [mismatch, /原文失配 · 需复核/],
    [unlinked, /来源已取消关联 · 需复核/],
  ] as const) {
    await ui.render(panel(state));
    assert.match(ui.main.textContent, badge);
    assert.match(ui.main.textContent, /依据已变化，建议复核决策/);
    await ui.click('更新验证决策');
    assert.deepEqual(
      [...ui.main.querySelector('select')!.options].filter((option) => !option.disabled).map((o) => o.value),
      ['insufficient'],
    );
  }
  await ui.render(panel(restricted()));
  assert.match(ui.main.textContent, /内容已隐去.*禁止基于受限来源写入/);
  assert.doesNotMatch(ui.main.textContent, /样本标题哨兵|逐字引文哨兵|事实正文哨兵|适用范围哨兵|采纳理由哨兵/);
  assert.equal(ui.button('打开工作事项'), undefined);
  assert.equal(ui.button('更新验证决策'), undefined);
  assert.equal(ui.button('保存验证决策'), undefined);
});

test('PB07 zero-match form retains manual source and quotation, and quote clicks inspect Raw', async (t) => {
  const ui = await mount(t);
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/session')) return Response.json({ writeToken: 'test' });
    if (url.endsWith('/quotes')) return Response.json({ items: [] });
    assert.equal(url, '/api/work-items/work');
    return Response.json({ revision: 2, rawIds: ['raw'], analysis: { confirmedConclusions: factText } });
  });
  const inspect: unknown[] = [];
  ui.win.addEventListener('workspace-inspect', (event) => {
    event.preventDefault();
    inspect.push((event as CustomEvent).detail.source);
  });
  const pending = structuredClone(detail);
  delete pending.blueprint.verifications![0].result;
  pending.blueprint.pains.pop();
  await ui.render(
    <BlueprintVerificationPanel
      detail={pending}
      dirty={false}
      onDetailChange={noop}
      onBusyChange={noop}
      onOpenWorkItem={noop}
    />,
  );
  await ui.click('从已确认结论回填');
  assert.match(ui.main.textContent, /未在关联原文中找到匹配候选句/);
  assert.match(ui.main.textContent, /Raw 原文引文/);
  assert.equal(ui.main.querySelector('input[type=radio]'), null);
  await ui.input(ui.main.querySelector('select')!, 'raw');
  await ui.click('查看已选 Raw 原文');
  assert.deepEqual(inspect, [{ kind: 'raw', id: 'raw', quote: undefined }]);
  await ui.render(
    <BlueprintVerificationPanel
      key="result"
      detail={detail}
      dirty={false}
      onDetailChange={noop}
      onBusyChange={noop}
      onOpenWorkItem={noop}
    />,
  );
  await ui.click(title + ' · ' + quote);
  assert.deepEqual(inspect.at(-1), { kind: 'raw', id: 'raw', quote });
});

test('PB07 revision conflict offers a fresh detail load before retry', async (t) => {
  const ui = await mount(t);
  let posted: unknown;
  const current = decided();
  current.blueprint.revision++;
  const onDetailChange = t.mock.fn();
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url.endsWith('/session')) return Response.json({ writeToken: 'test' });
    if (url.endsWith('/decision')) {
      posted = JSON.parse(String(init?.body));
      return Response.json({ error: { code: 'REVISION_CONFLICT', message: '构想已有更新。' } }, { status: 409 });
    }
    assert.equal(url, '/api/product-blueprints/blueprint');
    return Response.json(current);
  });
  await ui.render(
    <BlueprintVerificationPanel
      detail={decided()}
      dirty={false}
      onBusyChange={noop}
      onDetailChange={onDetailChange}
      onOpenWorkItem={noop}
    />,
  );
  await ui.click('更新验证决策');
  await ui.click('保存验证决策');
  assert.match(ui.main.querySelector('[role=alert]')!.textContent, /构想已有更新/);
  assert.deepEqual(posted, {
    source,
    workItemId: 'work',
    baseRevision: 5,
    verdict: 'partial',
    action: 'adopt',
    rationale: decision.rationale,
    scope: decision.scope,
  });
  await ui.click('重新读取构想');
  assert.deepEqual(onDetailChange.mock.calls[0].arguments, [current]);
  assert.equal(ui.button('保存验证决策'), undefined);
});

test('PB07 canvas decision area shows structure and review state, and section save drops both stale projections', async (t) => {
  const ui = await mount(t, 'http://localhost/?blueprint=blueprint&blueprintSection=background');
  const current = decided();
  const returned = restricted();
  returned.blueprint.revision = 6;
  returned.blueprint.context.background = '更新背景';
  returned.blueprint.updatedAt = '2026-12-18T01:00:00.000Z';
  const update = t.mock.fn();
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/product-blueprints') return Response.json({ items: [current.blueprint], errors: [] });
    if (url.startsWith('/api/product-blueprints/sources')) return Response.json({ raw: [], wiki: [], workItems: [] });
    if (url === '/api/product-blueprints/blueprint') {
      if (init?.method === 'PUT') {
        update(JSON.parse(String(init.body)));
        return Response.json({ ...returned, idMap: {} });
      }
      return Response.json(current);
    }
    if (url.endsWith('/session')) return Response.json({ writeToken: '' });
    assert.fail(url);
  });
  const checks: BlueprintDetail['checks'] = [{ code: 'C6', collection: 'pains', id: 'fact', message: '引文已修改' }];
  await ui.render(<BlueprintCanvas draft={current.blueprint} change={noop} checks={checks} />);
  const section = () => ui.main.querySelector('#canvas-section-4')!.textContent;
  assert.match(section(), /部分支持.*适用范围哨兵.*采纳.*采纳理由哨兵.*依据待复核/);
  await ui.render(
    <BlueprintWorkspace
      onOpenRaw={noop}
      onOpenWorkItem={noop}
      onDirtyChange={noop}
      onBusyChange={noop}
      onOpenWeek={noop}
      onStudioChange={noop}
      studioSessions={new Map()}
    />,
  );
  const background = [...ui.main.querySelectorAll('textarea')].find((row) => row.value === '原背景')!;
  await ui.input(background, '更新背景');
  assert.equal(ui.button('下载 Markdown')?.disabled, true);
  assert.equal(ui.button('导出 PRD')?.disabled, true);
  await ui.click('保存背景');
  assert.equal(update.mock.callCount(), 1);
  assert.equal(ui.button('下载 Markdown')?.disabled, false);
  assert.equal(ui.button('导出 PRD')?.disabled, false);
  await ui.click('产品全景画布');
  assert.match(section(), /关联来源受限或不可用，内容已隐去，待复核/);
  assert.doesNotMatch(ui.main.textContent, /逐字引文哨兵|事实正文哨兵|适用范围哨兵|采纳理由哨兵/);
  assert.ok(![...ui.main.querySelectorAll('textarea')].some((row) => row.value === factText));
});
