import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import type { CollaborationRun, CollaborationView, DeliverableKind } from '../services/collaboration/types';
import type { SpaceView } from '../services/workspaces/types';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
class ClipboardItemDouble {
  constructor(readonly formats: Record<string, Blob>) {}
}
for (const [name, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  Event: dom.window.Event,
  Node: dom.window.Node,
  ClipboardItem: ClipboardItemDouble,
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
const { WorkspaceEditor } = await import('../app/pages/workspaces/WorkspaceEditor');
const { CollaborationDialog } = await import('../app/pages/workspaces/CollaborationDialog');

const timestamp = '2026-12-29T03:00:00.000Z';
const prepared = {
  html: '<div><h1>采购月报</h1><ol start="3"><li><strong>关账</strong></li></ol><table><thead><tr><th>事项</th><th>依据</th><th>结果</th><th>后续</th></tr></thead><tbody><tr><td>补报</td><td>虚构访谈</td><td>待核对</td><td>联系采购</td></tr></tbody></table></div>',
  text: '采购月报\n\n3. 关账\n\n事项\t依据\t结果\t后续\n补报\t虚构访谈\t待核对\t联系采购',
};
type CopyCall = { path: string; body: unknown; signal?: AbortSignal | null };
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => (resolve = settle));
  return { promise, resolve };
};

function makeRun(id: string, kinds: DeliverableKind[]): CollaborationRun {
  return {
    id,
    createdAt: timestamp,
    execution: 'execution-1',
    revision: `${id}-1`,
    method: 'local',
    kinds,
    perspectives: ['product'],
    stale: false,
    resumable: false,
    items: kinds.map((kind) => ({
      kind,
      status: 'succeeded',
      result: {
        title: '采购月报',
        revision: `${id}-${kind}-1`,
        markdown: '保存的已选成果',
        updatedAt: timestamp,
        edited: false,
      },
    })),
  };
}

function setup(t: TestContext) {
  const originalFetch = globalThis.fetch;
  const root = createRoot(document.querySelector('#root')!);
  const scratch = new Map();
  const workspace: SpaceView = {
    id: 'p9b-synthetic',
    revision: 'space-1',
    title: '自动资料标题',
    updatedAt: timestamp,
    calls: 0,
    limit: null,
    draft: { body: '保存的草稿', questions: '保存的问题', cursor: 0, revision: 'draft-1' },
    sources: [],
    messages: [],
  };
  const view: CollaborationView = {
    spaceRevision: workspace.revision,
    contextRevision: 'scope-1',
    blocked: false,
    runs: [makeRun('first', ['brief', 'checklist', 'demo']), makeRun('other', ['brief'])],
    hasLastNote: false,
    recommendation: { kinds: ['brief'], perspectives: ['product'] },
    handoffs: [],
  };
  const calls: CopyCall[] = [];
  const writes: ClipboardItemDouble[][] = [];
  const textWrites: string[] = [];
  const closeCalls: string[] = [];
  const rich = {
    write: (items: ClipboardItemDouble[]) => {
      writes.push(items);
      return Promise.resolve();
    },
  };
  const plain = {
    writeText: (text: string) => {
      textWrites.push(text);
      return Promise.resolve();
    },
  };
  const setClipboard = (clipboard?: typeof rich | typeof plain | (typeof rich & typeof plain)) => {
    Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
  };
  setClipboard({ ...rich, ...plain });
  const handlers: { copy?: (call: CopyCall) => Response | Promise<Response> } = {};
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path === '/api/weekly-plans/session') return Response.json({ writeToken: 'offline-token' });
    if (path === '/api/workspaces/models') return Response.json({ options: [] });
    if (path === '/api/workspaces') return Response.json({ items: [], warnings: [] });
    if (path === `/api/collaboration/${workspace.id}`) return Response.json(view);
    if (path === `/api/workspaces/${workspace.id}`) return Response.json(workspace);
    const body = JSON.parse(String(init?.body));
    assert.equal(init?.cache, 'no-store');
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('X-FMCG-Weekly-Plan-Token'), 'offline-token');
    assert.equal(new Headers(init?.headers).get('Content-Type'), 'application/json');
    if (path === `/api/workspaces/${workspace.id}/commands`) {
      assert.equal(body.command.type, 'save');
      const next = Number(workspace.revision.split('-').at(-1)) + 1;
      workspace.revision = `space-${next}`;
      workspace.draft = { ...body.command.draft, revision: `draft-${next}` };
      return Response.json(workspace);
    }
    assert.ok(
      [`/api/workspaces/${workspace.id}/feishu-copy`, `/api/collaboration/${workspace.id}/feishu-copy`].includes(path),
      path,
    );
    const call = { path, body, signal: init?.signal };
    calls.push(call);
    return handlers.copy?.(call) ?? Response.json(prepared);
  };
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.sessionStorage.clear();
    globalThis.fetch = originalFetch;
  });
  return {
    workspace,
    view,
    handlers,
    calls,
    writes,
    textWrites,
    closeCalls,
    setClipboard,
    plain,
    renderDraft: () =>
      act(async () =>
        root.render(
          <WorkspaceEditor
            spaceId={workspace.id}
            collaborationScratch={scratch}
            onOpen={() => {}}
            onNew={() => {}}
            onSettings={() => {}}
          />,
        ),
      ),
    renderCollaboration: () =>
      act(async () =>
        root.render(
          <CollaborationDialog
            spaceId={workspace.id}
            workspace={workspace}
            discussion=""
            scratchBySpace={scratch}
            onClose={() => closeCalls.push('collaboration')}
          />,
        ),
      ),
  };
}

