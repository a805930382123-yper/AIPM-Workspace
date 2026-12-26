import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import type { SpaceRef, SpaceView } from '../services/workspaces/types';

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

const space = (changes: Partial<SpaceView> = {}): SpaceView => ({
  id: 'space-a',
  title: '采购晨报',
  revision: 'one',
  updatedAt: '2026-12-26T04:00:00Z',
  messages: [],
  sources: [],
  draft: { revision: 'draft-one', body: '', questions: '', cursor: 0 },
  calls: 0,
  limit: null,
  ...changes,
});

function setup(t: TestContext, handle: (path: string, init?: RequestInit) => Response | Promise<Response>) {
  const original = globalThis.fetch;
  const opened: string[] = [];
  const requests: Array<{ path: string; init?: RequestInit }> = [];
  window.sessionStorage.clear();
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    requests.push({ path, init });
    if (path === '/api/weekly-plans/session') return Response.json({ writeToken: 'fixture-token' });
    return handle(path, init);
  };
  const root = createRoot(document.querySelector('#root')!);
  t.after(async () => {
    await act(async () => root.unmount());
    globalThis.fetch = original;
  });
  return {
    opened,
    requests,
    render: (spaceId?: string) =>
      act(async () =>
        root.render(
          <WorkspacePage spaceId={spaceId} onOpen={(id) => opened.push(id)} onNew={() => {}} onSettings={() => {}} />,
        ),
      ),
  };
}

async function edit(label: string, value: string) {
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)!;
  assert.ok(field, label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
  return field;
}

function button(label: string, parent: ParentNode = document) {
  const match = [...parent.querySelectorAll('button')].find(
    (candidate) => candidate.getAttribute('aria-label') === label || candidate.textContent?.trim() === label,
  );
  assert.ok(match, label);
  return match;
}

const click = (label: string, parent?: ParentNode) => act(async () => button(label, parent).click());

test('下载只使用服务端导出标题或通用名称，保留导出的 Markdown 原样', async (t) => {
  const markdown = '# 草稿正文的标题\n\n同一份草稿。';
  const filenames: string[] = [];
  const blobs: Blob[] = [];
  const createObjectURL = URL.createObjectURL;
  const anchorClick = dom.window.HTMLAnchorElement.prototype.click;
  URL.createObjectURL = (blob) => {
    assert.ok(blob instanceof Blob);
    blobs.push(blob);
    return 'blob:workspace-test';
  };
  dom.window.HTMLAnchorElement.prototype.click = function () {
    filenames.push(this.download);
  };
  t.after(() => {
    URL.createObjectURL = createObjectURL;
    dom.window.HTMLAnchorElement.prototype.click = anchorClick;
  });

  let downloads = 0;
  const ui = setup(t, (path, init) => {
    if (path === '/api/workspaces/models') return Response.json({ options: [] });
    if (path === '/api/workspaces/space-a') return Response.json(space({ title: '不宜外露的内部会议题名' }));
    assert.equal(path, '/api/workspaces/space-a/export');
    assert.deepEqual(JSON.parse(String(init?.body)), { revision: 'one' });
    return Response.json(++downloads === 1 ? { markdown, title: '核对/通过:采购' } : { markdown });
  });
  await ui.render('space-a');
  await click('导出 Markdown');
  await click('导出 Markdown');
  assert.deepEqual(filenames, ['核对_通过_采购.md', '工作空间.md']);
  assert.deepEqual(await Promise.all(blobs.map((blob) => blob.text())), [markdown, markdown]);
});

test('不完整的最近工作响应可重试，恢复后仍能进入工作空间', async (t) => {
  let loads = 0;
  const ui = setup(t, (path) => {
    assert.equal(path, '/api/workspaces');
    return Response.json(++loads === 1 ? { items: [] } : { items: [space()], warnings: [] });
  });
  await ui.render();
  assert.match(document.body.textContent!, /读取最近工作失败/u);
  await click('重试');
  const entry = [...document.querySelectorAll('button')].find(
    (item) => item.querySelector('span')?.textContent === '采购晨报',
  );
  assert.ok(entry);
  await act(async () => entry.click());
  assert.deepEqual(ui.opened, ['space-a']);
});

