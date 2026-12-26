import { createHash } from 'node:crypto';
import { isUuid } from '../storage/record-validators.ts';
import { isSpaceRef } from '../workspaces/context.ts';
import { refKey } from '../workspaces/validation.ts';
import type { ResearchCitation, ResearchPreviewRequest, ResearchTheme } from './types.ts';
import { isDate, isEventId, isObject, isPreviewRequest, isProof, isTheme } from './validation.ts';

export const researchFile = 'state/research/notebook.json';
export const initialRevision = '00000000-0000-4000-8000-000000000000';
export const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

type SourceProof = { ref: ResearchCitation['ref']; fingerprint: string };
export type ResearchSnapshot = {
  request: ResearchPreviewRequest;
  groups: Array<{ id: string; sources: SourceProof[] }>;
};
export type StoredDraft = ResearchSnapshot & { id: string; savedAt: string };
export type ReducedEvent = { id: string; date: string; signatures: string[] };
export type ResearchRecord = {
  schemaVersion: 1;
  revision: string;
  followedThemes: ResearchTheme[];
  reduced: ReducedEvent[];
  drafts: StoredDraft[];
  operations: Array<{ id: string; digest: string }>;
};

const isLocalUuid = (value: unknown): value is string => isUuid(value) && value === value.toLowerCase();

function isDraft(value: unknown): value is StoredDraft {
  if (!isObject(value, ['id', 'savedAt', 'request', 'groups'])) return false;
  const { savedAt, request, groups } = value;
  if (
    !isLocalUuid(value.id) ||
    typeof savedAt !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(savedAt) ||
    !Number.isFinite(Date.parse(savedAt)) ||
    !isPreviewRequest(request) ||
    !Array.isArray(groups) ||
    !groups.length
  )
    return false;
  const ids = new Set<string>();
  const refs = new Set<string>();
  const valid = groups.every((group: unknown) => {
    if (
      !isObject(group, ['id', 'sources']) ||
      !isEventId(group.id) ||
      ids.has(group.id) ||
      !Array.isArray(group.sources) ||
      !group.sources.length
    )
      return false;
    ids.add(group.id);
    return group.sources.every((source: unknown) => {
      if (
        !isObject(source, ['ref', 'fingerprint']) ||
        !isSpaceRef(source.ref) ||
        source.ref.kind !== 'news' ||
        !isProof(source.fingerprint)
      )
        return false;
      const key = refKey(source.ref);
      if (refs.has(key)) return false;
      refs.add(key);
      return true;
    });
  });
  return (
    valid &&
    (request.kind === 'weekly' || (request.eventIds.length === ids.size && request.eventIds.every((id) => ids.has(id))))
  );
}

function unique<T>(items: T[], key: (value: T) => string): boolean {
  return new Set(items.map(key)).size === items.length;
}

export function isResearchRecord(value: unknown): value is ResearchRecord {
  if (!isObject(value, ['schemaVersion', 'revision', 'followedThemes', 'reduced', 'drafts', 'operations']))
    return false;
  const { followedThemes, reduced, drafts, operations } = value;
  return (
    value.schemaVersion === 1 &&
    isLocalUuid(value.revision) &&
    Array.isArray(followedThemes) &&
    followedThemes.every(isTheme) &&
    unique(followedThemes, (theme) => theme) &&
    Array.isArray(reduced) &&
    reduced.every(
      (item: unknown) =>
        isObject(item, ['id', 'date', 'signatures']) &&
        isEventId(item.id) &&
        isDate(item.date) &&
        Array.isArray(item.signatures) &&
        item.signatures.length > 0 &&
        item.signatures.every((value: unknown) => typeof value === 'string' && /^[tu][a-f0-9]{64}$/u.test(value)) &&
        unique(item.signatures, (signature) => signature),
    ) &&
    unique(reduced, (item) => item.id) &&
    Array.isArray(drafts) &&
    drafts.every(isDraft) &&
    unique(drafts, (draft) => draft.id) &&
    Array.isArray(operations) &&
    operations.every(
      (operation: unknown) =>
        isObject(operation, ['id', 'digest']) && isLocalUuid(operation.id) && isProof(operation.digest),
    ) &&
    unique(operations, (operation) => operation.id)
  );
}
