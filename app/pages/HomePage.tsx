import { AnimatedNumber } from '../motion';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon';
import { NewsHome } from './NewsHome';
import type { WikiSummary } from '../api';
import { startVisibilityPolling } from '../hooks/visibilityPolling';
import { WeeklyPlanHomeCard } from '../components/home/WeeklyPlanHomeCard';
import type { HomeAction } from '../../services/home/actions';
import { getHomeAction, getHomeRecent, getHomeToday } from '../api/home';
import {
  getWikiAutoPolicy,
  listDeferredWikiMaintenance,
  listRecentWikiMaintenance,
  rollbackWikiMaintenance,
  type AutoWikiMode,
  type WikiAutoPolicyView,
  type WikiMaintenanceOutcome,
  type WikiMaintenanceStatus,
} from '../api/wiki';
import { pruneRecentTargets, readRecentTargets } from './home/recentTargets';
import { HomeCalendarSection } from './home/HomeCalendarSection';
import { defaultHomeFilters, type HomeFilterState } from './home/homeFilters';
import { HomeSpaceSection } from './home/HomeSpaceSection';
import {
  countTodayCategories,
  matchesTodayCategory,
  shanghaiDateKey,
  todayCategories,
  todayRows,
  todaySources,
  type RecentKind,
  type RecentTarget,
  type TodayCategory,
  type TodayResponse,
  type TodaySource,
} from '../../services/home/today-model';
import type { Dispatch, SetStateAction } from 'react';
import type {
  AutomationStatus,
  CandidateFilter,
  CandidateList,
  KnowledgeHealth,
  RawListItem,
  Stats,
  WeeklyReviewTarget,
} from '../api';
import {
  ApiError,
  api,
  automationCandidates,
  automationKnowledgeHealth,
  automationStatus,
  automationTime,
  dateText,
  sourceLabels,
} from '../api';
import '../home.css';

const PeriodReview = lazy(() =>
  import('../components/PeriodReview').then(({ PeriodReview }) => ({ default: PeriodReview })),
);

const autoWikiModeLabels: Record<AutoWikiMode, string> = {
  auto_wiki: '全自动维护 Wiki',
  note_only: '仅索引与自动笔记',
  local_only: '仅本地归档',
};
const autoWikiActionLabels: Record<WikiMaintenanceOutcome['action'], string> = {
  create: '新建主题',
  update: '增量融合',
  link: '补充来源',
  noop: '无需变更',
  deferred: '已暂缓',
};
const autoWikiStatusMeta: Record<
  WikiMaintenanceStatus,
  { label: string; tone: 'idle' | 'local' | 'pending' | 'partial' | 'ready' | 'failed' | 'empty' }
> = {
  idle: { label: '未开始', tone: 'idle' },
  disabled_mode: { label: '未开启自动维护', tone: 'local' },
  queued: { label: '维护中', tone: 'pending' },
  running: { label: '维护中', tone: 'pending' },
  ready: { label: '已自动维护', tone: 'ready' },
  partial: { label: '部分维护 · 含暂缓项', tone: 'partial' },
  deferred: { label: '已暂缓', tone: 'empty' },
  failed: { label: '维护失败', tone: 'failed' },
  rolled_back: { label: '已撤回', tone: 'local' },
};
const autoWikiDeferredReasons: Record<string, string> = {
  human_content_protected: '人工内容受保护',
  anchor_corrupt: '锚点异常',
  dependency_deferred: '依赖项暂缓',
  review_required: '归属或口径待核',
  scope_or_definition_uncertain: '归属或口径待核',
  insufficient_evidence: '证据不足',
};
const autoWikiDeferredLabel = (reason?: string) => (reason ? (autoWikiDeferredReasons[reason] ?? reason) : '暂缓处理');
const isAutoWikiPolicyView = (value: unknown): value is WikiAutoPolicyView =>
  Boolean(
    value &&
    typeof value === 'object' &&
    'policy' in value &&
    'writeToken' in value &&
    typeof (value as WikiAutoPolicyView).writeToken === 'string' &&
    (value as WikiAutoPolicyView).policy &&
    typeof (value as WikiAutoPolicyView).policy.mode === 'string',
  );
const isOutcomeList = (value: unknown): value is { items: WikiMaintenanceOutcome[] } =>
  Boolean(value && typeof value === 'object' && Array.isArray((value as { items?: unknown }).items));
const formatAutoWikiRollbackConflict = (problem: unknown): string | null => {
  if (!(problem instanceof ApiError) || problem.code !== 'ROLLBACK_CONFLICT') return null;
  const pages = (problem.details as { pages?: unknown } | undefined)?.pages;
  const titles = Array.isArray(pages)
    ? pages
        .map((page) =>
          page && typeof page === 'object' && typeof (page as { title?: unknown }).title === 'string'
            ? (page as { title: string }).title
            : '',
        )
        .filter(Boolean)
    : [];
  return titles.length > 0
    ? `无法撤回：以下页面已被人工修改，已保护人工内容未被覆盖：${titles.join('、')}。`
    : problem.message || '无法撤回：目标页面已被人工修改，已保护人工内容未被覆盖。';
};

const actionKinds = { 'raw-task': '整理任务', draft: '待审草稿', workflow: '更新与综合', audit: 'Audit' };
const actionStatuses = {
  running: '整理中',
  failed: '整理失败',
  recovery: '待恢复',
  review: '待审核',
  partial: '部分已入库',
  'commit-recovery': '提交待恢复',
  deferred: '稍后处理',
};

const sourceLabelsToday = {
  actions: '行动事项',
  'weekly-plan': '周计划',
  'work-items': '到期跟进',
  reminders: '提醒',
  verifications: '假设验证',
};
const categories: Record<TodayCategory, string> = {
  all: '全部',
  urgent: '逾期与阻塞',
  due_today: '今日到期',
  draft: '待审草稿',
  verification: '假设验证',
  follow_up: '工作事项',
};
const recentLabels: Record<RecentKind, string> = {
  raw: 'Raw',
  wiki: 'Wiki',
  work: '工作事项',
  blueprint: '产品构想',
  meeting: '会议',
  'weekly-plan': '周计划',
  prompt: 'Prompt',
};
export { defaultHomeFilters, type HomeFilterState } from './home/homeFilters';

