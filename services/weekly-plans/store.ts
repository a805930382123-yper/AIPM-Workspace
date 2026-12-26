import { createHash, randomUUID } from 'node:crypto';
import type { WorkspaceMetadata } from '../search/metadata.ts';
import path from 'node:path';
import type { WeeklyBlueprintReader } from './sources.ts';
import type { WorkItemStore } from '../work-items/store.ts';
import { readJsonRecord, scanProjectedRecords, SerialQueue, StorageError, writeJsonAtomic } from '../storage/files.ts';
import { assertFormalWriteAllowed } from '../automation/context.ts';
import type {
  WeeklyPlanCommand,
  WeeklyPlanRecord,
  WeeklyPlanRequest,
  WeeklyPlanResult,
  WeeklyTask,
  WeeklyTaskAiSource,
  WeeklyTaskHistory,
} from './types.ts';
import { command, request, validRecord, week, invalid } from './validation.ts';
import { currentWeek } from './week.ts';
import { taskLinksPass, type WorkspaceVisibility } from '../workspace/visibility.ts';
import { loadSources, requireCompleteSources, validateNewLinks } from './sources.ts';
import { projectPlan } from './projection.ts';

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function conflict(message: string): never {
  throw new StorageError('WEEKLY_PLAN_CONFLICT', message, 409);
}
function recovery(message: string): never {
  throw new StorageError('WEEKLY_PLAN_STORAGE_ERROR', message, 500, {
    category: 'recovery',
    nextAction: 'inspect_or_restore',
  });
}

export class WeeklyPlanStore {
  private readonly directory: string;
  private readonly queue = new SerialQueue();
  constructor(
    private readonly root: string,
    private readonly blueprints: WeeklyBlueprintReader,
    private readonly work: Pick<WorkItemStore, 'list'>,
    private readonly metadata?: WorkspaceMetadata,
    private readonly visibility?: WorkspaceVisibility,
  ) {
    this.directory = path.join(root, 'weekly-plans');
  }

  private async snapshot(forView = false) {
    const load = () =>
      scanProjectedRecords(
        this.directory,
        (v, file): v is WeeklyPlanRecord => validRecord(v, path.basename(file, '.json')),
        this.root,
        async (file, stamp, read) => {
          let record: WeeklyPlanRecord | undefined;
          const summary = async () => {
            record = await read();
            const { weekKey, schemaVersion, revision, goal, availableDays } = record;
            return {
              weekKey,
              schemaVersion,
              revision,
              goal,
              availableDays,
              hasTasks: record.tasks.length > 0,
              operationIds: record.operations.map((o) => o.operationId),
              hash: digest(record),
            };
          };
          const meta =
            forView && this.metadata
              ? await this.metadata.project('weekly_plan_meta', file, stamp, summary)
              : await summary();
          if (!record && meta.hasTasks) record = await read();
          return {
            record: record ?? {
              schemaVersion: meta.schemaVersion,
              weekKey: meta.weekKey,
              revision: meta.revision,
              goal: meta.goal,
              availableDays: meta.availableDays,
              tasks: [],
              operations: [],
            },
            hash: meta.hash,
            operationIds: meta.operationIds,
          };
        },
      );
    const scan =
      forView && this.metadata ? await this.metadata.list('weekly_plan_meta', [this.directory], load) : await load();
    if (scan.issues.length || scan.partial || scan.overflow)
      recovery('周计划记录损坏、不可读或超出扫描预算，原文件已保留。');
    const records = scan.records
      .sort((a, b) => path.basename(a.file).localeCompare(path.basename(b.file)))
      .map(({ value }) => value);
    const tasks = new Set<string>(),
      operations = new Set<string>();
    for (const { record, operationIds } of records) {
      for (const task of record.tasks) {
        if (tasks.has(task.id)) recovery('周计划存在重复任务 ID，原文件已保留。');
        tasks.add(task.id);
      }
      for (const operationId of operationIds) {
        if (operations.has(operationId)) recovery('周计划存在重复操作 ID，原文件已保留。');
        operations.add(operationId);
      }
    }
    return {
      records: records.map((r) => r.record),
      revision: digest(records.map((r) => [r.record.weekKey + '.json', r.hash])),
    };
  }
  private async sourceSnapshot() {
    if (this.visibility) return this.visibility.weeklySources();
    const sources = await loadSources(this.blueprints, this.work);
    return { sources, restrictedWork: new Set<string>(), restrictedBlueprints: new Set<string>() };
  }
  private taskVisible(task: WeeklyTask, view: Awaited<ReturnType<WeeklyPlanStore['sourceSnapshot']>>) {
    return taskLinksPass(
      task,
      (id) => !view.restrictedWork.has(id),
      (id) => !view.restrictedBlueprints.has(id),
    );
  }
  private project(
    snapshot: { records: WeeklyPlanRecord[]; revision: string },
    view: Awaited<ReturnType<WeeklyPlanStore['sourceSnapshot']>>,
    weekKey: string,
    weekNow: string,
  ) {
    requireCompleteSources(view.sources);
    const records = snapshot.records.map((r) => ({
      ...r,
      tasks: r.tasks.filter((task) => this.taskVisible(task, view)),
    }));
    return projectPlan(records, view.sources, weekKey, weekNow, snapshot.revision);
  }
  readSnapshot(): Promise<{ revision: string; records: WeeklyPlanRecord[] }> {
    return this.snapshot(true);
  }
  automationSnapshot(): Promise<{ revision: string; records: WeeklyPlanRecord[] }> {
    return this.queue.run(() => this.snapshot());
  }
  async plannerSnapshot(): Promise<{ revision: string; tasks: WeeklyTask[] }> {
    const { records, revision } = await this.snapshot();
    const view = await this.sourceSnapshot();
    requireCompleteSources(view.sources);
    return { revision, tasks: records.flatMap(({ tasks }) => tasks.filter((task) => this.taskVisible(task, view))) };
  }
  async sources() {
    return (await this.sourceSnapshot()).sources;
  }
  async get(weekKey: string, now = new Date()) {
    week(weekKey);
    return this.project(await this.readSnapshot(), await this.sourceSnapshot(), weekKey, currentWeek(now));
  }
  async quickSearchSummary() {
    return (await this.readSnapshot()).records.map(({ weekKey, goal }) => ({
      id: weekKey,
      title: weekKey + ' ' + goal,
    }));
  }
  async current(now = new Date()) {
    const weekKey = currentWeek(now);
    return this.project(await this.readSnapshot(), await this.sourceSnapshot(), weekKey, weekKey);
  }

