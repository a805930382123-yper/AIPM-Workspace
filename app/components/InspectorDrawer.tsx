import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api/client';

type Source = {
  kind: 'raw' | 'wiki' | 'prompt' | 'work' | 'blueprint' | 'week' | 'meeting';
  id: string;
  quote?: string;
  start?: number;
};
export function inspectSource(source: Source, trigger?: HTMLElement) {
  return !window.dispatchEvent(
    new window.CustomEvent('workspace-inspect', { detail: { source, trigger }, cancelable: true }),
  );
}
type Hit = Source & { title: string };
const labels = {
  raw: 'Raw',
  wiki: 'Wiki',
  prompt: 'Prompt',
  work: '工作事项',
  blueprint: '产品构想',
  week: '周计划',
  meeting: '会议',
};
async function readSource({ kind, id }: Source, signal: AbortSignal) {
  const url = (domain: string) => '/api/' + domain + '/' + encodeURIComponent(id);
  if (kind === 'raw' || kind === 'wiki')
    return api<{ title: string; body: string }>(url(kind) + (kind === 'raw' ? '?inspector=true' : ''), { signal });
  if (kind === 'prompt') {
    const { prompt } = await api<{ prompt: { name: string; body: string } }>(url('prompts'), { signal });
    return { title: prompt.name, body: prompt.body };
  }
  if (kind === 'blueprint') {
    const { blueprint } = await api<{
      blueprint: { title: string; oneLiner: string; context: { background: string } };
    }>(url('product-blueprints'), { signal });
    return {
      title: blueprint.title,
      body: [blueprint.oneLiner, blueprint.context.background].filter(Boolean).join('\n'),
    };
  }
  if (kind === 'meeting') {
    const m = await api<{ title: string; meeting_date: string; description?: string }>(url('meetings'), { signal });
    return { title: m.title, body: [m.meeting_date, m.description].filter(Boolean).join('\n') };
  }
  if (kind === 'week') {
    const w = await api<{ weekKey: string; goal: string; tasks: { title: string }[] }>(url('weekly-plans'), { signal });
    return { title: w.weekKey, body: [w.goal, ...w.tasks.map((x) => x.title)].join('\n') };
  }
  const w = await api<{ title: string; feedback?: string; analysis?: { goal: string } }>(
    url('workspace/inspect-work'),
    { signal },
  );
  return { title: w.title, body: w.analysis?.goal ?? w.feedback ?? '' };
}
export function InspectorDrawer() {
  const [source, select] = useState<Source | null>(null),
    [search, setSearch] = useState(false),
    [query, setQuery] = useState('');
  const [hits, setHits] = useState<Hit[]>([]),
    [doc, setDoc] = useState<{ title: string; body: string } | null>(null),
    [error, setError] = useState('');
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
    setSearch(false);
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
      setSearch(false);
      select(source);
    };
    const keys = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        capture();
        setDoc(null);
        setQuery('');
        setHits([]);
        setError('');
        select(null);
        setSearch(true);
      }
    };
    document.addEventListener('focusin', focusIn);
    window.addEventListener('workspace-inspect', open);
    window.addEventListener('keydown', keys);
    return () => {
      document.removeEventListener('focusin', focusIn);
      window.removeEventListener('workspace-inspect', open);
      window.removeEventListener('keydown', keys);
    };
  }, []);
  useEffect(() => {
    if (!source && !search) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', esc);
    const controller = new AbortController();
    const init = { signal: controller.signal };
    if (source)
      void readSource(source, controller.signal)
        .then((d) => {
          if (!controller.signal.aborted) setDoc(d);
        })
        .catch((e) => {
          if (!controller.signal.aborted) {
            setError(
              e instanceof ApiError && [403, 404, 409].includes(e.status)
                ? '来源已受限、缺失或发生变化。'
                : '无法读取来源，请重试。',
            );
          }
        });
    else
      void api<Hit[]>('/api/workspace/search-summary', init)
        .then((data) => {
          if (!controller.signal.aborted) setHits(data);
        })
        .catch((e) => {
          if (!controller.signal.aborted)
            setError(e instanceof Error && e.message ? e.message : '无法读取搜索结果，请重试。');
        });
    return () => {
      controller.abort();
      window.removeEventListener('keydown', esc);
    };
  }, [source, search]);
  useEffect(() => {
    if (!mark.current || !drawer.current) return;
    const bounds = drawer.current.getBoundingClientRect();
    const quoteBounds = mark.current.getBoundingClientRect();
    if (bounds.height > 0)
      drawer.current.scrollTop += quoteBounds.top - bounds.top - (bounds.height - quoteBounds.height) / 2;
  }, [doc]);
  if (!source && !search) return null;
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
  return (
    <aside ref={drawer} className="source-inspector" role="dialog" aria-label={search ? '全局快搜' : '来源预览'}>
      <header>
        <h2>{search ? '全局快搜' : (doc?.title ?? '来源预览')}</h2>
        <button autoFocus={!search} onClick={close}>
          关闭
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      {search ? (
        <>
          <input autoFocus aria-label="搜索工作区" value={query} onChange={(e) => setQuery(e.target.value)} />
          {hits
            .filter((x) => x.title.toLowerCase().includes(query.trim().toLowerCase()))
            .slice(0, 80)
            .map((x) => (
              <button
                key={x.kind + x.id}
                onClick={() => {
                  setSearch(false);
                  setDoc(null);
                  setError('');
                  select(x);
                }}
              >
                {labels[x.kind]} · {x.title}
              </button>
            ))}
        </>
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
        !error && <p>读取原件中…</p>
      )}
    </aside>
  );
}
