import { api } from './client';
import type {
  WeeklyPlanRequest,
  WeeklyPlanResult,
  WeeklyPlanSources,
  WeeklyPlanView,
} from '../../services/weekly-plans/types';

export const getCurrentWeeklyPlan = () => api<WeeklyPlanView>('/api/weekly-plans/current');
export const getWeeklyPlan = (weekKey: string) =>
  api<WeeklyPlanView>(`/api/weekly-plans/${encodeURIComponent(weekKey)}`);
export const getWeeklyPlanSources = () => api<WeeklyPlanSources>('/api/weekly-plans/sources');
export const executeWeeklyPlanCommand = async (weekKey: string, request: WeeklyPlanRequest) => {
  const { writeToken } = await api<{ writeToken: string }>('/api/weekly-plans/session');
  return api<WeeklyPlanResult>(`/api/weekly-plans/${encodeURIComponent(weekKey)}/commands`, {
    method: 'POST',
    headers: { 'X-FMCG-Weekly-Plan-Token': writeToken },
    body: JSON.stringify(request),
  });
};