const modal = () => document.querySelector<HTMLDialogElement>('dialog.p9b-copy-dialog[open]');
const preview = () => modal()?.querySelector('.p9b-copy-preview');
const button = (label: string | RegExp, scope: ParentNode = document) =>
  Array.from(scope.querySelectorAll('button')).find(({ textContent }) =>
    typeof label === 'string' ? textContent?.trim() === label : label.test(textContent?.trim() ?? ''),
  );
async function click(label: string | RegExp, scope?: ParentNode) {
  const target = button(label, scope);
  assert.ok(target, String(label));
  await act(async () => {
    target.focus();
    target.click();
  });
}

test('工作草稿一次点击时写入两种格式，等待真实成功后提示', async (t) => {
  const ui = setup(t);
  const completion = deferred<void>();
  ui.setClipboard({
    write: (items) => {
      ui.writes.push(items);
      return completion.promise;
    },
  });
  await ui.renderDraft();
  assert.ok(button('导出 Markdown'));
  await click('复制到飞书');
  assert.deepEqual(
    ui.calls.map(({ path, body }) => [path, body]),
    [['/api/workspaces/p9b-synthetic/feishu-copy', { revision: 'space-1' }]],
  );
  assert.equal(modal(), null);
  assert.equal(ui.writes.length, 1);
  const { formats } = ui.writes[0][0];
  assert.deepEqual(Object.keys(formats), ['text/html', 'text/plain']);
  assert.equal(await formats['text/html'].text(), prepared.html);
  assert.equal(await formats['text/plain'].text(), prepared.text);
  assert.match(document.body.textContent!, /正在写入剪贴板/);
  assert.doesNotMatch(document.body.textContent!, /已复制/);
  await act(async () => completion.resolve());
  assert.match(
    document.querySelector('.p9b-copy [role="status"]')?.textContent ?? '',
    /已复制排版和文字.*飞书文档粘贴/,
  );
  assert.doesNotMatch(document.querySelector('.p9b-copy')?.textContent ?? '', /核对敏感信息/);
});

test('未保存或空白工作稿不给复制，编辑中止迟到旧稿并可保存重试', async (t) => {
  const ui = setup(t);
  ui.workspace.draft = { ...ui.workspace.draft, body: '', questions: '' };
  await ui.renderDraft();
  assert.equal(button('复制到飞书')?.disabled, true);
  const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="编辑 Markdown 草稿"]')!;
  const edit = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
      field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  await edit('保存后可复制');
  assert.match(document.querySelector('.p9b-copy')?.textContent ?? '', /请先保存草稿/);
  assert.equal(ui.calls.length, 0);
  await click('保存草稿');
  const pending = deferred<Response>();
  ui.handlers.copy = () => pending.promise;
  await click('复制到飞书');
  await edit('稍后的未保存内容');
  assert.equal(ui.calls[0].signal?.aborted, true);
  await act(async () => pending.resolve(Response.json(prepared)));
  assert.equal(ui.writes.length, 0);
  assert.equal(button('复制到飞书')?.disabled, true);
  await click('保存草稿');
  delete ui.handlers.copy;
  await click('复制到飞书');
  assert.deepEqual(ui.calls[1].body, { revision: 'space-3' });
  assert.equal(ui.writes.length, 1);
});

