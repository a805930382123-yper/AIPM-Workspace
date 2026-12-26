import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { LlmAttemptLedger, resolveRouterConfig } from '../services/llm/provider-router.ts';
import { MeetingStore } from '../services/meeting/store.ts';
import { NewsService } from '../services/news/service.ts';
import { PlannerStore } from '../services/planner/store.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { PromptStore } from '../services/prompt/store.ts';
import { RawStore } from '../services/raw/store.ts';
import { writeJsonAtomic } from '../services/storage/files.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { WikiStore } from '../services/wiki/store.ts';
import { WorkItemStore } from '../services/work-items/store.ts';
import { workspaceVisibility } from '../services/workspace/visibility.ts';
import { createSpaceContext, isSpaceLineage, isSpaceRef } from '../services/workspaces/context.ts';
import { WorkspaceStore } from '../services/workspaces/store.ts';
import type { Ask, SpaceRef, SpaceView } from '../services/workspaces/types.ts';

const id = '4a04d814-4c77-483a-8d89-e71ac9419159';

test('P2 looks up canonical IDs with only the reference fields allowed for that source', () => {
  assert.ok(isSpaceRef({ kind: 'local', id }));
  assert.ok(isSpaceRef({ kind: 'weekly', id }));
  assert.ok(isSpaceRef({ kind: 'news', id: '3460facc28ac9f7d78f71bb1', date: '2026-12-26', section: 'ai' }));
  for (const ref of [
    { kind: 'raw', id: '../private' },
    { kind: 'wiki', id, body: 'client supplied' },
    { kind: 'meeting', id: id.toUpperCase() },
    { kind: 'weekly', id: 'weekly:' + id },
    { kind: 'news', id: '3460facc28ac9f7d78f71bb1', date: '2026-02-29', section: 'fmcg' },
    { kind: 'news', id: '../outside', date: '2026-12-26', section: 'ai' },
    { kind: 'news', id: 'item-1', date: '2026-12-26', section: 'private' },
  ]) {
    assert.equal(isSpaceRef(ref), false, JSON.stringify(ref));
  }
  const ref = { kind: 'wiki', id };
  assert.equal(isSpaceLineage({ sources: [{ ref, dependencies: [{ kind: 'raw', id }] }] }), true);
  assert.equal(isSpaceLineage({ sources: [{ ref, dependencies: [ref] }] }), false);
  assert.equal(isSpaceLineage({ sources: [{ ref, dependencies: [], title: 'unexpected' }] }), false);
  assert.equal(isSpaceLineage({ sources: [], customer: '客户甲' }), false);
});

