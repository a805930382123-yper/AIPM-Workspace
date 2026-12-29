import { assertRawNotMeeting, meetingOrigin } from '../services/meeting/source-policy.ts';
import { SerialQueue } from '../services/storage/files.ts';
import { meetingProjection } from '../services/search/meeting-metadata.ts';
import { WorkspaceMetadata } from '../services/search/metadata.ts';
import express from 'express';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import multer from 'multer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RawStore } from '../services/raw/store.ts';
import { AssetStore } from '../services/raw/assets.ts';
import { RawStateStore } from '../services/raw/state.ts';
import { MAX_UPLOAD_BYTES } from '../services/raw/limits.ts';
import { ParseError } from '../services/raw/parse.ts';
import { registerRawImportRoute } from './raw-import.ts';
import { readWebImage } from '../services/raw/web-material.ts';
import { registerRawPdfRoutes } from './raw-pdf.ts';
import { PdfCleanupService } from '../services/raw/pdf-cleanup.ts';
import { PdfPageService } from '../services/raw/pdf-pages.ts';
import { MAX_PDF_PAGES_PER_REQUEST, RawIngestPipeline } from '../services/raw/ingest-pipeline.ts';
import { registerRawPipelineRoutes, validateIngestOptions } from './raw-pipeline-api.ts';
import { registerWikiAutoRoutes } from './wiki-auto-api.ts';
import { registerWikiMapRoutes } from './wiki-map-api.ts';
import { WikiAutoMaintenanceService } from '../services/wiki/auto-maintenance.ts';
import { registerRawTranslationRoutes } from './raw-translations.ts';
import { RawTranslationService } from '../services/raw/translations.ts';
import { validateRaw, validateRawBodyUpdate, InputError } from './validation.ts';
import { getStats } from '../services/stats/index.ts';
import { WikiError, WikiStore } from '../services/wiki/store.ts';
import { assertWikiSourcesAllowed } from '../services/wiki/source-lineage.ts';
import { OpenAiEmbeddingProvider, resolveEmbeddingConfig } from '../services/search/embedding-provider.ts';
import { WikiSearchIndexer } from '../services/search/indexer.ts';
import { answerWikiRoots } from '../services/search/knowledge-retrieval.ts';
import { DraftStore } from '../services/wiki/drafts.ts';
import { WikiCommitService } from '../services/wiki/commits.ts';
import { validateBaseRevision, validateWikiInput } from './wiki-validation.ts';
import { LLM_ENV, getRoutingSecrets, loadLlmConfig, readLocalEnvFile } from '../services/llm/config.ts';
import { LlmConfigManager } from '../services/llm/config-manager.ts';
import { ConfigError } from '../services/llm/config.ts';
import { assertNoKnownSecret, type LlmProvider } from '../services/llm/provider.ts';
import {
  LlmAttemptLedger,
  llmRequestContext,
  resolveRouterConfig,
  ProviderRouter,
} from '../services/llm/provider-router.ts';
import { LLMService } from '../services/llm/service.ts';
import { ExtractionJobStore, ExtractionRunner } from '../services/llm/jobs.ts';
import { loadExtractionRules } from '../services/llm/rules.ts';
import { registerWorkspaceSearchRoutes, workspaceReadBoundary, workspaceReadError } from './workspace-search-api.ts';
import { WorkInsightStore } from '../services/work-items/insights-store.ts';
import { registerWorkInsightBoundary, registerWorkInsightRoutes } from './work-insights-api.ts';
import { LearningMapStore } from '../services/wiki/learning-map.ts';
import { registerLearningMapBoundary, registerLearningMapRoutes } from './learning-map-api.ts';
import { workspaceVisibility } from '../services/workspace/visibility.ts';
import { registerHomeRoutes } from './home-api.ts';
import { registerB04Routes } from './llm-api.ts';
import { registerLlmConfigRoutes } from './llm-config-api.ts';
import { registerKnowledgeRoutes } from './knowledge-api.ts';
import { registerRawMediaRoutes } from './raw-media.ts';
import { MediaVlmParserService } from '../services/raw/media-vlm.ts';
import { AuditService } from '../services/audit/service.ts';
import { registerAuditRoutes } from './audit-api.ts';
import { PromptStore } from '../services/prompt/store.ts';
import { registerPromptRoutes } from './prompt-api.ts';
import { PromptAiService } from '../services/prompt-ai/service.ts';
import { registerPromptAiRoutes } from './prompt-ai-api.ts';
import { DemoService } from '../services/demo/service.ts';
import { MeetingStore } from '../services/meeting/store.ts';
import { registerMeetingRoutes, registerMeetingMinutesRoutes, meetingErrorMiddleware } from './meeting-api.ts';
import { MeetingRawBridge } from '../services/meeting/raw-bridge.ts';
import { RecoveryRegistry } from '../services/storage/recovery.ts';
import { registerRecoveryRoutes } from './recovery-api.ts';
import { WorkItemStore } from '../services/work-items/store.ts';
import { registerWorkItemRoutes } from './work-items-api.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { registerProductBlueprintRoutes } from './product-blueprints-api.ts';
import { registerBlueprintSnapshotRoutes } from './blueprint-snapshots-api.ts';
import { BlueprintSnapshotStore } from '../services/product-blueprints/snapshots.ts';
import { BlueprintAiAdoption } from '../services/product-blueprints/ai-adoption.ts';
import { BlueprintAiRuns } from '../services/product-blueprints/ai-runs.ts';
import { BlueprintStudioRuns } from '../services/product-blueprints/studio-runs.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { registerWeeklyPlanRoutes } from './weekly-plans-api.ts';
import { PlannerStore } from '../services/planner/store.ts';
import { PersonalWeeklyStore } from '../services/planner/personal-weekly.ts';
import { registerPlannerRoutes } from './planner-api.ts';
import { registerPersonalWeeklyRoutes } from './personal-weekly-api.ts';
import { createSpaceContext } from '../services/workspaces/context.ts';
import { createWorkspaceEvidence } from '../services/workspaces/evidence.ts';
import { WorkspaceStore } from '../services/workspaces/store.ts';
import { registerWorkspaceRoutes } from './workspaces-api.ts';
import { CollaborationStore } from '../services/collaboration/store.ts';
import { registerCollaborationRoutes } from './collaboration-api.ts';
import { MemoryStore } from '../services/memory/store.ts';
import { registerMemoryRoutes } from './memory-api.ts';
import { registerResearchRoutes } from './research-api.ts';
import { WorkAnalysisRuns } from '../services/work-items/analysis-runs.ts';
import { NewsService } from '../services/news/service.ts';
import { readNewsSources } from '../services/news/sources.ts';
import { registerNewsRoutes } from './news-api.ts';
import { acquireInstanceLock } from '../services/automation/instance-lock.ts';
import { AutomationScheduler } from '../services/automation/scheduler.ts';
import { createSelfcheck } from '../services/automation/selfcheck.ts';
import { NewsPipeline, organizeType } from '../services/automation/pipeline/service.ts';
import { createDailyNews } from '../services/automation/tasks/news-daily.ts';
import { createWikiLint, wikiLintType, WikiLintSnapshots } from '../services/automation/tasks/wiki-lint.ts';
import { createWikiInspect } from '../services/automation/tasks/wiki-inspect.ts';
import { WikiHealth } from '../services/automation/wiki-health.ts';
import { KnowledgeInspectionService } from '../services/llm/knowledge-inspections.ts';
import { WikiLint } from '../services/audit/lint.ts';
import { readReviewCycleDays, wikiFreshnessEnabled } from '../services/wiki/freshness.ts';
import { readWikiFreshness, recordRawReview, wikiReviewQueue } from '../services/wiki/review-service.ts';
import { createDesktopNotifier } from '../services/automation/desktop-notify.ts';
import { RemindersStore } from '../services/automation/reminders.ts';
import { createWorkReminders } from '../services/automation/tasks/work-reminders.ts';
import { createWeeklyReview } from '../services/automation/tasks/weekly-review.ts';
import { WeeklyReviewStore } from '../services/automation/weekly-review-store.ts';
import { registerAutomationRoutes } from './automation-api.ts';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(process.env.FMCG_DATA_DIR || path.join(moduleDir, '..', 'workspace'));
const rulesDir = path.resolve(moduleDir, '..', 'rules');
const configFile = path.resolve(moduleDir, '..', process.env.FMCG_LLM_CONFIG_FILE || '.env.local');

