import { api, apiText } from './client';
import { getWeeklyPlanWriteToken } from './weekly-plans';
import type { Blueprint, BlueprintDetail } from '../../services/product-blueprints/types';
import type {
  BlueprintAiReceipt,
  BlueprintAiRequest,
  BlueprintAiRun,
} from '../../services/product-blueprints/ai-types';

const url = (id: string) => `/api/product-blueprints/${encodeURIComponent(id)}`;
export const listBlueprints = () =>
  api<{ items: Blueprint[]; errors: { id: string; message: string }[] }>('/api/product-blueprints');
export const createBlueprint = (title: string, oneLiner: string, seed?: Blueprint['seed']) =>
  api<BlueprintDetail>('/api/product-blueprints', { method: 'POST', body: JSON.stringify({ title, oneLiner, seed }) });
export const getBlueprint = (id: string) => api<BlueprintDetail>(url(id));
export const saveBlueprint = async (id: string, baseRevision: number, section: string, data: unknown) =>
  api<BlueprintDetail & { idMap: Record<string, string> }>(url(id), {
    method: 'PUT',
    ...(section === 'document' ? { headers: { 'X-FMCG-Weekly-Plan-Token': await getWeeklyPlanWriteToken() } } : {}),
    body: JSON.stringify({ baseRevision, section, data }),
  });
export const deleteBlueprint = (id: string, baseRevision: number) =>
  api<void>(url(id), { method: 'DELETE', body: JSON.stringify({ baseRevision }) });
export const exportBlueprint = (id: string, prd = false) => apiText(`${url(id)}/export${prd ? '?format=prd' : ''}`);

import type { StudioRunSummary } from '../../services/product-blueprints/studio-runs';
export async function listBlueprintStudioRuns(id: string, signal?: AbortSignal): Promise<StudioRunSummary[]> {
  const token = await getWeeklyPlanWriteToken();
  if (!token) return [];
  const result = await api<{ items?: StudioRunSummary[] }>(url(id) + '/ai-runs-v2', {
    signal,
    headers: { 'X-FMCG-Weekly-Plan-Token': token },
  });
  return Array.isArray(result?.items) ? result.items : [];
}

const runsUrl = (id: string) => `${url(id)}/ai-runs`;
const runUrl = (id: string, runId: string) => `${runsUrl(id)}/${encodeURIComponent(runId)}`;
export const listBlueprintAiRuns = (id: string, signal?: AbortSignal) =>
  api<{ items: BlueprintAiRun[] }>(runsUrl(id), { signal });
export const getBlueprintAiRun = (id: string, runId: string) => api<BlueprintAiRun>(runUrl(id, runId));
export const generateBlueprintAiRun = (id: string, request: BlueprintAiRequest) =>
  api<BlueprintAiRun>(runsUrl(id), { method: 'POST', body: JSON.stringify(request) });
export const adoptBlueprintAiItem = async (id: string, runId: string, itemId: string, baseRevision: number) => {
  const writeToken = await getWeeklyPlanWriteToken();
  return api<{ run: BlueprintAiRun; detail: BlueprintDetail; receipt: BlueprintAiReceipt }>(
    runUrl(id, runId) + '/adopt',
    {
      method: 'POST',
      headers: { 'X-FMCG-Weekly-Plan-Token': writeToken },
      body: JSON.stringify({ itemId, baseRevision }),
    },
  );
};
