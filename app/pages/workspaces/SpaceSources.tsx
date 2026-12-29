import { useEffect, useState, type MouseEvent } from 'react';
import type { NewsEdition, NewsSectionName } from '../../../services/news/types';
import type { SpaceCommand, SpaceRef, SpaceSource, SpaceView } from '../../../services/workspaces/types';
import { api } from '../../api/client';
import { getPlanner } from '../../api/planner';
import { searchWorkspace, type SearchSource } from '../../api/search';
import { inspectSource } from '../../components/InspectorDrawer';
import { SpaceDialog } from './SpaceDialog';

const labels: Record<SpaceRef['kind'], string> = {
  raw: 'Raw',
  wiki: 'Wiki',
  meeting: '会议',
  work: '工作事项',
  blueprint: '产品构想',
  weekly: '周任务',
  local: '日历事项',
  news: '资讯',
};
const searchKinds = ['raw', 'wiki', 'meeting', 'work', 'blueprint'] as const;
const isSearchKind = (kind: string): kind is (typeof searchKinds)[number] =>
  searchKinds.some((value) => value === kind);
export function sourceKey(ref: SpaceRef) {
  return ref.kind === 'news' ? `${ref.kind}:${ref.date}:${ref.section}:${ref.id}` : `${ref.kind}:${ref.id}`;
}

type RunCommand = (command: SpaceCommand) => Promise<SpaceView | undefined>;

