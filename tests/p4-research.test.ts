import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import express, { type ErrorRequestHandler } from 'express';
import { registerResearchRoutes } from '../server/research-api.ts';
import { NewsService } from '../services/news/service.ts';
import type { NewsEdition, NewsItem, NewsSection, NewsSectionName } from '../services/news/types.ts';
import { isResearchRecord, researchFile } from '../services/research/record.ts';
import { ResearchService } from '../services/research/service.ts';
import type { ResearchCommandInput } from '../services/research/types.ts';
import { StorageError } from '../services/storage/files.ts';
import { WorkspaceStore } from '../services/workspaces/store.ts';
import type { SpaceView } from '../services/workspaces/types.ts';

const date = '2026-12-22';
const spaceId = '11111111-1111-4111-8111-111111111111';
const unrelated = '22222222-2222-4222-8222-222222222222';
const blocked = '33333333-3333-4333-8333-333333333333';
const clock = () => new Date(`${date}T04:00:00.000Z`);

const newsItem = (
  id: string,
  host: string,
  title: string,
  excerpt: string,
  extra: Partial<NewsItem> = {},
): NewsItem => ({
  id,
  sourceId: id,
  sourceName: `合成${id}`,
  url: `https://${host}/${id}`,
  title,
  excerpt,
  evidenceKind: 'article_excerpt',
  fetchedAt: clock().toISOString(),
  publishedAt: date,
  ...extra,
});

const replenishment = '北岭试点 AI 补货方案';
const analytics = '光谱上线自然语言问数';
const primary = newsItem(
  'north',
  'north.example',
  replenishment,
  '试点覆盖华东 12 家门店。门店缺货率由 9% 降至 6%，只统计跟踪的 SKU。',
  {
    analysis: { fact: '模型捏造的 92% 不可进入研究', whyItMatters: '旧模型解读', possibleImpact: '旧推断' },
  },
);
const south = newsItem(
  'south',
  'south.example',
  '北岭推出 AI 补货方案',
  '华南试点覆盖 8 家门店。公开记录显示补货约需 30 分钟，未披露缺货率。',
);
const sameDomain = newsItem('sister', 'm.north.example', replenishment, '又一版本称提供新的盘货任务列表。');
const syndicated = newsItem(
  'syndicated',
  'news-agent.example',
  replenishment,
  '本文转载自合成north，补货模块将让门店收到预警。',
);
const tracked = { ...primary, id: 'tracked', url: `${primary.url}?utm_campaign=campaign#top` };
const shortOriginal = newsItem('brief1', 'one.example', analytics, '支持自然语言问数。');
const shortCopy = newsItem('brief2', 'two.example', analytics, '支持自然语言问数。', { publishedAt: null });
const dueDate = newsItem(
  'duedate',
  'shipping.example',
  '门店采购系统上线交期变更',
  '交期变更保留原日期和供应商确认记录。',
);
const broadStore = newsItem(
  'generic',
  'store.example',
  '南坪发布门店 AI 采购月报',
  '截图来自门店采购月报。正在人工核对预估订单。',
);
const old = newsItem('old', 'old.example', '何为开放式问数', '支持用自然语言问数。', { publishedAt: '2026-11-18' });
const border = newsItem('border', 'border.example', '河湾发布指标口径配置', '语义层支持核对指标定义及来源表。', {
  publishedAt: '2026-12-15T20:00:00.000Z',
});

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-p4-research-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const newsDir = path.join(root, 'state', 'news');
  await mkdir(newsDir, { recursive: true });
  const persist = async (
    which: string,
    items: NewsItem[],
    options: { section?: NewsSectionName; sources?: NewsSection['sources'] } = {},
  ) => {
    const edition: NewsEdition = {
      schemaVersion: 1,
      date: which,
      updatedAt: clock().toISOString(),
      sections: {
        [options.section ?? 'ai']: {
          status: 'source_only',
          attempt: 1,
          startedAt: clock().toISOString(),
          sources: options.sources ?? [],
          items,
        },
      },
    };
    await writeFile(path.join(newsDir, `${which}.json`), JSON.stringify(edition));
  };
  const news = new NewsService({
    root,
    clock,
    aiEnabled: false,
    readSources: () => {
      throw new Error('资讯整理禁止抓取');
    },
    providerFactory: () => {
      throw new Error('资讯整理禁止调用模型');
    },
  });
  const spaces = {
    get: async (id: string): Promise<SpaceView> => {
      assert.ok([spaceId, unrelated, blocked].includes(id));
      return {
        id,
        revision: randomUUID(),
        title: id === unrelated ? '门店采购月报' : '巡店缺货及交期变更',
        blocked: id === blocked,
        updatedAt: clock().toISOString(),
        messages: [],
        sources: [],
        calls: 0,
        draft: {
          body: '本机内部编号 OW-PRIVATE-420，先试缺货补货，再核对交期变更',
          questions: '',
          cursor: 0,
          revision: randomUUID(),
        },
        limit: null,
      };
    },
  };
  // Keep the alternate workspace's locally authored material focused on the unrelated workflow.
  const get = spaces.get;
  spaces.get = async (id) => {
    const view = await get(id);
    if (id === unrelated) view.draft.body = '重复使用月度采购记录';
    return view;
  };
  const deps = { root, news, spaces, clock };
  const research = new ResearchService(deps);
  return { root, newsDir, persist, deps, research, file: path.join(root, researchFile) };
}

