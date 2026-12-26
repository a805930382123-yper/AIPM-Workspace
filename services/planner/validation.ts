import { StorageError } from '../storage/files.ts';
import { isRecord, isUuid } from '../storage/record-validators.ts';
import type { PlannerCommand, PlannerItem, PlannerRequest } from './types.ts';
import type { WecomResult } from './wecom-types.ts';

export const plannerDirectory = 'state/planner';
export const plannerFilename = 'calendar.json';
export const dayMs = 86_400_000;

export type LocalEntry = Pick<PlannerItem, 'id' | 'title' | 'time' | 'kind' | 'completedAt'> & {
  date: string | null;
  wecom?: ({ key: string; fingerprint?: never } | { key?: never; fingerprint: string }) & { protected?: true };
};
export type PlannerEntry = LocalEntry | { id: string; date: string; title?: never };
type PlannerReceipt = { operationId: string; digest: string } & (
  { id?: string; wecom?: never } | { id?: never; wecom: Omit<WecomResult, 'replayed'> }
);
export type PlannerRecord = {
  schemaVersion: 1 | 2;
  revision: string;
  entries: PlannerEntry[];
  operations: PlannerReceipt[];
};

export function invalid(message: string): never {
  throw new StorageError('INVALID_PLANNER', message, 400);
}

export function isDate(value: unknown): value is string {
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

export function isKind(value: unknown): value is PlannerItem['kind'] {
  return value === 'task' || value === 'meeting';
}

export function isTitle(value: unknown): value is string {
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

export function fields(row: Record<string, unknown>, allowed: string[]) {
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
    (value.schemaVersion !== 1 && value.schemaVersion !== 2) ||
    !isUuid(value.revision) ||
    !Array.isArray(value.entries) ||
    !Array.isArray(value.operations)
  )
    return false;
  const extended = value.schemaVersion === 2;
  const ids = new Set<string>();
  const sourceKeys = new Set<string>();
  for (const entry of value.entries) {
    if (!isRecord(entry) || !isItemId(entry.id) || ids.has(entry.id)) return false;
    ids.add(entry.id);
    if (entry.id.startsWith('weekly:')) {
      if (Object.keys(entry).length !== 2 || !isDate(entry.date)) return false;
      continue;
    }
    const imported = entry.wecom !== undefined;
    if (
      Object.keys(entry).length !== (imported ? 7 : 6) ||
      !(isDate(entry.date) || (imported && entry.date === null && entry.completedAt === null)) ||
      !isTitle(entry.title) ||
      !isTime(entry.time) ||
      !isKind(entry.kind) ||
      !isCompletion(entry.completedAt)
    )
      return false;
    if (imported) {
      const metadata = entry.wecom;
      if (
        !extended ||
        !isRecord(metadata) ||
        Object.keys(metadata).some((key) => key !== 'key' && key !== 'fingerprint' && key !== 'protected') ||
        (metadata.protected !== undefined && metadata.protected !== true)
      )
        return false;
      if (metadata.key !== undefined) {
        if (!isDigest(metadata.key) || metadata.fingerprint !== undefined || sourceKeys.has(metadata.key)) return false;
        sourceKeys.add(metadata.key);
      } else if (!isDigest(metadata.fingerprint)) return false;
    }
  }
  const operations = new Set<string>();
  for (const receipt of value.operations) {
    if (
      !isRecord(receipt) ||
      Object.keys(receipt).length !== (receipt.id === undefined && receipt.wecom === undefined ? 2 : 3) ||
      !isUuid(receipt.operationId) ||
      operations.has(receipt.operationId) ||
      !isDigest(receipt.digest) ||
      (receipt.id !== undefined && !isItemId(receipt.id))
    )
      return false;
    if (receipt.wecom !== undefined) {
      const result = receipt.wecom;
      if (!extended || receipt.id !== undefined || !isRecord(result) || Object.keys(result).length !== 5) return false;
      if (
        ![result.added, result.updated, result.removed, result.pending, result.skipped].every(
          (count) => typeof count === 'number' && Number.isSafeInteger(count) && count >= 0,
        )
      )
        return false;
    }
    operations.add(receipt.operationId);
  }
  return true;
}

export function isDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);
}
