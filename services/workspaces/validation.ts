import { StorageError } from '../storage/files.ts';
import { isRecord, isUuid } from '../storage/record-validators.ts';
import { isBusinessMode } from './business.ts';
import { isSpaceRef } from './context.ts';
import {
  spaceLimits,
  type Ask,
  type DraftInput,
  type Mode,
  type SpaceCommand,
  type SpaceRef,
  type Span,
  type Target,
} from './types.ts';

export { spaceLimits } from './types.ts';

export function invalid(message: string): never {
  throw new StorageError('SPACE_INVALID_REQUEST', message, 400);
}

export function spaceUuid(value: unknown): string {
  if (!isUuid(value)) invalid('工作空间、版本或操作 ID 无效。');
  return value.toLowerCase();
}

export const within = (value: unknown, limit: number): value is string =>
  typeof value === 'string' && value.length <= limit;
export const messageText = (value: unknown): value is string => within(value, spaceLimits.message) && !!value.trim();
export function isRecapIds(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((id) => isUuid(id) && id === id.toLowerCase()) &&
    new Set(value).size === value.length
  );
}
export const validLimit = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
export const isMode = (value: unknown): value is Mode =>
  value === 'discuss' || value === 'organize' || value === 'rewrite' || isBusinessMode(value);
export function isTarget(value: unknown): value is Target {
  return (
    isRecord(value) &&
    (value.endpoint === 'primary' || value.endpoint === 'backup') &&
    (value.tier === 'light' || value.tier === 'heavy')
  );
}

export function isDraftInput(value: unknown): value is DraftInput {
  return (
    isRecord(value) &&
    within(value.body, spaceLimits.body) &&
    within(value.questions, spaceLimits.questions) &&
    typeof value.cursor === 'number' &&
    Number.isSafeInteger(value.cursor) &&
    value.cursor >= 0 &&
    value.cursor <= value.body.length
  );
}

export function isSpan(value: unknown): value is Span {
  return (
    isRecord(value) &&
    typeof value.start === 'number' &&
    Number.isSafeInteger(value.start) &&
    value.start >= 0 &&
    typeof value.end === 'number' &&
    Number.isSafeInteger(value.end) &&
    value.end > value.start &&
    value.end <= spaceLimits.body
  );
}

export function refKey(ref: SpaceRef): string {
  return JSON.stringify(ref.kind === 'news' ? [ref.kind, ref.date, ref.section, ref.id] : [ref.kind, ref.id]);
}

export function isRefList(value: unknown): value is SpaceRef[] {
  return (
    Array.isArray(value) &&
    value.length <= spaceLimits.refs &&
    value.every(isSpaceRef) &&
    new Set(value.map(refKey)).size === value.length
  );
}

function fields(value: unknown, allowed: string[]): Record<string, unknown> {
  if (!isRecord(value) || Object.keys(value).some((key) => !allowed.includes(key))) {
    invalid('工作空间请求包含无效字段。');
  }
  return value;
}

function cleanRef(value: unknown): SpaceRef {
  if (!isSpaceRef(value)) invalid('请选择有效的参考来源。');
  const { kind, id } = value;
  return kind === 'news' ? { kind, id, date: value.date, section: value.section } : { kind, id };
}

export function titleText(value: string): string {
  // Truncate whole code points to avoid splitting a character in a generated title.
  const title = value.trim().replace(/\s+/gu, ' ');
  const short = title.slice(0, spaceLimits.title);
  return /[\uD800-\uDBFF]$/u.test(short) ? short.slice(0, -1) : short;
}

export function createInput(value: unknown) {
  const { operationId, idea, ref } = fields(value, ['operationId', 'idea', 'ref']);
  const id = spaceUuid(operationId);
  if (messageText(idea) && ref === undefined) return { operationId: id, idea };
  if (idea === undefined && ref !== undefined) return { operationId: id, ref: cleanRef(ref) };
  invalid('请写一句想法或选择一项现有来源。');
}

