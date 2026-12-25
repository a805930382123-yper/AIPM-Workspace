import path from 'node:path';
import { isNoteHash, isOffset, isRawId, isRecord, isTimestamp, noteHash } from '../raw/notes.ts';
import { blockIdPattern, isAutoBlockLedger, type AutoBlockLedger } from './auto-blocks.ts';
import { parseWikiMarkdown } from './store.ts';

export const autoCommitDirectory = 'state/wiki-auto-commits';
export const autoActions = ['create', 'update', 'link', 'noop', 'deferred'] as const;
export const autoStatuses = [
  'idle',
  'disabled_mode',
  'queued',
  'running',
  'ready',
  'partial',
  'deferred',
  'failed',
  'rolled_back',
] as const;
export type WikiMaintenanceStatus = (typeof autoStatuses)[number];
export type WikiAutoAction = (typeof autoActions)[number];
export type WikiAutoEvidence = { quote: string } & (
  { source: 'raw'; start: number; end: number } | { source: 'pdf_scan'; pageNumber: number }
);
export type WikiAutoChange = {
  changeId: string;
  action: WikiAutoAction;
  targetWikiId: string | null;
  baseRevision: number | null;
  targetRevision?: number;
  blockIds: string[];
  status: 'applied' | 'pending' | 'noop' | 'deferred';
  deferredReason?: string;
  suggestion?: string;
  evidence: WikiAutoEvidence[];
};
export type WikiMaintenanceOutcome = {
  operationId: string;
  authorizationMode: 'auto_approved';
  policyVersion: 1;
  rawId: string;
  rawTitle: string;
  status: WikiMaintenanceStatus;
  actions: WikiAutoChange[];
  action: WikiAutoAction;
  targetWikiId?: string;
  targetRevision?: number;
  blockIds?: string[];
  conflictReason?: string;
  sourceRawIds: string[];
  targetPages: { id: string; title: string; revision: number }[];
  summary: string;
  rollbackAvailable: boolean;
  rolledBackAt: string | null;
  createdAt: string;
  completedAt: string | null;
};
export type AutoPageChange = {
  targetWikiId: string;
  beforePage: string | null;
  afterPage: string;
  afterPageDigest: string;
  afterBodySha256: string;
  baseRevision: number | null;
  afterRevision: number;
  beforeBlocks: AutoBlockLedger | null;
  afterBlocks: AutoBlockLedger | null;
  phase: 'prepared' | 'applied' | 'reverted';
};
export type AutoCommit = {
  operationId: string;
  authorizationMode: 'auto_approved';
  policyVersion: 1;
  policyRevision: number;
  rawId: string;
  rawTitle: string;
  rawSha256: string;
  bodyRevision: number;
  noteDigest: string;
  scopeDigest: string;
  sourceRawIds: string[];
  createdAt: string;
  completedAt: string | null;
  rolledBackAt: string | null;
  rollbackStartedAt: string | null;
  pausedReason: string | null;
  rollbackConflicts?: string[];
  changes: WikiAutoChange[];
  phases: AutoPageChange[];
};

export const autoCommitPath = (root: string, id: string) => path.join(root, autoCommitDirectory, id + '.json');
const nullableTime = (value: unknown) => value === null || isTimestamp(value);
const topicTypes = ['concept', 'entity', 'business_process', 'metric', 'synthesis'];

