import '../wk05.css';
import { BlurSwap, isMotionDisabled, SmoothCollapse } from '../motion';
import { inspectSource } from './InspectorDrawer';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  answerCitation,
  askKnowledge,
  currentKnowledgeAnswer,
  knowledgeAnswer,
  saveKnowledgeAnswer,
  ApiError,
  type DisplayAnswerCitation,
  type Wiki,
} from '../api';
import type {
  KnowledgeAnswerMode,
  KnowledgeConversationDetail,
  KnowledgeConversationSummary,
  KnowledgeScopeFilter,
  ScopedKnowledgeAnswer,
} from '../api/llm';
import type { KnowledgeAnswerSummary } from '../../services/llm/knowledge-answers';
import type { AnswerCitation, AnswerSection, QuestionPreview } from '../../services/wiki/question-input';
import { mediaEvidenceHref } from '../../services/raw/media-artifact';
import { answerText, answerSelection } from '../../services/wiki/question-display';
import { parseWikiAnswer } from './wiki-answer-display';
import { WikiFreshnessBadge, WikiReviewActions } from './WikiReview';
import {
  confirmWikiAnswerCitation,
  listKnowledgeAnswers,
  wikiQuestionResumeKey,
  wikiQuestionTrackedKey,
} from '../api/wiki';
import { useLlmAvailabilityState } from '../hooks/llmAvailability';
import { equalFields } from '../equalFields';
import { KnowledgeConversationSidebar } from './KnowledgeConversationSidebar';
import { SaveAnswerDrawer } from './SaveAnswerDrawer';

export type ExternalWikiQuestion = { id: number; question: string; autoSubmit?: boolean };
export type ExternalWikiAnswer = { id: number; answerId: string };

export type RawCitationTarget = {
  rawId: string;
  start: number;
  end: number;
  quote: string;
  bodySha256: string;
  pageNumber?: number;
};

type ScopeTypeOption = NonNullable<KnowledgeScopeFilter['scopeTypes']>[number];

const WK05_ACTIVE_CONV_KEY = 'aipm.wk05.activeConversationId';

const MODE_OPTIONS: Array<{ value: KnowledgeAnswerMode; label: string; short: string; description: string }> = [
  {
    value: 'strict_kb',
    label: '严格知识库',
    short: '严格知识库',
    description: '仅用所选资料与 Wiki，缺证直说，不引入外部或通用猜测事实。',
  },
  {
    value: 'kb_first',
    label: '知识库优先',
    short: '知识库优先',
    description: '默认模式：优先引用内部依据，模型通用补充会单独标识且不虚构内部事实。',
  },
  {
    value: 'enhanced_research',
    label: '增强研究',
    short: '增强研究',
    description: '在知识库基础上附加脱敏公开网页检索与链接轨迹；失败时诚实披露缺口。',
  },
];

const MODE_LABELS: Record<KnowledgeAnswerMode, string> = {
  strict_kb: '严格知识库',
  kb_first: '知识库优先',
  enhanced_research: '增强研究',
};

const SCOPE_TYPE_OPTIONS: Array<{ value: ScopeTypeOption; label: string }> = [
  { value: 'industry', label: '行业' },
  { value: 'company', label: '公司' },
  { value: 'customer_project', label: '客户与项目' },
  { value: 'personal', label: '个人' },
  { value: 'unclassified', label: '待分类' },
];

const SCOPE_TYPE_LABELS: Record<ScopeTypeOption, string> = {
  industry: '行业',
  company: '公司',
  customer_project: '客户与项目',
  personal: '个人',
  unclassified: '待分类',
};

const DEFAULT_CATEGORIES: Array<{ id: string; label: string }> = [
  { id: 'industry_basics', label: '行业基础' },
  { id: 'channel', label: '渠道管理' },
  { id: 'sales', label: '销售管理' },
  { id: 'distributor', label: '经销商' },
  { id: 'store', label: '门店与终端' },
  { id: 'product', label: '商品与营销' },
  { id: 'supply_chain', label: '供应链与库存' },
  { id: 'metric', label: '数据指标' },
  { id: 'company_business', label: '公司业务' },
  { id: 'customer', label: '客户项目' },
  { id: 'ai_application', label: 'AI 与产品应用' },
  { id: 'other', label: '待分类' },
];

const TRACE_STATUS_LABELS: Record<NonNullable<ScopedKnowledgeAnswer['externalSearchTrace']>['status'], string> = {
  completed: '已完成',
  partial: '部分完成',
  failed: '失败',
  unavailable: '未启用',
  skipped: '已跳过',
};

const stages = {
  retrieving: '正在检索并读取知识页',
  answering: '正在依据已读资料生成回答',
  reading_raw: '正在补读必要原文',
  saving_draft: '正在生成维护草稿',
  completed: '回答完成',
  failed: '本次操作失败',
  insufficient: '没有足够依据',
};

const proseLabels: Partial<Record<AnswerSection['kind'], string>> = {
  inference: '综合推断',
  insufficient: '依据不足',
  conflict: '分歧待核',
};

const interruptedStreamMessage = '回答流中断，可返回问答页查看已保存的进度。';
const isUuid = (id: string) => /^[a-f0-9-]{36}$/i.test(id);
const sourceUnavailable = (error: unknown) => error instanceof ApiError && [403, 409].includes(error.status);
const citationUnavailable = (error: unknown) =>
  sourceUnavailable(error) || (error instanceof ApiError && error.status === 404);
const supportingRawCount = (value: ScopedKnowledgeAnswer) =>
  new Set(value.supportingRawIds ?? value.independentRawIds).size;
const authorizedRawCount = (value: ScopedKnowledgeAnswer) =>
  new Set(value.authorizedRawIds ?? value.rawSnapshots.map((snapshot) => snapshot.id)).size;
const answering = (answer: ScopedKnowledgeAnswer | null) =>
  answer?.status === 'running' || answer?.stage === 'saving_draft';
const usable = (answer: ScopedKnowledgeAnswer | null) =>
  answer && (answer.status === 'completed' || answer.status === 'partial') && answer.sections.length ? answer : null;
const canSaveKnowledge = (answer: ScopedKnowledgeAnswer | null) =>
  Boolean(answer && (answer.status === 'completed' || answer.status === 'partial') && answer.sections.length > 0);
const isSafeHttpUrl = (value: string | undefined): value is string => {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
};
const legacySectionsOnly = (sections: ScopedKnowledgeAnswer['sections']): AnswerSection[] =>
  sections.filter((section): section is AnswerSection => section.kind !== 'model_supplement');

function normalizeScopeForSubmit(scope: KnowledgeScopeFilter): KnowledgeScopeFilter {
  if (scope.preset !== 'custom') return { preset: 'all' };
  const out: KnowledgeScopeFilter = { preset: 'custom' };
  if (scope.scopeTypes?.length) out.scopeTypes = [...new Set(scope.scopeTypes)];
  if (scope.entityRefs?.length) out.entityRefs = [...new Set(scope.entityRefs.map((s) => s.trim()).filter(Boolean))];
  if (scope.categories?.length) out.categories = [...new Set(scope.categories)];
  if (scope.rawIds?.length) out.rawIds = [...new Set(scope.rawIds)];
  if (scope.wikiIds?.length) out.wikiIds = [...new Set(scope.wikiIds)];
  const hasAny =
    Boolean(out.scopeTypes?.length) ||
    Boolean(out.entityRefs?.length) ||
    Boolean(out.categories?.length) ||
    Boolean(out.rawIds?.length) ||
    Boolean(out.wikiIds?.length);
  return hasAny ? out : { preset: 'all' };
}

function readStoredConversationId(): string {
  try {
    const stored = window.sessionStorage.getItem(WK05_ACTIVE_CONV_KEY) ?? '';
    return isUuid(stored) ? stored : '';
  } catch {
    return '';
  }
}

function storeConversationId(id: string) {
  try {
    if (isUuid(id)) window.sessionStorage.setItem(WK05_ACTIVE_CONV_KEY, id);
    else window.sessionStorage.removeItem(WK05_ACTIVE_CONV_KEY);
  } catch {
    // Ignore storage unavailability
  }
}

function partitionSections(sections: ScopedKnowledgeAnswer['sections']) {
  const blocks: Array<
    | { type: 'internal'; sections: AnswerSection[] }
    | { type: 'supplement'; section: ScopedKnowledgeAnswer['sections'][number] }
  > = [];
  for (const section of sections) {
    if (section.kind === 'model_supplement') {
      blocks.push({ type: 'supplement', section });
    } else {
      const internalSection = section as AnswerSection;
      const last = blocks.at(-1);
      if (last?.type === 'internal') last.sections.push(internalSection);
      else blocks.push({ type: 'internal', sections: [internalSection] });
    }
  }
  return blocks;
}

