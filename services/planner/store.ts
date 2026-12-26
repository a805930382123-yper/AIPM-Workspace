import { createHash, randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { assertFormalWriteAllowed } from '../automation/context.ts';
import { shanghaiDateKey } from '../home/today-model.ts';
import {
  JSON_SCAN_BUDGET,
  listJsonRecords,
  reportStorageIssue,
  SerialQueue,
  StorageError,
  writeJsonAtomic,
} from '../storage/files.ts';
import type { WeeklyPlanStore } from '../weekly-plans/store.ts';
import type { WeeklyTask } from '../weekly-plans/types.ts';
import { weekMonday } from '../weekly-plans/week.ts';
import type { PlannerItem, PlannerResult, PlannerView } from './types.ts';
import {
  dayMs,
  invalid,
  isPlannerRecord,
  plannerDate,
  plannerDirectory,
  plannerFilename,
  plannerRequest,
  type PlannerEntry,
  type PlannerRecord,
} from './validation.ts';
import { plannerWeekCommand, weeklyCompletedAt } from './weekly.ts';

const weeklyUnavailable = '周计划暂时不可用，已显示个人安排；统计可能不完整。';

function conflict(message: string): never {
  throw new StorageError('PLANNER_CONFLICT', message, 409);
}

function carryPartial(): never {
  throw new StorageError('PLANNER_CARRY_PARTIAL', '周任务已顺延，本次排日未保存。请刷新后重新选择日期。', 409);
}

const carryReason = (date: string) => `通过首页工作日历顺延至 ${date}`;

function dateWeek(date: string): string {
  const day = new Date(date);
  const monday = day.getTime() - ((day.getUTCDay() + 6) % 7) * dayMs;
  const year = new Date(monday + 3 * dayMs).toISOString().slice(0, 4);
  const number = (monday - weekMonday(year + '-W01')) / (7 * dayMs) + 1;
  return `${year}-W${String(number).padStart(2, '0')}`;
}

function projectItems(entries: PlannerEntry[], tasks: Map<string, WeeklyTask>): PlannerItem[] {
  return entries.flatMap((entry): PlannerItem[] => {
    if (entry.title !== undefined) return [{ ...entry, source: 'local', done: entry.completedAt !== null }];
    const task = tasks.get(entry.id);
    if (!task || task.status === 'split' || task.status === 'abandoned' || dateWeek(entry.date) !== task.scheduledWeek)
      return [];
    return [
      {
        id: entry.id,
        source: 'weekly',
        title: task.title,
        date: entry.date,
        time: null,
        kind: 'task',
        done: task.status === 'done',
        completedAt: weeklyCompletedAt(task),
        scheduledWeek: task.scheduledWeek,
      },
    ];
  });
}

function taskIndex(tasks: WeeklyTask[] = []): Map<string, WeeklyTask> {
  return new Map(tasks.map((task) => ['weekly:' + task.id, task]));
}

function replayedCompletion(task: WeeklyTask, position: number): boolean {
  // An update can leave status unchanged. The next transition's previous status records that outcome.
  const applied = task.history[position].changes?.status;
  if (applied && typeof applied === 'object' && 'to' in applied) return applied.to === 'done';
  for (const next of task.history.slice(position + 1)) {
    const status = next.changes?.status;
    if (status && typeof status === 'object' && 'from' in status) return status.from === 'done';
  }
  return task.status === 'done';
}

export class PlannerStore {
  private readonly directory: string;
  private readonly queue = new SerialQueue();

  constructor(
    private readonly root: string,
    private readonly weeklyPlans: Pick<WeeklyPlanStore, 'plannerSnapshot' | 'execute'>,
  ) {
    this.directory = path.join(root, plannerDirectory);
  }

  private async read(): Promise<PlannerRecord> {
    const names = await readdir(this.directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      reportStorageIssue(this.root, this.directory, 'directory');
      throw new StorageError('STORAGE_READ_FAILED', '个人排期目录不可读，原文件已保留。', 500, {
        category: 'recovery',
        nextAction: 'inspect_or_restore',
      });
    });
    // A case variant can be the actual write target on a case-insensitive disk.
    const alias = names.find((name) => name !== plannerFilename && name.toLowerCase() === plannerFilename);
    if (alias) {
      reportStorageIssue(this.root, path.join(this.directory, alias), 'shape');
      throw new StorageError('STORAGE_CORRUPT', '个人排期文件名大小写异常，原文件已保留。', 500, {
        category: 'recovery',
        nextAction: 'inspect_or_restore',
      });
    }
    const [stored] = await listJsonRecords(
      this.directory,
      (value, file): value is PlannerRecord => path.basename(file) === plannerFilename && isPlannerRecord(value),
      this.root,
    );
    return stored?.value ?? { schemaVersion: 1, revision: 'empty', entries: [], operations: [] };
  }

  private async save(record: PlannerRecord) {
    if (Buffer.byteLength(JSON.stringify(record, null, 2) + '\n') > JSON_SCAN_BUDGET.fileBytes)
      throw new StorageError('PLANNER_CAPACITY', '个人排期记录已达到存储上限，原文件未更改。', 409);
    await writeJsonAtomic(path.join(this.directory, plannerFilename), record);
  }

  private async weekly() {
    return this.weeklyPlans.plannerSnapshot().catch(() => null);
  }

  async get(fromValue: unknown, toValue: unknown, now = new Date()): Promise<PlannerView> {
    const from = plannerDate(fromValue);
    const to = plannerDate(toValue);
    if (to < from || Date.parse(to) - Date.parse(from) >= 42 * dayMs) invalid('一次可以查看最多 42 天。');
    const state = await this.read();
    const weekly = await this.weekly();
    const tasks = taskIndex(weekly?.tasks);
    const today = shanghaiDateKey(now);
    const thisWeek = dateWeek(today);
    const firstWeek = dateWeek(from);
    const lastWeek = dateWeek(to);
    const items = projectItems(state.entries, tasks).sort((a, b) => a.date.localeCompare(b.date));
    const scheduled = new Set(items.map(({ id }) => id));
    const openToday = items.filter((item) => !item.done && item.date === today);
    const unscheduled = [...tasks].flatMap(([id, task]) => {
      const { title, status, scheduledWeek } = task;
      if ((status !== 'todo' && status !== 'doing') || scheduled.has(id)) return [];
      return scheduledWeek < thisWeek || (scheduledWeek >= firstWeek && scheduledWeek <= lastWeek)
        ? [{ id, title, scheduledWeek }]
        : [];
    });
    const weekDone = [
      ...items.filter((item) => item.source === 'local').map((item) => item.completedAt),
      ...[...tasks.values()].map(weeklyCompletedAt),
    ].filter((at) => at && dateWeek(shanghaiDateKey(new Date(at))) === thisWeek).length;
    return {
      from,
      to,
      today,
      revision: state.revision,
      weeklyRevision: weekly?.revision ?? null,
      ...(weekly ? {} : { weeklyError: weeklyUnavailable }),
      items: items.filter((item) => item.date >= from && item.date <= to),
      overdue: items.filter((item) => !item.done && item.date < today),
      unscheduled,
      stats: {
        todayOpen: openToday.length,
        todayMeetings: openToday.filter((entry) => entry.kind === 'meeting').length,
        weekDone,
      },
    };
  }

  async execute(value: unknown, now = new Date()): Promise<PlannerResult> {
    assertFormalWriteAllowed();
    const request = plannerRequest(value);
    return this.queue.run(async () => {
      const state = await this.read();
      const { command, operationId } = request;
      const digest = createHash('sha256').update(JSON.stringify(command)).digest('hex');
      const receipt = state.operations.find((operation) => operation.operationId === operationId);
      if (receipt) {
        if (receipt.digest !== digest) conflict('此操作 ID 已用于不同请求。请刷新后重试。');
        return { replayed: true, ...(receipt.id ? { id: receipt.id } : {}) };
      }
      let id = 'id' in command ? command.id : undefined;
      const weeklyId = id?.startsWith('weekly:') ? id : undefined;
      const weekly = await this.weekly();
      const tasks = taskIndex(weekly?.tasks);
      if (weeklyId && !weekly) throw new StorageError('PLANNER_WEEKLY_UNAVAILABLE', weeklyUnavailable, 503);
      for (const [id, task] of tasks) {
        const position = task.history.findIndex((event) => event.operationId === operationId);
        if (position < 0) continue;
        const event = task.history[position];
        if (
          id === weeklyId &&
          command.type === 'complete' &&
          event.type === 'update_task' &&
          replayedCompletion(task, position) === command.done
        )
          return { replayed: true, id };
        if (
          id === weeklyId &&
          command.type === 'move' &&
          command.confirmCarry &&
          event.type === 'carry_task' &&
          event.reason === carryReason(command.date) &&
          event.toWeek === dateWeek(command.date)
        )
          carryPartial();
        conflict('此操作 ID 已用于不同请求。请刷新后重试。');
      }
      if (request.baseRevision !== state.revision) conflict('排期已更新。请保留输入并刷新后重试。');
      if ((weeklyId || command.type === 'order') && request.baseWeeklyRevision !== (weekly?.revision ?? null))
        conflict('周计划已更新。请保留输入并刷新后重试。');
      const index = id ? state.entries.findIndex((entry) => entry.id === id) : -1;
      const entry = state.entries[index];
      let carried = false;
      if (weeklyId && weekly) {
        const task = tasks.get(weeklyId);
        if (!task || task.status === 'abandoned' || task.status === 'split')
          conflict('周任务已变化或不可用。请刷新后重试。');
        if (command.type === 'complete') {
          const result = await this.weeklyPlans.execute(
            task.scheduledWeek,
            {
              operationId,
              baseRevision: weekly.revision,
              command: plannerWeekCommand(task, { done: command.done }),
            },
            now,
          );
          return { replayed: result.replayed, id: weeklyId };
        }
        if (command.type === 'remove' && (!entry || dateWeek(entry.date) !== task.scheduledWeek))
          conflict('此周任务已没有有效排日。请刷新后重试。');
        if (command.type === 'move') {
          const targetWeek = dateWeek(command.date);
          if (targetWeek < task.scheduledWeek) invalid('周任务只能向后顺延。');
          if (targetWeek > task.scheduledWeek) {
            if (task.status === 'done') invalid('仅未完成的周任务可以顺延。');
            if (!command.confirmCarry) conflict('跨周排日需要先确认顺延原周任务。');
            const change = plannerWeekCommand(task, { targetWeek });
            if (change.type === 'carry_task') change.reason = carryReason(command.date);
            await this.weeklyPlans.execute(
              task.scheduledWeek,
              { operationId, baseRevision: weekly.revision, command: change },
              now,
            );
            carried = true;
          }
        }
      }

      if (command.type === 'create') {
        id = randomUUID();
        const { title, date, time = null, kind = 'task' } = command;
        state.entries.push({ id, date, title, time, kind, completedAt: null });
      } else if (command.type === 'order') {
        const available = new Set(
          projectItems(state.entries, tasks)
            .filter((item) => item.date === command.date && !item.done)
            .map(({ id }) => id),
        );
        if (command.ids.length !== available.size || !command.ids.every((id) => available.has(id)))
          conflict('该日未完成安排已变化。请刷新后重新排序。');
        const byId = new Map(state.entries.map((entry) => [entry.id, entry]));
        const ordered = command.ids.map((id) => byId.get(id)!);
        let next = 0;
        state.entries = state.entries.map((entry) => (available.has(entry.id) ? ordered[next++] : entry));
      } else if (command.type === 'move' && weeklyId) {
        if (entry?.date !== command.date) {
          if (entry) state.entries.splice(index, 1);
          state.entries.push({ id: weeklyId, date: command.date });
        }
      } else if (command.type === 'remove' && weeklyId) {
        state.entries.splice(index, 1);
      } else {
        if (entry?.title === undefined) throw new StorageError('PLANNER_ITEM_UNAVAILABLE', '该安排已不可用。', 404);
        switch (command.type) {
          case 'edit':
          case 'move':
            if (command.date !== entry.date) {
              state.entries.splice(index, 1);
              state.entries.push(entry);
            }
            entry.date = command.date;
            if (command.type === 'edit') {
              entry.title = command.title;
              entry.time = command.time;
              entry.kind = command.kind;
            }
            break;
          case 'remove':
            state.entries.splice(index, 1);
            break;
          case 'complete':
            entry.completedAt = command.done ? (entry.completedAt ?? now.toISOString()) : null;
            break;
        }
      }
      state.revision = randomUUID();
      state.operations.push({ operationId, digest, ...(id ? { id } : {}) });
      try {
        await this.save(state);
      } catch (error) {
        if (carried) carryPartial();
        throw error;
      }
      return { replayed: false, ...(id ? { id } : {}) };
    });
  }
}
