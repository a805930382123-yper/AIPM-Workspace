import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import type { CollaborationRun, CollaborationView, DeliverableKind } from '../services/collaboration/types';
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
const { CollaborationDialog } = await import('../app/pages/workspaces/CollaborationDialog');
const updatedAt = '2026-12-29T03:00:00.000Z';
const story = '# 采购月报 Demo\n\n## 操作与页面反馈\n\n1. 选择关账月份，显示本期和比较期。';

function run(id: string, kinds: DeliverableKind[]): CollaborationRun {
  return {
    id,
    createdAt: updatedAt,
    execution: 'execution-1',
    revision: 'run-version',
    method: 'local',
    kinds,
    perspectives: ['product'],
    stale: id === 'demo-run',
    resumable: false,
    items: kinds.map((kind) => ({
      kind,
      status: 'succeeded',
      result: {
        title: kind === 'demo' ? '采购月报 Demo' : '样例汇报',
        revision: `${id}-${kind}-1`,
        markdown: kind === 'demo' ? story : '# 样例汇报\n\n已保存内容',
        edited: false,
        updatedAt,
      },
    })),
  };
}

function setup(t: TestContext, runs: CollaborationRun[] = [run('demo-run', ['brief', 'demo'])]) {
  const workspace: SpaceView = {
    id: 'p9a-synthetic',
    title: '采购月报',
    updatedAt,
    revision: 'workspace-1',
    calls: 0,
    limit: null,
    draft: { body: '', questions: '', cursor: 0, revision: 'draft-1' },
    sources: [],
    messages: [],
  };
  const view: CollaborationView = {
    spaceRevision: workspace.revision,
    contextRevision: 'scope-1',
    blocked: false,
    runs,
    hasLastNote: false,
    recommendation: { kinds: ['demo'], perspectives: ['product'] },
    handoffs: [],
  };
  const calls: Array<{ path: string; body: unknown; signal?: AbortSignal | null }> = [];
  const downloads: string[] = [];
  const scratchBySpace = new Map();
  let handler: ((path: string, body: unknown) => Response | Promise<Response> | undefined) | undefined;
  const originalFetch = globalThis.fetch;
  const originalClick = dom.window.HTMLAnchorElement.prototype.click;
  dom.window.HTMLAnchorElement.prototype.click = function () {
    downloads.push(this.download);
  };
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path === '/api/weekly-plans/session') return Response.json({ writeToken: 'offline-token' });
    if (path === '/api/workspaces/models') return Response.json({ options: [] });
    if (path.startsWith('/api/workspaces/')) return Response.json({ ...workspace, id: path.split('/').at(-1) });
    assert.equal(init?.cache, 'no-store');
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path, body, signal: init?.signal });
    if (body) assert.equal(new Headers(init?.headers).get('X-FMCG-Weekly-Plan-Token'), 'offline-token');
    const matched = handler?.(path, body);
    if (matched) return matched;
    if (path === '/api/collaboration/another-space') return Response.json({ ...view, runs: [] });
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
    calls,
    downloads,
    handle: (next: NonNullable<typeof handler>) => {
      handler = next;
    },
    render: (spaceId = workspace.id) =>
      act(async () =>
        root.render(
          <CollaborationDialog
            key={spaceId}
            spaceId={spaceId}
            workspace={{ ...workspace, id: spaceId }}
            discussion=""
            scratchBySpace={scratchBySpace}
            onClose={() => {}}
          />,
        ),
      ),
  };
}

const button = (label: string | RegExp) =>
  Array.from(document.querySelectorAll('button')).find((item) => {
    const text = item.textContent!.trim();
    return typeof label === 'string' ? text === label : label.test(text);
  });
const click = (label: string | RegExp) =>
  act(async () => {
    const target = button(label);
    assert.ok(target, String(label));
    target.focus();
    target.click();
  });
