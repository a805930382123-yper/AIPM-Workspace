import type { RawCitationTarget } from '../../components/WikiQuestionPanel';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLlmDisabled } from '../../hooks/llmAvailability';
import type { ExtractionJob, Raw, RawTranslation, RawProcessingState, RawReference, Wiki } from '../../api';
import {
  api,
  ApiError,
  changeRawTranslation,
  jobStageLabels,
  rawStatusLabels,
  rawTranslation,
  rawReferences,
  extractionJob,
  draftView,
  reconcileExtractionStorage,
} from '../../api';
import {
  continueRawPdf,
  getRawNote,
  getWikiAutoPolicy,
  rebuildRawIndex,
  retryRawPipeline,
  rollbackWikiMaintenance,
  type ContinuePdfOptions,
  type RawIndexStatus,
  type RawNote,
  type RawPipelineStage,
  type RawPipelineStatus,
} from '../../api/wiki';
import { isPipelineActive } from './ImportResultPanels';
import { isPdfRaw, isScannedPdf } from './rawPdf';

const PIPELINE_POLL_INTERVAL_MS = 1500;
const isDetailPipelineActive = (status?: RawPipelineStatus | null): boolean =>
  isPipelineActive(status) || status?.wikiMaintenanceStatus === 'queued' || status?.wikiMaintenanceStatus === 'running';

