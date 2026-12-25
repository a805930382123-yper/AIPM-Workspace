import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test, { type TestContext } from 'node:test';
import express from 'express';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { registerWikiAutoRoutes } from '../server/wiki-auto-api.ts';
import { runInAutomationContext } from '../services/automation/context.ts';
import { homeActions } from '../services/home/actions.ts';
import type { ExtractionRunner } from '../services/llm/jobs.ts';
import { OpenAiCompatibleProvider, type LlmProvider } from '../services/llm/provider.ts';
import { PromptStore } from '../services/prompt/store.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { RawIngestPipeline, rawPipelineDirectory } from '../services/raw/ingest-pipeline.ts';
import { RawStore } from '../services/raw/store.ts';
import type { KnowledgeScope } from '../services/search/raw-index.ts';
import { writeJsonAtomic } from '../services/storage/files.ts';
import { WikiSearchIndexer } from '../services/search/indexer.ts';
import { RecoveryRegistry } from '../services/storage/recovery.ts';
import { autoBlockPath, parseAutoBlocks, wikiAutoWrite } from '../services/wiki/auto-blocks.ts';
import { autoCommitPath, type WikiMaintenanceOutcome } from '../services/wiki/auto-commit.ts';
import { WikiAutoMaintenanceService } from '../services/wiki/auto-maintenance.ts';
import { WikiStore } from '../services/wiki/store.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { WorkItemStore } from '../services/work-items/store.ts';

type PlanContext = {
  title: string;
  facts: { index: number; quote: string }[];
  pages: { id: string; title: string; blocks?: { blockId: string; scopeKey: string; sectionKey: string }[] }[];
};
const base = { changeId: 'a', dependsOn: [], factIndexes: [0] };
const create = (title: string) => ({
  ...base,
  action: 'create',
  title,
  type: 'concept',
  category: 'channel',
  organized: title,
});
const firstEnable = async (service: WikiAutoMaintenanceService) => {
  const { policy } = await service.policy.view();
  return service.policy.update(policy.revision, 'auto_wiki', true);
};
const meta = { sourceType: 'article', sourceName: '隔离来源' } as const;
const industry = { scopeType: 'industry', confirmed: true } as const;

async function fixture(t: TestContext, loopback = false) {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'aipm-wk03-'));
  const close: (() => Promise<void>)[] = [];
  t.after(async () => {
    for (const cleanup of close.reverse()) await cleanup();
    await rm(parent, { recursive: true, force: true });
  });
  const calls: string[] = [];
  let plan: (context: PlanContext) => unknown[] = ({ title }) => [create(title)];
  const respond = (data: { stage: string; text: string } & PlanContext) => {
    calls.push(data.stage);
    return data.stage === 'raw_note_segment'
      ? {
          facts: [{ id: 'source', text: data.text, quote: data.text }],
          candidates: [],
          organizedSections: [],
          inferences: [],
          openQuestions: [],
        }
      : { changes: plan(data) };
  };
  let provider: LlmProvider = {
    name: 'fixture',
    model: 'memory',
    async complete(request) {
      const data = JSON.parse(request.user);
      const response = await request.authorizeDispatch!(() => Promise.resolve(Response.json(respond(data))));
      const text = await response.text();
      return { text, bytes: Buffer.byteLength(text), finishReason: 'stop' };
    },
  };
  if (loopback) {
    const mock = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const bytes of req) chunks.push(bytes);
      const wire = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const user = wire.messages.find(({ role }: { role: string }) => role === 'user');
      const content = JSON.stringify(respond(JSON.parse(user.content)));
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }));
    }).listen(0, '127.0.0.1');
    close.push(async () => {
      mock.closeAllConnections();
      await new Promise<void>((resolve) => mock.close(() => resolve()));
    });
    await once(mock, 'listening');
    provider = new OpenAiCompatibleProvider({
      baseUrl: `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`,
      model: 'wk03-restart-fixture',
      apiKey: 'fixture-only',
      source: 'env',
    });
  }
  const open = async (root: string) => {
    const raws = new RawStore(root);
    const search = new WikiSearchIndexer(root, undefined, raws);
    raws.searchIndex = search.rawIndex;
    const wiki = new WikiStore(root, raws, undefined, search);
    const service = new WikiAutoMaintenanceService(wiki, raws, async () => provider);
    const pipeline = new RawIngestPipeline({
      raws,
      provider: async () => provider,
      pdf: { understandScannedPage: async () => assert.fail('unexpected PDF path') },
      withSourceLock: (work) => wiki.withLock(work),
      wikiMaintenance: service,
    });
    await raws.initialize();
    await wiki.initialize();
    await search.reconcileOnStartup();
    let closed = false;
    const stop = async () => {
      if (closed) return;
      closed = true;
      await pipeline.stop();
      await search.close();
    };
    close.push(stop);
    const start = async () => {
      await service.initialize();
      await pipeline.initialize();
    };
    const submit = async (title: string, body: string, scope?: KnowledgeScope) => {
      const raw = await raws.create({ ...meta, title, body, tags: [] });
      if (scope) await writeJsonAtomic(path.join(root, 'state', 'knowledge-scope', raw.id + '.json'), scope);
      await pipeline.register(raw.id);
      return { raw, ...(await pipeline.settle(raw.id)) };
    };
    return { root, raws, wiki, service, pipeline, submit, start, stop };
  };
  const f = await open(path.join(parent, 'data'));
  await f.start();
  return {
    ...f,
    parent,
    calls,
    open,
    plan: (fn: typeof plan) => {
      plan = fn;
    },
  };
}