test('P4 recommendations merge cross-publisher events and match specific local work from existing cached news', async (t) => {
  const { persist, research, file, newsDir } = await fixture(t);
  assert.deepEqual(await research.headlines(date), { date, headlines: [] });
  assert.deepEqual((await research.get(date)).events, []);
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  await persist(
    date,
    [primary, south, tracked, sameDomain, syndicated, shortOriginal, shortCopy, dueDate, broadStore],
    {
      sources: [
        { name: '暂时失败的合成来源', checkedAt: clock().toISOString(), status: 'failed', error: '不可公开的底层信息' },
      ],
    },
  );
  await writeFile(path.join(newsDir, '2026-12-20.json'), '{broken');
  const view = await research.get(date, spaceId);
  const event = view.events.find((entry) => entry.title === replenishment)!;
  assert.equal(event.citations.length, 4);
  assert.equal(event.independentSources, 2);
  assert.deepEqual(
    event.citations
      .filter((entry) => !entry.independent)
      .map(({ ref }) => ref.id)
      .sort(),
    ['sister', 'syndicated'],
  );
  assert.ok(event.workMatch?.reason.includes('库存与补货'));
  assert.ok(view.events.find((entry) => entry.title === dueDate.title)?.workMatch?.takeaway.includes('双方确认'));
  assert.equal(view.events.find((entry) => entry.title === broadStore.title)?.workMatch, undefined);
  const unrelatedView = await research.get(date, unrelated);
  assert.equal(unrelatedView.events.find((entry) => entry.title === replenishment)?.workMatch, undefined);
  assert.equal(
    (await research.get(date, blocked)).events.some((entry) => entry.workMatch),
    false,
  );
  assert.equal(view.events.find((entry) => entry.title === analytics)?.independentSources, 1);
  assert.ok(view.issues.some((issue) => issue.date === '2026-12-20' && issue.status === 'failed'));
  assert.ok(view.issues.some((issue) => issue.sourceName === '暂时失败的合成来源'));
  assert.doesNotMatch(JSON.stringify(view), /不可公开|OW-PRIVATE/u);
  assert.match(event.citations.find(({ ref }) => ref.id === primary.id)?.analysis?.fact ?? '', /模型捏造/u);
  const headlines = await research.headlines(date);
  assert.equal(headlines.headlines.length, 3);
  assert.deepEqual(Object.keys(headlines.headlines[0]).sort(), ['date', 'id', 'title']);
  await assert.rejects(readFile(file), { code: 'ENOENT' });
});

