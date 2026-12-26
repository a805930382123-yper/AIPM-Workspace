import { hasNamedAnswerEntity } from '../search/knowledge-retrieval.ts';
import { StorageError } from '../storage/files.ts';
import { isRecord, isUuid } from '../storage/record-validators.ts';
import { isSpaceRef } from '../workspaces/context.ts';
import { memoryCustomerClues } from './customer.ts';
import { memoryLimits, type MemoryRequest } from './types.ts';

export function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export const localId = (value: unknown): value is string => isUuid(value) && value === value.toLowerCase();
export const isDigest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
export const isMemoryText = (value: unknown, max: number): value is string =>
  typeof value === 'string' &&
  value.length <= max &&
  value === value.trim() &&
  value !== '' &&
  !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value);

export const isPersonalText = (value: unknown): value is string =>
  isMemoryText(value, memoryLimits.preference) &&
  isCustomerFree(value) &&
  !hasNamedAnswerEntity(value.replace(/客户|经销商|合作方/gu, '')) &&
  !/\b(?:client|customer|distributor|partner)\s*(?:[:#]|["“]|[a-z]+[0-9])[\s\S]/iu.test(value.normalize('NFKC'));

export const isProductName = (value: unknown): value is string =>
  isMemoryText(value, memoryLimits.product) &&
  /^[\p{L}\p{N}][\p{L}\p{N} _·+&().（）・-]*$/u.test(value) &&
  isCustomerFree(value);

function isCustomerFree(text: string): boolean {
  const { names, uncertain } = memoryCustomerClues(text);
  return !uncertain && names.size === 0;
}

function invalid(message = '请检查记忆请求的字段与格式。'): never {
  throw new StorageError('MEMORY_INVALID_REQUEST', message, 400);
}

export function memorySpaceId(value: unknown): string {
  if (!isUuid(value)) invalid('请选择有效的工作空间。');
  return value.toLowerCase();
}

export function readMemoryRequest(value: unknown): MemoryRequest {
  if (
    !isRecord(value) ||
    !fields(value, ['revision', 'operationId', 'command', ...(Object.hasOwn(value, 'spaceId') ? ['spaceId'] : [])])
  )
    invalid();
  const { operationId, revision, command } = value;
  if (!isUuid(operationId) || !isUuid(revision) || !isRecord(command)) invalid();
  const spaceId = Object.hasOwn(value, 'spaceId') ? memorySpaceId(value.spaceId) : undefined;
  const input = { operationId: operationId.toLowerCase(), revision: revision.toLowerCase(), spaceId };
  const { type, id, ref, paused } = command;
  const text = typeof command.text === 'string' ? command.text.trim() : undefined;
  switch (type) {
    case 'add-preference':
    case 'edit-preference':
      if (!fields(command, ['type', 'text', ...(type === 'edit-preference' ? ['id'] : [])])) invalid();
      if (!isPersonalText(text)) invalid('个人记忆只保存一句通用工作偏好，请去掉客户、组织或项目详情。');
      if (type === 'add-preference') return { ...input, command: { type, text } };
      if (isUuid(id)) return { ...input, command: { type, id: id.toLowerCase(), text } };
      break;
    case 'accept-candidate':
    case 'reject-candidate':
      if (spaceId && fields(command, ['type', 'id']) && typeof id === 'string' && /^[a-z-]{1,48}$/u.test(id))
        return { ...input, command: { type, id } };
      break;
    case 'add-experience':
      if (
        spaceId &&
        fields(command, ['type', 'ref', 'text']) &&
        isSpaceRef(ref) &&
        isMemoryText(text, memoryLimits.experience)
      ) {
        const source =
          ref.kind === 'news'
            ? { kind: ref.kind, id: ref.id, date: ref.date, section: ref.section }
            : { kind: ref.kind, id: ref.id };
        return { ...input, command: { type, ref: source, text } };
      }
      break;
    case 'edit-experience':
      if (
        spaceId &&
        fields(command, ['type', 'id', 'text']) &&
        isUuid(id) &&
        isMemoryText(text, memoryLimits.experience)
      )
        return { ...input, command: { type, id: id.toLowerCase(), text } };
      break;
    case 'pause-preference':
    case 'pause-experience':
      if (
        (spaceId || type === 'pause-preference') &&
        fields(command, ['type', 'id', 'paused']) &&
        isUuid(id) &&
        typeof paused === 'boolean'
      )
        return { ...input, command: { type, id: id.toLowerCase(), paused } };
      break;
    case 'delete-preference':
    case 'delete-experience':
      if ((spaceId || type === 'delete-preference') && fields(command, ['type', 'id']) && isUuid(id))
        return { ...input, command: { type, id: id.toLowerCase() } };
      break;
    case 'set-product-scope': {
      const product = typeof command.product === 'string' ? command.product.trim() : command.product;
      if (spaceId && fields(command, ['type', 'product']) && (product === null || isProductName(product)))
        return { ...input, command: { type, product } };
      break;
    }
    case 'set-paused':
      if (fields(command, ['type', 'paused']) && typeof paused === 'boolean')
        return { ...input, command: { type, paused } };
      break;
  }
  return invalid();
}
