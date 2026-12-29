import { lazy, Suspense, useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import type { TodayResponse, TodaySource } from '../../../services/home/today-model';
import type { PlannerCommand, PlannerItem, PlannerWeekly } from '../../../services/planner/types';
import {
  calendarPeriod,
  calendarWeek,
  formatCalendarDate,
  isDateKey,
  projectHomeCalendar,
  shiftCalendarDate,
  weekdayLabel,
  weekdays,
  type CalendarMode,
} from './calendarProjection';
import { plannerBase, useHomePlanner, type PlannerBase } from './useHomePlanner';
import { PersonalWeeklyPreview } from './PersonalWeeklyPreview';
import { HomeDialog } from './HomeDialog';
import { SpaceSourceActions } from '../../components/SpaceSourceActions';
import './homeCalendar.css';

const FeedbackDialog = lazy(() =>
  import('../wecom/FeedbackDialog').then(({ FeedbackDialog }) => ({ default: FeedbackDialog })),
);
const WecomImport = lazy(() => import('./WecomImport').then(({ WecomImport }) => ({ default: WecomImport })));
const PendingImports = lazy(() =>
  import('./PendingImports').then(({ PendingImports }) => ({ default: PendingImports })),
);

const modes: Array<[CalendarMode, string]> = [
  ['day', '日'],
  ['week', '周'],
  ['month', '月'],
];
const refreshTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function CalendarLandscape() {
  return (
    <svg className="home-focus-landscape" viewBox="0 0 540 240" fill="none" aria-hidden="true">
      <circle cx="408" cy="76" r="40" fill="#f6bf7a" />
      <path d="M10 240C133 172 180 204 269 151C373 89 437 166 540 100V240Z" fill="#c2e1d7" />
      <path d="M74 240C150 208 211 224 321 172C406 133 474 198 540 154V240Z" fill="#94cabb" />
      <path d="M148 240C223 209 294 223 363 194C442 163 486 204 540 181V240Z" fill="#5da995" />
      <path d="M198 240C326 208 375 230 438 203C483 183 509 194 540 191" stroke="#d2ecda" strokeWidth="2" />
      <path d="M125 240C222 222 315 203 380 218C438 232 470 231 534 214" stroke="#c2e6d5" strokeWidth="2" />
      <g stroke="#426f68" strokeWidth="2" strokeLinejoin="round">
        <path d="M304 198V162L339 136L373 162V198Z" fill="#f1f5df" />
        <path d="M373 162L339 136H420L447 162Z" fill="#517f70" />
        <path d="M373 198V162H447V198Z" fill="#c7ded0" />
        <path d="M324 198V173H353V198" fill="#91b3a3" />
        <path d="M387 172H430M387 178H430M387 184H430" />
        <path d="M430 202V184H463V202H479V197L470 187H463V202Z" fill="#f6bf7a" />
        <path d="M430 202H479" />
        <circle cx="440" cy="204" r="4" fill="#426f68" />
        <circle cx="468" cy="204" r="4" fill="#426f68" />
        <path d="M247 85Q253 82 257 88Q260 82 266 83M292 61Q298 59 301 65Q305 60 310 61" />
      </g>
    </svg>
  );
}

type Draft = {
  id: string;
  source: 'local' | 'weekly';
  title: string;
  date: string;
  time: string;
  kind: PlannerItem['kind'];
  base: PlannerBase;
};

type Confirmation = {
  command: Extract<PlannerCommand, { type: 'move' | 'remove' }>;
  base: PlannerBase;
  message: string;
};

export function HomeCalendarSection({
  today,
  todayError,
  lastRefreshedAt,
  sourceErrors,
  actions,
  onOpenWorkItem,
  onOpenWeeklyPlan,
  refreshKey = 0,
  accessDenied = false,
  onAccessDenied,
  onRefreshAccess,
  onWeeklyChanged,
  onOpenSpace,
  afterFocus,
}: {
  today: TodayResponse | null;
  todayError: string;
  lastRefreshedAt: number | null;
  sourceErrors: TodaySource[];
  actions: ReactNode;
  onOpenWorkItem?: (id: string) => void;
  onOpenWeeklyPlan?: (weekKey: string) => void;
  refreshKey?: number;
  accessDenied?: boolean;
  onAccessDenied?: () => void;
  onRefreshAccess?: () => void;
  onWeeklyChanged?: () => void;
  onOpenSpace?: (id: string) => void;
  afterFocus?: ReactNode;
}) {
  const [mode, setMode] = useState<CalendarMode>('week');
  const [selection, setSelection] = useState<string | null>(null);
  const [serverToday, setServerToday] = useState<string>();
  const [title, setTitle] = useState('');
  const [draft, setDraft] = useState<Draft>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [formError, setFormError] = useState('');
  const [dragged, setDragged] = useState<PlannerItem>();
  const [dropDate, setDropDate] = useState<string>();
  const [importOpen, setImportOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [pendingVisited, setPendingVisited] = useState(false);
  if (accessDenied && importOpen) setImportOpen(false);
  if (accessDenied && feedbackOpen) setFeedbackOpen(false);
  const focusAfterRefresh = useRef<string | undefined>(undefined);
  const titleInput = useRef<HTMLInputElement>(null);
  const detailInput = useRef<HTMLInputElement>(null);
  const confirmationButton = useRef<HTMLButtonElement>(null);
  const focusList = useRef<HTMLOListElement>(null);
  const pendingSummary = useRef<HTMLElement>(null);
  const { anchor, byDate } = projectHomeCalendar(today);
  const todayKey = isDateKey(today?.dateKey) ? anchor.key : (serverToday ?? anchor.key);
  const selected = selection ?? todayKey;
  const days = calendarPeriod(mode, selected);
  const visibleDays = days.filter((date) => date !== null);
  const from = visibleDays[0];
  const to = visibleDays[visibleDays.length - 1];
  const { view, busy, apply, feedback, readError, refresh } = useHomePlanner(
    from,
    to,
    setServerToday,
    refreshKey,
    accessDenied,
    onAccessDenied,
  );
  const previous = shiftCalendarDate(mode, selected, -1);
  const next = shiftCalendarDate(mode, selected, 1);
  const firstWeek = calendarWeek(from);
  const lastWeek = calendarWeek(to);
  const selectedWeek = calendarWeek(selected);
  const followUpsOk = today?.sources['work-items']?.status === 'ok';
  const loadingToday = !today && !todayError;
  const plannerByDate = new Map<string, PlannerItem[]>();
  for (const item of view?.items ?? []) {
    const items = plannerByDate.get(item.date) ?? [];
    items.push(item);
    plannerByDate.set(item.date, items);
  }
  const open = (plannerByDate.get(selected) ?? []).filter((item) => !item.done);
  const projected = [...(view?.items ?? []), ...(view?.overdue ?? []), ...(view?.unscheduled ?? [])];
  const edited = projected.find((item) => item.id === draft?.id);
  const confirmed = projected.find((item) => item.id === confirmation?.command.id);
  const draftId = draft?.id;
  const confirmationId = confirmation?.command.id;
  const staleDraft =
    draft &&
    view &&
    (draft.base.baseRevision !== view.revision ||
      (draft.source === 'weekly' && draft.base.baseWeeklyRevision !== view.weeklyRevision));

  const focusItem = useCallback((id: string) => {
    const row = Array.from(
      focusList.current?.querySelectorAll<HTMLButtonElement>('button[data-planner-id]') ?? [],
    ).find((button) => button.dataset.plannerId === id);
    (row ?? titleInput.current)?.focus();
  }, []);
  useEffect(() => {
    if (!view || focusAfterRefresh.current === undefined) return;
    focusItem(focusAfterRefresh.current);
    focusAfterRefresh.current = undefined;
  }, [view, focusItem]);
  useEffect(() => {
    if (draftId) detailInput.current?.focus();
  }, [draftId]);
  useEffect(() => {
    if (confirmationId) confirmationButton.current?.focus();
  }, [confirmationId]);

  const selectForEntry = (date: string) => {
    setSelection(date === todayKey ? null : date);
    titleInput.current?.focus();
  };
  const openDetails = (item: PlannerItem | PlannerWeekly, date = 'date' in item ? item.date : selected) => {
    if (!view) return;
    const local = 'source' in item && item.source === 'local';
    setConfirmation(undefined);
    setFormError('');
    setDraft({
      id: item.id,
      source: local ? 'local' : 'weekly',
      title: local ? item.title : '',
      date,
      time: 'time' in item ? (item.time ?? '') : '',
      kind: 'kind' in item ? item.kind : 'task',
      base: plannerBase(view),
    });
    if (draftId === item.id) detailInput.current?.focus();
  };
  const saveMove = async (command: Extract<PlannerCommand, { type: 'move' }>, base?: PlannerBase) => {
    if (
      await apply(
        command,
        '已安排到' + formatCalendarDate(command.date) + '。',
        base,
        command.confirmCarry ? onWeeklyChanged : undefined,
      )
    ) {
      setDraft(undefined);
      setSelection(command.date);
    }
  };
  const requestMove = (item: PlannerItem | PlannerWeekly, date: string, base?: PlannerBase) => {
    if (!view || !isDateKey(date)) return;
    const command = { type: 'move' as const, id: item.id, date };
    const targetWeek = calendarWeek(date);
    if (item.scheduledWeek && targetWeek !== item.scheduledWeek) {
      if (targetWeek < item.scheduledWeek || ('done' in item && item.done)) {
        setFormError(targetWeek < item.scheduledWeek ? '周任务只能顺延到之后的周。' : '已完成的周任务无法跨周移动。');
        return;
      }
      setConfirmation({
        command: { ...command, confirmCarry: true },
        base: base ?? plannerBase(view),
        message:
          '将周任务从 ' + item.scheduledWeek + ' 顺延到 ' + targetWeek + '，并排到 ' + formatCalendarDate(date) + '。',
      });
      return;
    }
    void saveMove(command, base);
  };
  const complete = async (item: PlannerItem, nextFocus?: string, base?: PlannerBase) => {
    if (
      await apply(
        { type: 'complete', id: item.id, done: !item.done },
        item.done ? '已恢复待办。' : '已完成。',
        base,
        item.source === 'weekly' ? onWeeklyChanged : undefined,
      )
    ) {
      setDraft(undefined);
      focusAfterRefresh.current = nextFocus ?? item.id;
    }
  };
  const reorder = async (id: string, destination: string) => {
    if (id === destination) return;
    const ids = open.map((item) => item.id);
    const start = ids.indexOf(id);
    const end = ids.indexOf(destination);
    if (start < 0 || end < 0) return;
    ids.splice(start, 1);
    ids.splice(end, 0, id);
    if (await apply({ type: 'order', date: selected, ids }, '已保存手排顺序。')) focusAfterRefresh.current = id;
  };
  const startDrag = (event: DragEvent, item: PlannerItem) => {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', item.id);
    setDragged(item);
    setFormError('');
  };
  const endDrag = () => {
    setDragged(undefined);
    setDropDate(undefined);
  };

  const enterSpace = (item: PlannerItem | PlannerWeekly) =>
    onOpenSpace && (
      <SpaceSourceActions
        compactTitle={item.title}
        disabled={busy}
        onOpen={onOpenSpace}
        source={
          'source' in item && item.source === 'local'
            ? { kind: 'local', id: item.id }
            : { kind: 'weekly', id: item.id.replace(/^weekly:/, '') }
        }
      />
    );

  const renderFollowUps = (date: string, compact = false) => {
    const items = byDate.get(date);
    if (!items?.length) {
      const message = !followUpsOk
        ? loadingToday
          ? '正在读取跟进'
          : '跟进来源不可用'
        : date === todayKey
          ? '暂无跟进'
          : '暂无可见的跟进';
      return <p className={compact && followUpsOk ? 'home-focus-sr-only' : 'home-focus-empty'}>{message}</p>;
    }
    return (
      <ul className="home-focus-followups">
        {items.map(({ id, title, unread }) => (
          <li key={id} className={date < todayKey ? 'is-overdue' : undefined}>
            <small>
              跟进{date < todayKey && ' · 已逾期'}
              {unread && ' · 未读提醒'}
            </small>
            {onOpenWorkItem ? (
              <button type="button" onClick={() => onOpenWorkItem(id)}>
                {title}
              </button>
            ) : (
              <strong>{title}</strong>
            )}
          </li>
        ))}
      </ul>
    );
  };
  const renderArrangements = (date: string, chronological = false) => {
    const items = plannerByDate.get(date);
    if (!items?.length) return null;
    const ordered = chronological ? [...items].sort((a, b) => (a.time ?? '').localeCompare(b.time ?? '')) : items;
    return (
      <ul className="home-planner-events">
        {ordered.map((item) => (
          <li key={item.id} className={item.done ? 'is-done' : item.kind === 'meeting' ? 'is-meeting' : undefined}>
            <button
              type="button"
              aria-label={item.title + (item.imported ? '，企微导入' : '') + (item.done ? '，已完成' : '')}
              disabled={busy}
              draggable={!busy}
              onDragStart={(event) => startDrag(event, item)}
              onDragEnd={endDrag}
              onClick={() => openDetails(item)}
            >
              <span>{item.title}</span>
              <small>
                {item.time ?? '全天'}
                {item.kind === 'meeting' && ' · 会议'}
                {item.source === 'weekly' && ' · 周任务'}
                {item.imported && ' · 企微导入'}
                {item.done && ' · 已完成'}
              </small>
            </button>
          </li>
        ))}
      </ul>
    );
  };

  const metrics = [
    ['今日未完', view?.stats.todayOpen],
    ['其中会议', view?.stats.todayMeetings],
    ['本周完成', view?.stats.weekDone],
  ] as const;
  const unscheduled = view?.unscheduled ?? [];
  const weeklyGroups = [
    {
      title:
        mode === 'month'
          ? '月历所含各周未排日'
          : selectedWeek === calendarWeek(todayKey)
            ? '本周未排日'
            : '所看周未排日',
      items: unscheduled.filter(({ scheduledWeek }) => scheduledWeek >= firstWeek && scheduledWeek <= lastWeek),
    },
    {
      title: '其他逾期未排日',
      items: unscheduled.filter(({ scheduledWeek }) => scheduledWeek < firstWeek || scheduledWeek > lastWeek),
    },
  ];

  return (
    <div className="home-focus">
      <section className="home-focus-hero" aria-labelledby="home-focus-title">
        <CalendarLandscape />
        <div className="home-focus-hero-content">
          <p className="home-focus-date">
            <time dateTime={todayKey}>{formatCalendarDate(todayKey)}</time>
            {lastRefreshedAt !== null && (
              <time dateTime={new Date(lastRefreshedAt).toISOString()}>
                更新于 {refreshTime.format(lastRefreshedAt)}
              </time>
            )}
          </p>
          <h1 id="home-focus-title">今日工作</h1>
          <dl className="home-focus-metrics">
            {metrics.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd className={value === undefined ? 'is-unavailable' : undefined}>
                  {value ?? (readError ? '不可用' : '读取中')}
                </dd>
              </div>
            ))}
          </dl>
          {view?.weeklyError && (
            <p className="home-focus-empty" role="status">
              周计划暂不可用，合计仅包含个人安排。
            </p>
          )}
          {sourceErrors.length > 0 && (
            <button
              type="button"
              className="text-button home-focus-error-link"
              onClick={() => document.querySelector<HTMLButtonElement>('#home-source-errors button')?.focus()}
            >
              有来源读取失败，查看并重试
            </button>
          )}
          {todayError && (
            <button
              type="button"
              className="text-button home-focus-error-link"
              onClick={() => document.getElementById('home-today-refresh')?.focus()}
            >
              今日汇总暂不可用，查看清单
            </button>
          )}
          {today && !isDateKey(today.dateKey) && (
            <p className="home-focus-empty">今日汇总未提供日期，当前按上海日期显示。</p>
          )}
          <div className="home-heading-actions">
            <button
              type="button"
              className="primary-button home-planner-capture"
              onClick={() => titleInput.current?.focus()}
            >
              记一件事
            </button>
            <button
              type="button"
              className="secondary-button"
              aria-haspopup="dialog"
              disabled={accessDenied || busy}
              onClick={() => setFeedbackOpen(true)}
            >
              企微反馈
            </button>
            <PersonalWeeklyPreview todayKey={todayKey} accessDenied={accessDenied} />
            {actions}
          </div>
        </div>
      </section>

      {feedbackOpen && !accessDenied && (
        <Suspense fallback={<p role="status">正在打开企微反馈…</p>}>
          <FeedbackDialog
            onClose={() => setFeedbackOpen(false)}
            onSaved={(date) => {
              if (date) setSelection(date);
              else pendingSummary.current?.parentElement?.setAttribute('open', '');
              refresh();
            }}
          />
        </Suspense>
      )}
      <section className="home-focus-calendar" aria-labelledby="home-focus-calendar-title">
        <div className="home-focus-toolbar">
          <div>
            <h2 id="home-focus-calendar-title">工作日历</h2>
            <p className="home-focus-period" aria-live="polite">
              {mode === 'day'
                ? formatCalendarDate(selected)
                : selected.slice(0, 4) + ' 年 ' + Number(selected.slice(5, 7)) + ' 月'}
              {mode === 'week' && (
                <span>
                  {from.slice(5)} 至 {to.slice(5)}
                </span>
              )}
            </p>
          </div>
          <div className="home-focus-controls">
            <button
              type="button"
              className="home-wecom-entry"
              aria-haspopup="dialog"
              disabled={accessDenied || busy}
              onClick={() => setImportOpen(true)}
            >
              企微导入
            </button>
            <div className="home-focus-navigation" role="group" aria-label="切换日期">
              <button
                type="button"
                className="home-focus-arrow"
                aria-label="上一期"
                disabled={previous === selected}
                onClick={() => setSelection(previous)}
              >
                ‹
              </button>
              <button type="button" onClick={() => setSelection(null)}>
                今天
              </button>
              <button
                type="button"
                className="home-focus-arrow"
                aria-label="下一期"
                disabled={next === selected}
                onClick={() => setSelection(next)}
              >
                ›
              </button>
            </div>
            <input
              aria-label="选择日期"
              type="date"
              value={selected}
              min="0001-01-01"
              max="9999-12-31"
              onChange={(event) => {
                if (isDateKey(event.currentTarget.value)) setSelection(event.currentTarget.value);
              }}
            />
            <div className="home-focus-modes" role="group" aria-label="日历视图">
              {modes.map(([key, label]) => (
                <button type="button" key={key} aria-pressed={mode === key} onClick={() => setMode(key)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
        {importOpen && !accessDenied && (
          <Suspense
            fallback={
              <HomeDialog title="企微文本导入" onClose={() => setImportOpen(false)}>
                <p role="status">正在打开导入工具…</p>
              </HomeDialog>
            }
          >
            <WecomImport onClose={() => setImportOpen(false)} onImported={refresh} />
          </Suspense>
        )}

        <form
          className="home-planner-quick"
          onSubmit={async (event) => {
            event.preventDefault();
            if (title.trim() && (await apply({ type: 'create', title: title.trim(), date: selected }, '已添加。')))
              setTitle('');
          }}
        >
          <label htmlFor="home-planner-title" id="home-planner-quick-date">
            {selected === todayKey ? '今天' : selected.slice(5).replace('-', ' 月 ') + ' 日'}
            <span>全天</span>
          </label>
          <input
            id="home-planner-title"
            ref={titleInput}
            aria-label="事项标题"
            aria-describedby="home-planner-quick-date"
            placeholder="写下要做的事，回车添加"
            value={title}
            required
            readOnly={busy}
            onChange={(event) => {
              setFormError('');
              setTitle(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229))
                event.preventDefault();
            }}
          />
          <button type="submit" className="secondary-button" disabled={busy || !view || !title.trim()}>
            添加
          </button>
        </form>
        {feedback && (
          <p
            className={feedback.error ? 'home-planner-error' : 'home-planner-status'}
            role={feedback.error ? 'alert' : 'status'}
          >
            {feedback.message}
          </p>
        )}
        {formError && (
          <p className="home-planner-error" role="alert">
            {formError}
          </p>
        )}
        {readError && (
          <p className="home-planner-error" role="alert">
            {readError}{' '}
            <button type="button" className="text-button" onClick={accessDenied ? onRefreshAccess : refresh}>
              重试日历
            </button>
          </p>
        )}

        {draft && !accessDenied && (
          <form
            className="home-planner-editor"
            aria-label={draft.source === 'local' ? '编辑安排' : '安排周任务'}
            onSubmit={async (event) => {
              event.preventDefault();
              if (!edited || busy || confirmation || staleDraft || !isDateKey(draft.date)) return;
              if (draft.source === 'weekly') {
                requestMove(edited, draft.date, draft.base);
                return;
              }
              if (!draft.title.trim()) return;
              if (
                await apply(
                  {
                    type: 'edit',
                    id: draft.id,
                    title: draft.title.trim(),
                    date: draft.date,
                    time: draft.time || null,
                    kind: draft.kind,
                  },
                  '已保存安排。',
                  draft.base,
                )
              ) {
                setDraft(undefined);
                setSelection(draft.date);
                focusAfterRefresh.current = draft.id;
              }
            }}
          >
            <h3>{draft.source === 'local' ? '编辑安排' : '安排周任务'}</h3>
            {edited && 'imported' in edited && edited.imported && <p className="home-focus-empty">来源：企微导入</p>}
            {draft.source === 'weekly' && edited && (
              <p className="home-planner-editor-title">
                {edited.title} <small>{edited.scheduledWeek}</small>
              </p>
            )}
            {edited && (
              <div className="home-planner-fields">
                {draft.source === 'local' && (
                  <label className="home-planner-editor-title">
                    标题
                    <input
                      ref={detailInput}
                      value={draft.title}
                      required
                      readOnly={busy}
                      onChange={(event) => setDraft({ ...draft, title: event.currentTarget.value })}
                    />
                  </label>
                )}
                <label>
                  安排日期
                  <input
                    ref={draft.source === 'weekly' ? detailInput : undefined}
                    type="date"
                    value={draft.date}
                    required
                    min="0001-01-01"
                    max="9999-12-31"
                    readOnly={busy}
                    onChange={(event) => {
                      setFormError('');
                      setDraft({ ...draft, date: event.currentTarget.value });
                    }}
                  />
                </label>
                {draft.source === 'local' && (
                  <>
                    <label>
                      时间（可选）
                      <input
                        type="time"
                        value={draft.time}
                        readOnly={busy}
                        onChange={(event) => setDraft({ ...draft, time: event.currentTarget.value })}
                      />
                    </label>
                    <label>
                      类型
                      <select
                        value={draft.kind}
                        disabled={busy}
                        onChange={(event) =>
                          setDraft({ ...draft, kind: event.currentTarget.value === 'meeting' ? 'meeting' : 'task' })
                        }
                      >
                        <option value="task">事项</option>
                        <option value="meeting">会议</option>
                      </select>
                    </label>
                  </>
                )}
              </div>
            )}
            {!edited && (
              <p className="home-focus-empty">{view ? '当前视图无法找到该事项，已保留输入。' : '正在重新读取安排…'}</p>
            )}
            {staleDraft && edited && (
              <div className="home-planner-conflict">
                <p role="status">
                  当前保存的内容为「{edited.title}」，{'date' in edited ? formatCalendarDate(edited.date) : '尚未排日'}
                  {'date' in edited &&
                    '，' + (edited.time ?? '全天') + '，' + (edited.kind === 'meeting' ? '会议' : '事项')}
                  {'date' in edited && edited.done && '，已完成'}。
                </p>
                <div className="home-planner-editor-actions">
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => {
                      setDraft({ ...draft, base: plannerBase(view) });
                      detailInput.current?.focus();
                    }}
                  >
                    保留我的修改，继续编辑
                  </button>
                  <button type="button" className="secondary-button" onClick={() => openDetails(edited)}>
                    载入最新内容
                  </button>
                </div>
              </div>
            )}
            <div className="home-planner-editor-actions">
              <button
                type="submit"
                className="primary-button"
                disabled={
                  busy ||
                  !edited ||
                  Boolean(confirmation) ||
                  Boolean(staleDraft) ||
                  (draft.source === 'local' && !draft.title.trim())
                }
              >
                保存
              </button>
              {edited && 'done' in edited && (
                <>
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={busy || Boolean(confirmation) || Boolean(staleDraft)}
                    onClick={() => void complete(edited, undefined, draft.base)}
                  >
                    {edited.done ? '恢复待办' : '标记完成'}
                  </button>
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={busy || Boolean(confirmation) || Boolean(staleDraft)}
                    onClick={() => {
                      setConfirmation({
                        command: { type: 'remove', id: edited.id },
                        base: draft.base,
                        message:
                          edited.source === 'local'
                            ? '移除这条个人安排？'
                            : '取消该周任务的安排日期？任务仍保留在周计划中。',
                      });
                    }}
                  >
                    {edited.source === 'local' ? '移除安排' : '取消排日'}
                  </button>
                </>
              )}
              <button
                type="button"
                className="text-button"
                disabled={busy}
                onClick={() => {
                  setDraft(undefined);
                  setConfirmation(undefined);
                  setFormError('');
                  focusItem(draft.id);
                }}
              >
                关闭
              </button>
            </div>
          </form>
        )}
        {confirmation && confirmed && !accessDenied && (
          <div className="home-planner-confirm" role="group" aria-label="确认操作">
            <p>{confirmation.message}</p>
            <button
              type="button"
              className="primary-button"
              ref={confirmationButton}
              disabled={busy}
              onClick={async () => {
                setConfirmation(undefined);
                if (confirmation.command.type === 'move') {
                  await saveMove(confirmation.command, confirmation.base);
                } else if (await apply(confirmation.command, '已移除日历安排。', confirmation.base)) {
                  setDraft(undefined);
                  titleInput.current?.focus();
                }
              }}
            >
              {confirmation.command.type === 'move'
                ? '确认顺延'
                : 'source' in confirmed && confirmed.source === 'weekly'
                  ? '确认取消排日'
                  : '确认移除'}
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={busy}
              onClick={() => {
                setConfirmation(undefined);
                detailInput.current?.focus();
              }}
            >
              取消
            </button>
          </div>
        )}

        {mode === 'week' && (
          <div className="home-focus-week" aria-label="周视图">
            {days.map((date, index) =>
              date ? (
                <div
                  key={date}
                  data-date={date}
                  className={[
                    date === todayKey ? 'is-today' : '',
                    date === selected ? 'is-selected' : '',
                    date === dropDate ? 'is-drop-target' : '',
                  ].join(' ')}
                  onDragOver={(event) => {
                    if (!dragged || dragged.date === date || !view || busy) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = 'move';
                    setDropDate(date);
                  }}
                  onDragLeave={(event) => {
                    if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
                      setDropDate(undefined);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    endDrag();
                    if (!dragged || dragged.date === date || !view || busy) return;
                    if (dragged.scheduledWeek && dragged.scheduledWeek !== calendarWeek(date))
                      openDetails(dragged, date);
                    requestMove(dragged, date);
                  }}
                >
                  <button
                    type="button"
                    className="home-focus-weekday"
                    aria-pressed={date === selected}
                    aria-current={date === todayKey ? 'date' : undefined}
                    aria-label={formatCalendarDate(date)}
                    onClick={() => selectForEntry(date)}
                  >
                    <span>{weekdayLabel(date)}</span>
                    <strong>{date.slice(8)}</strong>
                  </button>
                  <div>
                    {renderArrangements(date)}
                    {renderFollowUps(date, true)}
                    {view && !plannerByDate.has(date) && !byDate.has(date) && (
                      <button
                        type="button"
                        className="home-planner-empty-cell"
                        aria-label={formatCalendarDate(date) + '添加安排'}
                        onClick={() => selectForEntry(date)}
                      >
                        ＋ 添加
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="home-focus-blank" key={index} aria-hidden="true" />
              ),
            )}
          </div>
        )}

        {mode === 'month' && (
          <div className="home-focus-month" aria-label="月视图">
            {weekdays.map((day) => (
              <span className="home-focus-month-day-label" key={day}>
                {day}
              </span>
            ))}
            {days.map((date, index) => {
              if (!date) return <span className="home-focus-blank" key={index} aria-hidden="true" />;
              const count = plannerByDate.get(date)?.length ?? 0;
              const follows = byDate.get(date)?.length ?? 0;
              return (
                <button
                  key={date}
                  type="button"
                  data-date={date}
                  className={date.slice(0, 7) === selected.slice(0, 7) ? undefined : 'is-outside'}
                  aria-pressed={date === selected}
                  aria-current={date === todayKey ? 'date' : undefined}
                  aria-label={
                    formatCalendarDate(date) +
                    (count ? '，' + count + ' 项安排' : '') +
                    (follows ? '，' + follows + ' 项跟进' : '')
                  }
                  onClick={() => selectForEntry(date)}
                >
                  <strong>{date.slice(8)}</strong>
                  {count > 0 && (
                    <span className="home-focus-month-count" aria-hidden="true">
                      <b>{count}</b>
                      <span> 项安排</span>
                    </span>
                  )}
                  {follows > 0 && (
                    <span className="home-planner-follow-marker" aria-hidden="true">
                      跟进 {follows}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {mode !== 'week' && (
          <section className="home-focus-day" aria-label={mode === 'day' ? '日视图' : '选中日期跟进明细'}>
            {mode === 'month' && <h3>{formatCalendarDate(selected)}</h3>}
            {renderArrangements(selected, true)}
            {view && !plannerByDate.has(selected) && <p className="home-focus-empty">暂无安排。</p>}
            {renderFollowUps(selected)}
          </section>
        )}
        <details
          className="home-planner-pool home-pending-imports"
          onToggle={(event) => {
            if (event.currentTarget.open) setPendingVisited(true);
          }}
        >
          <summary ref={pendingSummary}>未排期企微事项{view && `（${view.pending?.length ?? 0}）`}</summary>
          {pendingVisited && (
            <Suspense
              fallback={
                <p className="home-focus-empty" role="status">
                  正在打开未排期事项…
                </p>
              }
            >
              <PendingImports
                view={view}
                selectedDate={selected}
                busy={busy}
                readError={readError}
                apply={apply}
                onScheduled={setSelection}
                onDismiss={() => pendingSummary.current?.focus()}
              />
            </Suspense>
          )}
        </details>
      </section>

      <section className="home-focus-calendar home-planner-focus" aria-labelledby="home-planner-focus-title">
        <div className="home-focus-toolbar">
          <div>
            <h2 id="home-planner-focus-title">{selected === todayKey ? '今日重点' : '所选日期重点'}</h2>
            <p className="home-focus-period">{formatCalendarDate(selected)}</p>
          </div>
          {open.length > 1 && <p className="home-focus-empty">拖动或用上下按钮调整顺序</p>}
        </div>
        {open.length ? (
          <ol className="home-planner-list" ref={focusList}>
            {open.map((item, index) => (
              <li
                key={item.id}
                onDragOver={(event) => {
                  if (dragged?.date === selected && !dragged.done && dragged.id !== item.id) event.preventDefault();
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  endDrag();
                  if (dragged?.date === selected && !dragged.done) void reorder(dragged.id, item.id);
                }}
              >
                {open.length > 1 && (
                  <span
                    className="home-planner-handle"
                    draggable={!busy}
                    aria-hidden="true"
                    onDragStart={(event) => startDrag(event, item)}
                    onDragEnd={endDrag}
                  >
                    ⠿
                  </span>
                )}
                <input
                  type="checkbox"
                  checked={false}
                  disabled={busy}
                  aria-label={'完成「' + item.title + '」'}
                  onChange={() => void complete(item, open[index + 1]?.id ?? open[index - 1]?.id ?? '')}
                />
                <button type="button" data-planner-id={item.id} disabled={busy} onClick={() => openDetails(item)}>
                  {item.title}
                  <small>
                    {item.time ?? '全天'}
                    {item.kind === 'meeting' && ' · 会议'}
                    {item.source === 'weekly' && ' · 周任务'}
                    {item.imported && ' · 企微导入'}
                    {item.date < todayKey && ' · 已逾期'}
                  </small>
                </button>
                {enterSpace(item)}
                {open.length > 1 && (
                  <div className="home-planner-order">
                    <button
                      type="button"
                      disabled={busy || index === 0}
                      aria-label={'上移「' + item.title + '」'}
                      onClick={() => void reorder(item.id, open[index - 1].id)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      disabled={busy || index === open.length - 1}
                      aria-label={'下移「' + item.title + '」'}
                      onClick={() => void reorder(item.id, open[index + 1].id)}
                    >
                      ↓
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <p className="home-focus-empty">
            {view ? '这一天没有未完成的安排。' : readError ? '安排暂不可用。' : '正在读取安排…'}
          </p>
        )}
        {view && view.overdue.length > 0 && (
          <details className="home-planner-pool">
            <summary>已逾期的安排（{view.overdue.length}）</summary>
            <ul>
              {view.overdue.map((item) => (
                <li key={item.id}>
                  <button type="button" onClick={() => openDetails(item)}>
                    {item.title}
                  </button>
                  <small>
                    {item.date}
                    {item.source === 'weekly' && ' · 周任务'}
                    {item.imported && ' · 企微导入'}
                  </small>
                  {enterSpace(item)}
                </li>
              ))}
            </ul>
          </details>
        )}
        <details className="home-planner-pool">
          <summary>未排日周任务{view && !view.weeklyError ? '（' + view.unscheduled.length + '）' : ''}</summary>
          <div className="home-focus-unscheduled">
            {weeklyGroups.map(({ title: group, items }) => (
              <section key={group}>
                <h3>{group}</h3>
                {items.length ? (
                  <ul>
                    {items.map((item) => (
                      <li key={item.id}>
                        <div>{item.title}</div>
                        <small>{item.scheduledWeek}</small>
                        <button
                          type="button"
                          className="text-button"
                          aria-label={'排日「' + item.title + '」'}
                          disabled={busy}
                          onClick={() => openDetails(item)}
                        >
                          排日
                        </button>
                        {enterSpace(item)}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="home-focus-empty">
                    {view?.weeklyError || readError
                      ? '周计划暂不可用。'
                      : view
                        ? '暂无未排日任务。'
                        : '正在读取周任务…'}
                  </p>
                )}
              </section>
            ))}
          </div>
          {onOpenWeeklyPlan && (
            <button
              type="button"
              className="text-button home-focus-week-link"
              onClick={() => onOpenWeeklyPlan(selectedWeek)}
            >
              查看周计划
            </button>
          )}
          {view?.weeklyError && (
            <button type="button" className="text-button home-focus-week-link" onClick={refresh}>
              重试周任务
            </button>
          )}
        </details>
      </section>
      {afterFocus}
    </div>
  );
}
