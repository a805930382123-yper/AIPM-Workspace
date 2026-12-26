import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { recordRecentTarget } from './home/recentTargets';
import { SlidingIndicator } from '../motion';
import {
  WikiQuestionPanel,
  type ExternalWikiAnswer,
  type ExternalWikiQuestion,
  type RawCitationTarget,
} from '../components/WikiQuestionPanel';
import { WikiReviewDrawer } from '../components/WikiReview';
import type { ExtractionJob, Raw, RawListItem, RawProcessingState, Stats } from '../api';
import {
  createIngestedRaw,
  getWikiAutoPolicy,
  importRawContent,
  importRawFile,
  listDeferredWikiMaintenance,
  listKnowledgeAnswers,
  listRawPipelineStatuses,
  listRecentWikiMaintenance,
  rawIndexStatus,
  retryRawPipeline,
  rollbackWikiMaintenance,
  type AutoWikiPolicy,
  type RawPipelineStatus,
  type WikiMaintenanceOutcome,
} from '../api/wiki';
import type { KnowledgeAnswerSummary } from '../../services/llm/knowledge-answers';
import { startVisibilityPolling } from '../hooks/visibilityPolling';
import '../wiki.css';
import { useWikiWorkspace } from './wiki/useWikiWorkspace';
import { useWikiLearningMap } from './wiki/useWikiLearningMap';
import { WikiOverview } from './wiki/WikiOverview';
import { WikiDeleteDialog } from './wiki/WikiDeleteDialog';
import { WikiHub, type WikiHubImport } from './wiki/WikiHub';
import { WikiMapView } from './wiki/WikiMapView';
import { WikiManagePanel } from './wiki/WikiManagePanel';
import { wikiViews, type WikiCheckEntry, type WikiRouteEntry, type WikiSubView } from './wiki/wikiShared';
import type { RawPageProps } from './raw/useRawSelection';
import { WikiMetricCompare, type MetricComparePrefill } from './wiki/WikiMetricCompare';
import type { LearningStepId } from '../../services/wiki/learning-map';

export type { WikiCheckEntry } from './wiki/wikiShared';

const EmbeddedRawPage = lazy(() => import('./RawPage').then(({ RawPage }) => ({ default: RawPage })));
const emptyRaws: RawListItem[] = [];

type WikiSummarySource = {
  raws: RawListItem[];
  stats: Stats;
  loading: boolean;
  error: string;
  revision: number;
};

