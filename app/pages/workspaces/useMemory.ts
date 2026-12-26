import { useCallback, useEffect, useRef, useState } from 'react';
import type { MemoryCommand, MemoryView } from '../../../services/memory/types';
import { readMemory, writeMemory } from '../../api/memory-research';
import { useLatestAsync } from '../../hooks/useLatestAsync';

export function useMemory(open: boolean, spaceId?: string, context?: string, available = true) {
  const scope = JSON.stringify([spaceId, context]);
  const { data, error, loading, run, reset } = useLatestAsync<{ scope: string; view: MemoryView }>();
  const [choices, setChoices] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const writePending = useRef(false);
  const retryWrite = useRef<{ key: string; id: string } | null>(null);
  const enabled = available && (open || choices.length > 0);
  const view = enabled && !error && (!loading || saving) && data?.scope === scope ? data.view : undefined;

  const applyChoices = useCallback((next?: { view: MemoryView }) => {
    if (!next) return;
    setChoices((current) => {
      const allowed = current.filter(
        (id) => !next.view.paused && next.view.preferences.some((item) => item.id === id && !item.paused),
      );
      return allowed.length === current.length ? current : allowed;
    });
  }, []);

  const reload = useCallback(async () => {
    const result = await run(async ({ signal }) => ({ scope, view: await readMemory(spaceId, signal) }));
    applyChoices(result);
    return result?.view;
  }, [applyChoices, run, scope, spaceId]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      if (enabled) void reload();
      else reset();
    });
    if (!enabled)
      return () => {
        active = false;
      };
    const check = () => {
      if (document.visibilityState !== 'hidden' && !writePending.current) void reload();
    };
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      active = false;
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [enabled, reload, reset]);

  async function execute(command: MemoryCommand) {
    if (!view || loading || writePending.current) return;
    const input = { revision: view.revision, spaceId, command };
    const key = JSON.stringify(input);
    if (retryWrite.current?.key !== key) retryWrite.current = { key, id: crypto.randomUUID() };
    const operationId = retryWrite.current.id;
    writePending.current = true;
    setSaving(true);
    const result = await run(async ({ signal }) => ({
      scope,
      view: await writeMemory({ ...input, operationId }, signal),
    }));
    writePending.current = false;
    setSaving(false);
    applyChoices(result);
    if (result) retryWrite.current = null;
    return result?.view;
  }

  return {
    view,
    error,
    loading,
    choices,
    setChoices,
    hints: view?.paused ? [] : (view?.preferences.filter(({ id, paused }) => !paused && choices.includes(id)) ?? []),
    reload,
    execute,
  };
}
