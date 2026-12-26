import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import express from 'express';
import { ApiError } from '../app/api/client.ts';
import { getWikiMap, getWikiMapPage, moveWikiPageCategory } from '../app/api/wiki-map.ts';
import { registerWikiMapRoutes } from '../server/wiki-map-api.ts';
import { PromptStore } from '../services/prompt/store.ts';
import { RawStore } from '../services/raw/store.ts';
import { WikiSearchIndexer } from '../services/search/indexer.ts';
import { readWikiTaxonomy, wikiTaxonomyFile } from '../services/wiki/category-taxonomy.ts';
import {
  KnowledgeMapService,
  type KnowledgeMapSnapshot,
  type WikiMapMoveResult,
  type WikiMapPageDetail,
} from '../services/wiki/knowledge-map.ts';
import { WikiStore, type WikiInput, type WikiRecord } from '../services/wiki/store.ts';

async function fixture(t: TestContext, index?: true) {
  const root = await mkdtemp(path.join(tmpdir(), 'aipm-wk06-'));
  const search = index && new WikiSearchIndexer(root);
  t.after(async () => {
    await search?.close();
    await rm(root, { recursive: true, force: true });
  });
  const raws = new RawStore(root);
  const wiki = new WikiStore(root, raws, undefined, search);
  await raws.initialize();
  await wiki.initialize();
  await search?.reconcileOnStartup();
  const map = new KnowledgeMapService(root, wiki, raws);
  const raw = (title: string) =>
    raws.create({ title, sourceName: '离线夹具', tags: [], sourceType: 'note', body: '原始资料只读。' });
  const page = (title: string, input: Partial<WikiInput> = {}) =>
    wiki.create({
      title,
      type: 'concept',
      category: 'channel',
      sources: [],
      tags: [],
      aliases: [],
      knowledge_status: 'needs_verification',
      confidence: 'low',
      source_level: 'D',
      review_status: 'unreviewed',
      body: '这是正式正文。',
      ...input,
    });
  const seed = (page: WikiRecord) => wiki.withLock(() => wiki.writePageLocked(page));
  return { root, search, raws, wiki, map, raw, page, seed };
}

async function http(t: TestContext, f: Awaited<ReturnType<typeof fixture>>) {
  const app = express();
  app.use(express.json());
  registerWikiMapRoutes(app, f);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))));
  const address = server.address();
  assert(address && typeof address === 'object');
  const base = 'http://127.0.0.1:' + address.port;
  async function request<T>(suffix = '', expected = 200, init?: RequestInit) {
    const response = await fetch(base + '/api/wiki/map' + suffix, init);
    const text = await response.text();
    assert.equal(response.status, expected, text);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return JSON.parse(text) as T;
  }
  return { base, request };
}

const json = (body: object): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

async function wikiFiles(root: string) {
  const directory = path.join(root, 'knowledge', 'wiki');
  return Object.fromEntries(
    await Promise.all(
      (await readdir(directory)).map(async (name) => [name, await readFile(path.join(directory, name), 'utf8')]),
    ),
  );
}

