import { useCallback, useEffect, useRef, useState } from 'react';
import { recordRecentTarget } from './home/recentTargets';
import { SlidingIndicator } from '../motion';
import { WikiInspectionPanel } from '../components/WikiInspectionPanel';
import { WikiQuestionPanel, type RawCitationTarget } from '../components/WikiQuestionPanel';
import { WikiLintPanel } from '../components/WikiLintPanel';
import { WikiReviewDrawer } from '../components/WikiReview';
import type { ExtractionJob, RawProcessingState } from '../api';
import '../wiki.css';
import { useWikiWorkspace } from './wiki/useWikiWorkspace';
import { useWikiLearningMap } from './wiki/useWikiLearningMap';
import { WikiOverview } from './wiki/WikiOverview';
import { WikiRawGenerator } from './wiki/WikiRawGenerator';
import { WikiDeleteDialog } from './wiki/WikiDeleteDialog';
import { wikiViews, type WikiCheckEntry, type WikiSubView } from './wiki/wikiShared';
import { WikiMetricCompare, type MetricComparePrefill } from './wiki/WikiMetricCompare';
import type { LearningStepId } from '../../services/wiki/learning-map';

export type { WikiCheckEntry } from './wiki/wikiShared';

export function WikiPage({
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
  onImport,
}: {
  onOpenRaw: (id: string, target?: RawCitationTarget) => void;
  onChanged: () => void;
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
  onImport?: () => void;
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
  const workspace = useWikiWorkspace({
    onChanged: handleWikiChanged,
    onDetailLoadError: handleDetailLoadError,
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
    hasOpenedInspection,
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
  } = workspace;
  const detailLoadSeqRef = useRef(detailLoadSeq);
  useEffect(() => {
    detailLoadSeqRef.current = detailLoadSeq;
  }, [detailLoadSeq]);
  const openedId =
    activeSubView === 'overview' && !workspace.form && workspace.selected?.id === selectedId ? selectedId : null;
  const stockoutBridgeGenRef = useRef(0);
  const [stockoutHint, setStockoutHint] = useState('');
  const [stockoutBusy, setStockoutBusy] = useState(false);

  useEffect(() => {
    if (openedId) recordRecentTarget('wiki', openedId);
  }, [openedId]);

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
  const [hasOpenedMetricCompare, setHasOpenedMetricCompare] = useState(false);
  const [metricPrefill, setMetricPrefill] = useState<MetricComparePrefill | null>(null);
  const prefillNonce = useRef(0);

  useEffect(() => {
    const onSourceRevoked = () => {
      stockoutBridgeGenRef.current += 1;
      pendingLastReadRef.current = null;
      setMetricPrefill(null);
      setStockoutHint('');
      setStockoutBusy(false);
    };
    window.addEventListener('workspace-source-revoked', onSourceRevoked);
    return () => window.removeEventListener('workspace-source-revoked', onSourceRevoked);
  }, []);

  const selectView = (view: WikiSubView) => {
    if (view !== 'overview') pendingLastReadRef.current = null;
    if (view === 'metric-compare') setHasOpenedMetricCompare(true);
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
    const gen = ++stockoutBridgeGenRef.current;
    setStockoutBusy(true);
    try {
      const latest = await learning.refresh();
      if (gen !== stockoutBridgeGenRef.current) return;
      if (latest?.stockoutTarget) {
        setStockoutHint('');
        pendingLastReadRef.current = {
          stepId: 'stockout-case',
          wikiId: latest.stockoutTarget.wikiId,
          afterLoadSeq: detailLoadSeqRef.current,
        };
        openWiki(latest.stockoutTarget.wikiId, undefined, { forceReload: true });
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
        <h1>知识库</h1>
        <div className="wiki-navigation">
          <div
            className="wiki-view-tabs"
            role="tablist"
            aria-label="知识库视图"
            onKeyDown={(event) => {
              const index = wikiViews.findIndex((view) => view.key === activeSubView);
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
                id={`wiki-tab-${key}`}
                ref={initialCheck?.view === key ? initialCheckTab : undefined}
                aria-selected={activeSubView === key}
                aria-controls={`wiki-view-${key}`}
                tabIndex={activeSubView === key ? 0 : -1}
                onClick={() => selectView(key)}
              >
                {activeSubView === key && <SlidingIndicator layoutId="wiki-view" />}
                <span className="tab-label">{label}</span>
              </button>
            ))}
          </div>
          <div className="wiki-create-action">
            {schema?.freshnessEnabled && (
              <button
                type="button"
                className="secondary-button"
                aria-haspopup="dialog"
                onClick={() => setReviewOpen(true)}
              >
                复核工作台
              </button>
            )}
            <button className="secondary-button" onClick={() => startCreate()} disabled={!schema}>
              <span aria-hidden="true">＋</span> 手动创建 Wiki
            </button>
          </div>
        </div>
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
          />
        )}
      </div>
      <div
        role="tabpanel"
        id="wiki-view-active-check"
        aria-labelledby="wiki-tab-active-check"
        hidden={activeSubView !== 'active-check'}
      >
        {hasOpenedInspection && (
          <WikiInspectionPanel
            items={items}
            currentWikiId={selectedId}
            initialInspectionId={initialInspectionId}
            onOpenWiki={openWiki}
            onOpenRaw={onOpenRaw}
            onOpenDraft={(id) => onOpenDraft?.(id)}
          />
        )}
      </div>
      <div role="tabpanel" id="wiki-view-lint" aria-labelledby="wiki-tab-lint" hidden={activeSubView !== 'lint'}>
        <WikiLintPanel
          result={lintResult}
          busy={lintBusy}
          error={lintError}
          editingDisabled={busy}
          onRun={() => void runLint()}
          onEdit={openLintEditor}
        />
      </div>
      <div
        role="tabpanel"
        id="wiki-view-overview"
        aria-labelledby="wiki-tab-overview"
        hidden={activeSubView !== 'overview'}
      >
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
        />
      </div>
      <div
        role="tabpanel"
        id="wiki-view-raw-to-wiki"
        aria-labelledby="wiki-tab-raw-to-wiki"
        hidden={activeSubView !== 'raw-to-wiki'}
      >
        <WikiRawGenerator workspace={workspace} onImport={onImport} />
      </div>
      <div
        role="tabpanel"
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
