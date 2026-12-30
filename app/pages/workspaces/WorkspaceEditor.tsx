import { lazy, Suspense, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  businessModes,
  isBusinessMode,
  localBusinessDraft,
  type BusinessMode,
} from '../../../services/workspaces/business';
import { discussionGuide } from '../../../services/workspaces/discussion';
import {
  emptyQuestionText,
  type Ask,
  type DraftInput,
  type Mode,
  type ModelOption,
  type Preview,
  type SpaceCommand,
  type SpaceMessage,
  type SpaceView,
  type Span,
} from '../../../services/workspaces/types';
import {
  askSpace,
  exportSpace,
  getSpace,
  getSpaceModels,
  prepareWorkspaceFeishuCopy,
  previewSpaceAsk,
} from '../../api/workspaces';
import { Icon } from '../../components/Icon';
import { CollaborationDialog, type CollaborationScratch } from './CollaborationDialog';
import { DiscussionEvidence } from './DiscussionEvidence';
import { FeishuCopyActions } from './FeishuCopyActions';
import { MemoryPanel } from './MemoryPanel';
import { RecapDialog, TotalCheckNote } from './RecapDialog';
import { SpaceDialog } from './SpaceDialog';
import { SpaceSources, sourceKey } from './SpaceSources';
import { WorkspaceMarkdown } from './WorkspaceMarkdown';
import { useDiscussionEvidence } from './useDiscussionEvidence';
import { useMemory } from './useMemory';
import { useRecentSpaces } from './useRecentSpaces';
import { useSpaceSession } from './useSpaceSession';

const FeedbackDialog = lazy(() =>
  import('../wecom/FeedbackDialog').then(({ FeedbackDialog }) => ({ default: FeedbackDialog })),
);
const modes = { discuss: '讨论', organize: '轻量整理', rewrite: '改写选段' } as const;
const modeName = (mode: Mode) => (isBusinessMode(mode) ? businessModes[mode].label : modes[mode]);
const businessChoices = Object.entries(businessModes).filter(([key]) => key !== 'review');
const modelKey = (option: ModelOption) => `${option.endpoint}/${option.tier}`;
const modelName = (option: ModelOption) =>
  `${option.endpoint === 'primary' ? '主端点' : '备用端点'} / ${option.tier === 'heavy' ? '专业' : '轻量'} / ${option.model}`;
type AnswerMessage = Extract<SpaceMessage, { role: 'assistant' }>;
type UserMessage = Extract<SpaceMessage, { role: 'user' }>;
type SelectedText = Span & { original: string };
type Confirmation = { request: { revision: string; ask: Ask }; preview: Preview; sources: string; operationId: string };
type LocalPreview = { markdown: string; basis: string; sources: string };

function lineRange(body: string, { start, end }: Span) {
  const first = body.slice(0, start).split('\n').length;
  const last = body.slice(0, end - 1).split('\n').length;
  return first === last ? `第 ${first} 行` : `第 ${first}–${last} 行`;
}