test('WK06-A01/A02 canonical taxonomy is lossless, accepts new records and supports compatible filters', async (t) => {
  const f = await fixture(t);
  const { request } = await http(t, f);
  const expected = {
    industry_basics: 'industry_model',
    category: 'industry_model',
    channel: 'channel_sales',
    sales: 'channel_sales',
    store: 'retail_store',
    distributor: 'channel_sales',
    supply_chain: 'supply_chain_fulfillment',
    product: 'product_marketing',
    metric: 'data_metrics',
    ai_application: 'ai_product_app',
    company_business: 'enterprise_digital',
    customer: 'enterprise_digital',
    other: 'unclassified',
  };
  const schema = await f.wiki.schema();
  assert.deepEqual(
    schema.categories.map(({ id }) => id),
    Object.keys(expected),
  );
  const created = new Map<string, WikiRecord>();
  for (const { id, label } of schema.categories) {
    created.set(id, await f.page(label + '页面', { category: id, aliases: ['ＡＢＣ ' + label] }));
  }
  const old = { ...created.get('other')!, id: randomUUID(), title: '旧笔记', category: 'legacy_unknown' };
  await f.seed(old);
  const before = await wikiFiles(f.root);
  const snapshot = await request<KnowledgeMapSnapshot>();
  assert.deepEqual(
    snapshot.domains.map(({ id }) => id),
    [
      'industry_model',
      'channel_sales',
      'retail_store',
      'product_marketing',
      'supply_chain_fulfillment',
      'data_metrics',
      'enterprise_digital',
      'ai_product_app',
      'unclassified',
    ],
  );
  assert.equal(snapshot.summary.totalWikiCount, 14);
  assert.equal(snapshot.summary.activeDomainCount, 8);
  assert.equal(snapshot.summary.unclassifiedCount, 2);
  for (const category of snapshot.legacyCategories) {
    const entry = snapshot.domains.find(({ id }) => id === category.domainId)!;
    assert.equal(category.domainId, expected[category.id]);
    assert.equal(category.count, 1);
    assert(entry.legacyCategoryIds.includes(category.id));
    const item = entry.pages.find(({ id }) => id === created.get(category.id)!.id)!;
    assert.equal(item.legacyCategory, category.id);
    assert.equal(item.legacyCategoryLabel, category.label);
    assert.equal(item.domainLabel, entry.label);
    assert.equal(
      item.scopeHint,
      category.id === 'customer' ? 'customer_project' : category.id === 'company_business' ? 'company' : null,
    );
  }
  const query = new URLSearchParams({
    domainId: 'channel_sales',
    legacyCategory: 'distributor',
    subtopic: '经销商',
    q: 'abc 经销',
  });
  const filtered = await request<KnowledgeMapSnapshot>('?' + query);
  assert.deepEqual(
    filtered.domains.flatMap(({ pages }) => pages.map(({ id }) => id)),
    [created.get('distributor')!.id],
  );
  assert.deepEqual(filtered.summary, snapshot.summary);
  assert.deepEqual(filtered.legacyCategories, snapshot.legacyCategories);
  assert.equal(
    (await request<KnowledgeMapSnapshot>('?legacyCategory=legacy_unknown')).domains.at(-1)?.pages[0].id,
    old.id,
  );
  assert.deepEqual(await wikiFiles(f.root), before);
  assert.equal(await readWikiTaxonomy(f.root), undefined);
});

test('WK06-A03 tags and title prefixes form topics, and pins persist without changing formal Wiki', async (t) => {
  const f = await fixture(t);
  const a = await f.page('温度复盘', { category: 'supply_chain', tags: ['冷链监控', '快消'] });
  const b = await f.page('报警门槛', { category: 'supply_chain', tags: ['冷链监控', '快消'] });
  const c = await f.page('移动巡店：门店数据', { category: 'store' });
  const d = await f.page('移动巡店：执行规范', { category: 'store' });
  const e = await f.page('信用额度管理', { category: 'other', tags: ['冷链监控', '经销商'] });
  const before = await wikiFiles(f.root);
  const topics = (await f.map.snapshot()).domains.flatMap(({ subtopics }) => subtopics);
  assert.deepEqual(new Set(topics.find(({ label }) => label === '冷链监控')?.pageIds), new Set([a.id, b.id]));
  assert.deepEqual(new Set(topics.find(({ label }) => label === '移动巡店')?.pageIds), new Set([c.id, d.id]));
  assert.equal((await f.map.pageDetail(e.id)).page.domainId, 'unclassified');
  assert.equal((await f.map.pageDetail(e.id)).subtopic, null);

  const reopened = new KnowledgeMapService(f.root, f.wiki, f.raws);
  const [moved] = await Promise.all([
    f.map.movePagePlacement(e.id, { baseRevision: e.revision, subtopic: '  归属待核对  ' }),
    reopened.movePagePlacement(a.id, { baseRevision: a.revision, subtopic: '待补充监控口径' }),
  ]);
  assert(moved.placement);
  assert.equal(moved.placement.subtopic, '归属待核对');
  assert.equal(moved.page.revision, e.revision);
  assert.deepEqual(Object.keys((await readWikiTaxonomy(f.root))!.placements).sort(), [e.id, a.id].sort());
  assert.equal((await reopened.pageDetail(e.id)).subtopic, '归属待核对');
  const cleared = await reopened.movePagePlacement(e.id, { baseRevision: e.revision, subtopic: null });
  assert.equal(cleared.placement, null);
  assert.equal((await f.map.pageDetail(e.id)).subtopic, null);
  assert.equal((await f.map.pageDetail(a.id)).subtopic, '待补充监控口径');
  assert.deepEqual(await wikiFiles(f.root), before);

  const file = path.join(f.root, wikiTaxonomyFile);
  const state = (await readWikiTaxonomy(f.root))!;
  state.placements[e.id] = { domainId: 'channel_sales', updatedAt: state.updatedAt };
  await writeFile(file, JSON.stringify(state));
  const confirmed = await reopened.pageDetail(e.id);
  assert.equal(confirmed.page.domainId, 'channel_sales');
  assert.equal(confirmed.page.legacyCategory, 'other');
  assert.deepEqual(await wikiFiles(f.root), before);
});