test('WK03-A01/A02/A03/A04/A09 modes, three-source fusion, no-op, backlinks and homepage', async (t) => {
  const f = await fixture(t);
  const old = await f.submit('历史资料', '历史正式资料。');
  assert.equal(old.wikiMaintenanceStatus, 'disabled_mode');
  assert.deepEqual(await f.wiki.allRecords(), []);
  const beforeHome = await homeActions({
    root: f.root,
    raws: f.raws,
    wiki: f.wiki,
    runner: { recoveryJobs: () => [] } as unknown as ExtractionRunner,
  });
  await firstEnable(f.service);
  const a = await f.submit('经销商', '经销商负责覆盖区域小店。');
  assert.equal(a.wikiMaintenanceStatus, 'ready');
  const [created] = await f.wiki.allRecords();
  const blockId = [...parseAutoBlocks(created.body)!.keys()][0];
  f.plan(() => [
    { ...base, action: 'update', targetWikiId: created.id, blockId, organized: '覆盖小店并执行区域补货。' },
  ]);
  const b = await f.submit('补货资料', '经销商承担每周补货。');
  f.plan(() => [{ ...base, action: 'link', targetWikiId: created.id }]);
  const c = await f.submit('参考资料', '每周补货由区域经销商完成。');
  const [fused] = await f.wiki.allRecords();
  assert.equal(fused.id, created.id);
  assert.deepEqual(fused.sources, [a.raw.id, b.raw.id, c.raw.id]);
  assert.equal(parseAutoBlocks(fused.body)?.size, 1);
  assert.ok(fused.body.includes(a.raw.body) && fused.body.includes(b.raw.body));
  const repeat = await f.submit('重复导入', b.raw.body);
  assert.equal(repeat.wikiMaintenanceOutcome?.action, 'noop');
  assert.deepEqual(await f.wiki.get(created.id), fused);
  f.plan(() => [{ ...create('补货路线'), relatedWikiIds: [created.id] }]);
  const linked = await f.submit('补货路线', '补货路线按门店营业时间排序。');
  const newPage = linked.wikiMaintenanceOutcome!.targetPages[0];
  assert.ok((await f.wiki.get(newPage.id))!.body.includes('[[经销商]]'));
  assert.deepEqual(
    (await f.wiki.backlinks(fused)).map(({ id }) => id),
    [newPage.id],
  );
  const afterHome = await homeActions({
    root: f.root,
    raws: f.raws,
    wiki: f.wiki,
    runner: { recoveryJobs: () => [] } as unknown as ExtractionRunner,
  });
  assert.deepEqual(afterHome, beforeHome);
  await f.pipeline.register(old.raw.id);
  assert.equal((await f.pipeline.settle(old.raw.id)).wikiMaintenanceStatus, 'idle');
  await f.service.policy.update(1, 'note_only', false);
  assert.equal((await f.submit('仅笔记', '仅整理。')).wikiMaintenanceStatus, 'disabled_mode');
  await f.service.policy.update(2, 'local_only', false);
  const calls = f.calls.length;
  assert.equal((await f.submit('仅归档', '仅本地。')).noteStatus, 'local_only');
  assert.equal(f.calls.length, calls);
});

test('WK03-A05 metric definitions, confirmed customer scope and conflicts preserve original citations', async (t) => {
  const f = await fixture(t);
  await firstEnable(f.service);
  f.plan(({ pages, facts }) => [
    {
      ...create('动销率'),
      type: 'metric',
      category: 'metric',
      sectionKey: '门店口径',
      metricFields: { 分母: '门店总数', 统计周期: '月度', 适用渠道: '便利店', 分子: '模型臆造' },
      factIndexes: [facts[0].index],
      ...(pages.length ? { action: 'update', targetWikiId: pages[0].id } : {}),
    },
  ]);
  const first = await f.submit('门店动销率', '月度便利店动销率的分母为门店总数。');
  const id = first.wikiMaintenanceOutcome!.targetPages[0].id;
  f.plan(() => [
    {
      ...base,
      action: 'update',
      targetWikiId: id,
      sectionKey: 'SKU 口径',
      metricFields: { 分母: 'SKU 总数', 统计周期: '每周' },
    },
  ]);
  await f.submit('SKU 动销率', '每周 SKU 动销率的分母为 SKU 总数。');
  const metric = (await f.wiki.get(id))!.body;
  assert.equal(parseAutoBlocks(metric)?.size, 2);
  for (const term of [
    '门店口径',
    'SKU 口径',
    '门店总数',
    'SKU 总数',
    '统计周期：每周',
    '适用渠道：便利店',
    '分子：未说明',
  ])
    assert.ok(metric.includes(term), term);
  assert.ok(!metric.includes('模型臆造'));
  const scoped = async (name: string, body: string) => {
    const raw = await f.raws.create({ ...meta, title: name, body, tags: [] });
    await writeJsonAtomic(path.join(f.root, 'state', 'knowledge-scope', raw.id + '.json'), {
      scopeType: 'customer_project',
      entityRef: name,
      confirmed: true,
    });
    await f.pipeline.register(raw.id);
    return f.pipeline.settle(raw.id);
  };
  f.plan(() => [create('陈列规则')]);
  const customerA = await scoped('客户 A', '客户 A 冷柜需要陈列 4 个 SKU。');
  const targetWikiId = customerA.wikiMaintenanceOutcome!.targetPages[0].id;
  f.plan(() => [{ ...base, action: 'update', targetWikiId }]);
  await scoped('客户 B', '客户 B 冷柜需要陈列 6 个 SKU。');
  f.plan(() => [{ ...base, action: 'update', targetWikiId, conflict: true }]);
  await scoped('客户 A', '客户 A 冷柜需要陈列 8 个 SKU。');
  const scopedBlocks = [...parseAutoBlocks((await f.wiki.get(targetWikiId))!.body)!.values()];
  const a = scopedBlocks.find(({ content }) => content.includes('适用范围：客户 A'))!.content;
  const b = scopedBlocks.find(({ content }) => content.includes('适用范围：客户 B'))!.content;
  assert.match(a, /存在冲突 · 待确认/);
  assert.match(a, /陈列 4 个 SKU/);
  assert.match(a, /陈列 8 个 SKU/);
  assert.doesNotMatch(a, /陈列 6 个 SKU/);
  assert.match(b, /陈列 6 个 SKU/);
});

