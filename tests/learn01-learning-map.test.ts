import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { RawStore, type RawMeetingOrigin } from '../services/raw/store.ts';
import { WorkspaceMetadata } from '../services/search/metadata.ts';
import { WikiSearchIndexer } from '../services/search/indexer.ts';
import { RecoveryRegistry } from '../services/storage/recovery.ts';
import {
  buildLearningMapView,
  isLearningProgressRecord,
  LEARNING_MAP_MAX_LEARNED,
  LearningMapStore,
  matchLearningStep,
  type LearningMapView,
  type LearningProgressRecord,
} from '../services/wiki/learning-map.ts';
import { WikiStore, type WikiCatalogEntry, type WikiRecord } from '../services/wiki/store.ts';
import { MeetingStore } from '../services/meeting/store.ts';
import { PromptStore } from '../services/prompt/store.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { WorkItemStore } from '../services/work-items/store.ts';
import { workspaceVisibility } from '../services/workspace/visibility.ts';
import { withoutInheritedEmbeddings } from './support/isolated-embedding-env.mjs';
import { assertWikiSourcesAllowed } from '../services/wiki/source-lineage.ts';
import { meetingProjection } from '../services/search/meeting-metadata.ts';
import { SerialQueue } from '../services/storage/files.ts';
import yaml from 'js-yaml';

const rulesDir = path.resolve('rules');

const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

async function tempRoot(t: TestContext, prefix = 'aipm-learn01-') {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

function makeWikiRecord(overrides: Partial<WikiRecord> & { title: string; id?: string }): WikiRecord {
  return {
    id: overrides.id ?? randomUUID(),
    title: overrides.title,
    type: overrides.type ?? 'concept',
    domain: 'fmcg',
    category: overrides.category ?? 'industry_basics',
    created: overrides.created ?? '2026-12-01T00:00:00.000Z',
    updated: overrides.updated ?? '2026-12-10T00:00:00.000Z',
    sources: overrides.sources ?? [],
    tags: overrides.tags ?? [],
    knowledge_status: overrides.knowledge_status ?? 'needs_verification',
    confidence: overrides.confidence ?? 'low',
    source_level: overrides.source_level ?? 'D',
    review_status: overrides.review_status ?? 'reviewed',
    aliases: overrides.aliases ?? [],
    revision: overrides.revision ?? 1,
    body: overrides.body ?? '## 定义\n\n测试正文哨兵-BODY',
    isDemo: overrides.isDemo,
    answerDerivations: overrides.answerDerivations,
  };
}

function emptyProgress(revision = 0): LearningProgressRecord {
  return {
    format: 'fmcg-learning-map',
    version: 1,
    revision,
    updatedAt: '2026-12-20T00:00:00.000Z',
    learnedWikiIds: [],
    lastRead: null,
  };
}

function makeOrigin(): RawMeetingOrigin {
  return {
    kind: 'meeting',
    meeting_id: randomUUID(),
    import_id: randomUUID(),
    original_sha256: 'a'.repeat(64),
    registered_confidentiality: 'Restricted',
    processing_policy: 'meeting_local_only',
  };
}

async function snapshotWikiDir(root: string): Promise<Record<string, string>> {
  const dir = path.join(root, 'knowledge', 'wiki');
  const names = (await readdir(dir).catch(() => [])).filter((name) => name.endsWith('.md')).sort();
  const map: Record<string, string> = {};
  for (const name of names) map[name] = sha(await readFile(path.join(dir, name)));
  return map;
}

async function startServer(
  dataDir: string,
  extraEnv: Record<string, string> = {},
): Promise<{ origin: string; stop: () => Promise<void> }> {
  const env = withoutInheritedEmbeddings({
    ...process.env,
    FMCG_DATA_DIR: dataDir,
    FMCG_LLM_CONFIG_FILE: path.join(dataDir, 'absent.env'),
    FMCG_PORT: '0',
    ...extraEnv,
  });
  for (const key of Object.keys(env)) {
    if (/^(FMCG_LLM_|EMBEDDING_)/.test(key) && key !== 'FMCG_LLM_CONFIG_FILE') delete env[key];
  }
  const child = fork('server/index.ts', [], {
    silent: true,
    windowsHide: true,
    env,
    execArgv: ['--import', 'tsx', '--import', new URL('../scripts/core02-edge-port.mjs', import.meta.url).href],
  });
  child.stdout?.resume();
  const stderr: Buffer[] = [];
  child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk));
  const exited = once(child, 'exit');
  const [ready] = await Promise.race([
    once(child, 'message', { signal: AbortSignal.timeout(45_000) }),
    exited.then(() => {
      throw new Error(`Server exited early: ${Buffer.concat(stderr).toString('utf8')}`);
    }),
  ]);
  const origin = `http://127.0.0.1:${(ready as { port: number }).port}`;
  return {
    origin,
    stop: async () => {
      if (child.exitCode === null) {
        child.kill();
        await exited;
      }
      child.stdout?.destroy();
      child.stderr?.destroy();
    },
  };
}

