import { useEffect, useId, useRef, useState } from 'react';
import type { SpaceRef } from '../../services/workspaces/types';
import { commandSpace, createSpace, getSpace } from '../api/workspaces';
import { ApiError } from '../api/client';
import { useRecentSpaces } from '../pages/workspaces/useRecentSpaces';
import '../space-entry.css';

function SpacePicker({ id, busy, onAttach }: { id: string; busy: boolean; onAttach: (id: string) => void }) {
  const [selected, setSelected] = useState('');
  const { recent, listError, retry } = useRecentSpaces();
  const available = recent?.items.filter((item) => !item.blocked) ?? [];
  return (
    <div className="space-source-picker" id={id}>
      {listError ? (
        <p role="alert">
          读取工作空间失败。{' '}
          <button className="text-button" type="button" onClick={retry}>
            重试
          </button>
        </p>
      ) : !recent ? (
        <p role="status">正在读取工作空间…</p>
      ) : available.length === 0 ? (
        <p>没有可加入的工作空间。</p>
      ) : (
        <>
          <label>
            选择工作空间
            <select disabled={busy} value={selected} onChange={(event) => setSelected(event.target.value)}>
              <option value="">请选择</option>
              {available.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="secondary-button"
            disabled={busy || !available.some((item) => item.id === selected)}
            onClick={() => onAttach(selected)}
          >
            {busy ? '正在加入…' : '加入并打开'}
          </button>
        </>
      )}
    </div>
  );
}

export function SpaceSourceActions({
  source,
  onOpen,
  compactTitle,
  disabled,
  verifySource,
}: {
  source: SpaceRef;
  onOpen: (id: string) => void;
  compactTitle?: string;
  disabled?: boolean;
  verifySource?: (signal: AbortSignal) => Promise<void>;
}) {
  const pickerId = useId();
  const [choosing, setChoosing] = useState(false);
  const [pending, setPending] = useState<'open' | 'attach'>();
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const openOperation = useRef<string | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function open(target?: string) {
    if (disabled || request.current) return;
    const controller = new AbortController();
    const signal = controller.signal;
    request.current = controller;
    setPending(target ? 'attach' : 'open');
    setError('');
    try {
      if (verifySource) await verifySource(signal);
      if (signal.aborted) return;
      if (target) {
        const space = await getSpace(target, signal);
        if (signal.aborted) return;
        if (space.blocked) {
          setChoosing(false);
          setError('该工作空间受保护，请重新选择。');
          return;
        }
        await commandSpace(
          target,
          {
            revision: space.revision,
            operationId: crypto.randomUUID(),
            command: { type: 'attach', ref: source },
          },
          signal,
        );
        if (!signal.aborted) onOpen(target);
      } else {
        const space = await createSpace(
          { ref: source, operationId: (openOperation.current ??= crypto.randomUUID()) },
          signal,
        );
        if (!signal.aborted) onOpen(space.id);
      }
    } catch (failure) {
      if (!signal.aborted) {
        if (failure instanceof ApiError && (failure.status === 403 || failure.status === 404)) setChoosing(false);
        setError(failure instanceof Error ? failure.message : '无法打开工作空间。');
      }
    } finally {
      if (!signal.aborted) {
        request.current = null;
        setPending(undefined);
      }
    }
  }

  return (
    <div className={compactTitle ? 'space-source-actions is-compact' : 'space-source-actions'}>
      <button
        type="button"
        className="text-button"
        disabled={disabled || Boolean(pending)}
        aria-label={compactTitle ? `进入「${compactTitle}」` : undefined}
        onClick={() => void open()}
      >
        {pending === 'open' ? '正在打开…' : compactTitle ? '进入' : '打开工作空间'}
      </button>
      {!compactTitle && (
        <button
          type="button"
          className="text-button"
          disabled={disabled || Boolean(pending)}
          aria-expanded={choosing}
          aria-controls={choosing ? pickerId : undefined}
          onClick={() => {
            setError('');
            setChoosing(!choosing);
          }}
        >
          {choosing ? '收起空间选择' : '加入已有空间'}
        </button>
      )}
      {choosing && <SpacePicker id={pickerId} busy={disabled || Boolean(pending)} onAttach={(id) => void open(id)} />}
      {error && (
        <p className="form-error space-source-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
