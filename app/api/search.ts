import { api } from './client';

export type SearchKind = 'raw' | 'wiki' | 'prompt' | 'work' | 'blueprint' | 'week' | 'meeting';
export type SearchSource = { kind: SearchKind; id: string; quote?: string; start?: number; disableNavigate?: boolean };
export type SearchHit = Pick<SearchSource, 'kind' | 'id'> & { title: string };

export const searchWorkspace = (signal: AbortSignal) => api<SearchHit[]>('/api/workspace/search-summary', { signal });

export async function readSearchSource({ kind, id }: SearchSource, signal: AbortSignal) {
  const key = encodeURIComponent(id);
  if (kind === 'raw' || kind === 'wiki')
    return api<{ title: string; body: string }>(
      '/api/' + kind + '/' + key + (kind === 'raw' ? '?inspector=true' : ''),
      { signal },
    );
  const url = '/api/workspace/inspect-' + kind + '/' + key;
  if (kind === 'prompt') return api<{ title: string; body: string }>(url, { signal });
  if (kind === 'blueprint') {
    const b = await api<{ title: string; oneLiner: string; background: string }>(url, { signal });
    return { title: b.title, body: [b.oneLiner, b.background].filter(Boolean).join('\n') };
  }
  if (kind === 'meeting') {
    const m = await api<{ title: string; meeting_date: string; description?: string }>(url, { signal });
    return { title: m.title, body: [m.meeting_date, m.description].filter(Boolean).join('\n') };
  }
  if (kind === 'week') {
    const w = await api<{ weekKey: string; goal: string; tasks: { title: string }[] }>(url, { signal });
    return { title: w.weekKey, body: [w.goal, ...w.tasks.map(({ title }) => title)].filter(Boolean).join('\n') };
  }
  const w = await api<{ title: string; feedback?: string; analysis?: { goal: string } }>(url, { signal });
  return { title: w.title, body: w.analysis?.goal ?? w.feedback ?? '' };
}
