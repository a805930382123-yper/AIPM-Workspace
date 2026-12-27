import { useCallback, useEffect, useRef, useState } from 'react';
import type { CollaborationView } from '../../../services/collaboration/types';
import type { ModelOption, SpaceView } from '../../../services/workspaces/types';
import { ApiError } from '../../api/client';
import { getCollaboration } from '../../api/collaboration';
import { getSpace, getSpaceModels } from '../../api/workspaces';

type Snapshot = { key: string; view: CollaborationView; workspace: SpaceView; models: ModelOption[] };
type Action = 'preview' | 'execute' | 'cancel' | 'save' | 'download' | 'handoff';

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
    function verify() {
      read.current?.abort();
      read.current = null;
      work.current?.abort();
      work.current = null;
      setSnapshot(null);
      setPending(null);
      setEpoch((value) => value + 1);
      void refresh();
    }
    queueMicrotask(() => {
      if (mounted) verify();
    });
    document.addEventListener('visibilitychange', verify);
    window.addEventListener('focus', verify);
    return () => {
      mounted = false;
      read.current?.abort();
      read.current = null;
      work.current?.abort();
      work.current = null;
      document.removeEventListener('visibilitychange', verify);
      window.removeEventListener('focus', verify);
    };
  }, [refresh]);

  useEffect(() => {
    if (!workspaceKey) return;
    const timer = window.setInterval(() => void refresh(), active ? 850 : 4000);
    return () => window.clearInterval(timer);
  }, [active, refresh, workspaceKey]);

  async function transact<T>(action: Action, request: (signal: AbortSignal) => Promise<T>) {
    if (!workspaceKey || work.current) return;
    read.current?.abort();
    read.current = null;
    const controller = new AbortController();
    work.current = controller;
    setPending(action);
    setError('');
    let recheck = false;
    try {
      const result = await request(controller.signal);
      if (!controller.signal.aborted) return result;
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && (failure.status === 403 || failure.status === 409)) {
        setEpoch((value) => value + 1);
        setSnapshot(null);
        recheck = true;
      }
      setError(failure instanceof Error ? failure.message : '操作未完成，请重试。');
    } finally {
      if (work.current === controller) {
        work.current = null;
        setPending(null);
        if (recheck) void refresh();
      }
    }
  }

  function apply(view: CollaborationView) {
    setSnapshot((current) => (current ? { ...current, view } : current));
  }

  return { snapshot, pending, error, readError, epoch, active, refresh, transact, apply };
}
