import type { WikiFreshnessSummary } from '../../services/audit/lint';
import type { AnswerCitation } from '../../services/wiki/question-input';
import type { readWikiFreshness, wikiReviewQueue } from '../../services/wiki/review-service';
import type { ReviewQueueView } from '../../services/wiki/freshness';
import type { KnowledgeAnswerSummary } from '../../services/llm/knowledge-answers';
import type { RawIndexStatus } from '../../services/search/raw-index';
import type {
  ContinuePdfOptions,
  IngestOptions,
  RawNoteResponse,
  RawPipelineStage,
  RawPipelineStatus,
} from '../../services/raw/ingest-pipeline';
import type { Raw, RawImportResult, RawUrlImportResult } from './raw';
import { api, apiForm } from './client';
import type { WikiMaintenanceOutcome } from '../../services/wiki/auto-commit';
import type { AutoWikiMode, AutoWikiPolicy } from '../../services/wiki/auto-maintenance-policy';
export type { WikiMaintenanceOutcome, WikiMaintenanceStatus } from '../../services/wiki/auto-commit';
export type { AutoWikiMode, AutoWikiPolicy } from '../../services/wiki/auto-maintenance-policy';

export type WikiAutoPolicyView = {
  policy: AutoWikiPolicy;
  firstEnableRequired: boolean;
  modes: Record<AutoWikiMode, string>;
  writeToken: string;
};
const autoWikiPath = '/api/wiki/auto-maintenance';
export const getWikiAutoPolicy = (signal?: AbortSignal) =>
  api<WikiAutoPolicyView>(`${autoWikiPath}/policy`, { signal });
export const updateWikiAutoPolicy = (
  input: { mode: AutoWikiMode; revision: number; acknowledge?: boolean },
  writeToken: string,
) =>
  api<WikiAutoPolicyView>(`${autoWikiPath}/policy`, {
    method: 'POST',
    headers: { 'x-fmcg-wiki-auto-token': writeToken },
    body: JSON.stringify(input),
  });
export const listRecentWikiMaintenance = (limit = 20, signal?: AbortSignal) =>
  api<{ items: WikiMaintenanceOutcome[] }>(`${autoWikiPath}/recent?limit=${limit}`, { signal });
export const listDeferredWikiMaintenance = (signal?: AbortSignal) =>
  api<{ items: WikiMaintenanceOutcome[] }>(`${autoWikiPath}/deferred`, { signal });
export const rollbackWikiMaintenance = (operationId: string, writeToken: string) =>
  api<WikiMaintenanceOutcome>(`${autoWikiPath}/${encodeURIComponent(operationId)}/rollback`, {
    method: 'POST',
    headers: { 'x-fmcg-wiki-auto-token': writeToken },
    body: '{}',
  });
export type { KnowledgeScope, RawIndexStatus } from '../../services/search/raw-index';
export type {
  ContinuePdfOptions,
  IngestOptions,
  RawNoteResponse,
  RawPipelineAction,
  RawPipelineStage,
  RawPipelineStatus,
} from '../../services/raw/ingest-pipeline';
export type { KnowledgeCandidate, NoteFact, PdfScanProgress, RawNote, SegmentProgress } from '../../services/raw/notes';

const rawPath = (rawId: string) => `/api/raw/${encodeURIComponent(rawId)}`;
export const rawPipelineStatus = (rawId: string, signal?: AbortSignal) =>
  api<RawPipelineStatus>(`${rawPath(rawId)}/pipeline`, { signal });
export const listRawPipelineStatuses = (signal?: AbortSignal) =>
  api<{ items: RawPipelineStatus[] }>('/api/raw/pipeline', { signal });
export const getRawNote = (rawId: string, signal?: AbortSignal) =>
  api<RawNoteResponse>(`${rawPath(rawId)}/note`, { signal });
export const retryRawPipeline = (rawId: string, stage?: RawPipelineStage) =>
  api<RawPipelineStatus>(`${rawPath(rawId)}/pipeline/retry`, { method: 'POST', body: JSON.stringify({ stage }) });
