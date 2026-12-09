import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { NewsEdition, NewsItem, NewsSectionName, NewsSection } from '../../services/news/types';
import '../news.css';
export type View = {
  date: string;
  aiEnabled: boolean;
  edition: NewsEdition | null;
  recentFmcg?: Array<{ date: string; item: NewsItem }>;
  fallbacks: Partial<Record<NewsSectionName, { date: string; section: NewsSection }>>;
};
export const labels = { fmcg: '快消研报与洞察', ai: 'AI 前沿' };
const status = {
  running: '正在准备',
  ready: '分析已生成',
  source_only: '来源摘录可阅读',
  empty: '近期内容不足',
  failed: '读取失败',
  interrupted: '上次准备中断',
};
export const statusLabel = (n: NewsSectionName, s: NewsSection['status']) =>
  n === 'ai' && s === 'empty' ? '暂无可核验内容' : status[s];

export function useToday(ensure: boolean) {
  const [view, setView] = useState<View | null>(null),
    [error, setError] = useState('');
  const current = useRef<View | null>(null),
    refreshRef = useRef<() => void>(() => {});
  useEffect(() => {
    current.current = view;
  }, [view]);
  useEffect(() => {
    let active = true,
      inFlight = false;
    const load = async (first = false, checkDate = false) => {
      if (inFlight) return;
      inFlight = true;
      try {
        let value = await api<View>(
          first && ensure ? '/api/news/today/ensure' : '/api/news/today',
          first && ensure ? { method: 'POST', body: '{}' } : undefined,
        );
        if (ensure && checkDate && current.current && value.date !== current.current.date)
          value = await api<View>('/api/news/today/ensure', { method: 'POST', body: '{}' });
        if (active) {
          current.current = value;
          setView(value);
          setError('');
        }
      } catch {
        if (active) setError('资讯状态读取失败，请重新读取。');
      } finally {
        inFlight = false;
      }
    };
    refreshRef.current = () => {
      void load(false, false);
    };
    const onFocus = () => {
      if (document.visibilityState === 'visible') void load(false, true);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void load(false, true);
    };
    if (ensure) {
      window.addEventListener('focus', onFocus);
      document.addEventListener('visibilitychange', onVisibility);
    }
    void load(true);
    return () => {
      active = false;
      refreshRef.current = () => {};
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [ensure]);
  useEffect(() => {
    if (error || !view || !Object.values(view.edition?.sections || {}).some((x) => x.status === 'running')) return;
    const timer = setTimeout(() => refreshRef.current(), 2000);
    return () => clearTimeout(timer);
  }, [view, error]);
  return { view, error, setView, setError, refresh: () => refreshRef.current() };
}
export function NewsHome({ onOpen }: { onOpen: () => void }) {
  const { view, error, refresh } = useToday(true);
  return (
    <section className="panel news-home">
      <div>
        <h2>每日资讯</h2>
        <p>{view ? `${view.date} · AI 分析${view.aiEnabled ? '已启用' : '未启用'}` : '正在读取资讯状态'}</p>
        {error && (
          <p className="form-error" role="alert">
            {error}{' '}
            <button className="text-button" onClick={refresh}>
              重新读取状态
            </button>
          </p>
        )}
        <div className="news-home-status">
          {(['fmcg', 'ai'] as const).map((n) => (
            <span key={n}>
              {labels[n]}：{view?.edition?.sections[n] ? statusLabel(n, view.edition.sections[n]!.status) : '等待准备'}
            </span>
          ))}
        </div>
      </div>
      <button className="secondary-button" onClick={onOpen}>
        阅读资讯
      </button>
    </section>
  );
}