async function getWriteToken(origin: string): Promise<string> {
  const res = await fetch(`${origin}/api/weekly-plans/session`);
  assert.equal(res.status, 200);
  const data = (await res.json()) as { writeToken: string };
  return data.writeToken;
}

test('LEARN01 L1-01 single-ownership matching, priority ordering, word boundaries, gap handling and 7-field whitelist', () => {
  const pChannel = makeWikiRecord({ title: 'KA 渠道结构', category: 'channel', updated: '2026-12-10T00:00:00.000Z' });
  const pStore = makeWikiRecord({
    title: '标准门店陈列流程',
    category: 'store',
    type: 'business_process',
    updated: '2026-12-11T00:00:00.000Z',
  });
  const pMetricStockoutRate = makeWikiRecord({
    title: '缺货率',
    type: 'metric',
    category: 'metric',
    updated: '2026-12-15T00:00:00.000Z',
  });
  const pMetricSellout = makeWikiRecord({
    title: '动销率（门店口径）',
    type: 'metric',
    category: 'metric',
    updated: '2026-12-09T00:00:00.000Z',
  });
  const pMetricEnSellthrough = makeWikiRecord({
    title: 'SKU Sellthrough',
    type: 'metric',
    category: 'metric',
    updated: '2026-12-08T00:00:00.000Z',
  });
  const pCaseStoreStockout = makeWikiRecord({
    title: '某连锁门店缺货复盘',
    category: 'store',
    type: 'concept',
    updated: '2026-12-12T00:00:00.000Z',
  });
  const pCaseOos = makeWikiRecord({
    title: 'Holiday OOS review',
    category: 'other',
    type: 'concept',
    updated: '2026-12-07T00:00:00.000Z',
  });
  const pCaseStockOut = makeWikiRecord({
    title: 'Weekend stock-out incident',
    category: 'other',
    type: 'concept',
    updated: '2026-12-06T00:00:00.000Z',
  });
  const pCaseOutOfStock = makeWikiRecord({
    title: 'Promo out of stock analysis',
    category: 'other',
    type: 'concept',
    updated: '2026-12-05T00:00:00.000Z',
  });
  const pCaseTaggedMetric = makeWikiRecord({
    title: '极端缺货复盘指标页',
    type: 'metric',
    category: 'metric',
    tags: ['  缺货案例  '],
    updated: '2026-12-04T00:00:00.000Z',
  });
  const pNonMatchChoose = makeWikiRecord({ title: 'How to choose store boost', category: 'other', type: 'concept' });
  const pStoreNonMatchBoost = makeWikiRecord({ title: 'Store boost checklist', category: 'store', type: 'concept' });

  assert.equal(matchLearningStep(pMetricStockoutRate), 'sellthrough-metric');
  assert.equal(matchLearningStep(pCaseStoreStockout), 'stockout-case');
  assert.equal(matchLearningStep(pCaseOos), 'stockout-case');
  assert.equal(matchLearningStep(pCaseStockOut), 'stockout-case');
  assert.equal(matchLearningStep(pCaseOutOfStock), 'stockout-case');
  assert.equal(matchLearningStep(pCaseTaggedMetric), 'stockout-case');
  assert.equal(matchLearningStep(pNonMatchChoose), null);
  assert.equal(matchLearningStep(pStoreNonMatchBoost), 'store');

  const catalog: WikiCatalogEntry[] = [
    pChannel,
    pStore,
    pMetricStockoutRate,
    pMetricSellout,
    pMetricEnSellthrough,
    pCaseStoreStockout,
    pCaseOos,
    pCaseStockOut,
    pCaseOutOfStock,
    pCaseTaggedMetric,
    pNonMatchChoose,
    pStoreNonMatchBoost,
  ].map((page) => ({ page, fileName: `${page.id}.md` }));

  const view = buildLearningMapView(catalog, emptyProgress());
  const byId = new Map(view.steps.map((s) => [s.id, s]));

  // Single ownership: pCaseStoreStockout in step 4, NOT step 2
  assert.ok(byId.get('stockout-case')!.items.some((i) => i.id === pCaseStoreStockout.id));
  assert.ok(!byId.get('store')!.items.some((i) => i.id === pCaseStoreStockout.id));

  // Step 3 priority: sellthrough/动销 metrics placed before 缺货率 even though 缺货率 is newer
  const metricIds = byId.get('sellthrough-metric')!.items.map((i) => i.id);
  assert.deepEqual(metricIds, [pMetricSellout.id, pMetricEnSellthrough.id, pMetricStockoutRate.id]);

  // Strict 7-field whitelist projection (no body/sources/aliases/tags leakage)
  for (const step of view.steps) {
    for (const item of step.items) {
      assert.deepEqual(Object.keys(item).sort(), ['category', 'id', 'isDemo', 'learned', 'title', 'type', 'updated']);
      assert.ok(!JSON.stringify(item).includes('测试正文哨兵-BODY'));
    }
  }

  // Gap step returns items=[], hasGap=true, completed=false and is excluded from completedSteps
  const gapView = buildLearningMapView([{ page: pChannel, fileName: `${pChannel.id}.md` }], {
    ...emptyProgress(1),
    learnedWikiIds: [pChannel.id],
  });
  assert.equal(gapView.summary.completedSteps, 1);
  assert.equal(gapView.summary.totalSteps, 4);
  assert.equal(gapView.steps[1]!.hasGap, true);
  assert.equal(gapView.steps[1]!.completed, false);
  assert.deepEqual(gapView.steps[1]!.items, []);
  assert.equal(gapView.stockoutTarget, null);
});