test('P2 checks direct and linked source visibility, keeps meeting metadata local, and fails closed on mixed customers', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'aipm-p2-source-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const raws = new RawStore(root);
  await raws.initialize();
  const wiki = new WikiStore(root, raws);
  const meetings = new MeetingStore(root);
  const work = new WorkItemStore(root, raws);
  const blueprints = new ProductBlueprintStore(root, raws, wiki, work);
  const visibility = workspaceVisibility({
    raws,
    wiki,
    work,
    blueprints,
    meetings,
    prompts: new PromptStore(root, wiki),
  });
  const weeklyPlans = new WeeklyPlanStore(root, blueprints, work, undefined, visibility);
  const planner = new PlannerStore(root, weeklyPlans);
  const now = new Date('2026-12-25T11:00:00.000Z');
  const day = '2026-12-25';
  const week = '2026-W52';
  const news = new NewsService({
    root,
    clock: () => now,
    readSources: async () => {
      throw new Error('read only');
    },
    aiEnabled: false,
    providerFactory: async () => undefined,
  });
  const llmAttempts = new LlmAttemptLedger(root);
  const empty = { baseUrl: '', model: '', apiKey: '', source: 'none' as const };
  const offline = createSpaceContext({
    visibility,
    weeklyPlans,
    planner,
    news,
    llmAttempts,
    loadRouting: async () => resolveRouterConfig(empty, {}, {}),
  });
  assert.deepEqual((await offline.models()).options, []);
  let suggestion = 'OLD MARGIN 968';
  let requests = 0;
  const server = createServer(async (req, res) => {
    const consumed = once(req, 'end');
    req.resume();
    await consumed;
    requests++;
    const reply = { facts: [], summary: '汇总', inferences: [], questions: [], suggestion };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const ctx = createSpaceContext({
    visibility,
    weeklyPlans,
    planner,
    news,
    llmAttempts,
    loadRouting: async () =>
      resolveRouterConfig(
        {
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          model: 'local-test',
          apiKey: 'test-loopback-credential',
          source: 'env',
        },
        {},
        {},
      ),
  });

  const raw = await raws.create({
    title: '客户甲 项目记录',
    sourceType: 'customer',
    sourceName: '渠道核对',
    tags: [],
    body: '确认同一门店周五复核。',
  });
  const rawB = await raws.create({
    title: '走访记录',
    sourceType: 'note',
    sourceName: '合成样例',
    tags: [],
    body: '待补作业。',
  });
  await writeJsonAtomic(path.join(root, 'state', 'knowledge-scope', rawB.id + '.json'), {
    scopeType: 'customer_project',
    confirmed: true,
    entityRef: '霁月商超',
  });
  const workItem = await work.create(
    { title: '工作哨兵', feedback: '只允许在明确勾选后发送。' },
    { id: randomUUID(), rawIds: [raw.id] },
  );
  const otherWork = await work.create({ title: '另一个工作事项', feedback: '另一个客户线索。' });
  await work.update(otherWork.id, { baseRevision: 1, customer: '客户乙' });
  const task = await weeklyPlans.execute(
    week,
    {
      operationId: randomUUID(),
      baseRevision: (await weeklyPlans.get(week, now)).revision,
      command: {
        type: 'create_task',
        title: '当前周任务',
        expectedOutput: '核对库存',
        actualOutput: '',
        estimateDays: 1,
        links: { workItemId: workItem.id },
      },
    },
    now,
  );
  const plan = await planner.get(day, day, now);
  const { id: localId } = await planner.execute(
    {
      operationId: randomUUID(),
      baseRevision: plan.revision,
      baseWeeklyRevision: plan.weeklyRevision,
      command: { type: 'create', title: '现场对盘', date: day, time: '09:30' },
    },
    now,
  );
  const catalog = await meetings.getCatalog();
  const { meeting } = await meetings.create({
    requestId: randomUUID(),
    title: '仅本机会议题名',
    meeting_date: day,
    meeting_type: catalog.types[0].id,
    confidentiality: 'Public',
    customer: '客户甲',
    description: '仅本机会议说明哨兵',
  });
  const { meeting: restricted } = await meetings.create({
    requestId: randomUUID(),
    title: '受限题名哨兵',
    meeting_date: day,
    meeting_type: catalog.types[0].id,
    confidentiality: 'Restricted',
  });
  const page = await wiki.create({
    title: '工作参考笔记',
    type: 'concept',
    category: 'company_business',
    sources: [raw.id],
    tags: [],
    knowledge_status: 'source_supported',
    confidence: 'medium',
    source_level: 'B',
    review_status: 'unreviewed',
    aliases: [],
    body: '基于门店的可见整理。',
  });
  const { blueprint } = await blueprints.create({ title: '构想草稿', oneLiner: '尝试统一门店提示。' });
  const meetingPlan = await planner.get(day, day, now);
  const { id: localMeetingId } = await planner.execute(
    {
      operationId: randomUUID(),
      baseRevision: meetingPlan.revision,
      baseWeeklyRevision: meetingPlan.weeklyRevision,
      command: { type: 'create', title: '会议安排核对', date: day, time: '08:45', kind: 'meeting' },
    },
    now,
  );
  const newsId = '3d67cae345e35775fd5dda99';
  const newsOriginal = `原文摘录哨兵${'示'.repeat(1700)}原文尾部哨兵`;
  await writeJsonAtomic(path.join(root, 'state', 'news', day + '.json'), {
    schemaVersion: 1,
    date: day,
    updatedAt: now.toISOString(),
    sections: {
      ai: {
        items: [
          {
            id: newsId,
            title: '资讯标题',
            sourceName: '测试刊物',
            sourceId: 'local-fixture',
            url: 'https://example.com/sample',
            fetchedAt: now.toISOString(),
            publishedAt: day,
            excerpt: newsOriginal,
            evidenceKind: 'article_excerpt',
            analysis: { fact: '模型生成内容哨兵', whyItMatters: '派生文字', possibleImpact: '派生文字' },
          },
        ],
        status: 'ready',
        attempt: 1,
        sources: [],
      },
    },
  });

  const rawRef: SpaceRef = { kind: 'raw', id: raw.id };
  const workRef: SpaceRef = { kind: 'work', id: workItem.id };
  const weeklyRef: SpaceRef = { kind: 'weekly', id: task.taskIds[0] };
  const localRef: SpaceRef = { kind: 'local', id: localId! };
  const meetingRef: SpaceRef = { kind: 'meeting', id: meeting.meeting_id };
  const otherRef: SpaceRef = { kind: 'work', id: otherWork.id };
  const wikiRef: SpaceRef = { kind: 'wiki', id: page.id };
  const blueprintRef: SpaceRef = { kind: 'blueprint', id: blueprint.id };
  const newsRef: SpaceRef = { kind: 'news', id: newsId, date: day, section: 'ai' };
  await assert.rejects(ctx.resolve([weeklyRef, otherRef]), { code: 'SPACE_SOURCE_CONFLICT' });
  await assert.rejects(ctx.resolve([rawRef, { kind: 'raw', id: rawB.id }]), { code: 'SPACE_SOURCE_CONFLICT' });
  await assert.rejects(ctx.resolve([meetingRef, otherRef]), { code: 'SPACE_SOURCE_CONFLICT' });
  const sources = await ctx.resolve([weeklyRef, rawRef, workRef, localRef, meetingRef]);
  assert.deepEqual(
    sources.map((source) => [source.title, source.sendable]),
    [
      ['当前周任务', true],
      ['客户甲 项目记录', true],
      ['工作哨兵', true],
      ['现场对盘', true],
      ['仅本机会议题名', false],
    ],
  );
  assert.equal(sources[4].excerpt, day);
  assert.ok(!JSON.stringify(sources).includes('会议说明哨兵'));
  assert.match(sources[0].original?.text ?? '', /所在周.*2026-W52\n状态.*待开始\n预计投入.*1 天/u);
  assert.match(sources[0].original?.text ?? '', /预期成果.*核对库存/u);
  assert.match(sources[3].original?.text ?? '', /日期.*2026-12-25\n时间.*09:30\n状态.*待完成/u);
  const localMeetingSource = (await ctx.resolve([{ kind: 'local', id: localMeetingId! }]))[0];
  assert.equal(localMeetingSource.sendable, false);
  assert.match(localMeetingSource.original?.text ?? '', /会议安排核对\n日期.*2026-12-25/u);
  assert.doesNotMatch(localMeetingSource.original?.text ?? '', /08:45|状态/u);
  const extras = await ctx.resolve([
    wikiRef,
    blueprintRef,
    newsRef,
    { ...newsRef, section: 'fmcg' },
    { kind: 'meeting', id: restricted.meeting_id },
  ]);
  assert.deepEqual(
    extras.map(({ sendable }) => sendable),
    [true, true, true, false, false],
  );
  assert.match(extras[2].excerpt, /测试刊物\n来源正文摘录\n原文摘录哨兵/u);
  assert.doesNotMatch(extras[2].excerpt, /原文尾部哨兵/u);
  assert.match(
    extras[2].original?.text ?? '',
    /期次.*2026-12-25\n栏目.*AI 前沿\n来源.*测试刊物\n发布日期.*2026-12-25/u,
  );
  assert.ok(extras[2].original?.text.endsWith(newsOriginal));
  assert.equal(extras[2].original?.url, 'https://example.com/sample');
  assert.ok(extras.slice(3).every(({ original }) => original === undefined));
  assert.doesNotMatch(JSON.stringify(extras), /受限题名哨兵|模型生成内容哨兵/u);
  const malformedNewsDay = '2026-12-23';
  const malformedNews = structuredClone((await news.edition(day))!);
  malformedNews.date = malformedNewsDay;
  malformedNews.sections.ai!.items[0].url = 'https://private-name:private-password@example.com/sample';
  await writeJsonAtomic(path.join(root, 'state', 'news', malformedNewsDay + '.json'), malformedNews);
  const disallowedNews = (await ctx.resolve([{ ...newsRef, date: malformedNewsDay }]))[0];
  assert.equal(disallowedNews.unavailable, true);
  assert.equal(disallowedNews.original, undefined);
  assert.doesNotMatch(JSON.stringify(disallowedNews), /private-name|private-password|原文尾部哨兵/u);
  const workspaceStore = new WorkspaceStore(root, ctx);
  const newsSpace = await workspaceStore.create({ operationId: randomUUID(), ref: newsRef });
  assert.equal(newsSpace.sources[0].original?.url, 'https://example.com/sample');
  const exported = await workspaceStore.export(newsSpace.id, { revision: newsSpace.revision });
  assert.match(exported.markdown, /资讯标题/u);
  assert.doesNotMatch(exported.markdown, /原文尾部哨兵|example\.com|发布日期/u);
  const stored = await readFile(path.join(root, 'state', 'workspaces', newsSpace.id + '.json'), 'utf8');
  assert.doesNotMatch(stored, /原文尾部哨兵|example\.com|发布日期|"original"/u);

  const asks: Ask = {
    mode: 'discuss',
    target: { endpoint: 'primary', tier: 'light' },
    refs: [rawRef],
    text: '核对库存步骤',
    history: true,
  };
  const view: SpaceView = {
    id,
    title: '只读标题',
    revision: id,
    updatedAt: now.toISOString(),
    sources,
    calls: 0,
    limit: null,
    draft: { revision: id, body: '草稿未选区哨兵\n选段核对', cursor: 0, questions: '未决问题哨兵' },
    messages: [
      { id: randomUUID(), at: now.toISOString(), role: 'user', text: '本机记录哨兵' },
      { id: randomUUID(), at: now.toISOString(), role: 'user', text: '未选资料问题哨兵' },
      {
        id: randomUUID(),
        at: now.toISOString(),
        role: 'assistant',
        refs: [workRef],
        mode: 'discuss',
        draftRevision: id,
        model: { ...asks.target, label: '测试', model: 'test' },
        answer: { facts: [], summary: '未选资料衍生哨兵', inferences: [], questions: [], suggestion: '建议' },
      },
    ],
  };
  const { preview } = await ctx.prepare(view, asks);
  assert.match(preview.content, /确认同一门店周五复核/u);
  assert.doesNotMatch(preview.content, /只读标题|本机|未选资料|草稿未选区|工作哨兵|未决问题|当前周任务/u);
  const originalPreview = await ctx.prepare(
    { ...view, sources: [...sources, extras[2]] },
    {
      ...asks,
      refs: [newsRef, weeklyRef, localRef],
    },
  );
  assert.match(originalPreview.preview.content, /原文摘录哨兵|核对库存/u);
  assert.doesNotMatch(originalPreview.preview.content, /原文尾部哨兵|example\.com|发布日期|预计投入/u);
  await assert.rejects(ctx.prepare(view, { ...asks, refs: [meetingRef] }), { code: 'SPACE_SOURCE_FORBIDDEN' });
  await assert.rejects(ctx.prepare(view, { ...asks, refs: [{ kind: 'raw', id: rawB.id }] }), {
    code: 'SPACE_SOURCE_FORBIDDEN',
  });
  await assert.rejects(ctx.prepare(view, { ...asks, text: '客户乙改为周一复核' }), { code: 'SPACE_SOURCE_CONFLICT' });
  const rewrite = await ctx.prepare(view, {
    ...asks,
    refs: [],
    mode: 'rewrite',
    selection: { start: view.draft.body.indexOf('选段核对'), end: view.draft.body.length },
  });
  assert.match(rewrite.preview.content, /选段核对/u);
  assert.doesNotMatch(rewrite.preview.content, /草稿未选区|本机记录|未决问题/u);

  const oldView: SpaceView = { ...view, sources: await ctx.resolve([otherRef]), messages: [] };
  const otherAsk: Ask = { ...asks, refs: [otherRef] };
  const original = await ctx.prepare(oldView, otherAsk);
  assert.match(original.sourceFingerprint ?? '', /^[a-f0-9]{64}$/u);
  const withHistory: SpaceView = {
    ...oldView,
    messages: [
      { id: randomUUID(), at: now.toISOString(), role: 'user', text: '旧问题无客户名' },
      {
        id: randomUUID(),
        at: now.toISOString(),
        role: 'assistant',
        refs: [otherRef],
        mode: 'discuss',
        draftRevision: id,
        model: original.preview.model,
        sourceFingerprint: original.sourceFingerprint,
        answer: { facts: [], summary: '旧客户库存标记', inferences: [], questions: [], suggestion: '建议' },
      },
    ],
  };
  assert.match((await ctx.prepare(withHistory, otherAsk)).preview.content, /旧客户库存标记/u);
  await work.update(otherWork.id, { baseRevision: 2, customer: '客户丙' });
  assert.match(original.lineage?.customer ?? '', /^[a-f0-9]{64}$/u);
  await assert.rejects(ctx.resolve([otherRef], [original.lineage!]), { code: 'SPACE_SOURCE_CHANGED' });
  const changed = await ctx.prepare(withHistory, otherAsk);
  assert.notEqual(changed.sourceFingerprint, original.sourceFingerprint);
  assert.doesNotMatch(changed.preview.content, /旧客户库存标记|旧问题无客户名/u);

  const wikiAsk = { ...asks, refs: [wikiRef] };
  const wikiView = { ...view, sources: await ctx.resolve([wikiRef]), messages: [] };
  const wikiApproval = await ctx.prepare(wikiView, wikiAsk);
  assert.deepEqual(wikiApproval.lineage?.sources[0].dependencies, [rawRef]);
  assert.doesNotMatch(JSON.stringify(wikiApproval.lineage), /工作参考笔记|基于门店|客户甲/u);
  const updatedTitle = await wiki.update(page.id, page.revision, { ...page, title: '工作参考笔记重命名' });
  assert.equal((await ctx.resolve([wikiRef], [wikiApproval.lineage!]))[0].title, updatedTitle.title);
  const replacement = await raws.create({
    title: raw.title,
    sourceType: raw.sourceType,
    sourceName: raw.sourceName,
    tags: raw.tags,
    body: raw.body,
  });
  await wiki.update(page.id, updatedTitle.revision, { ...updatedTitle, sources: [replacement.id] });
  assert.equal((await ctx.resolve([wikiRef]))[0].excerpt, wikiView.sources[0].excerpt);
  await assert.rejects(ctx.resolve([wikiRef], [wikiApproval.lineage!]), { code: 'SPACE_SOURCE_CHANGED' });

  const localAsk = { ...asks, refs: [localRef] };
  const localView = { ...view, sources: await ctx.resolve([localRef]), messages: [] };
  const localApproval = await ctx.prepare(localView, localAsk);
  const currentPlan = await planner.get(day, day, now);
  await planner.execute(
    {
      operationId: randomUUID(),
      baseRevision: currentPlan.revision,
      baseWeeklyRevision: currentPlan.weeklyRevision,
      command: { type: 'complete', id: localRef.id, done: true },
    },
    now,
  );
  const completedLocal = (await ctx.resolve([localRef], [localApproval.lineage!]))[0];
  assert.match(completedLocal.excerpt, /已完成/u);
  assert.match(completedLocal.original?.text ?? '', /状态.*已完成\n完成时间.*上海时间/u);

  await raws.delete(raw.id);
  const after = await ctx.resolve([rawRef, workRef, weeklyRef, wikiRef, localRef]);
  assert.ok(after.slice(0, 3).every((source) => source.unavailable && source.title === '' && source.excerpt === ''));
  assert.equal(after[2].original, undefined);
  assert.equal(after[3].unavailable, undefined);
  await assert.rejects(ctx.resolve([wikiRef], [wikiApproval.lineage!]), { code: 'SPACE_SOURCE_CHANGED' });
  assert.equal(after[4].title, '现场对盘');
  await assert.rejects(ctx.prepare(view, asks), { code: 'SPACE_SOURCE_FORBIDDEN' });

  assert.match(rewrite.lineage?.customer ?? '', /^[a-f0-9]{64}$/u);
  const contextOnly = { ...view, sources: [], messages: [] };
  const noRefs: Ask = { ...asks, refs: [], text: '客户甲 毛利968', history: false };
  const bound = await ctx.prepare(contextOnly, noRefs);
  const replied = await bound.run(new AbortController().signal);
  assert.deepEqual(replied.lineage, bound.lineage);
  assert.equal(replied.answer.suggestion, suggestion);
  const adopted: SpaceView = {
    ...contextOnly,
    draft: { ...view.draft, body: 'OLD MARGIN 968' },
    messages: [
      { id: randomUUID(), at: now.toISOString(), role: 'user', text: noRefs.text },
      {
        id: randomUUID(),
        at: now.toISOString(),
        role: 'assistant',
        refs: [],
        mode: 'discuss',
        draftRevision: id,
        model: bound.preview.model,
        adopted: true,
        lineage: replied.lineage,
        answer: replied.answer,
      },
    ],
  };
  await assert.rejects(
    ctx.prepare(adopted, {
      ...noRefs,
      mode: 'rewrite',
      text: '客户乙 核对',
      selection: { start: 0, end: adopted.draft.body.length },
    }),
    {
      code: 'SPACE_SOURCE_CONFLICT',
    },
  );
  assert.equal(requests, 1);
  suggestion = '客户乙 另行核对';
  await assert.rejects((await ctx.prepare(contextOnly, noRefs)).run(new AbortController().signal), {
    code: 'SPACE_REPLY_CUSTOMER_CONFLICT',
  });
  const generated = await (
    await ctx.prepare(contextOnly, { ...noRefs, text: '核对行动' })
  ).run(new AbortController().signal);
  assert.match(generated.lineage?.customer ?? '', /^[a-f0-9]{64}$/u);
  await assert.rejects(ctx.resolve([localRef, meetingRef], [generated.lineage!]), { code: 'SPACE_SOURCE_CONFLICT' });
});
