import { useCallback, useEffect, useRef, useState } from 'react';
import type { DraftInput, SpaceCommand, SpaceView } from '../../../services/workspaces/types';
import { ApiError } from '../../api/client';
import { commandSpace, getSpace } from '../../api/workspaces';

type Edit = DraftInput & { base: string };
type Scratch = { edit?: Edit; text: string };
type Action = 'save' | 'command' | 'preview' | 'ask' | 'export' | 'check';
type Failure = { message: string; source?: 'composer' };
const sameText = (a: DraftInput, b: DraftInput) => a.body === b.body && a.questions === b.questions;
const hasSourceHistory = (view: SpaceView | null) =>
  Boolean(
    view &&
    (view.blocked ||
      view.sources.length ||
      view.messages.some((message) => message.role === 'assistant' && message.refs.length)),
  );

function readScratch(key: string): Scratch {
  try {
    const value = window.sessionStorage.getItem(key);
    if (value) return JSON.parse(value) as Scratch;
  } catch {
    // A browser can disable session storage or clear it while the page is closed.
  }
  return { text: '' };
}

export function useSpaceSession(id: string, pauseAutosave = false) {
  const key = `aipm.workspace.scratch.${id}`;
  const [scratch, setScratch] = useState(() => readScratch(key));
  const scratchRef = useRef(scratch);
  const [view, setView] = useState<SpaceView | null>(null);
  const current = useRef<SpaceView | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [failure, setFailure] = useState<Failure>();
  const [storageFailed, setStorageFailed] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [savePaused, setSavePaused] = useState(false);
  const read = useRef<AbortController | null>(null);
  const work = useRef<AbortController | null>(null);
  const asking = useRef(false);
  const pendingEdit = useRef<Edit | undefined>(undefined);
  const mounted = useRef(false);

  const updateScratch = useCallback(
    (next: Scratch) => {
      scratchRef.current = next;
      setScratch(next);
      try {
        if (next.edit || next.text) window.sessionStorage.setItem(key, JSON.stringify(next));
        else window.sessionStorage.removeItem(key);
        setStorageFailed(false);
      } catch {
        setStorageFailed(Boolean(next.edit || next.text));
      }
    },
    [key],
  );

  const apply = useCallback(
    (next: SpaceView, saved?: Edit) => {
      current.current = next;
      setView(next);
      setReadFailed(false);
      const { edit, text } = scratchRef.current;
      if (!edit || next.blocked) return;
      if (edit === saved || (sameText(edit, next.draft) && edit.cursor === next.draft.cursor)) updateScratch({ text });
      else if (saved?.base === edit.base || sameText(edit, next.draft)) {
        if (edit.base !== next.draft.revision) updateScratch({ text, edit: { ...edit, base: next.draft.revision } });
      }
    },
    [updateScratch],
  );

  const refresh = useCallback(async () => {
    read.current?.abort();
    const controller = new AbortController();
    read.current = controller;
    try {
      const next = await getSpace(id, controller.signal);
      if (!controller.signal.aborted) apply(next);
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (
        !current.current ||
        hasSourceHistory(current.current) ||
        (failure instanceof ApiError && failure.status === 403)
      ) {
        current.current = null;
        setView(null);
        setReadFailed(true);
        setFailure({ message: '无法重新核对工作空间。编辑内容暂存在当前浏览器标签页。' });
      }
    }
  }, [id, apply]);

  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    queueMicrotask(() => {
      if (!disposed) void refresh();
    });
    const verify = () => {
      if (
        document.visibilityState !== 'hidden' &&
        (!work.current || asking.current) &&
        hasSourceHistory(current.current)
      )
        void refresh();
    };
    const timer = window.setInterval(verify, 4000);
    window.addEventListener('focus', verify);
    document.addEventListener('visibilitychange', verify);
    return () => {
      disposed = true;
      mounted.current = false;
      read.current?.abort();
      work.current?.abort();
      clearInterval(timer);
      window.removeEventListener('focus', verify);
      document.removeEventListener('visibilitychange', verify);
    };
  }, [refresh]);

  function updateDraft(value: DraftInput) {
    const latest = current.current;
    if (!latest || latest.blocked) return;
    const { edit, text } = scratchRef.current;
    const unchanged = sameText(value, latest.draft) && value.cursor === latest.draft.cursor;
    updateScratch({
      text,
      edit: unchanged && !pendingEdit.current ? undefined : { ...value, base: edit?.base ?? latest.draft.revision },
    });
  }

  function updateText(text: string) {
    updateScratch({ ...scratchRef.current, text });
  }

  function clearText(sent: string) {
    if (scratchRef.current.text === sent) updateText('');
  }

  function resolveConflict(useMine: boolean) {
    const latest = current.current;
    const { text, edit } = scratchRef.current;
    if (!latest || latest.blocked || !edit) return;
    updateScratch({ text, edit: useMine ? { ...edit, base: latest.draft.revision } : undefined });
    setSavePaused(false);
    setFailure(undefined);
  }

  const execute = useCallback(
    async <T>(
      name: Action,
      operation: (latest: SpaceView, signal: AbortSignal) => Promise<T>,
      errorSource?: Failure['source'],
    ) => {
      const latest = current.current;
      if (!latest || work.current) return;
      read.current?.abort();
      const controller = new AbortController();
      work.current = controller;
      asking.current = name === 'ask';
      setAction(name);
      setFailure((previous) => (name === 'save' && previous?.source === 'composer' ? previous : undefined));
      try {
        const result = await operation(latest, controller.signal);
        if (mounted.current && !controller.signal.aborted) return result;
      } catch (failure) {
        if (!mounted.current) return;
        if (name === 'save') setSavePaused(true);
        const canceled = controller.signal.aborted;
        const check = failure instanceof ApiError && (failure.status === 409 || failure.status === 403);
        if (check || name === 'ask' || name === 'check') await refresh();
        if (mounted.current)
          setFailure({
            message: canceled
              ? '已请求取消。已发起的尝试可能计入额度，输入已保留。'
              : failure instanceof Error
                ? failure.message
                : '操作失败，请稍后重试。',
            source: canceled ? undefined : errorSource,
          });
      } finally {
        if (mounted.current) {
          if (asking.current) read.current?.abort();
          asking.current = false;
          work.current = null;
          setAction(null);
        }
      }
    },
    [refresh],
  );

  const mutate = useCallback(
    async (latest: SpaceView, command: SpaceCommand, signal: AbortSignal, edit?: Edit) => {
      const next = await commandSpace(
        id,
        { revision: latest.revision, operationId: crypto.randomUUID(), command },
        signal,
      );
      signal.throwIfAborted();
      apply(next, edit);
      return next;
    },
    [id, apply],
  );

  const flush = useCallback(
    async (latest: SpaceView, signal: AbortSignal) => {
      const edit = scratchRef.current.edit;
      if (latest.blocked || !edit) return latest;
      if (edit.base !== latest.draft.revision) throw Error('草稿已在别处更新。请先核对服务端版本。');
      const { body, questions, cursor } = edit;
      pendingEdit.current = edit;
      try {
        const saved = await mutate(latest, { type: 'save', draft: { body, questions, cursor } }, signal, edit);
        setSavePaused(false);
        return saved;
      } catch (failure) {
        if (!signal.aborted) setSavePaused(true);
        throw failure;
      } finally {
        pendingEdit.current = undefined;
      }
    },
    [mutate],
  );

  const save = useCallback(() => execute('save', flush), [execute, flush]);
  const conflict = Boolean(view && !view.blocked && scratch.edit && scratch.edit.base !== view.draft.revision);
  useEffect(() => {
    if (!view || view.blocked || !scratch.edit || action || conflict || savePaused || pauseAutosave) return;
    const timer = window.setTimeout(() => {
      if (document.visibilityState !== 'hidden') void save();
    }, 850);
    return () => clearTimeout(timer);
  }, [view, scratch.edit, action, conflict, savePaused, pauseAutosave, save]);

  useEffect(() => {
    if (!storageFailed) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [storageFailed]);

  return {
    view,
    readFailed,
    draft: scratch.edit ?? view?.draft,
    draftPending: Boolean(scratch.edit),
    text: scratch.text,
    conflict,
    storageFailed,
    error: failure?.message ?? '',
    errorSource: failure?.source,
    action,
    refresh,
    execute,
    flush,
    mutate,
    save,
    apply,
    updateDraft,
    updateText,
    clearText,
    resolveConflict,
    cancel: () => work.current?.abort(),
  };
}