test('LEARN01 L1-01 isLearningProgressRecord strict validation & RecoveryRegistry wrong filename', async (t) => {
  const root = await tempRoot(t);
  const validId = randomUUID();
  const valid: LearningProgressRecord = {
    format: 'fmcg-learning-map',
    version: 1,
    revision: 0,
    updatedAt: '2026-12-20T00:00:00.000Z',
    learnedWikiIds: [validId],
    lastRead: { stepId: 'channel', wikiId: validId, updatedAt: '2026-12-20T00:00:00.000Z' },
  };
  assert.equal(isLearningProgressRecord(valid), true);
  assert.equal(isLearningProgressRecord({ ...valid, extra: true }), false);
  assert.equal(isLearningProgressRecord({ ...valid, format: 'wrong' }), false);
  assert.equal(isLearningProgressRecord({ ...valid, version: 2 }), false);
  assert.equal(isLearningProgressRecord({ ...valid, revision: -1 }), false);
  assert.equal(isLearningProgressRecord({ ...valid, updatedAt: '2026-02-31T00:00:00.000Z' }), false);
  assert.equal(isLearningProgressRecord({ ...valid, learnedWikiIds: [validId, validId] }), false);
  assert.equal(isLearningProgressRecord({ ...valid, learnedWikiIds: ['not-a-uuid'] }), false);
  assert.equal(
    isLearningProgressRecord({
      ...valid,
      learnedWikiIds: Array.from({ length: LEARNING_MAP_MAX_LEARNED + 1 }, () => randomUUID()),
    }),
    false,
  );
  assert.equal(isLearningProgressRecord({ ...valid, lastRead: { ...valid.lastRead!, extra: 1 } }), false);
  assert.equal(isLearningProgressRecord({ ...valid, lastRead: { ...valid.lastRead!, stepId: 'invalid' } }), false);

  const dir = path.join(root, 'state', 'learning-map');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'other.json'), JSON.stringify(valid), 'utf8');
  const registry = new RecoveryRegistry(root);
  const scan = await registry.scan();
  assert.ok(scan.items.some((item) => item.kind === 'learning-map' && item.reason === 'shape'));
});

