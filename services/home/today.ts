import { createHash } from 'node:crypto';
import { reminderDate, REMINDER_DAY, type RemindersStore } from '../automation/reminders.ts';
import type { MeetingStore } from '../meeting/store.ts';
import { assertRawNotMeeting, SourcePolicyError } from '../meeting/source-policy.ts';
import type { ProductBlueprintStore } from '../product-blueprints/store.ts';
import type { PromptStore } from '../prompt/store.ts';
import { StorageError } from '../storage/files.ts';
import { isUuid } from '../storage/record-validators.ts';
import { currentWeek, validWeekKey } from '../weekly-plans/week.ts';
import type { WeeklyPlanStore } from '../weekly-plans/store.ts';
import { assertWikiSourcesAllowed } from '../wiki/source-lineage.ts';
import type { WorkItemStore } from '../work-items/store.ts';
import { isWorkSourceRestricted } from '../work-items/source-access.ts';
import { workItemAllRawIds } from '../work-items/types.ts';
import type { WorkAnalysisRuns } from '../work-items/analysis-runs.ts';
import { homeActions } from './actions.ts';
import {
  recentKinds,
  todaySources,
  type RecentKind,
  type RecentRef,
  type RecentTarget,
  type TodayBuckets,
  type TodayResponse,
  type TodaySource,
  type WeeklyCandidate,
  type WorkCandidate,
} from './today-model.ts';

export type HomeTodayDeps = Parameters<typeof homeActions>[0] & {
  weeklyPlans?: Pick<WeeklyPlanStore, 'current' | 'quickSearchSummary'>;
  workItems?: Pick<WorkItemStore, 'list' | 'get'>;
  reminders?: Pick<RemindersStore, 'read'>;
  productBlueprints?: Pick<ProductBlueprintStore, 'listPendingVerifications' | 'getForAi'>;
  meetings?: Pick<MeetingStore, 'get'>;
  prompts?: PromptStore;
  workAnalysis?: Pick<WorkAnalysisRuns, 'reminderBasis'>;
  now?: () => Date;
};

async function visibleWork(deps: HomeTodayDeps, id: string) {
  try {
    const item = await deps.workItems?.get(id);
    if (!item) return;
    for (const id of workItemAllRawIds(item)) assertRawNotMeeting(await deps.raws.get(id));
    return item;
  } catch (error) {
    if (
      !(error instanceof SourcePolicyError) &&
      !isWorkSourceRestricted(error) &&
      !(error instanceof StorageError && error.status === 404)
    )
      throw error;
  }
}