test('日历、周任务和资讯在原弹窗重新核对原记录，返回片段时保留手稿', async (t) => {
  const refs: SpaceRef[] = [
    { kind: 'local', id: 'local-id' },
    { kind: 'weekly', id: 'weekly-id' },
    { kind: 'news', id: 'news-id', date: '2026-12-26', section: 'fmcg' },
  ];
  const titles = ['日历条目', '周任务条目', '资讯条目'];
  let reads = 0;
  const ui = setup(t, (path) => {
    if (path === '/api/workspaces/models') return Response.json({ options: [] });
    assert.equal(path, '/api/workspaces/space-a');
    ++reads;
    return Response.json(
      space({
        sources: refs.map((ref, i) => ({
          ref,
          title: titles[i],
          sendable: false,
          excerpt: `${titles[i]}片段`,
          original: {
            text: `${titles[i]}最新详情 ${reads}`,
            ...(ref.kind === 'news' ? { url: 'https://example.test/source' } : {}),
          },
        })),
      }),
    );
  });
  await ui.render('space-a');
  await edit('编辑 Markdown 草稿', '正在编辑的手稿');
  await act(async () => document.querySelector<HTMLElement>('.p2-sources summary')!.click());
  for (const title of titles) {
    await click(title);
    const dialog = document.querySelector('dialog')!;
    assert.match(dialog.textContent!, new RegExp(`${title}片段`, 'u'));
    assert.doesNotMatch(dialog.textContent!, /最新详情/u);
    const beforeCheck = reads;
    await click('回查原文', dialog);
    assert.equal(document.querySelector('dialog'), dialog);
    assert.equal(reads, beforeCheck + 1);
    assert.match(dialog.textContent!, new RegExp(`${title}最新详情 ${reads}`, 'u'));
    if (title === '资讯条目') {
      const link = dialog.querySelector('a')!;
      assert.equal(link.href, 'https://example.test/source');
      assert.equal(link.target, '_blank');
      assert.equal(link.getAttribute('referrerpolicy'), 'no-referrer');
      assert.match(dialog.textContent!, /摘录或摘要/u);
    }
    await click('返回片段', dialog);
    assert.doesNotMatch(dialog.textContent!, /最新详情/u);
    await click('关闭', dialog);
  }
  assert.equal(
    document.querySelector<HTMLTextAreaElement>('[aria-label="编辑 Markdown 草稿"]')!.value,
    '正在编辑的手稿',
  );
});

test('重新回查失败或来源解除关联时隐藏旧详情，资讯只启用安全外链', async (t) => {
  const ref = { kind: 'news', id: 'news-id', date: '2026-12-26', section: 'fmcg' } as const;
  let mode: 'readable' | 'failed' | 'detached' = 'readable';
  const ui = setup(t, (path) => {
    if (path === '/api/workspaces/models') return Response.json({ options: [] });
    assert.equal(path, '/api/workspaces/space-a');
    if (mode === 'failed') return Response.json({ error: { code: 'FAILED' } }, { status: 500 });
    return Response.json(
      space({
        sources:
          mode === 'detached'
            ? []
            : [
                {
                  ref,
                  title: '资讯片段',
                  sendable: false,
                  excerpt: '简单片段',
                  original: { text: '原记录明细', url: 'javascript:void(0)' },
                },
              ],
      }),
    );
  });
  await ui.render('space-a');
  await click('资讯片段');
  const dialog = document.querySelector('dialog')!;
  await click('回查原文', dialog);
  assert.match(dialog.textContent!, /原记录明细/u);
  assert.equal(dialog.querySelector('a'), null);
  await click('返回片段', dialog);
  mode = 'failed';
  await click('回查原文', dialog);
  assert.doesNotMatch(document.body.textContent!, /原记录明细/u);
  mode = 'readable';
  await click('重新读取工作空间');
  await click('资讯片段');
  await click('回查原文', document.querySelector('dialog')!);
  mode = 'detached';
  await act(async () => window.dispatchEvent(new dom.window.Event('focus')));
  assert.equal(document.querySelector('dialog'), null);
  assert.doesNotMatch(document.body.textContent!, /原记录明细/u);
});

