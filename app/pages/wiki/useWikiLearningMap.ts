import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import { getLearningMap, setLearningLastRead, setLearningLearned } from '../../api/learning-map';
import type { LearningMapItem, LearningMapView, LearningStepId } from '../../../services/wiki/learning-map';
import { emitSourceRevoked, REVOKED_WIKI_NOTICE } from './wikiShared';

type WriteOp =
  | {
      kind: 'learned';
      wikiId: string;
      learned: boolean;
      epoch: number;
      resolve: (value: LearningMapView | null) => void;
    }
  | {
      kind: 'last-read';
      stepId: LearningStepId;
      wikiId: string;
      epoch: number;
      resolve: (value: LearningMapView | null) => void;
    };

export type WikiLearningPathState = ReturnType<typeof useWikiLearningMap>;

export function useWikiLearningMap() {
  const [map, setMap] = useState<LearningMapView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [conflictNotice, setConflictNotice] = useState('');
  const [feedback, setFeedback] = useState('');
  const [pendingIds, setPendingIds] = useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = useState(false);
  const [focusedStep, setFocusedStep] = useState<LearningStepId | null>(null);
  const [focusNonce, setFocusNonce] = useState(0);

  const mapRef = useRef<LearningMapView | null>(null);
  const revisionRef = useRef(0);
  const getGenRef = useRef(0);
  const epochRef = useRef(0);
  const mountedRef = useRef(true);
  const getAbortRef = useRef<AbortController | null>(null);
  const writeAbortRef = useRef<AbortController | null>(null);
  const queueRef = useRef<WriteOp[]>([]);
  const drainingRef = useRef(false);

  const applyView = useCallback((view: LearningMapView) => {
    mapRef.current = view;
    revisionRef.current = view.revision;
    setMap(view);
  }, []);

  const loadView = useCallback(
    async (showLoading: boolean, parentSignal?: AbortSignal): Promise<LearningMapView | null> => {
      getAbortRef.current?.abort();
      const controller = new AbortController();
      getAbortRef.current = controller;
      const signal = parentSignal ? AbortSignal.any([controller.signal, parentSignal]) : controller.signal;
      const gen = ++getGenRef.current;
      const epoch = epochRef.current;
      if (showLoading) setLoading(true);
      try {
        const view = await getLearningMap(signal);
        if (!mountedRef.current || signal.aborted || gen !== getGenRef.current || epoch !== epochRef.current)
          return null;
        applyView(view);
        setError('');
        return view;
      } catch (e) {
        if (!mountedRef.current || signal.aborted || gen !== getGenRef.current || epoch !== epochRef.current)
          return null;
        setError(e instanceof Error ? e.message : '无法读取学习路径，请重试。');
        return null;
      } finally {
        if (mountedRef.current && gen === getGenRef.current && epoch === epochRef.current) setLoading(false);
      }
    },
    [applyView],
  );

  const refresh = useCallback((signal?: AbortSignal) => loadView(true, signal), [loadView]);

  const flushQueue = useCallback(async () => {
    if (drainingRef.current) return;
    drainingRef.current = true;
    try {
      while (queueRef.current.length > 0) {
        const op = queueRef.current.shift()!;
        if (!mountedRef.current || op.epoch !== epochRef.current) {
          op.resolve(null);
          continue;
        }
        const controller = new AbortController();
        writeAbortRef.current = controller;
        const baseRevision = revisionRef.current;
        if (op.kind === 'learned') {
          setPendingIds((prev) => ({ ...prev, [op.wikiId]: true }));
        }
        try {
          const next =
            op.kind === 'learned'
              ? await setLearningLearned({ baseRevision, wikiId: op.wikiId, learned: op.learned }, controller.signal)
              : await setLearningLastRead({ baseRevision, stepId: op.stepId, wikiId: op.wikiId }, controller.signal);
          if (!mountedRef.current || controller.signal.aborted || op.epoch !== epochRef.current) {
            op.resolve(null);
            continue;
          }
          // Bump getGenRef so an older in-flight GET never overwrites this newer successful PUT response.
          getGenRef.current += 1;
          applyView(next);
          setError('');
          setConflictNotice('');
          if (op.kind === 'learned') {
            setFeedback(
              op.learned ? '已标为已学，不影响 Wiki 正文与审核状态。' : '已取消学习标记，不影响 Wiki 正文与审核状态。',
            );
          }
          op.resolve(next);
        } catch (e) {
          if (!mountedRef.current || controller.signal.aborted || op.epoch !== epochRef.current) {
            op.resolve(null);
            continue;
          }
          if (e instanceof ApiError && e.status === 403 && e.code === 'SOURCE_RESTRICTED') {
            const dropped = queueRef.current.splice(0);
            for (const item of dropped) item.resolve(null);
            op.resolve(null);
            setError(REVOKED_WIKI_NOTICE);
            emitSourceRevoked({ kind: 'wiki', id: op.wikiId });
            break;
          }
          if (e instanceof ApiError && e.status === 409 && e.code === 'LEARNING_MAP_CONFLICT') {
            const dropped = queueRef.current.splice(0);
            for (const item of dropped) item.resolve(null);
            const detailsRev = (e.details as { revision?: unknown } | undefined)?.revision;
            if (typeof detailsRev === 'number' && Number.isInteger(detailsRev) && detailsRev >= 0) {
              revisionRef.current = detailsRev;
            }
            setConflictNotice('学习进度已在其他标签页或操作中更新，已刷新最新状态，请确认后再操作。');
            setFeedback('');
            void refresh();
            op.resolve(null);
            break;
          }
          if (e instanceof ApiError && e.status === 403 && e.code === 'LEARNING_MAP_TOKEN_INVALID') {
            setError('写操作令牌已失效，请刷新页面后重试。');
            op.resolve(null);
            continue;
          }
          setError(e instanceof Error ? e.message : '更新学习进度失败，请稍后重试。');
          op.resolve(null);
        } finally {
          if (writeAbortRef.current === controller) writeAbortRef.current = null;
          if (mountedRef.current && op.kind === 'learned') {
            setPendingIds((prev) => {
              const next = { ...prev };
              delete next[op.wikiId];
              return next;
            });
          }
        }
      }
    } finally {
      drainingRef.current = false;
    }
  }, [applyView, refresh]);

  const setLearned = useCallback(
    (wikiId: string, learned: boolean): Promise<LearningMapView | null> => {
      return new Promise((resolve) => {
        queueRef.current.push({ kind: 'learned', wikiId, learned, epoch: epochRef.current, resolve });
        void flushQueue();
      });
    },
    [flushQueue],
  );

  const recordLastRead = useCallback(
    (stepId: LearningStepId, wikiId: string): Promise<LearningMapView | null> => {
      return new Promise((resolve) => {
        // Coalesce queued (not yet running) last-read operations so only the latest one is sent.
        const existingIndex = queueRef.current.findIndex((op) => op.kind === 'last-read');
        if (existingIndex >= 0) {
          const [superseded] = queueRef.current.splice(existingIndex, 1);
          superseded?.resolve(null);
        }
        queueRef.current.push({ kind: 'last-read', stepId, wikiId, epoch: epochRef.current, resolve });
        void flushQueue();
      });
    },
    [flushQueue],
  );

  const focusStep = useCallback((stepId: LearningStepId) => {
    setExpanded(true);
    setFocusedStep(stepId);
    setFocusNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const queue = queueRef.current;
    queueMicrotask(() => {
      if (mountedRef.current) void loadView(false);
    });
    const onRevoked = () => {
      epochRef.current += 1;
      getGenRef.current += 1;
      getAbortRef.current?.abort();
      writeAbortRef.current?.abort();
      const dropped = queue.splice(0);
      for (const item of dropped) item.resolve(null);
      mapRef.current = null;
      setMap(null);
      setPendingIds({});
      setFeedback('');
      setConflictNotice('');
      setError(REVOKED_WIKI_NOTICE);
      void loadView(true);
    };
    window.addEventListener('workspace-source-revoked', onRevoked);
    return () => {
      mountedRef.current = false;
      epochRef.current += 1;
      getGenRef.current += 1;
      getAbortRef.current?.abort();
      writeAbortRef.current?.abort();
      const dropped = queue.splice(0);
      for (const item of dropped) item.resolve(null);
      window.removeEventListener('workspace-source-revoked', onRevoked);
    };
  }, [loadView]);

  const itemLookup = useMemo(() => {
    const lookup = new Map<string, { stepId: LearningStepId; item: LearningMapItem }>();
    if (!map) return lookup;
    for (const step of map.steps) {
      for (const item of step.items) lookup.set(item.id, { stepId: step.id, item });
    }
    return lookup;
  }, [map]);

  return {
    map,
    loading,
    error,
    setError,
    conflictNotice,
    setConflictNotice,
    feedback,
    setFeedback,
    pendingIds,
    expanded,
    setExpanded,
    focusedStep,
    focusNonce,
    focusStep,
    refresh,
    setLearned,
    recordLastRead,
    itemLookup,
  };
}
