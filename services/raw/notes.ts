import { createHash } from 'node:crypto';
import path from 'node:path';
import { UUID_PATTERN } from '../meeting/policy.ts';
import { defaultKnowledgeScope, type KnowledgeScope } from '../search/raw-index.ts';
import { readJsonRecord, writeJsonAtomic } from '../storage/files.ts';

export const rawNoteDirectory = 'state/raw-notes';
export const noteStrategies = ['light', 'standard', 'deep'] as const;
export type NoteStrategy = (typeof noteStrategies)[number];
export const noteHash = (text: string) => createHash('sha256').update(text).digest('hex');
export const isNoteHash = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);
export const isRawId = (value: unknown): value is string =>
  typeof value === 'string' && UUID_PATTERN.test(value) && value === value.toLowerCase();
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
export const isOffset = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
export const isTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

export type NoteIssue = { code: string; message: string };
export const isNoteIssue = (value: unknown): value is NoteIssue =>
  isRecord(value) &&
  typeof value.code === 'string' &&
  /^[A-Z][A-Z_0-9]{0,79}$/u.test(value.code) &&
  typeof value.message === 'string' &&
  value.message.length > 0 &&
  value.message.length <= 300;

export type SegmentRange = { segmentIndex: number; fingerprint: string; globalStart: number; globalEnd: number };
export type SegmentProgress = {
  total: number;
  completed: number;
  failed: number;
  missingRanges: SegmentRange[];
};
export type PdfScanProgress = {
  isScanned: true;
  pageCount: number;
  autoCap: number;
  recognizedPages: number[];
  unprocessedPages: number[];
  failedPages: number[];
  blankPages: number[];
};
export type NoteFact = { id: string; text: string; quote: string } & (
  { source: 'raw'; start: number; end: number; pageNumber?: number } | { source: 'pdf_scan'; pageNumber: number }
);
export type NoteSection = { title: string; text: string; factIds: string[] };
const candidateTypes = ['concept', 'entity', 'business_process', 'metric', 'synthesis'] as const;
export type KnowledgeCandidate = {
  title: string;
  type: (typeof candidateTypes)[number];
  category: string;
  summary: string;
  factIds: string[];
  scope: KnowledgeScope;
};
export type NoteContent = {
  facts: NoteFact[];
  organizedSections: NoteSection[];
  inferences: string[];
  openQuestions: string[];
  candidates: KnowledgeCandidate[];
};
export type NoteCoverage = {
  totalSegments: number;
  completedSegments: number[];
  failedSegments: number[];
  missingRanges: SegmentRange[];
  pdfScan?: PdfScanProgress;
  textLayerPages?: { covered: number[]; unlocated: number[] };
};
export type RawNote = NoteContent & {
  contractVersion: 1;
  id: string;
  rawId: string;
  bodySha256: string;
  bodyRevision: number;
  strategy: NoteStrategy;
  stale: boolean;
  segments: SegmentRange[];
  coverage: NoteCoverage;
  updatedAt: string;
};

export type NotePart = ({ segment: SegmentRange } | { page: number }) &
  ({ status: 'completed'; content: NoteContent } | { status: 'blank' } | { status: 'failed'; error: NoteIssue });
export type StoredNote = Pick<
  RawNote,
  'contractVersion' | 'rawId' | 'bodySha256' | 'bodyRevision' | 'strategy' | 'updatedAt' | 'stale'
> & {
  parts: NotePart[];
};

function text(value: unknown, max = 8_000): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= max;
}
function list<T>(value: unknown, validate: (value: unknown) => value is T): value is T[] {
  return Array.isArray(value) && value.length <= 48 && value.every(validate);
}
const page = (value: unknown): value is number => isOffset(value) && value > 0;
const factIds = (value: unknown): value is string[] => list(value, (id): id is string => text(id, 60));
const fact = (v: unknown): v is NoteFact =>
  isRecord(v) &&
  text(v.id, 60) &&
  text(v.text) &&
  text(v.quote) &&
  (v.source === 'raw'
    ? isOffset(v.start) &&
      isOffset(v.end) &&
      v.end - v.start === v.quote.length &&
      (v.pageNumber === undefined || page(v.pageNumber))
    : v.source === 'pdf_scan' && page(v.pageNumber) && !('start' in v) && !('end' in v));
