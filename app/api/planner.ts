import type { PlannerRequest, PlannerResult, PlannerView } from '../../services/planner/types';
import { api } from './client';
import { getWeeklyPlanWriteToken } from './weekly-plans';

export function getPlanner(from: string, to: string, signal: AbortSignal) {
  const query = new URLSearchParams({ from, to });
  return api<PlannerView>('/api/planner?' + query, { signal, cache: 'no-store' });
}

export async function executePlannerCommand(request: PlannerRequest, signal: AbortSignal) {
  const writeToken = await getWeeklyPlanWriteToken();
  signal.throwIfAborted();
  return api<PlannerResult>('/api/planner/commands', {
    method: 'POST',
    headers: { 'X-FMCG-Weekly-Plan-Token': writeToken },
    body: JSON.stringify(request),
    signal,
  });
}
