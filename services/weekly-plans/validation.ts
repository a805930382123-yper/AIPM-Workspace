import { StorageError } from '../storage/files.ts';
import { isUuid } from '../storage/record-validators.ts';
import type { WeeklyPlanCommand, WeeklyPlanRecord, WeeklyPlanRequest, WeeklyTaskLinks } from './types.ts';
import { validWeekKey } from './week.ts';

export function invalid(message: string): never {
  throw new StorageError('INVALID_WEEKLY_PLAN', message, 400);
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('数据必须是对象。');
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).some((key) => !allowed.includes(key))) invalid('包含不支持的字段。');
}
function text(value: unknown, max: number, label: string, required = false): string {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim()))
    invalid(`${label}${required ? '不能为空，且' : ''}最多 ${max} 字。`);
  return required ? value.trim() : value;
}
export function week(value: unknown): string {
  if (!validWeekKey(value)) invalid('请选择有效的 ISO 周。');
  return value;
}
function days(value: unknown, min: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > 7 || !Number.isInteger(value * 2))
    invalid(`天数应为 ${min}～7，按 0.5 天填写。`);
  return value;
}
function uuid(value: unknown): string {
  if (!isUuid(value)) invalid('ID 必须是有效的 UUID。');
  return value;
}
const linkKeys = ['blueprintId', 'milestoneId', 'featureId', 'hypothesisId', 'workItemId'] as const;
export function links(value: unknown): WeeklyTaskLinks {
  const row = object(value);
  keys(row, [...linkKeys]);
  const result: WeeklyTaskLinks = {};
  for (const key of linkKeys) if (row[key] !== undefined) result[key] = uuid(row[key]);
  if (!result.blueprintId && (result.milestoneId || result.featureId || result.hypothesisId))
    invalid('请先选择关联产品。');
  return result;
}
function taskFields(row: Record<string, unknown>) {
  return {
    title: text(row.title, 120, '标题', true),
    expectedOutput: text(row.expectedOutput, 4000, '预期产出'),
    actualOutput: text(row.actualOutput, 4000, '实际产出'),
    estimateDays: days(row.estimateDays, 0.5),
    links: links(row.links),
  };
}
export function command(value: unknown): WeeklyPlanCommand {
  const row = object(value);
  const fields = ['title', 'expectedOutput', 'actualOutput', 'estimateDays', 'links'];
  if (row.type === 'set_week') {
    keys(row, ['type', 'goal', 'availableDays']);
    return { type: row.type, goal: text(row.goal, 4000, '周目标'), availableDays: days(row.availableDays, 0) };
  }
  if (row.type === 'create_task') {
    keys(row, ['type', ...fields]);
    return { type: row.type, ...taskFields(row) };
  }
  const ownerWeek = week(row.ownerWeek),
    taskId = uuid(row.taskId);
  switch (row.type) {
    case 'update_task': {
      keys(row, ['type', 'ownerWeek', 'taskId', 'status', ...fields]);
      if (row.status !== 'todo' && row.status !== 'doing' && row.status !== 'done') invalid('任务状态无效。');
      return { type: row.type, ownerWeek, taskId, ...taskFields(row), status: row.status };
    }
    case 'carry_task':
      keys(row, ['type', 'ownerWeek', 'taskId', 'targetWeek', 'reason']);
      return {
        type: row.type,
        ownerWeek,
        taskId,
        targetWeek: week(row.targetWeek),
        reason: text(row.reason, 1000, '原因', true),
      };
    case 'abandon_task':
      keys(row, ['type', 'ownerWeek', 'taskId', 'reason']);
      return { type: row.type, ownerWeek, taskId, reason: text(row.reason, 1000, '原因', true) };
    case 'split_task': {
      keys(row, ['type', 'ownerWeek', 'taskId', 'reason', 'children']);
      if (!Array.isArray(row.children) || row.children.length < 2 || row.children.length > 10)
        invalid('拆分需要 2～10 个子任务。');
      const children = row.children.map((value) => {
        const child = object(value);
        keys(child, ['title', 'expectedOutput', 'estimateDays', 'scheduledWeek']);
        return {
          title: text(child.title, 120, '标题', true),
          expectedOutput: text(child.expectedOutput, 4000, '预期产出'),
          estimateDays: days(child.estimateDays, 0.5),
          scheduledWeek: week(child.scheduledWeek),
        };
      });
      return { type: row.type, ownerWeek, taskId, reason: text(row.reason, 1000, '原因', true), children };
    }
    default:
      return invalid('操作类型无效。');
  }
}
export function request(value: unknown): WeeklyPlanRequest {
  const row = object(value);
  keys(row, ['operationId', 'baseRevision', 'command']);
  if (typeof row.baseRevision !== 'string' || row.baseRevision.length > 256) invalid('快照版本无效，请刷新。');
  return { operationId: uuid(row.operationId), baseRevision: row.baseRevision, command: command(row.command) };
}
function timestamp(value: unknown): boolean {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
}
/** Stored JSON is an untrusted boundary: corrupt history must never be silently discarded. */
export function validRecord(value: unknown, filenameWeek: string): value is WeeklyPlanRecord {
  try {
    const row = object(value);
    keys(row, ['schemaVersion', 'weekKey', 'revision', 'goal', 'availableDays', 'tasks', 'operations']);
    if (
      row.schemaVersion !== 1 ||
      week(row.weekKey) !== filenameWeek ||
      !Number.isSafeInteger(row.revision) ||
      Number(row.revision) < 1
    )
      return false;
    text(row.goal, 4000, '周目标');
    if (row.availableDays !== null) days(row.availableDays, 0);
    if (
      !Array.isArray(row.tasks) ||
      row.tasks.length > 500 ||
      !Array.isArray(row.operations) ||
      row.operations.length > 5000
    )
      return false;
    const ids = new Set<string>(),
      operationIds = new Set<string>();
    for (const item of row.tasks) {
      const task = object(item);
      keys(task, [
        'id',
        'ownerWeek',
        'scheduledWeek',
        'title',
        'expectedOutput',
        'actualOutput',
        'estimateDays',
        'status',
        'links',
        'parentId',
        'createdAt',
        'updatedAt',
        'history',
        'aiSource',
      ]);
      const id = uuid(task.id);
      if (
        ids.has(id) ||
        week(task.ownerWeek) !== filenameWeek ||
        !['todo', 'doing', 'done', 'abandoned', 'split'].includes(String(task.status))
      )
        return false;
      ids.add(id);
      week(task.scheduledWeek);
      taskFields(task);
      if (task.parentId !== undefined) uuid(task.parentId);
      if (!timestamp(task.createdAt) || !timestamp(task.updatedAt) || !Array.isArray(task.history)) return false;
      if (task.aiSource !== undefined) {
        const source = object(task.aiSource);
        keys(source, ['blueprintId', 'runId', 'itemId']);
        if (!isUuid(source.blueprintId) || !isUuid(source.runId) || !isUuid(source.itemId)) return false;
        const creation = object(task.history[0]);
        if (creation.type !== 'create_task' || creation.operationId !== source.itemId) return false;
      }
      for (const item of task.history) {
        const h = object(item);
        keys(h, ['operationId', 'type', 'at', 'fromWeek', 'toWeek', 'reason', 'parentId', 'childIds', 'changes']);
        uuid(h.operationId);
        week(h.fromWeek);
        if (
          !['create_task', 'update_task', 'carry_task', 'abandon_task', 'split_task'].includes(String(h.type)) ||
          !timestamp(h.at)
        )
          return false;
        if (h.toWeek !== undefined) week(h.toWeek);
        if (h.reason !== undefined) text(h.reason, 1000, '原因', true);
        if (h.parentId !== undefined) uuid(h.parentId);
        if (
          h.childIds !== undefined &&
          (!Array.isArray(h.childIds) || h.childIds.length > 10 || !h.childIds.every(isUuid))
        )
          return false;
        if (h.changes !== undefined) object(h.changes);
      }
    }
    for (const item of row.operations) {
      const op = object(item);
      keys(op, ['operationId', 'requestDigest', 'taskIds', 'at']);
      const id = uuid(op.operationId);
      if (
        operationIds.has(id) ||
        typeof op.requestDigest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(op.requestDigest) ||
        !timestamp(op.at) ||
        !Array.isArray(op.taskIds) ||
        !op.taskIds.every(isUuid)
      )
        return false;
      operationIds.add(id);
    }
    return true;
  } catch {
    return false;
  }
}