test('从一句原话创建空间，只保存到本机并进入新空间', async (t) => {
  const idea = '  想给采购做一份晨报  ';
  const ui = setup(t, (path, init) => {
    assert.equal(path, '/api/workspaces');
    if (!init?.method) return Response.json({ items: [], warnings: [] });
    const input = JSON.parse(String(init.body));
    assert.equal(input.idea, idea);
    assert.match(input.operationId, /^[\da-f-]{36}$/u);
    assert.equal(new Headers(init.headers).get('X-FMCG-Weekly-Plan-Token'), 'fixture-token');
    return Response.json(space());
  });
  await ui.render();
  await edit('用一句话记下想法', idea);
  await click('开始工作');
  assert.deepEqual(ui.opened, ['space-a']);
  assert.deepEqual(
    ui.requests.map(({ path }) => path),
    ['/api/workspaces', '/api/weekly-plans/session', '/api/workspaces'],
  );
});

test('切换空间保留各自未保存的手稿和输入，拒绝迟到的旧空间读取', async (t) => {
  let deliverLate: (value: Response) => void = () => {};
  const ui = setup(t, (path) => {
    if (path === '/api/workspaces') return Response.json({ items: [], warnings: [] });
    if (path === '/api/workspaces/models') return Response.json({ options: [] });
    if (path === '/api/workspaces/late') return new Promise<Response>((resolve) => (deliverLate = resolve));
    if (path === '/api/workspaces/space-b') return Response.json(space({ id: 'space-b', title: '另一个空间' }));
    if (path === '/api/workspaces/space-a') return Response.json(space());
    throw Error(path);
  });
  await ui.render('space-a');
  await edit('编辑 Markdown 草稿', '采购草稿只属于这里');
  await edit('讨论输入', '这句话还没发');
  await ui.render('late');
  await ui.render('space-b');
  await act(async () => deliverLate(Response.json(space({ id: 'late', title: '过时内容' }))));
  assert.match(document.body.textContent!, /另一个空间/u);
  assert.doesNotMatch(document.body.textContent!, /过时内容|采购草稿只属于这里|这句话还没发/u);
  assert.equal(document.querySelector<HTMLTextAreaElement>('[aria-label="讨论输入"]')!.value, '');
  await ui.render('space-a');
  assert.equal(
    document.querySelector<HTMLTextAreaElement>('[aria-label="编辑 Markdown 草稿"]')!.value,
    '采购草稿只属于这里',
  );
  assert.equal(document.querySelector<HTMLTextAreaElement>('[aria-label="讨论输入"]')!.value, '这句话还没发');
});

test('把原话带入已有讨论输入，先核对实际出站内容，再显式确认或取消', async (t) => {
  const model = { endpoint: 'primary', tier: 'heavy', label: '主端点专业', model: 'fixture-deep' } as const;
  const initial = space({
    messages: [{ id: 'idea', at: '2026-12-26T04:00:00Z', role: 'user', text: '希望系统记住我' }],
  });
  const wireText = '业务限制\n\n用户说明：先拆一下\n\n希望系统记住我';
  const cost = '本次发起 1 次调用。单价未知，费用由所选服务商结算。';
  const ui = setup(t, (path, init) => {
    if (path === '/api/workspaces/space-a') return Response.json(initial);
    if (path === '/api/workspaces/models') return Response.json({ options: [model] });
    const input = JSON.parse(String(init?.body));
    assert.equal(input.ask.text, '先拆一下\n\n希望系统记住我');
    assert.deepEqual(input.ask.target, { endpoint: 'primary', tier: 'heavy' });
    assert.deepEqual(input.ask.refs, []);
    if (path.endsWith('/preview')) return Response.json({ model, proof: 'preview-proof', content: wireText, cost });
    assert.ok(path.endsWith('/ask'));
    assert.equal(input.proof, 'preview-proof');
    assert.match(input.operationId, /^[\da-f-]{36}$/u);
    return Response.json({ ...initial, revision: 'after-ask', calls: 1 });
  });
  await ui.render('space-a');
  await edit('讨论输入', '先拆一下');
  await click('带入讨论');
  const composer = document.querySelector<HTMLTextAreaElement>('[aria-label="讨论输入"]')!;
  assert.equal(composer.value, '先拆一下\n\n希望系统记住我');
  await click('预览发送');
  const dialog = document.querySelector('dialog')!;
  assert.match(dialog.textContent!, /fixture-deep/u);
  assert.deepEqual(
    [...dialog.querySelectorAll('p')]
      .map((paragraph) => paragraph.textContent)
      .filter((text) => text?.includes('单价未知')),
    [cost],
  );
  assert.equal(dialog.querySelector('[aria-label="实际发送内容"]')?.textContent, wireText);
  assert.ok(!ui.requests.some(({ path }) => path.endsWith('/ask')));
  await click('取消', dialog);
  assert.equal(composer.value, '先拆一下\n\n希望系统记住我');
  await click('预览发送');
  await click('确认发送', document.querySelector('dialog')!);
  assert.equal(ui.requests.filter(({ path }) => path.endsWith('/ask')).length, 1);
  assert.equal(composer.value, '');
});

