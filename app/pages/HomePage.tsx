import { AnimatedNumber } from '../motion';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon';
import { NewsHome } from './NewsHome';
import type { Wiki } from '../api';
import { PeriodReview } from '../components/PeriodReview';
import { WeeklyPlanHomeCard } from '../components/home/WeeklyPlanHomeCard';
import type { HomeAction } from '../../services/home/actions';
import { getHomeAction, getHomeRecent, getHomeToday } from '../api/home';
import { pruneRecentTargets, readRecentTargets } from './home/recentTargets';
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
  api,
  automationCandidates,
  automationKnowledgeHealth,
  automationStatus,
  automationTime,
  dateText,
  sourceLabels,
} from '../api';
import '../home.css';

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
export type HomeFilterState = {
  deferred: boolean;
  category: TodayCategory;
  pipelineReview: boolean;
  activity: '最近知识' | '操作日志' | '最近导入';
};
export const defaultHomeFilters: HomeFilterState = {
  deferred: false,
  category: 'all',
  pipelineReview: false,
  activity: '最近知识',
};

export function HomePage({
  onQuickCapture,
  onOpenAutomation,
  onOpenReminders,
  onOpenPipeline,
  onOpenNews,
  stats,
  items,
  onOpenRaw,
  onOpenWiki,
  onOpenPrompt,
  onImport,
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
}: {
  onQuickCapture?: () => void;
  onOpenAutomation?: () => void;
  onOpenReminders?: () => void;
  onOpenPipeline?: (filter: CandidateFilter) => void;
  onOpenNews?: () => void;
  stats: Stats;
  items: RawListItem[];
  onOpenRaw: (id?: string) => void;
  onOpenWiki: (id?: string) => void;
  onOpenPrompt: (id?: string) => void;
  onImport: () => void;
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
}) {
  const [recentWiki, setRecentWiki] = useState<Wiki[] | null>(null);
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
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const result = await automationCandidates(undefined, controller.signal);
        if (!controller.signal.aborted) {
          setPipeline(result);
          setPipelineError(false);
        }
      } catch {
        if (!controller.signal.aborted) setPipelineError(true);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void refresh(), 4000);
      }
    };
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [showPipeline]);
  const showAutomation = Boolean(onOpenAutomation);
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
    let active = true;
    api<{ items: Wiki[] }>('/api/wiki')
      .then((result) => {
        if (active) setRecentWiki([...result.items].sort((a, b) => b.updated.localeCompare(a.updated)).slice(0, 4));
      })
      .catch(() => {
        if (active) setWikiError('最近知识读取失败，请稍后重试。');
      });
    return () => {
      active = false;
    };
  }, []);
  const [reviewOpen, setReviewOpen] = useState(Boolean(initialWeekKey));
  const [reviewTarget, setReviewTarget] = useState({ weekKey: initialWeekKey, request: reviewRequest });
  useEffect(() => {
    if (!initialWeekKey) return;
    setReviewTarget({ weekKey: initialWeekKey, request: reviewRequest });
    setReviewOpen(true);
  }, [initialWeekKey, reviewRequest]);
  const [today, setToday] = useState<TodayResponse | null>(null);
  const [actionError, setActionError] = useState('');
  const [retrying, setRetrying] = useState<TodaySource[]>([]);
  const [retryErrors, setRetryErrors] = useState<TodaySource[]>([]);
  const requests = useRef<AbortController | null>(null);
  const actionGeneration = useRef(0);
  const loadToday = async () => {
    requests.current?.abort();
    const controller = new AbortController();
    requests.current = controller;
    setRetrying([]);
    setRetryErrors([]);
    setActionError('');
    try {
      const result = await getHomeToday(undefined, controller.signal);
      if (!controller.signal.aborted) setToday(result);
    } catch {
      if (!controller.signal.aborted) setActionError('行动事项读取失败，请刷新。');
    }
  };
  const retrySource = async (source: TodaySource) => {
    const controller = requests.current;
    if (!today || !controller) return;
    setRetrying((previous) => [...previous, source]);
    setRetryErrors((previous) => previous.filter((key) => key !== source));
    try {
      const result = await getHomeToday(source, controller.signal);
      if (controller.signal.aborted) return;
      if (today.dateKey !== result.dateKey) {
        await loadToday();
        return;
      }
      if (!result.sources[source]) throw Error('清单来源响应无效。');
      setToday(
        (previous) =>
          previous && {
            ...previous,
            sources: { ...previous.sources, [source]: result.sources[source] },
            buckets: { ...previous.buckets, [source]: result.buckets[source] },
          },
      );
    } catch {
      if (!controller.signal.aborted) setRetryErrors((previous) => [...previous, source]);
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
    void loadToday();
    let date = shanghaiDateKey();
    const checkDate = () => {
      const current = shanghaiDateKey();
      if (current !== date) {
        date = current;
        void loadToday();
      }
    };
    const timer = setInterval(checkDate, 30_000);
    window.addEventListener('focus', checkDate);
    document.addEventListener('visibilitychange', checkDate);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', checkDate);
      document.removeEventListener('visibilitychange', checkDate);
      requests.current?.abort();
      actionGeneration.current++;
    };
  }, [actionsRevision, workItemsRevision]);
  useEffect(() => {
    const previous = previousPipeline.current;
    previousPipeline.current = pipelineDrafts;
    if (previous !== undefined && previous !== pipelineDrafts) void loadToday();
  }, [pipelineDrafts]);
  const openAction = async (item: HomeAction) => {
    const current = ++actionGeneration.current;
    setActionError('');
    try {
      const target = await getHomeAction(item);
      if (current === actionGeneration.current) onOpenAction?.(target);
    } catch (error) {
      if (current === actionGeneration.current)
        setActionError(error instanceof Error ? error.message : '事项读取失败，请刷新。');
    }
  };
  const [recent, setRecent] = useState<Array<RecentTarget & { accessedAt: number }>>([]);
  const [recentStatus, setRecentStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  useEffect(() => {
    const pointers = readRecentTargets();
    if (!pointers.length) return;
    const controller = new AbortController();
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
    return () => controller.abort();
  }, []);
  const recentOpeners = {
    raw: onOpenRaw,
    wiki: onOpenWiki,
    work: onOpenWorkItem,
    blueprint: onOpenBlueprint,
    meeting: onOpenMeeting,
    'weekly-plan': onOpenWeeklyPlan,
    prompt: onOpenPrompt,
  };
  const rows = today ? todayRows(today) : [];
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
      retryErrors.includes(key) ||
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
      <div className="page-heading">
        <div>
          <h1>工作台</h1>
          <p className="subheading">从一件待处理的事开始。</p>
        </div>
        <div className="home-heading-actions">
          {onQuickCapture && (
            <button type="button" className="primary-button" onClick={onQuickCapture}>
              快速记一条
            </button>
          )}
          <button type="button" className="secondary-button" onClick={() => setReviewOpen(true)} disabled={reviewOpen}>
            周期回顾
          </button>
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
      {reviewOpen && (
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
                    : actionError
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
            <button className="text-button" onClick={() => void loadToday()}>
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
          {actionError && (
            <p className="form-error" role="alert">
              {actionError}
            </p>
          )}
          {sourceErrors.map((key) => {
            const busy = retrying.includes(key);
            return (
              <div className="home-source-error form-error" role="alert" key={key}>
                <div>
                  {key === 'actions' &&
                    childrenErrors.map(([source, state]) => (
                      <p key={source}>
                        {source === 'draft' ? '草稿' : actionKinds[source as keyof typeof actionKinds]}：{state.message}
                      </p>
                    ))}
                  {(key !== 'actions' || !childrenErrors.length || retryErrors.includes(key)) && (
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
          {onOpenWeeklyPlan && <WeeklyPlanHomeCard onOpenWeeklyPlan={onOpenWeeklyPlan} />}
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