test('P4 previews compare evidence, keep weekly public, and recheck saved fixtures after source change', async (t) => {
  const { persist, research, file } = await fixture(t);
  const items = [primary, south, shortOriginal, shortCopy];
  await persist(date, items);
  await persist('2026-12-16', [old, border]);
  await persist('2026-12-15', [
    newsItem('outside', 'outside.example', '超期的智能问数', '公开内容', { publishedAt: '2026-12-15' }),
  ]);
  const view = await research.get(date);
  const request = {
    kind: 'deep',
    date,
    eventIds: view.events
      .filter(({ title }) => [replenishment, analytics].includes(title))
      .map(({ id }) => id)
      .sort(),
  } as const;
  const preview = await research.preview(request);
  assert.equal(preview.comparisons.length, 2);
  const finding = preview.comparisons.find(({ event }) => event.title === replenishment)!;
  assert.match(finding.differences.join(' '), /9% 降至 6%.*30 分钟/u);
  assert.match(finding.limits.join(' '), /华东 12 家门店.*华南试点覆盖 8 家门店/u);
  assert.match(finding.actions.join(' '), /原文.*统计|原文.*时期/u);
  const single = preview.comparisons.find(({ event }) => event.title === analytics)!;
  assert.match(single.limits.join(' '), /单源待核.*缺少发布日期/u);
  assert.doesNotMatch(JSON.stringify(preview), /模型捏造|OW-PRIVATE/u);
  const weekly = await research.preview({ kind: 'weekly', date });
  assert.equal(weekly.startDate, '2026-12-16');
  assert.match(weekly.title, /行业周报/u);
  assert.match(weekly.overview?.join(' ') ?? '', /公开事件/u);
  assert.ok(weekly.comparisons.some(({ event }) => event.title === border.title));
  assert.doesNotMatch(JSON.stringify(weekly), /何为开放式|超期的/u);
  await assert.rejects(readFile(file), { code: 'ENOENT' });

  const input: ResearchCommandInput = {
    revision: view.revision,
    date,
    operationId: randomUUID(),
    command: { type: 'save', request, proof: preview.proof },
  };
  await persist(date, [{ ...primary, excerpt: '更改后摘录，门店补货率达到了 20%。' }, ...items.slice(1)]);
  await assert.rejects(research.command(input), { code: 'RESEARCH_CONFLICT' });
  await assert.rejects(readFile(file), { code: 'ENOENT' });

  await persist(date, items);
  const saved = await research.command(input);
  assert.deepEqual(await research.command(input), saved);
  const draftId = saved.drafts[0].id;
  assert.equal((await research.draft(draftId)).preview.proof, preview.proof);
  const markdown = await research.markdown(draftId);
  assert.match(markdown, /<https:\/\/north.example\/north>/u);
  assert.doesNotMatch(markdown, /模型捏造|OW-PRIVATE/u);
  const before = await readFile(file, 'utf8');
  assert.ok(isResearchRecord(JSON.parse(before)));
  assert.doesNotMatch(before, /合成north|缺货率|模型捏造/u);

  await persist(date, [primary, shortOriginal, shortCopy]);
  assert.deepEqual((await research.get(date)).drafts, [{ id: draftId, status: 'unavailable' }]);
  await assert.rejects(research.draft(draftId), { code: 'RESEARCH_CONFLICT' });
  await assert.rejects(research.markdown(draftId), { code: 'RESEARCH_CONFLICT' });
  assert.equal(await readFile(file, 'utf8'), before);
  const deleted = await research.command({
    revision: saved.revision,
    date,
    operationId: randomUUID(),
    command: { type: 'delete', draftId },
  });
  assert.deepEqual(deleted.drafts, []);
});

test('P4 comparison prioritizes overlapping operational evidence and preserves reported pilot limits', async (t) => {
  const { persist, research } = await fixture(t);
  const title = '智能问数新增筛选复用与滚动账期';
  await persist(date, [
    newsItem(
      'first',
      'filters.example',
      title,
      '门店月报可保存门店、品类两项条件，账期按月滚动。跨区域重新分配门店时，需要复核可见范围。',
    ),
    newsItem(
      'second',
      'pilot.example',
      title,
      '复用门店与品类时，异动门店的权限需要单独核对。试用范围是两个区域，尚未公布月报准备时长。',
      { evidenceKind: 'source_summary' },
    ),
  ]);
  const view = await research.get(date);
  const preview = await research.preview({ kind: 'deep', date, eventIds: [view.events[0].id] });
  const comparison = preview.comparisons[0];
  assert.match(comparison.common[0], /门店与品类筛选复用.*保存门店、品类.*复用门店与品类/u);
  assert.match(comparison.common[1], /门店异动时的权限复核.*复核可见范围.*权限需要单独核对/u);
  assert.doesNotMatch(comparison.common.join(' '), /零售运营|都涉及滚动账期/u);
  assert.match(comparison.differences.join(' '), /账期按月滚动/u);
  assert.match(comparison.limits.join(' '), /试用范围是两个区域，尚未公布月报准备时长/u);
  assert.match(comparison.questions.join(' '), /尚未公布月报准备时长/u);
  assert.match(comparison.actions.join(' '), /原区域和新区域角色/u);
});

