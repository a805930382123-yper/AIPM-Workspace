import type { WorkReminder } from '../automation/reminders.ts';
import type { BlueprintVerificationSource } from '../product-blueprints/types.ts';
import type { HomeAction, homeActions } from './actions.ts';

export const todaySources = ['actions', 'weekly-plan', 'work-items', 'reminders', 'verifications'] as const;
export type TodaySource = (typeof todaySources)[number];
export type SourceStatus = { status: 'ok' | 'error'; message?: string };
type Candidate = { id: string; title: string; updatedAt: string };
export type WeeklyCandidate = Candidate & { scheduledWeek: string };
export type WorkCandidate = Candidate & { followUpOn?: string | null; status: string };
export type VerificationCandidate = {
  blueprintId: string;
  source: BlueprintVerificationSource;
  workItemId: string;
  title: string;
  updatedAt: string;
  readyToBackfill: boolean;
};
type ReminderCandidate = {
  reason: WorkReminder['kind'];
  unread: boolean;
} & ({ kind: 'weekly_task'; task: WeeklyCandidate } | { kind: 'work_item'; item: WorkCandidate });
export type TodayBuckets = {
  actions: Awaited<ReturnType<typeof homeActions>>;
  'weekly-plan': WeeklyCandidate[];
  'work-items': WorkCandidate[];
  reminders: ReminderCandidate[];
  verifications: VerificationCandidate[];
};
export type TodayResponse = {
  dateKey: string;
  currentWeek: string;
  sources: Partial<Record<TodaySource, SourceStatus>>;
  buckets: Partial<TodayBuckets>;
};
export const todayCategories = ['all', 'urgent', 'due_today', 'draft', 'verification', 'follow_up'] as const;
export type TodayCategory = (typeof todayCategories)[number];

type TodayRow = Candidate & {
  key: string;
  tier: number;
  dueToday?: boolean;
} & (
    | { kind: 'action'; action: HomeAction }
    | { kind: 'weekly_task'; task: WeeklyCandidate; unread: boolean }
    | { kind: 'work_item'; item: WorkCandidate; unread: boolean; reasons: WorkReminder['kind'][] }
    | { kind: 'verification'; verification: VerificationCandidate }
  );

const shanghaiCalendar = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' });
export const shanghaiDateKey = (now = new Date()) => shanghaiCalendar.format(now);

export function todayRows({ buckets, dateKey, currentWeek, sources }: TodayResponse): TodayRow[] {
  const rows = new Map<string, TodayRow>();
  const weekly = (task: WeeklyCandidate, unread: boolean) => {
    const key = 'weekly_task:' + task.id;
    const existing = rows.get(key);
    if (existing?.kind === 'weekly_task') existing.unread ||= unread;
    else
      rows.set(key, {
        ...task,
        key,
        kind: 'weekly_task',
        task,
        unread,
        tier: task.scheduledWeek < currentWeek ? 0 : 1,
        dueToday: task.scheduledWeek === currentWeek,
      });
  };
  const work = (item: WorkCandidate, reason?: WorkReminder['kind'], unread = false) => {
    const key = 'work_item:' + item.id;
    const existing = rows.get(key);
    if (existing?.kind === 'work_item') {
      existing.unread ||= unread;
      if (reason && !existing.reasons.includes(reason)) existing.reasons.push(reason);
    } else {
      const due = item.followUpOn && item.followUpOn <= dateKey;
      rows.set(key, {
        ...item,
        key,
        kind: 'work_item',
        item,
        unread,
        reasons: reason ? [reason] : [],
        tier: due && item.followUpOn !== dateKey ? 0 : due || ['in_progress', 'retest'].includes(item.status) ? 1 : 2,
        dueToday: item.followUpOn === dateKey,
      });
    }
  };
  for (const task of buckets['weekly-plan'] ?? []) weekly(task, false);
  for (const item of buckets['work-items'] ?? []) work(item);
  for (const reminder of buckets.reminders ?? []) {
    if (reminder.kind === 'weekly_task') {
      const live = rows.get('weekly_task:' + reminder.task.id);
      if (live?.kind === 'weekly_task' && live.task.scheduledWeek !== reminder.task.scheduledWeek) continue;
      if (live || sources['weekly-plan']?.status !== 'ok') weekly(reminder.task, reminder.unread);
    } else {
      const live = rows.get('work_item:' + reminder.item.id);
      if (
        reminder.reason === 'due_follow_up' &&
        (live?.kind === 'work_item'
          ? live.item.followUpOn !== reminder.item.followUpOn
          : sources['work-items']?.status === 'ok')
      )
        continue;
      work(reminder.item, reminder.reason, reminder.unread);
    }
  }
  for (const action of buckets.actions?.items ?? []) {
    const key = action.kind + ':' + action.id;
    rows.set(key, {
      ...action,
      key,
      action,
      kind: 'action',
      tier: action.priority === 0 ? 0 : action.status === 'running' ? 1 : 2,
    });
  }
  for (const verification of buckets.verifications ?? []) {
    const { blueprintId, source, title, updatedAt } = verification;
    const key = 'blueprint_verification:' + blueprintId + ':' + source.kind + ':' + source.id;
    rows.set(key, { id: key, key, title, updatedAt, kind: 'verification', verification, tier: 2 });
  }
  return [...rows.values()].sort(
    (a, b) =>
      a.tier - b.tier ||
      b.updatedAt.localeCompare(a.updatedAt) ||
      a.id.localeCompare(b.id) ||
      a.key.localeCompare(b.key),
  );
}

export function matchesTodayCategory(row: TodayRow, category: TodayCategory): boolean {
  switch (category) {
    case 'all':
      return true;
    case 'urgent':
      return row.tier === 0;
    case 'due_today':
      return row.dueToday === true;
    case 'draft':
      return row.kind === 'action' && row.action.kind === 'draft';
    case 'verification':
      return row.kind === 'verification';
    case 'follow_up':
      return row.kind === 'work_item';
  }
}

export function countTodayCategories(rows: TodayRow[]) {
  return Object.fromEntries(
    todayCategories.map((category) => [category, rows.filter((row) => matchesTodayCategory(row, category)).length]),
  ) as Record<TodayCategory, number>;
}

export const recentKinds = ['raw', 'wiki', 'work', 'blueprint', 'meeting', 'weekly-plan', 'prompt'] as const;
export type RecentKind = (typeof recentKinds)[number];
export type RecentRef = { kind: RecentKind; id: string };
export type RecentTarget = RecentRef & { title: string };