export function SpaceSources({
  view,
  locked,
  selected,
  onSelect,
  onCommand,
  onCheck,
  onFindEvidence,
  canFindEvidence,
}: {
  view: SpaceView;
  locked: boolean;
  selected: string[];
  onSelect: (keys: string[]) => void;
  onCommand: RunCommand;
  onCheck: () => Promise<SpaceView | undefined>;
  onFindEvidence?: (trigger: HTMLButtonElement) => void;
  canFindEvidence?: boolean;
}) {
  const [finding, setFinding] = useState(false);
  const [reading, setReading] = useState<string>();
  const [open, setOpen] = useState(Boolean(view.blocked));
  const sources = view.blocked ? view.sources.filter((source) => source.unavailable) : view.sources;
  const selectedCount = sources.filter(
    (source) => source.sendable && !source.unavailable && selected.includes(sourceKey(source.ref)),
  ).length;
  const readingSource =
    !view.blocked && sources.find((source) => sourceKey(source.ref) === reading && !source.unavailable);

  useEffect(() => {
    return () => {
      window.dispatchEvent(new Event('workspace-inspect-clear'));
    };
  }, [view.blocked]);

  async function readSource(ref: SpaceRef) {
    const latest = await onCheck();
    if (
      latest &&
      !latest.blocked &&
      latest.sources.some((source) => sourceKey(source.ref) === sourceKey(ref) && !source.unavailable)
    )
      setReading(sourceKey(ref));
  }

  async function detach(ref: SpaceRef) {
    const updated = await onCommand({ type: 'detach', ref });
    if (updated) onSelect(selected.filter((key) => key !== sourceKey(ref)));
  }

  return (
    <>
      <details className="p2-sources" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>
          参考资料 <span>{sources.length}</span>
          {selectedCount > 0 && <span>本轮已选 {selectedCount}</span>}
        </summary>
        <div className="p2-source-list">
          {!view.blocked && onFindEvidence && (
            <div className="p8-find-evidence">
              <button
                type="button"
                className="p2-quiet"
                disabled={!canFindEvidence}
                onClick={(event) => onFindEvidence(event.currentTarget)}
              >
                找相关依据
              </button>
              {!canFindEvidence && <p className="p2-sources-note">先保存一句普通讨论，就能查找依据。</p>}
            </div>
          )}
          {sources.length ? (
            <ul>
              {sources.map((source) => {
                const key = sourceKey(source.ref);
                return (
                  <li key={key}>
                    <div>
                      <span className="p2-source-kind">{labels[source.ref.kind]}</span>
                      {source.unavailable ? (
                        '资料不可用'
                      ) : (
                        <button
                          type="button"
                          className="p2-source-name p2-text"
                          disabled={locked}
                          onClick={() => void readSource(source.ref)}
                        >
                          {source.title}
                        </button>
                      )}
                      {source.sendable && !source.unavailable && !view.blocked ? (
                        <label className="p2-check">
                          <input
                            type="checkbox"
                            aria-label={`本轮发送 ${source.title}`}
                            checked={selected.includes(key)}
                            onChange={(event) =>
                              onSelect(
                                event.target.checked ? [...selected, key] : selected.filter((value) => value !== key),
                              )
                            }
                          />{' '}
                          本轮发送
                        </label>
                      ) : (
                        !source.unavailable && <span className="p2-source-local">仅本机可见</span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="p2-quiet"
                      disabled={locked}
                      aria-label={source.unavailable ? '解除不可用资料的关联' : `解除关联 ${source.title}`}
                      onClick={() => void detach(source.ref)}
                    >
                      解除关联
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p>{view.blocked ? '当前没有可解除关联的资料。' : '还没有参考资料。'}</p>
          )}
          {!view.blocked && (
            <button
              type="button"
              className="p2-quiet"
              disabled={locked || sources.length >= 20}
              onClick={() => setFinding(true)}
            >
              查找资料
            </button>
          )}
          <p className="p2-sources-note">
            {view.blocked
              ? '曾用于草稿或答复的资料仍需通过权限核对。'
              : sources.length >= 20
                ? '已达到这个空间的资料上限。'
                : '可外发的资料需要逐条勾选，再核对发送预览。'}
          </p>
        </div>
      </details>
      {finding && !view.blocked && (
        <FindSources sources={sources} onClose={() => setFinding(false)} locked={locked} onCommand={onCommand} />
      )}
      {readingSource && (
        <ReadSource
          key={sourceKey(readingSource.ref)}
          source={readingSource}
          locked={locked}
          onCheck={onCheck}
          onClose={() => setReading(undefined)}
        />
      )}
    </>
  );
}

function ReadSource({
  source,
  locked,
  onCheck,
  onClose,
}: {
  source: SpaceSource;
  locked: boolean;
  onCheck: () => Promise<SpaceView | undefined>;
  onClose: () => void;
}) {
  const [detail, setDetail] = useState<'excerpt' | 'checking' | 'original' | 'failed'>('excerpt');
  const kind = source.ref.kind;
  const original = detail === 'original' ? source.original : undefined;
  const url = kind === 'news' && original?.url && URL.canParse(original.url) ? new URL(original.url) : null;
  const safeLink =
    url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined;

  async function goToOriginal(event: MouseEvent<HTMLButtonElement>) {
    if (isSearchKind(kind)) {
      const inspect: SearchSource = { kind, id: source.ref.id, disableNavigate: true };
      const trigger = event.currentTarget.closest('dialog')?.previousElementSibling?.querySelector('summary');
      onClose();
      inspectSource(inspect, trigger instanceof HTMLElement ? trigger : undefined);
      return;
    }
    setDetail('checking');
    const latest = await onCheck();
    const checked =
      !latest?.blocked &&
      latest?.sources.find((item) => !item.unavailable && sourceKey(item.ref) === sourceKey(source.ref));
    setDetail(checked && checked.original ? 'original' : 'failed');
  }
  return (
    <SpaceDialog title={source.title} onClose={onClose}>
      <p>
        {labels[kind]}
        {kind === 'news' && ' / 库内摘录或摘要'}
        {source.sendable ? '' : ` / ${source.reason || '仅本机可见'}`}
      </p>
      {detail === 'checking' && <p role="status">正在核对原记录…</p>}
      {(detail === 'failed' || (detail === 'original' && !original)) && (
        <p role="alert">暂时无法查看原记录。可再次回查。</p>
      )}
      <pre className="p2-exact" aria-label={original ? '原记录详情' : '资料片段'} tabIndex={0}>
        {(original ? original.text : source.excerpt) || '当前没有可显示的片段。'}
      </pre>
      <footer>
        {safeLink && (
          <a
            className="p2-original-link"
            href={safeLink}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
          >
            另开资讯原文
          </a>
        )}
        <button data-focus onClick={onClose}>
          关闭
        </button>
        {original ? (
          <button onClick={() => setDetail('excerpt')}>返回片段</button>
        ) : (
          <button
            className="p2-primary"
            disabled={locked || detail === 'checking'}
            onClick={(event) => void goToOriginal(event)}
          >
            {detail === 'checking' ? '正在核对…' : '回查原文'}
          </button>
        )}
      </footer>
    </SpaceDialog>
  );
}

type SearchItem = { ref: SpaceRef; title: string };
type Collection = 'library' | 'planner' | 'news';
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());

function FindSources({
  sources,
  locked,
  onClose,
  onCommand,
}: {
  sources: SpaceSource[];
  locked: boolean;
  onClose: () => void;
  onCommand: RunCommand;
}) {
  const [collection, setCollection] = useState<Collection>('library');
  const [date, setDate] = useState(today);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [result, setResult] = useState<{ key: string; items?: SearchItem[] }>({ key: '' });
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);
  const key = `${collection}/${collection === 'library' ? '' : date}/${refresh}`;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function read() {
      if (collection === 'planner') {
        const planner = await getPlanner(date, date, signal);
        return [
          ...[...planner.items, ...planner.overdue].map(({ source: kind, id, title }) => ({
            ref: { kind, id: id.replace(/^weekly:/u, '') },
            title,
          })),
          ...planner.unscheduled.map(({ id, title }) => ({
            ref: { kind: 'weekly' as const, id: id.replace(/^weekly:/u, '') },
            title,
          })),
        ];
      }
      if (collection === 'news') {
        const edition = await api<NewsEdition>(`/api/news/editions/${encodeURIComponent(date)}`, {
          signal,
          cache: 'no-store',
        });
        return (['ai', 'fmcg'] satisfies NewsSectionName[]).flatMap((section) => {
          const bundle = edition.sections[section] ?? (section === 'fmcg' ? edition.legacyFmcg : undefined);
          return [...(bundle?.items ?? []), ...(bundle?.sourceItems ?? [])].map(({ id, title }) => ({
            ref: { kind: 'news' as const, id, date, section },
            title,
          }));
        });
      }
      const hits = await searchWorkspace(signal);
      return hits.flatMap(({ kind, id, title }) => (isSearchKind(kind) ? [{ ref: { kind, id }, title }] : []));
    }
    void read().then(
      (items) => {
        if (!signal.aborted)
          setResult({ key, items: [...new Map(items.map((hit) => [sourceKey(hit.ref), hit])).values()] });
      },
      () => {
        if (!signal.aborted) setResult({ key });
      },
    );
    return () => controller.abort();
  }, [collection, date, key]);

  const items = result.key === key ? result.items : undefined;
  const needle = query.trim().toLocaleLowerCase();
  const matching = items?.filter(
    (item) =>
      (filter === 'all' || item.ref.kind === filter) && (!needle || item.title.toLocaleLowerCase().includes(needle)),
  );
  return (
    <SpaceDialog title="查找参考资料" onClose={onClose}>
      <div className="p2-search-fields">
        <label>
          查找范围{' '}
          <select
            value={collection}
            onChange={(event) => {
              setCollection(event.target.value as Collection);
              setFilter('all');
              setNotice('');
            }}
          >
            <option value="library">资料库</option>
            <option value="planner">日历与周任务</option>
            <option value="news">资讯</option>
          </select>
        </label>
        {collection === 'library' ? (
          <label>
            类型{' '}
            <select value={filter} onChange={(event) => setFilter(event.target.value)}>
              <option value="all">全部</option>
              {searchKinds.map((kind) => (
                <option key={kind} value={kind}>
                  {labels[kind]}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label>
            日期{' '}
            <input
              type="date"
              value={date}
              onChange={(event) => {
                if (event.target.value) setDate(event.target.value);
              }}
            />
          </label>
        )}
        <label className="p2-search-name">
          标题关键词 <input data-focus value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
      </div>
      {result.key !== key ? (
        <p role="status">正在查找…</p>
      ) : !matching ? (
        <p role="alert">
          暂未读到资料。 <button onClick={() => setRefresh((value) => value + 1)}>重新读取</button>
        </p>
      ) : matching.length ? (
        <ul className="p2-search-results">
          {matching.slice(0, 25).map((hit) => {
            const attached = sources.some((item) => sourceKey(item.ref) === sourceKey(hit.ref));
            return (
              <li key={sourceKey(hit.ref)}>
                <span>
                  <small>{labels[hit.ref.kind]}</small> {hit.title}
                </span>
                <button
                  disabled={attached || locked || sources.length >= 20}
                  onClick={async () => {
                    const updated = await onCommand({ type: 'attach', ref: hit.ref });
                    setNotice(
                      updated && !updated.blocked ? '已加入参考资料。' : '未能关联这份资料，请核对权限及业务范围。',
                    );
                  }}
                >
                  {attached ? '已关联' : '加入参考'}
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p>没有找到符合条件的资料。</p>
      )}
      {matching && matching.length > 25 && <p>还有更多结果，可输入更具体的标题关键词。</p>}
      {notice && <p role="status">{notice}</p>}
    </SpaceDialog>
  );
}
