import { useEffect, useRef, useState } from 'react';
import { dateText } from '../../api/client';
import { createSpace } from '../../api/workspaces';
import { buildUrlWithParams, stripForeignQueryParams } from '../../router/routes';
import { useRecentSpaces } from '../workspaces/useRecentSpaces';
import '../../space-entry.css';

export function HomeSpaceSection({ onOpen }: { onOpen: (id: string) => void }) {
  const [idea, setIdea] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const operation = useRef<string | null>(null);
  const { recent, listError, retry } = useRecentSpaces();

  useEffect(() => () => request.current?.abort(), []);

  async function start() {
    if (!idea.trim() || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    setError('');
    try {
      const result = await createSpace(
        { idea, operationId: (operation.current ??= crypto.randomUUID()) },
        controller.signal,
      );
      if (!controller.signal.aborted) onOpen(result.id);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : '无法保存新想法。');
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setSaving(false);
      }
    }
  }

  return (
    <div className="home-space-entry">
      <section className="home-focus-calendar" aria-labelledby="home-space-idea">
        <h2 id="home-space-idea">新想法</h2>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void start();
          }}
        >
          <input
            aria-label="写下一句话"
            placeholder="写下一句话"
            value={idea}
            maxLength={4000}
            disabled={saving}
            onChange={(event) => {
              operation.current = null;
              setIdea(event.target.value);
            }}
          />
          <button className="primary-button" type="submit" disabled={saving || !idea.trim()}>
            {saving ? '正在保存…' : '开始'}
          </button>
        </form>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </section>
      <section className="home-focus-calendar" aria-labelledby="home-space-recent">
        <h2 id="home-space-recent">最近工作</h2>
        {listError ? (
          <p role="alert">
            读取最近工作失败。{' '}
            <button className="text-button" type="button" onClick={retry}>
              重试
            </button>
          </p>
        ) : recent?.items.length ? (
          <ul>
            {recent.items.slice(0, 5).map((item) => {
              const { pathname, search, hash } = window.location;
              const query = new URLSearchParams(stripForeignQueryParams('workspace', search).search);
              query.set('space', item.id);
              return (
                <li key={item.id}>
                  <a
                    href={buildUrlWithParams(pathname, query, hash)}
                    onClick={(event) => {
                      if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
                        return;
                      event.preventDefault();
                      onOpen(item.id);
                    }}
                  >
                    {item.blocked ? '受保护的工作空间' : item.title}
                  </a>
                  <time dateTime={item.updatedAt}>{dateText(item.updatedAt)}</time>
                </li>
              );
            })}
          </ul>
        ) : !recent ? (
          <p className="home-focus-empty" role="status">
            正在读取最近工作…
          </p>
        ) : (
          <p className="home-focus-empty">写下第一个想法后，可以从这里继续。</p>
        )}
        {recent?.warnings.map((warning) => (
          <p className="home-focus-empty" role="status" key={warning}>
            {warning}
          </p>
        ))}
      </section>
    </div>
  );
}
