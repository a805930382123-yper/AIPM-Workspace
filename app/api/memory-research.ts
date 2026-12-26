import type { MemoryRequest, MemoryView } from '../../services/memory/types';
import type {
  ResearchCommandInput,
  ResearchDraft,
  ResearchHeadlines,
  ResearchPreview,
  ResearchPreviewRequest,
  ResearchView,
} from '../../services/research/types';
import { api, apiText } from './client';
import { getWeeklyPlanWriteToken } from './weekly-plans';

function query(values: { date?: string; spaceId?: string }) {
  const params = new URLSearchParams();
  if (values.date) params.set('date', values.date);
  if (values.spaceId) params.set('spaceId', values.spaceId);
  return params.size ? `?${params}` : '';
}

async function post<T>(path: string, body: object, signal: AbortSignal) {
  const token = await getWeeklyPlanWriteToken();
  signal.throwIfAborted();
  return api<T>(path, {
    method: 'POST',
    headers: { 'X-FMCG-Weekly-Plan-Token': token },
    cache: 'no-store',
    body: JSON.stringify(body),
    signal,
  });
}

export const readMemory = (spaceId: string | undefined, signal: AbortSignal) =>
  api<MemoryView>(`/api/memory${query({ spaceId })}`, { cache: 'no-store', signal });
export const writeMemory = (input: MemoryRequest, signal: AbortSignal) =>
  post<MemoryView>('/api/memory/commands', input, signal);
export const readHeadlines = (signal: AbortSignal) =>
  api<ResearchHeadlines>('/api/research/headlines', { cache: 'no-store', signal });
export const readResearch = (date: string | undefined, spaceId: string | undefined, signal: AbortSignal) =>
  api<ResearchView>(`/api/research${query({ date, spaceId })}`, { cache: 'no-store', signal });
export const previewResearch = (input: ResearchPreviewRequest, signal: AbortSignal) =>
  post<ResearchPreview>('/api/research/preview', input, signal);
export const writeResearch = (input: ResearchCommandInput, signal: AbortSignal) =>
  post<ResearchView>('/api/research/commands', input, signal);
export const readResearchDraft = (id: string, signal: AbortSignal) =>
  api<ResearchDraft>(`/api/research/drafts/${encodeURIComponent(id)}`, { cache: 'no-store', signal });
export const readResearchMarkdown = (id: string, signal: AbortSignal) =>
  apiText(`/api/research/drafts/${encodeURIComponent(id)}?format=markdown`, { cache: 'no-store', signal });