export function WikiQuestionPanel({
  onOpenWiki,
  onOpenRaw,
  onOpenDraft,
  active = true,
  reviewChange = 0,
  onReviewed,
  onChanged,
  externalQuestion,
  externalAnswer,
  onExternalQuestionHandled,
  onExternalAnswerHandled,
  availableRaws = [],
  availableWikis = [],
  availableCategories = DEFAULT_CATEGORIES,
  initialMode = 'kb_first',
  initialScope,
}: {
  onOpenWiki: (id: string, citation?: AnswerCitation) => void;
  onOpenRaw: (id: string, target?: RawCitationTarget) => void;
  onOpenDraft: (id: string) => void;
  active?: boolean;
  reviewChange?: number;
  onReviewed?: (wiki: Wiki) => void;
  onChanged?: () => void;
  externalQuestion?: ExternalWikiQuestion | null;
  externalAnswer?: ExternalWikiAnswer | null;
  onExternalQuestionHandled?: (id: number) => void;
  onExternalAnswerHandled?: (id: number) => void;
  availableRaws?: Array<{ id: string; title: string; origin?: unknown }>;
  availableWikis?: Array<{ id: string; title: string; category?: string }>;
  availableCategories?: Array<{ id: string; label: string }>;
  initialMode?: KnowledgeAnswerMode;
  initialScope?: KnowledgeScopeFilter;
}) {
  const { loading: availabilityLoading, disabled: modelDisabled } = useLlmAvailabilityState();
  const [question, setQuestion] = useState(''),
    [attempt, setAttempt] = useState<ScopedKnowledgeAnswer | null>(null),
    [busy, setBusy] = useState<'ask' | 'save' | ''>(''),
    [error, setError] = useState(''),
    [progressError, setProgressError] = useState(''),
    [notice, setNotice] = useState(''),
    [preview, setPreview] = useState<QuestionPreview | null>(null),
    [saveKey, setSaveKey] = useState('');
  const [expandedCitation, setExpandedCitation] = useState('');
  const [openTrace, setOpenTrace] = useState('');
  const [trackedRequestId, setTrackedRequestId] = useState(
    () => window.sessionStorage.getItem(wikiQuestionTrackedKey) ?? '',
  );
  const [waiting, setWaiting] = useState(Boolean(trackedRequestId));
  const [selectedHistoryId, selectHistory] = useState('');
  const [historyAnswer, setHistoryAnswer] = useState<ScopedKnowledgeAnswer | null>(null);
  const [historyError, setHistoryError] = useState('');
  const [summaries, setSummaries] = useState<KnowledgeAnswerSummary[]>([]);
  const [fallback, setFallback] = useState<ScopedKnowledgeAnswer | null>(null);
  const [readRevision, refreshRead] = useState(0);
  const [listRevision, refreshList] = useState(0);
  const [incoming, setIncoming] = useState<string[]>([]);

  // WK05 state: modes, scope filter, conversations, save-as-knowledge drawer
  const [mode, setMode] = useState<KnowledgeAnswerMode>(initialMode);
  const [scope, setScope] = useState<KnowledgeScopeFilter>(initialScope ?? { preset: 'all' });
  const [scopeExpanded, setScopeExpanded] = useState(initialScope?.preset === 'custom');
  const [entityDraft, setEntityDraft] = useState('');
  const [conversationsSupported, setConversationsSupported] = useState(true);
  const [conversations, setConversations] = useState<KnowledgeConversationSummary[]>([]);
  const [conversationsLoading, setConversationsLoading] = useState(false);
  const [conversationBusy, setConversationBusy] = useState(false);
  const [activeConversationId, setActiveConversationId] = useState<string>(() => readStoredConversationId());
  const [conversationDetail, setConversationDetail] = useState<KnowledgeConversationDetail | null>(null);
  const [conversationError, setConversationError] = useState('');
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [saveDrawerAnswer, setSaveDrawerAnswer] = useState<ScopedKnowledgeAnswer | null>(null);
  const [lastAskScope, setLastAskScope] = useState<{ id: string; scope: KnowledgeScopeFilter } | null>(null);

  const prose = useRef<HTMLDivElement>(null);
  const pollGeneration = useRef(0);
  const generation = useRef(0);
  const citationGeneration = useRef(0);
  const citationConnection = useRef<AbortController | null>(null);
  const conversationGeneration = useRef(0);
  const conversationConnection = useRef<AbortController | null>(null);
  const typed = useRef(false);
  const denied = useRef(new Set<string>());
  const localOperation = useRef('');
  const prefilledQuestion = useRef<number | undefined>(undefined);
  const consumedQuestion = useRef<number | undefined>(undefined);
  const consumedAnswer = useRef<number | undefined>(undefined);
  const missingTracked = useRef(false);
  const connection = useRef<AbortController | null>(null);
  const inFlight = busy !== '' || waiting || answering(attempt);
  const currentAnswer =
    !answering(attempt) && attempt?.status !== 'failed' && attempt?.sections.length ? attempt : null;
  const answer = selectedHistoryId ? (historyAnswer ?? (historyError ? fallback : null)) : (currentAnswer ?? fallback);
  const readOnly = Boolean(selectedHistoryId || answer?.id !== attempt?.id);
  const isConversationMode = Boolean(activeConversationId);
  const conversationTail =
    conversationDetail?.conversation.conversationId === activeConversationId
      ? conversationDetail.conversation.turns.at(-1)
      : undefined;
  const retryCandidate = isConversationMode
    ? conversationTail && !conversationDetail?.unavailableTurns[conversationTail.turnId]
      ? conversationDetail?.answers[conversationTail.answerId]
      : undefined
    : attempt;
  const submitScope = normalizeScopeForSubmit(scope);
  const retryAttempt =
    active &&
    retryCandidate?.status === 'failed' &&
    !retryCandidate.retryUsed &&
    !selectedHistoryId &&
    (retryCandidate.conversationId ?? '') === activeConversationId &&
    (retryCandidate.mode ?? 'kb_first') === mode &&
    (equalFields(retryCandidate.scope ?? { preset: 'all' }, submitScope) ||
      (lastAskScope?.id === retryCandidate.id && equalFields(lastAskScope.scope, submitScope))) &&
    (question.trim() === retryCandidate.question || (isConversationMode && !question.trim()))
      ? retryCandidate
      : null;

  const cancelCitation = useCallback(() => {
    citationGeneration.current++;
    citationConnection.current?.abort();
    citationConnection.current = null;
  }, []);

  const cancelConversationRead = useCallback(() => {
    conversationGeneration.current++;
    conversationConnection.current?.abort();
    conversationConnection.current = null;
  }, []);

  useLayoutEffect(() => cancelCitation, [active, activeConversationId, answer?.id, cancelCitation]);

  useEffect(
    () => () => {
      generation.current++;
      connection.current?.abort();
      cancelConversationRead();
      cancelCitation();
    },
    [cancelCitation, cancelConversationRead],
  );

  const remember = (id: string) => {
    if (isUuid(id)) window.sessionStorage.setItem(wikiQuestionTrackedKey, id);
    else window.sessionStorage.removeItem(wikiQuestionTrackedKey);
    setTrackedRequestId(id);
  };

  const hideRestricted = useCallback((id: string) => {
    if (id) denied.current.add(id);
    setHistoryAnswer((previous) => (previous?.id === id ? null : previous));
    setFallback((previous) => (previous?.id === id ? null : previous));
    setAttempt((previous) => (previous?.id === id ? null : previous));
    setSummaries((previous) => previous.filter((row) => row.id !== id));
    setConversationDetail((previous) => {
      if (!previous) return previous;
      const nextAnswers = { ...previous.answers };
      delete nextAnswers[id];
      const nextUnavailable = { ...previous.unavailableTurns };
      for (const turn of previous.conversation.turns) {
        if (turn.answerId === id) nextUnavailable[turn.turnId] = 'SOURCE_UNAVAILABLE';
      }
      return { ...previous, answers: nextAnswers, unavailableTurns: nextUnavailable };
    });
    setPreview(null);
    setIncoming([]);
    setSaveDrawerAnswer((previous) => (previous?.id === id ? null : previous));
  }, []);

  const refreshConversationsList = useCallback(async (signal?: AbortSignal) => {
    try {
      const items = await askKnowledge.conversations.list(signal);
      if (signal?.aborted) return;
      setConversationsSupported(true);
      setConversations(items);
    } catch (err) {
      if (signal?.aborted) return;
      // Standalone/legacy tests (e.g. WK01) do not mock /api/knowledge/conversations.
      if (err instanceof ApiError && err.status === 404) {
        setConversationsSupported(false);
        setConversations([]);
      } else {
        setConversationsSupported(false);
      }
    }
  }, []);

  const loadConversationDetail = useCallback(
    async (conversationId: string, syncControls = true) => {
      cancelConversationRead();
      cancelCitation();
      const seq = conversationGeneration.current;
      const controller = new AbortController();
      conversationConnection.current = controller;
      setConversationError('');
      setConversationBusy(true);
      try {
        const detail = await askKnowledge.conversations.read(conversationId, controller.signal);
        if (seq !== conversationGeneration.current || controller.signal.aborted) return;
        setConversationDetail(detail);
        if (syncControls) {
          setMode(detail.conversation.currentMode);
          setScope(detail.conversation.currentScope);
          setScopeExpanded(detail.conversation.currentScope.preset === 'custom');
        }
      } catch (err) {
        if (seq !== conversationGeneration.current || controller.signal.aborted) return;
        setConversationDetail(null);
        if (err instanceof ApiError && err.status === 404) {
          storeConversationId('');
          setActiveConversationId('');
          setConversationError('未找到该历史对话，已返回独立问答模式。');
        } else {
          setConversationError(err instanceof Error ? err.message : '无法读取该对话记录。');
        }
      } finally {
        if (seq === conversationGeneration.current) {
          conversationConnection.current = null;
          setConversationBusy(false);
        }
      }
    },
    [cancelCitation, cancelConversationRead],
  );

  // Load conversations list on mount / active / reviewChange
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    setConversationsLoading(true);
    void refreshConversationsList(controller.signal).finally(() => {
      if (!controller.signal.aborted) setConversationsLoading(false);
    });
    return () => controller.abort();
  }, [active, listRevision, refreshConversationsList, reviewChange]);

  // Restore active conversation from sessionStorage with 0 LLM calls
  useEffect(() => {
    if (!active || !activeConversationId) return;
    void loadConversationDetail(activeConversationId, true);
    return () => {
      cancelConversationRead();
    };
  }, [active, activeConversationId, cancelConversationRead, loadConversationDetail]);

  useEffect(() => {
    if (!active) return;
    if (trackedRequestId && (inFlight || progressError === interruptedStreamMessage)) {
      window.sessionStorage.setItem(wikiQuestionResumeKey, 'ask');
    } else if (!selectedHistoryId && (attempt || progressError)) {
      window.sessionStorage.removeItem(wikiQuestionResumeKey);
    }
  }, [active, attempt, progressError, inFlight, selectedHistoryId, trackedRequestId]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const load = async (recheck: boolean) => {
      let identity: string | null = null;
      try {
        const { items, latestSuccessfulId } = await listKnowledgeAnswers(20, controller.signal);
        if (controller.signal.aborted) return;
        setSummaries(items.filter(({ id }) => !denied.current.has(id)));
        identity = latestSuccessfulId;
        const previous = identity ? await knowledgeAnswer(identity, controller.signal) : null;
        if (!controller.signal.aborted)
          setFallback(previous && !denied.current.has(previous.id) ? usable(previous) : null);
      } catch (err) {
        if (controller.signal.aborted) return;
        setFallback(null);
        if (identity && (sourceUnavailable(err) || (err instanceof ApiError && err.status === 404))) {
          hideRestricted(identity);
          if (recheck) await load(false);
        } else if (!identity) setSummaries([]);
      }
    };
    void load(true);
    return () => controller.abort();
  }, [active, hideRestricted, listRevision, reviewChange]);

  useEffect(() => {
    if (!active || activeConversationId) {
      setWaiting(false);
      return;
    }
    const turn = ++pollGeneration.current;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (id: string) => {
      if (document.visibilityState !== 'hidden') timer = setTimeout(() => void load(id), 400);
    };
    const live = () => turn === pollGeneration.current && !controller.signal.aborted;
    let misses = 0;
    let readFailures = 0;
    const load = async (id: string) => {
      if (localOperation.current === 'ask' || document.visibilityState === 'hidden') return;
      try {
        const result = id ? await knowledgeAnswer(id, controller.signal) : await currentKnowledgeAnswer();
        if (!live() || localOperation.current === 'ask') return;
        readFailures = 0;
        if (!result) {
          setAttempt(null);
          setWaiting(false);
          return;
        }
        if (!id && missingTracked.current && !answering(result)) {
          setFallback((previous) => usable(result) ?? previous);
          setWaiting(false);
          return;
        }
        if (denied.current.has(result.id)) {
          setWaiting(false);
          return;
        }
        setAttempt(result);
        if (!typed.current) setQuestion(result.question);
        setWaiting(false);
        if (answering(result)) {
          missingTracked.current = false;
          setProgressError('');
          if (!id) remember(result.id);
          else schedule(id);
        } else if (localOperation.current) {
          schedule(id);
        } else {
          if (id) refreshList((value) => value + 1);
          if (result.status === 'failed')
            setProgressError(
              result.error?.code === 'ANSWER_INTERRUPTED'
                ? '回答因服务中断而停止，可明确重试。'
                : result.error?.message || '回答失败，可明确重试。',
            );
          else setProgressError('');
        }
      } catch (problem) {
        if (!live()) return;
        if (id && problem instanceof ApiError && problem.status === 404) {
          if (misses++ < 2 || localOperation.current) {
            schedule(id);
            return;
          }
          missingTracked.current = true;
          window.sessionStorage.removeItem(wikiQuestionTrackedKey);
          setTrackedRequestId('');
        }
        if (sourceUnavailable(problem) || (problem instanceof ApiError && problem.status === 404)) {
          hideRestricted(id);
          if (sourceUnavailable(problem)) refreshList((value) => value + 1);
          if (!id) {
            setAttempt(null);
            setPreview(null);
            setIncoming([]);
          }
          if (!typed.current) setQuestion('');
        }
        if (
          !sourceUnavailable(problem) &&
          id &&
          !(problem instanceof ApiError && problem.status === 404) &&
          readFailures++ < 2
        ) {
          schedule(id);
          return;
        }
        setAttempt((previous) => (answering(previous) ? null : previous));
        setWaiting(false);
        setProgressError(
          sourceUnavailable(problem)
            ? '问答来源受限或缺失，旧回答已清除。'
            : missingTracked.current
              ? '未找到本次问答记录，可重新提问。'
              : '无法读取本次问答进度。',
        );
      }
    };
    const visible = () => {
      clearTimeout(timer);
      if (document.visibilityState !== 'hidden') void load(trackedRequestId);
    };
    document.addEventListener('visibilitychange', visible);
    visible();
    return () => {
      document.removeEventListener('visibilitychange', visible);
      controller.abort();
      clearTimeout(timer);
    };
  }, [active, activeConversationId, hideRestricted, trackedRequestId, reviewChange, readRevision]);

  useEffect(() => {
    if (!selectedHistoryId) return;
    setHistoryAnswer(null);
    if (!active) return;
    const controller = new AbortController();
    void knowledgeAnswer(selectedHistoryId, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setHistoryAnswer(denied.current.has(result.id) ? null : result);
        setHistoryError(denied.current.has(result.id) ? '历史问答来源受限或缺失。' : '');
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setHistoryAnswer(null);
        const unavailable = sourceUnavailable(e) || (e instanceof ApiError && e.status === 404);
        if (unavailable) {
          hideRestricted(selectedHistoryId);
          refreshList((value) => value + 1);
        }
        setHistoryError(unavailable ? '历史问答来源受限或缺失。' : '无法读取这条历史问答。');
      });
    return () => controller.abort();
  }, [active, hideRestricted, selectedHistoryId, reviewChange]);

  const showHistory = (id: string) => {
    cancelCitation();
    setHistoryAnswer(null);
    setHistoryError('');
    setExpandedCitation('');
    setPreview(null);
    setError('');
    if (id) {
      cancelConversationRead();
      storeConversationId('');
      setActiveConversationId('');
      setConversationDetail(null);
    }
    selectHistory(id);
  };

  const handleNewConversation = async () => {
    if (conversationBusy || inFlight) return;
    cancelCitation();
    cancelConversationRead();
    setConversationBusy(true);
    setConversationError('');
    setError('');
    setProgressError('');
    setNotice('');
    setPreview(null);
    setExpandedCitation('');
    setIncoming([]);
    selectHistory('');
    setHistoryAnswer(null);
    setHistoryError('');
    setAttempt(null);
    try {
      const normalizedScope = normalizeScopeForSubmit(scope);
      const created = await askKnowledge.conversations.create({
        currentMode: mode,
        currentScope: normalizedScope,
      });
      setConversationsSupported(true);
      storeConversationId(created.conversationId);
      setActiveConversationId(created.conversationId);
      setConversationDetail({ conversation: created, answers: {}, unavailableTurns: {} });
      setConversations((prev) => [
        {
          conversationId: created.conversationId,
          title: created.title,
          createdAt: created.createdAt,
          updatedAt: created.updatedAt,
          currentMode: created.currentMode,
          currentScope: created.currentScope,
          turnCount: 0,
        },
        ...prev.filter((item) => item.conversationId !== created.conversationId),
      ]);
      setMobileSidebarOpen(false);
    } catch (err) {
      setConversationError(err instanceof Error ? err.message : '新建对话失败，请重试。');
    } finally {
      setConversationBusy(false);
    }
  };

  const handleSelectConversation = (conversationId: string) => {
    if (conversationId === activeConversationId) {
      setMobileSidebarOpen(false);
      return;
    }
    cancelCitation();
    cancelConversationRead();
    selectHistory('');
    setHistoryAnswer(null);
    setHistoryError('');
    setAttempt(null);
    setIncoming([]);
    setPreview(null);
    setExpandedCitation('');
    setError('');
    setProgressError('');
    setNotice('');
    storeConversationId(conversationId);
    setActiveConversationId(conversationId);
    setMobileSidebarOpen(false);
  };

  const handleRenameConversation = async (conversationId: string, title: string) => {
    setConversationError('');
    try {
      const updated = await askKnowledge.conversations.patch(conversationId, { title });
      setConversations((prev) => prev.map((item) => (item.conversationId === conversationId ? updated : item)));
      setConversationDetail((prev) =>
        prev && prev.conversation.conversationId === conversationId
          ? { ...prev, conversation: { ...prev.conversation, title: updated.title, updatedAt: updated.updatedAt } }
          : prev,
      );
    } catch (err) {
      setConversationError(err instanceof Error ? err.message : '重命名对话失败。');
    }
  };

  const handleDeleteConversation = async (conversationId: string) => {
    setConversationError('');
    try {
      await askKnowledge.conversations.delete(conversationId);
      setConversations((prev) => prev.filter((item) => item.conversationId !== conversationId));
      if (activeConversationId === conversationId) {
        cancelConversationRead();
        storeConversationId('');
        setActiveConversationId('');
        setConversationDetail(null);
      }
    } catch (err) {
      setConversationError(err instanceof Error ? err.message : '删除对话失败。');
    }
  };

  const ask = async (input = question, retry?: ScopedKnowledgeAnswer) => {
    const text = input.trim();
    if (!text || modelDisabled || localOperation.current || inFlight) return;
    const reqMode = retry ? (retry.mode ?? 'kb_first') : mode;
    const reqScope = retry ? (retry.scope ?? { preset: 'all' }) : submitScope;
    const reqConvId = retry ? retry.conversationId : activeConversationId || undefined;
    const id = retry?.id ?? crypto.randomUUID();
    if (!retry) setLastAskScope({ id, scope: reqScope });

    const turn = ++generation.current;
    denied.current.delete(id);
    missingTracked.current = false;
    const controller = new AbortController();
    connection.current = controller;
    localOperation.current = 'ask';
    if (active && !reqConvId) window.sessionStorage.setItem(wikiQuestionResumeKey, 'ask');
    if (!reqConvId) remember(id);
    setWaiting(true);
    selectHistory('');
    setHistoryAnswer(null);
    setHistoryError('');
    setIncoming([]);
    setOpenTrace('');
    setBusy('ask');
    setAttempt(null);
    setError('');
    setProgressError('');
    setNotice('');
    try {
      const result = await askKnowledge(
        {
          requestId: id,
          question: text,
          retry: Boolean(retry),
          mode: reqMode,
          scope: reqScope,
          ...(reqConvId ? { conversationId: reqConvId } : {}),
        },
        (part) => {
          if (turn === generation.current && !denied.current.has(id)) setIncoming((previous) => [...previous, part]);
        },
        controller.signal,
      );
      if (turn !== generation.current) return;
      if (!denied.current.has(id)) setAttempt(result);
      if (reqConvId) {
        typed.current = false;
        setQuestion('');
        await Promise.all([loadConversationDetail(reqConvId, false), refreshConversationsList()]);
      } else {
        refreshRead((value) => value + 1);
      }
    } catch (err) {
      if (turn === generation.current && !denied.current.has(id)) {
        if (err instanceof ApiError && err.message) setProgressError(err.message);
        else setProgressError(interruptedStreamMessage);
      }
    } finally {
      if (turn === generation.current) {
        localOperation.current = '';
        connection.current = null;
        setBusy('');
        setWaiting(false);
      }
    }
  };

  const finishExternalQuestion = (id: number) => {
    consumedQuestion.current = id;
    onExternalQuestionHandled?.(id);
  };

  useEffect(() => {
    if (!externalQuestion || consumedQuestion.current === externalQuestion.id) return;
    const { id, question: incomingQuestion, autoSubmit } = externalQuestion;
    if (!active) {
      if (prefilledQuestion.current === id) finishExternalQuestion(id);
      return;
    }
    let current = true;
    queueMicrotask(() => {
      if (!current || consumedQuestion.current === id) return;
      if (prefilledQuestion.current !== id) {
        prefilledQuestion.current = id;
        typed.current = true;
        setQuestion(incomingQuestion);
      }
      if (autoSubmit) {
        if (availabilityLoading) return;
        if (!modelDisabled) {
          if (inFlight || localOperation.current) return;
          void ask(incomingQuestion);
        }
      }
      finishExternalQuestion(id);
    });
    return () => {
      current = false;
    };
  }, [active, ask, availabilityLoading, externalQuestion, finishExternalQuestion, inFlight, modelDisabled]);

  useEffect(() => {
    if (!active || !externalAnswer || consumedAnswer.current === externalAnswer.id) return;
    consumedAnswer.current = externalAnswer.id;
    showHistory(externalAnswer.answerId);
    onExternalAnswerHandled?.(externalAnswer.id);
  }, [active, externalAnswer, onExternalAnswerHandled]);

  const openPreview = (whole: boolean) => {
    if (!answer || readOnly || inFlight) return;
    setError('');
    const legacySections = legacySectionsOnly(answer.sections);
    let text = answerText(legacySections);
    if (!whole) {
      const selected = window.getSelection();
      if (
        !selected?.rangeCount ||
        !prose.current?.contains(selected.anchorNode) ||
        !prose.current.contains(selected.focusNode) ||
        !selected.toString().trim()
      ) {
        setError('请先在本次回答正文中选择需要保存的文字。');
        return;
      }
      const fragment = document.createElement('div');
      fragment.append(selected.getRangeAt(0).cloneContents());
      fragment.querySelectorAll('[data-answer-citations]').forEach((node) => node.remove());
      text = fragment.textContent ?? '';
      if (!text.trim()) {
        setError('请选择回答正文，引用按钮不作为保存文字。');
        return;
      }
    }
    const selected = answerSelection(legacySections, text);
    setPreview({
      title: '问答整理：' + answer.question.slice(0, 60),
      conclusion: selected.sections
        .filter((s) => s.kind === 'fact' || s.kind === 'conflict')
        .map((s) => s.text)
        .join('\n'),
      inferences: selected.sections
        .filter((s) => s.kind === 'inference' || s.kind === 'advice')
        .map((s) => s.text)
        .join('\n'),
      tags: [],
      selectedText: text,
      selectedSectionIds: selected.sectionIds,
      citationIds: selected.citationIds,
    });
    setSaveKey(crypto.randomUUID());
    setNotice('');
  };

  const edit = (patch: Partial<QuestionPreview>) => {
    setPreview((current) => (current ? { ...current, ...patch } : null));
    setSaveKey(crypto.randomUUID());
  };

  const save = async () => {
    if (!answer || !preview || readOnly || inFlight || localOperation.current) return;
    const turn = ++generation.current;
    localOperation.current = 'save';
    remember(answer.id);
    setBusy('save');
    setError('');
    refreshRead((value) => value + 1);
    try {
      const result = await saveKnowledgeAnswer(answer.id, { key: saveKey, resultRevision: answer.revision, preview });
      if (turn !== generation.current) return;
      setAttempt(result.answer);
      setNotice(
        result.status === 'no_change'
          ? '没有实质新增：' + result.reason
          : result.status === 'existing_draft'
            ? '此回答已有维护草稿，请打开对应草稿继续处理。'
            : '维护草稿已生成，正式知识尚未改变。',
      );
      setPreview(null);
    } catch (e) {
      if (turn !== generation.current) return;
      if (
        e instanceof ApiError &&
        (e.status === 403 || ['MEETING_SOURCE_RESTRICTED', 'KNOWLEDGE_SOURCE_MISSING'].includes(e.code))
      )
        hideRestricted(answer.id);
      setError(e instanceof Error ? e.message : '草稿生成失败，编辑预览已保留，可明确重试。');
    } finally {
      if (turn === generation.current) {
        localOperation.current = '';
        setBusy('');
        refreshRead((value) => value + 1);
      }
    }
  };

  const openCitation = async (targetAnswer: ScopedKnowledgeAnswer, id: string, trigger?: HTMLElement) => {
    if (!active) return;
    cancelCitation();
    const turn = citationGeneration.current;
    const controller = new AbortController();
    citationConnection.current = controller;
    const live = () => turn === citationGeneration.current && !controller.signal.aborted;
    setError('');
    try {
      const ref = await answerCitation(targetAnswer.id, id, controller.signal);
      if (!live()) return;
      if (!trigger && ref.kind !== 'raw') return;
      if (trigger && inspectSource({ kind: ref.kind, id: ref.recordId, quote: ref.quote, start: ref.start }, trigger))
        return;
      if (ref.kind === 'wiki')
        onOpenWiki(
          ref.recordId,
          ref.reviewRevision === undefined ? undefined : { ...ref, revision: ref.reviewRevision },
        );
      else
        onOpenRaw(ref.recordId, {
          rawId: ref.recordId,
          start: ref.start,
          end: ref.end,
          quote: ref.quote,
          bodySha256: ref.bodySha256,
          ...(ref.pageNumber !== undefined ? { pageNumber: ref.pageNumber } : {}),
        });
    } catch (e) {
      if (!live()) return;
      if (citationUnavailable(e)) {
        hideRestricted(targetAnswer.id);
        refreshList((value) => value + 1);
      }
      setError(e instanceof Error ? e.message : '引用当前不可访问，请重新核验。');
    } finally {
      if (live()) citationConnection.current = null;
    }
  };

  const refreshCitationReview = async (id: string, citationId: string) => {
    const turn = generation.current;
    const current = await knowledgeAnswer(id).catch(() => null);
    if (turn !== generation.current) return;
    if (!current) hideRestricted(id);
    else if (selectedHistoryId === id) setHistoryAnswer(current);
    else if (attempt?.id === id) setAttempt(current);
    else if (fallback?.id === id) setFallback(usable(current));
    if (!current) setError('这份回答的依据已不存在或当前无法访问。');
    else if (
      !(current.citations as DisplayAnswerCitation[]).find((citation) => citation.id === citationId)?.reviewRevision
    )
      setError('这条引用的依据已变化，请重新提问核验。');
  };

  // Scope mutation helpers
  const setScopePreset = (preset: 'all' | 'custom') => {
    if (preset === 'all') {
      setScope({ preset: 'all' });
      setScopeExpanded(false);
    } else {
      setScope((prev) => ({ ...prev, preset: 'custom' }));
      setScopeExpanded(true);
    }
  };

  const toggleScopeArray = <K extends 'scopeTypes' | 'categories' | 'rawIds' | 'wikiIds'>(
    key: K,
    value: NonNullable<KnowledgeScopeFilter[K]>[number],
  ) => {
    setScope((prev) => {
      const currentList = (prev[key] ?? []) as string[];
      const nextList = currentList.includes(value)
        ? currentList.filter((item) => item !== value)
        : [...currentList, value];
      const next: KnowledgeScopeFilter = { ...prev, preset: 'custom' };
      if (nextList.length > 0) Object.assign(next, { [key]: nextList });
      else delete next[key];
      return next;
    });
  };

  const addEntityRef = (rawValue?: string) => {
    const value = (rawValue ?? entityDraft).trim();
    if (!value) return;
    setScope((prev) => {
      const existing = prev.entityRefs ?? [];
      if (existing.includes(value)) return { ...prev, preset: 'custom' };
      return { ...prev, preset: 'custom', entityRefs: [...existing, value] };
    });
    setEntityDraft('');
  };

  const removeEntityRef = (value: string) => {
    setScope((prev) => {
      const nextList = (prev.entityRefs ?? []).filter((item) => item !== value);
      const next: KnowledgeScopeFilter = { ...prev, preset: 'custom' };
      if (nextList.length > 0) next.entityRefs = nextList;
      else delete next.entityRefs;
      return next;
    });
  };

  const renderScopePills = (targetScope?: KnowledgeScopeFilter, interactive = false) => {
    if (!targetScope || targetScope.preset !== 'custom') {
      return <span className="wk05-pill wk05-pill-scope">范围：全库</span>;
    }
    const pills: React.ReactNode[] = [];
    for (const type of targetScope.scopeTypes ?? []) {
      pills.push(
        <span key={'st-' + type} className="wk05-pill wk05-pill-scope">
          {SCOPE_TYPE_LABELS[type] ?? type}
          {interactive && (
            <button
              type="button"
              className="wk05-pill-remove"
              aria-label={'移除范围类型 ' + (SCOPE_TYPE_LABELS[type] ?? type)}
              onClick={() => toggleScopeArray('scopeTypes', type)}
            >
              ×
            </button>
          )}
        </span>,
      );
    }
    for (const entity of targetScope.entityRefs ?? []) {
      pills.push(
        <span key={'en-' + entity} className="wk05-pill wk05-pill-scope">
          {entity}
          {interactive && (
            <button
              type="button"
              className="wk05-pill-remove"
              aria-label={'移除对象 ' + entity}
              onClick={() => removeEntityRef(entity)}
            >
              ×
            </button>
          )}
        </span>,
      );
    }
    for (const category of targetScope.categories ?? []) {
      const label = availableCategories.find((item) => item.id === category)?.label ?? category;
      pills.push(
        <span key={'cat-' + category} className="wk05-pill wk05-pill-scope">
          主题：{label}
          {interactive && (
            <button
              type="button"
              className="wk05-pill-remove"
              aria-label={'移除主题 ' + label}
              onClick={() => toggleScopeArray('categories', category)}
            >
              ×
            </button>
          )}
        </span>,
      );
    }
    if (targetScope.rawIds?.length) {
      pills.push(
        <span key="raw-count" className="wk05-pill wk05-pill-scope">
          指定资料 {targetScope.rawIds.length} 份
        </span>,
      );
    }
    if (targetScope.wikiIds?.length) {
      pills.push(
        <span key="wiki-count" className="wk05-pill wk05-pill-scope">
          指定 Wiki {targetScope.wikiIds.length} 页
        </span>,
      );
    }
    return pills.length > 0 ? pills : <span className="wk05-pill wk05-pill-scope">限定范围（未选条件）</span>;
  };

  const renderAnswerBody = (
    targetAnswer: ScopedKnowledgeAnswer,
    options: {
      isLegacyReadOnly: boolean;
      inThread: boolean;
      citationDomPrefix: string;
      proseRef?: React.RefObject<HTMLDivElement | null>;
    },
  ) => {
    const blocks = partitionSections(targetAnswer.sections);
    const externalCitations = targetAnswer.externalCitations ?? [];
    const extTrace = targetAnswer.externalSearchTrace;
    const filteredTurnsCount = targetAnswer.historyContextSummary?.filteredTurnIds.length ?? 0;
    const targetLatest = targetAnswer.saves[targetAnswer.saves.length - 1];

    const citationLinks = (ids: string[]) =>
      ids.length > 0 && (
        <span className="answer-inline-citations" data-answer-citations="true">
          {ids.map((id) => {
            const index = targetAnswer.citations.findIndex((c) => c.id === id);
            return index >= 0 ? (
              <a
                key={id}
                onClick={(event) => {
                  event.preventDefault();
                  setExpandedCitation(targetAnswer.id + '/' + id);
                  const target = document.getElementById(options.citationDomPrefix + index);
                  target?.scrollIntoView({ behavior: isMotionDisabled() ? 'auto' : 'smooth', block: 'nearest' });
                  target?.focus({ preventScroll: true });
                }}
                href={'#' + options.citationDomPrefix + index}
                aria-label={'查看引用依据 ' + (index + 1)}
              >
                [{index + 1}]
              </a>
            ) : null;
          })}
        </span>
      );

    const externalInlineLinks = (ids?: string[]) =>
      ids && ids.length > 0 && externalCitations.length > 0 ? (
        <span className="wk05-external-inline-links" data-answer-citations="true">
          {ids.map((id) => {
            const idx = externalCitations.findIndex((c) => c.id === id);
            if (idx < 0) return null;
            const ext = externalCitations[idx];
            return isSafeHttpUrl(ext.url) ? (
              <a
                key={id}
                href={ext.url}
                target="_blank"
                rel="noopener noreferrer"
                title={ext.title}
                aria-label={'查看外部公开来源 ' + (idx + 1)}
              >
                [外{idx + 1}]
              </a>
            ) : (
              <span key={id} className="wk05-layer-badge wk05-badge-external">
                [外{idx + 1}]
              </span>
            );
          })}
        </span>
      ) : null;

    return (
      <>
        <section className="answer-result" aria-label={options.inThread ? '轮次回答' : '回答'}>
          <header className="answer-toolbar">
            <div className="wk05-active-pills">
              <h3>
                {options.inThread
                  ? '回答'
                  : selectedHistoryId && historyAnswer
                    ? '历史问答 · 只读'
                    : options.isLegacyReadOnly
                      ? '最近成功答案'
                      : '回答'}
              </h3>
              {targetAnswer.mode && <span className="wk05-pill wk05-pill-mode">{MODE_LABELS[targetAnswer.mode]}</span>}
              {targetAnswer.scope && renderScopePills(targetAnswer.scope, false)}
            </div>
            <div className="heading-actions">
              {canSaveKnowledge(targetAnswer) && (
                <button
                  type="button"
                  className="primary-button"
                  disabled={inFlight}
                  onClick={() => setSaveDrawerAnswer(targetAnswer)}
                >
                  保存为知识
                </button>
              )}
              {!options.inThread && (
                <>
                  <button
                    className="secondary-button answer-save-all"
                    disabled={
                      inFlight ||
                      options.isLegacyReadOnly ||
                      !targetAnswer.citations.length ||
                      targetAnswer.status === 'insufficient'
                    }
                    onClick={() => openPreview(true)}
                  >
                    保存全部预览
                  </button>
                  <button
                    className="secondary-button"
                    disabled={
                      inFlight ||
                      options.isLegacyReadOnly ||
                      !targetAnswer.citations.length ||
                      targetAnswer.status === 'insufficient'
                    }
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => openPreview(false)}
                  >
                    保存选段预览
                  </button>
                </>
              )}
              {targetAnswer.draftId && (
                <button
                  className="primary-button"
                  disabled={inFlight || options.isLegacyReadOnly}
                  onClick={() => onOpenDraft(targetAnswer.draftId!)}
                >
                  查看对应草稿
                </button>
              )}
            </div>
          </header>

          {filteredTurnsCount > 0 && (
            <p className="wk05-history-filter-note" role="status">
              范围缩小后已自动过滤 {filteredTurnsCount} 轮不匹配的历史上下文，避免跨范围泄露。
            </p>
          )}

          {targetAnswer.kbZeroHit && (
            <p className="wk05-zero-hit-banner" role="status">
              当前选定范围内未检索到直接匹配的内部资料；下方仅展示通用补充或待核验建议，不代表公司或客户内部事实。
            </p>
          )}

          <div ref={options.proseRef} className="knowledge-answer-prose answer-prose" tabIndex={0}>
            {blocks.map((block, blockIndex) => {
              if (block.type === 'supplement') {
                return (
                  <div
                    key={'sup-' + blockIndex}
                    className="wk05-section-supplement"
                    data-answer-section={block.section.id}
                    data-answer-kind="model_supplement"
                  >
                    <div className="wk05-section-supplement-header" data-answer-citations="true">
                      <span className="wk05-layer-badge wk05-badge-supplement">模型通用补充（非内部事实）</span>
                    </div>
                    <p className="answer-paragraph">
                      {block.section.text}
                      {citationLinks(block.section.citationIds)}
                      {externalInlineLinks(block.section.externalCitationIds)}
                    </p>
                  </div>
                );
              }
              const groups = parseWikiAnswer(block.sections);
              return groups.map((group, index) => (
                <div
                  key={'int-' + blockIndex + '-' + index}
                  className={
                    'answer-group answer-group-' + group.layout + (group.layout === 'fact' ? ' wk05-section-fact' : '')
                  }
                >
                  {group.layout === 'fact' && (
                    <h4 data-answer-citations="true">
                      <span aria-hidden="true">📄</span> 来源事实{' '}
                      <span className="wk05-layer-badge wk05-badge-fact">内部资料事实</span>
                    </h4>
                  )}
                  {group.kind === 'advice' && groups[index - 1]?.kind !== 'advice' && (
                    <div className="answer-advice-heading" data-answer-citations="true">
                      <h4>
                        <span aria-hidden="true">💡</span> 延伸经营建议
                      </h4>
                      {!!group.publicCitationIds?.length && (
                        <span className="answer-public-citations">
                          公共依据{citationLinks(group.publicCitationIds)}
                        </span>
                      )}
                    </div>
                  )}
                  {group.layout === 'prose' && <h4 data-answer-citations="true">{proseLabels[group.kind]}</h4>}
                  <div className={group.layout === 'advice-card' ? 'answer-advice-grid' : undefined}>
                    {group.paragraphs.map(({ sectionId, before, text, advice, citationIds }, paragraphIndex) => (
                      <Fragment key={paragraphIndex}>
                        <span hidden>{before}</span>
                        {advice ? (
                          <article className="answer-advice-card" data-answer-section={sectionId}>
                            <header>
                              <span className="answer-advice-index" data-answer-citations="true">
                                {advice.index.padStart(2, '0')}
                              </span>
                              <h5>
                                <span hidden>{advice.lead}</span>
                                {advice.title}
                                <span hidden>{advice.colon}</span>
                              </h5>
                              {citationLinks(citationIds)}
                            </header>
                            <p>
                              <span className="answer-advice-label" data-answer-citations="true">
                                场景含义
                              </span>
                              <span>{advice.meaning}</span>
                            </p>
                            {advice.action && (
                              <p>
                                <span className="answer-advice-label" data-answer-citations="true">
                                  营销动作
                                </span>
                                <span>{advice.action}</span>
                              </p>
                            )}
                          </article>
                        ) : (
                          <p className="answer-paragraph" data-answer-section={sectionId}>
                            {text}
                            {citationLinks(citationIds)}
                          </p>
                        )}
                      </Fragment>
                    ))}
                  </div>
                </div>
              ));
            })}
          </div>

          {targetLatest?.status === 'committed' && (
            <p>
              已正式更新的知识页：
              {targetLatest.wikiIds?.map((id) => (
                <button key={id} className="text-button" onClick={() => onOpenWiki(id)}>
                  打开知识页
                </button>
              ))}
            </p>
          )}
        </section>

        {extTrace && (
          <details className="wk05-search-trace" open={extTrace.status !== 'completed'}>
            <summary>
              <span>公开检索轨迹</span>
              <span
                className={
                  'wk05-layer-badge ' +
                  (extTrace.status === 'completed'
                    ? 'wk05-badge-external'
                    : extTrace.status === 'failed'
                      ? 'wk05-badge-danger'
                      : 'wk05-badge-warning')
                }
              >
                {TRACE_STATUS_LABELS[extTrace.status]}
              </span>
            </summary>
            <div className="wk05-search-trace-body">
              <div className="wk05-trace-meta">
                <span>脱敏搜索词：{extTrace.sanitizedQuery || '（无）'}</span>
                <span>检索时间：{extTrace.retrievedAt}</span>
              </div>
              {extTrace.disclosure && (
                <p className="wk05-trace-disclosure" role="status">
                  {extTrace.disclosure}
                </p>
              )}
              {extTrace.sources.length > 0 && (
                <ul className="wk05-trace-sources">
                  {extTrace.sources.map((src, idx) => (
                    <li key={src.title + '-' + idx}>
                      <span
                        className={
                          'wk05-layer-badge ' + (src.status === 'completed' ? 'wk05-badge-fact' : 'wk05-badge-danger')
                        }
                      >
                        {src.status === 'completed' ? '已读取' : '失败'}
                      </span>
                      {src.status === 'completed' && isSafeHttpUrl(src.url) ? (
                        <a href={src.url} target="_blank" rel="noopener noreferrer">
                          {src.title || src.url}
                        </a>
                      ) : (
                        <span>{src.title || '未授权或不可用来源'}</span>
                      )}
                      {src.error && <span className="wk05-pill">{src.error}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </details>
        )}

        {externalCitations.length > 0 && (
          <section className="wk05-external-citations" aria-label="外部公开来源">
            <h4>
              <span className="wk05-layer-badge wk05-badge-external">外部公开来源</span>
              <span>共 {externalCitations.length} 条（与内部知识库依据隔离展示）</span>
            </h4>
            <ol className="wk05-external-citation-list">
              {externalCitations.map((ext, idx) => (
                <li key={ext.id}>
                  <div className="wk05-ext-citation-head">
                    <span className="answer-citation-number">[外{idx + 1}]</span>
                    <span className="wk05-pill">{ext.domain}</span>
                    {isSafeHttpUrl(ext.url) ? (
                      <a href={ext.url} target="_blank" rel="noopener noreferrer">
                        {ext.title}
                      </a>
                    ) : (
                      <span>{ext.title}</span>
                    )}
                    <span className="field-help">{ext.retrievedAt}</span>
                  </div>
                  {ext.snippet && <p className="wk05-ext-citation-snippet">{ext.snippet}</p>}
                </li>
              ))}
            </ol>
          </section>
        )}

        <section className="answer-evidence" aria-label="引用依据">
          <h3>引用依据</h3>
          {targetAnswer.citations.length ? (
            <ol className="answer-citations">
              {(targetAnswer.citations as DisplayAnswerCitation[]).map((c, index) => (
                <li key={c.id} id={options.citationDomPrefix + index} tabIndex={-1}>
                  <div className="answer-citation-heading">
                    <span className="answer-citation-number">[{index + 1}]</span>
                    <span className={'answer-source-tag answer-source-' + c.kind}>
                      {c.media
                        ? `来源图片 ${c.media.imageIndex}`
                        : c.kind === 'raw'
                          ? c.pageNumber !== undefined
                            ? `PDF · 第 ${c.pageNumber} 页`
                            : 'Raw 原文'
                          : 'Wiki 知识页'}
                    </span>
                    {c.freshness && <WikiFreshnessBadge freshness={c.freshness} />}
                    {c.media ? (
                      <a
                        className="text-button"
                        href={mediaEvidenceHref(c.recordId, c.media)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {c.title} · 图片解析 [{c.start}, {c.end})
                      </a>
                    ) : (
                      <button
                        type="button"
                        className="text-button"
                        onClick={(event) => void openCitation(targetAnswer, c.id, event.currentTarget)}
                      >
                        {c.title}
                        {c.revision
                          ? ' · v' + c.revision
                          : c.pageNumber !== undefined
                            ? ` · 第 ${c.pageNumber} 页 · 原文[${c.start}, ${c.end})`
                            : ` · 原文[${c.start}, ${c.end})`}
                      </button>
                    )}
                  </div>
                  {(c.quote || (c.kind === 'raw' && !c.media)) && (
                    <div className="answer-citation-actions">
                      {c.quote && (
                        <button
                          type="button"
                          className="text-button"
                          aria-expanded={expandedCitation === targetAnswer.id + '/' + c.id}
                          onClick={() =>
                            setExpandedCitation(
                              expandedCitation === targetAnswer.id + '/' + c.id ? '' : targetAnswer.id + '/' + c.id,
                            )
                          }
                        >
                          逐字引文
                        </button>
                      )}
                      {c.kind === 'raw' && !c.media && (
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => void openCitation(targetAnswer, c.id)}
                        >
                          打开原文
                        </button>
                      )}
                    </div>
                  )}
                  {c.quote && (
                    <SmoothCollapse open={expandedCitation === targetAnswer.id + '/' + c.id}>
                      <blockquote>{c.quote}</blockquote>
                    </SmoothCollapse>
                  )}
                  {c.kind === 'wiki' &&
                    c.freshness &&
                    c.reviewRevision !== undefined &&
                    !options.isLegacyReadOnly &&
                    onReviewed && (
                      <WikiReviewActions
                        id={c.recordId}
                        revision={c.reviewRevision}
                        cycleDays={c.freshness.cycleDays}
                        onConfirm={(revision) => confirmWikiAnswerCitation(targetAnswer.id, c.id, revision)}
                        onUpdated={onReviewed}
                        onOutdated={() => refreshCitationReview(targetAnswer.id, c.id)}
                      />
                    )}
                </li>
              ))}
            </ol>
          ) : (
            <p>本次没有可引用的资料。</p>
          )}
          <p className="answer-verification">
            <span aria-hidden="true">ℹ️</span>
            引用身份、版本和原句对应关系经程序核对；回答是否被原文语义支持，仍需你核验。
          </p>
        </section>
      </>
    );
  };

  const latest = answer?.saves[answer.saves.length - 1];
  const trace = selectedHistoryId
    ? historyAnswer
    : (attempt ?? (retryCandidate?.status === 'failed' ? retryCandidate : null));
  const completed = !inFlight && trace?.status === 'completed';
  const traceOpen = !!trace && openTrace === trace.id;
  const saveStatus =
    latest?.status === 'committed'
      ? '正式知识已更新'
      : answer?.draftId
        ? '维护草稿已生成'
        : latest?.status === 'no_change'
          ? '没有实质新增'
          : '';
  const submitDisabled = inFlight || !question.trim() || !!modelDisabled;
  const status =
    busy === 'save' || attempt?.stage === 'saving_draft'
      ? stages.saving_draft
      : inFlight
        ? attempt?.status === 'running' && attempt.stage
          ? stages[attempt.stage]
          : '正在检索候选知识页并读取必要原文，正在生成回答…'
        : trace?.status === 'failed'
          ? retryAttempt
            ? trace.error?.code === 'ANSWER_INTERRUPTED'
              ? '服务中断，可明确重试'
              : '回答失败，可明确重试'
            : trace.error?.message || '回答失败'
          : trace?.status === 'partial'
            ? '部分回答，仍有依据缺口'
            : trace?.status === 'insufficient'
              ? '依据不足'
              : completed
                ? '回答完成'
                : '';

  const currentModeInfo = MODE_OPTIONS.find((item) => item.value === mode) ?? MODE_OPTIONS[1];
  const showSidebar = conversationsSupported;

  return (
    <section className="panel wiki-question" aria-label="向知识库提问" aria-busy={inFlight}>
      <div className="panel-heading">
        <div>
          <h2>向知识库提问</h2>
          <p>可直接基于已导入的 Raw 原文与 Wiki 知识页提问。回答可选择整理成草稿，正式写入仍需审核。</p>
        </div>
      </div>

      <div className="wiki-question-body">
        <div className={'wk05-qa-shell' + (showSidebar ? '' : ' wk05-no-sidebar')}>
          {showSidebar && (
            <KnowledgeConversationSidebar
              conversations={conversations}
              activeConversationId={activeConversationId}
              loading={conversationsLoading}
              busy={conversationBusy || inFlight}
              openMobile={mobileSidebarOpen}
              onToggleMobile={() => setMobileSidebarOpen((open) => !open)}
              onNewConversation={() => void handleNewConversation()}
              onSelectConversation={handleSelectConversation}
              onRenameConversation={handleRenameConversation}
              onDeleteConversation={handleDeleteConversation}
              modeLabels={MODE_LABELS}
            />
          )}

          <div className="wk05-qa-main">
            {/* Three-mode selector & scope filter bar */}
            <div className="wk05-controls-bar" aria-label="问答模式与范围">
              <div className="wk05-control-row">
                <span className="wk05-control-label">问答模式</span>
                <div className="wk05-mode-group" role="radiogroup" aria-label="问答模式">
                  {MODE_OPTIONS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={mode === option.value}
                      className="wk05-mode-btn"
                      onClick={() => setMode(option.value)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
              <p className="wk05-mode-desc">{currentModeInfo.description}</p>

              <div className="wk05-control-row" aria-label="检索范围">
                <span className="wk05-control-label">检索范围</span>
                <div className="wk05-scope-toggle">
                  <button
                    type="button"
                    aria-pressed={scope.preset !== 'custom'}
                    className="wk05-scope-btn"
                    onClick={() => setScopePreset('all')}
                  >
                    全库
                  </button>
                  <button
                    type="button"
                    aria-pressed={scope.preset === 'custom'}
                    className="wk05-scope-btn"
                    onClick={() => setScopePreset('custom')}
                  >
                    限定范围
                  </button>
                </div>
                <div className="wk05-active-pills">{renderScopePills(scope, true)}</div>
              </div>

              {scopeExpanded && (
                <div className="wk05-scope-panel" aria-label="自定义检索范围">
                  <div className="wk05-scope-section">
                    <span className="wk05-scope-section-title">归属范围</span>
                    <div className="wk05-chip-group">
                      {SCOPE_TYPE_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          className="wk05-chip"
                          aria-pressed={Boolean(scope.scopeTypes?.includes(opt.value))}
                          onClick={() => toggleScopeArray('scopeTypes', opt.value)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="wk05-scope-section">
                    <span className="wk05-scope-section-title">客户 / 项目对象</span>
                    <div className="wk05-entity-input-row">
                      <input
                        aria-label="添加客户或项目对象"
                        value={entityDraft}
                        placeholder="输入如：客户 A，按回车或点击添加"
                        onChange={(event) => setEntityDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                            event.preventDefault();
                            addEntityRef();
                          }
                        }}
                      />
                      <button type="button" className="secondary-button" onClick={() => addEntityRef()}>
                        添加
                      </button>
                    </div>
                  </div>

                  <div className="wk05-scope-section">
                    <span className="wk05-scope-section-title">业务主题</span>
                    <div className="wk05-chip-group">
                      {availableCategories.map((cat) => (
                        <button
                          key={cat.id}
                          type="button"
                          className="wk05-chip"
                          aria-pressed={Boolean(scope.categories?.includes(cat.id))}
                          onClick={() => toggleScopeArray('categories', cat.id)}
                        >
                          {cat.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {availableRaws.some((raw) => raw.origin === undefined) && (
                    <div className="wk05-scope-section">
                      <span className="wk05-scope-section-title">限定原始资料（Raw）</span>
                      <div className="wk05-doc-checklist">
                        {availableRaws
                          .filter((raw) => raw.origin === undefined)
                          .map((raw) => (
                            <label key={raw.id} className="wk05-doc-check">
                              <input
                                type="checkbox"
                                checked={Boolean(scope.rawIds?.includes(raw.id))}
                                onChange={() => toggleScopeArray('rawIds', raw.id)}
                              />
                              <span>{raw.title}</span>
                            </label>
                          ))}
                      </div>
                    </div>
                  )}

                  {availableWikis.length > 0 && (
                    <div className="wk05-scope-section">
                      <span className="wk05-scope-section-title">限定知识页（Wiki）</span>
                      <div className="wk05-doc-checklist">
                        {availableWikis.map((wiki) => (
                          <label key={wiki.id} className="wk05-doc-check">
                            <input
                              type="checkbox"
                              checked={Boolean(scope.wikiIds?.includes(wiki.id))}
                              onChange={() => toggleScopeArray('wikiIds', wiki.id)}
                            />
                            <span>{wiki.title}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}

                  <div>
                    <button type="button" className="text-button" onClick={() => setScopePreset('all')}>
                      重置为全库
                    </button>
                  </div>
                </div>
              )}
            </div>

            {conversationError && (
              <div className="form-error" role="alert">
                {conversationError}
              </div>
            )}

            {/* Multi-turn conversation thread */}
            {isConversationMode && conversationDetail && (
              <div className="wk05-thread" aria-label="多轮对话记录">
                <div className="wk05-control-row" style={{ justifyContent: 'space-between' }}>
                  <strong>{conversationDetail.conversation.title}</strong>
                  <span className="wk05-pill">{conversationDetail.conversation.turns.length} 轮</span>
                </div>
                {conversationDetail.conversation.turns.length === 0 && !inFlight && (
                  <p className="field-help">已开启新对话，请在下方输入首个问题。</p>
                )}
                {conversationDetail.conversation.turns.map((turn, turnIndex) => {
                  const unavailableReason = conversationDetail.unavailableTurns[turn.turnId];
                  const hydrated = conversationDetail.answers[turn.answerId];
                  if (unavailableReason || !hydrated) {
                    return (
                      <article key={turn.turnId} className="wk05-unavailable-turn" role="status">
                        <span>第 {turnIndex + 1} 轮 · 该轮次关联的原始来源已不可用或受限，内容已隐藏。</span>
                      </article>
                    );
                  }
                  return (
                    <article
                      key={turn.turnId}
                      className="wk05-turn-card"
                      aria-label={'第 ' + (turnIndex + 1) + ' 轮对话'}
                    >
                      <div className="wk05-turn-header">
                        <p className="wk05-turn-question">{hydrated.question}</p>
                        <div className="wk05-active-pills">
                          <span className="wk05-pill wk05-pill-mode">{MODE_LABELS[turn.mode]}</span>
                          {renderScopePills(turn.scopeSnapshot, false)}
                        </div>
                      </div>
                      {renderAnswerBody(hydrated, {
                        isLegacyReadOnly: false,
                        inThread: true,
                        citationDomPrefix: `answer-turn-${turnIndex}-citation-`,
                      })}
                    </article>
                  );
                })}
              </div>
            )}

            <form
              className="wiki-question-prompt"
              onSubmit={(e) => {
                e.preventDefault();
                if (!submitDisabled) void ask();
              }}
            >
              <textarea
                aria-label="知识库问题"
                rows={3}
                maxLength={8000}
                value={question}
                onChange={(e) => {
                  if (externalQuestion?.autoSubmit && consumedQuestion.current !== externalQuestion.id) {
                    finishExternalQuestion(externalQuestion.id);
                  }
                  typed.current = true;
                  setQuestion(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    if (!e.repeat && !submitDisabled) e.currentTarget.form?.requestSubmit();
                  }
                }}
                placeholder={
                  isConversationMode
                    ? '继续追问，或先调整上方模式与检索范围…'
                    : '例如：已导入资料中的核心口径、金额或关键结论是什么？'
                }
              />
              <div className="wiki-question-prompt-action">
                <button
                  type="submit"
                  className="primary-button"
                  aria-keyshortcuts="Control+Enter Meta+Enter"
                  disabled={submitDisabled}
                >
                  {busy === 'ask' && <span className="answer-spinner" aria-hidden="true" />}
                  {busy === 'ask' ? '提问中' : '提问'}
                </button>
              </div>
            </form>

            {modelDisabled && (
              <p className="field-help" role="status">
                原文已建立本地检索索引，可进行关键词查找；配置问答模型后可生成综合回答。{modelDisabled}
                {!availabilityLoading && '模型恢复可用后，可以手动提交上方问题。'}
              </p>
            )}

            {!isConversationMode && !inFlight && !answer && !error && !progressError && summaries.length === 0 && (
              <p className="field-help">尚未有问答记录。无需先有 Wiki，已导入并完成本地索引的 Raw 原文即可直接提问。</p>
            )}

            {!isConversationMode && summaries.length > 0 && (
              <details>
                <summary>最近问答记录</summary>
                <ul>
                  {summaries.map((row) => (
                    <li key={row.id}>
                      <button
                        type="button"
                        className="text-button"
                        aria-pressed={selectedHistoryId === row.id}
                        onClick={() => {
                          if (selectedHistoryId !== row.id) showHistory(row.id);
                        }}
                      >
                        {row.question}
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            )}

            {selectedHistoryId && (
              <button className="text-button" onClick={() => showHistory('')}>
                {inFlight ? '回到当前进行中的问答' : '回到当前问答'}
              </button>
            )}

            {historyError && <p role="alert">{historyError}</p>}

            {status && (
              <div className="answer-status-bar">
                <div className="answer-status-summary" role="status">
                  {busy === 'ask' && <span className="answer-spinner" aria-hidden="true" />}
                  {completed && (
                    <span className="answer-status-check" aria-hidden="true">
                      ✓
                    </span>
                  )}
                  <BlurSwap swapKey={status}>
                    <strong>{status}</strong>
                  </BlurSwap>
                  {!inFlight && trace && <span className="answer-status-badge">模型调用 {trace.attempts} 次</span>}
                  {completed && trace && (
                    <span className="answer-status-badge">
                      底层 Raw {supportingRawCount(trace)} 份 · 人工知识页 {trace.manualWikiIds.length} 个
                      <span
                        className="answer-status-help"
                        tabIndex={0}
                        aria-label="同一Raw的多个页面不计为独立多源"
                        title="同一Raw的多个页面不计为独立多源"
                      >
                        ?
                      </span>
                    </span>
                  )}
                  {completed && saveStatus && <span className="answer-status-badge">{saveStatus}</span>}
                </div>
                {!inFlight && trace && (
                  <button
                    type="button"
                    className="text-button answer-trace-toggle"
                    aria-expanded={traceOpen}
                    aria-controls={traceOpen ? 'answer-reading-trace' : undefined}
                    onClick={() => setOpenTrace(traceOpen ? '' : trace.id)}
                  >
                    本次实际读取与依据范围{' '}
                    <span>
                      （候选 Wiki {trace.candidateWikiIds.length} 页 · 实读 Wiki {trace.readWiki.length} 页 · 实读 Raw{' '}
                      {trace.readRaw.length} 段）
                    </span>{' '}
                    <span aria-hidden="true">{traceOpen ? '▴' : '▾'}</span>
                  </button>
                )}
              </div>
            )}

            <SmoothCollapse open={!inFlight && traceOpen}>
              {trace && (
                <div id="answer-reading-trace" className="answer-reading-trace">
                  <p>
                    实引 Wiki {trace.usedWikiIds.length} 页 · 实引 Raw {trace.usedRawIds.length} 份
                  </p>
                  <p>
                    实际支持底层 Raw {supportingRawCount(trace)} 份 · 本次鉴权读取根 Raw {authorizedRawCount(trace)} 份
                    · 人工知识页 {trace.manualWikiIds.length} 个
                  </p>
                  {trace.readWiki.length > 0 && (
                    <div>
                      <h4>已读 Wiki</h4>
                      <ul>
                        {trace.readWiki.map((p) => (
                          <li key={p.id}>
                            {p.title} · v{p.revision}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {trace.readRaw.length > 0 && (
                    <div>
                      <h4>已读 Raw 原文</h4>
                      <ul>
                        {trace.readRaw.map((r, index) => {
                          const firstImage = r.images?.[0];
                          const key = firstImage
                            ? `${r.rawId}-img-${firstImage.mediaId}-${firstImage.start}-${firstImage.end}-${index}`
                            : `${r.rawId}-${r.start}-${r.end}-${r.pageNumber ?? 'body'}-${index}`;
                          return (
                            <li key={key}>
                              {r.title}
                              {r.pageNumber !== undefined ? ` · 第 ${r.pageNumber} 页` : ''}
                              {firstImage
                                ? ` · 来源图片 ${firstImage.imageIndex} [${firstImage.start}, ${firstImage.end})，${firstImage.quote.length}字符`
                                : ` · 原文片段[${r.start}, ${r.end})，${r.quote.length}字符`}
                              ；必要性：{r.reason}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </SmoothCollapse>

            {retryAttempt && (
              <div>
                <button
                  className="secondary-button"
                  disabled={inFlight || (isConversationMode && conversationBusy) || !!modelDisabled}
                  title={modelDisabled}
                  onClick={() => void ask(retryAttempt.question, retryAttempt)}
                >
                  明确重试本次问题
                </button>
              </div>
            )}

            {(error || progressError) && (
              <div className="form-error" role="alert">
                {error || progressError}
              </div>
            )}

            {notice && (
              <p className="notice-success" role="status">
                {notice}
              </p>
            )}

            {busy === 'ask' && incoming.length > 0 && (
              <section aria-label="正在生成的回答">
                <h3>回答草稿 · 引用核对中</h3>
                {incoming.map((text, i) => (
                  <p key={i}>{text}</p>
                ))}
              </section>
            )}

            {!isConversationMode && answer && (
              <BlurSwap block swapKey={answer.id}>
                {renderAnswerBody(answer, {
                  isLegacyReadOnly: readOnly,
                  inThread: false,
                  citationDomPrefix: 'answer-citation-',
                  proseRef: prose,
                })}
              </BlurSwap>
            )}

            {!isConversationMode && preview && answer && !readOnly && (
              <section className="answer-save-preview" aria-label="问答保存预览">
                <h3>保存预览</h3>
                <p>只有明确生成草稿才保存本次整理；不会创建Raw或问答Source。</p>
                <details>
                  <summary>实际选择的回答原文</summary>
                  <pre className="knowledge-answer-prose">{preview.selectedText}</pre>
                </details>
                <label className="field">
                  建议主题
                  <input
                    value={preview.title}
                    maxLength={300}
                    disabled={inFlight}
                    onChange={(e) => edit({ title: e.target.value })}
                  />
                </label>
                <label className="field">
                  结论 / 整理
                  <textarea
                    aria-label="保存结论"
                    rows={5}
                    maxLength={12000}
                    value={preview.conclusion}
                    disabled={inFlight}
                    onChange={(e) => edit({ conclusion: e.target.value })}
                  />
                </label>
                <label className="field">
                  推断 / 建议（保持待核标签）
                  <textarea
                    aria-label="保存推断"
                    rows={3}
                    maxLength={12000}
                    value={preview.inferences}
                    disabled={inFlight}
                    onChange={(e) => edit({ inferences: e.target.value })}
                  />
                </label>
                <label className="field">
                  标签（逗号分隔）
                  <input
                    value={preview.tags.join('，')}
                    disabled={inFlight}
                    onChange={(e) =>
                      edit({
                        tags: e.target.value
                          .split(/[，,、]/u)
                          .map((s) => s.trim())
                          .filter(Boolean),
                      })
                    }
                  />
                </label>
                <label className="field">
                  建议目标
                  <select
                    aria-label="保存建议目标"
                    disabled={inFlight}
                    value={preview.targetWikiId ?? ''}
                    onChange={(e) =>
                      edit({
                        targetWikiId: e.target.value || undefined,
                        ...(e.target.value
                          ? { title: answer.readWiki.find((p) => p.id === e.target.value)!.title }
                          : {}),
                      })
                    }
                  >
                    <option value="">由维护提议判断新建或更新</option>
                    {answer.readWiki.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title} · 重新读取后判断
                      </option>
                    ))}
                  </select>
                </label>
                <p>
                  保留依据：
                  {preview.citationIds.map((id) => answer.citations.find((c) => c.id === id)?.title).join('、')}
                </p>
                <div className="heading-actions">
                  <button className="secondary-button" disabled={inFlight} onClick={() => setPreview(null)}>
                    取消预览
                  </button>
                  <button
                    className="primary-button"
                    disabled={inFlight || !preview.title.trim() || !!modelDisabled}
                    title={modelDisabled}
                    onClick={() => void save()}
                  >
                    生成维护草稿
                  </button>
                </div>
              </section>
            )}
          </div>
        </div>
      </div>

      <SaveAnswerDrawer
        open={Boolean(saveDrawerAnswer)}
        answer={saveDrawerAnswer}
        availableWikis={availableWikis}
        availableCategories={availableCategories}
        onClose={() => setSaveDrawerAnswer(null)}
        onOpenWiki={(wikiId) => onOpenWiki(wikiId)}
        onSaved={() => {
          onChanged?.();
          if (activeConversationId) {
            void loadConversationDetail(activeConversationId, false);
          } else {
            refreshRead((value) => value + 1);
          }
        }}
      />
    </section>
  );
}
