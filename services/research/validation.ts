import { validNewsDate } from '../news/service.ts';
import { StorageError } from '../storage/files.ts';
import { isRecord, isUuid } from '../storage/record-validators.ts';
import {
  researchSelectionLimit,
  researchThemes,
  type ResearchCommand,
  type ResearchCommandInput,
  type ResearchPreviewRequest,
} from './types.ts';

export const isDate = (value: unknown): value is string => typeof value === 'string' && validNewsDate(value);
export const isProof = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
export const isEventId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{32}$/u.test(value);
export const isTheme = (value: unknown): value is keyof typeof researchThemes =>
  typeof value === 'string' && Object.hasOwn(researchThemes, value);

export const isObject = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  isRecord(value) && Object.keys(value).every((key) => keys.includes(key));

function invalid(): never {
  throw new StorageError('RESEARCH_INVALID_REQUEST', '请检查资讯研究操作、日期与所选事件。', 400);
}

export function isPreviewRequest(value: unknown): value is ResearchPreviewRequest {
  return (
    isObject(value, ['kind', 'date', 'eventIds']) &&
    isDate(value.date) &&
    ((value.kind === 'weekly' && !Object.hasOwn(value, 'eventIds')) ||
      (value.kind === 'deep' &&
        Array.isArray(value.eventIds) &&
        value.eventIds.length > 0 &&
        value.eventIds.length <= researchSelectionLimit &&
        value.eventIds.every(isEventId) &&
        new Set(value.eventIds).size === value.eventIds.length))
  );
}

export function previewInput(value: unknown): ResearchPreviewRequest {
  if (!isPreviewRequest(value)) invalid();
  return value.kind === 'weekly'
    ? { kind: 'weekly', date: value.date }
    : { kind: 'deep', date: value.date, eventIds: [...value.eventIds].sort() };
}

export function viewInput(value: unknown, today: string, headlines = false): { date: string; spaceId?: string } {
  if (!isObject(value, headlines ? ['date'] : ['date', 'spaceId'])) invalid();
  const { date = today, spaceId } = value;
  if (!isDate(date) || (spaceId !== undefined && !isUuid(spaceId))) invalid();
  return { date, spaceId: spaceId?.toLowerCase() };
}

export function draftInput(id: unknown, query: unknown): { id: string; markdown: boolean } {
  if (!isUuid(id) || !isObject(query, ['format']) || (query.format !== undefined && query.format !== 'markdown'))
    invalid();
  return { id: id.toLowerCase(), markdown: query.format === 'markdown' };
}

function commandFields(value: unknown): ResearchCommand {
  if (!isRecord(value)) invalid();
  const { type } = value;
  switch (type) {
    case 'follow':
    case 'unfollow':
      if (isObject(value, ['type', 'theme']) && isTheme(value.theme)) return { type, theme: value.theme };
      break;
    case 'reduce':
    case 'restore':
      if (isObject(value, ['type', 'eventId']) && isEventId(value.eventId)) return { type, eventId: value.eventId };
      break;
    case 'save':
      if (isObject(value, ['type', 'request', 'proof']) && isProof(value.proof))
        return { type, request: previewInput(value.request), proof: value.proof };
      break;
    case 'delete':
      if (isObject(value, ['type', 'draftId']) && isUuid(value.draftId))
        return { type, draftId: value.draftId.toLowerCase() };
      break;
  }
  return invalid();
}

export function commandInput(value: unknown, today: string): ResearchCommandInput {
  if (!isObject(value, ['revision', 'operationId', 'command', 'date', 'spaceId'])) invalid();
  const { revision, operationId, command, date, spaceId } = value;
  if (!isUuid(revision) || !isUuid(operationId)) invalid();
  return {
    ...viewInput({ date, spaceId }, today),
    revision: revision.toLowerCase(),
    operationId: operationId.toLowerCase(),
    command: commandFields(command),
  };
}
