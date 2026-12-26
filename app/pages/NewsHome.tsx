import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { readHeadlines } from '../api/memory-research';
import { useScopedQuery } from '../hooks/useScopedQuery';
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

export function useToday(refreshOnFocus: boolean) {
  const [view, setView] = useState<View | null>(null),
    [error, setError] = useState(''),
    [preparing, setPreparing] = useState(false);
  const loadRef = useRef<(prepare?: boolean) => void>(() => {});
  useEffect(() => {
    let request: AbortController | null = null;
    let preparingNews = false;
    const load = async (prepare = false) => {
      if (preparingNews || (!prepare && request)) return;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      if (prepare) {
        preparingNews = true;
        setPreparing(true);
      }
      try {
        const value = await api<View>(
          prepare ? '/api/news/today/ensure' : '/api/news/today',
          prepare ? { method: 'POST', body: '{}', signal: controller.signal } : { signal: controller.signal },
        );
        if (!controller.signal.aborted) {
          setView(value);
          setError('');
        }
      } catch {
        if (!controller.signal.aborted)
          setError(prepare ? '今日资讯准备失败，可重试或重新读取状态。' : '资讯状态读取失败，请重新读取。');
      } finally {
        if (!controller.signal.aborted) {
          request = null;
          if (prepare) {
            preparingNews = false;
            setPreparing(false);
          }
        }
      }
    };
    loadRef.current = (prepare) => void load(prepare);
    const refreshVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    if (refreshOnFocus) {
      window.addEventListener('focus', refreshVisible);
      document.addEventListener('visibilitychange', refreshVisible);
    }
    void load();
    return () => {
      request?.abort();
      loadRef.current = () => {};
      window.removeEventListener('focus', refreshVisible);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [refreshOnFocus]);
  useEffect(() => {
    if (error || !view || !Object.values(view.edition?.sections || {}).some((x) => x.status === 'running')) return;
    const timer = setTimeout(() => loadRef.current(), 2000);
    return () => clearTimeout(timer);
  }, [view, error]);
  return {
    view,
    error,
    setView,
    setError,
    refresh: () => loadRef.current(),
    prepare: () => loadRef.current(true),
    preparing,
  };
}
export function NewsHome({ onOpen }: { onOpen: () => void }) {
  const { view, error, refresh, prepare, preparing } = useToday(true);
  const { data: digest } = useScopedQuery(
    ['research-headlines', view?.date, view?.edition?.updatedAt],
    ({ signal }) => readHeadlines(signal),
    { enabled: Boolean(view?.date) },
  );
  const headlines = digest?.headlines?.slice(0, 3) ?? [];
  const needsPreparation = view && (!view.edition?.sections.fmcg || !view.edition.sections.ai);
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
        {headlines.length > 0 && (
          <ul className="news-home-headlines" aria-label="近期资讯标题">
            {headlines.map(({ id, title }) => (
              <li key={id}>{title}</li>
            ))}
          </ul>
        )}
      </div>
      <div className="home-heading-actions">
        <button type="button" className="secondary-button" onClick={onOpen}>
          阅读资讯
        </button>
        {needsPreparation && (
          <button type="button" className="secondary-button" onClick={prepare} disabled={preparing}>
            {preparing ? '正在准备今日资讯…' : '准备今日资讯'}
          </button>
        )}
      </div>
    </section>
  );
}
