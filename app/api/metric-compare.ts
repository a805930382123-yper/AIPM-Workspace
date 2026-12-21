// FMCG01: read-only requests for the metric 口径 comparison workbench.
// Visible catalogs come only from server-guarded routes; bodies go through the guarded inspector / wiki reads.
// This module is intentionally not re-exported from app/api.ts (the barrel keeps its 130 runtime exports).
import { api } from './client';
import type { SearchHit } from './search';
import type { Wiki, WikiSummary } from './wiki';
import type { Raw } from './raw';
import type { MetricOrigin, MetricReadableRaw } from '../../services/wiki/metric-compare';

export type MetricCompareRawEntry = Pick<SearchHit, 'id' | 'title'>;
export type MetricCompareWikiEntry = Pick<WikiSummary, 'id' | 'title' | 'type'>;
export type MetricCompareWikiDoc = MetricOrigin & { body: string; sources: string[] };

/** Authoritative visible Raw catalog: `meeting_local_only` and malformed origins are filtered server-side. */
export async function metricCompareVisibleRaws(signal: AbortSignal): Promise<MetricCompareRawEntry[]> {
  const rows = await api<SearchHit[]>('/api/workspace/search-summary', { signal });
  return rows.filter((row) => row.kind === 'raw').map(({ id, title }) => ({ id, title }));
}

/** Independent unfiltered visible Wiki catalog; never the overview's search/category-filtered `workspace.items`. */
export async function metricCompareVisibleWikis(signal: AbortSignal): Promise<MetricCompareWikiEntry[]> {
  const data = await api<{ items: WikiSummary[] }>('/api/wiki?summary=true', { signal });
  return data.items.map(({ id, title, type }) => ({ id, title, type }));
}

/** Guarded Raw read: `inspector=true` adds the read boundary, the meeting policy and `no-store` (403 when restricted). */
export function metricCompareReadRaw(id: string, signal: AbortSignal): Promise<MetricReadableRaw> {
  return api<Raw>(`/api/raw/${encodeURIComponent(id)}?inspector=true`, { signal }).then(
    ({ id: rawId, title, body }) => ({
      id: rawId,
      title,
      body,
    }),
  );
}

/** Guarded Wiki read: read boundary + source lineage check + `no-store` (403/409 when restricted or a derivation is missing). */
export function metricCompareReadWiki(id: string, signal: AbortSignal): Promise<MetricCompareWikiDoc> {
  return api<Wiki>(`/api/wiki/${encodeURIComponent(id)}`, { signal }).then(({ id: wikiId, title, body, sources }) => ({
    kind: 'wiki',
    id: wikiId,
    title,
    body,
    sources,
  }));
}