export function HomePage({
  onQuickCapture,
  onOpenAutomation,
  onOpenSettings,
  onOpenReminders,
  onOpenPipeline,
  onOpenNews,
  stats,
  items,
  onOpenRaw,
  onOpenWiki,
  onOpenPrompt,
  onImport,
  onAskWiki,
  onCreateWiki,
  onCreatePrompt,
  onGeneratePrompt,
  onLint,
  onOpenInspection,
  initialWeekKey,
  reviewRequest,
  filters,
  onFilterChange,
  onOpenBlueprint,
  onOpenMeeting,
  onOpenReviewReference,
  onGenerateFromRaw,
  onOpenAction,
  onCreateMeeting,
  actionsRevision,
  onOpenWorkItem,
  workItemsRevision,
  onOpenWeeklyPlan,
  onOpenSpace,
}: {
  onQuickCapture?: () => void;
  onOpenAutomation?: () => void;
  onOpenSettings?: () => void;
  onOpenReminders?: () => void;
  onOpenPipeline?: (filter: CandidateFilter) => void;
  onOpenNews?: () => void;
  stats: Stats;
  items: RawListItem[];
  onOpenRaw: (id?: string) => void;
  onOpenWiki: (id?: string) => void;
  onOpenPrompt: (id?: string) => void;
  onImport: () => void;
  onAskWiki?: () => void;
  onCreateWiki: () => void;
  onCreatePrompt: () => void;
  onGeneratePrompt: () => void;
  onLint: () => void;
  onOpenInspection?: (id: string) => void;
  initialWeekKey?: string;
  reviewRequest?: number;
  filters?: HomeFilterState;
  onFilterChange?: Dispatch<SetStateAction<HomeFilterState>>;
  onOpenBlueprint?: (id: string, section?: 'verification') => void;
  onOpenMeeting?: (id: string) => void;
  onOpenReviewReference?: (target: WeeklyReviewTarget) => void;
  onOpenWorkflow?: (id: string) => void;
  onGenerateFromRaw?: () => void;
  onOpenAction?: (item: HomeAction) => void;
  onCreateMeeting?: () => void;
  actionsRevision?: number;
  onOpenWorkItem?: (id: string) => void;
  workItemsRevision?: number;
  onOpenWeeklyPlan?: (weekKey?: string) => void;
  onOpenSpace?: (id: string) => void;
}) {
  const [recentWiki, setRecentWiki] = useState<WikiSummary[] | null>(null);
  const [wikiError, setWikiError] = useState('');
  const [localFilters, setLocalFilters] = useState(defaultHomeFilters);
  const { deferred, category, pipelineReview, activity } = filters ?? localFilters;
  const updateFilters = (patch: Partial<HomeFilterState>) =>
    (onFilterChange ?? setLocalFilters)((previous) => ({ ...previous, ...patch }));
  const [automation, setAutomation] = useState<AutomationStatus | null>(null);
  const [automationError, setAutomationError] = useState(false);
  const [knowledgeHealth, setKnowledgeHealth] = useState<KnowledgeHealth | null>(null);
  const [pipeline, setPipeline] = useState<CandidateList>();
  const [pipelineError, setPipelineError] = useState(false);
  const showPipeline = Boolean(onOpenPipeline);
  useEffect(() => {
    if (!showPipeline) return;
    return startVisibilityPolling(async (signal) => {
      try {
        const result = await automationCandidates(undefined, signal);
        if (!signal.aborted) {
          setPipeline(result);
          setPipelineError(false);
        }
      } catch {
        if (!signal.aborted) setPipelineError(true);
      }
    }, 4000);
  }, [showPipeline]);
  const showAutomation = Boolean(onOpenAutomation);
  const showAutoWiki = Boolean(onOpenAutomation || onOpenSettings);
  const [autoPolicy, setAutoPolicy] = useState<WikiAutoPolicyView | null>(null);
  const [recentAutoWiki, setRecentAutoWiki] = useState<WikiMaintenanceOutcome[]>([]);
  const [deferredAutoWiki, setDeferredAutoWiki] = useState<WikiMaintenanceOutcome[]>([]);
  const [autoWikiLoaded, setAutoWikiLoaded] = useState(false);
  const [autoWikiLoading, setAutoWikiLoading] = useState(false);
  const [autoWikiBusyId, setAutoWikiBusyId] = useState<string | null>(null);
  const [autoWikiNotice, setAutoWikiNotice] = useState('');
  const [autoWikiError, setAutoWikiError] = useState('');
  const autoWikiController = useRef<AbortController | null>(null);
  const autoWikiGeneration = useRef(0);
  const autoWikiWriteGeneration = useRef(0);
  const loadAutoWiki = async (clearNotice = false) => {
    if (!showAutoWiki) return;
    autoWikiController.current?.abort();
    const controller = new AbortController();
    autoWikiController.current = controller;
    const generation = ++autoWikiGeneration.current;
    setAutoWikiLoading(true);
    if (clearNotice) {
      setAutoWikiNotice('');
      setAutoWikiError('');
    }
    try {
      const [recentRes, deferredRes, policyRes] = await Promise.allSettled([
        listRecentWikiMaintenance(10, controller.signal),
        listDeferredWikiMaintenance(controller.signal),
        getWikiAutoPolicy(controller.signal),
      ]);
      if (controller.signal.aborted || generation !== autoWikiGeneration.current) return;
      let nonMissingError = '';
      if (recentRes.status === 'fulfilled') {
        setRecentAutoWiki(isOutcomeList(recentRes.value) ? recentRes.value.items : []);
      } else if (!(recentRes.reason instanceof ApiError && recentRes.reason.status === 404)) {
        nonMissingError = recentRes.reason instanceof Error ? recentRes.reason.message : '最近自动维护记录读取失败。';
      }
      if (deferredRes.status === 'fulfilled') {
        setDeferredAutoWiki(isOutcomeList(deferredRes.value) ? deferredRes.value.items : []);
      } else if (!(deferredRes.reason instanceof ApiError && deferredRes.reason.status === 404) && !nonMissingError) {
        nonMissingError = deferredRes.reason instanceof Error ? deferredRes.reason.message : '暂缓异常读取失败。';
      }
      if (policyRes.status === 'fulfilled') {
        setAutoPolicy(isAutoWikiPolicyView(policyRes.value) ? policyRes.value : null);
      } else {
        setAutoPolicy(null);
      }
      if (clearNotice || nonMissingError) setAutoWikiError(nonMissingError);
      setAutoWikiLoaded(true);
    } finally {
      if (!controller.signal.aborted && generation === autoWikiGeneration.current) setAutoWikiLoading(false);
    }
  };
  const handleAutoWikiRollback = async (item: WikiMaintenanceOutcome) => {
    if (autoWikiBusyId) return;
    const generation = ++autoWikiWriteGeneration.current;
    setAutoWikiBusyId(item.operationId);
    setAutoWikiNotice('');
    setAutoWikiError('');
    try {
      let token = autoPolicy?.writeToken ?? '';
      if (!token) {
        const latest = await getWikiAutoPolicy();
        if (generation !== autoWikiWriteGeneration.current) return;
        if (isAutoWikiPolicyView(latest)) {
          token = latest.writeToken;
          setAutoPolicy(latest);
        }
      }
      await rollbackWikiMaintenance(item.operationId, token);
      if (generation !== autoWikiWriteGeneration.current) return;
      setAutoWikiNotice(`已撤回「${item.rawTitle}」的本次自动写入。`);
      await loadAutoWiki(false);
    } catch (problem) {
      if (generation !== autoWikiWriteGeneration.current) return;
      const conflictMessage = formatAutoWikiRollbackConflict(problem);
      if (conflictMessage) {
        setAutoWikiError(conflictMessage);
        await loadAutoWiki(false);
      } else if (
        problem instanceof ApiError &&
        (problem.code === 'WIKI_AUTO_TOKEN_INVALID' || problem.status === 403)
      ) {
        setAutoWikiError('安全令牌已过期，已自动刷新，请重新点击撤回。');
        await loadAutoWiki(false);
      } else {
        setAutoWikiError(problem instanceof Error ? problem.message : '撤回本次自动写入失败，请稍后重试。');
      }
    } finally {
      if (generation === autoWikiWriteGeneration.current) setAutoWikiBusyId(null);
    }
  };
  useEffect(() => {
    if (!showAutoWiki) return;
    void loadAutoWiki(true);
    return () => {
      autoWikiGeneration.current++;
      autoWikiWriteGeneration.current++;
      autoWikiController.current?.abort();
    };
  }, [showAutoWiki]);
  useEffect(() => {
    if (!showAutomation) return;
    const controller = new AbortController();
    void automationStatus(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setAutomation(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setAutomationError(true);
      });
    void automationKnowledgeHealth(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setKnowledgeHealth(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setKnowledgeHealth(null);
      });
    return () => controller.abort();
  }, [showAutomation]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    api<{ items: WikiSummary[] }>('/api/wiki?summary=true&limit=4', { signal })
      .then(({ items }) => {
        if (!signal.aborted) setRecentWiki(items);
      })
      .catch(() => {
        if (!signal.aborted) setWikiError('最近知识读取失败，请稍后重试。');
      });
    return () => controller.abort();
  }, []);
  const [reviewOpen, setReviewOpen] = useState(Boolean(initialWeekKey));
  const [reviewTarget, setReviewTarget] = useState({ weekKey: initialWeekKey, request: reviewRequest });
  useEffect(() => {
    if (!initialWeekKey) return;
    setReviewTarget({ weekKey: initialWeekKey, request: reviewRequest });
    setReviewOpen(true);
  }, [initialWeekKey, reviewRequest]);
  const [today, setToday] = useState<TodayResponse | null>(null);
  const [todayError, setTodayError] = useState('');
  const [todayAccessDenied, setTodayAccessDenied] = useState(false);
  const [plannerRefresh, setPlannerRefresh] = useState(0);
  const [weeklyCardVersion, setWeeklyCardVersion] = useState(0);
  const [actionError, setActionError] = useState('');
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(null);
  const [retrying, setRetrying] = useState<TodaySource[]>([]);
  const requests = useRef<AbortController | null>(null);
  const recentRequest = useRef<AbortController | null>(null);
  const actionGeneration = useRef(0);
  const [recent, setRecent] = useState<Array<RecentTarget & { accessedAt: number }>>([]);
  const [recentStatus, setRecentStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const loadRecent = useCallback(() => {
    recentRequest.current?.abort();
    setRecent([]);
    const pointers = readRecentTargets();
    if (!pointers.length) {
      setRecentStatus('idle');
      return;
    }
    const controller = new AbortController();
    recentRequest.current = controller;
    setRecentStatus('loading');
    void getHomeRecent(pointers, controller.signal)
      .then(({ items }) => {
        if (controller.signal.aborted) return;
        pruneRecentTargets(pointers, items);
        setRecent(
          pointers
            .flatMap((pointer) => {
              const target = items.find(({ kind, id }) => kind === pointer.kind && id === pointer.id);
              return target ? [{ ...target, accessedAt: pointer.accessedAt }] : [];
            })
            .slice(0, 6),
        );
        setRecentStatus('idle');
      })
      .catch(() => {
        if (!controller.signal.aborted) setRecentStatus('error');
      });
  }, []);
  const denyTodayAccess = useCallback(() => {
    requests.current?.abort();
    recentRequest.current?.abort();
    actionGeneration.current++;
    setTodayAccessDenied(true);
    setToday(null);
    setRetrying([]);
    setRecent([]);
    setRecentStatus('error');
    setTodayError('今日工作清单的访问权限已失效，请刷新。');
  }, []);
  const loadToday = useCallback(
    async (refreshRecent = true, refreshPlanner = true) => {
      requests.current?.abort();
      const controller = new AbortController();
      requests.current = controller;
      actionGeneration.current++;
      setToday(null);
      setTodayError('');
      if (refreshPlanner) {
        setTodayAccessDenied(false);
        setPlannerRefresh((version) => version + 1);
      }
      setRetrying([]);
      setActionError('');
      if (refreshRecent) void loadRecent();
      try {
        const result = await getHomeToday(undefined, controller.signal);
        if (controller.signal.aborted) return;
        setToday(result);
        setLastRefreshedAt(new Date().valueOf());
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && (error.status === 403 || error.status === 401)) denyTodayAccess();
        else setTodayError('行动事项读取失败，请刷新。');
      }
    },
    [denyTodayAccess, loadRecent],
  );
  const reloadAfterWeeklyChange = useCallback(() => {
    setWeeklyCardVersion((version) => version + 1);
    void loadToday(false, false);
  }, [loadToday]);
  const retrySource = async (source: TodaySource) => {
    const controller = requests.current;
    if (!today || !controller) return;
    setRetrying((previous) => [...previous, source]);
    try {
      const result = await getHomeToday(source, controller.signal);
      if (controller.signal.aborted) return;
      if (today.dateKey !== result.dateKey || today.currentWeek !== result.currentWeek) {
        await loadToday();
        return;
      }
      const status = result.sources[source];
      if (!status) throw Error('清单来源响应无效。');
      setToday((previous) => {
        if (!previous) return previous;
        const buckets = { ...previous.buckets, [source]: status.status === 'ok' ? result.buckets[source] : undefined };
        // Ancillary reminders may still describe targets removed from the retried authoritative source.
        if (source === 'weekly-plan' || source === 'work-items') {
          const latest = new Set(buckets[source]?.map(({ id }) => id));
          const removed = new Set(previous.buckets[source]?.filter(({ id }) => !latest.has(id)).map(({ id }) => id));
          buckets.reminders = buckets.reminders?.filter((reminder) =>
            source === 'weekly-plan'
              ? reminder.kind !== 'weekly_task' || !removed.has(reminder.task.id)
              : reminder.kind !== 'work_item' || !removed.has(reminder.item.id),
          );
        }
        return { ...previous, sources: { ...previous.sources, [source]: status }, buckets };
      });
      if (status.status === 'ok') setLastRefreshedAt(new Date().valueOf());
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && (error.status === 403 || error.status === 401)) {
        denyTodayAccess();
        return;
      }
      setToday(
        (previous) =>
          previous && {
            ...previous,
            sources: { ...previous.sources, [source]: { status: 'error', message: '读取失败，请重试。' } },
          },
      );
    } finally {
      if (!controller.signal.aborted) setRetrying((previous) => previous.filter((key) => key !== source));
    }
  };
  const pipelineDrafts = pipeline?.items
    .flatMap((row) => (row.draftPending && row.execution?.draftId ? [row.execution.draftId] : []))
    .sort()
    .join(',');
  const previousPipeline = useRef(pipelineDrafts);
  useEffect(() => {
    void loadToday(true, false);
    let date = shanghaiDateKey();
    const checkDate = () => {
      const current = shanghaiDateKey();
      if (current !== date) {
        date = current;
        void loadToday();
      }
    };
    const resume = () => {
      if (document.visibilityState !== 'visible') return;
      date = shanghaiDateKey();
      void loadToday();
    };
    const focus = () => {
      if (date !== shanghaiDateKey()) checkDate();
      else setPlannerRefresh((version) => version + 1);
    };
    const timer = setInterval(checkDate, 30_000);
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', resume);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', focus);
      document.removeEventListener('visibilitychange', resume);
      requests.current?.abort();
      recentRequest.current?.abort();
      actionGeneration.current++;
    };
  }, [actionsRevision, workItemsRevision, loadToday]);
  useEffect(() => {
    const previous = previousPipeline.current;
    previousPipeline.current = pipelineDrafts;
    if (previous !== undefined && previous !== pipelineDrafts) void loadToday(false);
  }, [pipelineDrafts, loadToday]);
  const openAction = async (item: HomeAction) => {
    const current = ++actionGeneration.current;
    setActionError('');
    try {
      const target = await getHomeAction(item);
      if (current === actionGeneration.current) onOpenAction?.(target);
    } catch (error) {
      if (current !== actionGeneration.current) return;
      if (error instanceof ApiError && [401, 403, 410].includes(error.status)) void loadToday();
      setActionError(error instanceof Error ? error.message : '事项读取失败，请刷新。');
    }
  };
  const recentOpeners = {
    raw: onOpenRaw,
    wiki: onOpenWiki,
    work: onOpenWorkItem,
    blueprint: onOpenBlueprint,
    meeting: onOpenMeeting,
    'weekly-plan': onOpenWeeklyPlan,
    prompt: onOpenPrompt,
  };
  const dueWork = today?.sources['work-items']?.status === 'ok' ? today.buckets['work-items'] : undefined;
  const dueWeek = today?.sources['weekly-plan']?.status === 'ok' ? today.buckets['weekly-plan'] : undefined;
  const workDates = new Map(dueWork?.map(({ id, followUpOn }) => [id, followUpOn]));
  const taskWeeks = new Map(dueWeek?.map(({ id, scheduledWeek }) => [id, scheduledWeek]));
  const reminders =
    today?.sources.reminders?.status === 'ok'
      ? today.buckets.reminders?.filter((reminder) => {
          if (reminder.kind === 'weekly_task') return taskWeeks.get(reminder.task.id) === reminder.task.scheduledWeek;
          if (reminder.reason === 'due_follow_up')
            return workDates.has(reminder.item.id) && workDates.get(reminder.item.id) === reminder.item.followUpOn;
          return true;
        })
      : undefined;
  const rows = today
    ? todayRows({
        ...today,
        buckets: { ...today.buckets, 'work-items': dueWork, 'weekly-plan': dueWeek, reminders },
      })
    : [];
  const pendingRows = rows.filter((row) => row.kind !== 'action' || row.action.status !== 'deferred');
  const deferredRows = rows.filter((row) => row.kind === 'action' && row.action.status === 'deferred');
  const todaysDrafts = new Set(pipelineDrafts?.split(','));
  const pipelineRows = pendingRows.filter(
    (row) => row.kind === 'action' && row.action.kind === 'draft' && todaysDrafts.has(row.id),
  );
  const pipelineDraftCount = pipelineRows.length;
  const counts = countTodayCategories(pendingRows);
  const currentRows = pipelineReview ? pipelineRows : pendingRows.filter((row) => matchesTodayCategory(row, category));
  const childrenErrors = Object.entries(today?.buckets.actions?.sources ?? {}).filter(
    ([, state]) => state.status === 'error',
  );
  const sourceErrors = todaySources.filter(
    (key) =>
      today?.sources[key]?.status === 'error' ||
      (today && today.dateKey && !today.sources[key]) ||
      (key === 'actions' && childrenErrors.length),
  );
  const lintAdded = knowledgeHealth?.lint?.addedCount ?? 0;
  const activeInspection = knowledgeHealth?.inspection;
  const inspectionToReview =
    onOpenInspection && activeInspection && activeInspection.pendingCount > 0 ? activeInspection : null;
  const renderAction = (item: HomeAction) => {
    const label = item.status
      ? actionStatuses[item.status]
      : item.kind === 'draft'
        ? '待审核'
        : item.kind === 'audit'
          ? '待纠错'
          : '待处理';
    const badge =
      item.priority === 0
        ? 'action-warning'
        : item.kind === 'draft' && item.status !== 'deferred'
          ? 'action-review'
          : 'action-neutral';
    return (
      <article
        className="home-action-row"
        data-status={item.status?.includes('recovery') ? 'blocked' : item.status}
        data-tone={
          item.status === 'failed'
            ? 'danger'
            : item.status?.includes('recovery')
              ? 'warning'
              : label === '待审核'
                ? 'accent'
                : 'neutral'
        }
        key={`${item.kind}:${item.id}`}
        aria-label={item.title}
      >
        <div>
          <b title={item.title}>{item.title}</b>
          <p>
            {actionKinds[item.kind]} · {dateText(item.updatedAt)}
          </p>
          {item.problem && (
            <p className={item.status === 'failed' ? 'home-a-problem form-error' : 'home-a-problem'}>{item.problem}</p>
          )}
          <small>{item.result}</small>
        </div>
        <span className={`action-badge ${badge}`}>{label}</span>
        <button className="secondary-button" onClick={() => void openAction(item)}>
          {item.action}
        </button>
      </article>
    );
  };
  const renderRow = (row: ReturnType<typeof todayRows>[number]) => {
    if (row.kind === 'action') return renderAction(row.action);
    const due = row.tier === 0 ? '已逾期' : row.dueToday ? '今日到期' : '';
    const control =
      row.kind === 'weekly_task'
        ? {
            label: '周计划任务',
            button: '查看周计划',
            open: onOpenWeeklyPlan && (() => onOpenWeeklyPlan(row.task.scheduledWeek)),
            detail: (row.dueToday ? '本周到期 · ' : '') + row.task.scheduledWeek,
          }
        : row.kind === 'work_item'
          ? {
              label: row.item.followUpOn && row.item.followUpOn <= (today?.dateKey ?? '') ? '到期跟进' : '工作事项',
              button: '查看事项',
              open: onOpenWorkItem && (() => onOpenWorkItem(row.id)),
              detail: [
                due && row.item.followUpOn,
                row.reasons.includes('stale_item') && '久未推进',
                row.reasons.includes('new_raw_ready') && '新资料待分析',
              ]
                .filter(Boolean)
                .join(' · '),
            }
          : {
              label: '假设验证',
              button: row.verification.readyToBackfill ? '去回填' : '去验证',
              open: row.verification.readyToBackfill
                ? onOpenBlueprint && (() => onOpenBlueprint(row.verification.blueprintId, 'verification'))
                : onOpenWorkItem && (() => onOpenWorkItem(row.verification.workItemId)),
              detail: '',
            };
    return (
      <article
        className="home-action-row"
        aria-label={row.title}
        key={row.key}
        data-status={row.tier === 0 ? 'blocked' : undefined}
        data-tone={row.tier === 0 ? 'warning' : 'neutral'}
      >
        <div>
          <b title={row.title}>{row.title}</b>
          <p>
            {control.label}
            {control.detail && ' · ' + control.detail}
          </p>
          {'unread' in row && row.unread && <small className="action-badge action-review">未读提醒</small>}
        </div>
        {due && (
          <span className={row.tier === 0 ? 'action-badge action-warning' : 'action-badge action-neutral'}>{due}</span>
        )}
        {control.open && (
          <button className="secondary-button" onClick={control.open}>
            {control.button}
          </button>
        )}
      </article>
    );
  };
  const cards = [
    { label: 'Raw 原始资料', value: stats.rawCount, detail: '持续积累的来源材料', action: onOpenRaw },
    { label: 'Wiki 知识', value: stats.wikiCount, detail: '当前知识页面', action: onOpenWiki },
    { label: '本周新增', value: stats.thisWeekNewCount, detail: 'Raw 与 Wiki 新建 · 周一开始', action: undefined },
    {
      label: '待审核',
      value: counts.draft,
      detail: 'AI 知识草稿等待你审核',
      action: () => {
        updateFilters({ deferred: false, pipelineReview: false, category: 'draft' });
        document.getElementById('home-actions')?.scrollIntoView?.();
      },
    },
    {
      label: 'Open Audit',
      value: pendingRows.filter((row) => row.kind === 'action' && row.action.kind === 'audit').length,
      detail: '尚未处理的知识纠错',
      action: () => {
        updateFilters({ deferred: false, pipelineReview: false, category: 'all' });
        document.getElementById('home-actions')?.scrollIntoView?.();
      },
    },
    { label: 'Prompt', value: stats.promptCount, detail: 'Library 中的有效模板', action: () => onOpenPrompt() },
  ];
  return (
    <div className="page home-page">
      <HomeCalendarSection
        today={today}
        todayError={todayError}
        lastRefreshedAt={lastRefreshedAt}
        sourceErrors={sourceErrors}
        onOpenWorkItem={onOpenWorkItem}
        onOpenWeeklyPlan={onOpenWeeklyPlan}
        onOpenSpace={onOpenSpace}
        afterFocus={onOpenSpace && !todayAccessDenied && <HomeSpaceSection onOpen={onOpenSpace} />}
        refreshKey={plannerRefresh}
        accessDenied={todayAccessDenied}
        onAccessDenied={denyTodayAccess}
        onRefreshAccess={() => void loadToday()}
        onWeeklyChanged={reloadAfterWeeklyChange}
        actions={
          <>
            {onAskWiki && (
              <button type="button" className="secondary-button" onClick={onAskWiki}>
                向 Wiki资料库提问
              </button>
            )}
            {onQuickCapture && (
              <button type="button" className="secondary-button" onClick={onQuickCapture}>
                快速记一条
              </button>
            )}
            <button
              type="button"
              className="secondary-button"
              onClick={() => setReviewOpen(true)}
              disabled={reviewOpen}
            >
              周期回顾
            </button>
          </>
        }
      />
      {reviewOpen && (
        <Suspense
          fallback={
            <p className="loading-note" role="status">
              正在加载周期回顾…
            </p>
          }
        >
          <PeriodReview
            onClose={() => {
              setReviewOpen(false);
              setReviewTarget({ weekKey: undefined, request: undefined });
            }}
            initialWeekKey={reviewTarget.weekKey}
            weekRequest={reviewTarget.request}
            onOpenReference={onOpenReviewReference}
            onOpenWiki={(id) => onOpenWiki(id)}
            onOpenAction={(item) => onOpenAction?.(item)}
          />
        </Suspense>
      )}
      <div className="home-workspace">
        <section className="panel home-actions" id="home-actions">
          <div className="panel-heading">
            <div>
              <h2>今日工作清单</h2>
              <p>
                {pipelineReview
                  ? '今日资讯待审草稿'
                  : today
                    ? `当前显示 ${deferred ? deferredRows.length : currentRows.length} 项`
                    : todayError
                      ? '事项暂不可用'
                      : '正在读取事项…'}
              </p>
            </div>
            <div className="home-a-tabs" role="tablist" aria-label="事项分类">
              {([false, true] as const).map((later) => (
                <button
                  key={String(later)}
                  id={later ? 'home-tab-later' : 'home-tab-pending'}
                  aria-controls={later ? 'home-panel-later' : 'home-panel-pending'}
                  role="tab"
                  aria-selected={deferred === later}
                  onClick={() => updateFilters(later ? { deferred: true, pipelineReview: false } : { deferred: false })}
                >
                  {later ? '稍后处理' : '待处理'}{' '}
                  <span>{today ? (later ? deferredRows.length : currentRows.length) : '—'}</span>
                </button>
              ))}
            </div>
            <button id="home-today-refresh" className="text-button" onClick={() => void loadToday()}>
              刷新
            </button>
          </div>
          {!deferred && !pipelineReview && (
            <div className="home-a-tabs home-categories" aria-label="工作清单筛选">
              {todayCategories.map((key) => (
                <button key={key} aria-pressed={category === key} onClick={() => updateFilters({ category: key })}>
                  {categories[key]} {today ? counts[key] : '—'}
                </button>
              ))}
            </div>
          )}
          {!deferred && (category !== 'all' || pipelineReview) && (
            <button className="text-button" onClick={() => updateFilters({ category: 'all', pipelineReview: false })}>
              显示全部事项
            </button>
          )}
          {(todayError || actionError) && (
            <p className="form-error" role="alert">
              {todayError || actionError}
            </p>
          )}
          {sourceErrors.map((key, index) => {
            const busy = retrying.includes(key);
            return (
              <div
                className="home-source-error form-error"
                id={index === 0 ? 'home-source-errors' : undefined}
                role="alert"
                key={key}
              >
                <div>
                  {key === 'actions' &&
                    childrenErrors.map(([source, state]) => (
                      <p key={source}>
                        {source === 'draft' ? '草稿' : actionKinds[source as keyof typeof actionKinds]}：{state.message}
                      </p>
                    ))}
                  {(key !== 'actions' || !childrenErrors.length || today?.sources.actions?.status === 'error') && (
                    <p>
                      {sourceLabelsToday[key]}：{today?.sources[key]?.message ?? '读取失败，请重试。'}
                    </p>
                  )}
                </div>
                <button
                  className="secondary-button"
                  disabled={busy}
                  onClick={() => void retrySource(key)}
                  aria-label={busy ? sourceLabelsToday[key] + '重试中…' : '重试' + sourceLabelsToday[key]}
                >
                  {busy ? '重试中…' : '重试'}
                </button>
              </div>
            );
          })}
          <div role="tabpanel" id="home-panel-pending" aria-labelledby="home-tab-pending" hidden={deferred}>
            {today && !currentRows.length && !sourceErrors.length && (
              <p className="empty-recent">
                {pipelineReview ? '今日没有待审核的资讯草稿。' : '当前没有需要处理的事项。'}
              </p>
            )}
            <div className="home-action-list">{currentRows.map(renderRow)}</div>
          </div>
          <div role="tabpanel" id="home-panel-later" aria-labelledby="home-tab-later" hidden={!deferred}>
            {today?.buckets.actions?.sources.draft?.status === 'ok' && !deferredRows.length && (
              <p className="empty-recent">暂时没有稍后处理的整理成果。</p>
            )}
            <div className="home-action-list">{deferredRows.map(renderRow)}</div>
          </div>
          {onOpenReminders && (
            <button className="text-button home-reminder-summary" onClick={onOpenReminders}>
              查看全部提醒 ›
            </button>
          )}
        </section>
        <div className="home-workspace-side">
          {onOpenWeeklyPlan && !todayAccessDenied && (
            <WeeklyPlanHomeCard key={weeklyCardVersion} onOpenWeeklyPlan={onOpenWeeklyPlan} />
          )}
          <section className="panel home-recent-targets" aria-labelledby="home-recent-title">
            <h2 id="home-recent-title">继续上次工作</h2>
            {recentStatus === 'loading' ? (
              <p role="status">正在核对最近使用…</p>
            ) : recentStatus === 'error' ? (
              <p role="status">最近使用读取失败，返回首页后可重试。</p>
            ) : recent.length ? (
              <ul>
                {recent.map((target) => (
                  <li key={target.kind + ':' + target.id}>
                    <button className="recent-row" onClick={() => recentOpeners[target.kind]?.(target.id)}>
                      <span className="recent-copy">
                        <b>{target.title}</b>
                        <small>{recentLabels[target.kind]}</small>
                      </span>
                      <time dateTime={new Date(target.accessedAt).toISOString()}>
                        {dateText(new Date(target.accessedAt).toISOString())}
                      </time>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty-recent">打开一条工作记录后，可在这里继续。</p>
            )}
          </section>
        </div>
      </div>
      <div className="home-entry-grid">
        {[
          { title: '导入资料', description: '保存原始资料', icon: 'upload', action: onImport },
          {
            title: '审核草稿',
            description: '查看待审核事项',
            icon: 'file',
            action: () => {
              updateFilters({ deferred: false, pipelineReview: false, category: 'draft' });
              document.getElementById('home-actions')?.scrollIntoView?.();
            },
          },
          { title: '生成 Prompt', description: '打开生成工作台', icon: 'code', action: onGeneratePrompt },
          { title: '新建会议', description: '记录和管理会议', icon: 'calendar', action: onCreateMeeting },
        ].map((entry) => (
          <button className="home-entry" key={entry.title} onClick={entry.action}>
            <span className="entry-icon">
              <Icon name={entry.icon} />
            </span>
            <span>
              <b>{entry.title}</b>
              <small>{entry.description}</small>
            </span>
            <span aria-hidden="true">›</span>
          </button>
        ))}
      </div>
      {(showPipeline || showAutomation) && (
        <div className="panel home-status-banner home-a-banner">
          {onOpenPipeline && (
            <section aria-labelledby="home-pipeline-heading">
              <div className="panel-heading">
                <h2 id="home-pipeline-heading">今日资讯流水线</h2>
                <button className="text-button" onClick={() => onOpenPipeline('all')}>
                  打开收件箱 ›
                </button>
              </div>
              {pipelineError ? (
                <p className="form-error" role="alert">
                  无法读取今日资讯流水线。
                </p>
              ) : pipeline ? (
                <div className="home-pipeline-stages home-a-stages">
                  {(
                    [
                      ['fetched', '已抓取'],
                      ['pending', '待确认'],
                      ['organizing', '整理中'],
                      ['drafts', '待审草稿'],
                      ['failed', '失败'],
                    ] as const
                  ).map(([stage, label]) => {
                    const count = stage === 'drafts' ? pipelineDraftCount : pipeline.counts[stage];
                    return (
                      <button
                        key={stage}
                        className="home-a-stage"
                        data-tone={
                          !count
                            ? 'muted'
                            : stage === 'failed'
                              ? 'danger'
                              : stage === 'pending' || stage === 'drafts'
                                ? 'review'
                                : 'neutral'
                        }
                        aria-label={`${label} ${count} ${stage === 'drafts' ? '份' : '条'}`}
                        onClick={() => {
                          if (stage !== 'drafts') return onOpenPipeline(stage);
                          updateFilters({ deferred: false, pipelineReview: true, category: 'draft' });
                          document.getElementById('home-actions')?.scrollIntoView?.();
                        }}
                      >
                        {label} <strong>{count}</strong>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p role="status">正在读取今日资讯流水线…</p>
              )}
            </section>
          )}
          {onOpenAutomation && (
            <section
              aria-labelledby="home-automation-heading"
              className="home-a-automation"
              data-tone={
                automationError || (automation && (!automation.scheduler.healthy || automation.failuresLast24Hours > 0))
                  ? 'danger'
                  : automation?.paused
                    ? 'warning'
                    : 'neutral'
              }
            >
              <div className="panel-heading">
                <h2 id="home-automation-heading">自动化运行状态</h2>
                <button className="text-button" onClick={onOpenAutomation}>
                  查看自动化 ›
                </button>
              </div>
              {automationError ? (
                <p className="form-error" role="alert">
                  无法读取自动化状态。
                </p>
              ) : automation ? (
                <>
                  <p>
                    <span className="home-a-dot" aria-hidden="true">
                      ●{' '}
                    </span>
                    {automation.scheduler.healthy ? '调度器正常' : '调度器异常'} ·{' '}
                    {automation.paused ? '全局暂停' : '任务可触发'} · 24h 失败 {automation.failuresLast24Hours} 次
                  </p>
                  <small>下次运行：{automationTime(automation.nextRunAt)}（上海）</small>
                </>
              ) : (
                <p role="status">正在读取自动化状态…</p>
              )}
              {(lintAdded > 0 || inspectionToReview) && (
                <div className="home-knowledge-hint">
                  {lintAdded > 0 && (
                    <button className="text-button" onClick={onLint}>
                      结构检查新增 {lintAdded} 项问题
                    </button>
                  )}
                  {inspectionToReview && (
                    <button className="text-button" onClick={() => onOpenInspection?.(inspectionToReview.inspectionId)}>
                      主动检查有 {inspectionToReview.pendingCount} 项待核发现
                    </button>
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      )}
      {onOpenNews && <NewsHome onOpen={onOpenNews} />}
      {showAutoWiki &&
        autoWikiLoaded &&
        (autoPolicy || recentAutoWiki.length > 0 || deferredAutoWiki.length > 0 || autoWikiError) && (
          <section className="panel home-auto-wiki" aria-labelledby="home-auto-wiki-heading">
            <div className="panel-heading">
              <div className="home-auto-wiki-title-group">
                <h2 id="home-auto-wiki-heading">Wiki 自动维护动态</h2>
                {autoPolicy && (
                  <span className={`raw-index-badge ${autoPolicy.policy.mode === 'auto_wiki' ? 'ready' : 'local'}`}>
                    {autoWikiModeLabels[autoPolicy.policy.mode]}
                  </span>
                )}
              </div>
              <div className="home-auto-wiki-head-actions">
                {autoPolicy?.firstEnableRequired && onOpenSettings && (
                  <button type="button" className="secondary-button" onClick={onOpenSettings}>
                    前往设置启用
                  </button>
                )}
                <button
                  type="button"
                  className="text-button"
                  disabled={autoWikiLoading}
                  onClick={() => void loadAutoWiki(true)}
                >
                  {autoWikiLoading ? '刷新中…' : '刷新'}
                </button>
              </div>
            </div>
            {autoPolicy?.firstEnableRequired && (
              <p className="notice-warn home-auto-wiki-banner" role="status">
                尚未完成首次启用确认，合规新资料暂不自动写入正式 Wiki。
                {!onOpenSettings && '请在左侧「设置」中完成确认并切换模式。'}
              </p>
            )}
            {autoWikiNotice && (
              <p className="notice-ok home-auto-wiki-banner" role="status">
                {autoWikiNotice}
              </p>
            )}
            {autoWikiError && (
              <p className="form-error home-auto-wiki-banner" role="alert">
                {autoWikiError}
              </p>
            )}
            {deferredAutoWiki.length > 0 && (
              <div className="home-auto-wiki-deferred" aria-label="暂缓与待处理异常">
                <div className="home-auto-wiki-subhead">
                  <h3>暂缓与待处理异常</h3>
                  <span className="raw-index-badge empty">{deferredAutoWiki.length} 项</span>
                  <small>与历史人工待审草稿分开显示</small>
                </div>
                <ul className="home-auto-wiki-list">
                  {deferredAutoWiki.map((item) => {
                    const statusMeta = autoWikiStatusMeta[item.status] ?? autoWikiStatusMeta.deferred;
                    const deferredActions = item.actions.filter(
                      (change) => change.status === 'deferred' || change.action === 'deferred',
                    );
                    return (
                      <li key={`deferred:${item.operationId}`} className="home-auto-wiki-item is-deferred">
                        <div className="home-auto-wiki-item-head">
                          <button
                            type="button"
                            className="text-button home-auto-wiki-raw-link"
                            onClick={() => onOpenRaw(item.rawId)}
                          >
                            {item.rawTitle}
                          </button>
                          <span className={`raw-index-badge ${statusMeta.tone}`}>{statusMeta.label}</span>
                        </div>
                        <p className="home-auto-wiki-summary">{item.summary}</p>
                        {item.conflictReason && (
                          <p className="form-error home-auto-wiki-reason">{item.conflictReason}</p>
                        )}
                        {deferredActions.length > 0 && (
                          <ul className="raw-wiki-deferred-list">
                            {deferredActions.map((change) => (
                              <li key={change.changeId}>
                                <span className="raw-index-badge empty">
                                  {autoWikiDeferredLabel(change.deferredReason)}
                                </span>
                                {change.suggestion && <span>{change.suggestion}</span>}
                              </li>
                            ))}
                          </ul>
                        )}
                        <div className="home-auto-wiki-actions">
                          <button type="button" className="secondary-button" onClick={() => onOpenRaw(item.rawId)}>
                            查看原始资料
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            <div className="home-auto-wiki-recent" aria-label="最近自动维护动态">
              <div className="home-auto-wiki-subhead">
                <h3>最近自动维护动态</h3>
              </div>
              {recentAutoWiki.length === 0 ? (
                <p className="empty-recent">
                  暂无自动维护记录。合规新资料自动维护后将显示在这里，不混入旧人工待审草稿。
                </p>
              ) : (
                <ul className="home-auto-wiki-list">
                  {recentAutoWiki.map((item) => {
                    const isRolledBack = item.status === 'rolled_back' || Boolean(item.rolledBackAt);
                    const statusMeta = autoWikiStatusMeta[item.status] ?? autoWikiStatusMeta.idle;
                    const actionBadge = isRolledBack ? '已撤回' : autoWikiActionLabels[item.action];
                    const canRollback = item.rollbackAvailable && !isRolledBack;
                    return (
                      <li key={item.operationId} className="home-auto-wiki-item">
                        <div className="home-auto-wiki-item-head">
                          <button
                            type="button"
                            className="text-button home-auto-wiki-raw-link"
                            onClick={() => onOpenRaw(item.rawId)}
                          >
                            {item.rawTitle}
                          </button>
                          <div className="home-auto-wiki-badges">
                            <span
                              className={`raw-index-badge ${isRolledBack ? 'local' : item.action === 'deferred' ? 'empty' : 'ready'}`}
                            >
                              {actionBadge}
                            </span>
                            {!isRolledBack && item.status !== 'ready' && item.status !== 'deferred' && (
                              <span className={`raw-index-badge ${statusMeta.tone}`}>{statusMeta.label}</span>
                            )}
                          </div>
                        </div>
                        <p className="home-auto-wiki-summary">
                          {item.summary} · {dateText(item.completedAt ?? item.createdAt)}
                        </p>
                        {item.conflictReason && (
                          <p className="form-error home-auto-wiki-reason">{item.conflictReason}</p>
                        )}
                        {item.targetPages.length > 0 && (
                          <div className="home-auto-wiki-links">
                            <span>目标 Wiki：</span>
                            {item.targetPages.map((page) => (
                              <button
                                key={page.id}
                                type="button"
                                className="text-button raw-wiki-target-link"
                                onClick={() => onOpenWiki(page.id)}
                              >
                                {page.title}
                              </button>
                            ))}
                          </div>
                        )}
                        {canRollback && (
                          <div className="home-auto-wiki-actions">
                            <button
                              type="button"
                              className="secondary-button"
                              disabled={autoWikiBusyId !== null}
                              onClick={() => void handleAutoWikiRollback(item)}
                            >
                              {autoWikiBusyId === item.operationId ? '撤回中…' : '撤回本次自动写入'}
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </section>
        )}
      <div className="home-workspace home-a-secondary">
        <section className="panel recent-panel">
          <div className="panel-heading">
            <div>
              <h2>知识动态</h2>
              <p>工作区近期更新</p>
            </div>
            <button className="text-button" onClick={() => (activity === '最近导入' ? onOpenRaw() : onOpenWiki())}>
              {activity === '操作日志' ? '查看知识库 ›' : '查看全部 ›'}
            </button>
          </div>
          <div className="home-a-tabs" role="tablist" aria-label="知识动态分类">
            {(['最近知识', '操作日志', '最近导入'] as const).map((tab) => (
              <button
                key={tab}
                id={`home-tab-${tab}`}
                aria-controls={`home-panel-${tab}`}
                role="tab"
                aria-selected={activity === tab}
                onClick={() => updateFilters({ activity: tab })}
              >
                {tab}
              </button>
            ))}
          </div>
          <div
            role="tabpanel"
            id="home-panel-最近知识"
            aria-labelledby="home-tab-最近知识"
            hidden={activity !== '最近知识'}
          >
            {wikiError ? (
              <p className="form-error" role="alert">
                {wikiError}
              </p>
            ) : recentWiki === null ? (
              <p>正在读取知识…</p>
            ) : recentWiki.length ? (
              <div className="recent-list">
                {recentWiki.map((item) => (
                  <button className="recent-row" key={item.id} onClick={() => onOpenWiki(item.id)}>
                    <span className="entry-icon">
                      <Icon name="book" />
                    </span>
                    <span className="recent-copy">
                      <b>{item.title}</b>
                      <small>
                        {item.type} · {item.sources.length} 个来源
                      </small>
                    </span>
                    <time>{dateText(item.updated)}</time>
                  </button>
                ))}
              </div>
            ) : (
              <div className="empty-recent">
                <b>暂无知识页面</b>
                <span>创建或确认知识后会显示在这里。</span>
              </div>
            )}
          </div>
          <div
            role="tabpanel"
            id="home-panel-操作日志"
            aria-labelledby="home-tab-操作日志"
            hidden={activity !== '操作日志'}
          >
            {stats.recentChanges?.length ? (
              <div className="recent-list">
                {stats.recentChanges.slice(0, 4).map((change, index) => (
                  <button
                    className="recent-row"
                    key={`${change.id}-${change.action}-${index}`}
                    disabled={change.action === 'delete'}
                    onClick={() => {
                      if (change.action !== 'delete') onOpenWiki(change.id);
                    }}
                  >
                    <span className="file-icon">知</span>
                    <span className="recent-copy">
                      <b>
                        {change.title}
                        {change.isDemo && <span className="demo-badge">演示数据</span>}
                      </b>
                      <small>
                        {change.action === 'audit'
                          ? 'Audit纠错'
                          : change.action === 'create'
                            ? '新建 Wiki'
                            : change.action === 'delete'
                              ? '删除 Wiki（已移至回收区）'
                              : '更新 Wiki'}{' '}
                        · 第 {change.revision} 版
                      </small>
                    </span>
                    <time>{dateText(change.time)}</time>
                  </button>
                ))}
              </div>
            ) : (
              <div className="empty-recent">
                <b>暂无知识变更记录</b>
                <span>创建或修订 Wiki 后，最近操作会显示在这里。</span>
              </div>
            )}
          </div>
          <div
            role="tabpanel"
            id="home-panel-最近导入"
            aria-labelledby="home-tab-最近导入"
            hidden={activity !== '最近导入'}
          >
            <div className="recent-list">
              {items.slice(0, 3).map((item) => (
                <button className="recent-row" key={item.id} onClick={() => onOpenRaw(item.id)}>
                  <span className="entry-icon">
                    <Icon name="file" />
                  </span>
                  <span className="recent-copy">
                    <b>{item.title}</b>
                    <small>
                      {sourceLabels[item.sourceType]} · {item.sourceName}
                    </small>
                  </span>
                  <time>{dateText(item.importedAt)}</time>
                </button>
              ))}
              {!items.length && <p>暂无导入资料。</p>}
            </div>
          </div>
        </section>
        <div className="home-workspace-side">
          <section className="panel home-a-overview">
            <div className="panel-heading">
              <h2>工作区概览</h2>
            </div>
            <div className="stats-grid home-a-metrics" aria-label="知识库统计">
              {cards.map((card) => (
                <button
                  key={card.label}
                  className="stat-card"
                  title={card.detail}
                  data-tone={
                    card.value > 0 && card.label === '待审核'
                      ? 'accent'
                      : card.value > 0 && card.label === 'Open Audit'
                        ? 'warning'
                        : 'neutral'
                  }
                  onClick={() => card.action?.()}
                  disabled={!card.action}
                >
                  <span className="stat-label">{card.label}</span>
                  <strong>
                    <AnimatedNumber value={card.value} />
                  </strong>
                </button>
              ))}
            </div>
          </section>
          <section className="panel home-quick-actions">
            <div className="panel-heading">
              <div>
                <h2>更多工具</h2>
                <p>其他知识与 Prompt 操作</p>
              </div>
            </div>
            <div className="quick-action-grid">
              <button className="secondary-button" onClick={onGenerateFromRaw}>
                从 Raw 生成 Wiki 草稿
              </button>
              <button className="secondary-button" onClick={onCreateWiki}>
                手动创建 Wiki
              </button>
              <button className="secondary-button" onClick={onCreatePrompt}>
                新建 Prompt
              </button>
              <button className="secondary-button" onClick={onLint}>
                检查知识库
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
