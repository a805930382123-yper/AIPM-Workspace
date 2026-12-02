import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  api,
  type Meeting,
  type MeetingMinuteItem,
  type MeetingMinutesView,
  type MeetingRawBatchResult,
  type MeetingRawLink,
  type MeetingRawMode,
} from './api';

type Props = {
  meeting: Meeting;
  onRefresh: () => void;
  onRawChanged?: () => Promise<void>;
  onOpenRaw?: (id: string) => void;
};
type RegisterResult = Meeting & { raw_id: string; reused: boolean };
type Selection = { anchor: string; version: string; checked: boolean };
const textError = (error: unknown) => (error instanceof Error ? error.message : '操作失败，请重试。');
const statusLabels: Record<MeetingRawLink['status'], string> = {
  pending: '登记中',
  linked: '已关联',
  failed: '登记失败',
  unlinked: '已解除',
  raw_deleted: 'Raw已删除',
};

export function MeetingRawLinks(props: Props) {
  return <MeetingRawLinksContent key={props.meeting.meeting_id} {...props} />;
}

function MeetingRawLinksContent({ meeting, onRefresh, onRawChanged, onOpenRaw }: Props) {
  const endpoint = `/api/meetings/${encodeURIComponent(meeting.meeting_id)}`;
  const [localMeeting, setLocalMeeting] = useState<Meeting | null>(null);
  const current = localMeeting && localMeeting.revision >= meeting.revision ? localMeeting : meeting;
  const canRegister = current.capabilities?.canRegisterRaw === true;
  const [minutes, setMinutes] = useState<MeetingMinutesView | null>(null);
  const [readError, setReadError] = useState('');
  const [selections, setSelections] = useState<Record<string, Selection>>({});
  const [chosenMode, setMode] = useState<MeetingRawMode>('separate');
  const [force, setForce] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [outcomes, setOutcomes] = useState<MeetingRawBatchResult['results']>([]);
  const [retry, setRetry] = useState<MeetingRawLink | null>(null);
  const [unlinkId, setUnlinkId] = useState<string | null>(null);
  const [unlinkConfirmed, setUnlinkConfirmed] = useState(false);
  const alive = useRef(false);
  const lock = useRef(false);
  const request = useRef<{ fingerprint: string; id: string } | null>(null);
  const loadToken = useRef(0);
  const registered = new Set(
    current.raw_links
      .filter((link) => link.status === 'linked')
      .flatMap((link) => link.sources?.map((source) => source.version_id) ?? [link.import_id]),
  );
  const items = minutes?.items ?? [];
  const getSelection = (item: MeetingMinuteItem): Selection => {
    const saved = selections[item.item_id];
    return saved?.anchor === item.current_version_id &&
      item.versions.some((version) => version.version_id === saved.version)
      ? saved
      : {
          anchor: item.current_version_id,
          version: item.current_version_id,
          checked: !registered.has(item.current_version_id),
        };
  };
  const targets = items
    .filter((item) => getSelection(item).checked)
    .map((item) => ({
      item_id: item.item_id,
      version_id: getSelection(item).version,
    }));
  const mergedAllowed = targets.length >= 2;
  const mode = mergedAllowed ? chosenMode : 'separate';
  const hasRegistered = targets.some((target) => registered.has(target.version_id));
  const revision = Math.max(current.revision, minutes?.revision ?? 0);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      loadToken.current += 1;
    };
  }, []);

  const loadMinutes = useCallback(
    (signal?: AbortSignal) => {
      const token = ++loadToken.current;
      return api<MeetingMinutesView>(`${endpoint}/minutes?include_content=false`, { signal })
        .then((view) => {
          if (alive.current && token === loadToken.current && !signal?.aborted) {
            setMinutes(view);
            setReadError('');
          }
        })
        .catch((error: unknown) => {
          if (alive.current && token === loadToken.current && !signal?.aborted) setReadError(textError(error));
        });
    },
    [endpoint],
  );

  useEffect(() => {
    if (!canRegister) return;
    const controller = new AbortController();
    void loadMinutes(controller.signal);
    return () => controller.abort();
  }, [canRegister, loadMinutes, meeting.revision]);

  function updateSelection(item: MeetingMinuteItem, value: Partial<Pick<Selection, 'version' | 'checked'>>) {
    setSelections({ ...selections, [item.item_id]: { ...getSelection(item), ...value } });
    setConfirmed(false);
    setForce(false);
  }

  async function operate(work: () => Promise<void>, retained: string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setConflict(false);
    try {
      await work();
    } catch (error) {
      if (alive.current) {
        setError(`${textError(error)} ${retained}`);
        setConflict(error instanceof ApiError && error.status === 409);
      }
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }

  async function reload() {
    await operate(async () => {
      const latest = await api<Meeting>(endpoint);
      if (!alive.current) return;
      setLocalMeeting(latest);
      await loadMinutes();
      if (alive.current) onRefresh();
    }, '登记选择仍保留。');
  }

  async function register() {
    if (!canRegister || !minutes || !confirmed || !targets.length) return;
    const payload = { mode, targets, force_reregister: hasRegistered && force };
    const fingerprint = JSON.stringify(payload);
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, id: crypto.randomUUID() };
    const requestId = request.current.id;
    await operate(async () => {
      const result = await api<MeetingRawBatchResult>(`${endpoint}/raw/register`, {
        method: 'POST',
        body: JSON.stringify({ ...payload, baseRevision: minutes.revision, requestId, confirm: true }),
      });
      if (!alive.current) return;
      setLocalMeeting(result.meeting);
      setOutcomes(result.results);
      setSelections({});
      setConfirmed(false);
      setForce(false);
      request.current = null;
      onRefresh();
      if (result.results.some((entry) => entry.raw_record_id)) await onRawChanged?.();
      if (alive.current) await loadMinutes();
    }, '登记选择仍保留。');
  }

  async function resume(link: MeetingRawLink) {
    if (!canRegister) return;
    await operate(async () => {
      const result = await api<RegisterResult>(
        link.sources ? `${endpoint}/raw-links/${link.request_id}/retry` : `${endpoint}/raw-links`,
        {
          method: 'POST',
          body: JSON.stringify(
            link.sources
              ? { confirm: true }
              : { baseRevision: revision, requestId: link.request_id, import_id: link.import_id, confirm: true },
          ),
        },
      );
      if (!alive.current) return;
      setLocalMeeting(result);
      setRetry(null);
      setOutcomes((entries) => entries.filter((entry) => entry.request_id !== link.request_id));
      onRefresh();
      await onRawChanged?.();
    }, '可继续使用同一请求恢复。');
  }

  async function unlink(link: MeetingRawLink) {
    if (!unlinkConfirmed) return;
    await operate(async () => {
      const result = await api<Meeting>(`${endpoint}/raw-links/${encodeURIComponent(link.raw_id)}`, {
        method: 'DELETE',
        body: JSON.stringify({ baseRevision: revision, confirm: true }),
      });
      if (!alive.current) return;
      setLocalMeeting(result);
      setUnlinkId(null);
      setUnlinkConfirmed(false);
      onRefresh();
    }, '解除确认仍保留。');
  }

  return (
    <section className="meeting-raw-links" aria-label="会议 Raw 登记">
      <header>
        <div>
          <h3>Raw 本机登记</h3>
          <p>登记所选版本的导入原文。会议 Raw 仅用于本机查阅。</p>
        </div>
      </header>
      {error && (
        <div className="meeting-error" role="alert">
          <span>
            {error}
            {conflict && <p>载入最新记录后重新检查。</p>}
          </span>
          {conflict && (
            <button className="text-button" disabled={busy} onClick={() => void reload()}>
              重载最新版
            </button>
          )}
        </div>
      )}
      <div className="meeting-raw-register">
        {canRegister ? (
          <>
            {readError ? (
              <div className="meeting-error" role="alert">
                <span>{readError}</span>
                <button className="text-button" onClick={() => void loadMinutes()}>
                  重新读取分场
                </button>
              </div>
            ) : !minutes ? (
              <p className="meeting-raw-hint">正在读取分场…</p>
            ) : !items.length ? (
              <p className="meeting-raw-hint">添加会议纪要后即可登记。</p>
            ) : null}
            {!!items.length && (
              <>
                <fieldset className="meeting-raw-modes">
                  <legend>登记方式</legend>
                  <label className="meeting-check">
                    <input
                      type="radio"
                      name="raw-mode"
                      checked={mode === 'separate'}
                      disabled={busy}
                      onChange={() => {
                        setMode('separate');
                        setConfirmed(false);
                      }}
                    />
                    按分场分别登记
                  </label>
                  <label className="meeting-check">
                    <input
                      type="radio"
                      name="raw-mode"
                      checked={mode === 'merged'}
                      disabled={busy || !mergedAllowed}
                      onChange={() => {
                        setMode('merged');
                        setConfirmed(false);
                      }}
                    />
                    合并为一份登记
                  </label>
                  {!mergedAllowed && <small>至少选择两份才能合并。</small>}
                </fieldset>
                <ul className="meeting-raw-targets">
                  {items.map((item) => {
                    const selected = getSelection(item);
                    const version =
                      item.versions.find((value) => value.version_id === selected.version) ?? item.current_version;
                    const isRegistered = registered.has(version.version_id);
                    return (
                      <li key={item.item_id}>
                        <label className="meeting-check">
                          <input
                            type="checkbox"
                            checked={selected.checked}
                            disabled={busy}
                            onChange={(event) => updateSelection(item, { checked: event.target.checked })}
                          />
                          <strong>{item.label}</strong>
                        </label>
                        <span>{version.filename ?? '粘贴纪要'}</span>
                        <span className={`meeting-minute-raw-status${isRegistered ? ' registered' : ''}`}>
                          {isRegistered ? '已登记' : '未登记'}
                        </span>
                        {item.version_count > 1 ? (
                          <select
                            aria-label={`${item.label} 的 Raw 登记版本`}
                            value={version.version_id}
                            disabled={busy}
                            onChange={(event) =>
                              updateSelection(item, {
                                version: event.target.value,
                                checked: !registered.has(event.target.value),
                              })
                            }
                          >
                            {item.versions.map((entry) => (
                              <option key={entry.version_id} value={entry.version_id}>
                                v{entry.version_no}
                                {entry.version_id === item.current_version_id ? '（当前）' : '（历史）'}
                                {registered.has(entry.version_id) ? ' · 已登记' : ''}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <small>v{version.version_no}</small>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {hasRegistered && (
                  <>
                    <p className="meeting-raw-hint">
                      {mode === 'separate' ? '已登记且内容相同的版本默认跳过。' : '已有相同的合并登记时默认跳过。'}
                    </p>
                    <label className="meeting-check">
                      <input
                        type="checkbox"
                        checked={force}
                        disabled={busy}
                        onChange={(event) => {
                          setForce(event.target.checked);
                          setConfirmed(false);
                        }}
                      />
                      如有相同的登记，仍创建新的 Raw。
                    </label>
                  </>
                )}
                <label className="meeting-check">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    disabled={busy || !targets.length}
                    onChange={(event) => setConfirmed(event.target.checked)}
                  />
                  我确认把所选版本的导入原文登记为本机 Raw。
                </label>
                <button
                  className="primary-button"
                  disabled={busy || !confirmed || !targets.length || !!readError}
                  onClick={() => void register()}
                >
                  {busy ? '登记中…' : `登记所选 ${targets.length} 份到本机 Raw`}
                </button>
              </>
            )}
          </>
        ) : (
          <p className="meeting-raw-hint">{current.capabilities?.rawReason || '当前会议策略不允许登记Raw。'}</p>
        )}
      </div>
      {!!outcomes.length && (
        <ul className="meeting-raw-outcomes" aria-label="本次登记结果" aria-live="polite">
          {outcomes.map((outcome) => (
            <li key={outcome.item_id}>
              <strong>{items.find((item) => item.item_id === outcome.item_id)?.label ?? outcome.version_id}</strong>
              <span>
                {outcome.status === 'registered'
                  ? '登记成功'
                  : outcome.status === 'skipped_duplicate'
                    ? '内容未变更，已跳过重复登记'
                    : (outcome.message ?? '登记失败，可重试。')}
              </span>
            </li>
          ))}
        </ul>
      )}
      {retry && (
        <div className="meeting-confirm">
          <span>按原登记请求恢复「{retry.raw_title}」。</span>
          <div>
            <button className="primary-button" disabled={busy || !canRegister} onClick={() => void resume(retry)}>
              恢复
            </button>
            <button className="secondary-button" disabled={busy} onClick={() => setRetry(null)}>
              取消
            </button>
          </div>
        </div>
      )}
      <div className="meeting-raw-list">
        {current.raw_links.length === 0 ? (
          <p className="meeting-raw-empty">暂无Raw登记记录。</p>
        ) : (
          current.raw_links.map((link) => {
            const version = current.imports.find((entry) => entry.import_id === link.import_id);
            return (
              <article key={link.request_id} className={`meeting-raw-link ${link.status}`}>
                <div>
                  <b>{statusLabels[link.status]}</b>
                  <span>{link.raw_title}</span>
                </div>
                <dl>
                  <div>
                    <dt>Raw ID</dt>
                    <dd>
                      <code>{link.raw_id}</code>
                    </dd>
                  </div>
                  {link.sources ? (
                    link.sources.map((source) => (
                      <div key={source.version_id}>
                        <dt>{source.label}</dt>
                        <dd>
                          {source.filename ?? '粘贴纪要'} · <code>{source.version_id}</code>
                        </dd>
                      </div>
                    ))
                  ) : (
                    <div>
                      <dt>来源版本</dt>
                      <dd>
                        {version ? new Date(version.imported_at).toLocaleString('zh-CN') : '纪要已删除'} ·{' '}
                        {link.import_id}
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>{link.sources ? '合并 SHA-256' : '原件 SHA-256'}</dt>
                    <dd>
                      <code>{link.original_sha256}</code>
                    </dd>
                  </div>
                  {link.status === 'failed' && link.error && (
                    <div>
                      <dt>失败代码</dt>
                      <dd>{link.error.code}</dd>
                    </div>
                  )}
                </dl>
                <div className="meeting-raw-actions">
                  {['failed', 'pending'].includes(link.status) && (
                    <button className="secondary-button" disabled={busy || !canRegister} onClick={() => setRetry(link)}>
                      使用同一请求重试
                    </button>
                  )}
                  {link.status === 'linked' && unlinkId !== link.raw_id && (
                    <button
                      className="secondary-button danger-button"
                      disabled={busy}
                      onClick={() => {
                        setUnlinkId(link.raw_id);
                        setUnlinkConfirmed(false);
                      }}
                    >
                      解除展示关联
                    </button>
                  )}
                  {link.status === 'linked' && onOpenRaw && (
                    <button className="secondary-button" onClick={() => onOpenRaw(link.raw_id)}>
                      查看 Raw
                    </button>
                  )}
                  {link.status === 'linked' && unlinkId === link.raw_id && (
                    <>
                      <label className="meeting-check">
                        <input
                          type="checkbox"
                          checked={unlinkConfirmed}
                          onChange={(event) => setUnlinkConfirmed(event.target.checked)}
                        />
                        我确认仅解除展示关联，不删除Raw。
                      </label>
                      <button
                        className="secondary-button"
                        disabled={busy}
                        onClick={() => {
                          setUnlinkId(null);
                          setUnlinkConfirmed(false);
                        }}
                      >
                        取消
                      </button>
                      <button
                        className="primary-button danger-fill"
                        disabled={busy || !unlinkConfirmed}
                        onClick={() => void unlink(link)}
                      >
                        确认解除
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          })
        )}
      </div>
    </section>
  );
}
