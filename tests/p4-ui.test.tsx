import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import type { MemoryRequest, MemoryView } from '../services/memory/types';
import type {
  ResearchCommandInput,
  ResearchDraft,
  ResearchEvent,
  ResearchPreview,
  ResearchTheme,
  ResearchView,
} from '../services/research/types';
import type { SpaceCommand, SpaceRef, SpaceView } from '../services/workspaces/types';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
for (const [name, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  Event: dom.window.Event,
  HTMLElement: dom.window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
dom.window.HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute('open', '');
};
dom.window.HTMLDialogElement.prototype.close = function () {
  this.removeAttribute('open');
};
dom.window.confirm = () => true;
test.after(() => dom.window.close());

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { WorkspacePage } = await import('../app/pages/WorkspacePage');
const { MemorySettings } = await import('../app/pages/workspaces/MemoryPanel');
const { NewsHome } = await import('../app/pages/NewsHome');
const { NewsPage } = await import('../app/pages/NewsPage');
const { ResearchDialog } = await import('../app/pages/research/ResearchDialog');

const date = '2026-12-27';
const at = `${date}T09:00:00.000Z`;

function setup(t: TestContext, fetch: typeof globalThis.fetch) {
  const original = globalThis.fetch;
  globalThis.fetch = fetch;
  window.sessionStorage.clear();
  const root = createRoot(document.querySelector('#root')!);
  t.after(async () => {
    await act(async () => root.unmount());
    globalThis.fetch = original;
  });
  return (element: React.ReactNode) => act(async () => root.render(element));
}

function button(label: string, parent: ParentNode = document) {
  const item = [...parent.querySelectorAll('button')].find((node) => node.textContent?.trim() === label);
  assert.ok(item, label);
  return item;
}
function dialog() {
  const node = document.querySelector('dialog[open]');
  assert.ok(node);
  return node;
}
const click = (label: string, parent?: ParentNode) => act(async () => button(label, parent).click());
const choose = (field: HTMLSelectElement, value: string) =>
  act(async () => {
    field.value = value;
    field.dispatchEvent(new Event('change', { bubbles: true }));
  });
function workspace(id: string) {
  return <WorkspacePage spaceId={id} onOpen={() => {}} onNew={() => {}} onSettings={() => {}} />;
}
function work(id: string): SpaceView {
  return {
    id,
    title: id,
    revision: 'work-rev',
    updatedAt: at,
    messages: [{ role: 'user', id: 'note', text: '准备一次渠道调研。', at }],
    sources: [],
    draft: { body: '原稿依然保留', questions: '', cursor: 0, revision: 'draft-rev' },
    calls: 0,
    limit: null,
  };
}

test('工作记忆按需读取，只在本机建议旁核对，引用前复核原依据且不代为勾选发送', async (t) => {
  const preference = '核对动作由负责人复述';
  const original = '渠道访谈的原依据';
  const ref: SpaceRef = { kind: 'raw', id: 'raw-reference' };
  const scope = { kind: 'customer', label: '指定合作方' } as const;
  let space = work('space-one');
  let withdrawn = false;
  const calls: string[] = [];
  const commands: SpaceCommand[] = [];
  const render = setup(t, async (url, init) => {
    const path = String(url);
    calls.push(path);
    if (path === '/api/workspaces/models') return Response.json({ options: [] });
    if (path === '/api/workspaces/space-one') return Response.json(space);
    if (path === '/api/weekly-plans/session') return Response.json({ writeToken: 'local-token' });
    if (path === '/api/workspaces/space-one/commands') {
      const command: SpaceCommand = JSON.parse(String(init?.body)).command;
      commands.push(command);
      assert.equal(command.type, 'attach');
      assert.deepEqual(command.ref, ref);
      space = {
        ...space,
        revision: 'new-rev',
        sources: [{ ref, sendable: true, title: original, excerpt: '模拟摘录' }],
      };
      return Response.json(space);
    }
    assert.equal(path, '/api/memory?spaceId=space-one');
    const projection: MemoryView = {
      revision: 'mem-rev',
      paused: false,
      preferences: [{ id: 'pref', text: preference, paused: false, origin: 'accepted' }],
      space: {
        id: space.id,
        scope: withdrawn ? null : scope,
        canSetProduct: false,
        sourceRefs: [],
        candidates: [],
        experiences: [
          withdrawn
            ? { id: 'experience', status: 'unavailable' }
            : {
                id: 'experience',
                status: 'active',
                scope,
                text: '预约提前确认',
                confirmedAt: at,
                source: { ref, title: original },
              },
        ],
      },
    };
    return Response.json(projection);
  });
  await render(workspace(space.id));
  assert.equal(
    calls.some((path) => path.startsWith('/api/memory')),
    false,
  );
  await click('工作记忆');
  assert.match(dialog().textContent!, /指定合作方|渠道访谈的原依据/);
  await act(async () => dialog().querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await act(async () => dialog().querySelector<HTMLButtonElement>('[aria-label="关闭"]')!.click());
  await choose(document.querySelector<HTMLSelectElement>('.p3-task-bar select')!, 'prepare');
  await click('预览本机建议');
  assert.match(dialog().querySelector('[aria-label="个人偏好核对"]')!.textContent!, new RegExp(preference));
  assert.doesNotMatch(dialog().querySelector('.p3-business-result')!.textContent!, new RegExp(preference));
  await click('关闭偏好核对', dialog());
  assert.doesNotMatch(dialog().textContent!, new RegExp(preference));
  await click('取消', dialog());
  assert.equal(commands.length, 0);
  await click('工作记忆');
  await click('引用原依据', dialog());
  assert.equal(commands.length, 1);
  assert.equal(document.querySelector<HTMLInputElement>('[aria-label="本轮发送 渠道访谈的原依据"]')!.checked, false);
  assert.equal(document.querySelector<HTMLTextAreaElement>('[aria-label="编辑 Markdown 草稿"]')!.value, '原稿依然保留');
  withdrawn = true;
  await act(async () => window.dispatchEvent(new Event('focus')));
  assert.doesNotMatch(dialog().textContent!, /预约提前确认|渠道访谈的原依据/u);
  assert.match(dialog().textContent!, /原依据已不可用/u);
  assert.match(dialog().textContent!, /暂时无法复用工作经验。请核对原依据的访问权限和合作方名称/u);
  assert.doesNotMatch(dialog().textContent!, /指定产品范围|尚未建立经验的适用范围/u);
  assert.equal(
    calls.some((path) => path.endsWith('/ask') || path.endsWith('/preview')),
    false,
  );
});

test('工作切换挡住旧记忆响应，设置可明确暂停和恢复', async (t) => {
  let completeOld!: (value: Response) => void;
  let global: MemoryView = { revision: 'initial', paused: false, preferences: [] };
  const commands: MemoryRequest[] = [];
  const render = setup(t, async (url, init) => {
    const path = String(url);
    if (path === '/api/workspaces/models') return Response.json({ options: [] });
    if (path.startsWith('/api/workspaces/')) return Response.json(work(path.split('/').at(-1)!));
    if (path === '/api/memory?spaceId=first')
      return new Promise((resolve) => {
        completeOld = resolve;
      });
    if (path === '/api/memory?spaceId=second' || path === '/api/memory') return Response.json(global);
    if (path === '/api/weekly-plans/session') return Response.json({ writeToken: 'local-token' });
    assert.equal(path, '/api/memory/commands');
    assert.equal(new Headers(init?.headers).get('X-FMCG-Weekly-Plan-Token'), 'local-token');
    const request: MemoryRequest = JSON.parse(String(init?.body));
    commands.push(request);
    assert.equal(request.command.type, 'set-paused');
    assert.equal(request.revision, global.revision);
    global = { ...global, paused: request.command.paused, revision: request.operationId };
    return Response.json(global);
  });
  await render(workspace('first'));
  await click('工作记忆');
  await render(workspace('second'));
  await click('工作记忆');
  await act(async () =>
    completeOld(
      Response.json({
        ...global,
        preferences: [{ id: 'old', paused: false, text: '旧空间的过期提醒', origin: 'explicit' }],
      }),
    ),
  );
  assert.doesNotMatch(dialog().textContent!, /旧空间的过期提醒/);
  await render(<MemorySettings />);
  await click('管理记忆');
  await click('暂停记忆', dialog());
  assert.match(dialog().textContent!, /记忆已暂停/);
  await click('恢复记忆', dialog());
  assert.match(dialog().textContent!, /记忆已开启/);
  assert.deepEqual(
    commands.map(({ command }) => command),
    [
      { type: 'set-paused', paused: true },
      { type: 'set-paused', paused: false },
    ],
  );
});

test('偏好保存冲突后重新读取版本，保留尚未保存的文字', async (t) => {
  const text = '先确认行动负责人';
  let revision = 'initial';
  let content: MemoryView['preferences'] = [];
  const render = setup(t, async (url, init) => {
    if (url === '/api/memory')
      return Response.json({ revision, paused: false, preferences: content } satisfies MemoryView);
    if (url === '/api/weekly-plans/session') return Response.json({ writeToken: 'local-token' });
    assert.equal(url, '/api/memory/commands');
    const input: MemoryRequest = JSON.parse(String(init?.body));
    assert.deepEqual(input.command, { type: 'add-preference', text });
    if (input.revision !== revision) return Response.json({ error: { message: '记忆记录已更新' } }, { status: 409 });
    revision = 'saved';
    content = [{ id: 'new', text, origin: 'explicit', paused: false }];
    return Response.json({ revision, paused: false, preferences: content } satisfies MemoryView);
  });
  await render(<MemorySettings />);
  await click('管理记忆');
  const input = dialog().querySelector<HTMLInputElement>('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  revision = 'external';
  await click('确认偏好', dialog());
  assert.match(dialog().textContent!, /记忆记录已更新/u);
  await click('重新读取', dialog());
  assert.equal(dialog().querySelector<HTMLInputElement>('input')!.value, text);
  await click('确认偏好', dialog());
  assert.match(dialog().textContent!, /先确认行动负责人/u);
  assert.equal(dialog().querySelector<HTMLInputElement>('input')!.value, '');
});

test('首页标题是只读，研究按需启动并核对来源，取消没有保存，失效草稿清屏', async (t) => {
  const event: ResearchEvent = {
    id: 'event-one',
    date,
    title: '货架巡检公开案例',
    independentSources: 1,
    themes: ['fmcg'],
    citations: [
      {
        ref: { kind: 'news', id: 'source-one', date, section: 'fmcg' },
        title: '行业档案',
        sourceName: '公开期刊',
        publishedAt: null,
        url: 'https://example.com/news',
        excerpt: '试点集中于门店陈列。',
        evidenceKind: 'article_excerpt',
        independent: true,
        analysis: { fact: '既有模型表述', whyItMatters: '', possibleImpact: '' },
      },
    ],
  };
  const preview: ResearchPreview = {
    request: { kind: 'deep', date, eventIds: [event.id] },
    proof: 'preview-proof',
    title: event.title,
    startDate: '2026-12-21',
    issues: [],
    comparisons: [
      {
        event,
        common: [],
        differences: ['只有一个来源，暂无法比较'],
        limits: ['门店试点不代表全渠道'],
        questions: ['样本覆盖如何'],
        actions: ['找另一种业态核对'],
        citations: event.citations.map((item) => ({ ...item, analysis: undefined })),
      },
    ],
  };
  let saved: ResearchDraft | undefined;
  let stale = false;
  let followed: ResearchTheme[] = [];
  let releasePrevious!: (response: Response) => void;
  const calls: Array<{ path: string; method: string }> = [];
  const body = (spaceId?: string | null): ResearchView => ({
    date,
    startDate: preview.startDate,
    revision: saved ? 'after-save' : 'initial',
    followedThemes: followed,
    events: [
      { ...event, ...(spaceId ? { workMatch: { reason: '同属门店巡检', takeaway: '借鉴抽样动作' } } : {}) },
      { ...event, id: 'zero', title: '公开线索', independentSources: 0, themes: ['methods'] },
      { ...event, id: 'multi', title: '多来源案例', independentSources: 2, themes: ['interaction'] },
    ],
    reducedEvents: [],
    issues: [{ date, sourceName: '第二期刊', status: 'failed' }],
    drafts: saved
      ? [
          stale
            ? { id: saved.id, status: 'unavailable' }
            : {
                id: saved.id,
                status: 'ready',
                kind: 'deep',
                title: preview.title,
                savedAt: at,
              },
        ]
      : [],
  });
  const render = setup(t, async (url, init) => {
    const path = String(url);
    calls.push({ path, method: init?.method ?? 'GET' });
    if (path === '/api/news/today') return Response.json({ date, aiEnabled: false, edition: null, fallbacks: {} });
    if (path === '/api/news/history') return Response.json({ items: [], errors: [] });
    if (path.endsWith('/saved-raws')) return Response.json({ items: [] });
    if (path === '/api/workspaces')
      return Response.json({
        items: [
          { id: 'previous', title: '先前工作', updatedAt: at },
          { id: 'work-one', title: '门店巡检', updatedAt: at },
        ],
        warnings: [],
      });
    if (path === '/api/research/headlines')
      return Response.json({ date, headlines: [{ id: event.id, date, title: event.title }] });
    if (path === '/api/weekly-plans/session') return Response.json({ writeToken: 'local-token' });
    if (path === '/api/research/preview') {
      assert.equal(new Headers(init?.headers).get('X-FMCG-Weekly-Plan-Token'), 'local-token');
      assert.deepEqual(JSON.parse(String(init?.body)), preview.request);
      return Response.json(preview);
    }
    if (path === '/api/research/commands') {
      const input: ResearchCommandInput = JSON.parse(String(init?.body));
      if (input.command.type === 'follow') {
        followed = [...followed, input.command.theme];
        return Response.json(body(input.spaceId));
      }
      assert.deepEqual(input.command, { type: 'save', request: preview.request, proof: preview.proof });
      assert.equal(input.spaceId, 'work-one');
      saved = { id: 'draft-one', savedAt: at, preview };
      return Response.json(body(input.spaceId));
    }
    if (path === '/api/research/drafts/draft-one' || path === '/api/research/drafts/draft-one?format=markdown')
      return stale ? Response.json({ error: { message: '原始引用已变化' } }, { status: 409 }) : Response.json(saved);
    const request = new URL(path, 'http://localhost/');
    assert.equal(request.pathname, '/api/research');
    if (request.searchParams.get('spaceId') === 'previous')
      return new Promise((resolve) => {
        releasePrevious = resolve;
      });
    return Response.json(body(request.searchParams.get('spaceId')));
  });
  await render(<NewsHome onOpen={() => {}} />);
  assert.match(document.querySelector('.news-home')!.textContent!, /货架巡检公开案例|快消研报与洞察/);
  assert.equal(
    calls.some(({ method }) => method !== 'GET'),
    false,
  );
  await render(<NewsPage />);
  assert.equal(calls.filter(({ path }) => path === '/api/research').length, 0);
  await click('专题与研究');
  assert.match(dialog().textContent!, /第二期刊 · 读取失败/);
  assert.equal(
    calls.some(({ path }) => path === '/api/workspaces'),
    false,
  );
  await click('关联当前工作', dialog());
  await choose(dialog().querySelector('select')!, 'previous');
  await choose(dialog().querySelector('select')!, 'work-one');
  const late = body('previous');
  late.events[0].workMatch = { reason: '旧空间的关联', takeaway: '已过期' };
  await act(async () => releasePrevious(Response.json(late)));
  assert.match(dialog().textContent!, /同属门店巡检|借鉴抽样动作/);
  assert.doesNotMatch(dialog().textContent!, /旧空间的关联/);
  assert.match(dialog().textContent!, /来源独立性待核/u);
  assert.match(dialog().textContent!, /2 个可能独立的来源/u);
  assert.match(dialog().textContent!, /可借鉴的做法/u);
  await click('智能问数与竞品', dialog());
  await click('只看关注', dialog());
  assert.match(dialog().textContent!, /当前七日内暂无符合已关注专题/u);
  assert.equal(button('行业周报', dialog()).disabled, false);
  await click('查看全部资讯', dialog());
  await click('快消 AI 应用', dialog());
  await click('只看关注', dialog());
  assert.doesNotMatch(dialog().textContent!, /多来源案例|公开线索/u);
  await act(async () => dialog().querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await click('深度研究', dialog());
  assert.match(dialog().textContent!, /单源待核|发布日期未标注|找另一种业态核对/u);
  assert.equal([...dialog().querySelectorAll('h3,h4')].filter((item) => item.textContent === event.title).length, 1);
  assert.doesNotMatch(dialog().textContent!, /既有模型表述/u);
  await click('取消预览', dialog());
  assert.equal(saved, undefined);
  await click('深度研究', dialog());
  await click('保存为研究草稿', dialog());
  assert.ok(saved);
  await click('回看草稿', dialog());
  assert.match(dialog().textContent!, /门店试点不代表全渠道/);
  stale = true;
  await click('导出 Markdown', dialog());
  assert.match(dialog().textContent!, /原始引用已变化/);
  assert.doesNotMatch(dialog().textContent!, /门店试点不代表全渠道|试点集中于门店陈列/u);
  await click('返回研究列表', dialog());
  assert.match(dialog().textContent!, /来源已变化的草稿/);
});

test('七日全局无可用资讯时禁用行业周报，减少推荐不影响周报入口', async (t) => {
  const view: ResearchView = {
    date,
    startDate: '2026-12-21',
    revision: 'research-one',
    followedThemes: [],
    events: [],
    reducedEvents: [],
    drafts: [],
    issues: [{ date, sourceName: '期刊', status: 'failed' }],
  };
  const render = setup(t, async (url) => {
    assert.equal(url, '/api/research');
    return Response.json(view);
  });
  await render(<ResearchDialog onClose={() => {}} />);
  assert.match(dialog().textContent!, /本期暂无符合条件的公开资讯/u);
  assert.equal(button('行业周报', dialog()).disabled, true);
  await click('行业周报', dialog());
  assert.doesNotMatch(dialog().textContent!, /行业周报预览/u);

  view.reducedEvents = [{ id: 'excluded-for-daily', title: '已减少的新闻', date }];
  await act(async () => window.dispatchEvent(new Event('focus')));
  assert.equal(button('行业周报', dialog()).disabled, false);
});

for (const kind of ['deep', 'weekly'] as const) {
  test(`${kind} 已打开预览回到前台时复核原始来源及保存资格`, async (t) => {
    const event: ResearchEvent = {
      id: 'regional-news',
      title: '采购月报',
      date,
      themes: [],
      independentSources: 1,
      citations: [],
    };
    const catalog: ResearchView = {
      date,
      startDate: '2026-12-21',
      revision: 'same-catalog-revision',
      followedThemes: [],
      drafts: [],
      events: [event],
      reducedEvents: [],
      issues: [],
    };
    const request: ResearchPreview['request'] = kind === 'deep' ? { kind, date, eventIds: [event.id] } : { kind, date };
    const previous: ResearchPreview = {
      title: event.title,
      proof: 'old-proof',
      request,
      startDate: catalog.startDate,
      issues: [],
      comparisons: [
        {
          event,
          citations: [],
          common: ['月报包含两个区域。'],
          differences: [],
          limits: [],
          questions: [],
          actions: [],
        },
      ],
    };
    const revised: ResearchPreview = {
      ...previous,
      proof: 'new-proof',
      comparisons: [{ ...previous.comparisons[0], common: ['月报包含四个区域。'] }],
    };
    let latest = previous;
    let defer = false;
    let complete!: (response: Response) => void;
    let previewReads = 0;
    const render = setup(t, async (url, init) => {
      if (url === '/api/research') return Response.json(catalog);
      if (url === '/api/weekly-plans/session') return Response.json({ writeToken: 'local-token' });
      assert.equal(url, '/api/research/preview');
      assert.deepEqual(JSON.parse(String(init?.body)), request);
      previewReads++;
      if (defer)
        return new Promise((resolve) => {
          complete = resolve;
        });
      return Response.json(latest);
    });
    await render(<ResearchDialog onClose={() => {}} />);
    await act(async () => window.dispatchEvent(new Event('focus')));
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    assert.equal(previewReads, 0);
    if (kind === 'deep')
      await act(async () => dialog().querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await click(kind === 'deep' ? '深度研究' : '行业周报', dialog());
    assert.match(dialog().textContent!, /月报包含两个区域/u);
    assert.equal(button('保存为研究草稿', dialog()).disabled, false);

    defer = true;
    await act(async () => window.dispatchEvent(new Event('focus')));
    assert.equal(previewReads, 2);
    assert.doesNotMatch(dialog().textContent!, /两个区域|保存为研究草稿/u);
    defer = false;
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => complete(Response.json(revised)));
    assert.match(dialog().textContent!, /月报包含两个区域/u);
    assert.equal(button('保存为研究草稿', dialog()).disabled, false);

    latest = revised;
    await act(async () => window.dispatchEvent(new Event('focus')));
    assert.match(dialog().textContent!, /原始资讯已变化/u);
    assert.doesNotMatch(dialog().textContent!, /两个区域|四个区域|保存为研究草稿/u);
    await click('重新核对', dialog());
    assert.match(dialog().textContent!, /月报包含四个区域/u);
    assert.equal(button('保存为研究草稿', dialog()).disabled, false);
    await click('取消预览', dialog());
    if (kind === 'deep')
      assert.equal(dialog().querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked, true);
    const total = previewReads;
    await act(async () => window.dispatchEvent(new Event('focus')));
    assert.equal(previewReads, total);
  });
}
