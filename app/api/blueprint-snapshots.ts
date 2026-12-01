import type { BlueprintSnapshot, BlueprintSnapshotSummary } from '../../services/product-blueprints/snapshot-types';
import { api } from './client';
import { getWeeklyPlanWriteToken } from './weekly-plans';

const url = (id: string) => `/api/product-blueprints/${encodeURIComponent(id)}/snapshots`;
export const listBlueprintSnapshots = (id: string, signal?: AbortSignal) =>
  api<{ items: BlueprintSnapshotSummary[] }>(url(id), { signal });
export const getBlueprintSnapshot = (id: string, snapshotId: string) =>
  api<BlueprintSnapshot>(`${url(id)}/${encodeURIComponent(snapshotId)}`);
export async function saveBlueprintSnapshot(id: string, baseRevision: number, review: string) {
  const writeToken = await getWeeklyPlanWriteToken();
  return api<BlueprintSnapshotSummary>(url(id), {
    method: 'POST',
    headers: { 'X-FMCG-Weekly-Plan-Token': writeToken },
    body: JSON.stringify({ baseRevision, review }),
  });
}
