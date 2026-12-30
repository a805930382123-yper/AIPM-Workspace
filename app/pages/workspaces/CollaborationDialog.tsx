import { useEffect, useId, useRef, useState } from 'react';
import {
  deliverableKinds,
  perspectives,
  type CollaborationInput,
  type CollaborationPreview,
  type CollaborationPreviewRequest,
  type CollaborationRetryRequest,
  type CollaborationRun,
  type DeliverableKind,
  type HandoffPreview,
  type HandoffPreviewRequest,
  type Perspective,
} from '../../../services/collaboration/types';
import type { ModelOption, SpaceView } from '../../../services/workspaces/types';
import {
  executeCollaboration,
  executeHandoff,
  previewCollaboration,
  previewCollaborationRetry,
  previewHandoff,
} from '../../api/collaboration';
import { CollaborationResults, type CollaborationEdits } from './CollaborationResults';
import { SpaceDialog } from './SpaceDialog';
import { sourceKey } from './SpaceSources';
import { deliverableLabels, perspectiveLabels, saveCollaborationFile } from './collaborationDisplay';
import { useCollaborationSession } from './useCollaborationSession';
import './collaboration.css';

export type CollaborationScratch = { text: string; edits: CollaborationEdits };

type Preparation =
  | {
      type: 'generation';
      request: CollaborationPreviewRequest | CollaborationRetryRequest;
      preview: CollaborationPreview;
    }
  | { type: 'handoff'; request: HandoffPreviewRequest; preview: HandoffPreview };
type Staged = Preparation & { scope: string; operationId: string };

const purpose: Record<DeliverableKind, string> = {
  brief: '讲清建议、风险和要请谁拍板的事',
  checklist: '核对口径、权限、样例和验收',
  demo: '整理操作和页面反馈，保存后可试跑',
};
const suggestedFor: Record<DeliverableKind, Perspective[]> = {
  brief: ['business', 'product'],
  checklist: ['data', 'solution'],
  demo: ['product', 'solution'],
};
const modelKey = (model: ModelOption) => `${model.endpoint}/${model.tier}`;
const modelLabel = (model: ModelOption) =>
  `${model.model} · ${model.endpoint === 'primary' ? '主端点' : '备用端点'} · ${model.tier === 'heavy' ? '专业' : '轻量'} · ${model.label}`;