const host = '127.0.0.1';
const port = Number(process.env.FMCG_PORT || 4317);
const production = process.argv.includes('--production');
const dist = path.resolve(moduleDir, '..', 'dist');
const uiEntry = path.join(dist, 'index.html');
if (production)
  await access(uiEntry).catch(() => {
    throw new Error('生产启动需要构建产物。请先运行 npm run build。');
  });
const lock = await acquireInstanceLock(root, port, production ? 'production' : 'development');
process.once('exit', lock.releaseMetadata);
const llmAttempts = new LlmAttemptLedger(root);
const assertSafeEmbeddingQuery = async (query: unknown) => {
  const config = await loadConfig();
  const local = await readLocalEnvFile(configFile);
  const secrets = [
    config.apiKey,
    ...(config.knownSecrets ?? []),
    local[LLM_ENV.apiKey] ?? '',
    process.env.EMBEDDING_API_KEY ?? '',
    ...getRoutingSecrets(process.env, local),
  ];
  assertNoKnownSecret(query, secrets);
};
const metadata = new WorkspaceMetadata(root, () => wikiSearch);
const store: RawStore = new RawStore(
  root,
  (kind, raw) => recordRawReview(wikiStore, store, kind, raw, assertSafeEmbeddingQuery),
  metadata,
);
const assetStore = new AssetStore(root);
const legacyWikiSearch = process.env.SEARCH_ENGINE === 'legacy_scan';
const knowledgeIndex = new WikiSearchIndexer(
  root,
  {
    provider: async () => {
      if (!process.env.EMBEDDING_MODEL?.trim()) return null;
      const main =
        process.env.EMBEDDING_BASE_URL?.trim() && process.env.EMBEDDING_API_KEY?.trim()
          ? undefined
          : await loadConfig().catch(() => undefined);
      const config = resolveEmbeddingConfig(process.env, main);
      return config
        ? new OpenAiEmbeddingProvider(config, async (usage, error) => {
            console.info('[search-embedding-usage]', { ...usage, error });
            await llmAttempts.append({
              callId: randomUUID(),
              fallback: false,
              tier: 'embedding',
              endpoint: 'embedding',
              label: 'Embedding',
              provider: usage.provider,
              model: usage.model,
              startedAt: new Date(Date.now() - usage.durationMs).toISOString(),
              latencyMs: Math.round(usage.durationMs),
              outcome: error ? 'failure' : 'success',
              errorCode: error,
              usage: { promptTokens: usage.promptTokens, totalTokens: usage.totalTokens },
            });
          })
        : null;
    },
    authorize: async (page) => {
      await answerWikiRoots(wikiStore, store, page);
    },
    withSourceLock: (work) => wikiStore.withLock(work),
    authorizeRawOutbound: assertSafeEmbeddingQuery,
  },
  store,
  legacyWikiSearch,
);
const wikiSearch = legacyWikiSearch ? undefined : knowledgeIndex;
const wikiStore: WikiStore = new WikiStore(root, store, rulesDir, wikiSearch);
const rawStates = new RawStateStore(root);
const drafts = new DraftStore(root);
const jobs = new ExtractionJobStore(root);
const llm = new LLMService(rulesDir);
const commits = new WikiCommitService({ root, wikiStore, drafts, rawStates, rawStore: store });
const audits = new AuditService(root, wikiStore, store);
// B07: the Prompt Library reads Wiki titles for its "related Wiki" column and never writes
// to knowledge/, so it cannot affect the knowledge assets or the knowledge log.
const prompts = new PromptStore(root, wikiStore, rulesDir, metadata);
const providerContext = new AsyncLocalStorage<{ provider: LlmProvider | undefined }>();
const activeProvider = () => providerContext.getStore()?.provider;
const promptAi = new PromptAiService(root, wikiStore, prompts, activeProvider, store);
const demo = new DemoService(root, store, wikiStore, prompts);
const meetingQueue = new SerialQueue();
const meetings = new MeetingStore(root, meetingProjection(metadata), meetingQueue);
const meetingRawBridge = new MeetingRawBridge(meetings, store);
const recovery = new RecoveryRegistry(root);
const loadConfig = () => loadLlmConfig({ filePath: configFile });
const configManager = new LlmConfigManager(configFile);
const loadRouting = async () => {
  const local = await readLocalEnvFile(configFile).catch((error: unknown): Record<string, string> => {
    // A complete startup override retains the legacy ability to run with an unreadable optional file.
    if (Object.values(LLM_ENV).every((name) => Boolean(process.env[name]?.trim()))) return {};
    throw error;
  });
  const config = await loadLlmConfig({ filePath: configFile, local });
  return resolveRouterConfig(config, process.env, local);
};
const providerFactory = async (): Promise<LlmProvider | undefined> => {
  const { routing } = await loadRouting();
  if (routing) return new ProviderRouter(routing, llmAttempts);
};
const pdf = new PdfPageService({ root, raws: store, assets: assetStore, provider: providerFactory });
const wikiAuto = new WikiAutoMaintenanceService(wikiStore, store, providerFactory);
const localOnlyImport = () =>
  wikiAuto.policy.read().then(
    ({ mode }) => mode === 'local_only',
    () => true,
  );
