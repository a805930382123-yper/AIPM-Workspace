import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type {
  Ask,
  DraftInput,
  Mode,
  ModelOption,
  Preview,
  SpaceCommand,
  SpaceMessage,
  Span,
} from '../../../services/workspaces/types';
import { askSpace, exportSpace, getSpace, getSpaceModels, previewSpaceAsk } from '../../api/workspaces';
import { Icon } from '../../components/Icon';
import { SpaceDialog } from './SpaceDialog';
import { SpaceSources, sourceKey } from './SpaceSources';
import { useRecentSpaces } from './useRecentSpaces';
import { useSpaceSession } from './useSpaceSession';

const modes: Record<Mode, string> = { discuss: '讨论', organize: '轻量整理', rewrite: '改写选段' };
const modelKey = (option: ModelOption) => `${option.endpoint}/${option.tier}`;
const modelName = (option: ModelOption) =>
  `${option.endpoint === 'primary' ? '主端点' : '备用端点'} / ${option.tier === 'heavy' ? '专业' : '轻量'} / ${option.model}`;
type AnswerMessage = Extract<SpaceMessage, { role: 'assistant' }>;
type Confirmation = { request: { revision: string; ask: Ask }; preview: Preview; sources: string; operationId: string };

export function WorkspaceEditor({
  spaceId,
  onOpen,
  onNew,
  onSettings,
}: {
  spaceId: string;
  onOpen: (id: string) => void;
  onNew: () => void;
  onSettings: () => void;
}) {
  const session = useSpaceSession(spaceId);
  const { view, action, draft, draftPending, conflict, text } = session;
  const id = useId();
  const [pane, setPane] = useState<'talk' | 'draft'>('talk');
  const [switching, setSwitching] = useState(false);
  const [modelList, setModelList] = useState<Awaited<ReturnType<typeof getSpaceModels>> | null>(null);
  const [target, setTarget] = useState('');
  const [mode, setMode] = useState<Mode>('discuss');
  const [history, setHistory] = useState(true);
  const [refs, setRefs] = useState<string[]>([]);
  const [selection, setSelection] = useState<Span & { original: string }>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [candidateId, setCandidateId] = useState<string>();
  const [settings, setSettings] = useState(false);
  const [resolve, setResolve] = useState(false);
  const [compareFailure, setCompareFailure] = useState('');
  const [notice, setNotice] = useState('');
  const composer = useRef<HTMLTextAreaElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const defaultOption = modelList?.options.find((option) => option.tier === 'heavy') ?? modelList?.options[0];
  const chosen =
    modelList?.options.find((option) => modelKey(option) === target) ??
    modelList?.options.find(
      (option) =>
        option.endpoint === defaultOption?.endpoint && option.tier === (mode === 'discuss' ? 'heavy' : 'light'),
    ) ??
    defaultOption;
  const sourcesSignature = JSON.stringify(view?.sources);
  const contentChanged = Boolean(
    draft && view && (draft.body !== view.draft.body || draft.questions !== view.draft.questions),
  );
  const candidate = view?.messages.find(
    (message): message is AnswerMessage => message.id === candidateId && message.role === 'assistant',
  );
  const stale = Boolean(
    candidate?.selection && view && (candidate.draftRevision !== view.draft.revision || contentChanged),
  );
  const atLimit = Boolean(view && view.limit !== null && view.calls >= view.limit);
  const messageCount = view?.messages.length ?? 0;
  const showPreview =
    confirmation && confirmation.request.revision === view?.revision && confirmation.sources === sourcesSignature;

  useEffect(() => {
    const controller = new AbortController();
    void getSpaceModels(controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setModelList(result);
      },
      () => {
        if (!controller.signal.aborted) setModelList({ options: [], warning: '模型配置暂不可读。' });
      },
    );
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [messageCount]);

  function switchPane(next: 'talk' | 'draft') {
    setPane(next);
  }

  function moveToEditor(cursor: number) {
    setPane('draft');
    window.requestAnimationFrame(() => {
      editor.current?.focus({ preventScroll: true });
      editor.current?.setSelectionRange(cursor, cursor);
    });
  }

  function leave(next: () => void) {
    if (session.storageFailed && !window.confirm('标签页无法暂存内容。离开后可能丢失未保存的输入。继续离开？')) return;
    next();
  }

  function command(input: SpaceCommand) {
    setNotice('');
    return session.execute('command', (latest, signal) => session.mutate(latest, input, signal));
  }

  async function note() {
    if (!text.trim()) return;
    const saved = await command({ type: 'note', text });
    if (saved && !saved.blocked) {
      session.clearText(text);
      setNotice('记录已保存到本机。');
    }
  }

  function bringIntoDiscussion(original: string) {
    const next = text ? `${text}\n\n${original}` : original;
    if (next.length > 4000) {
      setNotice('输入空间不足。请先保存或缩短当前输入。');
      return;
    }
    session.updateText(next);
    setNotice('');
    window.requestAnimationFrame(() => {
      composer.current?.focus({ preventScroll: true });
      composer.current?.setSelectionRange(next.length, next.length);
    });
  }

  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!chosen || !text.trim() || atLimit || conflict || (mode === 'rewrite' && !selection)) return;
    setNotice('');
    setConfirmation(undefined);
    const result = await session.execute('preview', async (latest, signal) => {
      const ready = await session.flush(latest, signal);
      if (ready.blocked) return;
      const range = mode === 'rewrite' && selection ? { start: selection.start, end: selection.end } : undefined;
      if (range && ready.draft.body.slice(range.start, range.end) !== selection?.original)
        throw Error('草稿选段已变化，请重新选择想改写的文字。');
      const ask: Ask = {
        mode,
        text,
        target: { endpoint: chosen.endpoint, tier: chosen.tier },
        refs: ready.sources
          .filter((item) => item.sendable && !item.unavailable && refs.includes(sourceKey(item.ref)))
          .map((item) => item.ref),
        history: mode !== 'rewrite' && history,
        ...(range ? { selection: range } : {}),
      };
      const request = { revision: ready.revision, ask };
      const preview = await previewSpaceAsk(spaceId, request, signal);
      return { request, preview, operationId: crypto.randomUUID(), sources: JSON.stringify(ready.sources) };
    });
    if (result) setConfirmation(result);
  }

  async function send(confirm: Confirmation) {
    setConfirmation(undefined);
    setRefs([]);
    const sent = await session.execute('ask', async (latest, signal) => {
      if (
        latest.blocked ||
        latest.revision !== confirm.request.revision ||
        JSON.stringify(latest.sources) !== confirm.sources
      )
        throw Error('空间或资料已更新。请重新预览发送内容。');
      const result = await askSpace(
        spaceId,
        { ...confirm.request, proof: confirm.preview.proof, operationId: confirm.operationId },
        signal,
      );
      signal.throwIfAborted();
      session.apply(result);
      return result;
    });
    if (sent && !sent.blocked) session.clearText(confirm.request.ask.text);
  }

  function check() {
    return session.execute('check', async (_, signal) => {
      const next = await getSpace(spaceId, signal);
      signal.throwIfAborted();
      session.apply(next);
      return next;
    });
  }

  async function compare(messageId: string) {
    setNotice('');
    setCompareFailure('');
    const latest = await check();
    if (latest && !latest.blocked) setCandidateId(messageId);
  }

  async function adopt(message: AnswerMessage) {
    if (stale || !candidate || candidate.adopted) return;
    setCompareFailure('');
    const result = await session.execute('command', async (latest, signal) => {
      const saved = await session.flush(latest, signal);
      if (saved.blocked || (message.selection && saved.draft.revision !== message.draftRevision))
        throw Error('草稿已更新，请重新比较。');
      return session.mutate(saved, { type: 'adopt', messageId: message.id }, signal);
    });
    if (result && !result.blocked) {
      setCandidateId(undefined);
      setNotice('建议已写入草稿。');
      moveToEditor(result.draft.cursor);
    } else {
      setCompareFailure('采纳没有完成。请检查当前版本以及资料权限。');
    }
  }

  async function download() {
    if (draftPending || conflict) return;
    const result = await session.execute('export', async (latest, signal) => {
      if (latest.blocked) return;
      return exportSpace(spaceId, latest.revision, signal);
    });
    if (!result) return;
    const url = URL.createObjectURL(new Blob([result.markdown], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${result.title.replace(/[<>:"/\\|?*]/gu, '_')}.md`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function draftEdit(value: DraftInput) {
    setNotice('');
    session.updateDraft(value);
  }

  function readSelection(target: HTMLTextAreaElement) {
    const { selectionStart, selectionEnd } = target;
    const original = target.value.slice(selectionStart, selectionEnd);
    const span = original.trim() ? { start: selectionStart, end: selectionEnd, original } : undefined;
    setSelection(span);
    if (draft && draft.cursor !== selectionEnd) session.updateDraft({ ...draft, cursor: selectionEnd });
  }

  function rewrite() {
    setMode('rewrite');
    switchPane('talk');
    window.requestAnimationFrame(() => composer.current?.focus({ preventScroll: true }));
  }

  return (
    <>
      <header className="p2-space-heading">
        <div>
          <h1>{view?.blocked ? '受保护的工作空间' : (view?.title ?? 'AI 工作空间')}</h1>
        </div>
        <div className="p2-heading-actions">
          <button className="p2-quiet" onClick={() => setSwitching(true)}>
            切换空间
          </button>
          <button className="p2-quiet" onClick={() => leave(onNew)}>
            ＋ 新想法
          </button>
          {view && !view.blocked && (
            <button
              className="p2-quiet p2-icon"
              aria-label="空间设置"
              title="空间设置"
              onClick={() => setSettings(true)}
            >
              <Icon name="settings" />
            </button>
          )}
        </div>
      </header>
      {switching && (
        <SpaceSwitcher
          spaceId={spaceId}
          onClose={() => setSwitching(false)}
          onOpen={(next) => leave(() => onOpen(next))}
        />
      )}
      {session.error && (
        <p className="p2-banner p2-error" role="alert">
          {session.error}
        </p>
      )}
      {session.storageFailed && (
        <p className="p2-banner p2-error" role="alert">
          此标签页无法暂存输入。离开前请保存手稿与记录。
        </p>
      )}
      {notice && (
        <p className="p2-banner" role="status">
          {notice}
        </p>
      )}
      {!view?.blocked && view && confirmation && !showPreview && (
        <p className="p2-banner" role="status">
          空间或资料已更新，请重新预览发送内容。
        </p>
      )}
      {!view ? (
        <div className="p2-empty-panel">
          {session.readFailed ? (
            <button onClick={() => void session.refresh()}>重新读取工作空间</button>
          ) : (
            <p role="status">正在打开工作空间…</p>
          )}
        </div>
      ) : view.blocked ? (
        <div className="p2-empty-panel">
          <p>部分资料的读取权限发生变化。核对资料后可重新打开空间。</p>
          <SpaceSources
            view={view}
            locked={Boolean(action)}
            selected={[]}
            onSelect={() => {}}
            onCommand={command}
            onCheck={check}
          />
          <button onClick={() => void session.refresh()}>重新核对权限</button>
          {action === 'ask' && <button onClick={session.cancel}>取消调用</button>}
        </div>
      ) : (
        draft && (
          <>
            <div className="p2-mobile-switch" role="group" aria-label="工作区视图">
              <button
                type="button"
                aria-pressed={pane === 'talk'}
                aria-controls={`${id}-talk`}
                onClick={() => switchPane('talk')}
              >
                讨论
              </button>
              <button
                type="button"
                aria-pressed={pane === 'draft'}
                aria-controls={`${id}-draft`}
                onClick={() => switchPane('draft')}
              >
                工作草稿
              </button>
            </div>
            <div className="p2-panes" data-pane={pane}>
              <section className="p2-talk" id={`${id}-talk`} aria-labelledby={`${id}-talk-title`}>
                <div className="p2-pane-heading">
                  <h2 id={`${id}-talk-title`}>讨论</h2>
                  <span>{chosen ? (chosen.tier === 'heavy' ? '专业' : '轻量') : '本机记录'}</span>
                </div>
                <SpaceSources
                  view={view}
                  locked={Boolean(action)}
                  selected={refs}
                  onSelect={setRefs}
                  onCommand={command}
                  onCheck={check}
                />
                <div className="p2-feed" ref={feed} aria-label="讨论记录" tabIndex={0}>
                  {view.messages.length ? (
                    view.messages.map((message) =>
                      message.role === 'user' ? (
                        <article className="p2-message p2-message-user" key={message.id}>
                          <h3>你的记录</h3>
                          <p>{message.text}</p>
                          {chosen && (
                            <button
                              type="button"
                              className="p2-text p2-bring"
                              onClick={() => bringIntoDiscussion(message.text)}
                            >
                              带入讨论
                            </button>
                          )}
                        </article>
                      ) : (
                        <Answer
                          key={message.id}
                          message={message}
                          sources={message.refs.map(
                            (ref) =>
                              view.sources.find(
                                (source) => !source.unavailable && sourceKey(source.ref) === sourceKey(ref),
                              )?.title ?? '已解除关联的资料',
                          )}
                          busy={Boolean(action)}
                          onCompare={() => void compare(message.id)}
                        />
                      ),
                    )
                  ) : (
                    <p className="p2-empty">先记下一个问题，背景可以随后补上。</p>
                  )}
                </div>
                <form className="p2-composer" onSubmit={(event) => void prepare(event)}>
                  {mode === 'rewrite' && (
                    <p className="p2-selection">
                      {selection
                        ? `已选 ${selection.end - selection.start} 字，发送时会附上该选段。`
                        : '先到草稿里选择一段文字。'}
                    </p>
                  )}
                  <textarea
                    ref={composer}
                    rows={3}
                    value={text}
                    maxLength={4000}
                    aria-label="讨论输入"
                    placeholder={mode === 'rewrite' ? '希望这段文字怎么改？' : '继续记想法，或问一个具体问题…'}
                    onChange={(event) => session.updateText(event.target.value)}
                  />
                  {chosen ? (
                    <details className="p2-model-options">
                      <summary>
                        {modes[mode]} <span>{modelName(chosen)}</span>
                      </summary>
                      <div className="p2-option-fields">
                        <label>
                          任务{' '}
                          <select value={mode} onChange={(event) => setMode(event.target.value as Mode)}>
                            {Object.entries(modes).map(([key, label]) => (
                              <option key={key} value={key}>
                                {label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          模型{' '}
                          <select value={modelKey(chosen)} onChange={(event) => setTarget(event.target.value)}>
                            {modelList?.options.map((model) => (
                              <option key={modelKey(model)} value={modelKey(model)}>
                                {modelName(model)}
                              </option>
                            ))}
                          </select>
                        </label>
                        {mode !== 'rewrite' && (
                          <label className="p2-check">
                            <input
                              type="checkbox"
                              checked={history}
                              onChange={(event) => setHistory(event.target.checked)}
                            />{' '}
                            附上允许发送的近期讨论
                          </label>
                        )}
                        <span>
                          已尝试 {view.calls} 次{view.limit !== null ? `，上限 ${view.limit} 次` : ''}
                        </span>
                      </div>
                    </details>
                  ) : (
                    modelList && (
                      <p className="p2-model-warning">
                        {modelList.warning || '模型未配置。'}{' '}
                        <button type="button" className="p2-text" onClick={() => leave(onSettings)}>
                          模型设置
                        </button>
                      </p>
                    )
                  )}
                  {atLimit && chosen && <p className="p2-model-warning">已达到本空间调用上限。</p>}
                  <div className="p2-composer-actions">
                    <button
                      type="button"
                      className={chosen ? 'p2-quiet' : 'p2-primary'}
                      disabled={Boolean(action) || !text.trim()}
                      onClick={() => void note()}
                    >
                      保存记录
                    </button>
                    {action === 'ask' ? (
                      <button type="button" className="p2-quiet" onClick={session.cancel}>
                        取消调用
                      </button>
                    ) : (
                      chosen && (
                        <button
                          type="submit"
                          className="p2-primary"
                          disabled={
                            Boolean(action) || !text.trim() || atLimit || conflict || (mode === 'rewrite' && !selection)
                          }
                        >
                          {action === 'preview' ? '正在准备预览…' : '预览发送'}
                        </button>
                      )
                    )}
                    {action === 'ask' && <span role="status">正在等待模型回复…</span>}
                  </div>
                </form>
              </section>
              <section className="p2-draft" id={`${id}-draft`} aria-labelledby={`${id}-draft-title`}>
                <div className="p2-pane-heading">
                  <h2 id={`${id}-draft-title`}>工作草稿</h2>
                  <button
                    type="button"
                    className="p2-text"
                    disabled={Boolean(action) || draftPending}
                    onClick={() => void download()}
                  >
                    导出 Markdown
                  </button>
                </div>
                {conflict && (
                  <div className="p2-conflict" role="alert">
                    草稿有新版本，你的编辑已保留。 <button onClick={() => setResolve(true)}>核对服务端版本</button>
                  </div>
                )}
                <textarea
                  ref={editor}
                  aria-label="编辑 Markdown 草稿"
                  autoComplete="off"
                  value={draft.body}
                  maxLength={60000}
                  placeholder="把现在的判断和下一步写在这里…"
                  onChange={(event) => {
                    setSelection(undefined);
                    draftEdit({ ...draft, body: event.target.value, cursor: event.target.selectionEnd });
                  }}
                  onSelect={(event) => readSelection(event.currentTarget)}
                  onFocus={(event) => {
                    if (
                      !selection &&
                      event.currentTarget.selectionStart === event.currentTarget.selectionEnd &&
                      draft.cursor > 0
                    )
                      event.currentTarget.setSelectionRange(draft.cursor, draft.cursor);
                  }}
                />
                {selection && chosen && (
                  <div className="p2-caret-tools">
                    <button className="p2-quiet" onClick={rewrite}>
                      改写选段
                    </button>
                  </div>
                )}
                <details className="p2-questions" open={draft.questions ? true : undefined}>
                  <summary>待确认问题</summary>
                  <textarea
                    aria-label="编辑待确认问题"
                    value={draft.questions}
                    maxLength={4000}
                    rows={3}
                    placeholder="还有哪些事实、数据或决定需要确认？"
                    onChange={(event) => draftEdit({ ...draft, questions: event.target.value })}
                  />
                </details>
                <footer className="p2-draft-footer">
                  <span role="status">
                    {action === 'save' ? '正在保存…' : draftPending ? '有待保存的编辑' : '已保存到本机'}
                  </span>
                  <button
                    type="button"
                    className="p2-quiet"
                    disabled={Boolean(action) || !draftPending || conflict}
                    onClick={() => void session.save()}
                  >
                    保存草稿
                  </button>
                </footer>
              </section>
            </div>
            {showPreview && (
              <SpaceDialog title="确认发送内容" onClose={() => setConfirmation(undefined)}>
                <p>
                  {modes[confirmation.request.ask.mode]} / {modelName(confirmation.preview.model)}
                </p>
                <p>{confirmation.preview.cost}</p>
                <pre className="p2-exact" aria-label="实际发送内容" tabIndex={0}>
                  {confirmation.preview.content}
                </pre>
                <footer>
                  <button data-focus onClick={() => setConfirmation(undefined)}>
                    取消
                  </button>
                  <button className="p2-primary" disabled={Boolean(action)} onClick={() => void send(confirmation)}>
                    确认发送
                  </button>
                </footer>
              </SpaceDialog>
            )}
            {candidate && !candidate.adopted && (
              <SpaceDialog
                title={candidate.selection ? '比较改写' : '查看候选建议'}
                onClose={() => setCandidateId(undefined)}
              >
                {stale && <p className="p2-banner">草稿已有新编辑，这条建议可供对照。</p>}
                {compareFailure && <p role="alert">{compareFailure}</p>}
                <div className="p2-compare" data-comparison={Boolean(candidate.selection)}>
                  {candidate.selection && (
                    <div>
                      <h3>原选段</h3>
                      <pre className="p2-exact" tabIndex={0}>
                        {candidate.selection.original}
                      </pre>
                    </div>
                  )}
                  <div>
                    <h3>{candidate.selection ? '建议改为' : '拟追加到草稿'}</h3>
                    <pre className="p2-exact" tabIndex={0}>
                      {candidate.answer.suggestion}
                    </pre>
                  </div>
                </div>
                <footer>
                  <button data-focus onClick={() => setCandidateId(undefined)}>
                    关闭
                  </button>
                  {!stale && (
                    <button className="p2-primary" disabled={Boolean(action)} onClick={() => void adopt(candidate)}>
                      {candidate.selection ? '采纳改写' : '追加到草稿'}
                    </button>
                  )}
                </footer>
              </SpaceDialog>
            )}
            {resolve && conflict && (
              <SpaceDialog title="核对服务端草稿" onClose={() => setResolve(false)}>
                <div className="p2-compare" data-comparison="true">
                  <div>
                    <h3>服务端正文</h3>
                    <pre className="p2-exact" tabIndex={0}>
                      {view.draft.body || '（空）'}
                    </pre>
                    <h3>服务端待确认问题</h3>
                    <pre className="p2-exact" tabIndex={0}>
                      {view.draft.questions || '（空）'}
                    </pre>
                  </div>
                  <div>
                    <h3>你的正文</h3>
                    <pre className="p2-exact" tabIndex={0}>
                      {draft.body || '（空）'}
                    </pre>
                    <h3>你的待确认问题</h3>
                    <pre className="p2-exact" tabIndex={0}>
                      {draft.questions || '（空）'}
                    </pre>
                  </div>
                </div>
                <footer>
                  <button
                    onClick={() => {
                      session.resolveConflict(false);
                      setResolve(false);
                    }}
                  >
                    使用服务端版本
                  </button>
                  <button
                    onClick={() => {
                      session.resolveConflict(true);
                      setResolve(false);
                    }}
                  >
                    保留我的版本
                  </button>
                  <button className="p2-quiet" data-focus onClick={() => setResolve(false)}>
                    继续核对
                  </button>
                </footer>
              </SpaceDialog>
            )}
            {settings && (
              <SpaceSettings
                title={view.title}
                limit={view.limit}
                calls={view.calls}
                locked={Boolean(action)}
                onClose={() => setSettings(false)}
                onCommand={command}
              />
            )}
          </>
        )
      )}
    </>
  );
}

function Answer({
  message,
  sources,
  busy,
  onCompare,
}: {
  message: AnswerMessage;
  sources: string[];
  busy: boolean;
  onCompare: () => void;
}) {
  return (
    <article className="p2-message p2-message-answer">
      <h3>
        {modes[message.mode]}{' '}
        <span>
          {message.model.model}
          {message.usage?.totalTokens !== undefined ? ` / ${message.usage.totalTokens} tokens` : ''}
        </span>
      </h3>
      {message.answer.summary && <p>{message.answer.summary}</p>}
      {(
        [
          ['事实', message.answer.facts],
          ['推断', message.answer.inferences],
          ['待确认', message.answer.questions],
        ] as const
      ).map(([label, lines]) =>
        lines.length ? (
          <div className="p2-answer-part" key={label}>
            <h4>{label}</h4>
            <ul>
              {lines.map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ul>
          </div>
        ) : null,
      )}
      {sources.length > 0 && <p className="p2-answer-sources">参考资料 {sources.join('、')}</p>}
      {message.adopted ? (
        <p className="p2-adopted">已采纳</p>
      ) : (
        message.answer.suggestion && (
          <button className="p2-quiet" disabled={busy} onClick={onCompare}>
            {message.selection ? '比较改写' : '查看建议'}
          </button>
        )
      )}
    </article>
  );
}

function SpaceSwitcher({
  spaceId,
  onOpen,
  onClose,
}: {
  spaceId: string;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const { recent, listError, retry } = useRecentSpaces();
  const entries = recent?.items.filter((item) => item.id !== spaceId);
  return (
    <SpaceDialog title="切换工作空间" onClose={onClose}>
      {listError ? (
        <p role="alert">
          无法读取最近工作。 <button onClick={retry}>重试</button>
        </p>
      ) : !entries ? (
        <p role="status">正在读取最近工作…</p>
      ) : entries.length ? (
        <ul className="p2-switch-entries">
          {entries.map((entry) => (
            <li key={entry.id}>
              <button onClick={() => onOpen(entry.id)}>{entry.blocked ? '受保护的工作空间' : entry.title}</button>
            </li>
          ))}
        </ul>
      ) : (
        <p>还没有其他工作空间。</p>
      )}
      {recent?.warnings.map((warning) => (
        <p key={warning} role="status">
          {warning}
        </p>
      ))}
    </SpaceDialog>
  );
}

function SpaceSettings({
  title,
  limit,
  calls,
  locked,
  onClose,
  onCommand,
}: {
  title: string;
  limit: number | null;
  calls: number;
  locked: boolean;
  onClose: () => void;
  onCommand: (command: SpaceCommand) => Promise<unknown>;
}) {
  const [name, setName] = useState(title);
  const [quota, setQuota] = useState(limit === null ? '' : String(limit));
  const [feedback, setFeedback] = useState('');
  return (
    <SpaceDialog title="空间设置" onClose={onClose}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          setFeedback(
            (await onCommand({ type: 'rename', title: name })) ? '名称已保存。' : '名称没有保存，请核对工作空间状态。',
          );
        }}
      >
        <label>
          空间名称 <input data-focus maxLength={120} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <button disabled={locked || !name.trim() || name === title}>保存名称</button>
      </form>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          setFeedback(
            (await onCommand({ type: 'limit', limit: quota === '' ? null : Number(quota) }))
              ? '调用上限已保存。'
              : '调用上限没有保存，请核对工作空间状态。',
          );
        }}
      >
        <label>
          调用次数上限{' '}
          <input
            type="number"
            min="0"
            step="1"
            placeholder="不限次数"
            value={quota}
            onChange={(event) => setQuota(event.target.value)}
          />
        </label>
        <button disabled={locked || quota === (limit === null ? '' : String(limit))}>保存上限</button>
      </form>
      <p>本空间已尝试 {calls} 次。留空可取消上限。</p>
      {feedback && <p role="status">{feedback}</p>}
    </SpaceDialog>
  );
}