test('WK06-A04/A05/A07/A09 real sources, safe links and map counts track the live workspace', async (t) => {
  const f = await fixture(t);
  const { request } = await http(t, f);
  const [s02, s03, s04, orphan] = await Promise.all([
    f.raw('S02 渠道资料'),
    f.raw('S03 经销资料'),
    f.raw('S04 经销案例'),
    f.raw('待阅读的原始资料'),
  ]);
  const canonical = await f.page('经销商', {
    category: 'distributor',
    sources: [s02.id, s03.id, s04.id],
    aliases: ['ＤＥＡＬＥＲ'],
  });
  const peer = await f.page('经销商返利', {
    category: 'channel',
    sources: [s03.id],
    body: '参见 [[dealer]]、[[经销商]]、[[尚未整理的概念]]、[[重名]]。',
  });
  await f.page('重名', { category: 'metric' });
  await f.page('别名碰撞', { category: 'product', aliases: ['重名'] });
  const summaryPage = await f.page('S02 来源摘要', {
    type: 'source',
    sources: [s02.id],
    body: '说明：`[[代码里的链接]]`，反斜杠转义 \\[[转义的链接]]。',
  });
  const before = await wikiFiles(f.root);
  const snapshot = await request<KnowledgeMapSnapshot>();
  assert.deepEqual(snapshot.summary, {
    totalWikiCount: 5,
    activeDomainCount: 3,
    totalRawCount: 4,
    coveredRawCount: 3,
    uncoveredRawCount: 1,
    unclassifiedCount: 0,
    linkCount: 1,
    gapSuggestionCount: snapshot.gaps.length,
  });
  assert.equal(snapshot.edges.length, 3);
  const domain = snapshot.domains.find(({ id }) => id === 'channel_sales')!;
  assert.equal(domain.count, 3);
  assert.equal(domain.sourceCount, 3);
  assert.equal(domain.subtopics.find(({ label }) => label === '经销商')?.count, 2);
  const cluster = snapshot.clusters.find(({ pageIds }) => pageIds.includes(canonical.id))!;
  assert.equal(cluster.kind, 'merge_suggestion');
  assert.equal(cluster.isSuggestion, true);
  assert.equal(cluster.label, '经销商');
  assert.deepEqual(cluster.pageIds, [canonical.id, peer.id].sort());
  assert.deepEqual(cluster.sourceRawIds, [s02.id, s03.id, s04.id].sort());
  assert.equal(cluster.sourceCount, 3);
  const detail = await request<WikiMapPageDetail>('/pages/' + canonical.id);
  assert(detail.backlinks.every(({ id }) => id === peer.id));
  assert.deepEqual(
    detail.backlinks.map(({ linkText }) => linkText),
    ['dealer', '经销商'],
  );
  assert.deepEqual(
    detail.sources.map(({ id }) => id),
    [s02.id, s03.id, s04.id],
  );
  assert.deepEqual(detail.sharedSourcePages.find(({ id }) => id === peer.id)?.sharedRawIds, [s03.id]);
  assert.deepEqual(Object.keys(detail.sources[0]).sort(), ['id', 'importedAt', 'sourceType', 'title']);
  const peerDetail = await f.map.pageDetail(peer.id);
  assert.deepEqual(
    peerDetail.outgoingLinks.map(({ status }) => status),
    ['found', 'found', 'missing', 'ambiguous'],
  );
  assert.equal(peerDetail.outgoingLinks.at(-1)?.targets.length, 2);
  assert.equal((await f.map.pageDetail(summaryPage.id)).outgoingLinks.length, 0);
  assert(
    peerDetail.relatedGaps.some(
      ({ type, linkText }) => type === 'missing_link_target' && linkText === '尚未整理的概念',
    ),
  );
  assert(snapshot.gaps.some(({ type, sourceRawIds }) => type === 'uncovered_raw' && sourceRawIds[0] === orphan.id));
  assert(
    snapshot.gaps.every(
      ({ kind, isSuggestion, label, disclaimer }) =>
        kind === 'suggestion' && isSuggestion && label === '建议' && disclaimer.includes('不会自动写入正式 Wiki'),
    ),
  );
  assert(
    !snapshot.gaps.some(({ type, pageIds }) => type === 'single_source_topic' && pageIds.includes(summaryPage.id)),
  );
  assert.deepEqual(await wikiFiles(f.root), before);
  await f.wiki.delete(peer.id, peer.revision);
  const updated = await f.map.snapshot();
  assert.equal(updated.summary.totalWikiCount, 4);
  assert.equal(updated.summary.linkCount, 0);
  assert.equal(updated.clusters.find(({ pageIds }) => pageIds.includes(canonical.id))?.kind, 'topic_cluster');
  assert.equal((await f.map.pageDetail(canonical.id)).backlinks.length, 0);
});