export async function homeToday(deps: HomeTodayDeps, source?: TodaySource, now = deps.now?.() ?? new Date()) {
  const dateKey = reminderDate(now.getTime());
  const week = currentWeek(now);
  const sunday = new Date(dateKey + 'T00:00:00Z').getUTCDay() === 0;
  const result: TodayResponse = { dateKey, currentWeek: week, sources: {}, buckets: {} };
  let weekly: Promise<Map<string, WeeklyCandidate>> | undefined;
  const weeklyTasks = () =>
    (weekly ??= (async () => {
      if (!deps.weeklyPlans) throw Error('Weekly plan unavailable');
      const view = await deps.weeklyPlans.current(now);
      return new Map(
        [...view.overdueTasks, ...(sunday ? view.tasks : [])]
          .filter(
            (task) =>
              (task.status === 'todo' || task.status === 'doing') &&
              (task.scheduledWeek < week || (sunday && task.scheduledWeek === week)),
          )
          .map(({ id, title, scheduledWeek, updatedAt }) => [id, { id, title, scheduledWeek, updatedAt }]),
      );
    })());
  const works = new Map<string, ReturnType<typeof visibleWork>>();
  const readWork = (id: string) => {
    let item = works.get(id);
    if (!item) {
      item = visibleWork(deps, id);
      works.set(id, item);
    }
    return item;
  };
  const workCandidate = ({ id, title, status, updatedAt, followUpOn }: WorkCandidate): WorkCandidate => ({
    id,
    title,
    status,
    updatedAt,
    followUpOn,
  });
  const collectors: { [K in TodaySource]: () => Promise<TodayBuckets[K]> } = {
    actions: () => homeActions(deps),
    'weekly-plan': async () => [...(await weeklyTasks()).values()],
    'work-items': async () => {
      if (!deps.workItems) throw Error('Work items unavailable');
      const due: WorkCandidate[] = [];
      for (const { id } of await deps.workItems.list(true, now)) {
        const item = await readWork(id);
        if (item && item.status !== 'closed' && item.followUpOn && item.followUpOn <= dateKey)
          due.push(workCandidate(item));
      }
      return due;
    },
    reminders: async () => {
      if (!deps.reminders) throw Error('Reminders unavailable');
      const view = await deps.reminders.read();
      if (view.issues.length) throw Error('Incomplete reminder read');
      const active: TodayBuckets['reminders'] = [];
      for (const reminder of view.items) {
        if (reminder.status === 'resolved' || reminder.status === 'snoozed') continue;
        const { kind: reason, itemId } = reminder;
        const unread = reminder.status === 'unread';
        if (reason === 'weekly_task_due') {
          const task = (await weeklyTasks().catch(() => undefined))?.get(itemId);
          if (task && task.scheduledWeek === reminder.scheduledWeek)
            active.push({ kind: 'weekly_task', task, reason, unread });
          continue;
        }
        const item = await readWork(itemId);
        if (!item || item.status === 'closed' || item.kind !== reminder.itemKind) continue;
        const due = item.followUpOn && item.followUpOn <= dateKey;
        if (reason === 'due_follow_up') {
          if (!due || reminder.dedupeKey !== JSON.stringify([itemId, reason, item.followUpOn])) continue;
        } else if (reason === 'stale_item') {
          const idleDays = (Date.parse(dateKey) - Date.parse(reminderDate(Date.parse(item.updatedAt)))) / REMINDER_DAY;
          if (
            due ||
            !view.settings.staleDays ||
            idleDays <= view.settings.staleDays ||
            !['in_progress', 'waiting', 'retest'].includes(item.status) ||
            reminder.dedupeKey !== JSON.stringify([itemId, reason, item.updatedAt])
          )
            continue;
        } else {
          if (item.kind !== 'product_analysis' || !item.rawIds.length) continue;
          if (deps.workAnalysis) {
            const basis = await deps.workAnalysis.reminderBasis(item.id);
            if (basis.issues.length) throw Error('Analysis basis unavailable');
            const eligible = [...new Set(item.rawIds)].filter((id) => !basis.coveredRawIds.includes(id)).sort();
            const hash = createHash('sha256').update(JSON.stringify(eligible)).digest('hex');
            if (!eligible.length || reminder.dedupeKey !== JSON.stringify([itemId, reason, hash])) continue;
          }
        }
        active.push({ kind: 'work_item', item: workCandidate(item), reason, unread });
      }
      return active;
    },
    verifications: async () => {
      if (!deps.productBlueprints) throw Error('Verifications unavailable');
      return deps.productBlueprints.listPendingVerifications();
    },
  };
  const collect = async <K extends TodaySource>(key: K) => {
    try {
      result.buckets[key] = await collectors[key]();
      result.sources[key] = { status: 'ok' };
    } catch {
      result.sources[key] = { status: 'error', message: '读取失败，请重试。' };
    }
  };
  await Promise.all((source ? [source] : todaySources).map(collect));
  return result;
}

export function parseRecentRefs(query: unknown): RecentRef[] | undefined {
  if (typeof query !== 'string' || query.length > 1024) return;
  const refs = query ? query.split(',') : [];
  if (refs.length > 10) return;
  const parsed: RecentRef[] = [];
  for (const ref of new Set(refs)) {
    const [kind, id, extra] = ref.split(':');
    if (
      extra !== undefined ||
      !recentKinds.includes(kind as RecentKind) ||
      !(kind === 'weekly-plan' ? validWeekKey(id) : isUuid(id))
    )
      return;
    parsed.push({ kind: kind as RecentKind, id });
  }
  return parsed;
}

export async function homeRecent(deps: HomeTodayDeps, refs: RecentRef[]): Promise<RecentTarget[]> {
  const wiki = async (id: string) => {
    const page = await deps.wiki.get(id);
    if (!page) throw Error('Wiki unavailable');
    await assertWikiSourcesAllowed(deps.wiki, deps.raws, page);
    return page;
  };
  let weeks: ReturnType<NonNullable<HomeTodayDeps['weeklyPlans']>['quickSearchSummary']> | undefined;
  const targets = await Promise.all(
    refs.map(async (ref): Promise<RecentTarget | undefined> => {
      const { kind, id } = ref;
      try {
        let title: string | undefined;
        switch (kind) {
          case 'raw': {
            const raw = await deps.raws.get(id);
            assertRawNotMeeting(raw);
            title = raw?.title;
            break;
          }
          case 'wiki':
            title = (await wiki(id)).title;
            break;
          case 'work':
            title = (await visibleWork(deps, id))?.title;
            break;
          case 'blueprint':
            title = (await deps.productBlueprints?.getForAi(id))?.title;
            break;
          case 'meeting': {
            const meeting = await deps.meetings?.get(id);
            if (meeting?.confidentiality !== 'Restricted') title = meeting?.title;
            break;
          }
          case 'weekly-plan':
            title = (await (weeks ??= deps.weeklyPlans?.quickSearchSummary()))?.find((week) => week.id === id)?.title;
            break;
          case 'prompt': {
            const prompt = await deps.prompts?.get(id);
            if (!prompt) break;
            for (const id of prompt.relatedWikiIds) await wiki(id);
            title = prompt.name;
            break;
          }
        }
        if (title !== undefined) return { ...ref, title };
      } catch {
        // A saved pointer is not proof that the target is still accessible.
      }
    }),
  );
  return targets.filter((target) => target !== undefined);
}