  async execute(weekKey: string, value: unknown, now = new Date()): Promise<WeeklyPlanResult> {
    assertFormalWriteAllowed();
    week(weekKey);
    return this.executeCommand(weekKey, request(value), now);
  }

  async createAiTask(
    weekKey: string,
    fields: Omit<Extract<WeeklyPlanCommand, { type: 'create_task' }>, 'type' | 'actualOutput'>,
    aiSource: WeeklyTaskAiSource,
    now = new Date(),
  ): Promise<WeeklyPlanResult> {
    week(weekKey);
    return this.executeCommand(
      weekKey,
      { operationId: aiSource.itemId, command: command({ type: 'create_task', ...fields, actualOutput: '' }) },
      now,
      aiSource,
    );
  }

  private async executeCommand(
    weekKey: string,
    input: Omit<WeeklyPlanRequest, 'baseRevision'> & { baseRevision?: string },
    now: Date,
    aiSource?: WeeklyTaskAiSource,
  ): Promise<WeeklyPlanResult> {
    return this.queue.run(async () => {
      const snapshot = await this.snapshot();
      const requestDigest = digest({ weekKey, command: input.command, aiSource });
      const receipt = snapshot.records.flatMap((r) => r.operations).find((op) => op.operationId === input.operationId);
      if (receipt && receipt.requestDigest !== requestDigest) conflict('此操作 ID 已用于不同请求，请刷新后重试。');
      // An acknowledged retry is checked before revision and before changing any state.
      if (!receipt && !aiSource && input.baseRevision !== snapshot.revision)
        conflict('周计划已被其他操作更新。请保留输入并刷新后重试。');
      const view = await this.sourceSnapshot();
      if (receipt)
        return {
          view: this.project(snapshot, view, weekKey, currentWeek(now)),
          taskIds: receipt.taskIds,
          replayed: true,
        };

      const { sources } = view;
      requireCompleteSources(sources);
      if (aiSource && !sources.blueprints.some(({ id }) => id === aiSource.blueprintId))
        invalid('AI 任务关联的构想不可用，请重新选择。');

      const cmd = input.command;
      const ownerWeek = 'ownerWeek' in cmd ? cmd.ownerWeek : weekKey;
      const filename = path.join(this.directory, ownerWeek + '.json');
      // Read through the common corruption boundary as well as the bounded directory scan.
      const persisted = await readJsonRecord(this.root, filename, (v): v is WeeklyPlanRecord =>
        validRecord(v, ownerWeek),
      );
      const previous = snapshot.records.find((r) => r.weekKey === ownerWeek);
      if (digest(persisted ?? null) !== digest(previous ?? null)) conflict('周计划在读取期间发生变化，请刷新后重试。');
      const record: WeeklyPlanRecord = structuredClone(
        previous ?? {
          schemaVersion: 1,
          weekKey: ownerWeek,
          revision: 0,
          goal: '',
          availableDays: null,
          tasks: [],
          operations: [],
        },
      );
      const at = now.toISOString();
      const taskIds: string[] = [];
      const makeTask = (
        fields: Pick<WeeklyTask, 'title' | 'expectedOutput' | 'actualOutput' | 'estimateDays' | 'links'>,
        scheduledWeek: string,
        parentId?: string,
      ): WeeklyTask => ({
        id: randomUUID(),
        ownerWeek,
        scheduledWeek,
        ...fields,
        status: 'todo',
        ...(parentId ? { parentId } : {}),
        createdAt: at,
        updatedAt: at,
        history: [
          {
            operationId: input.operationId,
            type: 'create_task',
            at,
            fromWeek: scheduledWeek,
            ...(parentId ? { parentId } : {}),
          },
        ],
      });
      if (cmd.type === 'set_week') {
        record.goal = cmd.goal;
        record.availableDays = cmd.availableDays;
      } else if (cmd.type === 'create_task') {
        validateNewLinks(cmd.links, undefined, sources);
        const task = makeTask(
          {
            title: cmd.title,
            expectedOutput: cmd.expectedOutput,
            actualOutput: cmd.actualOutput,
            estimateDays: cmd.estimateDays,
            links: cmd.links,
          },
          weekKey,
        );
        if (aiSource) task.aiSource = aiSource;
        record.tasks.push(task);
        taskIds.push(task.id);
      } else {
        const task = record.tasks.find((t) => t.id === cmd.taskId);
        if (!task || !this.taskVisible(task, view))
          throw new StorageError('WEEKLY_TASK_NOT_FOUND', '没有找到这项周计划任务。', 404);
        if (task.status === 'abandoned' || task.status === 'split')
          conflict('已放弃或已拆分的任务保留为历史，不能再修改。');
        const history: WeeklyTaskHistory = {
          operationId: input.operationId,
          type: cmd.type,
          at,
          fromWeek: task.scheduledWeek,
        };
        taskIds.push(task.id);
        switch (cmd.type) {
          case 'update_task': {
            validateNewLinks(cmd.links, task.links, sources);
            const fields = {
              title: cmd.title,
              expectedOutput: cmd.expectedOutput,
              actualOutput: cmd.actualOutput,
              estimateDays: cmd.estimateDays,
              links: cmd.links,
              status: cmd.status,
            };
            history.changes = Object.fromEntries(
              Object.entries(fields)
                .filter(([key, val]) => JSON.stringify(task[key as keyof WeeklyTask]) !== JSON.stringify(val))
                .map(([key, val]) => [key, { from: task[key as keyof WeeklyTask], to: val }]),
            );
            Object.assign(task, fields);
            break;
          }
          case 'carry_task':
            if (task.status !== 'todo' && task.status !== 'doing') conflict('仅未完成任务可以顺延。');
            if (cmd.targetWeek <= task.scheduledWeek) invalid('顺延目标周必须晚于原计划周。');
            history.toWeek = cmd.targetWeek;
            history.reason = cmd.reason;
            task.scheduledWeek = cmd.targetWeek;
            break;
          case 'abandon_task':
            if (task.status !== 'todo' && task.status !== 'doing') conflict('仅未完成任务可以放弃。');
            history.reason = cmd.reason;
            task.status = 'abandoned';
            break;
          case 'split_task': {
            if (task.status !== 'todo' && task.status !== 'doing') conflict('仅未完成任务可以拆分。');
            if (cmd.children.some((child) => child.scheduledWeek < task.scheduledWeek))
              invalid('拆分子任务不能早于原计划周。');
            const children = cmd.children.map((child) =>
              makeTask(
                {
                  title: child.title,
                  expectedOutput: child.expectedOutput,
                  actualOutput: '',
                  estimateDays: child.estimateDays,
                  links: structuredClone(task.links),
                },
                child.scheduledWeek,
                task.id,
              ),
            );
            history.reason = cmd.reason;
            history.childIds = children.map((t) => t.id);
            history.changes = {
              estimateDays: { from: task.estimateDays, to: children.reduce((n, t) => n + t.estimateDays, 0) },
              targets: children.map((t) => ({ taskId: t.id, weekKey: t.scheduledWeek })),
            };
            task.status = 'split';
            record.tasks.push(...children);
            taskIds.length = 0;
            taskIds.push(...children.map((t) => t.id));
            break;
          }
        }
        task.updatedAt = at;
        task.history.push(history);
      }
      record.revision++;
      record.operations.push({ operationId: input.operationId, requestDigest, taskIds, at });
      if (
        record.tasks.length > 500 ||
        record.operations.length > 5000 ||
        Buffer.byteLength(JSON.stringify(record, null, 2) + '\n') > 2 * 1024 * 1024
      )
        invalid('此周的权威记录已达到任务、操作历史或 2 MiB 容量上限，原文件未更改。');
      try {
        await writeJsonAtomic(filename, record);
        this.metadata?.invalidate('weekly_plan_meta');
      } catch {
        recovery('周计划保存失败，原文件已保留。请检查或恢复后重试同一操作。');
      }
      const nextRecords = snapshot.records
        .filter((r) => r.weekKey !== ownerWeek)
        .concat(record)
        .sort((a, b) => a.weekKey.localeCompare(b.weekKey));
      const revision = digest(nextRecords.map((r) => [r.weekKey + '.json', digest(r)]));
      return {
        view: this.project({ records: nextRecords, revision }, view, weekKey, currentWeek(now)),
        taskIds,
        replayed: false,
      };
    });
  }
}
