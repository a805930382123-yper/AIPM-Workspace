import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import type {
  CollaborationRun,
  CollaborationView,
  Deliverable,
  DeliverableKind,
  ExportFormat,
  HandoffPreviewRequest,
  HandoffReceipt,
  HandoffTarget,
  SavedDeliverable,
} from '../../../services/collaboration/types';
import { dateText } from '../../api/client';
import {
  cancelCollaboration,
  cancelHandoff,
  downloadCollaboration,
  editCollaboration,
  prepareCollaborationFeishuCopy,
} from '../../api/collaboration';
import { DemoTrial } from './DemoTrial';
import { FeishuCopyActions } from './FeishuCopyActions';
import { checklistPreview } from './checklistPreview';
import { deliverableLabels, handoffLabels, saveCollaborationFile } from './collaborationDisplay';
import type { useCollaborationSession } from './useCollaborationSession';

type Edit = { base: string; markdown: string; operationId: string };
export type CollaborationEdits = Record<string, Edit | undefined>;
type Session = ReturnType<typeof useCollaborationSession>;

const statusLabels: Record<Deliverable['status'], string> = {
  queued: '等待开始',
  running: '正在生成',
  succeeded: '草稿已保存',
  failed: '生成失败',
  cancelled: '已取消',
  interrupted: '运行中断',
  blocked: '内容已保护',
};
const handoffStatus: Record<HandoffReceipt['status'], string> = {
  running: '正在本机演练',
  simulated: '本机演练完成',
  failed: '演练失败',
  cancelled: '已取消演练',
  interrupted: '演练中断',
  blocked: '交接内容已保护',
};
const officeLabels: Record<DeliverableKind, string> = {
  brief: 'Word',
  checklist: 'Excel',
  demo: 'PowerPoint',
};
const officeExtensions: Record<DeliverableKind, string> = { brief: 'docx', checklist: 'xlsx', demo: 'pptx' };
const running = (item: Deliverable) => item.status === 'queued' || item.status === 'running';

export function CollaborationResults({
  spaceId,
  view,
  paused,
  session,
  runId,
  onRun,
  edits,
  onEdit,
  onRetry,
  onHandoff,
}: {
  spaceId: string;
  view: CollaborationView | undefined;
  paused: boolean;
  session: Session;
  runId: string | undefined;
  onRun: (id: string) => void;
  edits: CollaborationEdits;
  onEdit: (key: string, edit: Edit | undefined) => void;
  onRetry: (run: CollaborationRun) => void;
  onHandoff: (request: HandoffPreviewRequest) => void;
}) {
  const [choice, setChoice] = useState<{ run: string; kind: DeliverableKind }>();
  if (!view) return null;
  const runs = [...view.runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const run = runs.find(({ id }) => id === runId) ?? runs[0];
  if (!run) return <p className="p5-empty">生成后的成果和进度会保存在这里。</p>;
  return (
    <div className="p5-results">
      {runs.length > 1 && (
        <label className="p5-row">
          <strong>查看哪一轮</strong>
          <select value={run.id} onChange={(event) => onRun(event.target.value)}>
            {runs.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {dateText(entry.createdAt)} ·{' '}
                {entry.blocked ? '受保护的成果' : entry.kinds.map((kind) => deliverableLabels[kind]).join('、')}
              </option>
            ))}
          </select>
        </label>
      )}
      {run.blocked ? (
        <p className="p2-banner" role="status">
          当前成果的资料范围或授权已变化，内容已保护。
        </p>
      ) : (
        <RunResults
          key={run.id}
          run={run}
          trialScope={paused ? undefined : JSON.stringify([session.epoch, view.spaceRevision, view.contextRevision])}
          receipts={view.handoffs.filter((item) => item.runId === run.id)}
          spaceId={spaceId}
          session={session}
          edits={edits}
          onEdit={onEdit}
          kind={choice?.run === run.id ? choice.kind : undefined}
          onKind={(kind) => setChoice({ run: run.id, kind })}
          onRetry={onRetry}
          onHandoff={onHandoff}
        />
      )}
    </div>
  );
}