const formatRollbackConflict = (problem: unknown): string | null => {
  if (!(problem instanceof ApiError) || problem.code !== 'ROLLBACK_CONFLICT') return null;
  const pages = (problem.details as { pages?: unknown } | undefined)?.pages;
  const titles = Array.isArray(pages)
    ? pages
        .map((page) =>
          page && typeof page === 'object' && typeof (page as { title?: unknown }).title === 'string'
            ? (page as { title: string }).title
            : '',
        )
        .filter(Boolean)
    : [];
  return titles.length > 0
    ? `无法撤回：以下页面已被人工修改，已保护人工内容未被覆盖：${titles.join('、')}。`
    : problem.message || '无法撤回：目标页面已被人工修改，已保护人工内容未被覆盖。';
};
export type RawDetailProps = {
  initialOriginal?: boolean;
  initialCitation?: RawCitationTarget | null;
  initialTranslation: RawTranslation | null;
  item: Raw;
  bodyLength?: number;
  state?: RawProcessingState;
  job: ExtractionJob | null;
  busy: boolean;
  error: string;
  onStorageReconciled: (job: ExtractionJob) => void;
  onStartAi: (restart?: boolean, planningRetry?: boolean, mode?: 'standard' | 'deep') => void;
  onReimport: () => void;
  onDelete: () => void;
  onOpenDraft: (draftId: string) => void;
  onOpenWiki?: (wikiId: string) => void;
  onBodySaved: (raw: Raw) => void;
  onOpenAsk?: (raw: Raw) => void;
  onPipelineStatusChange?: (rawId: string, status: RawPipelineStatus) => void;
};
export function useRawDetail({
  initialOriginal = false,
  initialCitation,
  initialTranslation,
  item,
  state,
  job,
  onStorageReconciled,
  onPipelineStatusChange,
}: RawDetailProps) {
  const modelDisabled = useLlmDisabled();
  const [editing, setEditing] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [savedBodyNotice, setSavedBodyNotice] = useState('');
  const citationMark = useRef<HTMLElement>(null),
    citation = initialCitation?.rawId === item.id ? initialCitation : null;
  const citationMatches =
    !!citation &&
    item.bodySha256 === citation.bodySha256 &&
    item.body.slice(citation.start, citation.end) === citation.quote;
  const [translation, setTranslation] = useState<RawTranslation | null>(initialTranslation);
  const [translationError, setTranslationError] = useState('');
  const [translationActionError, setTranslationActionError] = useState('');
  const [translationAction, setTranslationAction] = useState<'retry' | 'cancel' | null>(null);
  const [translationRead, setTranslationRead] = useState(0);
  const [readingOriginal, setReadingOriginal] = useState(initialOriginal);
  useEffect(() => {
    setReadingOriginal(initialOriginal);
  }, [initialOriginal]);
  const canReadTranslation = !!item.urlImport && !item.origin;
  useEffect(() => {
    if (!canReadTranslation || translationAction) return;
    let active = true;
    let timer: number | undefined;
    const read = async () => {
      try {
        const result = await rawTranslation(item.id);
        if (!active) return;
        setTranslation(result.translation ?? (initialTranslation?.status === 'failed' ? initialTranslation : null));
        setTranslationError('');
        if (result.translation?.status === 'queued' || result.translation?.status === 'running')
          timer = window.setTimeout(() => void read(), 500);
      } catch (problem) {
        if (active) setTranslationError(problem instanceof Error ? problem.message : '无法读取翻译状态。');
      }
    };
    void read();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [canReadTranslation, item.id, item.bodySha256, initialTranslation, translationRead, translationAction]);
  const updateTranslation = async (action: 'retry' | 'cancel') => {
    setTranslationAction(action);
    setTranslationActionError('');
    try {
      const result = await changeRawTranslation(item.id, action);
      setTranslation(result.translation);
    } catch (problem) {
      setTranslationActionError(problem instanceof Error ? problem.message : '无法更新翻译任务。');
    } finally {
      setTranslationAction(null);
    }
  };
  const status = state?.status ?? 'unprocessed';
  const [topicSummary, setTopicSummary] = useState<{
      draft: string[];
      written: string[];
      generatedWikis: RawReference[];
      draftId?: string;
      history?: string;
      deferred?: boolean;
      commitRecovery?: boolean;
      sourceChanged?: boolean;
    } | null>(null),
    [topicError, setTopicError] = useState('');
  useEffect(() => {
    let active = true;
    setTopicSummary(null);
    setTopicError('');
    const load = async () => {
      const response = state?.draftId ? await draftView(state.draftId) : null;
      if (
        response &&
        (response.input ||
          response.id !== state?.draftId ||
          response.rawId !== item.id ||
          (status === 'pending_confirmation' && state?.jobId && response.jobId !== state.jobId))
      ) {
        throw new Error('整理草稿与当前资料或任务不匹配，请刷新后核对。');
      }
      const proposed = response && !response.input ? response : null;
      const formal = await Promise.all(
        (state?.generatedWikiIds ?? []).map((id) => api<Wiki>('/api/wiki/' + encodeURIComponent(id))),
      ).catch((error) => {
        if (active) setTopicError(error instanceof Error ? error.message : '无法读取正式主题。');
        return [];
      });
      const commitRecovery = proposed?.status === 'committing' || !!proposed?.pendingCommitOperationId;
      const history =
        !commitRecovery &&
        status !== 'processing' &&
        status !== 'failed' &&
        proposed?.maintenance &&
        (proposed.status === 'confirmed' || proposed.status === 'discarded')
          ? proposed.discardedAt
            ? proposed.status === 'discarded'
              ? '全部不采纳'
              : '选择已结束'
            : proposed.maintenance.changes.every((c) => c.action === 'noop' && c.committedOperationId)
              ? '已检查，无需变更'
              : '已确认入库'
          : undefined;
      const sourceChanged = proposed?.preview?.rawSha256Matches === false;
      if (active)
        setTopicSummary({
          draft:
            history || sourceChanged
              ? []
              : proposed?.maintenance
                ? proposed.maintenance.changes
                    .filter((c) => !c.committedOperationId)
                    .map(
                      (c) =>
                        ({ create: '新建', update: '更新', link: '补来源', noop: '无变化' })[c.action] +
                        '：' +
                        c.candidate.title,
                    )
                : (proposed?.pages.filter((p) => p.selected).map((p) => p.title) ?? []),
          written: formal.filter((p) => p.type !== 'source').map((p) => p.title),
          generatedWikis: formal.map(({ id, title, type }) => ({ id, title, type })),
          draftId: proposed?.id,
          history,
          deferred: proposed?.status === 'pending_confirmation' && !!proposed.deferredAt,
          commitRecovery,
          sourceChanged,
        });
    };
    if (state?.draftId || state?.generatedWikiIds?.length)
      void load().catch((e) => {
        if (active) setTopicError(e instanceof Error ? e.message : '无法读取受影响主题，请刷新重试。');
      });
    return () => {
      active = false;
    };
  }, [
    item.id,
    item.bodySha256,
    item.bodyRevision,
    status,
    state?.draftId,
    state?.jobId,
    state?.updatedAt,
    state?.generatedWikiIds?.join(','),
  ]);
  const [mode, setMode] = useState<'standard' | 'deep'>(() => (item.body.length <= 30000 ? 'deep' : 'standard'));
  const [savingState, setSavingState] = useState(false);
  const [savingError, setSavingError] = useState('');
  const recoveryGeneration = useRef(0);
  useEffect(() => {
    recoveryGeneration.current++;
    setSavingState(false);
    setSavingError('');
    return () => {
      recoveryGeneration.current++;
    };
  }, [item.id]);
  const [storedJob, setStoredJob] = useState<ExtractionJob | null>(null);
  const storedJobId = state?.recoveryJobId ?? state?.jobId;
  useEffect(() => {
    if (!storedJobId) {
      setStoredJob(null);
      return;
    }
    let active = true;
    extractionJob(storedJobId)
      .then((value) => {
        if (active) setStoredJob(value);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [storedJobId]);
  const meetingOnly = item.origin !== undefined;
  const [detailTab, setDetailTab] = useState<'source' | 'note' | 'wiki'>('source');
  useEffect(() => {
    setDetailTab('source');
  }, [item.id, initialOriginal, citation]);
  useEffect(() => {
    if (detailTab === 'source' && citationMatches) citationMark.current?.scrollIntoView({ block: 'center' });
  }, [detailTab, citationMatches, citation]);

  const [indexStatus, setIndexStatus] = useState<RawIndexStatus | null>(null);
  const [indexError, setIndexError] = useState('');
  const [indexLoading, setIndexLoading] = useState(false);
  const [indexRebuilding, setIndexRebuilding] = useState(false);
  const [pipelineStatus, setPipelineStatus] = useState<RawPipelineStatus | null>(null);
  const [rawNote, setRawNote] = useState<RawNote | null>(null);
  const [pipelineError, setPipelineError] = useState('');
  const [pipelineActionBusy, setPipelineActionBusy] = useState<RawPipelineStage | 'continue_pdf' | null>(null);
  const [pipelineActionError, setPipelineActionError] = useState('');
  const [wikiRollbackBusy, setWikiRollbackBusy] = useState(false);
  const [wikiRollbackError, setWikiRollbackError] = useState('');
  const [wikiRollbackNotice, setWikiRollbackNotice] = useState('');
  const [indexReload, setIndexReload] = useState(0);
  const indexRebuildGeneration = useRef(0);
  const pipelineGeneration = useRef(0);
  const shouldPollPipeline = !meetingOnly && isDetailPipelineActive(pipelineStatus);
  const pipelineActiveRef = useRef(false);
  const onPipelineStatusChangeRef = useRef(onPipelineStatusChange);
  useLayoutEffect(() => {
    pipelineActiveRef.current = shouldPollPipeline;
    onPipelineStatusChangeRef.current = onPipelineStatusChange;
  }, [shouldPollPipeline, onPipelineStatusChange]);
  const applyPipelineStatus = (targetId: string, next: RawPipelineStatus) => {
    setPipelineStatus(next);
    setIndexStatus(next.indexStatus);
    onPipelineStatusChangeRef.current?.(targetId, next);
  };

  const safeReadError = (problem: unknown) => {
    if (problem instanceof ApiError && [403, 404, 409].includes(problem.status)) {
      return problem.status === 403
        ? '当前来源受限，无法读取检索索引状态。'
        : problem.status === 404
          ? '未找到这条资料的检索索引状态。'
          : '资料状态已变化，请刷新后再查看索引状态。';
    }
    return problem instanceof Error ? problem.message : '无法读取本地检索索引状态。';
  };

  const safeActionError = (problem: unknown, fallback: string) => {
    if (problem instanceof ApiError && [400, 403, 404, 409].includes(problem.status)) {
      return problem.message || fallback;
    }
    return problem instanceof Error ? problem.message : fallback;
  };

  useEffect(() => {
    indexRebuildGeneration.current += 1;
    pipelineGeneration.current += 1;
    setIndexRebuilding(false);
    setPipelineActionBusy(null);
    setPipelineActionError('');
    setWikiRollbackBusy(false);
    setWikiRollbackError('');
    setWikiRollbackNotice('');
    if (meetingOnly) {
      setIndexStatus(null);
      setIndexError('');
      setIndexLoading(false);
      setPipelineStatus(null);
      setRawNote(null);
      setPipelineError('');
      return;
    }
    const generation = pipelineGeneration.current;
    const controller = new AbortController();
    setIndexStatus(null);
    setIndexError('');
    setIndexLoading(true);
    setPipelineStatus(null);
    setRawNote(null);
    setPipelineError('');
    void getRawNote(item.id, controller.signal)
      .then((result) => {
        if (controller.signal.aborted || generation !== pipelineGeneration.current) return;
        setRawNote(result.note);
        applyPipelineStatus(item.id, result.status);
        setIndexError('');
        setPipelineError('');
      })
      .catch((problem: unknown) => {
        if (controller.signal.aborted || generation !== pipelineGeneration.current) return;
        const message = safeReadError(problem);
        setIndexStatus(null);
        setPipelineStatus(null);
        setRawNote(null);
        setIndexError(message);
        setPipelineError(message);
      })
      .finally(() => {
        if (!controller.signal.aborted && generation === pipelineGeneration.current) setIndexLoading(false);
      });
    return () => {
      indexRebuildGeneration.current += 1;
      pipelineGeneration.current += 1;
      controller.abort();
    };
  }, [meetingOnly, item.id, item.bodySha256, item.bodyRevision, indexReload]);

  useEffect(() => {
    if (!shouldPollPipeline) return;
    const generation = pipelineGeneration.current;
    const targetId = item.id;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    const cancelPending = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      controller?.abort();
      controller = undefined;
    };
    const schedule = () => {
      if (cancelled || document.visibilityState === 'hidden' || !pipelineActiveRef.current) return;
      timer = setTimeout(() => void poll(), PIPELINE_POLL_INTERVAL_MS);
    };
    const poll = async () => {
      timer = undefined;
      if (cancelled || document.visibilityState === 'hidden') return;
      const activeController = new AbortController();
      controller = activeController;
      try {
        const result = await getRawNote(targetId, activeController.signal);
        if (cancelled || activeController.signal.aborted || generation !== pipelineGeneration.current) return;
        setRawNote(result.note);
        applyPipelineStatus(targetId, result.status);
        setIndexError('');
        setPipelineError('');
        if (isDetailPipelineActive(result.status)) schedule();
      } catch (problem: unknown) {
        if (cancelled || activeController.signal.aborted || generation !== pipelineGeneration.current) return;
        setPipelineError(safeReadError(problem));
        schedule();
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        cancelPending();
      } else if (pipelineActiveRef.current) {
        cancelPending();
        void poll();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    schedule();
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      cancelPending();
    };
  }, [shouldPollPipeline, item.id, item.bodySha256, item.bodyRevision]);

  const retryPipelineStage = async (stage: RawPipelineStage) => {
    if (meetingOnly || pipelineActionBusy) return;
    const generation = pipelineGeneration.current;
    const targetId = item.id;
    setPipelineActionBusy(stage);
    setPipelineActionError('');
    if (stage === 'index') {
      setIndexRebuilding(true);
      setIndexError('');
    }
    try {
      const updated = await retryRawPipeline(targetId, stage);
      if (generation !== pipelineGeneration.current) return;
      applyPipelineStatus(targetId, updated);
      setIndexError('');
      setPipelineError('');
      if (!isDetailPipelineActive(updated)) {
        const controller = new AbortController();
        try {
          const refreshed = await getRawNote(targetId, controller.signal);
          if (generation === pipelineGeneration.current) {
            setRawNote(refreshed.note);
            applyPipelineStatus(targetId, refreshed.status);
          }
        } catch {
          /* Keep updated status snapshot returned by retry. */
        }
      }
    } catch (problem: unknown) {
      if (generation !== pipelineGeneration.current) return;
      const message = safeActionError(problem, '重试失败，请稍后再试。');
      setPipelineActionError(message);
      if (stage === 'index') setIndexError(message);
    } finally {
      if (generation === pipelineGeneration.current) {
        setPipelineActionBusy(null);
        if (stage === 'index') setIndexRebuilding(false);
      }
    }
  };

  const continuePdfScan = async (options?: ContinuePdfOptions) => {
    if (meetingOnly || pipelineActionBusy) return;
    const generation = pipelineGeneration.current;
    const targetId = item.id;
    setPipelineActionBusy('continue_pdf');
    setPipelineActionError('');
    try {
      const updated = await continueRawPdf(targetId, options);
      if (generation !== pipelineGeneration.current) return;
      applyPipelineStatus(targetId, updated);
      setPipelineError('');
      if (!isDetailPipelineActive(updated)) {
        const controller = new AbortController();
        try {
          const refreshed = await getRawNote(targetId, controller.signal);
          if (generation === pipelineGeneration.current) {
            setRawNote(refreshed.note);
            applyPipelineStatus(targetId, refreshed.status);
          }
        } catch {
          /* Keep updated status snapshot returned by continue-pdf. */
        }
      }
    } catch (problem: unknown) {
      if (generation !== pipelineGeneration.current) return;
      setPipelineActionError(safeActionError(problem, '提交继续识别失败，请稍后再试。'));
    } finally {
      if (generation === pipelineGeneration.current) setPipelineActionBusy(null);
    }
  };

  const retryWikiMaintenance = () => retryPipelineStage('wiki_maintenance');

  const rollbackWikiMaintenanceAction = async (operationId: string) => {
    if (meetingOnly || wikiRollbackBusy || pipelineActionBusy) return;
    const generation = pipelineGeneration.current;
    const targetId = item.id;
    setWikiRollbackBusy(true);
    setWikiRollbackError('');
    setWikiRollbackNotice('');
    const refreshAfterRollback = async () => {
      try {
        const refreshed = await getRawNote(targetId);
        if (generation === pipelineGeneration.current) {
          setRawNote(refreshed.note);
          applyPipelineStatus(targetId, refreshed.status);
        }
      } catch {
        /* Keep existing status snapshot if refresh fails. */
      }
    };
    try {
      const policyView = await getWikiAutoPolicy();
      if (generation !== pipelineGeneration.current) return;
      await rollbackWikiMaintenance(operationId, policyView.writeToken);
      if (generation !== pipelineGeneration.current) return;
      setWikiRollbackNotice('已撤回本次自动写入。');
      await refreshAfterRollback();
    } catch (problem: unknown) {
      if (generation !== pipelineGeneration.current) return;
      const conflictMessage = formatRollbackConflict(problem);
      if (conflictMessage) {
        setWikiRollbackError(conflictMessage);
        await refreshAfterRollback();
      } else {
        setWikiRollbackError(safeActionError(problem, '撤回本次自动写入失败，请稍后重试。'));
      }
    } finally {
      if (generation === pipelineGeneration.current) setWikiRollbackBusy(false);
    }
  };

  const handleRebuildIndex = async () => {
    if (meetingOnly || indexRebuilding) return;
    if (pipelineStatus?.availableActions.includes('retry_index')) {
      await retryPipelineStage('index');
      return;
    }
    const generation = ++indexRebuildGeneration.current;
    const targetId = item.id;
    setIndexRebuilding(true);
    setIndexError('');
    try {
      const rebuilt = await rebuildRawIndex(targetId);
      if (generation !== indexRebuildGeneration.current) return;
      setIndexStatus(rebuilt);
    } catch (problem: unknown) {
      if (generation !== indexRebuildGeneration.current) return;
      setIndexError(
        problem instanceof ApiError && [403, 404, 409].includes(problem.status)
          ? problem.status === 403
            ? '当前来源受限，无法重建索引。'
            : problem.status === 404
              ? '未找到这条资料，无法重建索引。'
              : '资料状态已变化，请刷新后重试。'
          : problem instanceof Error
            ? problem.message
            : '重试索引失败，请稍后再试。',
      );
    } finally {
      if (generation === indexRebuildGeneration.current) setIndexRebuilding(false);
    }
  };
  const refreshIndexStatus = () => setIndexReload((value) => value + 1);
  const acquiredRevision = item.newsMaterial?.revision ?? 0;
  const editedPdf = isPdfRaw(item) && (item.bodyRevision ?? 0) !== acquiredRevision;
  const pdf = !meetingOnly && isPdfRaw(item) && !editedPdf;
  const scannedPdf = isScannedPdf(item);
  const citationPageNumber =
    !editedPdf &&
    pdf &&
    citation?.pageNumber !== undefined &&
    Number.isSafeInteger(citation.pageNumber) &&
    citation.pageNumber > 0
      ? citation.pageNumber
      : undefined;
  const activeJob =
    job && job.rawId === item.id && (!storedJobId || job.jobId === storedJobId)
      ? job
      : storedJob && storedJob.rawId === item.id && storedJob.jobId === storedJobId
        ? storedJob
        : null;
  const storageBlocked = !!activeJob?.recovery;
  const retryStorage = async () => {
    if (!activeJob) return;
    const generation = recoveryGeneration.current;
    setSavingState(true);
    setSavingError('');
    try {
      const saved = await reconcileExtractionStorage(activeJob.jobId);
      if (generation !== recoveryGeneration.current) return;
      setStoredJob(saved);
      onStorageReconciled(saved);
    } catch (error) {
      if (generation === recoveryGeneration.current)
        setSavingError(error instanceof Error ? error.message : '保存状态失败。');
    } finally {
      if (generation === recoveryGeneration.current) setSavingState(false);
    }
  };
  const stage = activeJob
    ? activeJob.mode === 'deep'
      ? ((
          {
            extracting: '提取',
            planning: '知识页规划',
            outline: '大纲',
            writing: '写作',
            quality: '质量检查',
            ready: '草稿阶段完成',
          } as Record<string, string>
        )[activeJob.checkpoint?.deepStage ?? activeJob.stage] ?? jobStageLabels[activeJob.stage])
      : jobStageLabels[activeJob.stage]
    : rawStatusLabels[status];
  const recoveryStatus = storageBlocked
    ? activeJob?.execution === 'running'
      ? '正在停止，状态保存失败'
      : '已停止，状态保存失败'
    : null;
  const draftStatus = topicSummary?.commitRecovery
    ? '上次确认待完成'
    : topicSummary?.sourceChanged
      ? '旧整理成果'
      : topicSummary?.deferred
        ? '稍后处理'
        : topicSummary?.history;
  const draftId = topicSummary?.draftId === state?.draftId ? topicSummary?.draftId : undefined;
  const legacyPdfTask =
    pdf &&
    !scannedPdf &&
    (storageBlocked ||
      ((status === 'processing' || status === 'failed') && (!!storedJobId || !!activeJob || !!state?.lastError)));
  const pdfPrimary = pdf && !legacyPdfTask;

  const [linkedWikis, setLinkedWikis] = useState<RawReference[]>([]);
  const [linkedWikisStatus, setLinkedWikisStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const maintenanceOutcome = pipelineStatus?.wikiMaintenanceOutcome;
  const maintenanceStatus = maintenanceOutcome?.status;
  useEffect(() => {
    if (detailTab !== 'wiki' || meetingOnly) return;
    let active = true;
    setLinkedWikisStatus('loading');
    void rawReferences(item.id)
      .then((items) => {
        if (!active) return;
        setLinkedWikis(items);
        setLinkedWikisStatus('ready');
      })
      .catch(() => {
        if (active) setLinkedWikisStatus('error');
      });
    return () => {
      active = false;
    };
  }, [detailTab, item.id, meetingOnly, maintenanceStatus]);

  const relatedWikis = [
    ...new Map(
      [
        ...(maintenanceStatus === 'rolled_back' ? [] : (maintenanceOutcome?.targetPages ?? [])),
        ...(topicSummary?.generatedWikis ?? []),
        ...linkedWikis,
      ].map((page) => [page.id, page]),
    ).values(),
  ];
  return {
    modelDisabled,
    editing,
    setEditing,
    historyOpen,
    setHistoryOpen,
    savedBodyNotice,
    setSavedBodyNotice,
    citationMark,
    citation,
    citationMatches,
    translation,
    translationError,
    translationActionError,
    translationAction,
    setTranslationRead,
    setReadingOriginal,
    canReadTranslation,
    readingOriginal,
    updateTranslation,
    status,
    topicSummary,
    topicError,
    mode,
    setMode,
    savingState,
    savingError,
    meetingOnly,
    detailTab,
    setDetailTab,
    relatedWikis,
    linkedWikisStatus,
    indexStatus,
    indexError,
    indexLoading,
    indexRebuilding,
    pipelineStatus,
    rawNote,
    pipelineError,
    pipelineActionBusy,
    pipelineActionError,
    wikiRollbackBusy,
    wikiRollbackError,
    wikiRollbackNotice,
    retryPipelineStage,
    retryWikiMaintenance,
    rollbackWikiMaintenanceAction,
    continuePdfScan,
    handleRebuildIndex,
    refreshIndexStatus,
    acquiredRevision,
    editedPdf,
    pdf,
    scannedPdf,
    citationPageNumber,
    activeJob,
    storageBlocked,
    retryStorage,
    stage,
    recoveryStatus,
    draftStatus,
    draftId,
    legacyPdfTask,
    pdfPrimary,
  };
}
