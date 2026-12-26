import type { PlannerRequest, PlannerResult, PlannerView } from '../../services/planner/types';
import type { PersonalSave, PersonalWeekly } from '../../services/planner/personal-types';
import type { WecomConfirm, WecomInput, WecomPreview, WecomResult } from '../../services/planner/wecom-types';
import { api } from './client';
import { getWeeklyPlanWriteToken } from './weekly-plans';

export function getPlanner(from: string, to: string, signal: AbortSignal) {
  const query = new URLSearchParams({ from, to });
  return api<PlannerView>('/api/planner?' + query, { signal, cache: 'no-store' });
}

async function postPlanner<Result>(path: string, request: unknown, signal: AbortSignal) {
  const writeToken = await getWeeklyPlanWriteToken();
  signal.throwIfAborted();
  return api<Result>('/api/planner' + path, {
    method: 'POST',
    headers: { 'X-FMCG-Weekly-Plan-Token': writeToken },
    body: JSON.stringify(request),
    signal,
  });
}

export function executePlannerCommand(request: PlannerRequest, signal: AbortSignal) {
  return postPlanner<PlannerResult>('/commands', request, signal);
}

export function previewWecom(request: WecomInput, signal: AbortSignal) {
  return postPlanner<WecomPreview>('/wecom/preview', request, signal);
}

export function confirmWecom(request: WecomConfirm, signal: AbortSignal) {
  return postPlanner<WecomResult>('/wecom/confirm', request, signal);
}

export function getPersonalWeekly(week: string | undefined, signal: AbortSignal) {
  const query = week ? '?' + new URLSearchParams({ week }) : '';
  return api<PersonalWeekly>('/api/planner/personal-weekly' + query, { signal, cache: 'no-store' });
}

export function savePersonalWeekly(request: PersonalSave, signal: AbortSignal) {
  return postPlanner<PersonalWeekly>('/personal-weekly', request, signal);
}
