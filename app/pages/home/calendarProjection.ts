import { shanghaiDateKey, type TodayResponse, type TodaySource } from '../../../services/home/today-model';
import { validWeekKey, weekMonday } from '../../../services/weekly-plans/week';

export type CalendarMode = 'day' | 'week' | 'month';

const dateFormatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'full', timeZone: 'UTC' });
export const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;

function atDate(dateKey: string) {
  return new Date(dateKey + 'T00:00:00Z');
}

export function isDateKey(value?: string | null): value is string {
  if (!value || !/^(?!0000)\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = atDate(value);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function dateKey(date: Date) {
  return date.toISOString().split('T')[0];
}

function addDays(key: string, offset: number) {
  const date = atDate(key);
  date.setUTCDate(date.getUTCDate() + offset);
  return dateKey(date);
}

function weekdayIndex(key: string) {
  return (atDate(key).getUTCDay() + 6) % 7;
}

export function weekdayLabel(key: string) {
  return weekdays[weekdayIndex(key)];
}

export function formatCalendarDate(key: string) {
  return dateFormatter.format(atDate(key));
}

export function shiftCalendarDate(mode: CalendarMode, key: string, delta: number) {
  if (mode !== 'month') {
    const next = addDays(key, delta * (mode === 'week' ? 7 : 1));
    return isDateKey(next) ? next : key;
  }
  const date = atDate(key);
  const day = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() + delta, 1);
  if (!isDateKey(dateKey(date))) return key;
  const last = atDate(dateKey(date));
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(day, last.getUTCDate()));
  return dateKey(date);
}

export function calendarPeriod(mode: CalendarMode, selectedDate: string) {
  if (mode === 'day') return [selectedDate];
  const start = mode === 'week' ? selectedDate : selectedDate.slice(0, 7) + '-01';
  const monday = addDays(start, -weekdayIndex(start));
  const month = selectedDate.slice(0, 7);
  const days = Array.from({ length: 7 }, (_, index) => addDays(monday, index));
  while (mode === 'month' && addDays(days.at(-1)!, 1).startsWith(month)) {
    const last = days.at(-1)!;
    for (let index = 1; index <= 7; index++) days.push(addDays(last, index));
  }
  return days.map((day) => (isDateKey(day) ? day : null));
}

export function calendarAnchor(today: TodayResponse | null, now = new Date()) {
  const key = isDateKey(today?.dateKey) ? today.dateKey : shanghaiDateKey(now);
  if (validWeekKey(today?.currentWeek)) return { key, week: today.currentWeek };
  const thursday = addDays(key, 3 - weekdayIndex(key));
  const year = thursday.slice(0, 4);
  const weekNumber = Math.floor((atDate(thursday).valueOf() - weekMonday(year + '-W01')) / 604_800_000) + 1;
  return { key, week: year + '-W' + String(weekNumber).padStart(2, '0') };
}

export function projectHomeCalendar(today: TodayResponse | null) {
  const anchor = calendarAnchor(today);
  const sourceOk = (source: TodaySource) => today?.sources[source]?.status === 'ok';
  const reminders = sourceOk('reminders') ? (today?.buckets.reminders ?? []) : [];
  const unreadFollowUps = new Map<string, Set<string | null | undefined>>();
  const unreadTasks = new Map<string, Set<string>>();
  for (const reminder of reminders) {
    if (!reminder.unread) continue;
    if (reminder.kind === 'work_item') {
      const { id, followUpOn } = reminder.item;
      const dates = unreadFollowUps.get(id) ?? new Set();
      dates.add(followUpOn);
      unreadFollowUps.set(id, dates);
    } else {
      const { id, scheduledWeek } = reminder.task;
      const weeks = unreadTasks.get(id) ?? new Set();
      weeks.add(scheduledWeek);
      unreadTasks.set(id, weeks);
    }
  }

  const workItems = sourceOk('work-items') ? (today?.buckets['work-items'] ?? []) : [];
  const byDate = new Map<string, Array<{ id: string; title: string; unread: boolean }>>();
  const seen = new Set<string>();
  for (const { id, title, followUpOn } of workItems) {
    if (!isDateKey(followUpOn) || followUpOn > anchor.key || seen.has(id)) continue;
    seen.add(id);
    const items = byDate.get(followUpOn) ?? [];
    items.push({ id, title, unread: unreadFollowUps.get(id)?.has(followUpOn) ?? false });
    byDate.set(followUpOn, items);
  }

  const weekly = sourceOk('weekly-plan') ? (today?.buckets['weekly-plan'] ?? []) : [];
  const tasks = [...new Map(weekly.map((task) => [task.id, task])).values()]
    .filter(({ scheduledWeek }) => scheduledWeek <= anchor.week)
    .map((task) => ({ ...task, unread: unreadTasks.get(task.id)?.has(task.scheduledWeek) ?? false }));

  return {
    anchor,
    byDate,
    thisWeek: tasks.filter(({ scheduledWeek }) => scheduledWeek === anchor.week),
    overdue: tasks.filter(({ scheduledWeek }) => scheduledWeek < anchor.week),
  };
}
