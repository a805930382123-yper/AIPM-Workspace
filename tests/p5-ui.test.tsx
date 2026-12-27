import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import { createLocalDraft } from '../services/collaboration/content';
import type {
  CollaborationCancelRequest,
  CollaborationExecuteRequest,
  CollaborationPreviewRequest,
  CollaborationRun,
  CollaborationView,
  DeliverableKind,
} from '../services/collaboration/types';
import type { SpaceView } from '../services/workspaces/types';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
for (const [name, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  Event: dom.window.Event,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });

dom.window.HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute('open', '');
};
dom.window.HTMLDialogElement.prototype.close = function () {
  this.removeAttribute('open');
};
test.after(() => dom.window.close());

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { WorkspacePage } = await import('../app/pages/WorkspacePage');

const updatedAt = '2026-12-27T01:30:00.000Z';
const briefId = 'run-synthetic';
const execution = 'execution-1';
const fixture = (kind: DeliverableKind, markdown = '# 老板汇报\n\n原保存正文') => ({
  kind,
  status: 'succeeded' as const,
  result: { title: '合成交付', markdown, revision: `${kind}-1`, edited: false, updatedAt },
});
const runFixture = (items: CollaborationRun['items'], revision = 'run-1'): CollaborationRun => ({
  id: briefId,
  execution,
  revision,
  createdAt: updatedAt,
  method: 'local',
  kinds: items.map(({ kind }) => kind),
  perspectives: ['business', 'product'],
  items,
  stale: false,
  resumable: false,
});

function setup(t: TestContext, runs: CollaborationRun[] = []) {
  const workspace: SpaceView = {
    id: 'synthetic-p5',
    title: '采购月报',
    revision: 'space-1',
    updatedAt,
    messages: [{ role: 'user', id: 'self-note', text: '上一轮本人记录', at: updatedAt }],
    sources: [
      { ref: { kind: 'raw', id: 'allowed' }, title: '已授权合成资料', excerpt: '合成参考摘录', sendable: true },
      { ref: { kind: 'raw', id: 'private' }, title: '受限合成标题', excerpt: '受限合成正文', sendable: false },
    ],
    draft: { revision: 'draft-1', body: '已保存原手稿', questions: '待核对账期口径', cursor: 0 },
    calls: 0,
    limit: 4,
  };
  const view: CollaborationView = {
    spaceRevision: workspace.revision,
    contextRevision: 'safe-scope-1',
    blocked: false,
    runs,
    hasLastNote: true,
    recommendation: { kinds: ['brief', 'checklist'], perspectives: ['business', 'product', 'data'] },
    handoffs: [],
  };
  const other: CollaborationView = { ...view, contextRevision: 'other', runs: [], hasLastNote: false };
  const requests: Array<{ path: string; body: unknown; signal?: AbortSignal | null }> = [];
  const downloads: string[] = [];
  let customize: ((path: string, body: unknown) => Response | Promise<Response> | undefined) | undefined;
  const originalFetch = globalThis.fetch;
  const originalClick = dom.window.HTMLAnchorElement.prototype.click;
  window.sessionStorage.clear();
  dom.window.HTMLAnchorElement.prototype.click = function () {
    downloads.push(this.download);
  };
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path === '/api/weekly-plans/session') return Response.json({ writeToken: 'offline-token' });
    if (path === '/api/workspaces') return Response.json({ items: [], warnings: [] });
    if (path === '/api/workspaces/models') {
      return Response.json({ options: [{ endpoint: 'primary', tier: 'heavy', model: 'model-stub', label: '专业' }] });
    }
    if (path.startsWith('/api/workspaces/')) return Response.json({ ...workspace, id: path.split('/').at(-1) });
    assert.equal(init?.cache, 'no-store');
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ path, body, signal: init?.signal });
    if (body) assert.equal(new Headers(init?.headers).get('X-FMCG-Weekly-Plan-Token'), 'offline-token');
    const custom = customize?.(path, body);
    if (custom) return custom;
    if (path === '/api/collaboration/other-p5') return Response.json(other);
    assert.equal(path, `/api/collaboration/${workspace.id}`);
    return Response.json(view);
  };
  const root = createRoot(document.querySelector('#root')!);
  t.after(async () => {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    dom.window.HTMLAnchorElement.prototype.click = originalClick;
  });
  return {
    view,
    workspace,
    requests,
    downloads,
    handle: (handler: NonNullable<typeof customize>) => {
      customize = handler;
    },
    render: (id = workspace.id) =>
      act(async () =>
        root.render(<WorkspacePage spaceId={id} onOpen={() => {}} onNew={() => {}} onSettings={() => {}} />),
      ),
  };
}

