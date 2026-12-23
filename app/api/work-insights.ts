import { api } from './client';
import type {
  InsightFeedback,
  InsightInput,
  InsightLink,
  InsightLinkResult,
  InsightList,
  InsightMembers,
  InsightMerge,
  InsightPruneHidden,
  InsightSources,
  InsightSplit,
  InsightStartVerification,
  InsightSuggestion,
  WorkInsight,
} from '../../services/work-items/insights-types';

const root = '/api/work-insights';
const topic = (id: string) => root + '/' + encodeURIComponent(id);

async function write<T>(path: string, input: object, signal: AbortSignal, method = 'POST') {
  const { writeToken } = await api<{ writeToken: string }>('/api/weekly-plans/session', { signal });
  return api<T>(path, {
    signal,
    method,
    headers: { 'X-FMCG-Weekly-Plan-Token': writeToken },
    body: JSON.stringify(input),
  });
}

export const insightSources = (signal: AbortSignal) => api<InsightSources>(root + '/sources', { signal });
export const workInsights = (signal: AbortSignal) => api<InsightList>(root, { signal });
export const insightFeedback = (id: string, signal: AbortSignal) =>
  api<InsightFeedback>(root + '/work-items/' + encodeURIComponent(id), { signal });
export const suggestInsights = (input: InsightMembers, signal: AbortSignal) =>
  write<InsightSuggestion[]>(root + '/suggest', input, signal);
export const createInsight = (input: InsightInput, signal: AbortSignal) => write<WorkInsight>(root, input, signal);
export const updateInsight = (id: string, input: InsightInput & { baseRevision: number }, signal: AbortSignal) =>
  write<WorkInsight>(topic(id), input, signal, 'PUT');
export const deleteInsight = (id: string, baseRevision: number, signal: AbortSignal) =>
  write<{ deleted: true }>(topic(id), { baseRevision }, signal, 'DELETE');
export const mergeInsights = (input: InsightMerge, signal: AbortSignal) =>
  write<WorkInsight>(root + '/merge', input, signal);
export const splitInsight = (id: string, input: InsightSplit, signal: AbortSignal) =>
  write<{ original: WorkInsight; created: WorkInsight }>(topic(id) + '/split', input, signal);
export const pruneHiddenInsights = (input: InsightPruneHidden, signal: AbortSignal) =>
  write<{ deletedCount: number }>(root + '/prune-hidden', input, signal);
export const pruneInsight = (id: string, input: { baseRevision: number; title?: string }, signal: AbortSignal) =>
  write<WorkInsight>(topic(id) + '/prune-unavailable', input, signal);
export const linkInsight = (id: string, input: InsightLink, signal: AbortSignal) =>
  write<InsightLinkResult>(topic(id) + '/link-blueprint', input, signal);
export const startInsightVerification = (id: string, input: InsightStartVerification, signal: AbortSignal) =>
  write<InsightLinkResult>(topic(id) + '/start-verification', input, signal);