test('P4 distinguishes different launchers and products, and retains attributed coverage as a linked citation', async (t) => {
  const { persist, research } = await fixture(t);
  for (const [a, b] of [
    ['北岭发布新一代门店智能补货平台', '南海发布新一代门店智能补货平台'],
    ['甲集团上线门店智能补货管理系统', '乙集团上线门店智能补货管理系统'],
    ['北岭发布 X1.1 门店智能补货平台', '北岭发布 X11 门店智能补货平台'],
    ['北岭发布“云枢”门店智能补货平台', '北岭发布“飞舟”门店智能补货平台'],
  ]) {
    await persist(date, [
      newsItem('north', 'north.example', a, '当地在北京门店试点智能补货。'),
      newsItem('south', 'south.example', b, '深圳已经上线智能补货。'),
    ]);
    const events = (await research.get(date)).events;
    assert.equal(events.length, 2, a);
    assert.equal(new Set(events.map(({ id }) => id)).size, 2, a);
    assert.ok(events.every((event) => event.independentSources === 1));
  }

  const title = '北岭发布 X1 门店 AI 智能补货平台';
  await persist(date, [
    newsItem('north', 'north.example', title, '北岭自有测试在北京门店启动，公开了试点缺货率。'),
    newsItem(
      'south',
      'south.example',
      '北岭推出 X-1 门店 AI 智能补货平台',
      '记者实地走访深圳试点的八家门店，记录人工配置步骤。',
    ),
    newsItem('attributed', 'news.example', title, '来源：合成north。北京试点已经启动。'),
    newsItem('official', 'paper.example', title, '据北岭官网消息，其已完成北京试点。'),
  ]);
  const [event, extra] = (await research.get(date)).events;
  assert.equal(extra, undefined);
  assert.equal(event.independentSources, 2);
  assert.equal(event.citations.length, 4);
  assert.deepEqual(
    event.citations
      .filter(({ independent }) => !independent)
      .map(({ ref }) => ref.id)
      .sort(),
    ['attributed', 'official'],
  );
});

test('P4 matches specifically authored inventory work and excludes a local-source-derived meeting title', async (t) => {
  const { persist, deps, root } = await fixture(t);
  await persist(date, [
    newsItem('inventory', 'inventory.example', '北岭试点 AI 库存优化', '试点通过 AI 优化库存，覆盖 12 家门店。'),
  ]);
  const title = '仅本机门店库存优化讨论';
  const spaces = new WorkspaceStore(root, {
    resolve: async (refs) => refs.map((ref) => ({ ref, title, excerpt: title, sendable: false })),
    models: async () => ({ options: [] }),
    prepare: async () => {
      throw Error('No model preparation');
    },
  });
  const meeting = await spaces.create({ operationId: randomUUID(), ref: { kind: 'meeting', id: randomUUID() } });
  assert.equal(meeting.title, title);
  assert.equal(meeting.sources[0].sendable, false);
  const authored = await spaces.create({ operationId: randomUUID(), idea: '门店库存优化' });
  const generic = await spaces.create({ operationId: randomUUID(), idea: '门店采购月报' });
  const research = new ResearchService({ ...deps, spaces });
  assert.equal((await research.get(date, meeting.id)).events[0].workMatch, undefined);
  assert.equal((await research.get(date, generic.id)).events[0].workMatch, undefined);
  const signal = (await research.get(date, authored.id)).events[0].workMatch;
  assert.match(signal?.reason ?? '', /库存优化/u);
  assert.match(signal?.takeaway ?? '', /库存周转天数/u);
});

test('P4 weekly report includes only overlapping publication months and preserves source precision', async (t) => {
  const { persist, research } = await fixture(t);
  const through = '2027-01-03';
  await persist(through, [
    newsItem('stale', 'stale.example', '杉谷发布智能问数', '公开材料提供智能问数演示。', { publishedAt: '2024-09' }),
    newsItem('first', 'first.example', '蒲谷发布智能问数', '公开材料提供智能问数演示。', { publishedAt: '2026-12' }),
    newsItem('last', 'last.example', '深湾发布智能问数', '公开材料提供智能问数演示。', { publishedAt: '2027-01' }),
    newsItem('future', 'future.example', '宁川发布智能问数', '公开材料提供智能问数演示。', { publishedAt: '2027-02' }),
    newsItem('unknown', 'unknown.example', '南城发布智能问数', '公开材料提供智能问数演示。', { publishedAt: null }),
  ]);
  const preview = await research.preview({ kind: 'weekly', date: through });
  assert.deepEqual(
    new Set(preview.comparisons.flatMap(({ citations }) => citations.map(({ publishedAt }) => publishedAt))),
    new Set(['2026-12', '2027-01', null]),
  );
});

