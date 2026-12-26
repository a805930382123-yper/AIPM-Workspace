import { useState, type ReactNode } from 'react';
import { todaySources, type TodayResponse, type TodaySource } from '../../../services/home/today-model';
import {
  calendarPeriod,
  formatCalendarDate,
  isDateKey,
  projectHomeCalendar,
  shiftCalendarDate,
  weekdayLabel,
  weekdays,
  type CalendarMode,
} from './calendarProjection';
import './homeCalendar.css';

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

export function HomeCalendarSection({
  today,
  pendingCount,
  todayError,
  lastRefreshedAt,
  sourceErrors,
  actions,
  onOpenWorkItem,
  onOpenWeeklyPlan,
}: {
  today: TodayResponse | null;
  pendingCount: number;
  todayError: string;
  lastRefreshedAt: number | null;
  sourceErrors: TodaySource[];
  actions: ReactNode;
  onOpenWorkItem?: (id: string) => void;
  onOpenWeeklyPlan?: (weekKey: string) => void;
}) {
  const [mode, setMode] = useState<CalendarMode>('week');
  const [selection, setSelection] = useState<string | null>(null);
  const { anchor, byDate, thisWeek, overdue } = projectHomeCalendar(today);
  const selected = selection ?? anchor.key;
  const days = calendarPeriod(mode, selected);
  const validDays = days.filter((date) => date !== null);
  const range = validDays[0].slice(5) + ' 至 ' + validDays[validDays.length - 1].slice(5);
  const previous = shiftCalendarDate(mode, selected, -1);
  const next = shiftCalendarDate(mode, selected, 1);
  const loading = !today && !todayError;
  const availability = loading ? '读取中' : '不可用';
  const followUpOk = today?.sources['work-items']?.status === 'ok';
  const weeklyOk = today?.sources['weekly-plan']?.status === 'ok';
  const pendingOk =
    today && !sourceErrors.length && todaySources.every((source) => today.sources[source]?.status === 'ok');
  const weeklyEmpty = loading ? '正在读取' : '周计划来源不可用';
  const weeklyGroups = [
    {
      title: '本周未排日',
      items: thisWeek,
      empty: weekdayLabel(anchor.key) === '周日' ? '暂无本周到期任务。' : '本周任务在周日列出。',
    },
    { title: '往周未排日', items: overdue, empty: '暂无往周逾期任务。' },
  ];
  const metrics = [
    ['待处理事项', pendingOk ? pendingCount : availability, '今日工作清单'],
    ['今日跟进', followUpOk ? (byDate.get(anchor.key)?.length ?? 0) : availability, '按跟进日期'],
    ['周任务', weeklyOk ? thisWeek.length + overdue.length : availability, '到期与逾期'],
  ];

  const renderFollowUps = (date: string, compact = false) => {
    const items = byDate.get(date);
    if (!items?.length) {
      const message =
        date > anchor.key
          ? '未来日程未接入'
          : !followUpOk
            ? loading
              ? '正在读取'
              : '跟进来源不可用'
            : date === anchor.key
              ? '暂无跟进'
              : '暂无可见的跟进';
      return (
        <p className="home-focus-empty">
          {compact && <span aria-hidden="true">—</span>}
          <span className={compact ? 'home-focus-sr-only' : undefined}>{message}</span>
        </p>
      );
    }
    return (
      <ul className="home-focus-followups">
        {items.map(({ id, title, unread }) => (
          <li key={id} className={date < anchor.key ? 'is-overdue' : undefined}>
            <small>
              跟进{date < anchor.key && ' · 已逾期'}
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

  return (
    <div className="home-focus">
      <section className="home-focus-hero" aria-labelledby="home-focus-title">
        <CalendarLandscape />
        <div className="home-focus-hero-content">
          <p className="home-focus-date">
            <time dateTime={anchor.key}>{formatCalendarDate(anchor.key)}</time>
            {lastRefreshedAt !== null && (
              <time dateTime={new Date(lastRefreshedAt).toISOString()}>
                更新于 {refreshTime.format(lastRefreshedAt)}
              </time>
            )}
          </p>
          <h1 id="home-focus-title">今日工作</h1>
          <dl className="home-focus-metrics">
            {metrics.map(([label, value, description]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd className={typeof value === 'number' ? undefined : 'is-unavailable'}>{value}</dd>
                <small>{description}</small>
              </div>
            ))}
          </dl>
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
          <div className="home-heading-actions">{actions}</div>
        </div>
      </section>

      <section className="home-focus-calendar" aria-labelledby="home-focus-calendar-title">
        <div className="home-focus-toolbar">
          <div>
            <h2 id="home-focus-calendar-title">工作日历</h2>
            <p className="home-focus-period" aria-live="polite">
              {mode === 'day'
                ? formatCalendarDate(selected)
                : selected.slice(0, 4) + ' 年 ' + Number(selected.slice(5, 7)) + ' 月'}
              {mode === 'week' && <span>{range}</span>}
            </p>
          </div>
          <div className="home-focus-controls">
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
        <p className="home-focus-coverage">
          这里显示今天到期和已逾期的跟进。完整历史及未来日程暂不可查看。
          {!followUpOk && !loading && ' 跟进来源暂不可用。'}
        </p>

        {mode === 'week' && (
          <div className="home-focus-week" aria-label="周视图">
            {days.map((date, index) =>
              date ? (
                <div key={date} data-date={date} className={date === anchor.key ? 'is-today' : undefined}>
                  <button
                    type="button"
                    className="home-focus-weekday"
                    aria-pressed={date === selected}
                    aria-current={date === anchor.key ? 'date' : undefined}
                    aria-label={formatCalendarDate(date)}
                    onClick={() => setSelection(date)}
                  >
                    <span>{weekdayLabel(date)}</span>
                    <strong>{date.slice(8)}</strong>
                  </button>
                  {renderFollowUps(date, true)}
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
              const count = byDate.get(date)?.length;
              return (
                <button
                  key={date}
                  type="button"
                  data-date={date}
                  className={date.slice(0, 7) === selected.slice(0, 7) ? undefined : 'is-outside'}
                  aria-pressed={date === selected}
                  aria-current={date === anchor.key ? 'date' : undefined}
                  aria-label={formatCalendarDate(date) + (count ? '，' + count + ' 项跟进' : '')}
                  onClick={() => setSelection(date)}
                >
                  <strong>{date.slice(8)}</strong>
                  {count && (
                    <span className="home-focus-month-count" aria-hidden="true">
                      <b>{count}</b>
                      <span> 项跟进</span>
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
            {renderFollowUps(selected)}
          </section>
        )}

        <div className="home-focus-unscheduled">
          {weeklyGroups.map(({ title, items, empty }, index) => (
            <section key={title}>
              <div className="home-focus-unscheduled-heading">
                <h3>{title}</h3>
                {index === 0 && <span>{anchor.week}</span>}
              </div>
              {items.length ? (
                <ul>
                  {items.map(({ id, title: taskTitle, scheduledWeek, unread }) => (
                    <li key={id}>
                      {onOpenWeeklyPlan ? (
                        <button type="button" onClick={() => onOpenWeeklyPlan(scheduledWeek)}>
                          {taskTitle}
                        </button>
                      ) : (
                        <strong>{taskTitle}</strong>
                      )}
                      <small>
                        {index === 1 ? scheduledWeek + ' · 已逾期' : '未指定日期'}
                        {unread && ' · 未读提醒'}
                      </small>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="home-focus-empty">{weeklyOk ? empty : weeklyEmpty}</p>
              )}
            </section>
          ))}
        </div>
        {onOpenWeeklyPlan && (
          <button
            type="button"
            className="text-button home-focus-week-link"
            onClick={() => onOpenWeeklyPlan(anchor.week)}
          >
            查看周计划
          </button>
        )}
      </section>
    </div>
  );
}