test('WK06-A06 category move keeps content and external links, updates store projections and conflicts on stale revisions', async (t) => {
  const f = await fixture(t, true);
  const { request } = await http(t, f);
  const raw = await f.raw('业务原件');
  const basis = await f.page('历史依据', { sources: [raw.id] });
  const target = await f.page('渠道拜访', {
    category: 'distributor',
    sources: [raw.id],
    tags: ['业代'],
    aliases: ['拜访'],
    body: '人工条目。参见 [[历史依据]]。',
  });
  const fixed = {
    ...target,
    pdfDerivations: [
      {
        startPage: 1,
        endPage: 1,
        pageCount: 1,
        assetId: randomUUID(),
        assetSha256: 'a'.repeat(64),
        basisDigest: 'b'.repeat(64),
        rawId: raw.id,
        evidence: [],
      },
    ],
    inspectionDerivations: [
      {
        inspectionId: randomUUID(),
        findingIds: ['finding-1'],
        wikiIds: [basis.id],
        rawIds: [raw.id],
        manualWikiIds: [],
      },
    ],
    answerDerivations: [
      {
        answerId: randomUUID(),
        answerRevision: 1,
        wikiIds: [basis.id],
        rawIds: [raw.id],
        manualWikiIds: [],
        containsInference: false,
      },
    ],
  };
  await f.seed(fixed);
  const follow = await f.page('相关讲解', { body: '参见 [[拜访]]。' });
  const prompts = new PromptStore(f.root, f.wiki);
  const { prompt } = await prompts.create(randomUUID(), {
    name: '拜访讲解',
    category: (await prompts.schema()).categories[0].id,
    scenario: '讲解场景',
    body: '概述拜访要点。',
    inputRequirements: '',
    outputRequirements: '',
    relatedWikiIds: [target.id],
    examples: '',
    tags: [],
    favorite: false,
  });
  const unchanged = await request<WikiMapMoveResult>(
    '/pages/' + target.id + '/move',
    200,
    json({ baseRevision: target.revision, domainId: 'channel_sales' }),
  );
  assert.equal(unchanged.page.id, fixed.id);
  assert.equal(unchanged.page.revision, fixed.revision);
  assert.equal(unchanged.page.legacyCategory, 'distributor');
  assert.equal(unchanged.page.domainId, 'channel_sales');
  assert.equal('body' in unchanged.page, false);
  assert.equal(unchanged.placement, null);
  const moved = await request<WikiMapMoveResult>(
    '/pages/' + target.id + '/move',
    200,
    json({ baseRevision: target.revision, domainId: 'retail_store', subtopic: '门店巡访' }),
  );
  assert.equal(moved.page.id, fixed.id);
  assert.equal(moved.page.legacyCategory, 'store');
  assert.equal(moved.page.domainId, 'retail_store');
  assert.equal(moved.page.subtopic, '门店巡访');
  assert.equal(moved.page.revision, fixed.revision + 1);
  assert.equal('body' in moved.page, false);
  assert.deepEqual(await f.wiki.get(target.id), {
    ...fixed,
    category: 'store',
    revision: fixed.revision + 1,
    updated: moved.page.updated,
  });
  assert.equal(moved.placement?.subtopic, '门店巡访');
  assert.equal(moved.mapSummary.totalWikiCount, 3);
  assert.equal((await f.map.pageDetail(follow.id)).outgoingLinks[0].targets[0].id, target.id);
  assert.deepEqual(await prompts.wikiLinks(prompt), [{ id: target.id, title: target.title, status: 'resolved' }]);
  const indexed = await f.search!.catalogEntries();
  assert.equal(indexed?.find(({ page }) => page.id === target.id)?.page.category, 'store');
  const index = await readFile(path.join(f.root, 'knowledge', 'wiki', 'index.md'), 'utf8');
  assert(index.includes(target.id));
  assert.match(
    index.split('\n').find((row) => row.includes(target.id))!,
    /\bstore\b/,
  );
  const log = (await readFile(path.join(f.root, 'knowledge', 'logs', 'wiki.jsonl'), 'utf8')).trim().split('\n');
  assert.deepEqual(
    log
      .map((row) => JSON.parse(row))
      .filter((row) => row.id === target.id)
      .map(({ action, revision }) => [action, revision]),
    [
      ['create', 1],
      ['update', 2],
    ],
  );
  const conflict = await request<{ error: unknown }>(
    '/pages/' + target.id + '/move',
    409,
    json({ baseRevision: target.revision, subtopic: '陈旧版本' }),
  );
  assert.deepEqual(conflict.error, {
    code: 'REVISION_CONFLICT',
    message: '页面已经被修改，请刷新后重新编辑。',
    details: { currentRevision: 2 },
  });
  assert.equal((await f.map.pageDetail(target.id)).subtopic, '门店巡访');
});

