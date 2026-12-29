import { useCallback, useEffect, useRef, useState } from 'react';
import type { CollaborationView } from '../../../services/collaboration/types';
import type { ModelOption, SpaceView } from '../../../services/workspaces/types';
import { ApiError } from '../../api/client';
import { getCollaboration } from '../../api/collaboration';
import { getSpace, getSpaceModels } from '../../api/workspaces';

type Snapshot = { key: string; view: CollaborationView; workspace: SpaceView; models: ModelOption[] };
type Action = 'preview' | 'execute' | 'cancel' | 'save' | 'download' | 'handoff';
type ScopedAction = { signal: AbortSignal; onError: (message: string) => void };

export function useCollaborationSession(spaceId: string, workspaceKey: string | undefined) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [pending, setPending] = useState<Action | null>(null);
  const [readError, setReadError] = useState('');
  const [error, setError] = useState('');
  const [epoch, setEpoch] = useState(0);
  const read = useRef<AbortController | null>(null);
  const work = useRef<AbortController | null>(null);
  const active = Boolean(
    snapshot?.view.runs.some((run) =>
      run.items.some((item) => item.status === 'queued' || item.status === 'running'),
    ) || snapshot?.view.handoffs.some((receipt) => receipt.status === 'running'),
  );

  const refresh = useCallback(async () => {
    if (!workspaceKey || work.current || read.current || document.visibilityState === 'hidden') return;
    const controller = new AbortController();
    read.current = controller;
    const { signal } = controller;
    try {
      const [view, workspace, models] = await Promise.all([
        getCollaboration(spaceId, signal),
        getSpace(spaceId, signal),
        getSpaceModels(signal).then(
          ({ options }) => options,
          () => [],
        ),
      ]);
      if (signal.aborted) return;
      if (workspace.revision !== view.spaceRevision && !view.blocked && !workspace.blocked) {
        setSnapshot(null);
        setReadError('工作空间正在更新，请重新核对。');
        return;
      }
      setSnapshot({ key: workspaceKey, view, workspace, models });
      setReadError('');
    } catch (failure) {
      if (signal.aborted) return;
      setSnapshot(null);
      setReadError(failure instanceof Error ? failure.message : '无法读取协作成果，请重新核对。');
    } finally {
      if (read.current === controller) read.current = null;
    }
  }, [spaceId, workspaceKey]);

  useEffect(() => {
    let mounted = true;
    let focusInTrial = false;
    function verify() {
      focusInTrial = false;
      read.current?.abort();
      read.current = null;
      work.current?.abort();
      work.current = null;
      setSnapshot(null);
      setPending(null);
      setEpoch((value) => value + 1);
      void refresh();
    }
    function blur() {
      queueMicrotask(() => {
        focusInTrial = document.hasFocus() && document.activeElement?.matches('iframe[data-demo-trial]') === true;
      });
    }
    function focus() {
      if (focusInTrial && document.visibilityState === 'visible') {
        // Returning from the trial frame stays in this document. Recheck without reloading the frame.
        focusInTrial = false;
        void refresh();
      } else verify();
    }
    queueMicrotask(() => {
      if (mounted) verify();
    });
    document.addEventListener('visibilitychange', verify);
    window.addEventListener('blur', blur);
    window.addEventListener('focus', focus);
    return () => {
      mounted = false;
      read.current?.abort();
      read.current = null;
      work.current?.abort();
      work.current = null;
      document.removeEventListener('visibilitychange', verify);
      window.removeEventListener('blur', blur);
      window.removeEventListener('focus', focus);
    };
  }, [refresh]);

  useEffect(() => {
    if (!workspaceKey) return;
    const timer = window.setInterval(() => void refresh(), active ? 850 : 4000);
    return () => window.clearInterval(timer);
  }, [active, refresh, workspaceKey]);

  async function transact<T>(action: Action, request: (signal: AbortSignal) => Promise<T>, scope?: ScopedAction) {
    if (!workspaceKey || work.current || scope?.signal.aborted) return;
    read.current?.abort();
    read.current = null;
    const controller = new AbortController();
    const signal = scope ? AbortSignal.any([controller.signal, scope.signal]) : controller.signal;
    work.current = controller;
    setPending(action);
    setError('');
    const finish = () => {
      if (work.current !== controller) return;
      work.current = null;
      setPending(null);
    };
    scope?.signal.addEventListener('abort', finish, { once: true });
    let recheck = false;
    try {
      const result = await request(signal);
      if (!signal.aborted) return result;
    } catch (failure) {
      if (signal.aborted) return;
      const message = failure instanceof Error ? failure.message : '操作未完成，请重试。';
      if (
        failure instanceof ApiError &&
        (failure.status === 403 || failure.status === 409 || (scope && failure.status === 404))
      ) {
        setEpoch((value) => value + 1);
        setSnapshot(null);
        recheck = true;
      }
      if (scope && !recheck) scope.onError(message);
      else setError(message);
    } finally {
      scope?.signal.removeEventListener('abort', finish);
      finish();
      if (recheck) void refresh();
    }
  }

  function apply(view: CollaborationView) {
    setSnapshot((current) => (current ? { ...current, view } : current));
  }

  return { snapshot, pending, error, readError, epoch, active, refresh, transact, apply };
}
