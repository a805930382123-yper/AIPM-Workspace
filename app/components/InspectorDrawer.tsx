import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/client';
import {
  readSearchSource,
  searchWorkspace,
  type SearchHit,
  type SearchKind,
  type SearchSource as Source,
} from '../api/search';

export function inspectSource(source: Source, trigger?: HTMLElement) {
  return !window.dispatchEvent(
    new window.CustomEvent('workspace-inspect', { detail: { source, trigger }, cancelable: true }),
  );
}
export function openWorkspaceSearch(trigger: HTMLElement) {
  window.dispatchEvent(new window.CustomEvent('workspace-search', { detail: trigger }));
}
const labels = {
  raw: 'Raw',
  wiki: 'Wiki',
  prompt: 'Prompt',
  work: '工作事项',
  blueprint: '产品构想',
  week: '周计划',
  meeting: '会议',
};
const categories = ['all', ...(Object.keys(labels) as SearchKind[])] as const;
type Category = (typeof categories)[number];
type Mode = 'closed' | 'search' | 'result' | 'source';

export function InspectorDrawer({ onNavigate }: { onNavigate?: (source: Source) => boolean } = {}) {
  const [mode, setMode] = useState<Mode>('closed');
  const [source, select] = useState<Source | null>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<Category>('all');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [indexStatus, setIndexStatus] = useState<'loading' | 'failed' | 'ready'>('loading');
  const [request, setRequest] = useState(0);
  const [doc, setDoc] = useState<{ title: string; body: string } | null>(null);
  const [error, setError] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const search = mode === 'search';
  const mark = useRef<HTMLElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const editor = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const previous = useRef<{
    trigger: HTMLElement | null;
    input: HTMLInputElement | HTMLTextAreaElement | null;
    selection: [number, number] | null;
    main: HTMLElement | null;
    left: number;
    top: number;
    x: number;
    y: number;
  } | null>(null);
  const close = () => {
    select(null);
    setMode('closed');
    const saved = previous.current;
    previous.current = null;
    if (!saved) return;
    if (saved.main?.isConnected) {
      saved.main.scrollLeft = saved.left;
      saved.main.scrollTop = saved.top;
    }
    if (window.scrollX !== saved.x || window.scrollY !== saved.y) {
      try {
        window.scrollTo?.(saved.x, saved.y);
      } catch {
        // Some environments do not implement window scrolling.
      }
    }
    const focus = saved.input?.isConnected ? saved.input : saved.trigger;
    if (focus?.isConnected) {
      focus.focus({ preventScroll: true });
      if (focus === saved.input && saved.selection) saved.input.setSelectionRange(...saved.selection);
    }
  };
  const loadIndex = () => {
    setIndexStatus('loading');
    setRequest((id) => id + 1);
  };
  const back = () => {
    select(null);
    setMode('search');
  };
  useEffect(() => {
    const focusIn = (event: FocusEvent) => {
      const target = event.target;
      if (
        (target instanceof window.HTMLInputElement || target instanceof window.HTMLTextAreaElement) &&
        target.closest('.main') &&
        !target.closest('.source-inspector') &&
        target.selectionStart !== null
      ) {
        editor.current = target;
      }
    };
    const capture = (trigger?: HTMLElement) => {
      if (previous.current) return;
      const main = document.querySelector<HTMLElement>('.main');
      const input = editor.current?.isConnected ? editor.current : null;
      const focus = trigger ?? (document.activeElement instanceof window.HTMLElement ? document.activeElement : null);
      previous.current = {
        trigger: focus,
        input,
        selection:
          input?.selectionStart != null && input.selectionEnd != null
            ? [input.selectionStart, input.selectionEnd]
            : null,
        main,
        left: main?.scrollLeft ?? 0,
        top: main?.scrollTop ?? 0,
        x: window.scrollX,
        y: window.scrollY,
      };
    };
    const open = (event: Event) => {
      event.preventDefault();
      const { source, trigger } = (event as CustomEvent<{ source: Source; trigger?: HTMLElement }>).detail;
      capture(trigger);
      setDoc(null);
      setError('');
      select(source);
      setMode('source');
    };
    const startSearch = (trigger?: HTMLElement) => {
      if (mode === 'search') {
        searchInput.current?.focus();
        searchInput.current?.select();
        return;
      }
      capture(trigger);
      if (mode !== 'result') {
        if (mode === 'closed' && trigger && previous.current) previous.current.input = null;
        setQuery('');
        setCategory('all');
        setHits([]);
        loadIndex();
      }
      back();
    };
    const shortcut = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        startSearch();
      } else if (e.key === 'Escape' && mode !== 'closed') {
        e.preventDefault();
        close();
      }
    };
    const clearGuardedPreview = () => {
      if (!source?.disableNavigate) return;
      setDoc(null);
      setError('');
      close();
    };
    const openSearch = (e: Event) => startSearch((e as CustomEvent<HTMLElement>).detail);
    document.addEventListener('focusin', focusIn);
    window.addEventListener('workspace-inspect', open);
    window.addEventListener('workspace-inspect-clear', clearGuardedPreview);
    window.addEventListener('workspace-search', openSearch);
    window.addEventListener('keydown', shortcut);
    return () => {
      document.removeEventListener('focusin', focusIn);
      window.removeEventListener('workspace-inspect', open);
      window.removeEventListener('workspace-inspect-clear', clearGuardedPreview);
      window.removeEventListener('workspace-search', openSearch);
      window.removeEventListener('keydown', shortcut);
    };
  }, [mode, source]);
  useEffect(() => {
    if (!search || indexStatus !== 'loading') return;
    const controller = new AbortController();
    void searchWorkspace(controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        setHits(data);
        setIndexStatus('ready');
      },
      () => {
        if (!controller.signal.aborted) setIndexStatus('failed');
      },
    );
    return () => controller.abort();
  }, [search, request, indexStatus]);
  useEffect(() => {
    if (!source) return;
    const controller = new AbortController();
    void readSearchSource(source, controller.signal).then(
      (d) => {
        if (!controller.signal.aborted) setDoc(d);
      },
      (e: unknown) => {
        if (controller.signal.aborted) return;
        const revoked = e instanceof ApiError && [403, 404, 409].includes(e.status);
        if (revoked) {
          setHits((rows) => rows.filter((x) => x.kind !== source.kind || x.id !== source.id));
          // FMCG01: loaded consumers (metric 口径 comparison) clear and re-verify everything tied to this source.
          window.dispatchEvent(
            new window.CustomEvent('workspace-source-revoked', { detail: { kind: source.kind, id: source.id } }),
          );
        }
        setError(revoked ? '来源已受限、缺失或发生变化。' : '无法读取来源，请重试。');
      },
    );
    return () => controller.abort();
  }, [source]);
  useEffect(() => {
    if (search) {
      searchInput.current?.focus();
      searchInput.current?.select();
    } else if (mode === 'result') backButton.current?.focus();
    else if (mode === 'source') closeButton.current?.focus();
  }, [mode, search]);
  useEffect(() => {
    if (!mark.current || !drawer.current) return;
    const bounds = drawer.current.getBoundingClientRect();
    const quoteBounds = mark.current.getBoundingClientRect();
    if (bounds.height > 0)
      drawer.current.scrollTop += quoteBounds.top - bounds.top - (bounds.height - quoteBounds.height) / 2;
  }, [doc]);
  if (mode === 'closed') return null;
  const quote = source?.quote ?? '',
    body = doc?.body ?? '',
    start = source?.start;
  const i = quote
    ? start !== undefined && body.startsWith(quote, start)
      ? start
      : body.indexOf(quote) === body.lastIndexOf(quote)
        ? body.indexOf(quote)
        : -1
    : -1;
  const matching = hits.filter((x) => x.title.toLowerCase().includes(query.trim().toLowerCase()));
  const shown = category === 'all' ? matching : matching.filter((x) => x.kind === category);
  return (
    <aside ref={drawer} className="source-inspector" role="dialog" aria-label={search ? '全局快搜' : '来源预览'}>
      <header>
        <h2>{search ? '全局快搜' : (doc?.title ?? '来源预览')}</h2>
        <button ref={closeButton} type="button" onClick={close}>
          关闭
        </button>
      </header>
      {search ? (
        <>
          <input ref={searchInput} aria-label="搜索工作区" value={query} onChange={(e) => setQuery(e.target.value)} />
          {indexStatus === 'loading' ? (
            <p role="status">正在读取工作区索引…</p>
          ) : indexStatus === 'failed' ? (
            <div role="alert">
              无法读取搜索结果。{' '}
              <button type="button" onClick={loadIndex}>
                重试
              </button>
            </div>
          ) : (
            <>
              <div className="search-categories" role="group" aria-label="按类型筛选">
                {categories.map((key) => (
                  <button key={key} type="button" aria-pressed={category === key} onClick={() => setCategory(key)}>
                    {key === 'all' ? '全部' : labels[key]}（
                    {key === 'all' ? matching.length : matching.filter((x) => x.kind === key).length}）
                  </button>
                ))}
              </div>
              {!hits.length ? (
                <p>当前工作区还没有可搜索的内容。</p>
              ) : !shown.length ? (
                <div className="search-empty">
                  <p>没有匹配的搜索结果。</p>
                  {category !== 'all' && matching.length > 0 && (
                    <button type="button" onClick={() => setCategory('all')}>
                      查看全部分类（{matching.length}）
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      searchInput.current?.focus();
                    }}
                  >
                    清空搜索词
                  </button>
                </div>
              ) : (
                <>
                  {shown.length > 80 && <p>共 {shown.length} 条结果，显示前 80 条。</p>}
                  {shown.slice(0, 80).map((x) => (
                    <button
                      key={x.kind + x.id}
                      type="button"
                      onClick={() => {
                        setDoc(null);
                        setError('');
                        select(x);
                        setMode('result');
                      }}
                    >
                      {labels[x.kind]} · {x.title}
                    </button>
                  ))}
                </>
              )}
            </>
          )}
        </>
      ) : (
        <>
          <div className="inspector-actions">
            {mode === 'result' && (
              <button ref={backButton} type="button" onClick={back}>
                返回搜索结果
              </button>
            )}
            {source && !source.disableNavigate && onNavigate && !error && (
              <button
                type="button"
                disabled={doc === null}
                onClick={() => {
                  if (doc !== null && onNavigate(source)) {
                    previous.current = null;
                    editor.current = null;
                    close();
                  }
                }}
              >
                直达所在页面
              </button>
            )}
          </div>
          {error ? (
            <p role="alert">{error}</p>
          ) : doc ? (
            <>
              {quote && i < 0 && <p>当前原件中找不到这段引文。</p>}
              <pre>
                {i < 0 ? (
                  body
                ) : (
                  <>
                    {body.slice(0, i)}
                    <mark ref={mark}>{quote}</mark>
                    {body.slice(i + quote.length)}
                  </>
                )}
              </pre>
            </>
          ) : (
            <p role="status">读取原件中…</p>
          )}
        </>
      )}
    </aside>
  );
}
