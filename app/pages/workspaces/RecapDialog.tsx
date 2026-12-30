import { useEffect, useRef, useState } from 'react';
import { buildModelRecap, buildRecap, recapTurns } from '../../../services/workspaces/recap';
import type { Ask, DraftInput, ModelOption, Preview, SpaceView } from '../../../services/workspaces/types';
import { askSpace, previewSpaceAsk } from '../../api/workspaces';
import { SpaceDialog } from './SpaceDialog';
import { WorkspaceMarkdown } from './WorkspaceMarkdown';
import type { useSpaceSession } from './useSpaceSession';

type ModelConfirmation = { revision: string; ask: Ask; preview: Preview; operationId: string };

export function TotalCheckNote({ text }: { text: string }) {
  if (!/[合总]计[ \t]*(?:[为：:][ \t]*)?[+-]?(?!\p{Nd}+[ \t]*[年月日])\p{Nd}/u.test(text)) return null;
  return <p className="p3-preview-basis">工作台未复算合计，采纳前请对照明细。</p>;
}

export function RecapDialog({
  spaceId,
  initialView,
  session,
  model,
  sharesModelTiers,
  onClose,
  onAdopt,
  nextStepId,
  onNextStep,
  onResolveConflict,
}: {
  spaceId: string;
  initialView: SpaceView;
  session: ReturnType<typeof useSpaceSession> & { view: SpaceView; draft: DraftInput };
  model?: ModelOption;
  sharesModelTiers?: boolean;
  onClose: () => void;
  onAdopt: (result: SpaceView) => void;
  nextStepId?: string;
  onNextStep: () => void;
  onResolveConflict: () => void;
}) {
  const { view, draft, action, conflict, error } = session;
  const [baseline, setBaseline] = useState(initialView);
  const [picked, setPicked] = useState(() => recapTurns(initialView).map(({ id }) => id));
  const [confirmation, setConfirmation] = useState<ModelConfirmation>();
  const [modelResult, setModelResult] = useState<string>();
  const modelContent = useRef<HTMLPreElement>(null);
  const modelTrigger = useRef<HTMLButtonElement>(null);
  const lastModelTrigger = useRef<HTMLButtonElement>(null);
  const recapTitle = useRef<HTMLParagraphElement>(null);
  const sameDiscussion = (latest: SpaceView) =>
    !latest.blocked &&
    JSON.stringify(latest.messages) === JSON.stringify(baseline.messages) &&
    JSON.stringify(latest.recappedTurnIds) === JSON.stringify(baseline.recappedTurnIds) &&
    JSON.stringify(latest.sources) === JSON.stringify(baseline.sources);
  const sameScope = (latest: SpaceView) => latest.draft.revision === baseline.draft.revision && sameDiscussion(latest);
  const stale = action !== 'command' && !sameScope(view);
  const turns = stale ? [] : recapTurns(view);
  const localNotes = new Set(
    view.messages.flatMap((message) => (message.role === 'user' && message.localMode ? [message.id] : [])),
  );
  const edited = { ...view, draft: { ...view.draft, ...draft } };
  const local = stale ? undefined : buildRecap(edited, picked);
  const recap = modelResult && !stale ? buildModelRecap(edited, modelResult) : local;
  const remaining = view.limit === null ? null : Math.max(0, view.limit - view.calls);
  const lastModel =
    !stale &&
    !modelResult &&
    [...view.messages].reverse().find((message) => {
      if (message.role !== 'assistant' || !message.recapIds || message.adopted) return false;
      const result = buildModelRecap(edited, message.id);
      return Boolean(result.body || result.questions);
    });
  const showLastModel = lastModel && !confirmation;
  const sameModelSelection =
    showLastModel &&
    lastModel.role === 'assistant' &&
    JSON.stringify(lastModel.recapIds) === JSON.stringify(local?.turnIds);
  const modelAllowed = Boolean(model && local?.material && remaining !== 0 && !sameModelSelection);
  const selecting = !confirmation && !modelResult;
  const displayedIds = modelResult && recap ? recap.turnIds : picked;
  const questionOnly =
    selecting && local?.questions && !local.body && picked.length === 1 && (!model || remaining === 0)
      ? turns.find(({ id }) => id === picked[0])
      : undefined;

  useEffect(() => {
    if (confirmation) modelContent.current?.focus();
    if (modelResult) recapTitle.current?.focus();
  }, [confirmation, modelResult]);

  function clearModel() {
    setConfirmation(undefined);
    setModelResult(undefined);
    window.requestAnimationFrame(() => (lastModelTrigger.current ?? modelTrigger.current)?.focus());
  }

  function verify(latest: SpaceView) {
    if (!sameScope(latest)) throw Error('讨论、草稿或资料已更新，请重新打开整理预览。');
  }

  async function prepareModel() {
    if (action || conflict || !modelAllowed || !model || !local?.turnIds.length) return;
    const ask: Ask = {
      mode: 'organize',
      target: { endpoint: model.endpoint, tier: model.tier },
      text: '',
      refs: [],
      history: false,
      recapIds: local.turnIds,
    };
    const confirmed = await session.execute('preview', async (latest, signal) => {
      verify(latest);
      const preview = await previewSpaceAsk(spaceId, { revision: latest.revision, ask }, signal);
      return { revision: latest.revision, ask, preview, operationId: crypto.randomUUID() };
    });
    if (confirmed) setConfirmation(confirmed);
  }

  async function sendModel({ revision, ask, preview, operationId }: ModelConfirmation) {
    setConfirmation(undefined);
    const sent = await session.execute('ask', async (latest, signal) => {
      verify(latest);
      if (latest.revision !== revision) throw Error('模型调用范围或额度已更新，请重新预览。');
      const result = await askSpace(spaceId, { revision, ask, proof: preview.proof, operationId }, signal);
      signal.throwIfAborted();
      session.apply(result);
      return result;
    });
    if (!sent || sent.blocked) return;
    const message = [...sent.messages]
      .reverse()
      .find(
        (item) =>
          item.role === 'assistant' &&
          JSON.stringify(item.recapIds) === JSON.stringify(ask.recapIds) &&
          !baseline.messages.some(({ id }) => id === item.id),
      );
    setBaseline(sent);
    if (message) setModelResult(message.id);
  }

  async function adopt() {
    if (!recap || (!recap.body && !recap.questions) || action || conflict) return;
    const result = await session.execute('command', async (latest, signal) => {
      verify(latest);
      const saved = await session.flush(latest, signal);
      if (!sameDiscussion(saved) || saved.draft.body !== draft.body || saved.draft.questions !== draft.questions)
        throw Error('草稿已更新，请重新打开整理预览。');
      return session.mutate(
        saved,
        { type: 'adoptRecap', recapIds: recap.turnIds, ...(modelResult ? { messageId: modelResult } : {}) },
        signal,
      );
    });
    if (result && !result.blocked) onAdopt(result);
  }

  return (
    <SpaceDialog
      title="整理成草稿"
      className="p6-recap-dialog"
      closeDisabled={action === 'command'}
      onClose={action === 'ask' ? session.cancel : onClose}
    >
      {error && (
        <p className="p2-banner p2-error" role="alert">
          {error}
        </p>
      )}
      {stale ? (
        <>
          <p role="status">讨论、草稿或资料已更新，请关闭后重新整理。</p>
          <footer>
            <button type="button" onClick={action === 'ask' ? session.cancel : onClose}>
              {action === 'ask' ? '取消调用' : '关闭预览'}
            </button>
          </footer>
        </>
      ) : confirmation ? (
        <>
          <h3>确认模型提炼范围</h3>
          <p>
            {confirmation.preview.model.endpoint === 'primary' ? '主端点' : '备用端点'} /{' '}
            {confirmation.preview.model.tier === 'heavy' ? '专业' : '轻量'} / {confirmation.preview.model.model} ·{' '}
            {confirmation.preview.model.label}
            {sharesModelTiers && model?.model === confirmation.preview.model.model && '（轻量和专业使用同一模型）'}
          </p>
          {confirmation.preview.endpointUrl && (
            <p className="p3-preview-basis">调用地址 {confirmation.preview.endpointUrl}</p>
          )}
          <p>
            本次 1 次 · 空间{remaining === null ? '不限次数' : `剩余 ${remaining} 次`} · {confirmation.preview.cost}
          </p>
          <pre ref={modelContent} className="p2-exact" aria-label="实际发送内容" tabIndex={0}>
            {confirmation.preview.content}
          </pre>
          <footer>
            <button type="button" onClick={clearModel}>
              返回本机预览
            </button>
            <button
              type="button"
              className="p2-primary"
              disabled={Boolean(action)}
              onClick={() => void sendModel(confirmation)}
            >
              确认发送
            </button>
          </footer>
        </>
      ) : (
        <>
          <p className="p3-preview-basis" ref={recapTitle} data-focus tabIndex={-1}>
            {modelResult ? '模型提炼预览' : '本机整理 · 0 次模型调用'}
          </p>
          {turns.length > 0 && (
            <details className="p6-recap-scope">
              <summary>
                整理范围 · 已选 {displayedIds.length} / {turns.length} 轮
              </summary>
              <fieldset disabled={Boolean(action) || !selecting} aria-label="选择整理轮次" tabIndex={0}>
                {turns.map(({ id, text, replyId }, index) => (
                  <label className="p2-check" key={id}>
                    <input
                      type="checkbox"
                      checked={displayedIds.includes(id)}
                      onChange={(event) =>
                        setPicked((current) =>
                          event.target.checked ? [...current, id] : current.filter((item) => item !== id),
                        )
                      }
                    />
                    <span>
                      <strong>
                        第 {index + 1} 轮{replyId ? ' · 含回复' : localNotes.has(id) ? ' · 含本机建议' : ''}
                      </strong>
                      {text}
                    </span>
                  </label>
                ))}
              </fieldset>
            </details>
          )}
          {!turns.length ? (
            <p role="status">当前没有待整理的已存讨论。保存新记录后即可继续整理。</p>
          ) : (
            recap?.warning && (
              <p className="p2-banner" role="status">
                {recap.warning}
              </p>
            )
          )}
          {conflict && (
            <p className="p2-banner" role="status">
              草稿有新版本。{' '}
              <button type="button" className="p2-text" onClick={onResolveConflict}>
                核对服务端版本
              </button>
            </p>
          )}
          {questionOnly?.text && questionOnly.id === nextStepId && (
            <p className="p3-preview-basis">
              <button type="button" className="p2-text" disabled={Boolean(action)} onClick={onNextStep}>
                查看这条问题的本机下一步
              </button>
            </p>
          )}
          {recap && (recap.body || recap.questions) && (
            <div className="p6-recap-increments">
              <p className="p3-preview-basis">采纳后，下面的新内容会加到现有工作草稿。</p>
              <TotalCheckNote text={[recap.body, recap.questions].join('\n')} />
              {recap.body && (
                <section>
                  <h3>这次会加到正文</h3>
                  <WorkspaceMarkdown label="新增正文预览" text={recap.body} />
                </section>
              )}
              {recap.questions && (
                <section>
                  <h3>还有哪些问题没弄清楚</h3>
                  <WorkspaceMarkdown label="新增问题预览" text={recap.questions} />
                </section>
              )}
            </div>
          )}
          {action === 'ask' ? (
            <footer>
              <p role="status">正在等待模型提炼…</p>
              <button type="button" onClick={session.cancel}>
                取消调用
              </button>
            </footer>
          ) : (
            <footer>
              {modelResult ? (
                <button type="button" className="p2-quiet" disabled={Boolean(action)} onClick={clearModel}>
                  返回本机预览
                </button>
              ) : (
                <>
                  <button type="button" className="p2-quiet" disabled={action === 'command'} onClick={onClose}>
                    取消
                  </button>
                  {showLastModel && (
                    <button
                      type="button"
                      ref={lastModelTrigger}
                      className="p2-quiet"
                      disabled={Boolean(action)}
                      onClick={() => setModelResult(lastModel.id)}
                    >
                      查看上次提炼
                    </button>
                  )}
                  {modelAllowed && (
                    <button
                      type="button"
                      ref={modelTrigger}
                      className="p2-quiet"
                      disabled={Boolean(action) || conflict}
                      onClick={() => void prepareModel()}
                    >
                      {action === 'preview' ? '正在核对范围…' : '预览模型提炼'}
                    </button>
                  )}
                </>
              )}
              {Boolean(recap?.body || recap?.questions) && (
                <button
                  type="button"
                  className="p2-primary"
                  disabled={Boolean(action) || conflict}
                  onClick={() => void adopt()}
                >
                  {action === 'command' ? '正在采纳…' : '采纳到草稿'}
                </button>
              )}
            </footer>
          )}
        </>
      )}
    </SpaceDialog>
  );
}