export function WikiPage({
  entry,
  onViewChange,
  onOpenRaw,
  onChanged,
  initialOpenId,
  initialAudit,
  initialCheck,
  onInitialAuditHandled,
  onInitialOpenHandled,
  processing = {},
  onJobStarted,
  navigationGeneration = 0,
  onOpenDraft,
  onOpenWorkflow,
  onOpenSettings,
  onOpenSpace,
  onImport,
  summary,
  rawPageProps,
}: {
  entry?: WikiRouteEntry;
  onViewChange?: (entry: WikiRouteEntry) => void;
  onOpenRaw: (id: string, target?: RawCitationTarget) => void;
  onChanged: () => void | Promise<void>;
  initialOpenId?: string | null;
  initialAudit?: { wikiId: string; auditId: string; revision: number; wikiRevision: number } | null;
  initialCheck?: WikiCheckEntry | null;
  onInitialAuditHandled?: () => void;
  onInitialOpenHandled?: () => void;
  processing?: Record<string, RawProcessingState>;
  onJobStarted?: (job: ExtractionJob, pageGeneration?: number) => void;
  navigationGeneration?: number;
  onOpenDraft?: (id: string) => void;
  onOpenWorkflow?: (id: string) => void;
  onOpenSettings?: () => void;
  onOpenSpace?: (id: string) => void;
  onImport?: () => void;
  summary?: WikiSummarySource;
  rawPageProps?: RawPageProps;
}) {
  const learning = useWikiLearningMap();
  const { recordLastRead, refresh: refreshLearningMap } = learning;
  const learningRefreshRef = useRef(refreshLearningMap);
  const onChangedRef = useRef(onChanged);
  useEffect(() => {
    learningRefreshRef.current = refreshLearningMap;
    onChangedRef.current = onChanged;
  }, [refreshLearningMap, onChanged]);
  const handleWikiChanged = useCallback(() => {
    onChangedRef.current();
    void learningRefreshRef.current();
  }, []);
  const pendingLastReadRef = useRef<{ stepId: LearningStepId; wikiId: string; afterLoadSeq: number } | null>(null);
  const handleDetailLoadError = useCallback(() => {
    pendingLastReadRef.current = null;
  }, []);
  const stockoutBridgeGenRef = useRef(0);
  const stockoutAbortRef = useRef<AbortController | null>(null);
  const [stockoutBusy, setStockoutBusy] = useState(false);
  const cancelStockoutRead = useCallback(() => {
    stockoutBridgeGenRef.current += 1;
    stockoutAbortRef.current?.abort();
    stockoutAbortRef.current = null;
  }, []);
  const cancelStockoutContinuation = useCallback(() => {
    cancelStockoutRead();
    setStockoutBusy(false);
  }, [cancelStockoutRead]);
  const workspace = useWikiWorkspace({
    entry,
    onViewChange,
    rawSummaries: summary?.raws,
    summaryRevision: summary?.revision,
    onChanged: handleWikiChanged,
    onDetailLoadError: handleDetailLoadError,
    onNavigation: cancelStockoutContinuation,
    initialOpenId,
    initialCheck,
    onInitialAuditHandled,
    onInitialOpenHandled,
    processing,
    onJobStarted,
    navigationGeneration,
    onOpenDraft,
  });
  const {
    activeSubView,
    hasOpenedAsk,
    manageView,
    switchManageView,
    initialInspectionId,
    initialCheckTab,
    schema,
    reviewOpen,
    setReviewOpen,
    reviewChange,
    items,
    selectedId,
    detailLoadSeq,
    lintResult,
    lintBusy,
    lintError,
    busy,
    runLint,
    openLintEditor,
    openWiki,
    applyReview,
    switchSubView,
    startCreate,
    deleteTarget,
    deleteReferences,
    setDeleteTarget,
    confirmDelete,
    chooseItem,
    categoryCounts,
  } = workspace;
  const detailLoadSeqRef = useRef(detailLoadSeq);
  useEffect(() => {
    detailLoadSeqRef.current = detailLoadSeq;
  }, [detailLoadSeq]);
  const openedId =
    activeSubView === 'overview' && !workspace.form && workspace.selected?.id === selectedId ? selectedId : null;
  const [stockoutHint, setStockoutHint] = useState('');

  useLayoutEffect(() => {
    setStockoutBusy(false);
    return cancelStockoutRead;
  }, [activeSubView, entry, initialCheck, initialOpenId, navigationGeneration, cancelStockoutRead]);

  useEffect(() => {
    if (openedId) recordRecentTarget('wiki', openedId);
  }, [openedId]);

  const [hasOpenedOverview, setHasOpenedOverview] = useState(activeSubView === 'overview');
  useEffect(() => {
    if (activeSubView === 'overview') setHasOpenedOverview(true);
  }, [activeSubView]);
  const showHub = activeSubView === 'hub';
  const showMaintenance = activeSubView === 'manage' && manageView === 'overview';
  const showSummaries = showHub || showMaintenance;
  const raws = summary ? workspace.raws : emptyRaws;
  const [recent, setRecent] = useState<WikiMaintenanceOutcome[]>([]);
  const [deferred, setDeferred] = useState<WikiMaintenanceOutcome[]>([]);
  const [answers, setAnswers] = useState<KnowledgeAnswerSummary[]>([]);
  const [policy, setPolicy] = useState<AutoWikiPolicy | null>(null);
  const [metadataLoading, setMetadataLoading] = useState(true);
  const [metadataErrors, setMetadataErrors] = useState<string[]>([]);
  const [metadataRevision, setMetadataRevision] = useState(0);
  const [settledSummaryRevision, setSettledSummaryRevision] = useState<number | null>(null);
  const [pipeline, setPipeline] = useState<Record<string, RawPipelineStatus>>({});
  const [pipelineError, setPipelineError] = useState('');
  const refreshMetadata = () => setMetadataRevision((value) => value + 1);
  const refreshLocalOverview = () => {
    refreshMetadata();
    workspace.retryList();
    void refreshLearningMap();
  };
  const refreshOverview = () => {
    refreshLocalOverview();
    void onChanged();
  };
  const refreshOnConvergence = useRef(refreshLocalOverview);
  useLayoutEffect(() => {
    refreshOnConvergence.current = () => {
      const revision = summary?.revision;
      if (revision === undefined) {
        refreshLocalOverview();
        return;
      }
      void Promise.resolve()
        .then(onChanged)
        .catch(() => undefined)
        .then(() => setSettledSummaryRevision(revision));
    };
  });
  useEffect(() => {
    if (settledSummaryRevision === null) return;
    setSettledSummaryRevision(null);
    // The parent can queue its revision update before its promise settles.
    if (summary?.revision === settledSummaryRevision) refreshLocalOverview();
    else void refreshLearningMap();
  }, [refreshLearningMap, refreshLocalOverview, settledSummaryRevision, summary?.revision]);
  useEffect(() => {
    if (!showSummaries) return;
    const controller = new AbortController();
    const { signal } = controller;
    setMetadataLoading(true);
    setMetadataErrors([]);
    void Promise.allSettled([
      listRecentWikiMaintenance(6, signal),
      listDeferredWikiMaintenance(signal),
      showHub ? listKnowledgeAnswers(5, signal) : Promise.resolve(null),
      showMaintenance ? getWikiAutoPolicy(signal) : Promise.resolve(null),
    ]).then(([recentResult, deferredResult, answersResult, policyResult]) => {
      if (signal.aborted) return;
      const failures: string[] = [];
      if (recentResult.status === 'fulfilled') setRecent(recentResult.value.items);
      else failures.push('最近自动维护记录读取失败。');
      if (deferredResult.status === 'fulfilled') setDeferred(deferredResult.value.items);
      else failures.push('暂缓记录读取失败。');
      if (answersResult.status === 'fulfilled') {
        if (answersResult.value) setAnswers(answersResult.value.items);
      } else failures.push('最近问答读取失败。');
      if (policyResult.status === 'fulfilled') {
        if (policyResult.value) setPolicy(policyResult.value.policy);
      } else failures.push('自动维护策略读取失败。');
      setMetadataErrors(failures);
      setMetadataLoading(false);
    });
    return () => controller.abort();
  }, [showSummaries, showHub, showMaintenance, metadataRevision, summary?.revision]);

  const hasRaws = raws.length > 0;
  const wasRunningRef = useRef(false);
  useEffect(() => {
    if (!showSummaries || !hasRaws) return;
    const stop = startVisibilityPolling(async (signal) => {
      try {
        const { items } = await listRawPipelineStatuses(signal);
        if (signal.aborted) return;
        setPipeline(Object.fromEntries(items.map((item) => [item.rawId, item])));
        setPipelineError('');
        const running = items.some(pipelineRunning);
        const finished = wasRunningRef.current && !running;
        wasRunningRef.current = running;
        if (!running) stop();
        if (finished) refreshOnConvergence.current();
      } catch {
        if (signal.aborted) return;
        setPipelineError('资料处理状态读取失败。');
        stop();
      }
    }, 4000);
    return stop;
  }, [showSummaries, hasRaws, metadataRevision, summary?.revision]);

  const [maintenanceBusy, setMaintenanceBusy] = useState<string | null>(null);
  const [maintenanceError, setMaintenanceError] = useState('');
  const [maintenanceNotice, setMaintenanceNotice] = useState('');
  const runMaintenanceAction = async (id: string, action: 'retry' | 'rollback') => {
    if (maintenanceBusy) return;
    setMaintenanceBusy(id);
    setMaintenanceError('');
    setMaintenanceNotice('');
    try {
      if (action === 'retry') {
        const next = await retryRawPipeline(id, 'wiki_maintenance');
        setPipeline((current) => ({ ...current, [id]: next }));
        setMaintenanceNotice('已提交 Wiki 维护重试。');
      } else {
        const { writeToken } = await getWikiAutoPolicy();
        await rollbackWikiMaintenance(id, writeToken);
        setMaintenanceNotice('已撤回本次自动写入。');
        handleWikiChanged();
      }
    } catch (error) {
      setMaintenanceError(error instanceof Error ? error.message : '维护操作失败，请刷新后重试。');
    } finally {
      setMaintenanceBusy(null);
      refreshMetadata();
    }
  };

  const signalId = useRef(0);
  const [externalQuestion, setExternalQuestion] = useState<ExternalWikiQuestion | null>(null);
  const [externalAnswer, setExternalAnswer] = useState<ExternalWikiAnswer | null>(null);
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const saving = useRef(false);
  const [pendingQuestion, setPendingQuestion] = useState<{ raw: Raw; question: string } | null>(null);
  const hubVisit = useRef(0);
  useLayoutEffect(() => {
    setPendingQuestion(null);
    setSubmitError('');
    return () => {
      hubVisit.current += 1;
    };
  }, [showHub, navigationGeneration]);
  // The question signal is created only after a successful local index read or explicit text submission.
  const sendQuestion = (question: string, autoSubmit = true) => {
    if (question.length > 8000) {
      setSubmitError('问题最多 8000 字符，可以缩短问题或将全文存为资料。');
      return;
    }
    setExternalAnswer(null);
    setExternalQuestion({ id: ++signalId.current, question, autoSubmit });
    switchSubView('ask');
  };
  const submitMaterial = async (source: WikiHubImport | { body: string }, question?: string) => {
    if (saving.current || pendingQuestion) return;
    if (question && question.length > 8000) {
      setSubmitError('问题最多 8000 字符。');
      return;
    }
    saving.current = true;
    setSubmitting(true);
    setSubmitError('');
    const visit = hubVisit.current;
    const commitRaw = rawPageProps?.onCommitted;
    let saved: Raw | undefined;
    try {
      if ('file' in source) {
        const fileName = source.file.name.slice(0, 300);
        saved = (await importRawFile(source.file, { title: fileName, sourceName: fileName, sourceType: 'other' })).raw;
      } else if ('url' in source) {
        saved = (await importRawContent({ metadata: { url: source.url, sourceType: 'article' } })).raw;
      } else {
        saved = await createIngestedRaw({
          title: source.body.trim().split(/\r?\n/, 1)[0].slice(0, 100),
          sourceName: 'Wiki资料库',
          sourceType: 'note',
          body: source.body,
        });
      }
      if (commitRaw) await commitRaw(saved);
      else onChanged();
      if (visit !== hubVisit.current) return;
      if (question) setPendingQuestion({ raw: saved, question });
      else onOpenRaw(saved.id);
    } catch (error) {
      if (visit === hubVisit.current) {
        const message = error instanceof Error ? error.message : '无法导入资料。';
        setSubmitError(saved ? '资料已保存，后续操作失败。' + message : message);
      }
    } finally {
      saving.current = false;
      setSubmitting(false);
    }
  };
  // Keep the polling subscription tied to the saved material, even while other overview data refreshes.
  const submitIndexedQuestion = useRef(sendQuestion);
  useLayoutEffect(() => {
    submitIndexedQuestion.current = sendQuestion;
  });
  useEffect(() => {
    if (!showHub || !pendingQuestion) return;
    const { raw, question } = pendingQuestion;
    let attempts = 0;
    return startVisibilityPolling(async (signal) => {
      try {
        const status = await rawIndexStatus(raw.id, signal);
        if (signal.aborted) return;
        const sameBody = status.bodySha256 === raw.bodySha256 && status.bodyRevision === (raw.bodyRevision ?? 0);
        if (sameBody && status.ftsStatus === 'ready') {
          setPendingQuestion(null);
          submitIndexedQuestion.current(question);
        } else if (sameBody && status.ftsStatus === 'empty_body') {
          throw new Error('资料已保存，但没有可检索正文。可在原始资料中继续处理后再提问。');
        } else if (sameBody && status.ftsStatus === 'failed') {
          throw new Error('资料已保存，但本地索引失败。' + (status.error?.message ?? '可在原始资料中重试索引。'));
        } else if (++attempts >= 60) {
          throw new Error('资料已保存，仍在等待本地索引。可打开原始资料查看进度。');
        }
      } catch (error) {
        if (signal.aborted) return;
        setPendingQuestion(null);
        setSubmitError(error instanceof Error ? error.message : '资料已保存，无法读取本地索引状态。');
      }
    }, 1000);
  }, [showHub, pendingQuestion]);
  const openImport = () => {
    if (!rawPageProps) {
      onImport?.();
      return;
    }
    if (activeSubView !== 'raw') switchSubView('raw');
    rawPageProps.onOpenImport();
  };
  const selectCategory = (id: string) => {
    workspace.updateQuery('');
    workspace.updateCategory(id);
    switchSubView('overview');
  };
  const checkEntry = initialCheck ?? entry?.check;
  const selectedMainTab = wikiViews.some(({ key }) => key === activeSubView) ? activeSubView : 'hub';

  // Persist lastRead only after a fresh GET /api/wiki/:id succeeded (detailLoadSeq > afterLoadSeq)
  // and the page is still the active selection in overview without an open editor; otherwise drop immediately.
  useEffect(() => {
    const pending = pendingLastReadRef.current;
    if (!pending) return;
    if (activeSubView !== 'overview' || workspace.form !== null) {
      pendingLastReadRef.current = null;
      return;
    }
    if (selectedId && selectedId !== pending.wikiId) {
      pendingLastReadRef.current = null;
      return;
    }
    if (openedId && openedId === pending.wikiId && detailLoadSeq > pending.afterLoadSeq) {
      pendingLastReadRef.current = null;
      void recordLastRead(pending.stepId, pending.wikiId);
    }
  }, [openedId, selectedId, activeSubView, workspace.form, detailLoadSeq, recordLastRead]);

  // FMCG01: the 口径对比 workbench mounts lazily on first use and then stays mounted so manual framing survives tab switches.
  const [hasOpenedMetricCompare, setHasOpenedMetricCompare] = useState(activeSubView === 'metric-compare');
  useEffect(() => {
    if (activeSubView === 'metric-compare') setHasOpenedMetricCompare(true);
  }, [activeSubView]);
  const [metricPrefill, setMetricPrefill] = useState<MetricComparePrefill | null>(null);
  const prefillNonce = useRef(0);

  useEffect(() => {
    const onSourceRevoked = () => {
      cancelStockoutContinuation();
      pendingLastReadRef.current = null;
      setMetricPrefill(null);
      setStockoutHint('');
    };
    window.addEventListener('workspace-source-revoked', onSourceRevoked);
    return () => window.removeEventListener('workspace-source-revoked', onSourceRevoked);
  }, [cancelStockoutContinuation]);

  const selectView = (view: WikiSubView) => {
    if (view !== 'overview') pendingLastReadRef.current = null;
    switchSubView(view);
  };
  const compareMetric = (item: { id: string; title: string }) => {
    pendingLastReadRef.current = null;
    prefillNonce.current += 1;
    setMetricPrefill({ id: item.id, title: item.title, nonce: prefillNonce.current });
    selectView('metric-compare');
  };
  const openLearningItem = (stepId: LearningStepId, wikiId: string) => {
    setStockoutHint('');
    pendingLastReadRef.current = { stepId, wikiId, afterLoadSeq: detailLoadSeqRef.current };
    openWiki(wikiId, undefined, { forceReload: true });
  };
  const continueStockoutCase = async () => {
    cancelStockoutRead();
    const controller = new AbortController();
    stockoutAbortRef.current = controller;
    const gen = stockoutBridgeGenRef.current;
    setStockoutBusy(true);
    try {
      const latest = await learning.refresh(controller.signal);
      if (gen !== stockoutBridgeGenRef.current || controller.signal.aborted) return;
      stockoutAbortRef.current = null;
      if (latest?.stockoutTarget) {
        setStockoutHint('');
        pendingLastReadRef.current = {
          stepId: 'stockout-case',
          wikiId: latest.stockoutTarget.wikiId,
          afterLoadSeq: detailLoadSeqRef.current,
        };
        openWiki(latest.stockoutTarget.wikiId, undefined, { forceReload: true, focusDetail: false });
        learning.focusStep('stockout-case');
      } else if (latest) {
        pendingLastReadRef.current = null;
        switchSubView('overview');
        learning.focusStep('stockout-case');
        setStockoutHint('当前“缺货案例”步骤暂无可读材料，可按需补充第一篇案例');
      } else {
        pendingLastReadRef.current = null;
        switchSubView('overview');
        learning.setExpanded(true);
      }
    } finally {
      if (gen === stockoutBridgeGenRef.current) setStockoutBusy(false);
    }
  };
  const handleReviewed = useCallback(
    (page: Parameters<typeof applyReview>[0]) => {
      applyReview(page);
      void learningRefreshRef.current();
    },
    [applyReview],
  );
  const consumePrefill = useCallback(() => setMetricPrefill(null), []);
  return (
    <div className="page wiki-page">
      <div className="page-heading wiki-heading">
        <h1>Wiki资料库</h1>
        <div className="wiki-navigation">
          <div
            className="wiki-view-tabs"
            role="tablist"
            aria-label="Wiki资料库视图"
            onKeyDown={(event) => {
              const index = wikiViews.findIndex((view) => view.key === selectedMainTab);
              const last = wikiViews.length - 1;
              const next =
                event.key === 'ArrowRight'
                  ? (index + 1) % wikiViews.length
                  : event.key === 'ArrowLeft'
                    ? (index + last) % wikiViews.length
                    : event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? last
                        : -1;
              if (next < 0) return;
              event.preventDefault();
              selectView(wikiViews[next].key);
              event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
            }}
          >
            {wikiViews.map(({ key, label }) => (
              <button
                type="button"
                role="tab"
                key={key}
                id={'wiki-tab-' + key}
                aria-selected={activeSubView === key}
                aria-controls={'wiki-view-' + key}
                tabIndex={selectedMainTab === key ? 0 : -1}
                onClick={() => selectView(key)}
              >
                {activeSubView === key && <SlidingIndicator layoutId="wiki-view" />}
                <span className="tab-label">{label}</span>
              </button>
            ))}
          </div>
          <div className="wiki-create-action">
            <div className="wiki-utility-actions" role="group" aria-label="Wiki 工具">
              <button
                type="button"
                id="wiki-tab-metric-compare"
                className="secondary-button"
                aria-controls="wiki-view-metric-compare"
                aria-pressed={activeSubView === 'metric-compare'}
                onClick={() => selectView('metric-compare')}
              >
                口径对比
              </button>
              <button
                type="button"
                className="secondary-button"
                aria-pressed={activeSubView === 'manage'}
                onClick={() => selectView('manage')}
              >
                管理
              </button>
            </div>
            <button type="button" className="secondary-button" onClick={openImport}>
              <span aria-hidden="true">＋</span> 导入资料
            </button>
            <button className="secondary-button" onClick={() => startCreate()}>
              <span aria-hidden="true">＋</span> 手动创建 Wiki
            </button>
          </div>
        </div>
      </div>

      <div role="tabpanel" id="wiki-view-hub" aria-labelledby="wiki-tab-hub" hidden={!showHub}>
        {showHub && (
          <WikiHub
            recentImports={raws
              .filter((raw) => raw.origin === undefined)
              .sort((a, b) => b.importedAt.localeCompare(a.importedAt))
              .slice(0, 6)
              .map((raw) => ({ raw, pipeline: pipeline[raw.id] }))}
            recentUpdates={[
              ...new Map(
                [
                  ...items.map(({ id, title, updated }) => ({ id, title, updatedAt: updated })),
                  ...recent.flatMap((outcome) =>
                    outcome.status === 'rolled_back'
                      ? []
                      : outcome.targetPages.map(({ id, title }) => ({
                          id,
                          title,
                          updatedAt: outcome.completedAt ?? outcome.createdAt,
                        })),
                  ),
                ]
                  .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
                  .map((item) => [item.id, item]),
              ).values(),
            ]
              .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
              .slice(0, 6)}
            recentMaintenance={recent}
            topics={Object.entries(categoryCounts).map(([id, count]) => ({
              id,
              count,
              label: schema?.categories.find((category) => category.id === id)?.label ?? id,
            }))}
            recentAnswers={answers}
            stats={
              summary && !summary.loading
                ? {
                    rawCount: summary.stats.rawCount,
                    wikiCount:
                      !workspace.loading && !workspace.listError
                        ? Object.values(categoryCounts).reduce((sum, count) => sum + count, 0)
                        : summary.stats.wikiCount,
                    processingCount: new Set([
                      ...Object.values(pipeline)
                        .filter(pipelineRunning)
                        .map((item) => item.rawId),
                      ...Object.values(processing)
                        .filter((item) => item.status === 'processing')
                        .map((item) => item.rawId),
                    ]).size,
                    deferredCount: deferred.length,
                  }
                : null
            }
            loading={workspace.loading || metadataLoading || !!summary?.loading}
            errors={[
              ...new Set([summary?.error ?? '', workspace.listError, pipelineError, ...metadataErrors].filter(Boolean)),
            ]}
            submitting={submitting || !!pendingQuestion}
            submitError={submitError}
            submitNotice={submitting ? '正在保存资料…' : pendingQuestion ? '资料已保存，正在等待本地检索索引…' : ''}
            onRetry={refreshOverview}
            onAsk={sendQuestion}
            onImport={submitMaterial}
            onImportAndAsk={submitMaterial}
            onSaveMaterial={(body) => submitMaterial({ body })}
            onOpenImport={openImport}
            onOpenRaw={onOpenRaw}
            onOpenWiki={openWiki}
            onSelectCategory={selectCategory}
            learningSummary={learning.map?.summary}
            onOpenLearningPath={() => {
              switchSubView('overview');
              learning.setExpanded(true);
            }}
            onOpenMap={() => switchSubView('map')}
            onOpenAnswer={(answerId) => {
              setExternalQuestion(null);
              setExternalAnswer({ id: ++signalId.current, answerId });
              switchSubView('ask');
            }}
          />
        )}
      </div>
      <div role="tabpanel" id="wiki-view-ask" aria-labelledby="wiki-tab-ask" hidden={activeSubView !== 'ask'}>
        {hasOpenedAsk && (
          <WikiQuestionPanel
            active={activeSubView === 'ask'}
            onOpenWiki={openWiki}
            onOpenRaw={onOpenRaw}
            onOpenDraft={(id) => onOpenDraft?.(id)}
            reviewChange={reviewChange}
            onReviewed={handleReviewed}
            onChanged={refreshOverview}
            availableRaws={raws.filter((raw) => raw.origin === undefined)}
            availableWikis={items}
            availableCategories={schema?.categories}
            externalQuestion={externalQuestion}
            externalAnswer={externalAnswer}
            onExternalQuestionHandled={(id) => setExternalQuestion((current) => (current?.id === id ? null : current))}
            onExternalAnswerHandled={(id) => setExternalAnswer((current) => (current?.id === id ? null : current))}
          />
        )}
      </div>
      <div
        role="tabpanel"
        id="wiki-view-overview"
        aria-labelledby="wiki-tab-overview"
        hidden={activeSubView !== 'overview'}
      >
        {(hasOpenedOverview || activeSubView === 'overview') && (
          <WikiOverview
            workspace={workspace}
            learning={learning}
            stockoutHint={stockoutHint}
            onClearStockoutHint={() => setStockoutHint('')}
            onOpenLearningItem={openLearningItem}
            onOpenWorkflow={onOpenWorkflow}
            onOpenDraft={onOpenDraft}
            onOpenRaw={onOpenRaw}
            onChanged={handleWikiChanged}
            onReviewed={handleReviewed}
            initialAudit={initialAudit}
            onCompareMetric={compareMetric}
            onOpenSpace={activeSubView === 'overview' ? onOpenSpace : undefined}
          />
        )}
      </div>
      <div role="tabpanel" id="wiki-view-raw" aria-labelledby="wiki-tab-raw" hidden={activeSubView !== 'raw'}>
        {activeSubView === 'raw' && rawPageProps && (
          <Suspense fallback={<p role="status">正在读取原始资料…</p>}>
            <EmbeddedRawPage
              {...rawPageProps}
              onOpenSpace={onOpenSpace}
              embedded
              onBackToWiki={entry?.returnToWiki ? () => window.history.back() : undefined}
              onOpenAsk={(raw) => sendQuestion('请基于《' + raw.title + '》这份资料，', false)}
            />
          </Suspense>
        )}
      </div>
      <div role="tabpanel" id="wiki-view-map" aria-labelledby="wiki-tab-map" hidden={activeSubView !== 'map'}>
        {activeSubView === 'map' && (
          <>
            {(workspace.listError || workspace.error) && <p role="alert">{workspace.listError || workspace.error}</p>}
            <WikiMapView
              schema={schema}
              items={items}
              categoryCounts={categoryCounts}
              onOpenWiki={openWiki}
              onSelectCategory={selectCategory}
              onOpenRaw={onOpenRaw}
              onMapChanged={refreshOverview}
            />
          </>
        )}
      </div>
      <WikiManagePanel
        active={activeSubView === 'manage'}
        view={manageView}
        onViewChange={switchManageView}
        focusedView={checkEntry?.view}
        focusRef={initialCheckTab}
        policy={policy}
        recent={recent}
        deferred={deferred}
        pipeline={pipeline}
        additionalRetries={raws.filter(
          (raw) =>
            pipeline[raw.id]?.availableActions.includes('retry_wiki_maintenance') &&
            !recent.some(({ rawId }) => rawId === raw.id) &&
            !deferred.some(({ rawId }) => rawId === raw.id),
        )}
        loading={metadataLoading}
        errors={[...metadataErrors, maintenanceError, pipelineError, workspace.extractError].filter(Boolean)}
        notice={maintenanceNotice}
        busyId={maintenanceBusy}
        onReload={refreshMetadata}
        onOpenSettings={onOpenSettings}
        onOpenRaw={onOpenRaw}
        onOpenWiki={openWiki}
        onRetryMaintenance={(id) => void runMaintenanceAction(id, 'retry')}
        onRollback={(id) => void runMaintenanceAction(id, 'rollback')}
        onOpenReview={schema?.freshnessEnabled ? () => setReviewOpen(true) : undefined}
        lint={{
          result: lintResult,
          busy: lintBusy,
          error: lintError,
          editingDisabled: busy,
          onRun: () => void runLint(),
          onEdit: openLintEditor,
        }}
        inspection={{
          items,
          currentWikiId: selectedId,
          initialInspectionId,
          onOpenWiki: openWiki,
          onOpenRaw,
          onOpenDraft: (id) => onOpenDraft?.(id),
        }}
        generator={{ workspace, onImport: openImport }}
        pendingDrafts={workspace.pendingDrafts}
        pendingWorkflows={workspace.pendingWorkflows}
        onOpenDraft={onOpenDraft}
        onOpenWorkflow={onOpenWorkflow}
      />
      <div
        role="region"
        id="wiki-view-metric-compare"
        aria-labelledby="wiki-tab-metric-compare"
        hidden={activeSubView !== 'metric-compare'}
      >
        {(hasOpenedMetricCompare || activeSubView === 'metric-compare') && (
          <WikiMetricCompare
            prefill={metricPrefill}
            onPrefillConsumed={consumePrefill}
            onContinueStockoutCase={() => void continueStockoutCase()}
            stockoutBusy={stockoutBusy}
          />
        )}
      </div>
      {schema?.freshnessEnabled && reviewOpen && (
        <WikiReviewDrawer onClose={() => setReviewOpen(false)} onOpenWiki={openWiki} onReviewed={handleReviewed} />
      )}
      {deleteTarget && (
        <WikiDeleteDialog
          item={deleteTarget}
          references={deleteReferences}
          busy={busy}
          onClose={() => setDeleteTarget(null)}
          onConfirm={() => void confirmDelete()}
          onOpenReference={(id) => {
            setDeleteTarget(null);
            chooseItem(id);
          }}
        />
      )}
    </div>
  );
}

function pipelineRunning(item: RawPipelineStatus) {
  return (
    item.indexStatus.ftsStatus === 'pending' ||
    item.noteStatus === 'queued' ||
    item.noteStatus === 'running' ||
    item.wikiMaintenanceStatus === 'queued' ||
    item.wikiMaintenanceStatus === 'running'
  );
}