test('深度协作只发送选中成果和版本，双层对话框预览安全排版并返回原稿', async (t) => {
  const ui = setup(t);
  await ui.renderCollaboration();
  await click(/^成果与进度/);
  await click('技术核对清单');
  ui.handlers.copy = () =>
    Response.json({
      ...prepared,
      html:
        prepared.html.replace('<h1>', '<h1 onclick="run()">') +
        '<img src="/uncalled"><script>run()</script><a href="/uncalled">link</a>',
    });
  await click('看排版');
  assert.equal(document.querySelectorAll('dialog[open]').length, 2);
  assert.equal(preview()?.querySelectorAll('th').length, 4);
  assert.equal(preview()?.querySelectorAll('td').length, 4);
  assert.equal(preview()?.querySelector('.p9b-copy-table table')?.querySelectorAll('td').length, 4);
  assert.equal(preview()?.querySelector('ol')?.start, 3);
  assert.equal(preview()?.querySelector('strong')?.textContent, '关账');
  assert.equal(preview()?.querySelector('img, script, a, [onclick]'), null);
  assert.equal(ui.writes.length, 0);
  await act(async () => {
    modal()!.dispatchEvent(new dom.window.Event('cancel', { cancelable: true }));
  });
  assert.equal(modal(), null);
  assert.equal(ui.closeCalls.length, 0);
  await click('看排版');
  await click('返回原稿', modal()!);
  assert.equal(modal(), null);
  assert.equal(document.activeElement, button('看排版'));
  assert.ok(button('导出 Excel'));
  assert.match(document.body.textContent!, /交接演练/);
  delete ui.handlers.copy;
  await click('看排版');
  await click('复制到飞书', modal()!);
  assert.equal(ui.calls.length, 4);
  for (const { path, body } of ui.calls) {
    assert.equal(path, '/api/collaboration/p9b-synthetic/feishu-copy');
    assert.deepEqual(body, { runId: 'first', kind: 'checklist', revision: 'first-checklist-1' });
  }
  assert.equal(await ui.writes[0][0].formats['text/html'].text(), prepared.html);
  await click('Demo 故事线');
  assert.equal(button('复制到飞书'), undefined);
  assert.ok(button('试跑 Demo'));
});

test('写入遭拒可选择文本，重试重新核对并说明纯文本结果', async (t) => {
  const ui = setup(t);
  ui.setClipboard({ ...ui.plain, write: () => Promise.reject(new DOMException('测试权限拒绝', 'NotAllowedError')) });
  await ui.renderDraft();
  await click('复制到飞书');
  assert.equal(ui.textWrites.length, 0);
  const field = modal()?.querySelector('textarea');
  assert.ok(field?.readOnly);
  assert.equal(field.value, prepared.text);
  assert.doesNotMatch(document.body.textContent!, /已复制/);
  await click('选择文本', modal()!);
  assert.equal(field.selectionStart, 0);
  assert.equal(field.selectionEnd, prepared.text.length);
  ui.setClipboard();
  await click('重试复制', modal()!);
  assert.equal(modal()?.querySelector('textarea')?.value, prepared.text);
  assert.doesNotMatch(document.body.textContent!, /已复制/);
  ui.setClipboard(ui.plain);
  ui.handlers.copy = () => Response.json({ html: '<p>重试后核对的版本</p>', text: '重试后核对的版本' });
  await click('重试复制', modal()!);
  assert.equal(ui.calls.length, 3);
  assert.deepEqual(ui.textWrites, ['重试后核对的版本']);
  assert.equal(modal(), null);
  assert.match(document.querySelector('.p9b-copy [role="status"]')?.textContent ?? '', /已复制纯文本/);
});

test('旧版本阻止复制并保留反馈，下一次使用新版本，撤权清除预览', async (t) => {
  const ui = setup(t);
  await ui.renderCollaboration();
  await click(/^成果与进度/);
  const run = ui.view.runs[0];
  ui.handlers.copy = () => {
    run.items[0].result!.revision = 'new-version';
    return Response.json({ error: { message: '已保存成果的版本已更新。' } }, { status: 409 });
  };
  await click('复制到飞书');
  assert.match(document.querySelector('.p9b-copy [role="alert"]')?.textContent ?? '', /版本已更新/);
  assert.deepEqual(ui.writes, []);
  delete ui.handlers.copy;
  await click('看排版');
  assert.deepEqual(ui.calls[1].body, { runId: 'first', kind: 'brief', revision: 'new-version' });
  assert.ok(preview());
  ui.handlers.copy = () => {
    run.blocked = true;
    return Response.json({ error: { message: '成果授权已撤回。' } }, { status: 403 });
  };
  await click('复制到飞书', modal()!);
  assert.equal(modal(), null);
  assert.equal(button('复制到飞书'), undefined);
  assert.match(document.body.textContent!, /内容已保护/);
  assert.deepEqual(ui.writes, []);
});

test('切成果、切轮次和离开页面时迟到响应与剪贴板隔离', async (t) => {
  const ui = setup(t);
  await ui.renderCollaboration();
  await click(/^成果与进度/);
  const pending = deferred<Response>();
  ui.handlers.copy = () => pending.promise;
  await click('复制到飞书');
  await click('技术核对清单');
  assert.equal(ui.calls[0].signal?.aborted, true);
  await click('复制到飞书');
  const select = document.querySelector<HTMLSelectElement>('.p5-results select')!;
  await act(async () => {
    select.value = 'other';
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
  assert.equal(ui.calls[1].signal?.aborted, true);
  await click('复制到飞书');
  assert.deepEqual(ui.calls[2].body, { runId: 'other', kind: 'brief', revision: 'other-brief-1' });
  await ui.renderDraft();
  assert.equal(ui.calls[2].signal?.aborted, true);
  await act(async () => pending.resolve(Response.json(prepared)));
  assert.deepEqual(ui.writes, []);
  assert.equal(modal(), null);
});