test('LEARN01 L1-02 HTTP lifecycle, security boundaries, compound negative, 5000/5001 limit, Wiki SHA-256 unchanged, corrupt file protection', async (t) => {
  const root = await tempRoot(t);
  const metadata = new WorkspaceMetadata(root, () => undefined);
  const raws = new RawStore(root, undefined, metadata);
  const wikis = new WikiStore(root, raws, rulesDir);
  await raws.initialize();
  await wikis.initialize();
  const channelPage = await wikis.create({
    title: '快消渠道层级',
    type: 'concept',
    category: 'channel',
    sources: [],
    tags: [],
    aliases: [],
    knowledge_status: 'needs_verification',
    confidence: 'low',
    source_level: 'D',
    review_status: 'reviewed',
    body: '## 定义\n\n渠道正文。',
  });
  const metricPage = await wikis.create({
    title: '动销率',
    type: 'metric',
    category: 'metric',
    sources: [],
    tags: [],
    aliases: [],
    knowledge_status: 'needs_verification',
    confidence: 'low',
    source_level: 'D',
    review_status: 'reviewed',
    body: '## 定义\n\n动销率定义。',
  });
  const casePage = await wikis.create({
    title: 'KA门店缺货案例复盘',
    type: 'concept',
    category: 'store',
    sources: [],
    tags: ['缺货案例'],
    aliases: [],
    knowledge_status: 'needs_verification',
    confidence: 'low',
    source_level: 'D',
    review_status: 'reviewed',
    body: '## 定义\n\n缺货案例正文。',
  });
  const outsidePage = await wikis.create({
    title: '行业基础总览',
    type: 'concept',
    category: 'industry_basics',
    sources: [],
    tags: [],
    aliases: [],
    knowledge_status: 'needs_verification',
    confidence: 'low',
    source_level: 'D',
    review_status: 'reviewed',
    body: '## 定义\n\n非路径页面。',
  });
  const wikiHashesBefore = await snapshotWikiDir(root);
  const progressFile = path.join(root, 'state', 'learning-map', 'progress.json');

  let srv = await startServer(root);
  try {
    const token = await getWriteToken(srv.origin);
    const putHeaders = { 'Content-Type': 'application/json', 'X-FMCG-Weekly-Plan-Token': token };

    // Security boundaries + Cache-Control: no-store
    const badOrigin = await fetch(`${srv.origin}/api/wiki-learning-map`, {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(badOrigin.status, 403);
    assert.equal(badOrigin.headers.get('cache-control'), 'no-store');
    await badOrigin.body?.cancel();

    const badToken = await fetch(`${srv.origin}/api/wiki-learning-map/learned`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-FMCG-Weekly-Plan-Token': 'wrong' },
      body: JSON.stringify({ baseRevision: 0, wikiId: channelPage.id, learned: true }),
    });
    assert.equal(badToken.status, 403);
    assert.equal(badToken.headers.get('cache-control'), 'no-store');
    assert.equal(((await badToken.json()) as { error: { code: string } }).error.code, 'LEARNING_MAP_TOKEN_INVALID');

    const badType = await fetch(`${srv.origin}/api/wiki-learning-map/learned`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain', 'X-FMCG-Weekly-Plan-Token': token },
      body: 'not-json',
    });
    assert.equal(badType.status, 415);
    assert.equal(badType.headers.get('cache-control'), 'no-store');
    await badType.body?.cancel();

    const badJson = await fetch(`${srv.origin}/api/wiki-learning-map/learned`, {
      method: 'PUT',
      headers: putHeaders,
      body: '{invalid json',
    });
    assert.equal(badJson.status, 400);
    assert.equal(badJson.headers.get('cache-control'), 'no-store');
    await badJson.body?.cancel();

    const huge = await fetch(`${srv.origin}/api/wiki-learning-map/learned`, {
      method: 'PUT',
      headers: putHeaders,
      body: JSON.stringify({ padding: 'x'.repeat(3 * 1024 * 1024 + 1024) }),
    });
    assert.equal(huge.status, 413);
    assert.equal(huge.headers.get('cache-control'), 'no-store');
    await huge.body?.cancel();

    // Initial GET
    const get0 = await fetch(`${srv.origin}/api/wiki-learning-map`);
    assert.equal(get0.status, 200);
    assert.equal(get0.headers.get('cache-control'), 'no-store');
    const view0 = (await get0.json()) as LearningMapView;
    assert.equal(view0.revision, 0);
    assert.equal(view0.stockoutTarget?.wikiId, casePage.id);

    // Reject unknown field
    const extraField = await fetch(`${srv.origin}/api/wiki-learning-map/learned`, {
      method: 'PUT',
      headers: putHeaders,
      body: JSON.stringify({ baseRevision: 0, wikiId: channelPage.id, learned: true, extra: 1 }),
    });
    assert.equal(extraField.status, 400);
    assert.equal(extraField.headers.get('cache-control'), 'no-store');
    await extraField.body?.cancel();

    // Mark learned=true -> revision 1
    const markRes = await fetch(`${srv.origin}/api/wiki-learning-map/learned`, {
      method: 'PUT',
      headers: putHeaders,
      body: JSON.stringify({ baseRevision: 0, wikiId: channelPage.id, learned: true }),
    });
    assert.equal(markRes.status, 200);
    const view1 = (await markRes.json()) as LearningMapView;
    assert.equal(view1.revision, 1);
    assert.equal(view1.summary.completedSteps, 1);
    assert.equal(view1.summary.learnedCount, 1);

    // Conflict 409 carries error.details.revision
    const conflict = await fetch(`${srv.origin}/api/wiki-learning-map/learned`, {
      method: 'PUT',
      headers: putHeaders,
      body: JSON.stringify({ baseRevision: 0, wikiId: metricPage.id, learned: true }),
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.headers.get('cache-control'), 'no-store');
    const conflictBody = (await conflict.json()) as { error: { code: string; details: { revision: number } } };
    assert.equal(conflictBody.error.code, 'LEARNING_MAP_CONFLICT');
    assert.equal(conflictBody.error.details.revision, 1);

    // Outside-path: learned=true rejected 400, learned=false exempted (200)
    const outTrue = await fetch(`${srv.origin}/api/wiki-learning-map/learned`, {
      method: 'PUT',
      headers: putHeaders,
      body: JSON.stringify({ baseRevision: 1, wikiId: outsidePage.id, learned: true }),
    });
    assert.equal(outTrue.status, 400);
    assert.equal(((await outTrue.json()) as { error: { code: string } }).error.code, 'LEARNING_MAP_OUT_OF_PATH');

    const outFalse = await fetch(`${srv.origin}/api/wiki-learning-map/learned`, {
      method: 'PUT',
      headers: putHeaders,
      body: JSON.stringify({ baseRevision: 1, wikiId: outsidePage.id, learned: false }),
    });
    assert.equal(outFalse.status, 200);
    assert.equal(((await outFalse.json()) as LearningMapView).revision, 2);

    // Set lastRead -> revision 3
    const lastReadRes = await fetch(`${srv.origin}/api/wiki-learning-map/last-read`, {
      method: 'PUT',
      headers: putHeaders,
      body: JSON.stringify({ baseRevision: 2, stepId: 'stockout-case', wikiId: casePage.id }),
    });
    assert.equal(lastReadRes.status, 200);
    const view3 = (await lastReadRes.json()) as LearningMapView;
    assert.equal(view3.revision, 3);
    assert.equal(view3.resumeTarget?.wikiId, casePage.id);
    assert.equal(view3.resumeTarget?.reason, 'last_read');

    // Verify Wiki files SHA-256 strictly unchanged
    assert.deepEqual(await snapshotWikiDir(root), wikiHashesBefore);

    // Restart server and verify persistence
    await srv.stop();
    srv = await startServer(root);
    const afterRestart = (await (await fetch(`${srv.origin}/api/wiki-learning-map`)).json()) as LearningMapView;
    assert.equal(afterRestart.revision, 3);
    assert.equal(afterRestart.resumeTarget?.wikiId, casePage.id);
    assert.equal(afterRestart.resumeTarget?.reason, 'last_read');

    // 5000 / 5001 limit test
    await srv.stop();
    const ids4999 = Array.from({ length: LEARNING_MAP_MAX_LEARNED - 1 }, () => randomUUID());
    const limitRecord: LearningProgressRecord = {
      format: 'fmcg-learning-map',
      version: 1,
      revision: 10,
      updatedAt: '2026-12-20T00:00:00.000Z',
      learnedWikiIds: ids4999,
      lastRead: null,
    };
    await writeFile(progressFile, JSON.stringify(limitRecord), 'utf8');
    srv = await startServer(root);
    const token2 = await getWriteToken(srv.origin);
    const putHeaders2 = { 'Content-Type': 'application/json', 'X-FMCG-Weekly-Plan-Token': token2 };

    // 5000th succeeds
    const hit5000 = await fetch(`${srv.origin}/api/wiki-learning-map/learned`, {
      method: 'PUT',
      headers: putHeaders2,
      body: JSON.stringify({ baseRevision: 10, wikiId: channelPage.id, learned: true }),
    });
    assert.equal(hit5000.status, 200);
    await hit5000.body?.cancel();
    const raw5000 = await readFile(progressFile);

    // 5001st rejected with 400 LEARNING_MAP_LIMIT_EXCEEDED, no details count leak, bytes unchanged
    const hit5001 = await fetch(`${srv.origin}/api/wiki-learning-map/learned`, {
      method: 'PUT',
      headers: putHeaders2,
      body: JSON.stringify({ baseRevision: 11, wikiId: metricPage.id, learned: true }),
    });
    assert.equal(hit5001.status, 400);
    assert.equal(hit5001.headers.get('cache-control'), 'no-store');
    const limitBody = (await hit5001.json()) as { error: { code: string; details?: unknown } };
    assert.equal(limitBody.error.code, 'LEARNING_MAP_LIMIT_EXCEEDED');
    assert.equal(limitBody.error.details, undefined);
    assert.deepEqual(await readFile(progressFile), raw5000);

    // Corrupt file protection: preserve exact bytes, fail-closed 500, RecoveryRegistry reports issue
    await srv.stop();
    const corruptBytes = Buffer.from('{not valid json!!!', 'utf8');
    await writeFile(progressFile, corruptBytes);
    srv = await startServer(root);
    const corruptGet = await fetch(`${srv.origin}/api/wiki-learning-map`);
    assert.equal(corruptGet.status, 500);
    assert.equal(corruptGet.headers.get('cache-control'), 'no-store');
    await corruptGet.body?.cancel();
    assert.deepEqual(await readFile(progressFile), corruptBytes);
    const recScan = await new RecoveryRegistry(root).scan();
    assert.ok(recScan.items.some((i) => i.kind === 'learning-map' && i.reason === 'parse'));

    assert.deepEqual(await snapshotWikiDir(root), wikiHashesBefore);
  } finally {
    await srv.stop();
  }
});

test('LEARN01 L1-02 restricted vs missing probing parity, recursive derived, mixed source & hot cache', async (t) => {
  const root = await tempRoot(t);
  const refs: { indexer?: WikiSearchIndexer; wikis?: WikiStore } = {};
  const metadata = new WorkspaceMetadata(root, () => refs.indexer);
  const raws = new RawStore(root, undefined, metadata);
  const indexer = new WikiSearchIndexer(root, {
    provider: async () => null,
    authorize: (page) => assertWikiSourcesAllowed(refs.wikis!, raws, page),
    withSourceLock: (work) => refs.wikis!.withLock(work),
  });
  refs.indexer = indexer;
  const wikis = new WikiStore(root, raws, rulesDir, indexer);
  refs.wikis = wikis;
  t.after(async () => {
    metadata.close();
    await indexer.close();
  });
  await raws.initialize();
  await wikis.initialize();
  await indexer.reconcileOnStartup();
  const meetings = new MeetingStore(root, meetingProjection(metadata), new SerialQueue());
  const prompts = new PromptStore(root, wikis, rulesDir, metadata);
  const work = new WorkItemStore(root, raws);
  const blueprints = new ProductBlueprintStore(root, raws, wikis, work, metadata);
  const visibility = workspaceVisibility({ raws, wiki: wikis, work, blueprints, meetings, prompts });
  const learning = new LearningMapStore(root, wikis, visibility);

  const visibleRaw = await raws.create({
    title: '普通渠道资料',
    sourceType: 'note',
    sourceName: 'offline',
    tags: [],
    body: '普通渠道说明。',
  });
  const basePage = await wikis.create({
    title: '普通基础缺货案例-BASE-SENTINEL',
    type: 'concept',
    category: 'store',
    sources: [visibleRaw.id],
    tags: ['缺货案例'],
    aliases: [],
    knowledge_status: 'source_supported',
    confidence: 'medium',
    source_level: 'C',
    review_status: 'reviewed',
    body: '## 定义\n\n基础案例正文。',
  });
  const derivedPage = await wikis.create({
    title: '派生缺货复盘-DERIVED-SENTINEL',
    type: 'concept',
    category: 'store',
    sources: [],
    tags: ['缺货案例'],
    aliases: [],
    knowledge_status: 'ai_organized',
    confidence: 'low',
    source_level: 'C',
    review_status: 'reviewed',
    body: '## 定义\n\n派生复盘正文。',
    answerDerivations: [
      {
        answerId: randomUUID(),
        answerRevision: 1,
        wikiIds: [basePage.id],
        rawIds: [],
        manualWikiIds: [],
        containsInference: false,
      },
    ],
  });
  const mixedRawRestricted = await raws.create({
    title: '混合受限来源',
    sourceType: 'note',
    sourceName: 'offline',
    tags: [],
    body: '受限正文。',
  });
  const mixedRawMissing = await raws.create({
    title: '混合缺失来源',
    sourceType: 'note',
    sourceName: 'offline',
    tags: [],
    body: '即将移除正文。',
  });
  const mixedPage = await wikis.create({
    title: '混合缺损页面-MIXED-SENTINEL',
    type: 'concept',
    category: 'channel',
    sources: [mixedRawRestricted.id, mixedRawMissing.id],
    tags: [],
    aliases: [],
    knowledge_status: 'source_supported',
    confidence: 'low',
    source_level: 'C',
    review_status: 'reviewed',
    body: '## 定义\n\n混合正文。',
  });
  // Turn mixedRawRestricted into meeting_local_only and remove mixedRawMissing file directly on disk
  const mixedRestrictedPath = path.join(root, 'knowledge', 'raw', 'notes', `${mixedRawRestricted.id}.md`);
  const mixedText = await readFile(mixedRestrictedPath, 'utf8');
  const mixedMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(mixedText);
  assert.ok(mixedMatch, 'expected mixed Raw frontmatter');
  const mixedFront = yaml.load(mixedMatch[1]!) as Record<string, unknown>;
  mixedFront.origin = makeOrigin();
  await writeFile(mixedRestrictedPath, `---\n${yaml.dump(mixedFront)}---\n${mixedMatch[2]!}`, 'utf8');
  await rm(path.join(root, 'knowledge', 'raw', 'notes', `${mixedRawMissing.id}.md`), { force: true });

  // Prime hot cache & record progress on basePage + derivedPage
  const initialView = await learning.getView();
  assert.ok(initialView.steps[3]!.items.some((i) => i.id === basePage.id));
  assert.ok(initialView.steps[3]!.items.some((i) => i.id === derivedPage.id));
  assert.ok(!JSON.stringify(initialView).includes('MIXED-SENTINEL'));

  const v1 = await learning.setLearned({ baseRevision: 0, wikiId: derivedPage.id, learned: true });
  const v2 = await learning.setLastRead({ baseRevision: v1.revision, stepId: 'stockout-case', wikiId: basePage.id });
  assert.equal(v2.revision, 2);

  // Revoke visibleRaw in place (attach meeting_local_only origin) while indexer cache is hot
  const rawPath = path.join(root, 'knowledge', 'raw', 'notes', `${visibleRaw.id}.md`);
  const rawText = await readFile(rawPath, 'utf8');
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(rawText);
  assert.ok(fmMatch, 'expected Raw frontmatter');
  const front = yaml.load(fmMatch[1]!) as Record<string, unknown>;
  front.origin = makeOrigin();
  await writeFile(rawPath, `---\n${yaml.dump(front)}---\n${fmMatch[2]!}`, 'utf8');

  const progressFile = path.join(root, 'state', 'learning-map', 'progress.json');
  const bytesBefore = await readFile(progressFile);

  // GET leaks zero sentinels, reverts step 4 to gap, neutral fallback
  const afterRevoke = await learning.getView();
  const serialized = JSON.stringify(afterRevoke);
  assert.ok(!serialized.includes('BASE-SENTINEL'));
  assert.ok(!serialized.includes('DERIVED-SENTINEL'));
  assert.ok(!serialized.includes('MIXED-SENTINEL'));
  assert.ok(!serialized.includes(basePage.id));
  assert.ok(!serialized.includes(derivedPage.id));
  assert.equal(afterRevoke.revision, 2); // reading/revocation never bumps revision
  assert.equal(afterRevoke.steps[3]!.hasGap, true);
  assert.equal(afterRevoke.stockoutTarget, null);
  assert.equal(afterRevoke.resumeTarget, null);

  // Parity: restricted (direct & recursive derived) and missing return exact same status, code, message
  const missingId = randomUUID();
  const captureErr = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      assert.fail('Expected error');
    } catch (err) {
      const e = err as { status?: number; code?: string; message?: string; details?: unknown };
      return { status: e.status, code: e.code, message: e.message, details: e.details };
    }
  };
  const missingErr = await captureErr(() =>
    learning.setLearned({ baseRevision: 99, wikiId: missingId, learned: true }),
  );
  const directTrueErr = await captureErr(() =>
    learning.setLearned({ baseRevision: 99, wikiId: basePage.id, learned: true }),
  );
  const directFalseErr = await captureErr(() =>
    learning.setLearned({ baseRevision: 99, wikiId: basePage.id, learned: false }),
  );
  const derivedErr = await captureErr(() =>
    learning.setLastRead({ baseRevision: 99, stepId: 'channel', wikiId: derivedPage.id }),
  );
  for (const err of [missingErr, directTrueErr, directFalseErr, derivedErr]) {
    assert.equal(err.status, 403);
    assert.equal(err.code, 'SOURCE_RESTRICTED');
    assert.equal(err.message, missingErr.message);
    assert.equal(err.details, undefined);
  }

  // Mixed source (restricted + missing dependency) fails closed 500 LEARNING_MAP_SOURCE_UNAVAILABLE
  for (const fn of [
    () => learning.setLearned({ baseRevision: 2, wikiId: mixedPage.id, learned: true }),
    () => learning.setLearned({ baseRevision: 2, wikiId: mixedPage.id, learned: false }),
    () => learning.setLastRead({ baseRevision: 2, stepId: 'channel', wikiId: mixedPage.id }),
  ]) {
    const err = await captureErr(fn);
    assert.equal(err.status, 500);
    assert.equal(err.code, 'LEARNING_MAP_SOURCE_UNAVAILABLE');
  }
  assert.deepEqual(await readFile(progressFile), bytesBefore);
  metadata.close();
  await indexer.close();
});