const frame = () => document.querySelector('iframe');
const samplePreview = (text = '合成试跑步骤') => Response.json({ mode: 'monthly', html: `<p>${text}</p>` });

test('只从选中的已保存故事线试跑，返回成果，按版本分别下载两种文件', async (t) => {
  const ui = setup(t);
  ui.handle((path) => {
    if (path.endsWith('/demo/preview')) return samplePreview();
    if (path.endsWith('/demo/file')) return new Response('synthetic attachment');
  });
  await ui.render();
  assert.match(document.body.textContent!, /保存后可试跑/);
  await click(/^成果与进度/);
  assert.equal(button('试跑 Demo'), undefined);
  await click('Demo 故事线');
  assert.ok(button('试跑 Demo'));
  assert.match(document.body.textContent!, /基于较早的手稿/);
  assert.ok(button('导出 PowerPoint'));
  assert.match(document.body.textContent!, /交接演练/);
  assert.equal(
    ui.calls.some(({ body }) => body),
    false,
  );
  await click('试跑 Demo');
  assert.equal(frame()?.getAttribute('sandbox'), 'allow-scripts');
  assert.equal(frame()?.srcdoc, '<p>合成试跑步骤</p>');
  assert.match(document.body.textContent!, /用虚构数据试跑采购月报 · 仅本机，未发送/);
  assert.match(document.body.textContent!, /原稿可能含资料摘录，保存前请核对/);
  assert.ok(button('下载离线 HTML')!.compareDocumentPosition(frame()!) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.deepEqual(ui.downloads, []);
  await click('下载离线 HTML');
  await click('下载开发包 ZIP');
  assert.deepEqual(ui.downloads, ['demo.html', 'demo-development.zip']);
  const scope = { runId: 'demo-run', revision: 'demo-run-demo-1' };
  assert.deepEqual(
    ui.calls.filter(({ body }) => body).map(({ path, body }) => [path.split('/demo/')[1], body]),
    [
      ['preview', scope],
      ['file', { ...scope, format: 'html' }],
      ['file', { ...scope, format: 'zip' }],
    ],
  );
  await click('返回成果');
  assert.equal(frame(), null);
  assert.equal(document.activeElement, button('试跑 Demo'));
});

test('编辑未保存时先保存，普通请求失败可重试，权限变更清除试跑', async (t) => {
  const ui = setup(t, [run('demo-run', ['demo'])]);
  let failPreview = true;
  ui.handle((path, body) => {
    if (path.endsWith('/edit')) {
      const result = ui.view.runs[0].items[0].result!;
      result.revision = 'saved-2';
      result.markdown = (body as { markdown: string }).markdown;
      return Response.json(ui.view);
    }
    if (path.endsWith('/demo/preview')) {
      if (failPreview) return Response.json({ error: { message: '请补写操作步骤' } }, { status: 400 });
      assert.deepEqual(body, { runId: 'demo-run', revision: 'saved-2' });
      return samplePreview();
    }
    if (path.endsWith('/demo/file')) {
      const previous = ui.view.runs[0];
      ui.view.runs[0] = { ...previous, blocked: true, items: [{ kind: 'demo', status: 'blocked' }] };
      return Response.json({ error: { message: '这份故事线的资料权限已失效' } }, { status: 403 });
    }
  });
  await ui.render();
  await click(/^成果与进度/);
  await click('编辑成果');
  const field = document.querySelector('textarea')!;
  const editedStory = `${story}\n2. 切换比较期。`;
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(field, editedStory);
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
  assert.equal(button('试跑 Demo'), undefined);
  assert.match(document.body.textContent!, /请先保存成果，再试跑 Demo/);
  assert.equal(field.value, editedStory);
  await click('保存成果');
  await click('试跑 Demo');
  assert.equal(frame(), null);
  assert.match(document.querySelector('[role="alert"]')?.textContent ?? '', /请补写操作步骤/);
  failPreview = false;
  await click('重试试跑');
  assert.ok(frame());
  await click('下载开发包 ZIP');
  assert.equal(frame(), null);
  assert.match(document.body.textContent!, /资料权限已失效/);
  assert.equal(button('试跑 Demo'), undefined);
  assert.deepEqual(ui.downloads, []);
});

test('换成果、换轮次、换保存版本或离开空间时，中止迟到的预览和下载', async (t) => {
  const ui = setup(t, [run('demo-run', ['brief', 'demo']), run('another-run', ['demo'])]);
  let deferPreview = true;
  let respond!: (response: Response) => void;
  ui.handle((path) => {
    if (path.endsWith('/demo/preview') && !deferPreview) return samplePreview();
    if (/\/demo\/(preview|file)$/.test(path))
      return new Promise((resolve) => {
        respond = resolve;
      });
  });
  await ui.render();
  await click(/^成果与进度/);
  await click('Demo 故事线');
  await click('试跑 Demo');
  const oldPreview = ui.calls.at(-1)?.signal;
  await click('老板汇报');
  assert.equal(oldPreview?.aborted, true);
  await act(async () => respond(samplePreview('不应显示的迟到预览')));
  assert.equal(frame(), null);

  deferPreview = false;
  await click('Demo 故事线');
  await click('试跑 Demo');
  assert.ok(frame());
  await click('下载离线 HTML');
  const oldFile = ui.calls.at(-1)?.signal;
  ui.view.runs[0].items[1].result!.revision = 'changed';
  await act(async () => window.dispatchEvent(new dom.window.Event('focus')));
  assert.equal(oldFile?.aborted, true);
  assert.equal(frame(), null);
  await act(async () => respond(new Response('迟到旧版本的文件')));
  assert.deepEqual(ui.downloads, []);

  await click('试跑 Demo');
  assert.ok(frame());
  await click('下载开发包 ZIP');
  const crossRun = ui.calls.at(-1)?.signal;
  await act(async () => {
    const picker = document.querySelector('select')!;
    picker.value = 'another-run';
    picker.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
  assert.equal(crossRun?.aborted, true);
  await act(async () => respond(new Response('迟到旧轮次的文件')));
  assert.equal(frame(), null);
  assert.deepEqual(ui.downloads, []);

  await click('试跑 Demo');
  await click('下载开发包 ZIP');
  const crossSpace = ui.calls.at(-1)?.signal;
  await ui.render('another-space');
  assert.equal(crossSpace?.aborted, true);
  await act(async () => respond(new Response('迟到旧空间的文件')));
  await click(/^成果与进度/);
  assert.equal(button('试跑 Demo'), undefined);
  assert.equal(frame(), null);
  assert.deepEqual(ui.downloads, []);
});

test('从试跑框回到工作台时保留互动页面并复核范围', async (t) => {
  const ui = setup(t, [run('demo-run', ['demo'])]);
  ui.handle((path) => (path.endsWith('/demo/preview') ? samplePreview() : undefined));
  await ui.render();
  await click(/^成果与进度/);
  await click('试跑 Demo');
  const current = frame()!;
  await act(async () => current.focus());
  assert.equal(document.activeElement, current);
  assert.equal(document.hasFocus(), true);

  const before = ui.calls.length;
  await act(async () => {
    window.dispatchEvent(new dom.window.Event('blur'));
    await Promise.resolve();
    window.dispatchEvent(new dom.window.Event('focus'));
  });
  assert.equal(frame(), current);
  assert.ok(ui.calls.slice(before).some(({ path, body }) => path === '/api/collaboration/p9a-synthetic' && !body));

  ui.view.contextRevision = 'new-scope';
  await act(async () => {
    window.dispatchEvent(new dom.window.Event('blur'));
    await Promise.resolve();
    window.dispatchEvent(new dom.window.Event('focus'));
  });
  assert.equal(frame(), null);
});
