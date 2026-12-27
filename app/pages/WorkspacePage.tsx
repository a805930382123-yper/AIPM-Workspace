import { useEffect, useRef, useState, type FormEvent } from 'react';
import { dateText } from '../api/client';
import { createSpace } from '../api/workspaces';
import type { CollaborationScratch } from './workspaces/CollaborationDialog';
import { useRecentSpaces } from './workspaces/useRecentSpaces';
import { WorkspaceEditor } from './workspaces/WorkspaceEditor';
import './workspaces/workspace.css';

type WorkspacePageProps = {
  spaceId?: string;
  onOpen: (id: string) => void;
  onNew: () => void;
  onSettings: () => void;
};

function WorkspaceStart({ onOpen }: Pick<WorkspacePageProps, 'onOpen'>) {
  const [idea, setIdea] = useState('');
  const { recent, listError, retry } = useRecentSpaces();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  const requestId = useRef<string | null>(null);

  useEffect(() => () => pending.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!idea.trim() || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setCreating(true);
    setError('');
    try {
      const result = await createSpace(
        { idea, operationId: (requestId.current ??= crypto.randomUUID()) },
        controller.signal,
      );
      if (!controller.signal.aborted) onOpen(result.id);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : '无法保存新想法。');
    } finally {
      if (!controller.signal.aborted) {
        pending.current = null;
        setCreating(false);
      }
    }
  }

  return (
    <>
      <section className="p2-start" aria-labelledby="p2-start-title">
        <h1 id="p2-start-title">从一个想法开始</h1>
        <p>写下当下想做的事。背景和目标可以边讨论边补。</p>
        <form onSubmit={submit}>
          <input
            aria-label="用一句话记下想法"
            value={idea}
            maxLength={4000}
            placeholder="例如，给采购做一份缺货晨报"
            autoFocus
            disabled={creating}
            onChange={(event) => {
              requestId.current = null;
              setIdea(event.target.value);
            }}
          />
          <button type="submit" className="p2-primary" disabled={!idea.trim() || creating}>
            {creating ? '正在保存…' : '开始工作'}
          </button>
        </form>
        {error && <p role="alert">{error}</p>}
      </section>
      <section className="p2-recent" aria-labelledby="p2-recent-title">
        <h2 id="p2-recent-title">最近工作</h2>
        {listError ? (
          <p role="alert">
            读取最近工作失败。 <button onClick={retry}>重试</button>
          </p>
        ) : !recent ? (
          <p role="status">正在读取最近工作…</p>
        ) : recent.items.length ? (
          <ul>
            {recent.items.map((item) => (
              <li key={item.id}>
                <button onClick={() => onOpen(item.id)}>
                  <span>{item.blocked ? '受保护的工作空间' : item.title}</span>
                  <time dateTime={item.updatedAt}>{dateText(item.updatedAt)}</time>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p>写下第一个想法后，可以从这里继续。</p>
        )}
        {recent?.warnings.map((warning) => (
          <p key={warning} role="status">
            {warning}
          </p>
        ))}
      </section>
    </>
  );
}

export function WorkspacePage({ spaceId, ...actions }: WorkspacePageProps) {
  const [collaborationScratch] = useState(() => new Map<string, CollaborationScratch>());
  return (
    <div className="page p2-workspace">
      {spaceId ? (
        <WorkspaceEditor key={spaceId} spaceId={spaceId} collaborationScratch={collaborationScratch} {...actions} />
      ) : (
        <WorkspaceStart onOpen={actions.onOpen} />
      )}
    </div>
  );
}

export default WorkspacePage;