const section = (v: unknown): v is NoteSection =>
  isRecord(v) && text(v.title, 200) && text(v.text) && factIds(v.factIds);
const candidate = (v: unknown): v is KnowledgeCandidate =>
  isRecord(v) &&
  text(v.title, 200) &&
  candidateTypes.some((type) => type === v.type) &&
  text(v.category, 120) &&
  text(v.summary) &&
  factIds(v.factIds) &&
  v.factIds.length > 0 &&
  isRecord(v.scope) &&
  v.scope.scopeType === 'unclassified' &&
  v.scope.confirmed === false &&
  Object.keys(v.scope).length === 2;

export function isNoteContent(v: unknown): v is NoteContent {
  if (
    !isRecord(v) ||
    !list(v.facts, fact) ||
    !list(v.organizedSections, section) ||
    !list(v.inferences, (value): value is string => text(value)) ||
    !list(v.openQuestions, (value): value is string => text(value)) ||
    !list(v.candidates, candidate)
  )
    return false;
  const ids = new Set(v.facts.map((item) => item.id));
  return (
    ids.size === v.facts.length &&
    [...v.organizedSections, ...v.candidates].every((item) => item.factIds.every((id) => ids.has(id)))
  );
}

export function isSegmentRange(v: unknown): v is SegmentRange {
  return (
    isRecord(v) &&
    isOffset(v.segmentIndex) &&
    isNoteHash(v.fingerprint) &&
    isOffset(v.globalStart) &&
    isOffset(v.globalEnd) &&
    v.globalEnd > v.globalStart &&
    v.globalEnd - v.globalStart <= 30_000
  );
}

export function isStoredNote(value: unknown, id: string): value is StoredNote {
  if (
    !isRecord(value) ||
    value.contractVersion !== 1 ||
    !isRawId(id) ||
    value.rawId !== id ||
    !isNoteHash(value.bodySha256) ||
    !isOffset(value.bodyRevision) ||
    !isTimestamp(value.updatedAt) ||
    !noteStrategies.some((strategy) => strategy === value.strategy) ||
    typeof value.stale !== 'boolean' ||
    !Array.isArray(value.parts)
  )
    return false;
  const seen = new Set<number>();
  let scanned: boolean | undefined;
  for (const part of value.parts) {
    if (!isRecord(part)) return false;
    const range = part.segment;
    const pageNumber = part.page;
    const isPage = page(pageNumber);
    if (
      (scanned !== undefined && scanned !== isPage) ||
      (isPage ? range !== undefined : pageNumber !== undefined || !isSegmentRange(range))
    )
      return false;
    scanned = isPage;
    const key = isPage ? pageNumber : (range as SegmentRange).segmentIndex;
    if (seen.has(key)) return false;
    seen.add(key);
    if (part.status === 'blank' && isPage) continue;
    if (part.status === 'failed' && isNoteIssue(part.error)) continue;
    const content = part.content;
    if (part.status !== 'completed' || !isNoteContent(content)) return false;
    if (isPage) {
      if (content.facts.some((item) => item.source !== 'pdf_scan' || item.pageNumber !== pageNumber)) return false;
    } else {
      const segment = range as SegmentRange;
      if (
        content.facts.some(
          (item) => item.source !== 'raw' || item.start < segment.globalStart || item.end > segment.globalEnd,
        )
      )
        return false;
    }
  }
  return true;
}

export function readStoredNote(root: string, id: string) {
  return readJsonRecord(root, path.join(root, rawNoteDirectory, id + '.json'), (value): value is StoredNote =>
    isStoredNote(value, id),
  );
}

export function writeStoredNote(root: string, note: StoredNote) {
  return writeJsonAtomic(path.join(root, rawNoteDirectory, note.rawId + '.json'), note);
}

export const emptyNoteContent = (): NoteContent => ({
  facts: [],
  organizedSections: [],
  inferences: [],
  openQuestions: [],
  candidates: [],
});

export const unclassifiedCandidateScope: KnowledgeScope = defaultKnowledgeScope;