test('WK06-A08 restricted, malformed, missing and transitively derived records are invisible across maps and errors', async (t) => {
  const f = await fixture(t);
  const { request } = await http(t, f);
  const safeRaw = await f.raw('公开佐证');
  const malformed = await f.raw('畸形来源保密标题');
  const malformedFile = path.join(f.root, 'knowledge', 'raw', 'notes', malformed.id + '.md');
  await writeFile(malformedFile, (await readFile(malformedFile, 'utf8')).replace('---\n', '---\norigin: null\n'));
  const { record: meeting } = await f.raws.createMeetingRegistration({
    id: randomUUID(),
    title: 'S15会议保密原件',
    sourceName: '受限会议',
    tags: [],
    body: '会议隐私内容',
    importedAt: new Date().toISOString(),
    origin: {
      kind: 'meeting',
      meeting_id: randomUUID(),
      import_id: randomUUID(),
      original_sha256: 'c'.repeat(64),
      registered_confidentiality: 'Restricted',
      processing_policy: 'meeting_local_only',
    },
  });
  const visible = await f.page('公开主题', { sources: [safeRaw.id] });
  const linked = await f.page('另一公开主题', { sources: [safeRaw.id], body: '[[公开主题]]' });
  const missing = randomUUID();
  const hidden: WikiRecord[] = [
    {
      ...visible,
      id: randomUUID(),
      title: '受限会议派生页',
      aliases: ['ＭＥＥＴＩＮＧ－ＰＲＩＶＡＴＥ'],
      sources: [meeting.id, safeRaw.id],
      body: '[[公开主题]]',
    },
    { ...visible, id: randomUUID(), title: '畸形来源派生页', sources: [malformed.id] },
    { ...visible, id: randomUUID(), title: '已丢失依据派生页', sources: [missing] },
    {
      ...visible,
      id: randomUUID(),
      title: 'PDF受限派生页',
      pdfDerivations: [
        {
          startPage: 1,
          endPage: 1,
          pageCount: 1,
          assetId: randomUUID(),
          assetSha256: 'c'.repeat(64),
          basisDigest: 'd'.repeat(64),
          rawId: meeting.id,
          evidence: [],
        },
      ],
    },
  ];
  hidden.push({
    ...linked,
    id: randomUUID(),
    title: '二跳问答派生页',
    answerDerivations: [
      {
        answerId: randomUUID(),
        answerRevision: 1,
        wikiIds: [hidden[0].id],
        rawIds: [],
        manualWikiIds: [],
        containsInference: true,
      },
    ],
  });
  hidden.push({
    ...linked,
    id: randomUUID(),
    title: '三跳检查派生页',
    inspectionDerivations: [
      {
        inspectionId: randomUUID(),
        findingIds: ['finding-1'],
        wikiIds: [hidden.at(-1)!.id],
        rawIds: [],
        manualWikiIds: [],
      },
    ],
  });
  for (const record of hidden) await f.seed(record);
  const blocked = hidden
    .flatMap(({ id, title }) => [id, title])
    .concat([
      meeting.id,
      meeting.title,
      malformed.id,
      malformed.title,
      missing,
      'meeting-private',
      'ＭＥＥＴＩＮＧ－ＰＲＩＶＡＴＥ',
    ]);
  const current = await f.wiki.update(visible.id, visible.revision, {
    ...visible,
    body: [
      ...blocked.filter((text) => text !== missing).map((name) => '[[' + name + ']]'),
      '[[meeting-private#片段|显示别名]]',
      '[[真正待补主题]]',
    ].join(' '),
  });
  // A stale catalog returning restricted pages still cannot bypass the independent verification.
  t.mock.method(f.wiki, 'allVisibleRecords', () => f.wiki.allRecords());
  const before = await wikiFiles(f.root);
  const snapshot = await request<KnowledgeMapSnapshot>();
  assert.equal(snapshot.summary.totalWikiCount, 2);
  assert.equal(snapshot.summary.totalRawCount, 1);
  assert.equal(snapshot.summary.coveredRawCount, 1);
  assert.equal(snapshot.summary.uncoveredRawCount, 0);
  assert.equal(snapshot.summary.linkCount, 1);
  assert.equal(snapshot.edges.length, 2);
  assert.equal(snapshot.domains.find((d) => d.id === 'channel_sales')?.subtopics[0].count, 2);
  const detail = await request<WikiMapPageDetail>('/pages/' + current.id);
  assert.deepEqual(
    detail.backlinks.map(({ id }) => id),
    [linked.id],
  );
  assert.deepEqual(
    detail.sharedSourcePages.map(({ id }) => id),
    [linked.id],
  );
  assert.deepEqual(
    detail.sources.map(({ id }) => id),
    [safeRaw.id],
  );
  assert.deepEqual(detail.outgoingLinks, [{ status: 'missing', text: '真正待补主题', targets: [] }]);
  assert.deepEqual(
    snapshot.gaps.filter(({ type }) => type === 'missing_link_target').map(({ linkText }) => linkText),
    ['真正待补主题'],
  );
  const payloads: unknown[] = [snapshot, detail, await request('/pages/' + linked.id)];
  for (const { id, revision } of hidden) {
    payloads.push(await request('/pages/' + id, 403));
    payloads.push(
      await request('/pages/' + id + '/move', 403, json({ baseRevision: revision, domainId: 'data_metrics' })),
    );
  }
  assert.equal(await readWikiTaxonomy(f.root), undefined);
  assert.deepEqual(await wikiFiles(f.root), before);
  const output = JSON.stringify(payloads);
  for (const needle of blocked) assert(!output.includes(needle), needle);
});