export const continueRawPdf = (rawId: string, options: ContinuePdfOptions = {}) =>
  api<RawPipelineStatus>(`${rawPath(rawId)}/pipeline/continue-pdf`, { method: 'POST', body: JSON.stringify(options) });

type RawMetadataInput = Pick<Raw, 'title' | 'sourceType' | 'sourceName'> &
  Partial<Pick<Raw, 'author' | 'publishedAt' | 'url' | 'tags'>>;
type ImportFileResult = RawImportResult & { kind: 'file' };
type ImportPasteResult = { kind: 'paste'; raw: Raw; extraction: RawImportResult['extraction'] };
export type RawBatchImportResult = {
  kind: 'batch';
  items: Array<
    { fileName: string } & (RawImportResult | { error: { code: string; message: string; details?: unknown } })
  >;
};
export const createIngestedRaw = (input: RawMetadataInput & IngestOptions & { body: string }) =>
  api<Raw>('/api/raw', { method: 'POST', body: JSON.stringify(input) });
export const importRawContent = (
  input: IngestOptions & { metadata: Partial<RawMetadataInput>; body?: string; translateToChinese?: boolean },
) => api<ImportPasteResult | RawUrlImportResult>('/api/raw/import', { method: 'POST', body: JSON.stringify(input) });
export const importRawFile = (file: File, metadata: Partial<RawMetadataInput>, options: IngestOptions = {}) => {
  const form = new FormData();
  form.append('file', file);
  form.append('metadata', JSON.stringify({ ...metadata, ...options }));
  return apiForm<ImportFileResult>('/api/raw/import', form);
};
export const importRawFiles = (files: File[], metadata: Partial<RawMetadataInput>, options: IngestOptions = {}) => {
  const form = new FormData();
  files.forEach((file) => form.append('files', file));
  form.append('metadata', JSON.stringify({ ...metadata, ...options }));
  return apiForm<RawBatchImportResult>('/api/raw/import', form);
};

export const rawIndexStatus = (rawId: string, signal?: AbortSignal) =>
  api<RawIndexStatus>(`/api/raw/${encodeURIComponent(rawId)}/index-status`, { signal });

export const listRawIndexStatuses = (signal?: AbortSignal) =>
  api<{ items: RawIndexStatus[] }>('/api/raw/index-status', { signal });

export const rebuildRawIndex = (rawId: string) =>
  api<RawIndexStatus>(`/api/raw/${encodeURIComponent(rawId)}/index-rebuild`, { method: 'POST' });

export const wikiQuestionTrackedKey = 'fmcg:wiki-question:tracked-id';
export const wikiQuestionResumeKey = 'fmcg:wiki-question:resume-tab';
export async function listKnowledgeAnswers(limit = 20, signal?: AbortSignal) {
  const result = await api<{ items?: KnowledgeAnswerSummary[]; latestSuccessfulId?: string | null }>(
    '/api/knowledge/answers?limit=' + limit,
    { signal },
  );
  return {
    items: Array.isArray(result?.items) ? result.items : [],
    latestSuccessfulId: typeof result?.latestSuccessfulId === 'string' ? result.latestSuccessfulId : null,
  };
}

export type WikiReviewFreshness = NonNullable<Awaited<ReturnType<typeof readWikiFreshness>>>[string];
export type DisplayAnswerCitation = AnswerCitation & { freshness?: WikiReviewFreshness; reviewRevision?: number };
export type WikiReviewQueue = Awaited<ReturnType<typeof wikiReviewQueue>>;
export type WikiReviewIndex = {
  engine: 'legacy_scan' | 'sqlite_fts' | 'hybrid';
  sqlite: 'disabled' | 'stale' | 'unavailable' | 'ready';
  vectorState?: 'error' | 'building' | 'disabled' | 'ready' | 'empty';
};
export type WikiReviewAction = { kind: 'confirm' | 'snooze' } | { kind: 'cycle'; days: number };

export const getWikiReviewQueue = (view: ReviewQueueView) =>
  api<WikiReviewQueue>(`/api/wiki/review-queue?view=${view}`);
