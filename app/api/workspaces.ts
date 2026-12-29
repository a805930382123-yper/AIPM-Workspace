import type { EvidenceRequest, EvidenceResult } from '../../services/workspaces/evidence-types';
import type { FeishuCopy } from '../../services/feishu-copy';
import type {
  Ask,
  ModelOption,
  Preview,
  SpaceCommand,
  SpaceRef,
  SpaceSummary,
  SpaceView,
} from '../../services/workspaces/types';
import { api, ApiError } from './client';
import { getWeeklyPlanWriteToken } from './weekly-plans';

const base = '/api/workspaces';
const path = (id: string) => `${base}/${encodeURIComponent(id)}`;

async function post<T>(url: string, input: object, signal?: AbortSignal) {
  const writeToken = await getWeeklyPlanWriteToken();
  signal?.throwIfAborted();
  return api<T>(url, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'X-FMCG-Weekly-Plan-Token': writeToken },
    body: JSON.stringify(input),
    signal,
  });
}

export async function listSpaces(signal?: AbortSignal): Promise<{ items: SpaceSummary[]; warnings: string[] }> {
  const response = await api<{ items?: unknown; warnings?: unknown } | null>(base, { cache: 'no-store', signal });
  const { items, warnings } = response ?? {};
  const validItems =
    Array.isArray(items) &&
    items.every((item: unknown): item is SpaceSummary => {
      if (typeof item !== 'object' || item === null) return false;
      const { id, title, updatedAt, blocked } = item as Partial<SpaceSummary>;
      return (
        typeof id === 'string' &&
        typeof title === 'string' &&
        typeof updatedAt === 'string' &&
        Number.isFinite(Date.parse(updatedAt)) &&
        (blocked === undefined || typeof blocked === 'boolean')
      );
    });
  if (!validItems || !Array.isArray(warnings) || !warnings.every((warning: unknown) => typeof warning === 'string')) {
    throw new ApiError('读取最近工作失败，可重试。', 'WORKSPACE_LIST_INVALID', 502);
  }
  return { items, warnings };
}
export const getSpace = (id: string, signal?: AbortSignal) => api<SpaceView>(path(id), { cache: 'no-store', signal });
export const createSpace = (input: { idea?: string; ref?: SpaceRef; operationId: string }, signal?: AbortSignal) =>
  post<SpaceView>(base, input, signal);
export const commandSpace = (
  id: string,
  input: { revision: string; operationId: string; command: SpaceCommand },
  signal?: AbortSignal,
) => post<SpaceView>(`${path(id)}/commands`, input, signal);
export const getSpaceModels = (signal?: AbortSignal) =>
  api<{ options: ModelOption[]; warning?: string }>(`${base}/models`, { cache: 'no-store', signal });
export const findSpaceEvidence = (id: string, input: EvidenceRequest, signal: AbortSignal) =>
  post<EvidenceResult>(`${path(id)}/evidence`, input, signal);
export const previewSpaceAsk = (id: string, input: { revision: string; ask: Ask }, signal: AbortSignal) =>
  post<Preview>(`${path(id)}/preview`, input, signal);
export const askSpace = (
  id: string,
  input: { revision: string; ask: Ask; proof: string; operationId: string },
  signal: AbortSignal,
) => post<SpaceView>(`${path(id)}/ask`, input, signal);
export const prepareWorkspaceFeishuCopy = (id: string, revision: string, signal: AbortSignal) =>
  post<FeishuCopy>(`${path(id)}/feishu-copy`, { revision }, signal);
export async function exportSpace(id: string, revision: string, signal: AbortSignal) {
  const { markdown, title } = await post<{ markdown: string; title?: unknown }>(
    `${path(id)}/export`,
    { revision },
    signal,
  );
  return { markdown, title: typeof title === 'string' && title.trim() ? title : '工作空间' };
}