test('WK03-A06/A07 old bytes, edited blocks, deferred dependencies and rollback conflict', async (t) => {
  const f = await fixture(t);
  await firstEnable(f.service);
  const manual = await f.wiki.create({
    title: '人工主题',
    type: 'concept',
    category: 'channel',
    sources: [],
    tags: [],
    aliases: [],
    knowledge_status: 'ai_organized',
    confidence: 'high',
    source_level: 'A',
    review_status: 'reviewed',
    body: '人工 CRLF 行。\r\n第二行。',
  });
  f.plan(() => [{ ...base, action: 'update', targetWikiId: manual.id, sectionKey: '自动补充' }]);
  const append = await f.submit('追加', '追加独立依据。');
  const withBlock = (await f.wiki.get(manual.id))!;
  assert.ok(withBlock.body.startsWith(manual.body));
  const rollback = await f.service.rollback(append.wikiMaintenanceOutcome!.operationId);
  assert.equal(rollback.status, 'rolled_back');
  assert.deepEqual(await f.wiki.get(manual.id), manual);
  assert.equal((await f.service.rollback(rollback.operationId)).rolledBackAt, rollback.rolledBackAt);
  f.plan(() => [
    { ...base, action: 'update', targetWikiId: manual.id, sectionKey: '第一节' },
    { ...base, changeId: 'second', action: 'update', targetWikiId: manual.id, sectionKey: '第二节' },
  ]);
  const two = await f.submit('两节', '共同来源引用。', industry);
  const first = two.wikiMaintenanceOutcome!.actions[0].blockIds[0];
  const second = two.wikiMaintenanceOutcome!.actions[1].blockIds[0];
  const page = (await f.wiki.get(manual.id))!;
  const slice = parseAutoBlocks(page.body)!.get(first)!;
  const edited = await f.wiki.update(page.id, page.revision, {
    ...page,
    body: page.body.slice(0, slice.start) + '\n手工替换 · 精确保护。\r\n' + page.body.slice(slice.end),
  });
  await assert.rejects(f.service.rollback(two.wikiMaintenanceOutcome!.operationId), {
    code: 'ROLLBACK_CONFLICT',
    status: 409,
  });
  f.plan(() => [
    { ...base, action: 'update', targetWikiId: manual.id, blockId: first, sectionKey: '第一节' },
    { ...create('依赖主题'), changeId: 'dependent', dependsOn: ['a'] },
    { ...base, changeId: 'other', action: 'update', targetWikiId: manual.id, blockId: second, sectionKey: '第二节' },
    { ...create('独立主题'), changeId: 'independent' },
  ]);
  const result = await f.submit('新依据', '第二节增加可核验条件。', industry);
  assert.equal(result.wikiMaintenanceStatus, 'partial');
  assert.deepEqual(
    result.wikiMaintenanceOutcome!.actions.map(({ deferredReason }) => deferredReason),
    ['human_content_protected', 'dependency_deferred', undefined, undefined],
  );
  const again = (await f.wiki.get(manual.id))!;
  assert.equal(parseAutoBlocks(again.body)?.get(first)?.content, parseAutoBlocks(edited.body)?.get(first)?.content);
  assert.ok(parseAutoBlocks(again.body)?.get(second)?.content.includes('第二节增加可核验条件。'));
  assert.ok((await f.wiki.allRecords()).find((row) => row.title === '独立主题'));
  assert.ok(!(await f.wiki.allRecords()).find((row) => row.title === '依赖主题'));
  await f.service.rollback(result.wikiMaintenanceOutcome!.operationId);
  assert.deepEqual(await f.wiki.get(manual.id), edited);
  assert.equal((await f.wiki.allRecords()).length, 1);
});

test('WK03-A08/A10/A11 journal restart, backup pause, single-stage retry and recovery reporting', async (t) => {
  const f = await fixture(t);
  await firstEnable(f.service);
  f.plan(() => [create('先落盘'), { ...create('待续'), changeId: 'b' }]);
  const write = f.wiki[wikiAutoWrite].bind(f.wiki);
  let interrupted = false;
  f.wiki[wikiAutoWrite] = async (...args) => {
    await write(...args);
    if (!interrupted) {
      interrupted = true;
      throw new Error('test interruption after first page and before its ledger/checkpoint');
    }
  };
  const first = await f.submit('事务', '停止点后的本地恢复资料。');
  assert.equal(first.wikiMaintenanceStatus, 'failed');
  const id = first.wikiMaintenanceOutcome!.operationId;
  assert.equal((await f.wiki.allRecords()).length, 1);
  f.wiki[wikiAutoWrite] = write;
  const archive = path.join(f.parent, 'backup.json');
  await exportWorkspace(f.root, archive);
  const target = path.join(f.parent, 'restore');
  await restoreWorkspace(archive, target);
  const restored = await f.open(target);
  const calls = f.calls.length;
  await restored.start();
  assert.equal(f.calls.length, calls);
  assert.equal((await restored.wiki.allRecords()).length, 1);
  assert.equal(
    (await restored.pipeline.status(first.raw.id)).wikiMaintenanceOutcome?.conflictReason,
    'restored_requires_retry',
  );
  assert.equal((await restored.service.policy.read()).mode, 'auto_wiki');
  await restored.pipeline.retry(first.raw.id, 'wiki_maintenance');
  assert.equal((await restored.pipeline.settle(first.raw.id)).wikiMaintenanceStatus, 'ready');
  assert.equal((await restored.wiki.allRecords()).length, 2);
  await f.service.initialize();
  await f.service.initialize();
  assert.equal(f.calls.length, calls);
  assert.deepEqual(
    (await f.service.recent(20)).items.map((outcome) => outcome.operationId),
    [id],
  );
  assert.equal((await f.wiki.allRecords()).length, 2);
  const log = await readFile(path.join(f.root, 'knowledge', 'logs', 'wiki.jsonl'), 'utf8');
  assert.equal(log.trim().split(/\r?\n/u).length, 2);
  const done = await f.service.getOutcome(first.raw.id, id);
  assert.ok(done?.rollbackAvailable);
  const snapshot = await readFile(autoCommitPath(f.root, id), 'utf8');
  assert.equal(JSON.parse(snapshot).authorizationMode, 'auto_approved');
  const brokenBlock = autoBlockPath(f.root, done.targetPages[0].id);
  await writeFile(brokenBlock, '{corrupted');
  assert.ok((await new RecoveryRegistry(f.root).scan()).items.some(({ kind }) => kind === 'wiki-auto-blocks'));
});

test('WK03-A08 action is paused after revocation; restricted and malformed sources cannot reach provider', async (t) => {
  const f = await fixture(t);
  await firstEnable(f.service);
  const update = f.wiki[wikiAutoWrite].bind(f.wiki);
  f.wiki[wikiAutoWrite] = async () => {
    throw new Error('test interruption before first Wiki write');
  };
  const first = await f.submit('撤权', '撤权以前准备计划。');
  assert.equal(first.wikiMaintenanceStatus, 'failed');
  f.wiki[wikiAutoWrite] = update;
  await f.service.policy.update(1, 'note_only', false);
  await f.service.initialize();
  assert.equal((await f.wiki.allRecords()).length, 0);
  assert.equal((await f.service.recent(20, true)).items[0].conflictReason, 'source_or_policy_changed');
  await f.service.policy.update(2, 'auto_wiki', false);
  const calls = f.calls.length;
  const docs = [
    {
      kind: 'meeting',
      meeting_id: randomUUID(),
      import_id: randomUUID(),
      original_sha256: 'a'.repeat(64),
      registered_confidentiality: 'internal',
      processing_policy: 'meeting_local_only',
    },
    { kind: 'broken' },
  ];
  for (const origin of docs) {
    const raw = await f.raws.create({ ...meta, title: '受限', body: '受限正文', tags: [] }, { localOnly: true });
    const get = f.raws.get.bind(f.raws);
    const replacement = { ...raw, origin } as typeof raw;
    const mock = t.mock.method(f.raws, 'get', async (id: string) => (id === raw.id ? replacement : get(id)));
    await assert.rejects(f.pipeline.register(raw.id), { status: 403 });
    mock.mock.restore();
  }
  assert.equal(f.calls.length, calls);
});

