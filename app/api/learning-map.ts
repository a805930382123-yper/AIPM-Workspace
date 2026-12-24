import { ApiError, api } from './client';
import type { LearningMapView, LearningStepId } from '../../services/wiki/learning-map';

const root = '/api/wiki-learning-map';

async function fetchWriteToken(signal?: AbortSignal): Promise<string> {
  const { writeToken } = await api<{ writeToken: string }>('/api/weekly-plans/session', { signal });
  return writeToken;
}

async function putWithToken<T>(path: string, input: object, signal?: AbortSignal): Promise<T> {
  const send = async (token: string) =>
    api<T>(path, {
      signal,
      method: 'PUT',
      headers: { 'X-FMCG-Weekly-Plan-Token': token },
      body: JSON.stringify(input),
    });
  const token = await fetchWriteToken(signal);
  try {
    return await send(token);
  } catch (error) {
    if (error instanceof ApiError && error.status === 403 && error.code === 'LEARNING_MAP_TOKEN_INVALID') {
      const refreshed = await fetchWriteToken(signal);
      return await send(refreshed);
    }
    throw error;
  }
}

export const getLearningMap = (signal?: AbortSignal) => api<LearningMapView>(root, { signal });

export const setLearningLearned = (
  input: { baseRevision: number; wikiId: string; learned: boolean },
  signal?: AbortSignal,
) => putWithToken<LearningMapView>(root + '/learned', input, signal);

export const setLearningLastRead = (
  input: { baseRevision: number; stepId: LearningStepId; wikiId: string },
  signal?: AbortSignal,
) => putWithToken<LearningMapView>(root + '/last-read', input, signal);