export function CollaborationDialog({
  spaceId,
  workspace,
  discussion,
  includeCurrentDraft = false,
  scratchBySpace,
  onClose,
}: {
  spaceId: string;
  workspace: SpaceView | null;
  discussion: string;
  includeCurrentDraft?: boolean;
  scratchBySpace: Map<string, CollaborationScratch>;
  onClose: () => void;
}) {
  const id = useId();
  const workspaceKey =
    workspace && !workspace.blocked ? JSON.stringify([workspace.revision, workspace.sources]) : undefined;
  const session = useCollaborationSession(spaceId, workspaceKey);
  const snapshot = session.snapshot?.key === workspaceKey ? session.snapshot : null;
  const ready = snapshot && !snapshot.view.blocked && !snapshot.workspace.blocked ? snapshot : null;
  const [scratch, setScratch] = useState<CollaborationScratch>(
    () => scratchBySpace.get(spaceId) ?? { text: '', edits: {} },
  );
  const [tab, setTab] = useState<'prepare' | 'results'>('prepare');
  const [runId, setRunId] = useState<string>();
  const [picked, setPicked] = useState<DeliverableKind[]>();
  const [selectedPerspectives, setSelectedPerspectives] = useState<Perspective[]>();
  const [useLastNote, setUseLastNote] = useState(false);
  const [useDraft, setUseDraft] = useState(includeCurrentDraft);
  const [useQuestions, setUseQuestions] = useState(includeCurrentDraft);
  const [model, setModel] = useState('local');
  const [sources, setSources] = useState<{ scope: string; keys: string[] }>();
  const [staged, setStaged] = useState<Staged>();
  const [notice, setNotice] = useState('');
  const previewTitle = useRef<HTMLHeadingElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const prepareButton = useRef<HTMLButtonElement>(null);
  const resultsButton = useRef<HTMLButtonElement>(null);

  const kinds = picked ?? ready?.view.recommendation.kinds ?? ['brief'];
  const recommended = picked
    ? perspectives.filter((perspective) => picked.some((kind) => suggestedFor[kind].includes(perspective)))
    : (ready?.view.recommendation.perspectives ?? ['business', 'product']);
  const chosenPerspectives = selectedPerspectives ?? recommended;
  const chosen = ready?.models.find((option) => modelKey(option) === model);
  const sharesModelTiers =
    chosen &&
    ready?.models.some(
      (option) => option.endpoint === chosen.endpoint && option.tier !== chosen.tier && option.model === chosen.model,
    );
  const allowed = ready?.workspace.sources.filter((item) => item.sendable && !item.unavailable) ?? [];
  const sourceScope = ready ? JSON.stringify([ready.view.contextRevision, allowed]) : '';
  const selectedKeys = sources?.scope === sourceScope ? sources.keys : [];
  const hasNote = Boolean(ready?.view.hasLastNote);
  const hasDraft = Boolean(ready?.workspace.draft.body.trim());
  const hasQuestions = Boolean(ready?.workspace.draft.questions.trim());
  const hasBasis = Boolean(
    scratch.text.trim() ||
    (useLastNote && hasNote) ||
    (useDraft && hasDraft) ||
    (useQuestions && hasQuestions) ||
    selectedKeys.length,
  );
  const scope = ready ? JSON.stringify([session.epoch, ready.view.spaceRevision, sourceScope, ready.models]) : '';
  const busy = Boolean(session.pending);
  const remaining =
    ready && ready.workspace.limit !== null ? Math.max(0, ready.workspace.limit - ready.workspace.calls) : null;
  const currentBasis =
    includeCurrentDraft && (hasDraft || hasQuestions)
      ? {
          name: [hasDraft && '已保存工作草稿', hasQuestions && '待确认问题'].filter(Boolean).join('与'),
          included: (!hasDraft || useDraft) && (!hasQuestions || useQuestions),
        }
      : discussion.trim()
        ? { name: '当前讨论输入', included: scratch.text.includes(discussion) }
        : hasNote
          ? { name: '最近一条本人记录', included: useLastNote }
          : hasDraft
            ? { name: '已保存工作手稿', included: useDraft }
            : '';
  let visibleStage: Staged | undefined;
  if (ready && staged?.scope === scope) {
    if (staged.type === 'generation') {
      const { request } = staged;
      if (
        !('runId' in request) ||
        ready.view.runs.some((item) => item.id === request.runId && item.revision === request.revision)
      )
        visibleStage = staged;
    } else {
      const { request } = staged;
      if (
        ready.view.runs.some(
          (item) =>
            item.id === request.runId &&
            !item.blocked &&
            item.items.some((entry) => entry.kind === request.kind && entry.result?.revision === request.revision),
        )
      )
        visibleStage = staged;
    }
  }

  useEffect(() => {
    if (visibleStage) previewTitle.current?.focus();
  }, [visibleStage]);

  useEffect(() => {
    if (!snapshot && !workspace?.blocked) return;
    let closed = false;
    queueMicrotask(() => {
      if (closed) return;
      const stored = scratchBySpace.get(spaceId);
      if (!stored) return;
      const blockedRuns = new Set(snapshot?.view.runs.filter((run) => run.blocked).map((run) => run.id));
      const edits = Object.fromEntries(
        Object.entries(stored.edits).filter(
          ([key]) => !workspace?.blocked && !snapshot?.view.blocked && !blockedRuns.has(key.split('/')[0]),
        ),
      );
      if (Object.keys(edits).length !== Object.keys(stored.edits).length) {
        const next = { ...stored, edits };
        scratchBySpace.set(spaceId, next);
        setScratch(next);
      }
    });
    return () => {
      closed = true;
    };
  }, [scratchBySpace, snapshot, spaceId, workspace?.blocked]);

  function remember(next: CollaborationScratch) {
    scratchBySpace.set(spaceId, next);
    setScratch(next);
  }

  function useCurrentWork() {
    setNotice('');
    if (includeCurrentDraft) {
      setUseDraft(hasDraft);
      setUseQuestions(hasQuestions);
    } else if (discussion.trim()) {
      if (scratch.text.includes(discussion)) return;
      const text = [scratch.text, discussion].filter(Boolean).join('\n\n');
      if (text.length > 4000) {
        setNotice('当前输入空间不足，缩短这轮要求后再带入讨论。');
        return;
      }
      remember({ ...scratch, text });
    } else if (ready?.view.hasLastNote) {
      setUseLastNote(true);
    } else {
      setUseDraft(true);
    }
  }

  function stage(preparation: Preparation) {
    restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setStaged({ ...preparation, scope, operationId: crypto.randomUUID() });
  }

  function goBack() {
    setStaged(undefined);
    window.requestAnimationFrame(() => {
      const trigger = restoreFocus.current;
      (trigger?.isConnected ? trigger : tab === 'prepare' ? prepareButton.current : resultsButton.current)?.focus();
    });
  }

  async function preview() {
    if (!ready || !hasBasis || !kinds.length || !chosenPerspectives.length || (model !== 'local' && !chosen)) return;
    setNotice('');
    setStaged(undefined);
    const input: CollaborationInput = {
      kinds,
      perspectives: chosenPerspectives,
      text: scratch.text,
      useLastNote: useLastNote && hasNote,
      useDraft: useDraft && hasDraft,
      useQuestions: useQuestions && hasQuestions,
      refs: allowed.filter((source) => selectedKeys.includes(sourceKey(source.ref))).map((source) => source.ref),
      target: chosen
        ? { method: 'model', model: { endpoint: chosen.endpoint, tier: chosen.tier } }
        : { method: 'local' },
    };
    const request = { spaceRevision: ready.view.spaceRevision, input };
    const result = await session.transact('preview', (signal) => previewCollaboration(spaceId, request, signal));
    if (result) stage({ type: 'generation', request, preview: result });
  }

  async function retry(run: CollaborationRun) {
    if (!ready) return;
    setNotice('');
    setStaged(undefined);
    const request = { spaceRevision: ready.view.spaceRevision, runId: run.id, revision: run.revision };
    const result = await session.transact('preview', (signal) => previewCollaborationRetry(spaceId, request, signal));
    if (result) stage({ type: 'generation', request, preview: result });
  }

  async function handoff(request: HandoffPreviewRequest) {
    setNotice('');
    setStaged(undefined);
    const result = await session.transact('preview', (signal) => previewHandoff(spaceId, request, signal));
    if (result) stage({ type: 'handoff', request, preview: result });
  }

  async function confirm(confirming: Staged) {
    const { operationId, preview } = confirming;
    const result = await session.transact('execute', (signal) =>
      confirming.type === 'handoff'
        ? executeHandoff(spaceId, { ...confirming.request, operationId, proof: preview.proof }, signal)
        : executeCollaboration(spaceId, { ...confirming.request, operationId, proof: preview.proof }, signal),
    );
    if (!result) return;
    session.apply(result);
    setStaged(undefined);
    setRunId('runId' in confirming.request ? confirming.request.runId : operationId);
    setTab('results');
    setNotice('');
    window.requestAnimationFrame(() => resultsButton.current?.focus());
  }

  async function downloadHandoff(confirming: Extract<Staged, { type: 'handoff' }>) {
    await session.transact('handoff', async (signal) => {
      const fresh = await previewHandoff(spaceId, confirming.request, signal);
      signal.throwIfAborted();
      saveCollaborationFile(
        new Blob([fresh.markdown], { type: 'text/markdown;charset=utf-8' }),
        `${deliverableLabels[confirming.request.kind]}-${fresh.targetLabel}-交接演练.md`,
      );
    });
  }

  return (
    <SpaceDialog title="深度协作" className="p5-dialog" onClose={onClose}>
      {!visibleStage && (
        <div className="p5-tabs" role="group" aria-label="深度协作视图">
          <button
            type="button"
            data-focus
            ref={prepareButton}
            aria-pressed={tab === 'prepare'}
            onClick={() => setTab('prepare')}
          >
            准备成果
          </button>
          <button type="button" ref={resultsButton} aria-pressed={tab === 'results'} onClick={() => setTab('results')}>
            成果与进度{Boolean(ready?.view.runs.length) && <span> {ready?.view.runs.length}</span>}
          </button>
        </div>
      )}
      {session.error && (
        <p className="p2-banner p2-error" role="alert">
          {session.error}
        </p>
      )}
      {notice && (
        <p className="p2-banner" role="status">
          {notice}
        </p>
      )}
      {ready && staged && !visibleStage && (
        <p className="p2-banner" role="status">
          工作范围已重新核对，请重新预览后确认。
        </p>
      )}
      {!workspaceKey || snapshot?.view.blocked || snapshot?.workspace.blocked ? (
        <p className="p2-banner" role="status">
          当前工作空间的资料范围或授权已变化，内容已保护。
        </p>
      ) : !ready ? (
        session.readError ? (
          <div className="p5-empty">
            <p role="alert">{session.readError}</p>
            <button type="button" onClick={() => void session.refresh()}>
              重新核对
            </button>
          </div>
        ) : (
          <p className="p5-empty" role="status">
            正在核对工作空间…
          </p>
        )
      ) : visibleStage ? (
        <section className="p5-confirm" aria-labelledby={`${id}-preview-title`}>
          <h3 id={`${id}-preview-title`} tabIndex={-1} ref={previewTitle}>
            {visibleStage.type === 'generation' ? '核对本轮范围' : '核对交接演练'}
          </h3>
          {visibleStage.type === 'generation' ? (
            <GenerationPreview preview={visibleStage.preview} retry={'runId' in visibleStage.request} />
          ) : (
            <>
              <p className="p2-banner">本机模拟，未真实发送。</p>
              <p>
                <strong>{visibleStage.preview.targetLabel}</strong> · {deliverableLabels[visibleStage.request.kind]}
                的已保存内容
              </p>
              <pre className="p2-exact" tabIndex={0}>
                {visibleStage.preview.markdown}
              </pre>
              <button type="button" disabled={busy} onClick={() => void downloadHandoff(visibleStage)}>
                下载交接材料
              </button>
            </>
          )}
          <div className="p5-actions">
            <button type="button" className="p2-quiet" disabled={busy} onClick={goBack}>
              返回
            </button>
            <button type="button" className="p2-primary" disabled={busy} onClick={() => void confirm(visibleStage)}>
              {session.pending === 'execute'
                ? '正在确认…'
                : visibleStage.type === 'handoff'
                  ? '确认开始演练'
                  : '确认生成草稿'}
            </button>
          </div>
        </section>
      ) : (
        tab === 'prepare' && (
          <form
            className="p5-prepare"
            onSubmit={(event) => {
              event.preventDefault();
              void preview();
            }}
          >
            <fieldset disabled={busy} className="p5-choice-field">
              <legend>这次要交付什么？</legend>
              <div className="p5-choices">
                {deliverableKinds.map((kind) => (
                  <label key={kind} className="p5-choice" data-selected={kinds.includes(kind)}>
                    <input
                      type="checkbox"
                      checked={kinds.includes(kind)}
                      onChange={(event) =>
                        setPicked(event.target.checked ? [...kinds, kind] : kinds.filter((item) => item !== kind))
                      }
                    />
                    <span>
                      <strong>{deliverableLabels[kind]}</strong>
                      <small>{purpose[kind]}</small>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="p5-input">
              <label htmlFor={`${id}-text`}>用一句话说说你想做什么</label>
              <textarea
                id={`${id}-text`}
                rows={3}
                maxLength={4000}
                value={scratch.text}
                disabled={busy}
                placeholder="例如，月报想复用上次查询条件，账期需要自动跟着月份走。"
                onChange={(event) => remember({ ...scratch, text: event.target.value })}
              />
              {currentBasis ? (
                <div className="p5-row">
                  {(!includeCurrentDraft || !currentBasis.included) && (
                    <button
                      type="button"
                      className="p2-quiet"
                      disabled={busy || currentBasis.included}
                      onClick={useCurrentWork}
                    >
                      使用当前工作
                    </button>
                  )}
                  <span className="p5-muted">
                    {currentBasis.name} · {currentBasis.included ? '已带入' : '未带入'}
                  </span>
                </div>
              ) : (
                <p className="p5-muted">背景不足的地方会留作待确认。</p>
              )}
            </div>
            <details className="p5-details p5-advanced">
              <summary>
                生成方式、视角与材料
                <span>
                  {chosen ? modelLabel(chosen) : model === 'local' ? '本机整理' : '请重选模型'}
                  {sharesModelTiers && '（轻量和专业使用同一模型）'}
                  {selectedKeys.length > 0 && ` · ${selectedKeys.length} 份资料`}
                </span>
              </summary>
              <div className="p5-options">
                <label className="p5-row">
                  <strong>生成方式</strong>
                  <select value={model} disabled={busy} onChange={(event) => setModel(event.target.value)}>
                    <option value="local">本机整理（0 次模型调用）</option>
                    {model !== 'local' && !chosen && (
                      <option value={model} disabled>
                        所选模型已不可用
                      </option>
                    )}
                    {ready.models.map((option) => (
                      <option key={modelKey(option)} value={modelKey(option)}>
                        {modelLabel(option)}
                      </option>
                    ))}
                  </select>
                </label>
                {ready.models.length === 0 && <p className="p5-muted">当前可使用本机整理。</p>}
                {model !== 'local' && remaining !== null && (
                  <p className="p5-muted">
                    空间剩余 {remaining} 次，本轮最多使用 {kinds.length} 次。
                  </p>
                )}
                <fieldset className="p5-choice-field" disabled={busy}>
                  <legend>采用哪些视角</legend>
                  <div className="p5-check-list">
                    {perspectives.map((perspective) => (
                      <label key={perspective} className="p2-check">
                        <input
                          type="checkbox"
                          checked={chosenPerspectives.includes(perspective)}
                          onChange={(event) =>
                            setSelectedPerspectives(
                              event.target.checked
                                ? [...chosenPerspectives, perspective]
                                : chosenPerspectives.filter((item) => item !== perspective),
                            )
                          }
                        />
                        {perspectiveLabels[perspective]}
                      </label>
                    ))}
                    {selectedPerspectives && (
                      <button type="button" className="p2-text" onClick={() => setSelectedPerspectives(undefined)}>
                        恢复推荐
                      </button>
                    )}
                  </div>
                </fieldset>
                <fieldset className="p5-choice-field" disabled={busy}>
                  <legend>带入本轮的材料</legend>
                  <div className="p5-check-list">
                    <label className="p2-check">
                      <input
                        type="checkbox"
                        checked={useLastNote && hasNote}
                        disabled={!hasNote}
                        onChange={(event) => setUseLastNote(event.target.checked)}
                      />
                      最近一条本人记录
                    </label>
                    <label className="p2-check">
                      <input
                        type="checkbox"
                        checked={useDraft && hasDraft}
                        disabled={!hasDraft}
                        onChange={(event) => setUseDraft(event.target.checked)}
                      />
                      已保存工作手稿
                    </label>
                    <label className="p2-check">
                      <input
                        type="checkbox"
                        checked={useQuestions && hasQuestions}
                        disabled={!hasQuestions}
                        onChange={(event) => setUseQuestions(event.target.checked)}
                      />
                      已保存待确认问题
                    </label>
                  </div>
                  {allowed.length > 0 && (
                    <div className="p5-source-options">
                      {allowed.map(({ ref, title }) => {
                        const key = sourceKey(ref);
                        return (
                          <label key={key} className="p2-check">
                            <input
                              type="checkbox"
                              checked={selectedKeys.includes(key)}
                              onChange={(event) =>
                                setSources({
                                  scope: sourceScope,
                                  keys: event.target.checked
                                    ? [...selectedKeys, key]
                                    : selectedKeys.filter((item) => item !== key),
                                })
                              }
                            />
                            {title}
                          </label>
                        );
                      })}
                    </div>
                  )}
                </fieldset>
              </div>
            </details>
            <div className="p5-actions">
              {!hasBasis && <p className="p5-muted">写一句话，或带入这轮需要的材料。</p>}
              <button
                type="submit"
                className="p2-primary"
                disabled={
                  busy || !hasBasis || !kinds.length || !chosenPerspectives.length || (model !== 'local' && !chosen)
                }
              >
                {session.pending === 'preview' ? '正在核对…' : '预览本轮范围'}
              </button>
            </div>
          </form>
        )
      )}
      {tab === 'results' && (
        <div hidden={Boolean(visibleStage)}>
          <CollaborationResults
            spaceId={spaceId}
            view={ready?.view}
            paused={Boolean(visibleStage)}
            session={session}
            runId={runId}
            onRun={setRunId}
            edits={scratch.edits}
            onEdit={(key, edit) => {
              const edits = { ...scratch.edits };
              if (edit) edits[key] = edit;
              else delete edits[key];
              remember({ ...scratch, edits });
            }}
            onRetry={(run) => void retry(run)}
            onHandoff={(request) => void handoff(request)}
          />
        </div>
      )}
    </SpaceDialog>
  );
}

function GenerationPreview({ preview, retry }: { preview: CollaborationPreview; retry: boolean }) {
  const context = preview.context;
  const inputs = [
    ['本轮要求', context.input],
    ['最近一条本人记录', context.lastNote],
    ['已保存工作手稿', context.draft],
    ['已保存待确认问题', context.questions],
    ...context.materials.map(({ title, excerpt }) => [title, excerpt]),
  ].filter((item) => item[1]);
  return (
    <>
      {retry && <p className="p2-banner">仅重试下面列出的缺失成果。已保存成果会保留。</p>}
      <dl className="p5-scope">
        <div>
          <dt>成果</dt>
          <dd>{preview.kinds.map((kind) => deliverableLabels[kind]).join('、')}</dd>
        </div>
        <div>
          <dt>视角</dt>
          <dd>{preview.perspectives.map((perspective) => perspectiveLabels[perspective]).join('、')}</dd>
        </div>
        <div>
          <dt>生成方式</dt>
          <dd>{preview.model ? modelLabel(preview.model) : '本机整理'}</dd>
        </div>
        <div>
          <dt>预计调用</dt>
          <dd>
            {preview.estimatedCalls} 次 · 空间剩余{' '}
            {preview.remainingCalls === null ? '不限' : `${preview.remainingCalls} 次`}
          </dd>
        </div>
        <div>
          <dt>费用</dt>
          <dd>{preview.cost}</dd>
        </div>
      </dl>
      <h4>{preview.method === 'model' ? '本轮模型材料' : '本轮整理依据'}</h4>
      {inputs.length ? (
        <div className="p5-preview-inputs">
          {inputs.map(([label, body], index) => (
            <div key={index}>
              <h4>{label}</h4>
              <pre className="p2-exact" tabIndex={0}>
                {body}
              </pre>
            </div>
          ))}
        </div>
      ) : (
        <p className="p5-muted">未带入材料。背景与依据将列为待确认。</p>
      )}
      {preview.payloads.length > 0 && (
        <details className="p5-details">
          <summary>查看各成果实际发送的内容</summary>
          <div className="p5-preview-inputs">
            {preview.payloads.map(({ kind, content }) => (
              <div key={kind}>
                <h4>{deliverableLabels[kind]}</h4>
                <pre className="p2-exact" tabIndex={0}>
                  {content}
                </pre>
              </div>
            ))}
          </div>
        </details>
      )}
    </>
  );
}
