import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isRecord, isUuid } from '../storage/record-validators.ts';
import type { InsightBlueprintLink } from './insights-types.ts';

type Stage = 'prepared' | 'committed_primary' | 'applied' | 'aborted' | 'conflict';
type OperationBase = { operationId: string; requestDigest: string; stage: Stage; updatedAt: string };
export type HiddenTarget = { id: string; expectedRevision: number };
export type InsightOperation = OperationBase &
  (
    | {
        kind: 'merge';
        targetId: string;
        targetBeforeRevision: number;
        expectedTargetSha256: string;
        sourceBeforeRevisions: Record<string, number>;
      }
    | {
        kind: 'split';
        originalId: string;
        newInsightId: string;
        originalBeforeRevision: number;
        expectedNewSha256: string;
        expectedOriginalSha256: string;
        keepWorkItemIds: string[];
        keepRawIds: string[];
      }
    | {
        kind: 'link-blueprint' | 'start-verification';
        insightId: string;
        insightBeforeRevision: number;
        expectedInsightSha256: string;
        expectedBlueprintSha256: string;
        expectedWorkItemSha256?: string;
        link: InsightBlueprintLink;
        businessRawIds: string[];
        memberRawHistory: Record<string, string[]>;
        directRawHistory: string[];
      }
    | { kind: 'prune-hidden'; targets: HiddenTarget[]; hiddenBatchToken: string }
  );

export const isRevision = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
export const uuidList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(isUuid) && new Set(value).size === value.length;
export function validMemberRawHistory(value: unknown): value is Record<string, string[]> {
  return isRecord(value) && Object.entries(value).every(([member, ids]) => isUuid(member) && uuidList(ids));
}

export const instant = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
export const sha = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export function validLink(value: unknown): value is InsightBlueprintLink {
  return (
    isRecord(value) &&
    isUuid(value.blueprintId) &&
    (value.painId === undefined || isUuid(value.painId)) &&
    (value.verificationWorkItemId === undefined || isUuid(value.verificationWorkItemId)) &&
    instant(value.linkedAt)
  );
}

export function validInsightOperation(value: unknown, id: string): value is InsightOperation {
  if (
    !isRecord(value) ||
    !isUuid(id) ||
    value.operationId !== id ||
    !sha(value.requestDigest) ||
    !instant(value.updatedAt) ||
    !['prepared', 'committed_primary', 'applied', 'aborted', 'conflict'].includes(String(value.stage))
  )
    return false;
  switch (value.kind) {
    case 'merge':
      return (
        isUuid(value.targetId) &&
        isRevision(value.targetBeforeRevision) &&
        sha(value.expectedTargetSha256) &&
        isRecord(value.sourceBeforeRevisions) &&
        Object.entries(value.sourceBeforeRevisions).every(
          ([key, revision]) => isUuid(key) && key !== value.targetId && isRevision(revision),
        )
      );
    case 'split':
      return (
        isUuid(value.originalId) &&
        isUuid(value.newInsightId) &&
        value.originalId !== value.newInsightId &&
        isRevision(value.originalBeforeRevision) &&
        sha(value.expectedNewSha256) &&
        sha(value.expectedOriginalSha256) &&
        uuidList(value.keepWorkItemIds) &&
        uuidList(value.keepRawIds)
      );
    case 'link-blueprint':
    case 'start-verification':
      return (
        isUuid(value.insightId) &&
        isRevision(value.insightBeforeRevision) &&
        validLink(value.link) &&
        sha(value.expectedInsightSha256) &&
        sha(value.expectedBlueprintSha256) &&
        uuidList(value.businessRawIds) &&
        validMemberRawHistory(value.memberRawHistory) &&
        uuidList(value.directRawHistory) &&
        (value.kind === 'link-blueprint' ||
          (isUuid(value.link.painId) && isUuid(value.link.verificationWorkItemId) && sha(value.expectedWorkItemSha256)))
      );
    case 'prune-hidden':
      return (
        sha(value.hiddenBatchToken) &&
        Array.isArray(value.targets) &&
        value.targets.every((t: unknown) => isRecord(t) && isUuid(t.id) && isRevision(t.expectedRevision))
      );
    default:
      return false;
  }
}

export const jsonBytes = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export const jsonSha = (value: unknown) => hash(jsonBytes(value));

export async function diskSha(file: string) {
  try {
    return hash(await readFile(file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}