test('WK06 HTTP empty/error contract, direct client methods, and malformed taxonomy recovery', async (t) => {
  const f = await fixture(t);
  const { request, base } = await http(t, f);
  const empty = await request<KnowledgeMapSnapshot>();
  assert.equal(empty.domains.length, 9);
  assert(empty.domains.every(({ count, pages, subtopics }) => count === 0 && !pages.length && !subtopics.length));
  assert.equal(empty.legacyCategories.length, 13);
  assert.equal(empty.summary.gapSuggestionCount, 8);
  assert(empty.gaps.every(({ type }) => type === 'empty_domain'));
  assert.deepEqual(empty.clusters, []);
  assert.deepEqual(empty.edges, []);
  const id = randomUUID();
  const missing = await request('/pages/' + id, 404);
  assert.deepEqual(await request('/pages/' + id + '/move', 404, json({ baseRevision: 1, subtopic: null })), missing);
  const page = await f.page('最小页面', { category: 'other' });
  const move = '/pages/' + page.id + '/move';
  for (const invalid of [
    { baseRevision: '1', subtopic: '标签' },
    { baseRevision: 0, subtopic: '标签' },
    { baseRevision: 1, category: 'toString' },
    { baseRevision: 1, category: [] },
    { baseRevision: 1, domainId: 'toString' },
    { baseRevision: 1, category: 'metric', domainId: 'channel_sales' },
    { baseRevision: 1, subtopic: false },
    { baseRevision: 1, subtopic: '长'.repeat(121) },
    { baseRevision: 1, subtopic: null, body: '替换正文' },
    { baseRevision: 1 },
  ])
    await request(move, 400, json(invalid));
  await request('?domainId=constructor', 400);
  await request('?q=a&q=b', 400);
  await request(move, 415, { method: 'POST', body: 'baseRevision=1' });
  await request(move, 403, {
    ...json({ baseRevision: 1, domainId: 'channel_sales' }),
    headers: { 'Content-Type': 'application/json', Origin: 'https://invalid.example' },
  });
  assert.deepEqual(await f.wiki.get(page.id), page);

  const nativeFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (input: string | URL | Request, init?: RequestInit) =>
    nativeFetch(typeof input === 'string' && input.startsWith('/') ? base + input : input, init),
  );
  assert.equal((await getWikiMap({ q: '最小', domainId: 'unclassified' })).domains.at(-1)?.count, 1);
  assert.equal((await getWikiMapPage(page.id)).page.revision, 1);
  const result = await moveWikiPageCategory(page.id, { baseRevision: 1, category: 'metric' });
  assert.equal(result.page.legacyCategory, 'metric');
  assert.equal(result.page.domainId, 'data_metrics');
  assert.equal(result.page.revision, 2);
  assert.equal('body' in result.page, false);
  assert.deepEqual((await getWikiMapPage(page.id)).outgoingLinks, []);
  await assert.rejects(
    moveWikiPageCategory(page.id, { baseRevision: 1, subtopic: '旧版本' }),
    (error) => error instanceof ApiError && error.status === 409 && error.code === 'REVISION_CONFLICT',
  );
  const file = path.join(f.root, wikiTaxonomyFile);
  await writeFile(file, '{"version":1,"placements":');
  const bad = await request<{ error: { code: string } }>('', 500);
  assert.equal(bad.error.code, 'STORAGE_CORRUPT');
  await request(move, 500, json({ baseRevision: 2, domainId: 'channel_sales', subtopic: '不能覆盖' }));
  assert.equal((await f.wiki.get(page.id))?.category, 'metric');
  assert.equal(await readFile(file, 'utf8'), '{"version":1,"placements":');
});