test('LEARN01 legacy v1 and new v1 backup/restore to non-existent and existing empty directories', async (t) => {
  const work = await tempRoot(t, 'aipm-learn01-bak-');
  const legacySrc = path.join(work, 'legacy-src');
  const newSrc = path.join(work, 'new-src');
  await mkdir(legacySrc, { recursive: true });
  await mkdir(newSrc, { recursive: true });

  // Seed legacy source (no state/learning-map/)
  const legacyRaw = new RawStore(legacySrc);
  const legacyWiki = new WikiStore(legacySrc, legacyRaw, rulesDir);
  await legacyRaw.initialize();
  await legacyWiki.initialize();
  const chPage = await legacyWiki.create({
    title: '备份渠道页',
    type: 'concept',
    category: 'channel',
    sources: [],
    tags: [],
    aliases: [],
    knowledge_status: 'needs_verification',
    confidence: 'low',
    source_level: 'D',
    review_status: 'reviewed',
    body: '## 定义\n\n备份渠道正文。',
  });
  const legacyArchive = path.join(work, 'legacy-v1.json');
  await exportWorkspace(legacySrc, legacyArchive);

  // Restore legacy archive to non-existent dir & existing empty dir
  const legacyNonExist = path.join(work, 'legacy-restored-new');
  const legacyEmpty = path.join(work, 'legacy-restored-empty');
  await mkdir(legacyEmpty, { recursive: true });
  await restoreWorkspace(legacyArchive, legacyNonExist);
  await restoreWorkspace(legacyArchive, legacyEmpty);

  for (const dest of [legacyNonExist, legacyEmpty]) {
    const scan = await new RecoveryRegistry(dest).scan();
    assert.equal(scan.totalIssues, 0);
    const srv = await startServer(dest);
    try {
      const view = (await (await fetch(`${srv.origin}/api/wiki-learning-map`)).json()) as LearningMapView;
      assert.equal(view.revision, 0);
      assert.equal(view.summary.learnedCount, 0);
      assert.equal(view.resumeTarget?.wikiId, chPage.id);
    } finally {
      await srv.stop();
    }
  }

  // Seed new source WITH state/learning-map/progress.json
  const newRaw = new RawStore(newSrc);
  const newWiki = new WikiStore(newSrc, newRaw, rulesDir);
  await newRaw.initialize();
  await newWiki.initialize();
  const casePage = await newWiki.create({
    title: '备份缺货案例',
    type: 'concept',
    category: 'store',
    sources: [],
    tags: ['缺货案例'],
    aliases: [],
    knowledge_status: 'needs_verification',
    confidence: 'low',
    source_level: 'D',
    review_status: 'reviewed',
    body: '## 定义\n\n备份案例正文。',
  });
  const srvNew = await startServer(newSrc);
  try {
    const token = await getWriteToken(srvNew.origin);
    const res1 = await fetch(`${srvNew.origin}/api/wiki-learning-map/last-read`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-FMCG-Weekly-Plan-Token': token },
      body: JSON.stringify({ baseRevision: 0, stepId: 'stockout-case', wikiId: casePage.id }),
    });
    assert.equal(res1.status, 200);
    await res1.body?.cancel();
  } finally {
    await srvNew.stop();
  }
  const origBytes = await readFile(path.join(newSrc, 'state', 'learning-map', 'progress.json'));
  const newArchive = path.join(work, 'new-v1.json');
  await exportWorkspace(newSrc, newArchive);

  const newNonExist = path.join(work, 'new-restored-new');
  const newEmpty = path.join(work, 'new-restored-empty');
  await mkdir(newEmpty, { recursive: true });
  await restoreWorkspace(newArchive, newNonExist);
  await restoreWorkspace(newArchive, newEmpty);

  for (const dest of [newNonExist, newEmpty]) {
    const progressDir = path.join(dest, 'state', 'learning-map');
    const restoredBytes = await readFile(path.join(progressDir, 'progress.json'));
    assert.deepEqual(restoredBytes, origBytes);
    const recovery = new RecoveryRegistry(dest);
    const scan = await recovery.scan();
    assert.equal(scan.scanned, true);
    assert.equal(scan.totalIssues, 0);

    // Only the restored progress.json may contain this record.
    const misplaced = path.join(progressDir, 'misplaced.json');
    await writeFile(misplaced, restoredBytes);
    const withMisplacedProgress = await recovery.scan();
    assert.deepEqual(
      withMisplacedProgress.items.map(({ kind, reason }) => ({ kind, reason })),
      [{ kind: 'learning-map', reason: 'shape' }],
    );
    await rm(misplaced);
    assert.equal((await recovery.scan()).totalIssues, 0);
    const srv = await startServer(dest);
    try {
      const view = (await (await fetch(`${srv.origin}/api/wiki-learning-map`)).json()) as LearningMapView;
      assert.equal(view.revision, 1);
      assert.equal(view.resumeTarget?.wikiId, casePage.id);
      assert.equal(view.resumeTarget?.reason, 'last_read');
    } finally {
      await srv.stop();
    }
  }
});
