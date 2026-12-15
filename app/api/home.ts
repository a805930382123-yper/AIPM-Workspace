import type { HomeAction } from '../../services/home/actions';
import type {
  RecentRef,
  RecentTarget,
  TodayBuckets,
  TodayResponse,
  TodaySource,
} from '../../services/home/today-model';
import { api, ApiError } from './client';

type LegacyActions = TodayBuckets['actions'];

export async function getHomeToday(source?: TodaySource, signal?: AbortSignal) {
  try {
    const result = await api<TodayResponse | LegacyActions>('/api/home/today' + (source ? '?source=' + source : ''), {
      signal,
    });
    if (
      result &&
      'dateKey' in result &&
      typeof result.dateKey === 'string' &&
      typeof result.currentWeek === 'string' &&
      result.sources &&
      result.buckets
    )
      return result;
    if (!(result && 'items' in result && Array.isArray(result.items) && result.sources))
      throw Error('今日工作清单响应无效。');
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error;
  }
  const actions = await api<LegacyActions>('/api/home/actions', { signal });
  if (!actions || !Array.isArray(actions.items) || !actions.sources) throw Error('行动事项响应无效。');
  return {
    dateKey: '',
    currentWeek: '',
    sources: { actions: { status: 'ok' } },
    buckets: { actions },
  } satisfies TodayResponse;
}

export function getHomeRecent(refs: RecentRef[], signal?: AbortSignal) {
  const params = new URLSearchParams({ refs: refs.map(({ kind, id }) => kind + ':' + id).join(',') });
  return api<{ items: RecentTarget[] }>('/api/home/recent?' + params, { signal });
}

export function getHomeAction(item: HomeAction) {
  return api<HomeAction>(
    '/api/home/actions/' +
      item.kind +
      '/' +
      encodeURIComponent(item.id) +
      '?versionToken=' +
      encodeURIComponent(item.versionToken),
  );
}