test('WK03-A06/A11 trusted HTTP settings, self-authorization denied, and automation storage guards', async (t) => {
  const f = await fixture(t);
  const app = express();
  app.use(express.json());
  registerWikiAutoRoutes(app, f.service);
  app.post('/test/regular-wiki', (req, res, next) => {
    runInAutomationContext(
      { runId: 'fixture', usage: { requests: 0, unknownUsageCount: 0, inputTokens: 0, outputTokens: 0 } },
      () => f.wiki.create(req.body).then((page) => res.json(page), next),
    );
  });
  app.use(
    (
      error: { status: number; code: string },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => res.status(error.status).json({ error: { code: error.code } }),
  );
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const policyUrl = baseUrl + '/api/wiki/auto-maintenance/policy';
  const initial = await (await fetch(policyUrl)).json();
  assert.equal(initial.firstEnableRequired, true);
  assert.equal(initial.policy.revision, 0);
  const headers = { 'Content-Type': 'application/json', 'x-fmcg-wiki-auto-token': initial.writeToken };
  const settings = { mode: 'auto_wiki', revision: 0 };
  const post = (url: string, body: object, headersOverride: Record<string, string> = {}) =>
    fetch(url, {
      method: 'POST',
      headers: { ...headers, ...headersOverride },
      body: JSON.stringify(body),
    });
  assert.equal((await post(policyUrl, settings)).status, 400);
  assert.equal(
    (await post(policyUrl, { ...settings, acknowledge: true }, { Origin: 'http://invalid.test' })).status,
    403,
  );
  assert.equal((await post(policyUrl, settings, { 'x-fmcg-wiki-auto-token': '' })).status, 403);
  assert.equal((await post(policyUrl, { ...settings, authorizationMode: 'auto_approved' })).status, 400);
  assert.equal((await post(policyUrl, { ...settings, acknowledge: true })).status, 200);
  assert.equal((await post(policyUrl, { ...settings, acknowledge: true })).status, 409);
  const result = await f.submit('HTTP 撤回', '写入后从 HTTP 撤回。');
  const { operationId } = result.wikiMaintenanceOutcome!;
  const response = await post(baseUrl + `/api/wiki/auto-maintenance/${operationId}/rollback`, {});
  assert.equal(response.status, 200);
  assert.equal(((await response.json()) as WikiMaintenanceOutcome).status, 'rolled_back');
  const record = {
    title: '自动化绝不能写',
    type: 'concept',
    category: 'channel',
    sources: [],
    tags: [],
    aliases: [],
    knowledge_status: 'ai_organized',
    confidence: 'medium',
    source_level: 'B',
    review_status: 'unreviewed',
    body: '绝不能写入公开入口。',
  };
  assert.equal((await post(baseUrl + '/test/regular-wiki', record)).status, 403);
  const prompts = new PromptStore(f.root, f.wiki);
  await assert.rejects(
    runInAutomationContext(
      {
        runId: 'fixture',
        usage: { requests: 0, unknownUsageCount: 0, inputTokens: 0, outputTokens: 0 },
      },
      () =>
        prompts.create(randomUUID(), {
          name: '禁止写入的提示词',
          category: 'customer',
          scenario: 'fixture',
          body: 'fixture',
          inputRequirements: '',
          outputRequirements: '',
          relatedWikiIds: [],
          examples: '',
          tags: [],
          favorite: false,
        }),
    ),
    { status: 403 },
  );
  assert.deepEqual(await f.wiki.allRecords(), []);
  const work = new WorkItemStore(f.root, f.raws);
  const blueprints = new ProductBlueprintStore(f.root, f.raws, f.wiki, work);
  const weekly = new WeeklyPlanStore(f.root, blueprints, work);
  await runInAutomationContext(
    {
      runId: 'fixture',
      usage: { requests: 0, unknownUsageCount: 0, inputTokens: 0, outputTokens: 0 },
    },
    async () => {
      const forbidden = { code: 'AUTOMATION_FORMAL_WRITE_FORBIDDEN', status: 403 };
      await assert.rejects(blueprints.create({ title: '禁止自动构想' }), forbidden);
      await assert.rejects(blueprints.recordVerificationDecision(randomUUID(), {}), forbidden);
      await assert.rejects(weekly.execute('2026-W52', {}), forbidden);
    },
  );
  for (const directory of ['prompts', 'product-blueprints', 'weekly-plans']) {
    const entries = await readdir(path.join(f.root, directory), { recursive: true, withFileTypes: true }).catch(
      () => [],
    );
    assert.deepEqual(
      entries.filter((entry) => entry.isFile()),
      [],
    );
  }
  assert.deepEqual(await (await fetch(baseUrl + '/api/wiki/auto-maintenance/deferred')).json(), { items: [] });
  assert.equal((await readdir(path.join(f.root, rawPipelineDirectory))).length, 1);
});

test('WK03 product routes use heavy loopback JSON and reject caller-declared authorization', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-wk03-http-'));
  const calls: string[] = [];
  const llm = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const bytes of req) chunks.push(bytes);
    const wire = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const input = JSON.parse(wire.messages.find(({ role }: { role: string }) => role === 'user').content);
    calls.push(input.stage);
    const content =
      input.stage === 'raw_note_segment'
        ? {
            facts: [{ id: 'f', quote: input.text, text: input.text }],
            organizedSections: [],
            inferences: [],
            openQuestions: [],
            candidates: [],
          }
        : { changes: [create('回环经销商')] };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }] }));
  });
  llm.listen(0, '127.0.0.1');
  await once(llm, 'listening');
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(FMCG_LLM_|FMCG_NEWS_|EMBEDDING_|SEARCH_ENGINE$)/iu.test(name)),
  );
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...env,
      FMCG_DATA_DIR: root,
      FMCG_PORT: String(port),
      FMCG_LLM_CONFIG_FILE: path.join(root, 'absent.env'),
      FMCG_LLM_BASE_URL: `http://127.0.0.1:${(llm.address() as AddressInfo).port}/v1`,
      FMCG_LLM_MODEL: 'wk03-local-heavy',
      FMCG_LLM_API_KEY: 'wk03-loopback-only',
      SEARCH_ENGINE: 'sqlite_fts',
    },
  });
  let diagnostics = '';
  child.stdout?.on('data', (chunk) => {
    diagnostics += String(chunk);
  });
  child.stderr?.on('data', (chunk) => {
    diagnostics += String(chunk);
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const get = (url: string) => fetch(baseUrl + url, { signal: AbortSignal.timeout(3000) });
  const post = (url: string, body: object, token?: string) =>
    fetch(baseUrl + url, {
      method: 'POST',
      signal: AbortSignal.timeout(3000),
      headers: { 'Content-Type': 'application/json', ...(token ? { 'x-fmcg-wiki-auto-token': token } : {}) },
      body: JSON.stringify(body),
    });
  try {
    const until = Date.now() + 20_000;
    while (
      !(await get('/api/health').then(
        (res) => res.ok,
        () => false,
      ))
    ) {
      if (child.exitCode !== null || Date.now() > until) assert.fail(diagnostics);
      await delay(50);
    }
    const path = '/api/wiki/auto-maintenance/policy';
    const { writeToken } = await (await get(path)).json();
    assert.equal((await post(path, { mode: 'auto_wiki', revision: 0, acknowledge: true }, writeToken)).status, 200);
    const forged = await post('/api/wiki', { authorizationMode: 'auto_approved' });
    assert.equal(forged.status, 400);
    assert.equal((await forged.json()).error.code, 'AUTO_WIKI_HTTP_FORBIDDEN');
    const imported = await post('/api/raw/import', {
      metadata: { ...meta, title: '回环资料' },
      body: '回环经销商配送门店。',
    });
    assert.equal(imported.status, 201);
    const { raw } = await imported.json();
    let outcome;
    while (Date.now() < until) {
      const response = await (await get(`/api/raw/${raw.id}/pipeline`)).json();
      if (response.wikiMaintenanceOutcome?.status === 'ready') {
        outcome = response.wikiMaintenanceOutcome;
        break;
      }
      await delay(50);
    }
    assert.ok(outcome, diagnostics);
    assert.deepEqual(calls, ['raw_note_segment', 'wiki_maintenance']);
    assert.equal(outcome.targetPages[0].title, '回环经销商');
    assert.equal((await post(path, { mode: 'local_only', revision: 1 }, writeToken)).status, 200);
    const local = await post('/api/raw/import', {
      metadata: { ...meta, title: '本机资料' },
      body: '本机导入不触发整理。',
      localOnly: false,
    });
    assert.equal(local.status, 201);
    const localId = (await local.json()).raw.id;
    assert.equal((await (await get(`/api/raw/${localId}/pipeline`)).json()).noteStatus, 'local_only');
    assert.equal(calls.length, 2);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
    llm.closeAllConnections();
    await new Promise<void>((resolve) => llm.close(() => resolve()));
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});

test('WK03 Round 2 startup never plans queued or running Wiki work without a manifest', async (t) => {
  const f = await fixture(t, true);
  await firstEnable(f.service);
  t.mock.method(f.service, 'maintain', async () => {
    throw Error('interrupted before freezing');
  });
  const rawIds: string[] = [];
  for (const status of ['queued', 'running']) {
    const result = await f.submit(`待重试 ${status}`, `由用户重试 ${status}。`);
    assert.equal(result.noteStatus, 'ready');
    const receipt = path.join(f.root, rawPipelineDirectory, result.raw.id + '.json');
    const state = JSON.parse(await readFile(receipt, 'utf8'));
    assert.equal(state.wiki.status, 'failed');
    await assert.rejects(readFile(autoCommitPath(f.root, state.wiki.operationId)), { code: 'ENOENT' });
    state.wiki.status = status;
    // A lost explicit retry is also suspended until the user retries again.
    state.wiki.explicit = status === 'queued';
    await writeJsonAtomic(receipt, state);
    rawIds.push(result.raw.id);
  }
  await f.stop();
  const restarted = await f.open(f.root);
  const calls = f.calls.length;
  await restarted.start();
  for (const id of rawIds) {
    const status = await restarted.pipeline.settle(id);
    assert.equal(status.noteStatus, 'ready');
    assert.equal(status.wikiMaintenanceStatus, 'failed');
    assert.equal(status.error?.code, 'WIKI_MAINTENANCE_INTERRUPTED');
    assert.ok(status.availableActions.includes('retry_wiki_maintenance'));
  }
  assert.equal(f.calls.length, calls);
  assert.deepEqual(await restarted.wiki.allRecords(), []);
  for (const id of rawIds) {
    await restarted.pipeline.retry(id, 'wiki_maintenance');
    assert.equal((await restarted.pipeline.settle(id)).wikiMaintenanceStatus, 'ready');
  }
  assert.deepEqual(f.calls.slice(calls), ['wiki_maintenance', 'wiki_maintenance']);
  assert.equal((await restarted.wiki.allRecords()).length, 2);
});

test('WK03 Round 2 commit rechecks disk after each page and preserves an external edit', async (t) => {
  const f = await fixture(t);
  await firstEnable(f.service);
  f.plan(() => [create('提交目标甲'), { ...create('提交目标乙'), changeId: 'b' }]);
  const seed = await f.submit('提交基线', '行业通用操作。', industry);
  const [first, second] = seed.wikiMaintenanceOutcome!.targetPages;
  f.plan(() => [
    { ...base, action: 'update', targetWikiId: first.id, organized: '先维护甲' },
    { ...base, changeId: 'b', action: 'update', targetWikiId: second.id, organized: '随后维护乙' },
    { ...create('后续页面'), changeId: 'c' },
  ]);
  const write = f.wiki[wikiAutoWrite].bind(f.wiki);
  const file = path.join(f.root, 'knowledge', 'wiki', second.id + '.md');
  const manual = (await readFile(file, 'utf8')) + '\r\n人工中途改了第二页。\r\n';
  t.mock.method(f.wiki, wikiAutoWrite, async (...args: Parameters<typeof write>) => {
    if (args[0] === second.id) await writeFile(file, manual);
    return write(...args);
  });
  const result = await f.submit('逐页提交', '行业通用补充。', industry);
  assert.equal(await readFile(file, 'utf8'), manual);
  assert.equal((await f.wiki.get(first.id))?.revision, 2);
  assert.equal((await f.wiki.allRecords()).length, 2);
  assert.equal(result.wikiMaintenanceStatus, 'partial');
  assert.equal(result.wikiMaintenanceOutcome?.conflictReason, 'AUTO_WIKI_TARGET_CONFLICT');
  const journal = JSON.parse(
    await readFile(autoCommitPath(f.root, result.wikiMaintenanceOutcome!.operationId), 'utf8'),
  );
  assert.deepEqual(
    journal.phases.map(({ phase }: { phase: string }) => phase),
    ['applied', 'prepared', 'prepared'],
  );
  assert.equal(journal.pausedReason, 'AUTO_WIKI_TARGET_CONFLICT');
  assert.equal(journal.completedAt, null);
});

test('WK03 Round 2 rollback rechecks each page and records a resumable conflict after moving one page', async (t) => {
  const f = await fixture(t);
  await firstEnable(f.service);
  f.plan(() => [create('撤回目标甲'), { ...create('撤回目标乙'), changeId: 'b' }]);
  const result = await f.submit('逐页撤回', '两页依次撤回。');
  const {
    operationId,
    targetPages: [first, second],
  } = result.wikiMaintenanceOutcome!;
  const file = path.join(f.root, 'knowledge', 'wiki', first.id + '.md');
  const original = await readFile(file, 'utf8');
  const manual = original + '\r\n撤回期间的人工正文。\r\n';
  const write = f.wiki[wikiAutoWrite].bind(f.wiki);
  f.wiki[wikiAutoWrite] = async (...args) => {
    if (args[0] === first.id) await writeFile(file, manual);
    return write(...args);
  };
  await assert.rejects(f.service.rollback(operationId), {
    code: 'ROLLBACK_CONFLICT',
    status: 409,
    details: { pages: [{ id: first.id, title: first.title }] },
  });
  assert.equal(await readFile(file, 'utf8'), manual);
  assert.equal(await f.wiki.get(second.id), undefined);
  await readFile(path.join(f.root, 'knowledge', 'recycle', 'wiki', second.id + '.md'));
  const journal = JSON.parse(await readFile(autoCommitPath(f.root, operationId), 'utf8'));
  assert.ok(journal.rollbackStartedAt);
  assert.equal(journal.rolledBackAt, null);
  assert.equal(journal.pausedReason, 'ROLLBACK_CONFLICT');
  assert.deepEqual(journal.rollbackConflicts, [first.id]);
  assert.deepEqual(
    journal.phases.map(({ phase }: { phase: string }) => phase),
    ['applied', 'reverted'],
  );
  f.wiki[wikiAutoWrite] = write;
  await assert.rejects(f.service.rollback(operationId), { code: 'ROLLBACK_CONFLICT' });
  await writeFile(file, original);
  assert.equal((await f.service.rollback(operationId)).status, 'rolled_back');
  assert.deepEqual(await f.wiki.allRecords(), []);
});

test('WK03 Round 2 unclassified clients with omitted labels receive separate blocks', async (t) => {
  const f = await fixture(t);
  await firstEnable(f.service);
  f.plan(() => [{ ...create('起订规则'), organized: '起订 4 件。' }]);
  const first = await f.submit('首批订货', '客户 A 起订 4 件。');
  const id = first.wikiMaintenanceOutcome!.targetPages[0].id;
  const original = (await f.wiki.get(id))!.body;
  f.plan(() => [{ ...base, action: 'update', targetWikiId: id, organized: '起订 6 件。' }]);
  const next = await f.submit('次批订货', '客户 B 起订 6 件。');
  assert.equal(next.wikiMaintenanceStatus, 'ready');
  const result = (await f.wiki.get(id))!.body;
  assert.ok(result.startsWith(original));
  const [clientA, clientB] = [...parseAutoBlocks(result)!.values()].map(({ content }) => content);
  assert.match(clientA, /适用范围：客户 A[\s\S]+起订 4 件/u);
  assert.doesNotMatch(clientA, /起订 6 件/);
  assert.match(clientB, /适用范围：客户 B[\s\S]+起订 6 件/u);
  assert.doesNotMatch(clientB, /起订 4 件/);
  f.plan(() => [{ ...base, action: 'update', targetWikiId: id, sectionKey: '一般条件', organized: '需订货 10 件。' }]);
  await f.submit('规则补充', '起订规则要求订货 10 件。');
  const scoped = (await f.wiki.get(id))!.body;
  const ambiguous = await f.submit('规则调整', '起订规则要求订货 20 件。');
  assert.equal(ambiguous.wikiMaintenanceOutcome?.conflictReason, 'scope_or_definition_uncertain');
  assert.equal((await f.wiki.get(id))!.body, scoped);
});

test('WK03 Round 3 Chinese quantities defer in an unclassified block unless explicitly marked as a conflict', async (t) => {
  const f = await fixture(t);
  await firstEnable(f.service);
  f.plan(() => [{ ...create('起订规则'), organized: '起订四件。' }]);
  const first = await f.submit('原始规则', '起订规则要求订货四件。');
  const id = first.wikiMaintenanceOutcome!.targetPages[0].id;
  const original = await f.wiki.get(id);
  f.plan(() => [{ ...base, action: 'update', targetWikiId: id, organized: '起订六件。' }]);
  const next = await f.submit('补充规则', '起订规则要求订货六件。');
  assert.equal(next.wikiMaintenanceStatus, 'deferred');
  assert.equal(next.wikiMaintenanceOutcome?.conflictReason, 'scope_or_definition_uncertain');
  assert.deepEqual(await f.wiki.get(id), original);
  f.plan(() => [{ ...base, action: 'update', targetWikiId: id, organized: '起订六件。', conflict: true }]);
  await f.pipeline.retry(next.raw.id, 'wiki_maintenance');
  assert.equal((await f.pipeline.settle(next.raw.id)).wikiMaintenanceStatus, 'ready');
  const updated = (await f.wiki.get(id))!;
  assert.equal(parseAutoBlocks(updated.body)?.size, 1);
  assert.match(updated.body, /存在冲突 · 待确认/u);
  for (const text of ['起订四件。', '起订六件。', first.raw.body, next.raw.body])
    assert.ok(updated.body.includes(text));
});

test('WK03 Round 3 identical bodies dedupe only within the same unambiguous effective scope', async (t) => {
  const f = await fixture(t);
  await firstEnable(f.service);
  const body = '起订规则为四件。';
  f.plan(() => [create('起订规则')]);
  const a = await f.submit('客户 A', body);
  const id = a.wikiMaintenanceOutcome!.targetPages[0].id;
  f.plan(() => [{ ...base, action: 'update', targetWikiId: id }]);
  const b = await f.submit('客户 B', body);
  assert.equal(b.wikiMaintenanceOutcome?.action, 'update');
  const separated = (await f.wiki.get(id))!;
  assert.deepEqual(separated.sources, [a.raw.id, b.raw.id]);
  assert.equal(separated.revision, 2);
  const blocks = [...parseAutoBlocks(separated.body)!.values()];
  assert.equal(blocks.length, 2);
  assert.match(blocks[0].content, /适用范围：客户 A/u);
  assert.match(blocks[1].content, /适用范围：客户 B/u);
  const repeat = await f.submit('客户 A', body);
  assert.equal(repeat.wikiMaintenanceOutcome?.action, 'noop');
  assert.deepEqual(await f.wiki.get(id), separated);
  const ambiguous = await f.submit('客户 A 与 客户 B', body);
  assert.equal(ambiguous.wikiMaintenanceOutcome?.action, 'deferred');
  assert.equal(ambiguous.wikiMaintenanceOutcome?.conflictReason, 'scope_or_definition_uncertain');
  assert.deepEqual(await f.wiki.get(id), separated);
});

test('WK03 Round 4 parses Chinese, numbered and delimiter-separated entity names', async (t) => {
  const f = await fixture(t);
  await firstEnable(f.service);
  const body = '便利店起订规则为四件。';
  f.plan(() => [create('起订规则')]);
  const first = await f.submit('客户甲', body);
  const id = first.wikiMaintenanceOutcome!.targetPages[0].id;
  f.plan(() => [{ ...base, action: 'update', targetWikiId: id }]);
  const cases = [
    ['客户乙', '客户 乙'],
    ['客户 1号', '客户 1'],
    ['客户一', '客户 一'],
    ['第2客户', '客户 2'],
    ['3号客户', '客户 3'],
    ['A客户', '客户 A'],
    ['丙客户', '客户 丙'],
    ['客户：永辉', '客户 永辉'],
    ['客户-美宜佳', '客户 美宜佳'],
    ['项目：华东试点', '项目 华东试点'],
  ];
  const sourceIds = [first.raw.id];
  for (const [title, label] of cases) {
    const result = await f.submit(title, body);
    assert.equal(result.wikiMaintenanceOutcome?.action, 'update', title);
    sourceIds.push(result.raw.id);
    assert.ok((await f.wiki.get(id))!.body.includes(`适用范围：${label}\n`), title);
  }
  const separated = (await f.wiki.get(id))!;
  assert.deepEqual(separated.sources, sourceIds);
  assert.equal(parseAutoBlocks(separated.body)?.size, sourceIds.length);
  assert.equal((await f.submit('客户甲', body)).wikiMaintenanceOutcome?.action, 'noop');
  assert.deepEqual(await f.wiki.get(id), separated);
});

test('WK03 Round 4 same text with unresolved entity names requires identical metadata for noop', async (t) => {
  const f = await fixture(t);
  await firstEnable(f.service);
  const body = '便利店起订规则为四件。';
  f.plan(() => [create('起订规则')]);
  const first = await f.submit('华东重点客户', body);
  const id = first.wikiMaintenanceOutcome!.targetPages[0].id;
  const seed = await f.wiki.get(id);
  f.plan(() => [{ ...base, action: 'update', targetWikiId: id }]);
  const next = await f.submit('华南重点客户', body);
  assert.equal(next.wikiMaintenanceOutcome?.conflictReason, 'scope_or_definition_uncertain');
  assert.equal(
    (await f.submit('规则资料', body)).wikiMaintenanceOutcome?.conflictReason,
    'scope_or_definition_uncertain',
  );
  assert.equal((await f.submit('华东重点客户', body)).wikiMaintenanceOutcome?.action, 'noop');
  assert.deepEqual(await f.wiki.get(id), seed);
});

test('WK03 Round 4 a shared channel label supplements each customer identity', async (t) => {
  const f = await fixture(t);
  await firstEnable(f.service);
  const body = '便利店起订规则为四件。';
  f.plan(() => [{ ...create('起订规则'), scopeLabel: '便利店', organized: '起订四件。' }]);
  const a = await f.submit('客户 A', body);
  const id = a.wikiMaintenanceOutcome!.targetPages[0].id;
  f.plan(() => [{ ...base, action: 'update', targetWikiId: id, scopeLabel: '便利店', organized: '起订四件。' }]);
  const b = await f.submit('客户 B', body);
  const equal = (await f.wiki.get(id))!;
  assert.deepEqual(equal.sources, [a.raw.id, b.raw.id]);
  assert.equal(parseAutoBlocks(equal.body)?.size, 2);
  assert.match(equal.body, /适用范围：客户 A · 便利店/u);
  assert.match(equal.body, /适用范围：客户 B · 便利店/u);
  for (const scopeLabel of ['便利店', undefined]) {
    f.plan(() => [{ ...base, action: 'update', targetWikiId: id, scopeLabel }]);
    assert.equal((await f.submit('客户 A', body)).wikiMaintenanceOutcome?.action, 'noop');
    assert.deepEqual(await f.wiki.get(id), equal);
  }
  f.plan(() => [{ ...base, action: 'update', targetWikiId: id, scopeLabel: '便利店', organized: '起订六件。' }]);
  const update = await f.submit('客户 B', '便利店起订规则为六件。');
  assert.equal(update.wikiMaintenanceStatus, 'ready');
  const updated = (await f.wiki.get(id))!;
  assert.deepEqual(updated.sources, [a.raw.id, b.raw.id, update.raw.id]);
  const [aBlock, bBlock] = [...parseAutoBlocks(updated.body)!.values()];
  assert.match(aBlock.content, /客户 A[\s\S]+起订四件/u);
  assert.doesNotMatch(aBlock.content, /六件/u);
  assert.match(bBlock.content, /客户 B[\s\S]+起订六件/u);
  f.plan(() => [{ ...base, action: 'update', targetWikiId: id, scopeLabel: '客户 A' }]);
  const conflict = await f.submit('客户 B', '便利店起订规则再次确认为六件。');
  assert.equal(conflict.wikiMaintenanceOutcome?.conflictReason, 'scope_or_definition_uncertain');
  assert.deepEqual(await f.wiki.get(id), updated);
});

test('WK03 Round 4 a channel-only label cannot bypass quantity safeguards', async (t) => {
  const f = await fixture(t);
  await firstEnable(f.service);
  f.plan(() => [{ ...create('起订规则'), scopeLabel: '便利店', organized: '起订四件。' }]);
  const first = await f.submit('订货规则原稿', '便利店起订规则为四件。');
  const id = first.wikiMaintenanceOutcome!.targetPages[0].id;
  const original = await f.wiki.get(id);
  f.plan(() => [{ ...base, action: 'update', targetWikiId: id, scopeLabel: '便利店', organized: '起订六件。' }]);
  const result = await f.submit('订货规则增量', '便利店起订规则为六件。');
  assert.equal(result.wikiMaintenanceOutcome?.conflictReason, 'scope_or_definition_uncertain');
  assert.deepEqual(await f.wiki.get(id), original);
});

test('WK03 Round 4 a channel block preserves an older source with unresolved entity identity', async (t) => {
  const f = await fixture(t);
  await firstEnable(f.service);
  f.plan(() => [{ ...create('配送规则'), scopeLabel: '便利店' }]);
  const first = await f.submit('华东重点品牌', '便利店配送规则包含门店签收。');
  const id = first.wikiMaintenanceOutcome!.targetPages[0].id;
  const original = await f.wiki.get(id);
  f.plan(() => [{ ...base, action: 'update', targetWikiId: id, scopeLabel: '便利店' }]);
  const result = await f.submit('配送说明', '便利店配送规则要求检查破损。');
  assert.equal(result.wikiMaintenanceOutcome?.conflictReason, 'scope_or_definition_uncertain');
  assert.deepEqual(await f.wiki.get(id), original);
});

for (const quantity of ['四', '六']) {
  test(`WK03 Round 5 a resolved brand cannot hide unfinished customer identity (${quantity}件)`, async (t) => {
    const f = await fixture(t);
    await firstEnable(f.service);
    const originalBody = '品牌 A 便利店起订规则为四件。';
    f.plan(() => [{ ...create('起订规则'), scopeLabel: '便利店', organized: '起订四件。' }]);
    const first = await f.submit('华东重点客户', originalBody);
    const id = first.wikiMaintenanceOutcome!.targetPages[0].id;
    const original = (await f.wiki.get(id))!;
    f.plan(() => [
      { ...base, action: 'update', targetWikiId: id, scopeLabel: '便利店', organized: `起订${quantity}件。` },
    ]);
    const other = await f.submit('华南重点客户', `品牌 A 便利店起订规则为${quantity}件。`);
    assert.equal(other.wikiMaintenanceOutcome?.action, 'deferred');
    assert.equal(other.wikiMaintenanceOutcome?.conflictReason, 'scope_or_definition_uncertain');
    const protectedPage = (await f.wiki.get(id))!;
    assert.equal(protectedPage.revision, 1);
    assert.deepEqual(protectedPage.sources, [first.raw.id]);
    assert.match(protectedPage.body, /起订四件/u);
    assert.doesNotMatch(protectedPage.body, /适用范围：品牌 A/u);
    assert.deepEqual(protectedPage, original);
    const repeat = await f.submit('华东重点客户', originalBody);
    assert.equal(repeat.wikiMaintenanceOutcome?.action, 'noop');
    assert.deepEqual(await f.wiki.get(id), original);
  });
}

test('WK03 Round 5 unresolved metadata survives a same-category match while a body reference still merges', async (t) => {
  const f = await fixture(t);
  await firstEnable(f.service);
  const body = '客户 A 的便利店配送规则包含门店签收。该客户要求核对单据。';
  f.plan(() => [{ ...create('配送规则'), scopeLabel: '便利店' }]);
  const first = await f.submit('客户 A', body);
  const id = first.wikiMaintenanceOutcome!.targetPages[0].id;
  const original = (await f.wiki.get(id))!;
  f.plan(() => [{ ...base, action: 'update', targetWikiId: id, scopeLabel: '便利店' }]);
  const unresolved = await f.submit('客户 A 与 重点客户', body);
  assert.equal(unresolved.wikiMaintenanceOutcome?.conflictReason, 'scope_or_definition_uncertain');
  assert.deepEqual(await f.wiki.get(id), original);
  const same = await f.submit('客户 A', '该客户的便利店配送规则补充了破损核对。');
  assert.equal(same.wikiMaintenanceOutcome?.action, 'update');
  const updated = (await f.wiki.get(id))!;
  assert.deepEqual(updated.sources, [first.raw.id, same.raw.id]);
  assert.equal(parseAutoBlocks(updated.body)?.size, 1);
  assert.match(updated.body, /适用范围：客户 A · 便利店/u);
});

test('WK03 Round 2 same metric section cannot overwrite declared denominator or erase declared fields', async (t) => {
  const f = await fixture(t);
  await firstEnable(f.service);
  f.plan(() => [
    {
      ...create('动销率指标'),
      type: 'metric',
      category: 'metric',
      sectionKey: '动销率',
      metricFields: { 分母: '门店总数', 统计周期: '月度' },
    },
  ]);
  const first = await f.submit('门店样本', '月度口径的分母是门店总数。');
  const id = first.wikiMaintenanceOutcome!.targetPages[0].id;
  const previous = await f.wiki.get(id);
  f.plan(() => [
    { ...base, action: 'update', targetWikiId: id, sectionKey: '动销率', metricFields: { 分母: 'SKU 总数' } },
  ]);
  const result = await f.submit('SKU 样本', '分母是 SKU 总数。');
  assert.equal(result.wikiMaintenanceOutcome?.conflictReason, 'scope_or_definition_uncertain');
  assert.deepEqual(await f.wiki.get(id), previous);
  assert.equal(result.wikiMaintenanceOutcome?.actions[0].evidence[0].quote, '分母是 SKU 总数。');
  f.plan(() => [
    { ...base, action: 'update', targetWikiId: id, sectionKey: '动销率', metricFields: { 分子: '动销门店数' } },
  ]);
  assert.equal((await f.submit('兼容补充', '分子是动销门店数。')).wikiMaintenanceStatus, 'ready');
  const updated = (await f.wiki.get(id))!.body;
  assert.match(updated, /分母：门店总数/);
  assert.match(updated, /统计周期：月度/);
  assert.match(updated, /分子：动销门店数/);
});

test('WK03 Round 2 same-block update retains valid links and backlinks when relatedWikiIds is omitted', async (t) => {
  const f = await fixture(t);
  await firstEnable(f.service);
  const distributor = await f.submit('经销商', '经销商负责分销。', industry);
  const merchant = distributor.wikiMaintenanceOutcome!.targetPages[0];
  const obsolete = await f.submit('失效主题', '稍后删除。', industry);
  const vanished = obsolete.wikiMaintenanceOutcome!.targetPages[0];
  f.plan(() => [{ ...create('配送'), relatedWikiIds: [merchant.id, vanished.id] }]);
  const route = await f.submit('配送规则', '配送由门店接货。', industry);
  const id = route.wikiMaintenanceOutcome!.targetPages[0].id;
  const created = (await f.wiki.get(id))!;
  assert.match(created.body, /\[\[经销商\]\]/u);
  assert.match(created.body, /\[\[失效主题\]\]/u);
  await f.wiki.delete(vanished.id, vanished.revision);
  const blockId = route.wikiMaintenanceOutcome!.actions[0].blockIds[0];
  f.plan(() => [{ ...base, action: 'update', targetWikiId: id, blockId, organized: '补充配送规则。' }]);
  assert.equal((await f.submit('配送增量', '配送签收后核对破损。', industry)).wikiMaintenanceStatus, 'ready');
  const updated = (await f.wiki.get(id))!;
  assert.match(updated.body, /\[\[经销商\]\]/u);
  assert.doesNotMatch(updated.body, /\[\[失效主题\]\]/u);
  assert.deepEqual(
    (await f.wiki.links(id)).map(({ status, text }) => [status, text]),
    [['found', '经销商']],
  );
  assert.deepEqual(
    (await f.wiki.backlinks((await f.wiki.get(merchant.id))!)).map(({ id }) => id),
    [updated.id],
  );
});