export function commandInput(value: unknown): { revision: string; operationId: string; command: SpaceCommand } {
  const input = fields(value, ['revision', 'operationId', 'command']);
  const revision = spaceUuid(input.revision);
  const operationId = spaceUuid(input.operationId);
  const command = input.command;
  if (!isRecord(command)) invalid('请选择有效的工作空间操作。');
  const { type } = command;
  switch (type) {
    case 'save': {
      const { draft } = fields(command, ['type', 'draft']);
      const checked = fields(draft, ['body', 'questions', 'cursor']);
      if (!isDraftInput(checked)) invalid('请检查正文、未决问题和编辑位置。');
      const { body, questions, cursor } = checked;
      return { revision, operationId, command: { type, draft: { body, questions, cursor } } };
    }
    case 'rename': {
      const { title } = fields(command, ['type', 'title']);
      if (!within(title, spaceLimits.title) || !title.trim()) invalid('请输入 120 字以内的标题。');
      return { revision, operationId, command: { type, title: titleText(title) } };
    }
    case 'note': {
      const { text, localMode } = fields(command, ['type', 'text', 'localMode']);
      if (!messageText(text)) invalid('请输入 4,000 字以内的本机记录。');
      if (localMode !== undefined && !isBusinessMode(localMode)) invalid('请选择有效的本机业务工具。');
      return { revision, operationId, command: { type, text, ...(localMode === undefined ? {} : { localMode }) } };
    }
    case 'attach':
    case 'detach':
      return { revision, operationId, command: { type, ref: cleanRef(fields(command, ['type', 'ref']).ref) } };
    case 'limit': {
      const { limit } = fields(command, ['type', 'limit']);
      if (!validLimit(limit)) invalid('调用次数上限必须为非负整数或空。');
      return { revision, operationId, command: { type, limit } };
    }
    case 'adopt':
      return {
        revision,
        operationId,
        command: { type, messageId: spaceUuid(fields(command, ['type', 'messageId']).messageId) },
      };
    case 'adoptRecap': {
      const { recapIds, messageId } = fields(command, ['type', 'recapIds', 'messageId']);
      if (!isRecapIds(recapIds)) invalid('请选择本空间需要整理的轮次。');
      return {
        revision,
        operationId,
        command: { type, recapIds, ...(messageId === undefined ? {} : { messageId: spaceUuid(messageId) }) },
      };
    }
    default:
      invalid('不支持的工作空间操作。');
  }
}

function parseAsk(value: unknown): Ask {
  const { mode, target, text, refs, history, selection, recapIds } = fields(value, [
    'mode',
    'target',
    'text',
    'refs',
    'history',
    'selection',
    'recapIds',
  ]);
  const checkedTarget = fields(target, ['endpoint', 'tier']);
  if (
    !isMode(mode) ||
    !isTarget(checkedTarget) ||
    !within(text, spaceLimits.message) ||
    (!isBusinessMode(mode) && recapIds === undefined && !text.trim()) ||
    !isRefList(refs) ||
    typeof history !== 'boolean'
  ) {
    invalid('请检查讨论任务、模型、文字和本轮参考来源。');
  }
  const ask: Ask = {
    mode,
    target: { endpoint: checkedTarget.endpoint, tier: checkedTarget.tier },
    text,
    refs: refs.map(cleanRef),
    history,
  };
  if (recapIds !== undefined) {
    if (
      mode !== 'organize' ||
      !isRecapIds(recapIds) ||
      text !== '' ||
      refs.length ||
      history ||
      selection !== undefined
    ) {
      invalid('多轮提炼只使用所选的已保存讨论，其他材料请先整理或单独发起。');
    }
    ask.recapIds = recapIds;
  }
  if (mode === 'rewrite' || (mode === 'review' && selection !== undefined)) {
    const span = fields(selection, ['start', 'end']);
    if (!isSpan(span)) invalid('请选择有效的草稿选段。');
    ask.selection = { start: span.start, end: span.end };
  } else if (selection !== undefined) invalid('选区只适用于选段改写和深度评审。');
  return ask;
}

export function previewInput(value: unknown) {
  const { revision, ask } = fields(value, ['revision', 'ask']);
  return { revision: spaceUuid(revision), ask: parseAsk(ask) };
}

export function askInput(value: unknown) {
  const { revision, ask, proof, operationId } = fields(value, ['revision', 'ask', 'proof', 'operationId']);
  if (!within(proof, 256) || !proof) invalid('请重新预览模型发送内容。');
  return { revision: spaceUuid(revision), ask: parseAsk(ask), proof, operationId: spaceUuid(operationId) };
}

export function exportInput(value: unknown): string {
  return spaceUuid(fields(value, ['revision']).revision);
}