export function WorkspaceEditor({
  spaceId,
  collaborationScratch,
  onOpen,
  onNew,
  onSettings,
}: {
  spaceId: string;
  collaborationScratch: Map<string, CollaborationScratch>;
  onOpen: (id: string) => void;
  onNew: () => void;
  onSettings: () => void;
}) {
  const [recap, setRecap] = useState<SpaceView>();
  const session = useSpaceSession(spaceId, Boolean(recap));
  const { view, action, draft, draftPending, conflict, text } = session;
  const id = useId();
  const showComposerError = session.errorSource === 'composer' && view && !view.blocked && draft && !recap;
  const [pane, setPane] = useState<'talk' | 'draft'>('talk');
  const [switching, setSwitching] = useState(false);
  const [modelList, setModelList] = useState<Awaited<ReturnType<typeof getSpaceModels>> | null>(null);
  const [target, setTarget] = useState('');
  const [task, setTask] = useState<Exclude<Mode, 'review'>>('discuss');
  const [reviewing, setReviewing] = useState(false);
  const [history, setHistory] = useState(true);
  const [businessHistory, setBusinessHistory] = useState(false);
  const [refs, setRefs] = useState<string[]>([]);
  const [selection, setSelection] = useState<SelectedText>();
  const [reviewSpan, setReviewSpan] = useState<SelectedText>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [localPreview, setLocalPreview] = useState<LocalPreview>();
  const [feedbackInput, setFeedbackInput] = useState<string>();
  if (feedbackInput !== undefined && (!view || view.blocked)) setFeedbackInput(undefined);
  const [candidateId, setCandidateId] = useState<string>();
  const [settings, setSettings] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [collaborationOpen, setCollaborationOpen] = useState<'start' | 'draft'>();
  const [localNextId, setLocalNextId] = useState<string>();
  const [resolve, setResolve] = useState(false);
  const [compareFailure, setCompareFailure] = useState('');
  const [notice, setNotice] = useState('');
  const [savedEvidenceTurn, setSavedEvidenceTurn] = useState<{ turnId: string; resumeKey: string }>();
  const composer = useRef<HTMLTextAreaElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const localAdvice = useRef<HTMLHeadingElement>(null);
  const evidencePanel = useRef<HTMLElement>(null);
  const mode = reviewing ? 'review' : task;
  const business = isBusinessMode(mode) ? businessModes[mode] : undefined;
  const hasText = Boolean(text.trim());
  const includeHistory = mode !== 'rewrite' && (business ? businessHistory : history);
  const selectedSources = view?.sources.filter(
    (item) => item.sendable && !item.unavailable && refs.includes(sourceKey(item.ref)),
  );
  const activeSpan = mode === 'review' ? reviewSpan : mode === 'rewrite' ? selection : undefined;
  const spanChanged = Boolean(
    activeSpan && draft?.body.slice(activeSpan.start, activeSpan.end) !== activeSpan.original,
  );
  const reviewLines = reviewSpan && draft && !spanChanged ? lineRange(draft.body, reviewSpan) : '';
  const messages = (view?.messages ?? []).filter((message, index, all) => {
    if (message.role === 'assistant') return !message.recapIds;
    const next = all[index + 1];
    return next?.role !== 'assistant' || !next.recapIds;
  });
  const discussion = (view && !view.blocked ? view.messages : []).flatMap(
    (user, index, all): { user: UserMessage; reply?: AnswerMessage }[] => {
      if (
        user.role !== 'user' ||
        !user.text.trim() ||
        user.text === emptyQuestionText ||
        (user.localMode && user.localMode !== 'fit')
      )
        return [];
      const reply = all[index + 1];
      if (reply?.role !== 'assistant') return [{ user }];
      return reply.mode === 'discuss' && !reply.selection && !reply.recapIds ? [{ user, reply }] : [];
    },
  );
  const latestDiscussion = discussion.at(-1);
  const followUp = latestDiscussion?.reply?.answer.questions.findIndex((line) => line.trim()) ?? -1;
  const localGuide =
    mode === 'discuss' && latestDiscussion && localNextId === latestDiscussion.user.id && followUp < 0
      ? discussionGuide(
          latestDiscussion.user.text,
          discussion.slice(-4, -1).map(({ user }) => user.text),
        )
      : undefined;
  const lastRecord = [...messages]
    .reverse()
    .find((message): message is UserMessage => message.role === 'user' && message.text !== emptyQuestionText);
  const recentRecord = !hasText && !activeSpan ? lastRecord?.text : undefined;
  const defaultOption = modelList?.options.find((option) => option.tier === 'heavy') ?? modelList?.options[0];
  const chosen =
    modelList?.options.find((option) => modelKey(option) === target) ??
    modelList?.options.find(
      (option) =>
        option.endpoint === defaultOption?.endpoint &&
        option.tier === (mode === 'discuss' || business ? 'heavy' : 'light'),
    ) ??
    defaultOption;
  const sharesModelTiers =
    chosen &&
    modelList?.options.some(
      (option) => option.endpoint === chosen.endpoint && option.tier !== chosen.tier && option.model === chosen.model,
    );
  const sourcesSignature = JSON.stringify(view?.sources);
  const evidence = useDiscussionEvidence(
    spaceId,
    view?.revision,
    latestDiscussion?.user.id,
    sourcesSignature,
    savedEvidenceTurn,
  );
  const evidenceId = `${id}-evidence`;
  const evidenceFollowing = mode === 'discuss' && evidence.following;
  const memory = useMemory(
    memoryOpen,
    spaceId,
    JSON.stringify([view?.revision, sourcesSignature]),
    Boolean(view && !view.blocked),
  );
  const contentChanged = Boolean(
    draft && view && (draft.body !== view.draft.body || draft.questions !== view.draft.questions),
  );
  const copyDisabled = conflict
    ? '请先核对并保存草稿。'
    : contentChanged
      ? '请先保存草稿。'
      : action
        ? '请等当前操作完成。'
        : !(view?.draft.body.trim() || view?.draft.questions.trim())
          ? '先写并保存草稿或待确认问题。'
          : undefined;
  const candidate = view?.messages.find(
    (message): message is AnswerMessage => message.id === candidateId && message.role === 'assistant',
  );
  const outdated = (message: AnswerMessage) =>
    Boolean(
      (message.selection || message.mode === 'review') &&
      view &&
      (message.draftRevision !== view.draft.revision || contentChanged),
    );
  const stale = Boolean(candidate && outdated(candidate));
  const atLimit = Boolean(view && view.limit !== null && view.calls >= view.limit);
  const localNext = mode === 'discuss';
  const hasRecappedDraft = Boolean(view?.recappedTurnIds?.length && (draft?.body.trim() || draft?.questions.trim()));
  const hasModelInput =
    mode === 'rewrite'
      ? hasText && activeSpan
      : hasText ||
        (business &&
          (activeSpan ||
            selectedSources?.length ||
            (includeHistory && messages.some(({ role }) => role === 'assistant'))));
  const canPreview = Boolean(chosen && !atLimit && !conflict && !spanChanged && hasModelInput);
  const messageCount = messages.length;
  const openGuideId = localGuide && localNextId;
  const showPreview =
    confirmation &&
    confirmation.request.revision === view?.revision &&
    confirmation.sources === sourcesSignature &&
    (confirmation.request.ask.mode !== 'review' || !confirmation.request.ask.selection || !contentChanged);
  const showLocalPreview = localPreview && localPreview.sources === sourcesSignature && !spanChanged;
  const localBody = showLocalPreview && draft ? [draft.body, localPreview.markdown].filter(Boolean).join('\n\n') : '';
  const copyPaused = Boolean(
    collaborationOpen ||
    feedbackInput !== undefined ||
    switching ||
    memoryOpen ||
    recap ||
    showPreview ||
    showLocalPreview ||
    (candidate && !candidate.adopted) ||
    (resolve && conflict) ||
    settings,
  );

  useEffect(() => {
    const controller = new AbortController();
    void getSpaceModels(controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setModelList(result);
      },
      () => {
        if (!controller.signal.aborted)
          setModelList({ options: [], warning: '模型配置暂时不可读。仍可在本机获取建议或整理草稿。' });
      },
    );
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const list = feed.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messageCount]);

  useEffect(() => {
    const list = feed.current;
    const next = localAdvice.current;
    if (openGuideId && list && next) {
      list.scrollTop += next.getBoundingClientRect().top - list.getBoundingClientRect().top - 10;
      next.focus({ preventScroll: true });
    }
  }, [openGuideId]);

  useEffect(() => {
    if (view && !view.blocked) return;
    if (recap) queueMicrotask(() => setRecap((current) => (current === recap ? undefined : current)));
    if (localNextId) queueMicrotask(() => setLocalNextId((current) => (current === localNextId ? undefined : current)));
  }, [recap, localNextId, view]);

  function switchPane(next: 'talk' | 'draft') {
    setPane(next);
  }

  function focusComposer() {
    switchPane('talk');
    window.requestAnimationFrame(() => composer.current?.focus());
  }

  function revealEvidence(trigger: HTMLButtonElement, request: Promise<boolean | undefined> | undefined) {
    if (document.activeElement !== trigger) return;
    void request?.then((finished) => {
      if (!finished) return;
      window.requestAnimationFrame(() => {
        if (document.activeElement === trigger || (!trigger.isConnected && document.activeElement === document.body))
          evidencePanel.current?.focus();
      });
    });
  }

  function selectTask(next: typeof task) {
    setTask(next);
    setReviewing(false);
    setReviewSpan(undefined);
    setLocalPreview(undefined);
    setLocalNextId(undefined);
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

  async function note(localMode?: BusinessMode) {
    if (!text.trim()) return;
    const saved = await command({ type: 'note', text, ...(localMode ? { localMode } : {}) });
    if (saved && !saved.blocked) {
      const turn = saved.messages.at(-1);
      if (evidenceFollowing && evidence.resumeKey && (!localMode || localMode === 'fit') && turn?.role === 'user')
        setSavedEvidenceTurn({ turnId: turn.id, resumeKey: evidence.resumeKey });
      session.clearText(text);
      if (localMode) setLocalNextId(saved.messages.at(-1)?.id);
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
    if (!chosen || !canPreview) return;
    setNotice('');
    setConfirmation(undefined);
    const result = await session.execute('preview', async (latest, signal) => {
      const ready = await session.flush(latest, signal);
      if (ready.blocked) return;
      const range = activeSpan && { start: activeSpan.start, end: activeSpan.end };
      if (activeSpan && ready.draft.body.slice(activeSpan.start, activeSpan.end) !== activeSpan.original)
        throw Error('草稿选段已变化，请重新选择文字。');
      const ask: Ask = {
        mode,
        text,
        target: { endpoint: chosen.endpoint, tier: chosen.tier },
        refs: ready.sources
          .filter((item) => item.sendable && !item.unavailable && refs.includes(sourceKey(item.ref)))
          .map((item) => item.ref),
        history: includeHistory,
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
    const sent = await session.execute(
      'ask',
      async (latest, signal) => {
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
        const turn = result.messages.at(-2);
        if (
          !result.blocked &&
          evidenceFollowing &&
          evidence.resumeKey &&
          confirm.request.ask.mode === 'discuss' &&
          turn?.role === 'user'
        )
          setSavedEvidenceTurn({ turnId: turn.id, resumeKey: evidence.resumeKey });
        session.apply(result);
        return result;
      },
      'composer',
    );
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

  async function openRecap() {
    const latest = await check();
    if (latest && !latest.blocked) setRecap(latest);
  }

  async function openCollaboration() {
    if (!hasRecappedDraft) {
      setCollaborationOpen('start');
      return;
    }
    if (conflict || action) return;
    if (draftPending) {
      const saved = await session.save();
      if (!saved || saved.blocked) return;
    }
    setCollaborationOpen('draft');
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
      if (
        saved.blocked ||
        ((message.selection || message.mode === 'review') && saved.draft.revision !== message.draftRevision)
      )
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

  function previewLocal(localMode: BusinessMode) {
    if (spanChanged) return;
    if (memory.choices.length) void memory.reload();
    const basis =
      [reviewSpan && `草稿选段（${reviewLines}）`, hasText ? '当前讨论输入' : recentRecord && '最近一条有文字的记录']
        .filter(Boolean)
        .join('和') || '通用业务框架';
    const input = [activeSpan?.original, hasText ? text : recentRecord].filter(Boolean).join('\n\n');
    setLocalPreview({
      markdown: `${localBusinessDraft(localMode, input)}\n\n本机建议使用${basis}。`,
      basis,
      sources: sourcesSignature,
    });
  }

  async function appendLocal() {
    if (!localBody || localBody.length > 60000 || !draft || action || conflict) return;
    const cursor = localBody.length;
    draftEdit({ body: localBody, questions: draft.questions, cursor });
    setLocalPreview(undefined);
    moveToEditor(cursor);
    const saved = await session.save();
    if (saved && !saved.blocked) setNotice('本机建议已追加到草稿。');
  }

  function readSelection(target: HTMLTextAreaElement) {
    const { selectionStart, selectionEnd } = target;
    const original = target.value.slice(selectionStart, selectionEnd);
    const span = original.trim() ? { start: selectionStart, end: selectionEnd, original } : undefined;
    setSelection(span);
    if (draft && draft.cursor !== selectionEnd) session.updateDraft({ ...draft, cursor: selectionEnd });
  }

  function rewrite() {
    selectTask('rewrite');
    focusComposer();
  }

  function openReview(span?: SelectedText) {
    setLocalPreview(undefined);
    setLocalNextId(undefined);
    setReviewing(true);
    setReviewSpan(span);
    focusComposer();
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
            <>
              <button
                className="p2-quiet"
                type="button"
                aria-haspopup="dialog"
                onClick={() => {
                  if (memory.choices.length) void memory.reload();
                  setMemoryOpen(true);
                }}
              >
                工作记忆
              </button>
              <button
                className="p2-quiet p2-icon"
                aria-label="空间设置"
                title="空间设置"
                onClick={() => setSettings(true)}
              >
                <Icon name="settings" />
              </button>
            </>
          )}
        </div>
      </header>
      {view && !view.blocked && (
        <div className="p5-entry">
          <div>
            <h2>交付成果</h2>
            <p>老板汇报、技术核对清单和 Demo 故事线</p>
          </div>
          <button
            type="button"
            className="p2-quiet"
            aria-haspopup="dialog"
            disabled={hasRecappedDraft && (Boolean(action) || conflict)}
            onClick={() => void openCollaboration()}
          >
            <Icon name="work" /> {hasRecappedDraft ? '用此稿深度协作' : '深度协作'}
          </button>
        </div>
      )}
      {collaborationOpen && (
        <CollaborationDialog
          key={spaceId}
          spaceId={spaceId}
          workspace={view}
          discussion={collaborationOpen === 'draft' ? '' : text}
          includeCurrentDraft={collaborationOpen === 'draft'}
          scratchBySpace={collaborationScratch}
          onClose={() => setCollaborationOpen(undefined)}
        />
      )}
      {feedbackInput !== undefined && view && !view.blocked && (
        <Suspense fallback={<p role="status">正在打开企微反馈…</p>}>
          <FeedbackDialog initialText={feedbackInput} onClose={() => setFeedbackInput(undefined)} />
        </Suspense>
      )}
      {switching && (
        <SpaceSwitcher
          spaceId={spaceId}
          onClose={() => setSwitching(false)}
          onOpen={(next) => leave(() => onOpen(next))}
        />
      )}
      {memoryOpen && view && !view.blocked && (
        <MemoryPanel
          memory={memory}
          workspace={view}
          locked={Boolean(action)}
          onClose={() => setMemoryOpen(false)}
          onAttach={async (ref) => {
            const next = await command({ type: 'attach', ref });
            return Boolean(
              next &&
              !next.blocked &&
              next.sources.some((item) => !item.unavailable && sourceKey(item.ref) === sourceKey(ref)),
            );
          }}
        />
      )}
      {session.error && !recap && !showComposerError && (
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
      {!view?.blocked && view && localPreview && !showLocalPreview && (
        <p className="p2-banner" role="status">
          资料或所选文字已更新，请重新预览本机建议。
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
                  <div className="p6-pane-title">
                    <h2 id={`${id}-talk-title`}>讨论</h2>
                    <span>
                      {chosen ? (atLimit ? '已达到本空间调用上限' : '已配置模型') : modelList ? '仅本机' : '核对模型…'}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="p2-quiet p6-recap-action"
                    aria-haspopup="dialog"
                    disabled={Boolean(action)}
                    onClick={() => void openRecap()}
                  >
                    整理成草稿
                  </button>
                </div>
                <SpaceSources
                  view={view}
                  locked={Boolean(action)}
                  selected={refs}
                  onSelect={setRefs}
                  onCommand={command}
                  onCheck={check}
                  canFindEvidence={evidence.available}
                  onFindEvidence={(trigger) => revealEvidence(trigger, evidence.manual())}
                />
                <div className="p2-feed" ref={feed} aria-label="讨论记录" tabIndex={0}>
                  {messages.length ? (
                    messages.map((message) =>
                      message.role === 'user' ? (
                        <article className="p2-message p2-message-user" key={message.id}>
                          <h3>你的记录</h3>
                          <p>{message.text}</p>
                          {message.localMode && message.localMode !== 'fit' && (
                            <details className="p6-local-answer">
                              <summary>本机建议 · {businessModes[message.localMode].label}</summary>
                              <WorkspaceMarkdown text={localBusinessDraft(message.localMode, message.text)} />
                            </details>
                          )}
                          {localGuide && !evidenceFollowing && message.id === openGuideId && (
                            <section className="p7-discussion-guide" aria-labelledby={`${id}-guide`}>
                              <h4 id={`${id}-guide`} ref={localAdvice} tabIndex={-1}>
                                本机建议
                              </h4>
                              <p>{localGuide.advice}</p>
                              <p>{localGuide.question}</p>
                              {localGuide.next && (
                                <button
                                  type="button"
                                  className="p2-quiet"
                                  disabled={Boolean(action)}
                                  onClick={() => {
                                    const next = localGuide.next;
                                    if (next === 'review') openReview();
                                    else if (next) {
                                      selectTask(next);
                                      focusComposer();
                                    }
                                  }}
                                >
                                  转到「{businessModes[localGuide.next].label}」
                                </button>
                              )}
                            </section>
                          )}
                          {message.text !== emptyQuestionText && (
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
                          oldReview={message.mode === 'review' && !message.adopted && outdated(message)}
                          followUp={
                            mode === 'discuss' &&
                            !evidenceFollowing &&
                            message.id === latestDiscussion?.reply?.id &&
                            followUp >= 0
                              ? {
                                  index: followUp,
                                  id: `${id}-follow-up`,
                                  onRespond: () => {
                                    evidence.dismiss();
                                    focusComposer();
                                  },
                                }
                              : undefined
                          }
                          onCompare={() => void compare(message.id)}
                        />
                      ),
                    )
                  ) : (
                    <p className="p2-empty">先记下一个问题，背景可以随后补上。</p>
                  )}
                </div>
                <DiscussionEvidence
                  id={evidenceId}
                  panel={evidencePanel}
                  evidence={evidence}
                  discussing={mode === 'discuss'}
                  original={
                    latestDiscussion?.reply?.answer.questions[followUp] ??
                    localGuide?.question ??
                    latestDiscussion?.user.text ??
                    ''
                  }
                  onAnswer={focusComposer}
                  onReveal={revealEvidence}
                />
                <form className="p2-composer" onSubmit={(event) => void prepare(event)}>
                  <div className="p3-task-bar">
                    <label>
                      当前任务
                      <select
                        value={mode}
                        disabled={Boolean(action)}
                        onChange={(event) => selectTask(event.target.value as typeof task)}
                      >
                        {Object.entries(modes).map(([key, label]) => (
                          <option key={key} value={key}>
                            {label}
                          </option>
                        ))}
                        <optgroup label="业务工具">
                          {businessChoices.map(([key, value]) => (
                            <option key={key} value={key}>
                              {value.label}
                            </option>
                          ))}
                        </optgroup>
                        {reviewing && (
                          <option value="review" disabled>
                            深度评审
                          </option>
                        )}
                      </select>
                    </label>
                    <button
                      type="button"
                      className="p2-quiet p3-review-button"
                      disabled={Boolean(action)}
                      aria-pressed={reviewing}
                      onClick={() => {
                        setLocalPreview(undefined);
                        if (reviewing) {
                          setReviewing(false);
                          setReviewSpan(undefined);
                        } else openReview();
                      }}
                    >
                      <Icon name="search" /> 深度评审
                    </button>
                  </div>
                  {business && !reviewSpan && (
                    <p className="p3-task-hint">
                      {reviewing ? '写一句要核对的判断，或到草稿里选择文字后点「评审选段」。' : business.hint}
                    </p>
                  )}
                  {reviewing && reviewSpan && (
                    <div className="p3-review-target">
                      <div>
                        <p>{spanChanged ? '草稿选段已变化，请重新选择。' : `评审选段 · 草稿${reviewLines}`}</p>
                        {!spanChanged && <blockquote>{reviewSpan.original}</blockquote>}
                      </div>
                      <button type="button" className="p2-text" disabled={Boolean(action)} onClick={() => openReview()}>
                        改评问题
                      </button>
                    </div>
                  )}
                  {mode === 'rewrite' && (
                    <p className="p2-selection">
                      {spanChanged
                        ? '草稿选段已变化，请重新选择文字。'
                        : selection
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
                    aria-describedby={
                      evidenceFollowing
                        ? `${evidenceId}-question`
                        : mode === 'discuss' && followUp >= 0
                          ? `${id}-follow-up`
                          : undefined
                    }
                    placeholder={
                      mode === 'rewrite'
                        ? '希望这段文字怎么改？'
                        : reviewing
                          ? reviewSpan
                            ? '可补一句想重点核对的地方…'
                            : '写下想核对的判断或问题…'
                          : business
                            ? '补一句当前的问题，或从记录带入…'
                            : chosen
                              ? '向模型提一个具体问题，或记下新发现…'
                              : '写一句想弄清的事，或记下新发现…'
                    }
                    onChange={(event) => session.updateText(event.target.value)}
                  />
                  {chosen ? (
                    <details className="p2-model-options">
                      <summary>
                        模型与用量 <span>{modelName(chosen)}</span>
                        {sharesModelTiers && <span className="p2-model-tier-note">（轻量和专业使用同一模型）</span>}
                      </summary>
                      <div className="p2-option-fields">
                        <label>
                          模型{' '}
                          <select
                            value={modelKey(chosen)}
                            disabled={Boolean(action)}
                            onChange={(event) => setTarget(event.target.value)}
                          >
                            {modelList?.options.map((model) => (
                              <option key={modelKey(model)} value={modelKey(model)}>
                                {modelName(model)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <span>
                          已尝试 {view.calls} 次{view.limit !== null ? `，上限 ${view.limit} 次` : ''}
                        </span>
                        <button type="button" className="p2-text p6-model-settings" onClick={() => leave(onSettings)}>
                          模型设置
                        </button>
                      </div>
                    </details>
                  ) : (
                    modelList && (
                      <p className="p2-model-warning">
                        {modelList.warning || '未配置 AI。可在本机获取建议或整理草稿。'}{' '}
                        <button type="button" className="p2-text" onClick={() => leave(onSettings)}>
                          模型设置
                        </button>
                      </p>
                    )
                  )}
                  {chosen && mode !== 'rewrite' && (
                    <label className="p2-check p7-history">
                      <input
                        type="checkbox"
                        checked={includeHistory}
                        disabled={Boolean(action)}
                        onChange={(event) => (business ? setBusinessHistory : setHistory)(event.target.checked)}
                      />{' '}
                      附上允许发送的近期讨论
                    </label>
                  )}
                  {business && recentRecord && (
                    <p className="p3-task-hint">
                      {mode === 'feedback'
                        ? '「预览本机建议」会使用最近一条记录。'
                        : '本机建议将使用最近一条有文字的记录。'}
                    </p>
                  )}
                  {session.error && showComposerError && (
                    <p className="p2-banner p2-error" role="alert">
                      {session.error}
                    </p>
                  )}
                  <div className="p2-composer-actions">
                    {mode === 'feedback' && (
                      <button
                        type="button"
                        className="p2-primary"
                        aria-haspopup="dialog"
                        disabled={Boolean(action)}
                        onClick={() => setFeedbackInput(text)}
                      >
                        处理群反馈
                      </button>
                    )}
                    <button
                      type="button"
                      className="p2-quiet"
                      disabled={Boolean(action) || !hasText}
                      onClick={() => void note()}
                    >
                      保存记录
                    </button>
                    {localNext && (hasText || (!evidenceFollowing && followUp < 0)) && (
                      <button
                        type="button"
                        className={canPreview ? 'p2-quiet' : 'p2-primary'}
                        disabled={Boolean(action) || (!hasText && !latestDiscussion)}
                        aria-expanded={hasText ? undefined : Boolean(openGuideId)}
                        onClick={() =>
                          hasText
                            ? void note('fit')
                            : setLocalNextId(openGuideId ? undefined : latestDiscussion?.user.id)
                        }
                      >
                        {hasText ? '保存并获本机建议' : openGuideId ? '收起本机建议' : '查看本机下一步'}
                      </button>
                    )}
                    {business && (
                      <button
                        type="button"
                        className={mode === 'feedback' || canPreview ? 'p2-quiet' : 'p2-primary'}
                        disabled={Boolean(action) || spanChanged}
                        onClick={() => {
                          if (isBusinessMode(mode)) previewLocal(mode);
                        }}
                      >
                        预览本机建议
                      </button>
                    )}
                    {action === 'ask' ? (
                      <button type="button" className="p2-quiet" onClick={session.cancel}>
                        取消调用
                      </button>
                    ) : (
                      chosen &&
                      (!atLimit || !localNext) && (
                        <button
                          type="submit"
                          className={mode === 'feedback' ? 'p2-quiet' : 'p2-primary'}
                          disabled={Boolean(action) || !canPreview}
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
                {pane === 'draft' && session.error && showComposerError && (
                  <p className="p2-banner p2-error p2-draft-send-error" role="alert">
                    讨论发送失败，输入已保留。{session.error}
                  </p>
                )}
                <FeishuCopyActions
                  key={spaceId}
                  scope={JSON.stringify([view.revision, sourcesSignature, pane, copyPaused, copyDisabled])}
                  description="含正文和待确认问题，请先核对敏感信息。"
                  disabledReason={copyPaused ? '请先返回工作草稿。' : copyDisabled}
                  prepare={(signal) => prepareWorkspaceFeishuCopy(spaceId, view.revision, signal)}
                  recheck={session.refresh}
                />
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
                {selection && draft.body.slice(selection.start, selection.end) === selection.original && (
                  <div className="p2-caret-tools">
                    {chosen && (
                      <button type="button" className="p2-quiet" disabled={Boolean(action)} onClick={rewrite}>
                        改写选段
                      </button>
                    )}
                    <button
                      type="button"
                      className="p2-quiet"
                      disabled={Boolean(action)}
                      onClick={() => openReview(selection)}
                    >
                      评审选段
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
            {recap && (
              <RecapDialog
                spaceId={spaceId}
                initialView={recap}
                session={{ ...session, view, draft }}
                model={chosen}
                sharesModelTiers={sharesModelTiers}
                onClose={() => setRecap(undefined)}
                onResolveConflict={() => {
                  setRecap(undefined);
                  setPane('draft');
                  setResolve(true);
                }}
                nextStepId={latestDiscussion?.user.id}
                onNextStep={() => {
                  setRecap(undefined);
                  selectTask('discuss');
                  if (followUp >= 0) focusComposer();
                  else {
                    switchPane('talk');
                    setLocalNextId(latestDiscussion?.user.id);
                  }
                }}
                onAdopt={(result) => {
                  setRecap(undefined);
                  setNotice('本轮新增内容已写入工作草稿。');
                  moveToEditor(result.draft.cursor);
                }}
              />
            )}
            {showPreview && (
              <SpaceDialog title="确认发送内容" className="p7-send-preview" onClose={() => setConfirmation(undefined)}>
                <p>发送到 {confirmation.preview.model.label}</p>
                <p className="p3-preview-basis">
                  {modeName(confirmation.request.ask.mode)} / {modelName(confirmation.preview.model)}
                </p>
                <p>{confirmation.preview.cost}</p>
                <p className="p3-preview-basis">
                  {confirmation.request.ask.history ? '附上允许发送的近期讨论' : '近期讨论未附上'} · 已选资料{' '}
                  {confirmation.request.ask.refs.length} 项
                </p>
                <pre className="p2-exact" aria-label="实际发送内容" tabIndex={0} data-focus>
                  {confirmation.preview.content}
                </pre>
                <footer>
                  <button onClick={() => setConfirmation(undefined)}>取消</button>
                  <button className="p2-primary" disabled={Boolean(action)} onClick={() => void send(confirmation)}>
                    确认发送
                  </button>
                </footer>
              </SpaceDialog>
            )}
            {showLocalPreview && (
              <SpaceDialog title="本机建议预览" onClose={() => setLocalPreview(undefined)}>
                <p className="p3-preview-basis">使用{localPreview.basis}</p>
                {memory.hints.length > 0 && !memory.loading && (
                  <aside className="p4-reminder" aria-label="个人偏好核对">
                    <h3>个人偏好核对</h3>
                    <ul>
                      {memory.hints.map(({ id, text }) => (
                        <li key={id}>{text}</li>
                      ))}
                    </ul>
                    <button type="button" className="p2-quiet" onClick={() => memory.setChoices([])}>
                      关闭偏好核对
                    </button>
                  </aside>
                )}
                <WorkspaceMarkdown text={localPreview.markdown} />
                {localBody.length > 60000 && <p role="status">追加后手稿将超过 60,000 字，请先缩短草稿。</p>}
                {conflict && <p role="status">请先核对草稿的新版本。</p>}
                <footer>
                  <button type="button" data-focus onClick={() => setLocalPreview(undefined)}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="p2-primary"
                    disabled={Boolean(action) || conflict || localBody.length > 60000}
                    onClick={() => void appendLocal()}
                  >
                    追加到草稿
                  </button>
                </footer>
              </SpaceDialog>
            )}
            {candidate && !candidate.adopted && (
              <SpaceDialog
                title={
                  candidate.selection
                    ? '比较改写'
                    : isBusinessMode(candidate.mode)
                      ? `${modeName(candidate.mode)}建议`
                      : '查看候选建议'
                }
                onClose={() => setCandidateId(undefined)}
              >
                {stale && (
                  <p className="p2-banner">
                    {candidate.mode === 'review'
                      ? '这条评审针对旧稿。请核对当前草稿后重新评审。'
                      : '草稿已有新编辑，这条建议可供对照。'}
                  </p>
                )}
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
                    <h3>{candidate.selection ? '建议改为' : stale ? '旧稿建议' : '拟追加到草稿'}</h3>
                    {isBusinessMode(candidate.mode) ? (
                      <WorkspaceMarkdown text={candidate.answer.suggestion} />
                    ) : (
                      <pre className="p2-exact" tabIndex={0}>
                        {candidate.answer.suggestion}
                      </pre>
                    )}
                  </div>
                </div>
                <TotalCheckNote text={candidate.answer.suggestion} />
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
  oldReview,
  followUp,
  onCompare,
}: {
  message: AnswerMessage;
  sources: string[];
  busy: boolean;
  oldReview: boolean;
  followUp?: { index: number; id: string; onRespond: () => void };
  onCompare: () => void;
}) {
  const questionLabel = message.mode === 'discuss' ? '还要确认' : '待确认';
  return (
    <article className="p2-message p2-message-answer">
      <h3>
        {modeName(message.mode)}{' '}
        <span>
          {message.model.model}
          {message.usage?.totalTokens !== undefined ? ` / ${message.usage.totalTokens} tokens` : ''}
        </span>
      </h3>
      {message.answer.summary && <p>{message.answer.summary}</p>}
      {(
        [
          [isBusinessMode(message.mode) ? '输入摘录' : '事实', message.answer.facts],
          ['推断', message.answer.inferences],
          [questionLabel, message.answer.questions],
        ] as const
      ).map(([label, lines]) =>
        lines.length ? (
          <div className="p2-answer-part" key={label}>
            <h4>{label}</h4>
            <ul>
              {lines.map((line, index) => (
                <li key={index}>
                  {label === questionLabel && followUp?.index === index ? (
                    <>
                      <span id={followUp.id}>{line}</span>{' '}
                      <button type="button" className="p2-text" disabled={busy} onClick={followUp.onRespond}>
                        接着回答
                      </button>
                    </>
                  ) : (
                    line
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : null,
      )}
      {sources.length > 0 && <p className="p2-answer-sources">参考资料 {sources.join('、')}</p>}
      {oldReview && <p className="p3-old-review">针对旧稿</p>}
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
