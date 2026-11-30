import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import type {
  BlueprintAiRequest,
  BlueprintAiRun,
  BlueprintAiRunComplete,
} from '../services/product-blueprints/ai-types.ts';
import type { BlueprintDetail } from '../services/product-blueprints/types.ts';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
for (const [name, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
  HTMLSelectElement: dom.window.HTMLSelectElement,
  Event: dom.window.Event,
  MouseEvent: dom.window.MouseEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { ProductBlueprintPage } = await import('../app/pages/ProductBlueprintPage.tsx');

const id = '11111111-1111-4111-8111-111111111111';
const rawId = '22222222-2222-4222-8222-222222222222';
const unavailableId = '33333333-3333-4333-8333-333333333333';
const at = '2026-11-30T00:00:00Z';
const initialDetail: BlueprintDetail = {
  blueprint: {
    id,
    revision: 1,
    title: '合成构想',
    oneLiner: '旧定义',
    status: 'exploring',
    createdAt: at,
    updatedAt: at,
    context: { background: '原背景', businessGoal: '', constraints: '' },
    links: { rawIds: [rawId, unavailableId], wikiIds: [], workItemIds: [] },
    personas: [],
    scenarios: [],
    pains: [],
    alternatives: [],
    values: [
      { id: 'assumed', advantage: '待验证价值甲', confidence: 'assumed', validation: '', personaIds: [], painIds: [] },
      {
        id: 'verified',
        advantage: '已验证价值乙',
        confidence: 'verified',
        validation: '',
        personaIds: [],
        painIds: [],
      },
    ],
    features: [
      {
        id: 'selected-feature',
        title: '合成功能',
        description: '功能说明',
        valueIds: [],
        priority: 'must',
        phase: 'mvp',
        wontReason: '',
      },
    ],
    vision: { northStar: '', targetScope: '', outOfScope: '', metrics: [], risks: [] },
    milestones: [
      { id: 'selected-milestone', title: '合成里程碑', targetWeek: '2026-W49', featureIds: [], deliverable: '纪要' },
    ],
  },
  checks: [],
  sources: {
    raw: [
      { id: rawId, title: '合成 Raw', available: true },
      { id: unavailableId, available: false },
    ],
    wiki: [],
    workItems: [],
  },
};

function completed(capability: BlueprintAiRequest['capability']): BlueprintAiRunComplete {
  return {
    id: 'test-' + capability,
    blueprintId: id,
    baseRevision: 1,
    capability,
    status: 'completed',
    startedAt: at,
    finishedAt: at,
    provider: { name: 'fake', model: 'synthetic' },
    input: { capability, blueprint: { id, title: '合成构想' } },
    items: [],
  };
}

const button = (label: string) => {
  const found = [...document.querySelectorAll('button')].find((element) => element.textContent?.trim() === label);
  assert.ok(found, label);
  return found;
};
const click = (label: string) => act(async () => button(label).click());
const control = <T extends Element>(label: string, tag: string) => {
  const found = [...document.querySelectorAll('label')]
    .find(
      (element) =>
        [...element.childNodes]
          .filter((node) => !(node instanceof dom.window.Element && node.matches('input, textarea, select')))
          .map((node) => node.textContent)
          .join('')
          .trim() === label,
    )
    ?.querySelector<T>(tag);
  assert.ok(found, label);
  return found;
};
const select = (label: string, value: string) =>
  act(async () => {
    const input = control<HTMLSelectElement>(label, 'select');
    input.value = value;
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
const enter = (label: string, tag: 'input' | 'textarea', value: string) =>
  act(async () => {
    const input = control(label, tag);
    const prototype =
      tag === 'input' ? dom.window.HTMLInputElement.prototype : dom.window.HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
const check = (label: string) => act(async () => control<HTMLInputElement>(label, 'input').click());
const text = () => document.querySelector('.pb-ai')!.textContent!;
const basePath = '/api/product-blueprints/' + id;
const runsPath = basePath + '/ai-runs';

async function mount(onOpenRaw: (id: string) => void = () => {}, directAi = false) {
  window.history.replaceState({}, '', '?blueprint=' + id + (directAi ? '&blueprintSection=ai' : ''));
  const root = createRoot(document.getElementById('root')!);
  await act(async () => {
    root.render(createElement(ProductBlueprintPage, { onOpenRaw, onDirtyChange: () => {}, onBusyChange: () => {} }));
  });
  if (!directAi) await click('AI 草稿');
  return () => act(async () => root.unmount());
}

test('PB04 五种能力仅提交显式选择的已保存对象，并列出本轮发送字段', async () => {
  const sent: BlueprintAiRequest[] = [];
  const runs: BlueprintAiRun[] = [];
  globalThis.fetch = async (url, init) => {
    if (url === basePath) return Response.json(initialDetail);
    if (url === runsPath && init?.method === 'POST') {
      const request = JSON.parse(String(init.body)) as BlueprintAiRequest;
      sent.push(request);
      const run = completed(request.capability);
      runs.unshift(run);
      return Response.json(run);
    }
    if (url === runsPath) return Response.json({ items: runs });
    if (url === '/api/product-blueprints/sources') return Response.json(initialDetail.sources);
    return Response.json({ items: [], errors: [] });
  };
  const unmount = await mount();
  try {
    assert.equal(sent.length, 0);
    const generate = () => button('发送并生成草稿');

    await select('选择能力', 'extract_roles_pains');
    assert.ok(generate().disabled);
    assert.doesNotMatch(text(), new RegExp(unavailableId));
    await check('合成 Raw');
    assert.match(text(), /合成 Raw · Raw ID、标题和正文/);
    await click('发送并生成草稿');

    await select('选择能力', 'challenge_value');
    await select('目标价值', 'assumed');
    assert.match(text(), /待验证价值甲 · 价值 ID、优势、确认级别和验证方式/);
    assert.doesNotMatch(text(), /Raw ID/);
    await click('发送并生成草稿');

    await select('选择能力', 'derive_features');
    assert.doesNotMatch(text(), /待验证价值甲/);
    await check('已验证价值乙');
    await click('发送并生成草稿');

    await select('选择能力', 'draft_blueprint');
    assert.match(text(), /业务背景、业务目标、限制与约束、北极星/);
    await click('发送并生成草稿');

    await select('选择能力', 'draft_weekly_tasks');
    await check('合成功能');
    await check('合成里程碑');
    await enter('第 1 个目标周', 'input', '2026-W49');
    await enter('第 2 个目标周', 'input', '2026-W49');
    assert.ok(generate().disabled);
    await enter('第 2 个目标周', 'input', '2026-W50');
    assert.match(text(), /2026-W49、2026-W50/);
    await click('发送并生成草稿');
    assert.deepEqual(sent, [
      { baseRevision: 1, capability: 'extract_roles_pains', rawIds: [rawId] },
      { baseRevision: 1, capability: 'challenge_value', valueIds: ['assumed'] },
      { baseRevision: 1, capability: 'derive_features', valueIds: ['verified'] },
      { baseRevision: 1, capability: 'draft_blueprint' },
      {
        baseRevision: 1,
        capability: 'draft_weekly_tasks',
        featureIds: ['selected-feature'],
        milestoneIds: ['selected-milestone'],
        weeks: ['2026-W49', '2026-W50'],
      },
    ]);
  } finally {
    await unmount();
  }
});

test('PB04 核对逐字来源、保护未保存表单、逐条采纳并用历史读取回执', async () => {
  let detail = structuredClone(initialDetail);
  let run: BlueprintAiRun;
  const original = completed('extract_roles_pains');
  original.input.raws = [{ id: rawId, title: '合成 Raw' }];
  original.items = [
    {
      id: 'test-pain',
      type: 'pain',
      references: [{ kind: 'raw', id: rawId, quote: '合成逐字引文' }],
      data: { text: '合成痛点', kind: 'fact', severity: 'high' },
    },
  ];
  const writes: string[] = [];
  const opened: string[] = [];
  let finish: () => void = () => {};
  globalThis.fetch = async (url, init) => {
    if (url === basePath && init?.method === 'PUT') {
      const { data } = JSON.parse(String(init.body));
      detail = { ...detail, blueprint: { ...detail.blueprint, ...data.meta, context: data.context, revision: 2 } };
      return Response.json(detail);
    }
    if (url === basePath) return Response.json(detail);
    if (url === runsPath && init?.method === 'POST') {
      writes.push('generate');
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      run = original;
      return Response.json(run);
    }
    if (url === runsPath) return Response.json({ items: run ? [run] : [] });
    if (url === '/api/weekly-plans/session') return Response.json({ writeToken: 'synthetic-token' });
    if (String(url).endsWith('/adopt')) {
      assert.equal(new Headers(init?.headers).get('X-FMCG-Weekly-Plan-Token'), 'synthetic-token');
      assert.deepEqual(JSON.parse(String(init?.body)), { itemId: 'test-pain', baseRevision: 2 });
      writes.push('adopt');
      const receipt = { itemId: 'test-pain', runId: original.id, target: 'pains' as const, id: 'test-pain', at };
      run = { ...original, receipts: [receipt] };
      detail.blueprint.revision = 3;
      return Response.json({ run, detail, receipt });
    }
    if (url === '/api/product-blueprints/sources') return Response.json(detail.sources);
    return Response.json({ items: [], errors: [] });
  };

  let unmount = await mount((raw) => opened.push(raw));
  try {
    await select('选择能力', 'extract_roles_pains');
    await check('合成 Raw');
    await act(async () => {
      button('发送并生成草稿').click();
      button('发送并生成草稿').click();
    });
    assert.deepEqual(writes, ['generate']);
    assert.match(text(), /正在生成草稿/);
    await act(async () => finish());
    assert.match(text(), /采纳目标 · 使用者 · 痛点/);
    assert.equal(document.querySelector('blockquote')?.textContent, '合成逐字引文');
    await click('打开原文');
    assert.deepEqual(opened, [rawId]);

    await click('背景');
    await enter('业务背景', 'textarea', '手工修改');
    await click('AI 草稿');
    assert.match(text(), /有未保存的修改/);
    assert.ok(button('采纳此条').disabled);
    await click('刷新记录');
    await click('背景 •');
    assert.equal(control<HTMLTextAreaElement>('业务背景', 'textarea').value, '手工修改');
    await click('保存背景');
    await click('AI 草稿');
    await click('采纳此条');
    assert.match(text(), /已采纳/);
    assert.doesNotMatch(text(), /采纳此条/);
    assert.deepEqual(writes, ['generate', 'adopt']);

    await unmount();
    unmount = await mount(undefined, true);
    assert.match(text(), /已采纳/);
    run = { ...original, status: 'unavailable', error: { code: 'UNAVAILABLE', message: '来源不可用。' } };
    await click('刷新记录');
    assert.match(text(), /来源不可用/);
    assert.doesNotMatch(text(), /合成逐字引文|采纳此条|已采纳/);
    assert.deepEqual(writes, ['generate', 'adopt']);
  } finally {
    await unmount();
  }
});

test('PB04 历史区显示构想字段前后值和失败状态，并且只发起显式读取', async () => {
  const success = completed('draft_blueprint');
  success.input.blueprint = { id, title: '合成构想', oneLiner: '旧定义', background: '原背景' };
  success.items.push({
    id: 'test-concept',
    type: 'blueprint',
    data: {
      oneLiner: '新定义',
      background: '原背景',
      businessGoal: '',
      constraints: '',
      northStar: '',
      targetScope: '',
      outOfScope: '',
    },
    references: [{ kind: 'blueprint', id }],
  });
  const failed: BlueprintAiRun = {
    ...completed('draft_weekly_tasks'),
    status: 'failed',
    error: { code: 'FAILED', message: '模型请求超时。' },
  };
  globalThis.fetch = async (url, init) => {
    assert.notEqual(init?.method, 'POST');
    if (url === basePath) return Response.json(initialDetail);
    if (url === runsPath) return Response.json({ items: [failed, success] });
    if (url === runsPath + '/' + failed.id) return Response.json(failed);
    if (url === runsPath + '/' + success.id) return Response.json(success);
    if (url === '/api/product-blueprints/sources') return Response.json(initialDetail.sources);
    return Response.json({ items: [], errors: [] });
  };
  const unmount = await mount();
  try {
    assert.match(text(), /模型请求超时/);
    assert.doesNotMatch(text(), /采纳此条/);
    await select('查看轮次', success.id);
    assert.match(text(), /采纳目标 · 背景与构想/);
    assert.match(text(), /生成时原值旧定义/);
    assert.match(text(), /采纳后的值新定义/);
    assert.doesNotMatch(text(), /原背景/);
    await select('查看轮次', failed.id);
    assert.match(text(), /模型请求超时/);
    assert.doesNotMatch(text(), /采纳此条/);
  } finally {
    await unmount();
  }
});
