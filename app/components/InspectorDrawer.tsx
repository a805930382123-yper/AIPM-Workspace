import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';

type Source = {
  kind: 'raw' | 'wiki' | 'prompt' | 'work' | 'blueprint' | 'week' | 'meeting';
  id: string;
  quote?: string;
  start?: number;
};
export function inspectSource(source: Source) {
  return !window.dispatchEvent(new CustomEvent('workspace-inspect', { detail: source, cancelable: true }));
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
  const mark = useRef<HTMLElement>(null),
    previous = useRef<HTMLElement | null>(null);
  const close = () => {
    select(null);
    setSearch(false);
    previous.current?.focus();
  };
  useEffect(() => {
    const open = (event: Event) => {
      event.preventDefault();
      previous.current = document.activeElement as HTMLElement;
      setDoc(null);
      setError('');
      setSearch(false);
      select((event as CustomEvent<Source>).detail);
    };
    const keys = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        previous.current = document.activeElement as HTMLElement;
        setQuery('');
        setHits([]);
        setError('');
        select(null);
        setSearch(true);
      }
    };
    window.addEventListener('workspace-inspect', open);
    window.addEventListener('keydown', keys);
    return () => {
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
          if (!controller.signal.aborted) setError(e.message);
        });
    else
      void api<Hit[]>('/api/workspace/search-summary', init)
        .then((data) => {
          if (!controller.signal.aborted) setHits(data);
        })
        .catch((e) => {
          if (!controller.signal.aborted) setError(e.message);
        });
    return () => {
      controller.abort();
      window.removeEventListener('keydown', esc);
    };
  }, [source, search]);
  useEffect(() => {
    mark.current?.scrollIntoView({ block: 'center' });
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
    <aside className="source-inspector" role="dialog" aria-label={search ? '全局快搜' : '来源预览'}>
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