export function isAutoCommit(value: unknown, id: string): value is AutoCommit {
  if (
    !isRawId(id) ||
    !isRecord(value) ||
    value.operationId !== id ||
    value.authorizationMode !== 'auto_approved' ||
    value.policyVersion !== 1 ||
    !isOffset(value.policyRevision) ||
    value.policyRevision === 0 ||
    !isRawId(value.rawId) ||
    typeof value.rawTitle !== 'string' ||
    !isNoteHash(value.rawSha256) ||
    !isOffset(value.bodyRevision) ||
    !isNoteHash(value.noteDigest) ||
    !isNoteHash(value.scopeDigest) ||
    !Array.isArray(value.sourceRawIds) ||
    !value.sourceRawIds.every(isRawId) ||
    !value.sourceRawIds.includes(value.rawId) ||
    !isTimestamp(value.createdAt) ||
    !nullableTime(value.completedAt) ||
    !nullableTime(value.rolledBackAt) ||
    !nullableTime(value.rollbackStartedAt) ||
    (value.pausedReason !== null && typeof value.pausedReason !== 'string') ||
    !Array.isArray(value.changes) ||
    value.changes.length > 40 ||
    !Array.isArray(value.phases) ||
    value.phases.length > 40
  )
    return false;
  const uniquePages = new Set();
  const phasesValid = value.phases.every((phase: unknown) => {
    if (
      !isRecord(phase) ||
      !isRawId(phase.targetWikiId) ||
      uniquePages.has(phase.targetWikiId) ||
      (phase.beforePage !== null && typeof phase.beforePage !== 'string') ||
      typeof phase.afterPage !== 'string' ||
      phase.afterPageDigest !== noteHash(phase.afterPage) ||
      !isOffset(phase.afterRevision) ||
      !['prepared', 'applied', 'reverted'].some((status) => status === phase.phase) ||
      (phase.beforeBlocks !== null && !isAutoBlockLedger(phase.beforeBlocks, phase.targetWikiId)) ||
      (phase.afterBlocks !== null && !isAutoBlockLedger(phase.afterBlocks, phase.targetWikiId))
    )
      return false;
    uniquePages.add(phase.targetWikiId);
    try {
      const after = parseWikiMarkdown(phase.afterPage);
      const before = phase.beforePage === null ? null : parseWikiMarkdown(phase.beforePage);
      return (
        after.id === phase.targetWikiId &&
        topicTypes.includes(after.type) &&
        !after.isDemo &&
        after.revision === phase.afterRevision &&
        noteHash(after.body) === phase.afterBodySha256 &&
        (before
          ? before.id === after.id &&
            before.type === after.type &&
            before.revision === phase.baseRevision &&
            after.revision === before.revision + 1
          : phase.baseRevision === null && after.revision === 1)
      );
    } catch {
      return false;
    }
  });
  if (
    value.rollbackConflicts !== undefined &&
    (!Array.isArray(value.rollbackConflicts) || !value.rollbackConflicts.every((id) => uniquePages.has(id)))
  )
    return false;
  const uniqueChanges = new Set();
  return (
    phasesValid &&
    value.changes.every((change: unknown) => {
      if (
        !isRecord(change) ||
        typeof change.changeId !== 'string' ||
        uniqueChanges.has(change.changeId) ||
        !autoActions.some((action) => action === change.action) ||
        (change.targetWikiId !== null && !isRawId(change.targetWikiId)) ||
        (change.baseRevision !== null && !isOffset(change.baseRevision)) ||
        (change.targetRevision !== undefined && !isOffset(change.targetRevision)) ||
        !Array.isArray(change.blockIds) ||
        !change.blockIds.every((block) => typeof block === 'string' && blockIdPattern.test(block)) ||
        !['applied', 'pending', 'noop', 'deferred'].some((status) => status === change.status) ||
        ((change.status === 'applied' || change.status === 'pending') && !uniquePages.has(change.targetWikiId)) ||
        (change.deferredReason !== undefined && typeof change.deferredReason !== 'string') ||
        (change.suggestion !== undefined && typeof change.suggestion !== 'string') ||
        !Array.isArray(change.evidence) ||
        !change.evidence.every(
          (item: unknown) =>
            isRecord(item) &&
            typeof item.quote === 'string' &&
            (item.source === 'raw'
              ? isOffset(item.start) && isOffset(item.end) && item.end - item.start === item.quote.length
              : item.source === 'pdf_scan' && isOffset(item.pageNumber) && item.pageNumber > 0),
        )
      )
        return false;
      uniqueChanges.add(change.changeId);
      return true;
    })
  );
}
