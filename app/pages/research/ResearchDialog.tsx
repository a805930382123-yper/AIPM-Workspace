import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  researchSelectionLimit,
  researchThemes,
  type ResearchCitation,
  type ResearchCommand,
  type ResearchDraft,
  type ResearchPreview,
  type ResearchPreviewRequest,
  type ResearchTheme,
  type ResearchView,
} from '../../../services/research/types';
import { dateText } from '../../api/client';
import {
  previewResearch,
  readResearch,
  readResearchDraft,
  readResearchMarkdown,
  writeResearch,
} from '../../api/memory-research';
import { SpaceSourceActions } from '../../components/SpaceSourceActions';
import { useLatestAsync } from '../../hooks/useLatestAsync';
import { SpaceDialog } from '../workspaces/SpaceDialog';
import { useRecentSpaces } from '../workspaces/useRecentSpaces';
import { ResearchCitations, ResearchComparisons, ResearchIssues, sourceCountLabel } from './ResearchEvidence';
import '../p4.css';

type Detail = { request: ResearchPreviewRequest } | { id: string };
const themeKeys = Object.keys(researchThemes) as ResearchTheme[];

export function ResearchDialog({
  date,
  onClose,
  onOpenSpace,
}: {
  date?: string;
  onClose: () => void;
  onOpenSpace?: (id: string) => void;
}) {
  const [matching, setMatching] = useState(false);
  const [spaceId, setSpaceId] = useState<string>();
  return (
    <SpaceDialog title="专题与研究" className="p4-dialog p4-research-dialog" onClose={onClose}>
      <div className="p4-content">
        <p className="p4-note">从本机已收录的公开资讯追踪专题。工作关联只在本机匹配，研究草稿只引用公开资讯。</p>
        <div className="p4-bar">
          <button
            className="secondary-button"
            type="button"
            aria-expanded={matching}
            onClick={() => {
              if (matching) setSpaceId(undefined);
              setMatching(!matching);
            }}
          >
            {matching ? '关闭工作关联' : '关联当前工作'}
          </button>
          {matching && <WorkFilter value={spaceId} onChange={setSpaceId} />}
        </div>
        {!spaceId && <p className="p4-muted">关联当前工作后，可查看匹配原因和可借鉴的做法。</p>}
        <ResearchNotebook
          key={JSON.stringify([date, spaceId])}
          date={date}
          spaceId={spaceId}
          onOpenSpace={onOpenSpace}
        />
      </div>
    </SpaceDialog>
  );
}

function WorkFilter({ value, onChange }: { value?: string; onChange: (id: string | undefined) => void }) {
  const { recent, listError, retry } = useRecentSpaces();
  const available = recent?.items.filter(({ blocked }) => !blocked) ?? [];
  if (listError)
    return (
      <p role="alert">
        读取工作空间失败。{' '}
        <button className="text-button" type="button" onClick={retry}>
          重试
        </button>
      </p>
    );
  if (!recent) return <p role="status">正在读取工作空间…</p>;
  if (!available.length) return <p>暂无可关联的工作空间。</p>;
  return (
    <label className="p4-work-filter">
      查看与这项工作的关系
      <select
        value={available.some(({ id }) => id === value) ? value : ''}
        onChange={(event) => onChange(event.target.value || undefined)}
      >
        <option value="">选择工作空间</option>
        {available.map(({ id, title }) => (
          <option key={id} value={id}>
            {title}
          </option>
        ))}
      </select>
    </label>
  );
}