test('保存冲突保留手写内容并提供可核对的服务端版本', async (t) => {
  let latest = space({ draft: { revision: 'draft-one', body: '原稿', questions: '', cursor: 0 } });
  const ui = setup(t, (path, init) => {
    if (path === '/api/workspaces/space-a') return Response.json(latest);
    if (path === '/api/workspaces/models') return Response.json({ options: [] });
    assert.ok(path.endsWith('/commands'));
    const input = JSON.parse(String(init?.body));
    if (input.revision === 'one') {
      latest = space({
        revision: 'remote',
        draft: { revision: 'draft-remote', body: '另一处编辑', questions: '对账条件', cursor: 2 },
      });
      return Response.json({ error: { code: 'CONFLICT', message: '草稿版本冲突。' } }, { status: 409 });
    }
    assert.equal(input.revision, 'remote');
    assert.equal(input.command.draft.body, '我的手改');
    return Response.json({ ...latest, revision: 'saved', draft: { ...input.command.draft, revision: 'draft-saved' } });
  });
  await ui.render('space-a');
  const field = await edit('编辑 Markdown 草稿', '我的手改');
  await click('保存草稿');
  assert.equal(field.value, '我的手改');
  assert.match(document.body.textContent!, /草稿版本冲突/u);
  await click('核对服务端版本');
  assert.match(document.querySelector('dialog')!.textContent!, /另一处编辑/u);
  assert.match(document.querySelector('dialog')!.textContent!, /对账条件/u);
  await click('保留我的版本', document.querySelector('dialog')!);
  await click('保存草稿');
  assert.match(document.body.textContent!, /已保存到本机/u);
  assert.equal(field.value, '我的手改');
});

test('回到前台时识别已解绑历史依据的撤权，清除标题、旧稿和预览', async (t) => {
  const model = { endpoint: 'primary', tier: 'heavy', label: '专业', model: 'fixture' } as const;
  const ref = { kind: 'wiki', id: 'old-link' } as const;
  let latest = space({
    title: '旧客户标题',
    draft: { revision: 'draft-one', body: '受限草稿正文', questions: '受限问题', cursor: 0 },
    messages: [
      {
        id: 'reply',
        at: '2026-12-26T04:00:00Z',
        role: 'assistant',
        answer: { facts: [], summary: '受限衍生答复', questions: [], inferences: [], suggestion: '受限建议' },
        model,
        mode: 'discuss',
        refs: [ref],
        draftRevision: 'draft-one',
      },
    ],
  });
  const ui = setup(t, (path) => {
    if (path === '/api/workspaces/models') return Response.json({ options: [model] });
    if (path.endsWith('/preview'))
      return Response.json({ model, proof: 'proof', content: '旧发送预览', cost: '单价未知' });
    assert.equal(path, '/api/workspaces/space-a');
    return Response.json(latest);
  });
  await ui.render('space-a');
  await edit('讨论输入', '未外发的敏感字样');
  await click('预览发送');
  assert.match(document.querySelector('dialog')!.textContent!, /旧发送预览/u);
  latest = space({ title: '受保护的工作空间', blocked: true });
  await act(async () => window.dispatchEvent(new dom.window.Event('focus')));
  assert.doesNotMatch(document.body.textContent!, /旧客户标题|受限草稿正文|受限衍生答复|旧发送预览|未外发的敏感字样/u);
  assert.equal(document.querySelector('[aria-label="讨论输入"]'), null);
  assert.equal(document.querySelector('[aria-label="编辑 Markdown 草稿"]'), null);
  assert.match(document.body.textContent!, /受保护的工作空间/u);
});