function dialog() {
  const current = document.querySelector('.p5-dialog[open]');
  assert.ok(current, '深度协作弹层');
  return current;
}

function button(label: string | RegExp, parent: ParentNode = document) {
  const target = [...parent.querySelectorAll('button')].find((item) => {
    if (item.closest('[hidden]')) return false;
    const text = item.textContent?.trim() ?? '';
    return typeof label === 'string' ? text === label : label.test(text);
  });
  assert.ok(target, String(label));
  return target;
}

const click = (label: string | RegExp, parent?: ParentNode) =>
  act(async () => {
    const target = button(label, parent);
    target.focus();
    target.click();
  });
const focusAgain = () => act(async () => window.dispatchEvent(new dom.window.Event('focus')));
const edit = (field: HTMLTextAreaElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
const checkbox = (label: string) => {
  const node = [...dialog().querySelectorAll('label')].find((item) => item.textContent?.includes(label));
  const input = node?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  assert.ok(input, label);
  return input;
};
const textarea = () => dialog().querySelector('textarea')!;
const selectValue = (field: HTMLSelectElement, value: string) =>
  act(async () => {
    field.value = value;
    field.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });

test('一句话或当前讨论起步，预览严格限定材料，确认后才执行并仅重试缺项', async (t) => {
  const ui = setup(t);
  const wanted = '复用采购月报条件，按本月动态算账期。';
  ui.handle((path, body) => {
    if (path.endsWith('/preview') || path.endsWith('/retry')) {
      const retry = path.endsWith('/retry');
      const { input } = body as CollaborationPreviewRequest;
      if (!retry) {
        assert.equal(input.text, wanted);
        assert.equal(input.useLastNote, false);
        assert.deepEqual(input.refs, [{ kind: 'raw', id: 'allowed' }]);
        assert.deepEqual(input.target, { method: 'local' });
        assert.deepEqual(input.perspectives, ['business', 'data']);
      }
      return Response.json({
        proof: retry ? 'retry-proof' : 'confirm-proof',
        method: 'local',
        kinds: retry ? ['checklist'] : input.kinds,
        perspectives: ['business', 'data'],
        context: { input: wanted, materials: [{ title: '已授权合成资料', excerpt: '合成参考摘录' }] },
        payloads: [],
        estimatedCalls: 0,
        remainingCalls: 4,
        cost: '本机整理无模型费用。',
      });
    }
    if (path.endsWith('/execute')) {
      const request = body as CollaborationExecuteRequest;
      if ('input' in request) {
        assert.equal(request.proof, 'confirm-proof');
        ui.view.runs = [
          {
            ...runFixture([fixture('brief'), { kind: 'checklist', status: 'failed', error: '合成失败可重试' }]),
            id: request.operationId,
            resumable: true,
          },
        ];
      } else {
        assert.equal(request.proof, 'retry-proof');
        assert.equal(request.runId, ui.view.runs[0].id);
        ui.view.runs[0] = { ...ui.view.runs[0], resumable: false, items: [fixture('brief'), fixture('checklist')] };
      }
      return Response.json(ui.view);
    }
  });
  await ui.render();
  assert.equal(ui.requests.length, 0);
  assert.ok(button('深度评审'));
  await edit(document.querySelector('[aria-label="讨论输入"]')!, wanted);
  await click('深度协作');
  assert.equal(document.activeElement, button('准备成果', dialog()));
  assert.equal(checkbox('老板汇报').checked, true);
  assert.equal(checkbox('Demo 故事线').checked, false);
  await click('使用当前工作', dialog());
  assert.equal(textarea().value, wanted);
  assert.doesNotMatch(dialog().textContent!, /受限合成/);
  const advanced = dialog().querySelector('details')!;
  assert.equal(advanced.open, false);
  advanced.open = true;
  await act(async () => checkbox('已授权合成资料').click());
  await act(async () => checkbox('产品').click());
  await click('预览本轮范围', dialog());
  assert.match(dialog().textContent!, /0 次 · 空间剩余 4 次/);
  assert.match(dialog().textContent!, /本机整理无模型费用/);
  assert.match(dialog().textContent!, /合成参考摘录/);
  assert.doesNotMatch(dialog().textContent!, /上一轮本人记录|受限合成/);
  assert.equal(ui.requests.filter(({ body }) => body).length, 1);
  await act(async () => {
    const confirm = button('确认生成草稿', dialog());
    confirm.click();
    confirm.click();
  });
  assert.match(dialog().textContent!, /草稿已保存/);
  assert.match(dialog().textContent!, /合成失败可重试/);
  assert.equal(ui.requests.filter(({ path }) => path.endsWith('/execute')).length, 1);
  await click('仅重试未完成项', dialog());
  assert.match(dialog().textContent!, /仅重试下面列出的缺失成果/);
  assert.deepEqual(ui.requests.at(-1)?.body, {
    spaceRevision: 'space-1',
    runId: ui.view.runs[0].id,
    revision: 'run-1',
  });
  await click('确认生成草稿', dialog());
  assert.equal(dialog().textContent!.match(/草稿已保存/g)?.length, 2);
  await act(async () => dialog().dispatchEvent(new dom.window.Event('cancel', { cancelable: true })));
  assert.equal(document.querySelector('dialog[open]'), null);
  assert.equal(document.activeElement, button('深度协作'));
  await click('深度协作');
  assert.equal(textarea().value, wanted);
  assert.equal((document.querySelector('[aria-label="讨论输入"]') as HTMLTextAreaElement).value, wanted);
});

test('跨空间回看保留手改，冲突后核对当前版本，导出绑定各保存版本', async (t) => {
  const ui = setup(t, [runFixture([fixture('brief'), fixture('checklist', '# 技术核对清单')])]);
  const mine = '人工补充：两笔金额的口径仍要核对。';
  const edited = fixture('brief', mine);
  edited.result.revision = 'brief-3';
  edited.result.edited = true;
  ui.handle((path, body) => {
    if (path.endsWith('/edit')) {
      const input = body as { revision: string; markdown: string };
      assert.equal(input.markdown, mine);
      if (input.revision === 'brief-1') {
        const newRemote = fixture('brief', '新保存版：先核对样例');
        newRemote.result.revision = 'brief-2';
        ui.view.runs[0] = runFixture([newRemote, fixture('checklist')]);
        return Response.json({ error: { code: 'CONFLICT', message: '成果版本变化，请重新核对。' } }, { status: 409 });
      }
      assert.equal(input.revision, 'brief-2');
      ui.view.runs[0] = runFixture([edited, fixture('checklist')]);
      return Response.json(ui.view);
    }
    if (path.endsWith('/file')) {
      const input = body as { format: string; items: { kind: string; revision: string }[] };
      assert.deepEqual(input.items, [{ kind: 'brief', revision: 'brief-3' }]);
      const extension = { markdown: 'md', office: 'docx', zip: 'zip' }[input.format];
      const attachment = encodeURIComponent(`已改草稿.${extension}`);
      return new Response('synthetic file bytes', {
        headers: { 'Content-Disposition': `attachment; filename*=UTF-8''${attachment}` },
      });
    }
  });
  await ui.render();
  await click('深度协作');
  await click(/^成果与进度/, dialog());
  await click('编辑成果', dialog());
  await edit(textarea(), mine);
  assert.ok(button('导出 Word', dialog()).disabled);
  await ui.render('other-p5');
  assert.equal(document.querySelector('dialog[open]'), null);
  await click('深度协作');
  await click(/^成果与进度/, dialog());
  assert.doesNotMatch(dialog().textContent!, /原保存正文|人工补充/);
  await ui.render();
  await click('深度协作');
  await click(/^成果与进度/, dialog());
  assert.equal(textarea().value, mine);
  await click('保存成果', dialog());
  assert.equal(textarea().value, mine);
  assert.match(dialog().textContent!, /新保存版/);
  assert.ok(button('保存成果', dialog()).disabled);
  await click('用当前版本继续编辑', dialog());
  await click('保存成果', dialog());
  assert.match(dialog().textContent!, /已保存人工修改/);
  await click('导出 Word', dialog());
  await click('导出 Markdown', dialog());
  const zip = dialog().querySelector<HTMLDetailsElement>('.p5-bundle')!;
  zip.open = true;
  await act(async () => zip.querySelectorAll('input')[1].click());
  await click('下载 ZIP 任务包', dialog());
  assert.deepEqual(ui.downloads, ['已改草稿.docx', '已改草稿.md', '已改草稿.zip']);
  await act(async () => {
    const source = ui.view.runs[0];
    ui.view.contextRevision = 'revoked-scope';
    ui.view.runs[0] = { ...source, blocked: true, items: [{ kind: 'brief', status: 'blocked' }] };
    window.dispatchEvent(new dom.window.Event('focus'));
  });
  assert.match(dialog().textContent!, /内容已保护/);
  assert.doesNotMatch(dialog().textContent!, /人工补充/);
  assert.equal(dialog().querySelector('textarea'), null);
});

test('取消运行保留成功项，交接独立预览、复核下载、确认和重新演练', async (t) => {
  const ui = setup(t, [runFixture([fixture('brief'), { kind: 'checklist', status: 'running' }])]);
  let handoffPreviews = 0;
  ui.handle((path, body) => {
    if (path.endsWith('/cancel') && !path.includes('/handoff/')) {
      assert.equal((body as CollaborationCancelRequest).execution, execution);
      ui.view.runs[0] = {
        ...runFixture([fixture('brief'), { kind: 'checklist', status: 'cancelled' }]),
        resumable: true,
      };
      return Response.json(ui.view);
    }
    if (path.endsWith('/handoff/preview')) {
      const input = body as { target: string; revision: string };
      assert.equal(input.target, 'developer');
      assert.equal(input.revision, 'brief-1');
      return Response.json({
        target: input.target,
        targetLabel: '开发工具',
        notice: '本机模拟，未真实发送',
        markdown: '# 合成范围\n\n交接的具体内容。',
        proof: `handoff-proof-${++handoffPreviews}`,
      });
    }
    if (path.endsWith('/handoff/execute')) {
      const input = body as { proof: string; operationId: string };
      assert.match(input.proof, /^handoff-proof-[13]$/);
      ui.view.handoffs.push({
        id: input.operationId,
        runId: briefId,
        kind: 'brief',
        target: 'developer',
        status: ui.view.handoffs.length ? 'simulated' : 'running',
      });
      return Response.json(ui.view);
    }
    if (path.endsWith('/handoff/cancel')) {
      ui.view.handoffs[0].status = 'cancelled';
      return Response.json(ui.view);
    }
  });
  await ui.render();
  await click('深度协作');
  await click(/^成果与进度/, dialog());
  await click('取消剩余生成', dialog());
  assert.match(dialog().textContent!, /草稿已保存/);
  assert.match(dialog().textContent!, /已取消/);
  const options = dialog().querySelector<HTMLDetailsElement>('.p5-document details')!;
  options.open = true;
  await selectValue(options.querySelector('select')!, 'developer');
  await click('预览交接内容', dialog());
  assert.match(dialog().textContent!, /本机模拟，未真实发送/);
  assert.match(dialog().textContent!, /交接的具体内容/);
  assert.equal(ui.view.handoffs.length, 0);
  await click('下载交接材料', dialog());
  assert.deepEqual(ui.downloads, ['老板汇报-开发工具-交接演练.md']);
  assert.equal(handoffPreviews, 2);
  await click('确认开始演练', dialog());
  await click('取消演练', dialog());
  assert.match(dialog().textContent!, /已取消演练，未真实发送/);
  await click('重新预览演练', dialog());
  await click('确认开始演练', dialog());
  assert.match(dialog().textContent!, /本机演练完成，未真实发送/);
  assert.equal(ui.requests.filter(({ path }) => path.endsWith('/handoff/execute')).length, 2);
});

test('技术清单保留实际生成的四列表格、分隔符转义及手编段落，预览不加载远程内容', async (t) => {
  const generated = createLocalDraft('checklist', {
    input: '复用采购月报条件，核对动态账期。',
    perspectives: ['business', 'data'],
    materials: [],
  });
  const added = [
    '',
    '',
    '## 人工补充',
    '',
    '核对项 | 条件 | 样例 | 回退',
    '--- | :--- | ---: | :---:',
    '渠道\\|门店 | **并列条件** | `A\\|B` | [人工复核](https://example.invalid/) ![证据图](https://example.invalid/file.png)',
    '核对后按原口径复跑。',
    '',
    '```md',
    '| 文档 | 示例 | 不是 | 表格 |',
    '| --- | --- | --- | --- |',
    '| 甲 | 乙 | 丙 | 丁 |',
    '```',
  ].join('\r\n');
  const markdown = generated.markdown + added;
  const prepared = fixture('checklist', markdown);
  prepared.result.title = generated.title;
  const ui = setup(t, [runFixture([prepared])]);
  await ui.render();
  await click('深度协作');
  await click(/^成果与进度/, dialog());
  const tables = [...dialog().querySelectorAll('table')];
  assert.equal(tables.length, 2);
  assert.deepEqual(
    [...tables[0].querySelectorAll('th[scope="col"]')].map((cell) => cell.textContent),
    ['核对项', '待确认口径或条件', '验证样例', '预期与失败处理'],
  );
  assert.match(tables[0].textContent!, /账期/);
  assert.equal(tables[1].closest('.p5-table-scroll')?.getAttribute('tabindex'), '0');
  assert.deepEqual(
    [...tables[1].querySelectorAll('td')].map((cell) => cell.textContent),
    ['渠道|门店', '并列条件', 'A|B', '人工复核 证据图'],
  );
  assert.equal(tables[1].querySelector('td strong')?.textContent, '并列条件');
  assert.equal(tables[1].querySelector('td code')?.textContent, 'A|B');
  assert.equal(dialog().querySelector('.p5-markdown a, .p5-markdown img'), null);
  assert.match(dialog().querySelector('.p5-markdown pre')!.textContent!, /文档 \| 示例/);
  assert.match(dialog().textContent!, /核对后按原口径复跑/);
  await click('编辑成果', dialog());
  assert.equal(textarea().value, markdown.replace(/\r\n/gu, '\n'));
});

test('旧执行的取消返回冲突，复核后由用户明确取消新执行', async (t) => {
  const run = runFixture([fixture('brief'), { kind: 'checklist', status: 'running' }]);
  const ui = setup(t, [run]);
  const retried = { ...run, execution: 'execution-2', revision: 'run-2' };
  const operations: CollaborationCancelRequest[] = [];
  ui.handle((path, body) => {
    if (!path.endsWith('/cancel')) return;
    const request = body as CollaborationCancelRequest;
    operations.push(request);
    assert.equal(request.runId, run.id);
    if (request.execution !== ui.view.runs[0].execution) {
      return Response.json(
        { error: { code: 'CONFLICT', message: '这次执行已结束，请重新核对当前进度。' } },
        { status: 409 },
      );
    }
    ui.view.runs[0] = { ...retried, items: [fixture('brief'), { kind: 'checklist', status: 'cancelled' }] };
    return Response.json(ui.view);
  });
  await ui.render();
  await click('深度协作');
  await click(/^成果与进度/, dialog());
  ui.view.runs[0] = retried;
  await click('取消剩余生成', dialog());
  assert.match(dialog().textContent!, /这次执行已结束/);
  assert.match(dialog().textContent!, /正在生成/);
  assert.deepEqual(
    operations.map(({ execution }) => execution),
    ['execution-1'],
  );
  await click('取消剩余生成', dialog());
  assert.match(dialog().textContent!, /已取消/);
  assert.deepEqual(
    operations.map(({ execution }) => execution),
    ['execution-1', 'execution-2'],
  );
  assert.notEqual(operations[0].operationId, operations[1].operationId);
});

test('空白可从上次本人记录预览，重新聚焦或切换不显示已过期的模型预览', async (t) => {
  const ui = setup(t);
  let finish: (response: Response) => void = () => {};
  const stale = () =>
    Response.json({
      proof: 'old-proof',
      method: 'model',
      kinds: ['brief'],
      perspectives: ['business'],
      context: { input: '', lastNote: '不可继续显示的旧预览正文', materials: [] },
      payloads: [],
      estimatedCalls: 1,
      remainingCalls: 4,
      cost: '价格未知',
    });
  ui.handle((path, body) => {
    if (!path.endsWith('/preview')) return;
    const request = body as CollaborationPreviewRequest;
    assert.equal(request.input.useLastNote, true);
    assert.equal(request.input.target.method, 'model');
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  await ui.render();
  await click('深度协作');
  assert.match(dialog().textContent!, /最近一条本人记录 · 未带入/);
  assert.ok(button('预览本轮范围', dialog()).disabled);
  await click('使用当前工作', dialog());
  assert.match(dialog().textContent!, /最近一条本人记录 · 已带入/);
  await selectValue(dialog().querySelector('select')!, 'primary/heavy');
  await click('预览本轮范围', dialog());
  await act(async () => finish(stale()));
  assert.match(dialog().textContent!, /不可继续显示的旧预览正文/);
  ui.view.contextRevision = 'scope-after-focus';
  await focusAgain();
  assert.doesNotMatch(dialog().textContent!, /不可继续显示的旧预览正文|确认生成草稿/);
  await click('预览本轮范围', dialog());
  const delayed = ui.requests.at(-1)?.signal;
  assert.equal(delayed?.aborted, false);
  await ui.render('other-p5');
  assert.equal(delayed?.aborted, true);
  await act(async () => finish(stale()));
  await click('深度协作');
  assert.doesNotMatch(dialog().textContent!, /不可继续显示的旧预览正文|确认生成草稿/);
  assert.equal(ui.requests.filter(({ path }) => path.endsWith('/execute')).length, 0);
});