function ResearchNotebook({
  date,
  spaceId,
  onOpenSpace,
}: {
  date?: string;
  spaceId?: string;
  onOpenSpace?: (id: string) => void;
}) {
  const id = useId();
  const [chosen, setChosen] = useState<string[]>([]);
  const [onlyFollowed, setOnlyFollowed] = useState(false);
  const [detail, setDetail] = useState<Detail>();
  const [notice, setNotice] = useState('');
  const [writing, setWriting] = useState(false);
  const writingRef = useRef(false);
  const op = useRef<{ key: string; operationId: string } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { data, loading, error, run } = useLatestAsync<ResearchView>();
  const {
    data: result,
    loading: checking,
    error: resultError,
    run: check,
    reset,
    setError,
  } = useLatestAsync<ResearchPreview | ResearchDraft>();
  const refresh = useCallback(() => run(({ signal }) => readResearch(date, spaceId, signal)), [date, run, spaceId]);
  const readDetail = useCallback(
    (target: Detail, expectedProof?: string) =>
      check<ResearchPreview | ResearchDraft>(async ({ signal }) => {
        if ('id' in target) return readResearchDraft(target.id, signal);
        const fresh = await previewResearch(target.request, signal);
        if (expectedProof !== undefined && fresh.proof !== expectedProof)
          throw new Error('原始资讯已变化。请重新核对后再保存。');
        return fresh;
      }),
    [check],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const revalidate = () => {
      if (document.visibilityState === 'hidden' || writingRef.current) return;
      void refresh();
      if (!detail) return;
      if ('id' in detail) void readDetail(detail);
      else if (result && !('id' in result)) void readDetail(detail, result.proof);
    };
    window.addEventListener('focus', revalidate);
    document.addEventListener('visibilitychange', revalidate);
    return () => {
      window.removeEventListener('focus', revalidate);
      document.removeEventListener('visibilitychange', revalidate);
    };
  }, [detail, readDetail, refresh, result]);

  useEffect(() => {
    if (detail) heading.current?.focus();
  }, [detail]);

  const view = !error && (!loading || writing) ? data : undefined;
  const followed = view?.followedThemes ?? [];
  const filtering = onlyFollowed && followed.length > 0;
  const events =
    view?.events.filter((item) => !filtering || item.themes.some((theme) => followed.includes(theme))) ?? [];
  const selectedIds = events.filter((item) => chosen.includes(item.id)).map(({ id }) => id);
  const draft = result && 'id' in result ? result : undefined;
  const preview = result && !checking && !resultError ? ('preview' in result ? result.preview : result) : undefined;

  function open(target: Detail) {
    setNotice('');
    reset();
    setDetail(target);
    void readDetail(target);
  }

  function back() {
    reset();
    setDetail(undefined);
    window.requestAnimationFrame(() => heading.current?.focus());
  }

  async function execute(command: ResearchCommand) {
    if (!view || loading || writingRef.current) return;
    setNotice('');
    const body = { date: view.date, spaceId, revision: view.revision, command };
    const key = JSON.stringify(body);
    if (op.current?.key !== key) op.current = { key, operationId: crypto.randomUUID() };
    const operationId = op.current.operationId;
    writingRef.current = true;
    setWriting(true);
    const response = await run(({ signal }) => writeResearch({ ...body, operationId }, signal));
    writingRef.current = false;
    setWriting(false);
    if (!response) {
      if (command.type === 'save') {
        reset();
        setError('保存未完成。请重新核对原始资讯后再保存。');
      }
      return;
    }
    op.current = null;
    if (command.type === 'save') {
      setNotice('研究已保存为草稿。');
      back();
    }
    if (command.type === 'reduce') setChosen((ids) => ids.filter((item) => item !== command.eventId));
    if (command.type === 'delete') setNotice('研究草稿已删除。');
  }

  async function download(current: ResearchDraft) {
    const verified = await check(async ({ signal, isCurrent }) => {
      const markdown = await readResearchMarkdown(current.id, signal);
      if (!isCurrent()) return current;
      const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${current.preview.title.replace(/[<>:"/\\|?*]/gu, '_').slice(0, 100)}.md`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      return current;
    });
    if (!verified) void refresh();
  }

  function citationActions(current: ResearchDraft, citation: ResearchCitation) {
    if (!onOpenSpace) return null;
    return (
      <SpaceSourceActions
        source={citation.ref}
        onOpen={onOpenSpace}
        verifySource={async (signal) => {
          try {
            const fresh = await readResearchDraft(current.id, signal);
            if (fresh.preview.proof === current.preview.proof) return;
          } catch {
            signal.throwIfAborted();
          }
          setError('草稿的来源已变化。请重新核对原始资讯。');
          void refresh();
          throw new Error('草稿来源无法核对。');
        }}
      />
    );
  }

  return (
    <>
      {notice && <p role="status">{notice}</p>}
      {error && (
        <p className="form-error" role="alert">
          {error}{' '}
          <button className="text-button" type="button" onClick={() => void refresh()}>
            重新读取
          </button>
        </p>
      )}
      {detail ? (
        <section className="p4-section" aria-labelledby={`${id}-detail`}>
          <div className="p4-bar">
            <h3 id={`${id}-detail`} ref={heading} tabIndex={-1}>
              {preview?.title ||
                ('id' in detail ? '研究草稿' : detail.request.kind === 'weekly' ? '行业周报预览' : '深度研究预览')}
            </h3>
            <button className="secondary-button" type="button" disabled={writing} onClick={back}>
              {draft ? '返回研究列表' : '取消预览'}
            </button>
          </div>
          {checking && <p role="status">正在核对原始资讯…</p>}
          {resultError && (
            <p className="form-error" role="alert">
              {resultError}{' '}
              <button className="text-button" type="button" onClick={() => void readDetail(detail)}>
                重新核对
              </button>
            </p>
          )}
          {preview && (
            <>
              <div className="p4-actions">
                {draft ? (
                  <button className="secondary-button" type="button" onClick={() => void download(draft)}>
                    导出 Markdown
                  </button>
                ) : (
                  <button
                    className="primary-button"
                    type="button"
                    disabled={!view || loading}
                    onClick={() => void execute({ type: 'save', proof: preview.proof, request: preview.request })}
                  >
                    {writing ? '正在保存…' : '保存为研究草稿'}
                  </button>
                )}
              </div>
              <ResearchComparisons
                preview={preview}
                citationActions={draft ? (citation) => citationActions(draft, citation) : undefined}
              />
            </>
          )}
        </section>
      ) : (
        <>
          {loading && !writing && <p role="status">正在读取专题与研究…</p>}
          {view && (
            <>
              <section className="p4-section" aria-labelledby={`${id}-events`}>
                <div className="p4-bar">
                  <div>
                    <h3 id={`${id}-events`} ref={heading} tabIndex={-1}>
                      近七日资讯
                    </h3>
                    <p className="p4-muted">
                      {view.startDate} 至 {view.date}
                    </p>
                  </div>
                  <div className="p4-actions">
                    {followed.length > 0 && (
                      <button
                        className="secondary-button"
                        type="button"
                        aria-pressed={filtering}
                        disabled={loading}
                        onClick={() => setOnlyFollowed(!filtering)}
                      >
                        只看关注
                      </button>
                    )}
                    <button
                      className="secondary-button"
                      type="button"
                      disabled={loading || (view.events.length === 0 && view.reducedEvents.length === 0)}
                      onClick={() => open({ request: { kind: 'weekly', date: view.date } })}
                    >
                      行业周报
                    </button>
                  </div>
                </div>
                <ResearchIssues issues={view.issues} />
                <details className="p4-topics">
                  <summary>管理关注专题{view.followedThemes.length ? `（${view.followedThemes.length}）` : ''}</summary>
                  <div className="p4-actions">
                    {themeKeys.map((theme) => {
                      const isFollowed = followed.includes(theme);
                      return (
                        <button
                          key={theme}
                          type="button"
                          className="secondary-button"
                          aria-pressed={isFollowed}
                          disabled={loading}
                          onClick={() => void execute({ type: isFollowed ? 'unfollow' : 'follow', theme })}
                        >
                          {isFollowed && <span aria-hidden="true">✓</span>}
                          {researchThemes[theme]}
                        </button>
                      );
                    })}
                  </div>
                </details>
                {view.reducedEvents.length > 0 && (
                  <details>
                    <summary>已减少推荐（{view.reducedEvents.length}）</summary>
                    <ul className="p4-items">
                      {view.reducedEvents.map((item) => (
                        <li key={item.id}>
                          <p>{item.title}</p>
                          <button
                            className="text-button"
                            type="button"
                            disabled={loading}
                            onClick={() => void execute({ type: 'restore', eventId: item.id })}
                          >
                            恢复推荐
                          </button>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {events.length === 0 ? (
                  filtering ? (
                    <div className="p4-actions">
                      <p className="p4-muted">当前七日内暂无符合已关注专题的资讯。</p>
                      <button className="text-button" type="button" onClick={() => setOnlyFollowed(false)}>
                        查看全部资讯
                      </button>
                    </div>
                  ) : (
                    <p className="p4-muted">本期暂无符合条件的公开资讯。</p>
                  )
                ) : (
                  <>
                    <div className="p4-bar p4-research-selection">
                      <p className="p4-muted">
                        {selectedIds.length
                          ? `已选 ${selectedIds.length} 项`
                          : '勾选一项或多项资讯，核对来源并比较报道。'}
                        {selectedIds.length >= researchSelectionLimit && ' · 已达本次选择上限'}
                      </p>
                      <button
                        className="primary-button"
                        type="button"
                        disabled={loading || selectedIds.length === 0}
                        onClick={() => open({ request: { kind: 'deep', date: view.date, eventIds: selectedIds } })}
                      >
                        深度研究
                      </button>
                    </div>
                    <ul className="p4-items">
                      {events.map((item) => (
                        <li key={item.id}>
                          <label className="p4-check">
                            <input
                              type="checkbox"
                              checked={selectedIds.includes(item.id)}
                              disabled={
                                loading ||
                                (selectedIds.length >= researchSelectionLimit && !selectedIds.includes(item.id))
                              }
                              onChange={(event) =>
                                setChosen((ids) =>
                                  event.target.checked ? [...ids, item.id] : ids.filter((value) => value !== item.id),
                                )
                              }
                            />
                            <strong>{item.title}</strong>
                          </label>
                          <p className="p4-muted">
                            {sourceCountLabel(item.independentSources)}
                            {item.themes.length > 0 &&
                              ` · ${item.themes.map((theme) => researchThemes[theme]).join('、')}`}
                          </p>
                          {item.workMatch && (
                            <div className="p4-note">
                              <p>
                                <strong>关联原因</strong> {item.workMatch.reason}
                              </p>
                              <p>
                                <strong>可借鉴的做法</strong> {item.workMatch.takeaway}
                              </p>
                            </div>
                          )}
                          <div className="p4-event-actions">
                            <details>
                              <summary>查看来源（{item.citations.length}）</summary>
                              <ResearchCitations items={item.citations} />
                            </details>
                            <button
                              className="text-button"
                              type="button"
                              disabled={loading}
                              onClick={() => void execute({ type: 'reduce', eventId: item.id })}
                            >
                              减少推荐
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </section>
              {view.drafts.length > 0 && (
                <section className="p4-section" aria-labelledby={`${id}-drafts`}>
                  <h3 id={`${id}-drafts`}>研究草稿</h3>
                  <ul className="p4-items">
                    {view.drafts.map((item) => (
                      <li key={item.id}>
                        {item.status === 'ready' ? (
                          <>
                            <p>
                              <strong>{item.title}</strong>
                            </p>
                            <p className="p4-muted">
                              {item.kind === 'weekly' ? '行业周报' : '深度研究'} · {dateText(item.savedAt)}
                            </p>
                          </>
                        ) : (
                          <p>来源已变化的草稿</p>
                        )}
                        <div className="p4-actions">
                          {item.status === 'ready' && (
                            <button
                              className="secondary-button"
                              type="button"
                              disabled={loading}
                              onClick={() => open({ id: item.id })}
                            >
                              回看草稿
                            </button>
                          )}
                          <button
                            className="text-button"
                            type="button"
                            disabled={loading}
                            onClick={() => {
                              if (window.confirm('删除这份研究草稿？'))
                                void execute({ type: 'delete', draftId: item.id });
                            }}
                          >
                            删除草稿
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
        </>
      )}
    </>
  );
}