test('P4 topical controls serialize versions, support restoring events and preserve corrupt state', async (t) => {
  const { persist, research, file } = await fixture(t);
  await persist(date, [primary]);
  const current = await research.get(date);
  const follow: ResearchCommandInput = {
    revision: current.revision,
    date,
    operationId: randomUUID(),
    command: { type: 'follow', theme: 'fmcg' },
  };
  const reduce: ResearchCommandInput = {
    revision: current.revision,
    date,
    operationId: randomUUID(),
    command: { type: 'reduce', eventId: current.events[0].id },
  };
  const [first, stale] = await Promise.allSettled([research.command(follow), research.command(reduce)]);
  assert.equal(first.status, 'fulfilled');
  assert.equal(stale.status, 'rejected');
  if (stale.status === 'rejected') assert.equal(stale.reason.code, 'RESEARCH_CONFLICT');
  const latest = await research.get(date);
  assert.deepEqual(latest.followedThemes, ['fmcg']);
  await assert.rejects(research.command({ ...follow, command: { type: 'unfollow', theme: 'fmcg' } }), {
    code: 'RESEARCH_CONFLICT',
  });
  const reduced = await research.command({ ...reduce, revision: latest.revision });
  assert.deepEqual(reduced.events, []);
  assert.equal(reduced.reducedEvents.length, 1);
  assert.deepEqual((await research.headlines(date)).headlines, []);
  const later = '2026-12-26';
  await persist(later, [
    newsItem('new', 'north.example', replenishment, '北岭三期 AI 补货先覆盖 5 家门店。', {
      publishedAt: later,
    }),
  ]);
  const laterRecommendations = await research.headlines(later);
  assert.equal(laterRecommendations.headlines.length, 1);
  assert.equal(laterRecommendations.headlines[0].date, later);
  const restored = await research.command({
    revision: reduced.revision,
    date,
    operationId: randomUUID(),
    command: { type: 'restore', eventId: reduced.reducedEvents[0].id },
  });
  assert.equal(restored.events.length, 1);

  const corrupt = '{"schemaVersion":1,"drafts":"invalid"}';
  await writeFile(file, corrupt);
  await assert.rejects(research.get(date), { code: 'STORAGE_CORRUPT' });
  await assert.rejects(research.command({ ...follow, revision: restored.revision }), { code: 'STORAGE_CORRUPT' });
  assert.equal(await readFile(file, 'utf8'), corrupt);
});

test('P4 HTTP is same-origin, no-store, token-gated and serves only verified Markdown', async (t) => {
  const { persist, deps } = await fixture(t);
  await persist(date, [primary, south]);
  const app = express();
  const token = randomUUID();
  registerResearchRoutes(app, deps, (req) => req.get('X-FMCG-Weekly-Plan-Token') === token);
  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (!(error instanceof StorageError)) return next(error);
    res.status(error.status).json({ error: { code: error.code, message: error.message } });
  };
  app.use(errors);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))));
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}/api/research`;
  const after = async (
    route: string,
    body: unknown,
    headers: HeadersInit = { 'Content-Type': 'application/json', 'X-FMCG-Weekly-Plan-Token': token },
  ) => fetch(`${base}/${route}`, { method: 'POST', body: JSON.stringify(body), headers });

  const get = await fetch(base);
  assert.equal(get.headers.get('cache-control'), 'no-store');
  const view = await get.json();
  const request = { date, kind: 'deep', eventIds: [view.events[0].id] };
  assert.equal((await fetch(base, { headers: { origin: 'https://untrusted.example' } })).status, 403);
  assert.equal((await fetch(`${base}?date=2026-02-30`)).status, 400);
  assert.equal((await fetch(`${base}/headlines?spaceId=${spaceId}`)).status, 400);
  assert.equal((await after('preview', request, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await after('preview', request, { 'Content-Type': 'application/json' })).status, 403);
  assert.equal((await after('preview', { ...request, spaceId })).status, 400);
  assert.equal((await after('preview', { ...request, eventIds: [view.events[0].id, view.events[0].id] })).status, 400);
  const response = await after('preview', request);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const { proof } = await response.json();
  const input = { date, operationId: randomUUID(), revision: view.revision, command: { type: 'save', request, proof } };
  assert.equal((await after('commands', { ...input, command: { ...input.command, text: '客户端编造' } })).status, 400);
  const saved = await (await after('commands', input)).json();
  const draft = saved.drafts[0];
  const draftUrl = `${base}/drafts/${draft.id}`;
  const markdown = await fetch(`${draftUrl}?format=markdown`);
  assert.match(markdown.headers.get('content-type') ?? '', /^text\/markdown/u);
  assert.match(markdown.headers.get('content-disposition') ?? '', /^attachment/u);
  assert.match(await markdown.text(), /原始资讯/u);
  assert.equal((await fetch(draftUrl)).status, 200);
  await persist(date, [primary]);
  const stale = await fetch(`${draftUrl}?format=markdown`);
  assert.equal(stale.status, 409);
  assert.equal(stale.headers.get('content-disposition'), null);
  assert.doesNotMatch(await stale.text(), /north|south|试点/u);
});