const autoPdfPages = process.env.FMCG_SCANNED_PDF_AUTO_PAGES;
const rawIngest = new RawIngestPipeline({
  raws: store,
  pdf,
  provider: providerFactory,
  wikiMaintenance: wikiAuto,
  withSourceLock: (work) => wikiStore.withLock(work),
  autoScannedPdfMaxPages:
    autoPdfPages && /^\d+$/u.test(autoPdfPages) && Number(autoPdfPages) <= MAX_PDF_PAGES_PER_REQUEST
      ? Number(autoPdfPages)
      : undefined,
});
const media = new MediaVlmParserService(store, (work) => wikiStore.withLock(work));
const runner = new ExtractionRunner({
  root,
  llm,
  jobs,
  drafts,
  rawStates,
  rawStore: store,
  wikiStore,
  media,
  rulesDir,
  provider: activeProvider,
  draftRules: async () => {
    const bundle = await loadExtractionRules(rulesDir);
    return {
      types: (bundle.schema.properties?.suggested_pages?.items?.properties?.type?.enum ?? []) as string[],
      categories: (bundle.schema.properties?.suggested_pages?.items?.properties?.category?.enum ?? []) as string[],
      knowledge_status: bundle.fmcg.enums?.knowledge_status ?? [],
      confidence: bundle.fmcg.enums?.confidence ?? [],
      source_level: bundle.fmcg.enums?.source_level ?? [],
      review_status: bundle.fmcg.enums?.review_status ?? [],
    };
  },
});
await store.initialize();
await assetStore.initialize();
await wikiStore.initialize();
await knowledgeIndex.reconcileOnStartup();
await rawStates.initialize();
await drafts.initialize();
await jobs.initialize();
await commits.initialize();
await audits.initialize();
await prompts.initialize();
await promptAi.initialize();
await meetings.initialize();
const startupRecovery = await recovery.scan();
if (startupRecovery.items.length || startupRecovery.overflow)
  console.warn(`本机恢复检查发现 ${startupRecovery.items.length} 个问题；原文件保留。`);
try {
  const rawRecovery = await meetingRawBridge.reconcile();
  if (rawRecovery.resumed.length || rawRecovery.deleted.length || rawRecovery.failed.length) {
    console.log(
      `Meeting Raw reconciliation: resumed=${rawRecovery.resumed.length}, deleted=${rawRecovery.deleted.length}, failed=${rawRecovery.failed.length}`,
    );
  }
} catch (error) {
  console.error('Meeting Raw reconciliation failed:', error instanceof Error ? error.message : error);
}
// F03-01: repair the Raw ↔ retained-original linkage left behind by an interrupted or
// partially committed import. Runs on every start of this data directory and never throws.
try {
  const repair = await assetStore.reconcile(await store.list());
  const repaired = [...repair.linked, ...repair.compensated, ...repair.detached];
  if (repaired.length) {
    console.log(
      `Raw/原件关联对账：补齐 ${repair.linked.length}，补偿 ${repair.compensated.length}，标记原件已分离 ${repair.detached.length}`,
    );
  }
  if (repair.failed.length)
    console.error(`Raw/原件关联对账：${repair.failed.length} 条记录当前无法处理（原文件仍保留）`);
} catch (error) {
  console.error('Raw/原件关联对账失败：', error instanceof Error ? error.message : error);
}

// B04: never leave a permanent "processing" state, and finish every commit the user already
// confirmed. Both run on the Wiki write queue and never throw out of startup.
try {
  const jobsRepair = await runner.reconcile();
  if (jobsRepair.interrupted.length)
    console.log(`提取任务对账：${jobsRepair.interrupted.length} 个中断任务已标记为可重试的失败`);
  const commitRepair = await commits.reconcile();
  if (commitRepair.resumed.length) console.log(`AI 提交对账：已继续 ${commitRepair.resumed.length} 个用户已确认的提交`);
  if (commitRepair.conflicts.length)
    console.error(`AI 提交对账：${commitRepair.conflicts.length} 个操作需要人工处理（内容冲突，未覆盖）`);
} catch (error) {
  console.error('B04 状态对账失败：', error instanceof Error ? error.message : error);
}

