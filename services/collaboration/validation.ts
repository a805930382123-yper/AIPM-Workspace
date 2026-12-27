import type { RootContent } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { StorageError } from '../storage/files.ts';
import { isRecord, isUuid } from '../storage/record-validators.ts';
import { isRefList, isTarget, spaceLimits } from '../workspaces/validation.ts';
import {
  deliverableKinds,
  perspectives,
  type CollaborationInput,
  type DeliverableKind,
  type HandoffTarget,
  type SavedDeliverable,
} from './types.ts';

export const markdownLimit = 60_000;
export const invalid = () => new StorageError('COLLABORATION_INVALID_REQUEST', '请检查本轮选择和操作参数。', 400);
export const conflict = (message = '内容、版本或额度已有变化，请重新核对。') =>
  new StorageError('COLLABORATION_CONFLICT', message, 409);
export const forbidden = () =>
  new StorageError('COLLABORATION_FORBIDDEN', '当前空间、资料范围或授权已变化，相关内容已保护。', 403);

export const isDigest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
export const isId = (value: unknown): value is string => isUuid(value) && value === value.toLowerCase();
export const isKind = (value: unknown): value is DeliverableKind => deliverableKinds.some((kind) => kind === value);
export const isHandoffTarget = (value: unknown): value is HandoffTarget => value === 'feishu' || value === 'developer';
export const validText = (value: unknown, size: number): value is string =>
  typeof value === 'string' && value.length <= size && !value.includes('\0');
export const validMarkdown = (value: unknown): value is string => validText(value, markdownLimit) && !!value.trim();

export function assertSafeMarkdown(markdown: string) {
  const pending: RootContent[] = [...fromMarkdown(markdown).children];
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.type === 'image' || node.type === 'imageReference' || node.type === 'html') {
      throw new StorageError(
        'COLLABORATION_MARKDOWN_EMBED',
        '成果含图片嵌入或 HTML 标签，可能自动加载资源。请改用纯文本或普通链接。',
        400,
      );
    }
    if ('children' in node) for (const child of node.children) pending.push(child);
  }
}
export const validMoment = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length === 24 &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;

export function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export function fields(value: unknown, keys: string[]) {
  if (!exact(value, keys)) throw invalid();
  return value;
}

export function id(value: unknown) {
  if (!isId(value)) throw invalid();
  return value;
}

function isChoiceList<T extends string>(value: unknown, allowed: readonly T[]): value is T[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= allowed.length &&
    new Set(value).size === value.length &&
    value.every((choice) => allowed.some((item) => item === choice))
  );
}

export function isCollaborationInput(value: unknown): value is CollaborationInput {
  return (
    exact(value, ['text', 'useLastNote', 'useDraft', 'useQuestions', 'refs', 'kinds', 'perspectives', 'target']) &&
    validText(value.text, spaceLimits.message) &&
    typeof value.useLastNote === 'boolean' &&
    typeof value.useDraft === 'boolean' &&
    typeof value.useQuestions === 'boolean' &&
    isRefList(value.refs) &&
    isChoiceList(value.kinds, deliverableKinds) &&
    isChoiceList(value.perspectives, perspectives) &&
    ((exact(value.target, ['method']) && value.target.method === 'local') ||
      (exact(value.target, ['method', 'model']) &&
        value.target.method === 'model' &&
        exact(value.target.model, ['endpoint', 'tier']) &&
        isTarget(value.target.model)))
  );
}

export function isSavedDeliverable(value: unknown): value is SavedDeliverable {
  return exact(value, ['kind', 'revision']) && isKind(value.kind) && isId(value.revision);
}
