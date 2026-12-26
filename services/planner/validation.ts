import { StorageError } from '../storage/files.ts';
import { isRecord, isUuid } from '../storage/record-validators.ts';
import type { PlannerCommand, PlannerItem, PlannerRequest } from './types.ts';

export const plannerDirectory = 'state/planner';
export const plannerFilename = 'calendar.json';
export const dayMs = 86_400_000;

type LocalEntry = Pick<PlannerItem, 'id' | 'date' | 'title' | 'time' | 'kind' | 'completedAt'>;
export type PlannerEntry = LocalEntry | { id: string; date: string; title?: never };
type PlannerReceipt = { operationId: string; digest: string; id?: string };
export type PlannerRecord = {
  schemaVersion: 1;
  revision: string;
  entries: PlannerEntry[];
  operations: PlannerReceipt[];
};

export function invalid(message: string): never {
  throw new StorageError('INVALID_PLANNER', message, 400);
}

function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === value;
}

export function plannerDate(value: unknown): string {
  if (!isDate(value)) invalid('请选择有效的日历日期。');
  return value;
}

function isTime(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value));
}

function isKind(value: unknown): value is PlannerItem['kind'] {
  return value === 'task' || value === 'meeting';
}

function isTitle(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 120 && !!value.trim();
}

function isCompletion(value: unknown): value is string | null {
  if (value === null) return true;
  if (typeof value !== 'string') return false;
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) && new Date(stamp).toISOString() === value;
}

function isItemId(value: unknown): value is string {
  return isUuid(value) || (typeof value === 'string' && value.startsWith('weekly:') && isUuid(value.slice(7)));
}

function fields(row: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(row).some((key) => !allowed.includes(key))) invalid('排期请求包含不支持的字段。');
}

function command(value: unknown): PlannerCommand {
  if (!isRecord(value)) invalid('请提供排期操作。');
  const { type, id } = value;
  if (type === 'create' || type === 'edit') {
    fields(value, ['type', 'title', 'date', 'time', 'kind', ...(type === 'edit' ? ['id'] : [])]);
    const { title, date } = value;
    const time = type === 'create' && value.time === undefined ? null : value.time;
    const kind = type === 'create' && value.kind === undefined ? 'task' : value.kind;
    if (!isTitle(title) || !isTime(time) || !isKind(kind)) invalid('请检查标题、时间和事项类型。');
    const input = { title: title.trim(), date: plannerDate(date), time, kind };
    if (type === 'create') return { type, ...input };
    if (!isUuid(id)) invalid('请选择有效的个人安排。');
    return { type, id, ...input };
  }
  if (type === 'order') {
    fields(value, ['type', 'date', 'ids']);
    const { ids } = value;
    if (!Array.isArray(ids) || !ids.every(isItemId) || new Set(ids).size !== ids.length)
      invalid('请提供该日所有未完成安排的顺序。');
    return { type, date: plannerDate(value.date), ids };
  }
  if (!isItemId(id)) invalid('请选择有效的安排。');
  switch (type) {
    case 'move': {
      fields(value, ['type', 'id', 'date', 'confirmCarry']);
      const { confirmCarry } = value;
      if (confirmCarry !== undefined && typeof confirmCarry !== 'boolean') invalid('请明确确认跨周顺延。');
      return { type, id, date: plannerDate(value.date), ...(confirmCarry ? { confirmCarry } : {}) };
    }
    case 'remove':
      fields(value, ['type', 'id']);
      return { type, id };
    case 'complete':
      fields(value, ['type', 'id', 'done']);
      if (typeof value.done !== 'boolean') invalid('请明确是否完成。');
      return { type, id, done: value.done };
  }
  invalid('不支持的排期操作。');
}

function isRevision(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}

export function plannerRequest(value: unknown): PlannerRequest {
  if (!isRecord(value)) invalid('请提供排期请求。');
  fields(value, ['baseRevision', 'baseWeeklyRevision', 'operationId', 'command']);
  const { baseRevision, baseWeeklyRevision, operationId } = value;
  if (!isRevision(baseRevision) || (baseWeeklyRevision !== null && !isRevision(baseWeeklyRevision)))
    invalid('排期版本无效。请刷新后重试。');
  if (!isUuid(operationId)) invalid('操作 ID 必须是有效的 UUID。');
  return { baseRevision, baseWeeklyRevision, operationId: operationId.toLowerCase(), command: command(value.command) };
}

export function isPlannerRecord(value: unknown): value is PlannerRecord {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 4 ||
    value.schemaVersion !== 1 ||
    !isUuid(value.revision) ||
    !Array.isArray(value.entries) ||
    !Array.isArray(value.operations)
  )
    return false;
  const ids = new Set<string>();
  for (const entry of value.entries) {
    if (!isRecord(entry) || !isItemId(entry.id) || ids.has(entry.id) || !isDate(entry.date)) return false;
    ids.add(entry.id);
    if (entry.id.startsWith('weekly:')) {
      if (Object.keys(entry).length !== 2) return false;
    } else if (
      Object.keys(entry).length !== 6 ||
      !isTitle(entry.title) ||
      !isTime(entry.time) ||
      !isKind(entry.kind) ||
      !isCompletion(entry.completedAt)
    )
      return false;
  }
  const operations = new Set<string>();
  for (const receipt of value.operations) {
    if (
      !isRecord(receipt) ||
      Object.keys(receipt).length !== (receipt.id === undefined ? 2 : 3) ||
      !isUuid(receipt.operationId) ||
      operations.has(receipt.operationId) ||
      typeof receipt.digest !== 'string' ||
      !/^[0-9a-f]{64}$/u.test(receipt.digest) ||
      (receipt.id !== undefined && !isItemId(receipt.id))
    )
      return false;
    operations.add(receipt.operationId);
  }
  return true;
}