const app = express();
app.use('/api', (_req, res, next) => {
  const id = randomUUID();
  res.set('X-FMCG-LLM-Request-Id', id);
  llmRequestContext.run(id, next);
});
registerRecoveryRoutes(app, recovery);
app.disable('x-powered-by');
// Minute imports authorize before either JSON parsing or multipart buffering reads the body.
registerMeetingMinutesRoutes(app, meetings);
const news = new NewsService({
  root,
  clock: () => new Date(),
  readSources: readNewsSources,
  rawStore: store,
  rawSave: {
    withRawLock: (operation) => wikiStore.withLock(operation),
    ensureIdle: (raw) => ensureRawIdle(raw.id),
    knowledge: { states: rawStates, drafts, commits, wiki: wikiStore },
  },
  aiEnabled: process.env.FMCG_NEWS_AI_ENABLED === 'true',
  providerFactory,
  stageResearchOverflow: (edition) => pipeline.stageEdition(edition, 'research-overflow'),
});
const pipeline: NewsPipeline = new NewsPipeline({
  root,
  news,
  runner,
  wiki: wikiStore,
  states: rawStates,
  ingest: rawIngest,
  scheduler: {
    canStartAuthorized: () => automation.canStartAuthorized(),
    runAuthorized: (...args) => automation.runAuthorized(...args),
  },
  withProvider: async (work) => {
    const snapshot = await providerFactory().catch(() => undefined);
    return providerContext.run({ provider: snapshot }, work);
  },
});
const knowledgeInspections = new KnowledgeInspectionService({
  root,
  wiki: wikiStore,
  raws: store,
  drafts,
  provider: activeProvider,
});
const lintSnapshots = new WikiLintSnapshots(root);
const wikiHealth = new WikiHealth(root, lintSnapshots, knowledgeInspections);
const workItems = new WorkItemStore(root, store);
const productBlueprints = new ProductBlueprintStore(root, store, wikiStore, workItems, metadata);
const searchStores = {
  raws: store,
  wiki: wikiStore,
  work: workItems,
  blueprints: productBlueprints,
  meetings,
  prompts,
};
const visibility = workspaceVisibility(searchStores);
const learningMap = new LearningMapStore(root, wikiStore, visibility);
const workInsights = new WorkInsightStore(root, store, workItems, productBlueprints, visibility);
await workInsights.initialize();
const weeklyPlans = new WeeklyPlanStore(root, productBlueprints, workItems, metadata, visibility);
const planner = new PlannerStore(root, weeklyPlans);
const personalWeekly = new PersonalWeeklyStore(root, { planner, weeklyPlans, workItems, raws: store });
const blueprintAiRuns = new BlueprintAiRuns(root, (id) => productBlueprints.getForAi(id), store, providerFactory);
const blueprintStudio = new BlueprintStudioRuns(
  root,
  (id) => productBlueprints.getForAi(id),
  store,
  wikiStore,
  workItems,
  providerFactory,
);
const blueprintAiAdoption = new BlueprintAiAdoption(productBlueprints, weeklyPlans, blueprintAiRuns);
const workAnalysis = new WorkAnalysisRuns(root, (id) => workItems.get(id), store, providerFactory);
const reminders = new RemindersStore(root, createDesktopNotifier(), undefined, undefined, (id) =>
  workItems.get(id).then(
    () => true,
    () => false,
  ),
);
const weeklyReviews = new WeeklyReviewStore(root);
const weeklyTask = createWeeklyReview(weeklyReviews, {
  root,
  raws: store,
  wiki: wikiStore,
  prompts,
  runner,
  news,
  workItems,
  lint: lintSnapshots,
  inspections: knowledgeInspections,
  reminders,
  weeklyPlans: {
    automationSnapshot: () => weeklyPlans.automationSnapshot(),
    visibleSnapshot: () => weeklyPlans.plannerSnapshot(),
  },
  personal: personalWeekly,
  get automation() {
    return automation;
  },
});
const automation: AutomationScheduler = new AutomationScheduler({
  root,
  instance: lock.instance,
  authorizedTypes: [organizeType],
  tasks: [
    createSelfcheck({
      root,
      lockIsCurrent: lock.isCurrent,
      scanRecovery: () => recovery.scan(),
      isProviderConfigured: async () => Boolean((await loadRouting()).routing),
    }),
    createDailyNews(news, pipeline),
    createWikiLint(new WikiLint(root, store, audits, wikiStore), lintSnapshots, () =>
      automation.successfulRuns(wikiLintType),
    ),
    createWikiInspect(wikiStore, store, knowledgeInspections),
    createWorkReminders({ root, items: workItems, analysis: workAnalysis, raws: store, weeklyPlans }, reminders),
    weeklyTask.task,
  ],
  pruneArtifacts: (now) => lintSnapshots.prune(now),
  withProvider: async (execute) => {
    const snapshot = await providerFactory().catch(() => undefined);
    await providerContext.run({ provider: snapshot }, () => execute(activeProvider));
  },
});
await pipeline.initialize();
await knowledgeInspections.initialize();
await automation.initialize();
registerAutomationRoutes(app, automation, pipeline, wikiHealth, reminders, { store: weeklyReviews, task: weeklyTask });
registerWorkInsightBoundary(app, (req) => canWriteWeek(req));
registerLearningMapBoundary(app, (req) => canWriteWeek(req));
registerPlannerRoutes(app, planner, (req) => canWriteWeek(req));
registerPersonalWeeklyRoutes(app, personalWeekly);
const spaceSources = { visibility, news, planner, weeklyPlans };
const spaceDependencies = { ...spaceSources, loadRouting, llmAttempts };
const spaces = new WorkspaceStore(root, createSpaceContext(spaceDependencies), (id): Promise<number> =>
  collaboration.modelCalls(id),
);
const collaboration = new CollaborationStore(root, spaces, spaceDependencies);
registerWorkspaceRoutes(
  app,
  spaces,
  (req) => canWriteWeek(req),
  createWorkspaceEvidence(root, spaces, { ...spaceSources, raws: store }),
);
registerCollaborationRoutes(app, collaboration, (req) => canWriteWeek(req));
registerMemoryRoutes(app, new MemoryStore(root, spaces, spaceSources), (req) => canWriteWeek(req));
registerResearchRoutes(app, { root, news, spaces }, (req) => canWriteWeek(req));
app.use(express.json({ limit: '3mb', strict: true }));
// Resolve a provider only for routes that actually start AI work. A broken optional config file
// must not prevent the manual workspace or unrelated read APIs from starting/responding.
app.use((...args) => {
  const req = args[0] as express.Request;
  const next = args[2]!;
  const prepare =
    req.method === 'POST' &&
    ['create', 'update'].includes(req.body?.action) &&
    /^\/api\/drafts\/[^/]+\/changes\/prepare\/?$/u.test(req.path);
  const ai =
    prepare ||
    (req.method === 'POST' &&
      (/^\/api\/raw\/[^/]+\/extract$/u.test(req.path) ||
        /^\/api\/raw\/[^/]+\/media\/(?:[^/]+\/parse-vlm|parse-vlm-batch)\/?$/u.test(req.path) ||
        /^\/api\/knowledge\/(?:updates|syntheses)$/u.test(req.path) ||
        /^\/api\/knowledge\/(?:answers(?:\/[^/]+\/save)?|inspections(?:\/[^/]+\/draft)?)\/?$/iu.test(req.path) ||
        /^\/api\/audits\/[^/]+\/propose$/u.test(req.path) ||
        /^\/api\/prompt-ai\/(?:brief|generate|optimize|optimize\/check|drafts\/[^/]+\/rewrite)$/u.test(req.path) ||
        /^\/api\/prompt-ai\/drafts\/[^/]+\/confirm$/u.test(req.path))) ||
    (req.method === 'GET' && /^\/api\/prompt-ai\/drafts(?:\/[^/]+)?$/u.test(req.path));
  if (!ai) {
    next();
    return;
  }
  void providerFactory()
    .then((snapshot) => providerContext.run({ provider: snapshot }, next))
    .catch(next);
});
registerNewsRoutes(app, news);
app.get('/api/health', (_req, res) => res.json({ ok: true }));
registerWorkspaceSearchRoutes(app, { ...searchStores, root, weeklyPlans, visibility });
app.get('/api/stats', async (_req, res, next) => {
  try {
    res.json(await getStats(root, store, new Date(), prompts, wikiStore));
  } catch (error) {
    next(error);
  }
});
app.get('/api/demo', async (_req, res, next) => {
  try {
    res.json(await demo.get());
  } catch (error) {
    next(error);
  }
});
app.post('/api/demo/import', async (req, res, next) => {
  try {
    res.json(await demo.import(req.body?.confirm));
  } catch (error) {
    next(error);
  }
});
const allowedRawListEntry = (raw: { origin?: unknown }) => {
  if (raw.origin === undefined) return true;
  const origin = meetingOrigin(raw);
  return (
    origin !== null &&
    (origin.registered_confidentiality === 'Public' || origin.registered_confidentiality === 'Internal')
  );
};
app.get('/api/raw', async (_req, res, next) => {
  try {
    const rawItems = _req.query.summary === 'true' ? await store.listSummaries() : await store.list();
    res.json({ items: rawItems.filter(allowedRawListEntry) });
  } catch (error) {
    next(error);
  }
});
app.get('/api/raw/index-status', async (req, res, next) => {
  if (!workspaceReadBoundary(req, res)) return;
  try {
    res.json({ items: await store.searchIndex!.statuses() });
  } catch (error) {
    next(error);
  }
});
app.get('/api/raw/:id/index-status', async (req, res, next) => {
  if (!workspaceReadBoundary(req, res)) return;
  try {
    const status = await store.searchIndex!.status(req.params.id);
    if (!status) throw new InputError('NOT_FOUND', '没有找到这条原始资料。', 404);
    res.json(status);
  } catch (error) {
    next(error);
  }
});
app.post('/api/raw/:id/index-rebuild', async (req, res, next) => {
  if (!workspaceReadBoundary(req, res)) return;
  try {
    await wikiStore.withLock(async () => {
      const index = store.searchIndex!;
      if (!(await index.status(req.params.id))) throw new InputError('NOT_FOUND', '没有找到这条原始资料。', 404);
      await index.changed(req.params.id, true, true);
      res.json(await index.status(req.params.id));
    });
  } catch (error) {
    next(error);
  }
});
app.post('/api/raw/:id/vector-permission', async (req, res, next) => {
  if (!workspaceReadBoundary(req, res)) return;
  try {
    const { bodySha256, allow } = req.body ?? {};
    if (typeof allow !== 'boolean' || typeof bodySha256 !== 'string' || !/^[a-f0-9]{64}$/iu.test(bodySha256))
      throw new InputError('INVALID_RAW_VECTOR_PERMISSION', '请明确授权或撤权，并提供当前原文 SHA-256。');
    res.json(await store.searchIndex!.vectorPermission(req.params.id, bodySha256, allow));
  } catch (error) {
    next(error);
  }
});
app.get('/api/raw/assets', async (req, res, next) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const items = (await assetStore.list()).filter((record) => !status || record.status === status);
    res.json({ items });
  } catch (error) {
    next(error);
  }
});
const rawTranslations = new RawTranslationService({ root, raws: store, provider: providerFactory });
registerRawImportRoute(app, {
  store,
  assets: assetStore,
  translations: rawTranslations,
  ingest: rawIngest,
  localOnlyImport,
});
registerRawPipelineRoutes(app, rawIngest);
registerWikiAutoRoutes(app, wikiAuto);
app.use('/api/wiki', (req, _res, next) => {
  if (
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) &&
    req.body &&
    (['authorizationMode', 'autoApproved', 'wikiMaintenanceMode'].some((key) => Object.hasOwn(req.body, key)) ||
      req.body.mode === 'auto_wiki')
  )
    return next(new InputError('AUTO_WIKI_HTTP_FORBIDDEN', 'HTTP 写入不能自行声明 Wiki 自动维护授权。'));
  next();
});
const pdfCleanup = new PdfCleanupService({
  root,
  pdf,
  raws: store,
  drafts,
  wiki: wikiStore,
  rawStates,
  provider: providerFactory,
});
registerRawPdfRoutes(app, pdf, pdfCleanup, wikiStore);
registerRawTranslationRoutes(app, rawTranslations);
registerRawMediaRoutes(app, store, media, activeProvider);
app.get('/api/raw/:id/references', async (req, res, next) => {
  try {
    const item = await store.get(req.params.id);
    if (!item) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: '没有找到这条原始资料。' } });
      return;
    }
    res.json({ items: await wikiStore.referencesToRaw(req.params.id) });
  } catch (error) {
    next(error);
  }
});
app.get('/api/raw/:id', async (req, res, next) => {
  const inspector = req.query.inspector === 'true';
  if (inspector && !workspaceReadBoundary(req, res)) return;
  try {
    const item = await store.get(req.params.id);
    if (!item) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: '没有找到这条原始资料。' } });
      return;
    }
    if (inspector) assertRawNotMeeting(item);
    res.json(item);
  } catch (error) {
    if (inspector) workspaceReadError(res, error);
    else next(error);
  }
});
app.get('/api/raw/:id/body-history/:revision', async (req, res, next) => {
  try {
    const revision = /^(0|[1-9]\d*)$/u.test(req.params.revision) ? Number(req.params.revision) : NaN;
    const snapshot = await store.bodyHistory(req.params.id, revision);
    if (!snapshot) throw new InputError('NOT_FOUND', '没有找到这个原文版本。', 404);
    res.json(snapshot);
  } catch (error) {
    next(error);
  }
});
app.get('/api/raw/:id/web-images/:sha', async (req, res, next) => {
  try {
    const raw = await store.get(req.params.id);
    const image = raw?.webImages?.find((entry) => entry.sha256 === req.params.sha);
    const bytes = image ? await readWebImage(root, image) : undefined;
    if (!image?.mime || !bytes) throw new InputError('NOT_FOUND', '原图未保留或完整性校验失败。', 404);
    res.set('X-Content-Type-Options', 'nosniff').type(image.mime).send(bytes);
  } catch (error) {
    next(error);
  }
});
async function ensureRawIdle(id: string) {
  const state = await rawStates.get(id);
  if (
    state.status === 'processing' ||
    runner.recoveryJobs().some((job) => job.rawId === id) ||
    pdf.isRunning(id) ||
    pdfCleanup.isRunning(id)
  ) {
    throw new InputError('RAW_ACTIVE_WORK', '请先完成或停止这条资料正在进行的整理，并保存任务状态，再更新原文。', 409);
  }
  if (
    (await commits.list()).some(
      (commit) => commit.rawId === id && commit.status !== 'completed' && !commit.supersededBy,
    )
  ) {
    throw new InputError('COMMIT_RECOVERY_REQUIRED', '请先完成这条资料上次确认的入库操作，再更新原文。', 409);
  }
}
app.patch('/api/raw/:id/body', async (req, res, next) => {
  try {
    const id = req.params.id;
    const input = validateRawBodyUpdate(req.body);
    const item = await wikiStore.withLock(async () => {
      const updated = await store.updateBody(id, input, () => ensureRawIdle(id));
      if (updated && updated.bodyRevision !== undefined && updated.bodyRevision > input.expectedBodyRevision) {
        await rawIngest.supersede(id).catch(() => {
          console.warn('[raw-ingest] Could not mark the previous note stale.', { rawId: id });
        });
      }
      return updated;
    });
    if (!item) throw new InputError('NOT_FOUND', '没有找到这条原始资料。', 404);
    res.json(item);
  } catch (error) {
    next(error);
  }
});
app.delete('/api/raw/:id', async (req, res, next) => {
  try {
    const id = req.params.id;
    if (!(await store.get(id))) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: '没有找到这条原始资料。' } });
      return;
    }
    // Runs on the Wiki write queue so a Wiki save cannot validate this Raw as a source
    // while it is being deleted (and the other way round).
    const warnings: string[] = [];
    const removed = await wikiStore.withLock(async () => {
      const references = await wikiStore.referencesToRaw(id);
      if (references.length) {
        throw new WikiError(
          'RAW_REFERENCED',
          `这条原始资料仍被 ${references.length} 条正式 Wiki 引用，删除已取消。请先在知识库中解除这些页面的来源引用。`,
          409,
          { references },
        );
      }
      // B04: a Raw with an active extraction or a pending draft must be resolved first.
      const activeDraft = await drafts.findActiveForRaw(id);
      const state = await rawStates.get(id);
      if (activeDraft || state.status === 'processing') {
        throw new WikiError(
          'RAW_ACTIVE_WORK',
          '这条原始资料还有进行中的 AI 整理或待审核草稿；请先取消提取或放弃草稿，再删除。',
          409,
          {
            jobId: state.jobId ?? null,
            draftId: activeDraft?.id ?? null,
          },
        );
      }
      const record = await store.delete(id);
      if (!record) throw new WikiError('NOT_FOUND', '没有找到这条原始资料。', 404);
      await rawIngest.supersede(id, true).catch(() => {
        warnings.push('来源笔记已解绑，后台记录未完全清理。');
      });
      return record;
    });
    try {
      await meetingRawBridge.deleteRaw(removed.id);
    } catch {
      warnings.push('Raw deleted; Meeting display state will recover on restart.');
    }
    if (removed.assetId) {
      const detached = await assetStore.markDetached(removed.assetId, removed.id).catch(() => undefined);
      if (!detached)
        warnings.push(
          `原件记录（assetId ${removed.assetId}）的删除标记未写入，原件字节仍保留在 knowledge/raw/assets/。`,
        );
    }
    res.json({
      id: removed.id,
      title: removed.title,
      assetId: removed.assetId ?? null,
      assetRetained: Boolean(removed.assetId),
      warnings,
    });
  } catch (error) {
    next(error);
  }
});
const rawFields = multer({ limits: { fields: 20, parts: 20, fieldSize: 3 * 1024 * 1024 } }).none();
app.post(
  '/api/raw',
  (req, res, next) => (req.is('multipart/form-data') ? rawFields(req, res, next) : next()),
  async (req, res, next) => {
    try {
      const input = validateRaw(req.body);
      const options = validateIngestOptions(req.body, Boolean(req.is('multipart/form-data')));
      if (await localOnlyImport()) options.localOnly = true;
      const raw = await store.create(input, options);
      await rawIngest.registerSaved(raw, options);
      res.status(201).json(raw);
    } catch (error) {
      next(error);
    }
  },
);
app.get('/api/wiki/schema', async (_req, res, next) => {
  try {
    res.json({ ...(await wikiStore.schema()), ...(wikiFreshnessEnabled() ? { freshnessEnabled: true } : {}) });
  } catch (error) {
    next(error);
  }
});
if (wikiFreshnessEnabled()) {
  app.get('/api/wiki/review-queue', async (req, res, next) => {
    try {
      const view = req.query.view ?? 'pending';
      if (view !== 'pending' && view !== 'snoozed' && view !== 'due_soon' && view !== 'unverified')
        throw new WikiError('INVALID_REVIEW_VIEW', '复核列表类型无效。');
      res.json(await wikiReviewQueue(wikiStore, store, view));
    } catch (error) {
      next(error);
    }
  });
  app.get('/api/wiki/review-index', (_req, res) => {
    const engine = !wikiSearch ? 'legacy_scan' : process.env.SEARCH_ENGINE === 'sqlite_fts' ? 'sqlite_fts' : 'hybrid';
    const sqlite = wikiSearch?.availability ?? 'disabled';
    const vectors = engine === 'hybrid' && sqlite === 'ready' ? wikiSearch?.getEmbeddingStatus() : undefined;
    const vectorState = vectors
      ? vectors.lastError
        ? 'error'
        : vectors.isBackfilling
          ? 'building'
          : !vectors.enabled
            ? 'disabled'
            : vectors.embeddedChunks
              ? 'ready'
              : 'empty'
      : undefined;
    res.json({ engine, sqlite, vectorState });
  });
  for (const kind of ['confirm', 'snooze', 'cycle'] as const) {
    app.post(`/api/wiki/:id/review/${kind}`, async (req, res, next) => {
      try {
        const days = readReviewCycleDays(req.body?.reviewCycleDays);
        if (kind === 'cycle' && days === undefined)
          throw new WikiError('INVALID_REVIEW_CYCLE', '复核周期须为正整数天数、0 或 null。');
        const page = await wikiStore.review(
          req.params.id,
          validateBaseRevision(req.body?.baseRevision),
          kind === 'cycle' ? { kind, days: days! } : { kind },
        );
        res.json({ ...page, freshness: (await readWikiFreshness(wikiStore, store, [page]))?.[page.id] });
      } catch (error) {
        next(error);
      }
    });
  }
}
app.get('/api/wiki', async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  try {
    const { summary, limit } = req.query;
    if (
      (summary !== undefined && summary !== 'true' && summary !== 'false') ||
      (limit !== undefined && summary !== 'true')
    )
      throw new WikiError('INVALID_QUERY', 'summary 须为 true 或 false，limit 仅适用于 summary=true。');
    if (
      limit !== undefined &&
      (typeof limit !== 'string' || !/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 100)
    )
      throw new WikiError('INVALID_LIMIT', 'limit 须为 1 至 100 的整数。');
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    const metadataOnly = summary === 'true' && !q;
    const [catalog, schema] = await Promise.all([wikiStore.visibleCatalog(metadataOnly), wikiStore.schema()]);
    const pages = catalog.map(({ page }) => page);
    if (category && !schema.categories.some((item) => item.id === category))
      throw new WikiError('INVALID_CATEGORY', 'Wiki 分类无效。');
    const [filtered, categoryCounts] = await Promise.all([
      wikiStore.list({ q, category }, pages, schema),
      wikiStore.categoryCounts(pages, schema),
    ]);
    const matches = limit === undefined ? filtered : filtered.slice(0, Number(limit));
    const freshness = await readWikiFreshness(wikiStore, store, matches);
    const items = freshness ? matches.map((page) => ({ ...page, freshness: freshness[page.id] })) : matches;
    const results =
      summary === 'true'
        ? items.map((page) => {
            const item = { ...page };
            Reflect.deleteProperty(item, 'body');
            return item;
          })
        : items;
    res.json({ items: results, categoryCounts });
  } catch (error) {
    next(error);
  }
});
app.post('/api/wiki', async (req, res, next) => {
  try {
    res.status(201).json(await wikiStore.create(validateWikiInput(req.body)));
  } catch (error) {
    next(error);
  }
});
registerWikiMapRoutes(app, { root, wiki: wikiStore, raws: store });
app.get('/api/wiki/:id/export', async (req, res, next) => {
  try {
    const result = await wikiStore.exportMarkdown(req.params.id);
    if (!result) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: '没有找到这条 Wiki。' } });
      return;
    }
    await assertWikiSourcesAllowed(wikiStore, store, result.record);
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="wiki-${result.record.id}.md"`);
    res.send(result.markdown);
  } catch (error) {
    next(error);
  }
});
app.get('/api/wiki/:id/references', async (req, res, next) => {
  try {
    const page = await wikiStore.get(req.params.id);
    if (page) await assertWikiSourcesAllowed(wikiStore, store, page);
    const items = page ? await wikiStore.references(page.id, true) : [];
    res.json({
      items: [...new Map(items.map((item) => [item.pageId, { id: item.pageId, title: item.title }])).values()],
    });
  } catch (error) {
    next(error);
  }
});
app.get('/api/wiki/:id', async (req, res) => {
  if (!workspaceReadBoundary(req, res)) return;
  try {
    const item = await wikiStore.get(req.params.id);
    if (!item) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: '没有找到这条 Wiki。' } });
      return;
    }
    await assertWikiSourcesAllowed(wikiStore, store, item);
    const links = (await wikiStore.links(item.id, true)).map((link) => ({
      target: link.text,
      status: link.status === 'found' ? 'resolved' : link.status,
      candidates: link.candidates,
    }));
    const freshness = (await readWikiFreshness(wikiStore, store, [item]))?.[item.id];
    const backlinks = await wikiStore.backlinks(item);
    res.json({ ...item, links, backlinks, ...(freshness ? { freshness } : {}) });
  } catch (error) {
    workspaceReadError(res, error);
  }
});
app.put('/api/wiki/:id', async (req, res, next) => {
  try {
    res.json(
      await wikiStore.update(req.params.id, validateBaseRevision(req.body?.baseRevision), validateWikiInput(req.body)),
    );
  } catch (error) {
    next(error);
  }
});
app.delete('/api/wiki/:id', async (req, res, next) => {
  try {
    const result = await wikiStore.delete(req.params.id, validateBaseRevision(req.body?.baseRevision));
    const pages = [
      ...new Map(result.references.map((item) => [item.pageId, { id: item.pageId, title: item.title }])).values(),
    ];
    res.json({ id: result.id, title: result.title, references: pages });
  } catch (error) {
    next(error);
  }
});
registerHomeRoutes(app, {
  root,
  raws: store,
  wiki: wikiStore,
  runner,
  prompts,
  weeklyPlans,
  workItems,
  reminders,
  productBlueprints: {
    listPendingVerifications: () => productBlueprints.listPendingVerifications(),
    async getForAi(id) {
      const result = await visibility.blueprint(id);
      if (result.status !== 'visible') throw new Error('Recent blueprint unavailable');
      return result.value;
    },
  },
  meetings,
  workAnalysis,
});
registerWorkItemRoutes(app, workItems, workAnalysis);
const canWriteWeek = registerWeeklyPlanRoutes(app, weeklyPlans);
registerWorkInsightRoutes(app, workInsights);
registerLearningMapRoutes(app, learningMap);
registerProductBlueprintRoutes(
  app,
  productBlueprints,
  blueprintAiRuns,
  blueprintAiAdoption,
  canWriteWeek,
  workItems,
  blueprintStudio,
);
registerBlueprintSnapshotRoutes(
  app,
  new BlueprintSnapshotStore(root, productBlueprints, store, wikiStore, workItems),
  canWriteWeek,
);
registerB04Routes(app, {
  root,
  rulesDir,
  provider: activeProvider,
  llm,
  runner,
  jobs,
  drafts,
  commits,
  rawStates,
  rawStore: store,
  wikiStore,
});
registerLlmConfigRoutes(
  app,
  configManager,
  async (id) => {
    const { routing } = await loadRouting();
    const endpoint = routing?.[id];
    if (endpoint) return new ProviderRouter({ [id]: endpoint, preferred: endpoint }, llmAttempts);
  },
  llmAttempts,
  async () => llmAttempts.availability(await loadRouting()),
);
registerKnowledgeRoutes(app, {
  root,
  raws: store,
  drafts,
  wiki: wikiStore,
  provider: activeProvider,
  inspections: knowledgeInspections,
  assertSafeEmbeddingQuery,
});
registerAuditRoutes(app, { root, audits, wiki: wikiStore, raws: store, provider: activeProvider });
registerPromptRoutes(app, { store: prompts });
registerPromptAiRoutes(app, promptAi);
registerMeetingRoutes(app, meetings, meetingRawBridge, { store: workItems, meetingQueue });

if (production) {
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: '没有找到这个 API。' } });
  });
  app.use(express.static(dist));
  app.get('/{*uiPath}', (_req, res) => {
    res.sendFile('index.html', { root: dist });
  });
}

app.use(meetingErrorMiddleware);
app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (error instanceof ConfigError) {
    res.status(error.status).json({ error: { code: error.code, message: error.message } });
    return;
  }
  if (error instanceof InputError) {
    res.status(error.status).json({ error: { code: error.code, message: error.message, details: error.details } });
    return;
  }
  if (error instanceof ParseError) {
    res.status(error.status).json({ error: { code: error.code, message: error.message, details: error.details } });
    return;
  }
  if (error instanceof WikiError) {
    res.status(error.status).json({ error: { code: error.code, message: error.message, details: error.details } });
    return;
  }
  // B04 service errors (LLM/Draft/Commit/Job/Storage) share the {code,status,message,details} shape.
  if (
    error &&
    typeof error === 'object' &&
    typeof (error as { code?: unknown }).code === 'string' &&
    typeof (error as { status?: unknown }).status === 'number'
  ) {
    const shaped = error as { code: string; status: number; message?: string; details?: unknown };
    res
      .status(shaped.status)
      .json({ error: { code: shaped.code, message: shaped.message ?? '操作失败。', details: shaped.details } });
    return;
  }
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({
        error: {
          code: 'FILE_TOO_LARGE',
          message: `文件超过 ${MAX_UPLOAD_BYTES / 1024 / 1024} MiB 上限，已在接收阶段拒绝，未保存原件。`,
          details: { retained: false, limitBytes: MAX_UPLOAD_BYTES },
        },
      });
      return;
    }
    res.status(400).json({
      error: {
        code: 'INVALID_UPLOAD',
        message: `上传请求格式不正确（${error.code}）：请使用 multipart/form-data，单文件使用 file，批量使用 files。`,
      },
    });
    return;
  }
  if (
    error instanceof Error &&
    /boundary not found|unexpected end of form|malformed part header|unexpected end of multipart/i.test(error.message)
  ) {
    res.status(400).json({
      error: { code: 'INVALID_UPLOAD', message: '上传请求不是有效的 multipart/form-data，请重新选择文件后重试。' },
    });
    return;
  }
  if (error instanceof SyntaxError && 'body' in error) {
    res.status(400).json({ error: { code: 'INVALID_JSON', message: '请求内容不是有效 JSON。' } });
    return;
  }
  if (
    error &&
    typeof error === 'object' &&
    'type' in error &&
    (error as { type?: string }).type === 'entity.too.large'
  ) {
    res.status(413).json({ error: { code: 'BODY_TOO_LARGE', message: '请求内容过大，请缩短正文后重试。' } });
    return;
  }
  console.error('Request failed:', error instanceof Error ? error.message : 'unknown error');
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: '保存或读取失败，请重试。' } });
});

await wikiAuto.initialize();
await rawIngest.initialize();
const server = app.listen(port, host);
await new Promise<void>((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
automation.start();
pipeline.start();
console.log(`FMCG AI PM Workspace API: http://${host}:${port} (data: ${root})`);

const shutdown = async () => {
  pipeline.stop();
  await Promise.all([
    rawIngest.stop(),
    automation.stop(),
    new Promise<void>((resolve) => server.close(() => resolve())),
  ]);
  // Other workspace services may still be finishing accepted background work.
  // The process exit hook releases the metadata once those writers have drained.
};
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    void shutdown().catch(() => {
      process.exitCode = 1;
    });
  });
}