export const getWikiReviewIndex = () => api<WikiReviewIndex>('/api/wiki/review-index');
export const reviewWiki = (id: string, baseRevision: number, action: WikiReviewAction) =>
  api<Wiki>(`/api/wiki/${encodeURIComponent(id)}/review/${action.kind}`, {
    method: 'POST',
    body: JSON.stringify({ baseRevision, ...(action.kind === 'cycle' ? { reviewCycleDays: action.days } : {}) }),
  });
export const confirmWikiAnswerCitation = (answerId: string, citationId: string, baseRevision: number) =>
  api<Wiki>(
    `/api/knowledge/answers/${encodeURIComponent(answerId)}/citations/${encodeURIComponent(citationId)}/review`,
    {
      method: 'POST',
      body: JSON.stringify({ baseRevision }),
    },
  );

export type WikiType = 'source' | 'concept' | 'entity' | 'business_process' | 'metric' | 'synthesis';

export type Wiki = {
  id: string;
  title: string;
  type: WikiType;
  domain: 'fmcg';
  category: string;
  created: string;
  updated: string;
  sources: string[];
  tags: string[];
  knowledge_status: string;
  confidence: string;
  source_level: string;
  review_status: string;
  aliases: string[];
  revision: number;
  body: string;
  isDemo?: boolean;
  freshness?: WikiReviewFreshness;
  backlinks?: Array<{ id: string; title: string }>;
  links?: Array<{
    target: string;
    status: 'resolved' | 'missing' | 'ambiguous';
    candidates: Array<{ id: string; title: string }>;
  }>;
};

export type WikiSummary = Omit<Wiki, 'body'>;

export type WikiInput = Pick<
  Wiki,
  | 'title'
  | 'type'
  | 'category'
  | 'sources'
  | 'tags'
  | 'knowledge_status'
  | 'confidence'
  | 'source_level'
  | 'review_status'
  | 'aliases'
  | 'body'
>;

export type Audit = {
  id: string;
  wikiId: string;
  scope: 'page' | 'paragraph';
  severity: 'error' | 'warning' | 'suggestion' | 'supplement';
  comment: string;
  anchor: { before: string; text: string; after: string };
  pageBodySha256: string;
  createdRevision: number;
  revision: number;
  createdAt: string;
  status: 'open' | 'resolved';
  location: {
    status: 'located' | 'uncertain' | 'found' | 'ambiguous' | 'stale' | 'missing';
    start: number;
    end: number;
    method: string;
    reason?: string;
  };
  pendingDraftId?: string;
  decisionHistory: Array<{ decision: string; reason?: string; at: string }>;
};

export type AuditDraft = {
  id: string;
  auditId: string;
  revision: number;
  status: 'pending' | 'discarded' | 'applied';
  baseWikiRevision: number;
  baseAuditRevision: number;
  replacement: string;
  rationale: string;
  evidence: Array<{ rawId: string; quote: string }>;
  provider: { name: string; model: string };
};

export type AuditConflict = {
  operationId: string;
  status: 'conflict';
  decision: string;
  createdAt: string;
  conflictReason: string;
  expectedWikiRevision: number;
  observedWikiRevision: number | null;
  changedRawIds: string[];
};

export type WikiLintResult = {
  generatedAt: string;
  wikiFilesSha256: string;
  findings: Array<{
    code: string;
    objectId: string | null;
    pageTitle: string | null;
    file: string;
    message: string;
    location: { scope: 'page' | 'line'; line: number; text?: string };
  }>;
  summary: Record<string, number>;
  freshness?: WikiFreshnessSummary;
};

export type WikiSchema = {
  freshnessEnabled?: boolean;
  domain: string;
  types: Array<{ id: WikiType; label: string; description: string }>;
  categories: Array<{ id: string; label: string }>;
  enums: Record<string, string[]>;
  pageTemplates: Record<WikiType, { sections: Array<{ key: string; label: string; hint?: string }> }>;
  sourcePolicy: { levels: Array<{ id: string; label: string; description: string }>; guidance: string };
};