function RunResults({
  run,
  trialScope,
  receipts,
  spaceId,
  session,
  edits,
  onEdit,
  kind,
  onKind,
  onRetry,
  onHandoff,
}: {
  run: CollaborationRun;
  trialScope: string | undefined;
  receipts: HandoffReceipt[];
  spaceId: string;
  session: Session;
  edits: CollaborationEdits;
  onEdit: (key: string, edit: Edit | undefined) => void;
  kind: DeliverableKind | undefined;
  onKind: (kind: DeliverableKind) => void;
  onRetry: (run: CollaborationRun) => void;
  onHandoff: (request: HandoffPreviewRequest) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [selection, setSelection] = useState<DeliverableKind[]>();
  const [target, setTarget] = useState<HandoffTarget>('feishu');
  const safeItems = run.items.filter((item) => item.status === 'succeeded' && item.result);
  const selected = safeItems.find((item) => item.kind === kind) ?? safeItems[0];
  const copyKind = selected?.kind;
  const result = selected?.result;
  const leadingTitle = result ? `# ${result.title}\n` : '';
  const displayedMarkdown = result?.markdown.startsWith(leadingTitle)
    ? result.markdown.slice(leadingTitle.length).trimStart()
    : result?.markdown;
  const editKey = selected && `${run.id}/${selected.kind}`;
  const edit = editKey ? edits[editKey] : undefined;
  const unsaved = Boolean(edit && result && edit.markdown !== result.markdown);
  const conflict = Boolean(unsaved && edit?.base !== result?.revision);
  const active = run.items.some(running);
  const busy = Boolean(session.pending);
  const copyDisabled = conflict
    ? '请先核对并保存成果。'
    : unsaved
      ? '请先保存成果。'
      : editing
        ? '请先退出编辑。'
        : busy
          ? '请等当前操作完成。'
          : undefined;
  const bundleItems = safeItems.filter((item) => !selection || selection.includes(item.kind));
  const bundleHasUnsaved = bundleItems.some(({ kind, result }) => {
    const edit = edits[`${run.id}/${kind}`];
    return edit && edit.markdown !== result?.markdown;
  });

  async function save() {
    if (!edit || !selected || !editKey || conflict) return;
    const next = await session.transact('save', (signal) =>
      editCollaboration(
        spaceId,
        {
          runId: run.id,
          kind: selected.kind,
          revision: edit.base,
          markdown: edit.markdown,
          operationId: edit.operationId,
        },
        signal,
      ),
    );
    if (next) {
      session.apply(next);
      onEdit(editKey, undefined);
      setEditing(false);
    }
  }

  async function download(items: SavedDeliverable[], format: ExportFormat) {
    await session.transact('download', async (signal) => {
      const file = await downloadCollaboration(spaceId, { runId: run.id, items, format }, signal);
      signal.throwIfAborted();
      const encodedName = /filename\*=UTF-8''([^;]+)/iu.exec(file.disposition)?.[1];
      const fallback =
        format === 'zip'
          ? '深度协作任务包.zip'
          : `${deliverableLabels[items[0].kind]}.${format === 'markdown' ? 'md' : officeExtensions[items[0].kind]}`;
      saveCollaborationFile(file.blob, encodedName ? decodeURIComponent(encodedName) : fallback);
    });
  }

  async function cancel(handoffId?: string) {
    const operationId = crypto.randomUUID();
    const next = await session.transact('cancel', (signal) =>
      handoffId
        ? cancelHandoff(spaceId, { id: handoffId, operationId }, signal)
        : cancelCollaboration(spaceId, { runId: run.id, execution: run.execution, operationId }, signal),
    );
    if (next) session.apply(next);
  }

  return (
    <>
      <div className="p5-run-heading">
        <div>
          <h3>本轮成果</h3>
          <p>
            {run.method === 'local' ? '本机整理' : '模型生成'} · {dateText(run.createdAt)}
          </p>
        </div>
        {active && (
          <button type="button" className="p2-quiet" disabled={busy} onClick={() => void cancel()}>
            取消剩余生成
          </button>
        )}
        {!active && run.resumable && (
          <button type="button" className="p2-quiet" disabled={busy} onClick={() => onRetry(run)}>
            仅重试未完成项
          </button>
        )}
      </div>
      {run.stale && <p className="p2-banner">这轮成果基于较早的手稿。可保留，或使用当前手稿重新准备。</p>}
      <ul className="p5-status-list" aria-label="成果进度">
        {run.items.map((item) => (
          <li key={item.kind}>
            {item.result ? (
              <button
                type="button"
                aria-pressed={selected?.kind === item.kind}
                onClick={() => {
                  onKind(item.kind);
                  setEditing(false);
                }}
              >
                {deliverableLabels[item.kind]}
              </button>
            ) : (
              <strong>{deliverableLabels[item.kind]}</strong>
            )}
            <span className="p5-item-status" data-status={item.status} role="status">
              {statusLabels[item.status]}
            </span>
            {item.error && <p>{item.error}</p>}
          </li>
        ))}
      </ul>
      {active && run.method === 'model' && <p className="p5-muted">取消时，已经发出的模型调用可能计入用量。</p>}
      {result && selected && editKey && (
        <section className="p5-document" aria-label={`${deliverableLabels[selected.kind]}成果草稿`}>
          <div className="p5-run-heading">
            <div>
              <h3>{result.title}</h3>
              <p>{unsaved ? '有未保存的修改' : result.edited ? '已保存人工修改' : '协作成果草稿'}</p>
            </div>
            {!(editing || unsaved) && (
              <button type="button" className="p2-quiet" onClick={() => setEditing(true)}>
                编辑成果
              </button>
            )}
          </div>
          {trialScope !== undefined && (copyKind === 'brief' || copyKind === 'checklist') && (
            <FeishuCopyActions
              key={JSON.stringify([spaceId, run.id, copyKind])}
              scope={JSON.stringify([trialScope, result.revision, copyDisabled])}
              description="仅复制这份成果，请先核对敏感信息。"
              disabledReason={copyDisabled}
              prepare={(signal) =>
                prepareCollaborationFeishuCopy(
                  spaceId,
                  { runId: run.id, kind: copyKind, revision: result.revision },
                  signal,
                )
              }
              recheck={session.refresh}
            />
          )}
          {selected.kind === 'demo' &&
            trialScope !== undefined &&
            (editing || unsaved ? (
              unsaved && <p className="p5-muted">请先保存成果，再试跑 Demo。</p>
            ) : (
              <DemoTrial
                key={JSON.stringify([spaceId, run.id, result.revision, trialScope])}
                spaceId={spaceId}
                runId={run.id}
                revision={result.revision}
                session={session}
              />
            ))}
          {editing || unsaved ? (
            <>
              {conflict && edit && (
                <div className="p2-conflict" role="alert">
                  <p>这份成果已有新版本。你的修改仍在，请先核对已保存版本。</p>
                  <details className="p5-details">
                    <summary>查看已保存版本</summary>
                    <pre className="p2-exact">{result.markdown}</pre>
                  </details>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      onEdit(editKey, { ...edit, base: result.revision, operationId: crypto.randomUUID() })
                    }
                  >
                    用当前版本继续编辑
                  </button>
                </div>
              )}
              <label className="p5-document-field">
                <span>成果正文（Markdown）</span>
                <textarea
                  rows={9}
                  maxLength={60000}
                  value={edit?.markdown ?? result.markdown}
                  disabled={session.pending === 'save'}
                  onChange={(event) =>
                    onEdit(editKey, {
                      base: edit?.base ?? result.revision,
                      markdown: event.target.value,
                      operationId: crypto.randomUUID(),
                    })
                  }
                />
              </label>
              <div className="p5-actions">
                <button
                  type="button"
                  className="p2-quiet"
                  disabled={session.pending === 'save'}
                  onClick={() => {
                    if (unsaved && !window.confirm('舍弃这份成果的未保存修改？')) return;
                    onEdit(editKey, undefined);
                    setEditing(false);
                  }}
                >
                  {unsaved ? '舍弃修改' : '退出编辑'}
                </button>
                <button
                  type="button"
                  className="p2-primary"
                  disabled={busy || !unsaved || conflict || !edit?.markdown.trim() || edit.markdown.includes('\0')}
                  onClick={() => void save()}
                >
                  保存成果
                </button>
              </div>
            </>
          ) : (
            <div className="p5-markdown p3-business-result" tabIndex={0}>
              <ReactMarkdown
                skipHtml
                remarkPlugins={selected.kind === 'checklist' ? [checklistPreview] : undefined}
                components={{
                  img: ({ alt }) => alt,
                  a: ({ children }) => <span>{children}</span>,
                  table: ({ children }) => (
                    <div className="p5-table">
                      <p className="p5-table-hint">横向滚动可查看四列</p>
                      <div className="p5-table-scroll" role="region" aria-label="技术核对表" tabIndex={0}>
                        <table>{children}</table>
                      </div>
                    </div>
                  ),
                  th: ({ children }) => <th scope="col">{children}</th>,
                }}
              >
                {displayedMarkdown}
              </ReactMarkdown>
            </div>
          )}
          <div className="p5-actions p5-document-actions">
            <button
              type="button"
              disabled={busy || unsaved}
              onClick={() => void download([{ kind: selected.kind, revision: result.revision }], 'markdown')}
            >
              导出 Markdown
            </button>
            <button
              type="button"
              disabled={busy || unsaved}
              onClick={() => void download([{ kind: selected.kind, revision: result.revision }], 'office')}
            >
              导出 {officeLabels[selected.kind]}
            </button>
          </div>
          <details className="p5-details">
            <summary>交接演练</summary>
            <p className="p5-muted">用这份已保存成果演练交接。预览后可带走材料。</p>
            <div className="p5-row">
              <label>
                目标{' '}
                <select value={target} onChange={(event) => setTarget(event.target.value as HandoffTarget)}>
                  {Object.entries(handoffLabels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                disabled={busy || unsaved}
                onClick={() => onHandoff({ runId: run.id, kind: selected.kind, revision: result.revision, target })}
              >
                预览交接内容
              </button>
            </div>
          </details>
        </section>
      )}
      {safeItems.length > 0 && (
        <details className="p5-details p5-bundle">
          <summary>打包交付</summary>
          <div className="p5-check-list" role="group" aria-label="任务包中的成果">
            {safeItems.map(({ kind }) => (
              <label className="p2-check" key={kind}>
                <input
                  type="checkbox"
                  checked={!selection || selection.includes(kind)}
                  onChange={(event) =>
                    setSelection(
                      event.target.checked
                        ? [...(selection ?? []), kind]
                        : bundleItems.filter((item) => item.kind !== kind).map((item) => item.kind),
                    )
                  }
                />
                {deliverableLabels[kind]}
              </label>
            ))}
          </div>
          <p className="p5-muted">
            {bundleHasUnsaved ? '请先保存所选成果的修改。' : '任务包含所选成果的 Markdown 和可编辑 Office 文件。'}
          </p>
          <button
            type="button"
            disabled={busy || bundleHasUnsaved || !bundleItems.length}
            onClick={() =>
              void download(
                bundleItems.map(({ kind, result }) => ({ kind, revision: result!.revision })),
                'zip',
              )
            }
          >
            下载 ZIP 任务包
          </button>
        </details>
      )}
      {receipts.length > 0 && (
        <section className="p5-handoff-receipts" aria-label="交接演练记录">
          <h3>交接演练记录</h3>
          <ul className="p5-status-list">
            {[...receipts].reverse().map((receipt) => (
              <li key={receipt.id}>
                <strong>
                  {deliverableLabels[receipt.kind]} · {handoffLabels[receipt.target]}
                </strong>
                <span className="p5-item-status" data-status={receipt.status} role="status">
                  {handoffStatus[receipt.status]}，未真实发送
                </span>
                {receipt.status === 'running' && (
                  <button type="button" disabled={busy} onClick={() => void cancel(receipt.id)}>
                    取消演练
                  </button>
                )}
                {(['failed', 'cancelled', 'interrupted'] as const).some((status) => receipt.status === status) &&
                  safeItems.map((item) =>
                    item.kind === receipt.kind && item.result ? (
                      <button
                        type="button"
                        key={item.kind}
                        disabled={busy || Boolean(edits[`${run.id}/${item.kind}`])}
                        onClick={() =>
                          onHandoff({
                            runId: run.id,
                            kind: receipt.kind,
                            revision: item.result!.revision,
                            target: receipt.target,
                          })
                        }
                      >
                        重新预览演练
                      </button>
                    ) : null,
                  )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