test('已发起调用可取消，刷新已尝试次数并保留用户输入', async (t) => {
  const model = { endpoint: 'primary', tier: 'light', label: '主端点轻量', model: 'fixture-light' } as const;
  let calls = 0;
  const ui = setup(t, (path, init) => {
    if (path === '/api/workspaces/models') return Response.json({ options: [model] });
    if (path === '/api/workspaces/space-a') return Response.json(space({ calls, limit: 1 }));
    if (path.endsWith('/preview')) return Response.json({ model, proof: 'proof', content: '业务背景', cost: '未知' });
    assert.ok(path.endsWith('/ask'));
    calls++;
    return new Promise<Response>((_, reject) =>
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
    );
  });
  await ui.render('space-a');
  const composer = await edit('讨论输入', '问一下对照组');
  await click('预览发送');
  await click('确认发送', document.querySelector('dialog')!);
  await click('取消调用');
  assert.equal(composer.value, '问一下对照组');
  assert.match(document.body.textContent!, /已请求取消/u);
  assert.match(document.body.textContent!, /已达到本空间调用上限/u);
  assert.equal(ui.requests.filter(({ path }) => path.endsWith('/ask')).length, 1);
});

test('过期改写只能比较，匹配当前版本的候选经明确采纳才替换选段', async (t) => {
  const model = { endpoint: 'backup', tier: 'light', label: '备用端点轻量', model: 'fixture-light' } as const;
  const initial = space({
    draft: { revision: 'draft-2', body: '标题\n验证旧句\n最后一行', questions: '证据需要核对', cursor: 0 },
    messages: ['draft-1', 'draft-2'].map((revision, index) => ({
      id: `rewrite-${index}`,
      role: 'assistant' as const,
      at: '2026-12-26T04:00:00Z',
      answer: { facts: [], summary: '', questions: [], inferences: [], suggestion: index ? '验证新句' : '过期建议' },
      model,
      refs: [],
      mode: 'rewrite' as const,
      draftRevision: revision,
      selection: { start: 3, end: 7, original: '验证旧句' },
    })),
  });
  const ui = setup(t, (path, init) => {
    if (path === '/api/workspaces/space-a') return Response.json(initial);
    if (path === '/api/workspaces/models') return Response.json({ options: [model] });
    assert.ok(path.endsWith('/commands'));
    const input = JSON.parse(String(init?.body));
    assert.deepEqual(input.command, { type: 'adopt', messageId: 'rewrite-1' });
    return Response.json({
      ...initial,
      revision: 'adopted',
      messages: [initial.messages[0], { ...initial.messages[1], adopted: true }],
      draft: { ...initial.draft, revision: 'draft-3', body: '标题\n验证新句\n最后一行', cursor: 7 },
    });
  });
  await ui.render('space-a');
  const responses = document.querySelectorAll('article');
  await click('比较改写', responses[0]);
  assert.match(document.querySelector('dialog')!.textContent!, /过期建议/u);
  assert.doesNotMatch(document.querySelector('dialog')!.textContent!, /采纳改写/u);
  await click('关闭', document.querySelector('dialog')!);
  await click('比较改写', responses[1]);
  assert.match(document.querySelector('dialog')!.textContent!, /验证旧句/u);
  assert.match(document.querySelector('dialog')!.textContent!, /验证新句/u);
  assert.equal(
    document.querySelector<HTMLTextAreaElement>('[aria-label="编辑 Markdown 草稿"]')!.value,
    initial.draft.body,
  );
  await click('采纳改写', document.querySelector('dialog')!);
  assert.equal(
    document.querySelector<HTMLTextAreaElement>('[aria-label="编辑 Markdown 草稿"]')!.value,
    '标题\n验证新句\n最后一行',
  );
  assert.equal(document.querySelector<HTMLTextAreaElement>('[aria-label="编辑待确认问题"]')!.value, '证据需要核对');
});
