import { createHash, randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { assertFormalWriteAllowed } from '../automation/context.ts';
import { weeklyReviewPeriod, type WeeklyReviewPeriod } from '../automation/weekly-review-snapshot.ts';
import { shanghaiDateKey } from '../home/today-model.ts';
import { assertRawNotMeeting, isMeetingRestricted } from '../meeting/source-policy.ts';
import type { RawStore } from '../raw/store.ts';
import {
  JSON_SCAN_BUDGET,
  readJsonRecord,
  reportStorageIssue,
  SerialQueue,
  StorageError,
  writeJsonAtomic,
} from '../storage/files.ts';
import { isRecord, isUuid } from '../storage/record-validators.ts';
import type { WeeklyPlanStore } from '../weekly-plans/store.ts';
import { currentWeek, validWeekKey } from '../weekly-plans/week.ts';
import type { WorkItemStore } from '../work-items/store.ts';
import {
  isPersonalBasis,
  isPersonalNote,
  isPersonalRecord,
  personalWeeklyDirectory,
  type PersonalRecord,
} from './personal-record.ts';
import type { PersonalWeekly } from './personal-types.ts';
import { weeklyCompletedAt } from './weekly.ts';

type LocalCompletion = { id: string; title: string; kind: 'task' | 'meeting'; completedAt: string };
type Sources = {
  planner: { localCompletions(): Promise<LocalCompletion[]> };
  weeklyPlans: Pick<WeeklyPlanStore, 'plannerSnapshot'>;
  workItems: Pick<WorkItemStore, 'scanForWeeklyReview'>;
  raws: Pick<RawStore, 'sourceSummary'>;
};

type Evidence = Omit<PersonalWeekly['facts'][number], 'date'> & {
  completedAt: string;
  topic?: string;
  actualOutput?: string;
};

const dayMs = 86_400_000;
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const tidy = (text: string) => text.replace(/[\s\p{Cc}]+/gu, ' ').trim();
function short(text: string, limit: number) {
  const chars = Array.from(tidy(text));
  return chars.length > limit ? chars.slice(0, limit).join('') + '…' : chars.join('');
}

function listedTitles(titles: string[], maxTitles: number, maxLength: number, unit = '项') {
  const shown = titles
    .slice(0, maxTitles)
    .map((title) => `「${short(title, maxLength)}」`)
    .join('、');
  return titles.length > maxTitles ? `${shown}等 ${titles.length} ${unit}` : shown;
}

function highlights(entries: Evidence[]): string[] {
  const topics = new Map<string, Evidence[]>();
  const byOutcome = [...entries].sort((a, b) => Number(Boolean(b.actualOutput)) - Number(Boolean(a.actualOutput)));
  for (const entry of byOutcome) {
    const key = entry.topic ?? entry.id;
    const group = topics.get(key);
    if (group) group.push(entry);
    else topics.set(key, [entry]);
  }
  const groups = [...topics.values()].map((group) => {
    // The linked closure remains in the fact list as evidence for the weekly task.
    const tasks = group.filter(({ kind }) => kind !== 'work');
    return tasks.length ? tasks : group;
  });
  const detailed = groups.length > 5 ? 4 : 5;
  const lines = groups.slice(0, detailed).map((group) => {
    const first = group[0]!;
    if (first.kind === 'work') return `关闭工作事项「${short(first.title, 60)}」`;
    if (first.kind === 'meeting') return `已勾选会议安排「${short(first.title, 60)}」`;
    const titles = listedTitles(
      group.map(({ title }) => title),
      2,
      32,
    );
    const outputs = [...new Set(group.flatMap(({ actualOutput }) => (actualOutput ? [actualOutput] : [])))];
    return `完成${titles}${outputs.length ? '，产出' + listedTitles(outputs, 2, outputs.length === 1 ? 64 : 32) : ''}`;
  });
  if (groups.length > detailed) {
    const rest = groups.slice(detailed).flat();
    const buckets = [
      { label: '完成', unit: '项', items: rest.filter(({ kind }) => kind === 'task' || kind === 'weekly') },
      { label: '关闭工作事项', unit: '项', items: rest.filter(({ kind }) => kind === 'work') },
      { label: '已勾选会议安排', unit: '条', items: rest.filter(({ kind }) => kind === 'meeting') },
    ].filter(({ items }) => items.length);
    const maxTitles = 4 - buckets.length;
    const restLine = buckets.map(({ label, unit, items }) => {
      const output = items.find(({ actualOutput }) => actualOutput)?.actualOutput;
      return (
        label +
        listedTitles(
          items.map(({ title }) => title),
          maxTitles,
          24,
          unit,
        ) +
        (output ? `，产出「${short(output, 32)}」` : '')
      );
    });
    lines.push('另' + restLine.join('，'));
  }
  return lines;
}

export class PersonalWeeklyStore {
  private readonly writes = new SerialQueue();

  constructor(
    private readonly root: string,
    private readonly sources: Sources,
    private readonly clock = Date.now,
  ) {}

  async get(week?: unknown): Promise<PersonalWeekly> {
    if (week !== undefined && typeof week !== 'string') {
      throw new StorageError('PERSONAL_WEEKLY_INVALID', '周报查询只接受一个周标识。', 400);
    }
    const now = this.clock();
    const period = weeklyReviewPeriod(now, week ?? currentWeek(new Date(now)));
    const record = await this.read(period.weekKey);
    return this.view(await this.project(period), record);
  }

  async save(input: unknown): Promise<PersonalWeekly> {
    assertFormalWriteAllowed();
    if (
      !isRecord(input) ||
      Object.keys(input).length !== 4 ||
      !validWeekKey(input.weekKey) ||
      !isPersonalBasis(input.basis) ||
      (input.revision !== 'empty' && !isUuid(input.revision)) ||
      !isPersonalNote(input.note)
    ) {
      throw new StorageError('PERSONAL_WEEKLY_INVALID', '周报补充格式无效，最多可保存 4000 字。', 400);
    }
    const { weekKey, basis, revision, note } = input;
    return this.writes.run(async () => {
      const period = weeklyReviewPeriod(this.clock(), weekKey);
      const existing = await this.read(weekKey);
      const report = await this.project(period);
      if ((existing?.revision ?? 'empty') !== revision || report.basis !== basis) {
        throw new StorageError('PERSONAL_WEEKLY_CONFLICT', '完成依据或补充已变动，请刷新核对后再保存。', 409);
      }
      const record: PersonalRecord = {
        ...existing,
        schemaVersion: 1,
        weekKey,
        revision: randomUUID(),
        supplement: { basis, note },
      };
      await this.write(record);
      return this.view(report, record);
    });
  }

  prepare(period: WeeklyReviewPeriod, signal: AbortSignal): Promise<string> {
    return this.writes.run(async () => {
      signal.throwIfAborted();
      const existing = await this.read(period.weekKey);
      if (existing?.prepared) return '已保留该周准备好的个人完成依据引用。';
      const report = await this.project(period);
      const refs = report.facts.map(({ id }) => id);
      const record: PersonalRecord = {
        ...existing,
        schemaVersion: 1,
        weekKey: period.weekKey,
        revision: randomUUID(),
        prepared: { basis: report.basis, at: new Date(this.clock()).toISOString(), refs },
      };
      signal.throwIfAborted();
      await this.write(record);
      return (
        `${period.weekKey} 已保存 ${refs.length} 条可核实的个人完成依据引用。` +
        (report.warnings.length ? '部分来源不可用，打开周报可查看缺口。' : '')
      );
    });
  }

  private file(weekKey: string) {
    return path.join(this.root, personalWeeklyDirectory, weekKey + '.json');
  }

  private async write(record: PersonalRecord) {
    if (Buffer.byteLength(JSON.stringify(record, null, 2) + '\n') > JSON_SCAN_BUDGET.fileBytes) {
      throw new StorageError('PERSONAL_WEEKLY_CAPACITY', '个人周报达到存储上限，原记录已保留。', 409);
    }
    await writeJsonAtomic(this.file(record.weekKey), record);
  }

  private async read(weekKey: string) {
    const file = this.file(weekKey);
    const info = await stat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      reportStorageIssue(this.root, file, 'read');
      throw new StorageError('STORAGE_READ_FAILED', '个人周报不可读，原记录已保留。');
    });
    if (!info) return undefined;
    if (!info.isFile() || info.size > JSON_SCAN_BUDGET.fileBytes) {
      reportStorageIssue(this.root, file, 'read');
      throw new StorageError('STORAGE_CORRUPT', '个人周报记录异常，原记录已保留。');
    }
    return readJsonRecord(this.root, file, (value): value is PersonalRecord => isPersonalRecord(value, weekKey));
  }

  private view(report: Awaited<ReturnType<PersonalWeeklyStore['project']>>, record?: PersonalRecord): PersonalWeekly {
    const confirmed = record?.supplement?.basis ?? record?.prepared?.basis;
    return {
      ...report,
      revision: record?.revision ?? 'empty',
      note: record?.supplement?.note ?? '',
      changed: confirmed !== undefined && confirmed !== report.basis,
      ...(record?.prepared ? { preparedAt: record.prepared.at } : {}),
    };
  }

  private async project(period: WeeklyReviewPeriod) {
    const from = Date.parse(period.from);
    const until = Date.parse(period.until);
    const inside = (date: string) => {
      const time = Date.parse(date);
      return time >= from && time < until;
    };
    const { planner, weeklyPlans, workItems, raws } = this.sources;
    const [local, weekly, work] = await Promise.allSettled([
      planner.localCompletions(),
      weeklyPlans.plannerSnapshot(),
      workItems.scanForWeeklyReview(),
    ]);
    const entries: Evidence[] = [];
    const warnings: string[] = [];
    if (local.status === 'fulfilled') {
      entries.push(...local.value.filter(({ completedAt }) => inside(completedAt)));
    } else warnings.push('工作日历读取失败，无法核实个人安排的完成情况。');

    if (weekly.status === 'fulfilled') {
      for (const task of weekly.value.tasks) {
        const completedAt = weeklyCompletedAt(task);
        if (!completedAt || !inside(completedAt)) continue;
        entries.push({
          id: 'weekly:' + task.id,
          kind: 'weekly',
          title: task.title,
          actualOutput: tidy(task.actualOutput),
          completedAt,
          topic: task.links.workItemId
            ? 'work:' + task.links.workItemId
            : task.links.blueprintId
              ? 'blueprint:' + task.links.blueprintId
              : undefined,
        });
      }
    } else warnings.push('周计划或关联资料读取失败，无法核实周任务的完成情况。');

    if (work.status === 'rejected' || work.value.issues.length) {
      warnings.push('部分工作事项记录不可读，结项依据可能不完整。');
    }
    if (work.status === 'fulfilled') {
      const sourceAccess = new Map<string, Promise<boolean>>();
      const allowed = (id: string) => {
        let access = sourceAccess.get(id);
        if (!access) {
          access = raws.sourceSummary(id).then((source) => {
            if (isMeetingRestricted(source)) return false;
            assertRawNotMeeting(source);
            return true;
          });
          sourceAccess.set(id, access);
        }
        return access;
      };
      let unavailable = false;
      for (const item of work.value.items) {
        const completedAt = item.closedAt.at(-1);
        if (item.status !== 'closed' || !completedAt || !inside(completedAt)) continue;
        const access = await Promise.allSettled(item.rawIds.map(allowed));
        unavailable ||= access.some(({ status }) => status === 'rejected');
        if (access.every((result) => result.status === 'fulfilled' && result.value)) {
          entries.push({ id: 'work:' + item.id, kind: 'work', title: item.title, completedAt });
        }
      }
      if (unavailable) warnings.push('部分工作事项的关联资料无法核实，已隐藏相关完成依据。');
    }

    entries.sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt) || a.id.localeCompare(b.id));
    return {
      weekKey: period.weekKey,
      start: period.start,
      end: new Date(Date.parse(period.end) - dayMs).toISOString().slice(0, 10),
      partialWeek: period.partialWeek,
      basis: digest([period.weekKey, entries, warnings]),
      facts: entries.map(({ id, title, kind, completedAt }) => ({
        id,
        title: tidy(title),
        kind,
        date: shanghaiDateKey(new Date(completedAt)),
      })),
      lines: highlights(entries),
      warnings,
    };
  }
}