test('WK06-A08 moving a visible page never returns body or restricted link markers while preserving on-disk body', async (t) => {
  const f = await fixture(t);
  const { request } = await http(t, f);
  const { record: restrictedRaw } = await f.raws.createMeetingRegistration({
    id: randomUUID(),
    title: 'S15受限核心会议',
    sourceName: '高管会',
    tags: [],
    body: '机密纪要正文。',
    importedAt: new Date().toISOString(),
    origin: {
      kind: 'meeting',
      meeting_id: randomUUID(),
      import_id: randomUUID(),
      original_sha256: 'a'.repeat(64),
      registered_confidentiality: 'Restricted',
      processing_policy: 'meeting_local_only',
    },
  });
  const restrictedWiki = await f.page('S15受限派生专题', {
    category: 'channel',
    aliases: ['S15受限别名暗号'],
    body: '受限专题内容。',
  });
  await f.seed({ ...restrictedWiki, sources: [restrictedRaw.id] });
  const visibleBody = `可见说明提及 [[S15受限派生专题]]、[[S15受限别名暗号]] 与 [[${restrictedWiki.id}]]。`;
  const visible = await f.page('可见渠道规范', { category: 'channel', body: visibleBody });
  const moved = await request<WikiMapMoveResult>(
    '/pages/' + visible.id + '/move',
    200,
    json({ baseRevision: visible.revision, category: 'metric' }),
  );
  const wire = JSON.stringify(moved);
  assert.equal('body' in moved.page, false);
  assert.ok(!wire.includes('S15受限派生专题'), 'restricted title must not leak in move response');
  assert.ok(!wire.includes('S15受限别名暗号'), 'restricted alias must not leak in move response');
  assert.ok(!wire.includes(restrictedWiki.id), 'restricted ID must not leak in move response');
  assert.equal((await f.wiki.get(visible.id))?.body, visibleBody, 'on-disk body must remain untouched');
});
