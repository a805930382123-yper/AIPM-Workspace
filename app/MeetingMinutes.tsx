import { MotionDialog, MotionDrawer, SlidingIndicator } from './motion';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  api,
  apiForm,
  ApiError,
  type ActiveOverlay,
  type LegacyMinuteVersion,
  type Meeting,
  type MeetingMinuteItem,
  type MeetingMinutesView,
  type MeetingMinuteUpload,
} from './api';
import { MeetingMinuteImport, type ImportFile } from './MeetingMinuteImport';
import { MergedMinuteReading, MinuteMarkdown } from './MeetingMinuteReading';
import { changeMinutesState, type MinutesState, type MinutesChange } from './meetingMinutesState';
import { useDialogFocus } from './components/useDialogFocus';
import { readQueryParams, updateRouteQuery } from './router/routes';
import { subscribePopState } from './router/useAppRoute';

type Props = { meeting: Meeting; onRefresh: () => void };
const errorText = (error: unknown) => (error instanceof Error ? error.message : '操作失败，请重试。');
function selection(meetingId: string) {
  const params = readQueryParams();
  return params.get('meeting') === meetingId
    ? { id: params.get('minuteItem'), merged: params.get('minuteView') === 'merged' }
    : { id: null, merged: false };
}
function MinuteOverlay({
  title,
  children,
  onClose,
  busy,
  drawer = false,
  getReturnFocus,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  busy: boolean;
  drawer?: boolean;
  getReturnFocus: () => HTMLElement | null;
}) {
  const focus = useDialogFocus<HTMLElement>(getReturnFocus);
  const closeOnScrim = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && !busy) onClose();
  };
  const panel = {
    ref: focus,
    'aria-modal': true,
    'aria-label': title,
    tabIndex: -1,
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      if (event.key === 'Escape' && !busy) {
        event.stopPropagation();
        onClose();
      }
    },
    children: (
      <>
        <header>
          <h3>{title}</h3>
          <button className="text-button" disabled={busy} onClick={onClose}>
            关闭
          </button>
        </header>
        {children}
      </>
    ),
  };
  return drawer ? (
    <div className="meeting-minute-backdrop" onMouseDown={closeOnScrim}>
      <MotionDrawer className="meeting-minute-dialog meeting-minute-history" {...panel} />
    </div>
  ) : (
    <MotionDialog
      scrimClassName="meeting-minute-backdrop"
      className="meeting-minute-dialog"
      onScrimMouseDown={closeOnScrim}
      {...panel}
    />
  );
}

export function MeetingMinutes({ meeting, onRefresh }: Props) {
  const endpoint = `/api/meetings/${encodeURIComponent(meeting.meeting_id)}/minutes`;
  const [view, setView] = useState<MeetingMinutesView | null>(null);
  const [state, setState] = useState<MinutesState>(() => ({
    minutes: [],
    activeMinuteId: selection(meeting.meeting_id).id,
    activeOverlay: { type: 'none' },
  }));
  const [mergedView, setMergedView] = useState(() => selection(meeting.meeting_id).merged);
  const [showOriginal, setShowOriginal] = useState(false);
  const [draft, setDraft] = useState<{ versionId: string; body: string } | null>(null);
  const [source, setSource] = useState<'paste' | 'file'>('paste');
  const [paste, setPaste] = useState('');
  const [pasteLabel, setPasteLabel] = useState('');
  const [files, setFiles] = useState<ImportFile[]>([]);
  const [rename, setRename] = useState('');
  const [history, setHistory] = useState<LegacyMinuteVersion[] | null>(null);
  const [checkedClear, setCheckedClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const section = useRef<HTMLElement>(null);
  const overlayTrigger = useRef<{ element: HTMLElement; minuteId?: string } | null>(null);
  const alive = useRef(false);
  const lock = useRef(false);
  const serial = useRef(0);
  const latestRevision = useRef(0);
  const navigation = useRef(0);
  const fileSequence = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const drag = useRef<string | null>(null);
  const { minutes: items, activeOverlay } = state;
  const item = items.find((entry) => entry.item_id === state.activeMinuteId) ?? items[0];
  const target =
    'targetMinuteId' in activeOverlay
      ? items.find((entry) => entry.item_id === activeOverlay.targetMinuteId)
      : undefined;
  const current = item?.current_version;
  const merged = mergedView && items.length > 1;
  const editing = !merged && !!draft && draft.versionId === current?.version_id;
  const dirty = editing && draft.body !== current?.editable_minutes;
  const updating = activeOverlay.type === 'replace';
  const mayImport = meeting.capabilities?.canImportMinutes;
  const retainedCount =
    view?.local_minute_version_count ?? meeting.local_minute_version_count ?? meeting.imports.length;
  const activeIndex = items.indexOf(item);
  const getReturnFocus = useCallback(() => {
    const saved = overlayTrigger.current;
    if (saved?.element.isConnected && (!saved.minuteId || saved.element.dataset.minuteId === saved.minuteId))
      return saved.element;
    return (
      section.current?.querySelector<HTMLElement>(
        '[role="tab"][aria-selected="true"], .meeting-minutes-empty button',
      ) ?? section.current
    );
  }, []);
  const setOverlay = (overlay: ActiveOverlay) => {
    if (activeOverlay.type === 'none' && overlay.type !== 'none') {
      const active = document.activeElement;
      if (active instanceof HTMLElement) {
        const element = active.closest('.meeting-minute-more')?.querySelector<HTMLElement>('summary') ?? active;
        overlayTrigger.current = { element, minuteId: element.dataset.minuteId };
      }
    }
    setState((previous) => ({ ...previous, activeOverlay: overlay }));
  };
  const closeOverlay = () => {
    setOverlay({ type: 'none' });
    setError('');
    clearInput();
  };

  useEffect(() => {
    alive.current = true;
    const unsubscribe = subscribePopState(() => {
      navigation.current += 1;
      const next = selection(meeting.meeting_id);
      setState((previous) => ({ ...previous, activeMinuteId: next.id, activeOverlay: { type: 'none' } }));
      setMergedView(next.merged);
      setShowOriginal(false);
    });
    return () => {
      alive.current = false;
      serial.current += 1;
      unsubscribe();
    };
  }, [meeting.meeting_id]);

  const apply = useCallback((result: MeetingMinutesView) => {
    if (result.revision < latestRevision.current) return;
    latestRevision.current = result.revision;
    setView((previous) => (!previous || previous.revision <= result.revision ? result : previous));
    setState((previous) => ({
      ...previous,
      minutes: result.items,
      activeMinuteId: result.items.some((entry) => entry.item_id === previous.activeMinuteId)
        ? previous.activeMinuteId
        : (result.items[0]?.item_id ?? null),
    }));
  }, []);
  const load = useCallback(
    (signal?: AbortSignal) => {
      const token = ++serial.current;
      return api<MeetingMinutesView>(endpoint, { signal })
        .then((result) => {
          if (!alive.current || token !== serial.current) return;
          apply(result);
          setConflict(false);
        })
        .catch((e: unknown) => {
          if (alive.current && token === serial.current && !signal?.aborted) setError(errorText(e));
        });
    },
    [apply, endpoint],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, meeting.revision]);

  function selectView(id: string | null, showMerged = false, push = true) {
    setState((previous) => ({ ...previous, activeMinuteId: id, activeOverlay: { type: 'none' } }));
    setMergedView(showMerged);
    setShowOriginal(false);
    if (readQueryParams().get('meeting') === meeting.meeting_id)
      updateRouteQuery(
        (params) => {
          params.delete('minuteItem');
          params.delete('minuteView');
          if (showMerged) params.set('minuteView', 'merged');
          else if (id) params.set('minuteItem', id);
        },
        { push },
      );
  }
  async function operate(run: () => Promise<void>, retained = '') {
    if (!view || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    setConflict(false);
    try {
      await run();
    } catch (e) {
      if (alive.current) {
        setError([errorText(e), retained].filter(Boolean).join(' '));
        setConflict(e instanceof ApiError && e.code === 'REVISION_CONFLICT');
      }
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  function clearInput() {
    setPaste('');
    setPasteLabel('');
    setFiles([]);
    if (fileInput.current) fileInput.current.value = '';
  }
  function openImport(overlay: ActiveOverlay) {
    clearInput();
    setError('');
    setSource('paste');
    setOverlay(overlay);
  }
  function chooseFiles(selected: File[]) {
    const next = (updating ? selected.slice(0, 1) : selected).map((file) => ({
      id: ++fileSequence.current,
      file,
      label: file.name
        .replace(/\.[^.]+$/, '')
        .trim()
        .slice(0, 100)
        .replace(/[\uD800-\uDBFF]$/, ''),
      ...(file.size > 2 * 1024 * 1024 ? { reason: '文件超过 2 MiB，请移除后换一份。' } : {}),
    }));
    setFiles((previous) => (updating ? next : [...previous, ...next]));
    if (fileInput.current) fileInput.current.value = '';
  }
  function finish(result: MeetingMinutesView, change: MinutesChange) {
    const next = changeMinutesState(state, change);
    apply(result);
    selectView(next.activeMinuteId, false, false);
    setState({
      ...next,
      minutes: result.items.map((entry) =>
        change.type === 'replaceSuccess' && entry.item_id === change.item.item_id
          ? { ...entry, label: next.minutes.find((value) => value.item_id === entry.item_id)!.label }
          : entry,
      ),
    });
  }
  async function importMinutes() {
    if (!view || (updating && !target)) return;
    const started = navigation.current;
    const path = updating ? `${endpoint}/${target!.item_id}/content` : endpoint;
    await operate(async () => {
      if (source === 'paste' || updating) {
        let result: MeetingMinutesView & { item?: MeetingMinuteItem; created_items?: MeetingMinuteItem[] };
        if (source === 'paste')
          result = await api(path, {
            method: updating ? 'PUT' : 'POST',
            body: JSON.stringify({
              baseRevision: view.revision,
              content: paste,
              ...(!updating && pasteLabel.trim() ? { label: pasteLabel } : {}),
            }),
          });
        else {
          const form = new FormData();
          form.append('file', files[0].file);
          form.append('baseRevision', String(view.revision));
          result = await apiForm(path, form, undefined, 'PUT');
        }
        if (!alive.current) return;
        const saved = (result.item ?? result.created_items?.[0])!;
        if (navigation.current === started)
          finish(result, { type: updating ? 'replaceSuccess' : 'addSuccess', item: saved });
        else apply(result);
        clearInput();
        setOverlay({ type: 'none' });
        setNotice(updating ? `已替换「${saved.label}」的内容` : `已添加「${saved.label}」`);
        onRefresh();
        return;
      }
      const queued = files.filter((entry) => entry.file.size <= 2 * 1024 * 1024);
      let revision = view.revision;
      let lastCreated: MeetingMinuteItem | undefined;
      let remaining = files;
      try {
        for (let offset = 0; offset < queued.length; offset += 8) {
          const batch = queued.slice(offset, offset + 8);
          const form = new FormData();
          form.append('baseRevision', String(revision));
          for (const entry of batch) {
            form.append('files[]', entry.file);
            form.append('labels[]', entry.label);
          }
          const result = await apiForm<MeetingMinuteUpload>(path, form, 422);
          if (!alive.current) return;
          apply(result);
          revision = result.revision;
          lastCreated = result.created_items.at(-1) ?? lastCreated;
          const failures = new Map(result.failed_files.map((failure) => [batch[failure.index].id, failure.reason]));
          const submitted = new Set(batch.map((entry) => entry.id));
          remaining = remaining.flatMap((entry) =>
            failures.has(entry.id)
              ? [{ ...entry, reason: failures.get(entry.id) }]
              : submitted.has(entry.id)
                ? []
                : [entry],
          );
          setFiles(remaining);
        }
      } finally {
        if (alive.current && lastCreated) {
          if (navigation.current === started) {
            selectView(lastCreated.item_id, false, false);
            setOverlay({ type: remaining.length ? 'add' : 'none' });
          }
          setNotice(`已添加「${lastCreated.label}」`);
          onRefresh();
        }
      }
      if (!remaining.length) {
        clearInput();
        setOverlay({ type: 'none' });
      } else setOverlay({ type: 'add' });
    }, '待导入内容仍保留。');
  }
  async function changeItems(
    path: string,
    method: string,
    fields: object,
    after?: (result: MeetingMinutesView) => void,
  ) {
    if (!view) return;
    await operate(async () => {
      const result = await api<MeetingMinutesView>(`${endpoint}/items${path}`, {
        method,
        body: JSON.stringify({ baseRevision: view.revision, ...fields }),
      });
      if (!alive.current) return;
      apply(result);
      setOverlay({ type: 'none' });
      after?.(result);
      onRefresh();
    });
  }
  function reorder(itemId: string, index: number) {
    const ids = items.map((entry) => entry.item_id);
    const old = ids.indexOf(itemId);
    if (old < 0 || old === index || index < 0 || index >= ids.length) return;
    ids.splice(old, 1);
    ids.splice(index, 0, itemId);
    void changeItems('/reorder', 'PUT', { item_ids: ids });
  }
  async function saveDraft() {
    if (!draft || !view) return;
    await operate(async () => {
      const result = await api<Meeting>(`${endpoint}/${draft.versionId}`, {
        method: 'PATCH',
        body: JSON.stringify({ baseRevision: view.revision, editable_minutes: draft.body }),
      });
      if (!alive.current) return;
      const body = result.imports.find((version) => version.import_id === draft.versionId)!.editable_minutes;
      apply({
        ...view,
        revision: result.revision,
        items: items.map((entry) =>
          entry.current_version_id === draft.versionId
            ? { ...entry, content: body, current_version: { ...entry.current_version, editable_minutes: body } }
            : entry,
        ),
      });
      setDraft(null);
      setNotice('纪要已保存。');
      onRefresh();
    }, '工作副本仍保留。');
  }
  async function clearAll() {
    if (!view || !checkedClear) return;
    await operate(async () => {
      const result = await api<Meeting>(endpoint, {
        method: 'DELETE',
        body: JSON.stringify({ baseRevision: view.revision, confirm: true }),
      });
      if (!alive.current) return;
      apply({
        meeting_id: meeting.meeting_id,
        revision: result.revision,
        items: [],
        item_count: 0,
        local_minute_version_count: 0,
      });
      selectView(null, false, false);
      setDraft(null);
      setNotice('全部本地纪要已清空。');
      onRefresh();
    });
  }
  async function copy(text: string, success: string) {
    try {
      await navigator.clipboard.writeText(text);
      if (alive.current) setNotice(success);
    } catch {
      if (alive.current) setError('无法访问剪贴板，请检查浏览器权限。');
    }
  }
  async function openHistory() {
    if (!item) return;
    setHistory(null);
    setError('');
    setOverlay({ type: 'legacyHistory', targetMinuteId: item.item_id });
    try {
      const result = await api<{ versions: LegacyMinuteVersion[] }>(`${endpoint}/${item.item_id}/versions`);
      if (alive.current) setHistory(result.versions);
    } catch (e) {
      if (alive.current) setError(errorText(e));
    }
  }

  return (
    <section ref={section} className="meeting-minutes" tabIndex={-1}>
      <header className="meeting-minute-header">
        <h3>{view ? `本地会议纪要 · ${items.length} 份` : '本地会议纪要'}</h3>
        {retainedCount > 0 && (
          <details className="meeting-minute-more">
            <summary aria-label="纪要更多操作">⋯ 更多</summary>
            <div>
              {item && !merged && items.length > 1 && (
                <>
                  <button
                    disabled={busy || editing || activeIndex <= 0}
                    onClick={() => reorder(item.item_id, activeIndex - 1)}
                  >
                    上移当前分场
                  </button>
                  <button
                    disabled={busy || editing || activeIndex >= items.length - 1}
                    onClick={() => reorder(item.item_id, activeIndex + 1)}
                  >
                    下移当前分场
                  </button>
                </>
              )}
              <button
                className="danger-button"
                disabled={!view || busy || editing}
                onClick={() => {
                  setCheckedClear(false);
                  setOverlay({ type: 'clear' });
                }}
              >
                清空全部本地纪要
              </button>
            </div>
          </details>
        )}
      </header>
      {error && activeOverlay.type === 'none' && (
        <div className="meeting-error" role="alert">
          {error}
          {(conflict || !view) && (
            <button disabled={busy} onClick={() => void load()}>
              重载最新版
            </button>
          )}
        </div>
      )}
      {!view && !error && <p role="status">正在读取本地纪要…</p>}
      {view && !items.length && (
        <div className="meeting-minutes-empty">
          <p>{mayImport ? '上传文件或粘贴文本，添加第一份会议纪要。' : meeting.capabilities?.importReason}</p>
          {mayImport && (
            <button className="primary-button" onClick={() => openImport({ type: 'add' })}>
              ＋ 添加第一份会议纪要
            </button>
          )}
        </div>
      )}
      {!!items.length && (
        <div className="meeting-minute-navigation">
          <nav className="meeting-minute-pills" aria-label="会议纪要分场" role="tablist">
            {items.map((entry, index) => (
              <button
                key={entry.item_id}
                type="button"
                role="tab"
                aria-selected={!merged && item?.item_id === entry.item_id}
                aria-pressed={!merged && item?.item_id === entry.item_id}
                className="meeting-minute-pill"
                title={entry.label}
                disabled={busy || editing}
                draggable={!busy && !editing && items.length > 1}
                onDragStart={(event) => {
                  drag.current = entry.item_id;
                  event.dataTransfer.setData('text/plain', entry.item_id);
                }}
                onDragEnd={() => {
                  drag.current = null;
                }}
                onDragOver={(event) => {
                  if (drag.current) event.preventDefault();
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (drag.current) reorder(drag.current, index);
                  drag.current = null;
                }}
                onClick={() => selectView(entry.item_id)}
                onKeyDown={(event) => {
                  if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
                    event.preventDefault();
                    const next =
                      event.key === 'Home'
                        ? 0
                        : event.key === 'End'
                          ? items.length - 1
                          : (index + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
                    selectView(items[next].item_id);
                    event.currentTarget.parentElement
                      ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                      [next]?.focus();
                  }
                }}
                onDoubleClick={() => {
                  setRename(entry.label);
                  setOverlay({ type: 'rename', targetMinuteId: entry.item_id });
                }}
              >
                {!merged && item?.item_id === entry.item_id && <SlidingIndicator layoutId="minutes-tab" />}
                <span className="tab-label">{entry.label}</span>
              </button>
            ))}
            {mayImport && (
              <button
                className="secondary-button meeting-minute-add"
                disabled={busy || editing}
                onClick={() => openImport({ type: 'add' })}
              >
                ＋ 添加纪要
              </button>
            )}
          </nav>
          {items.length > 1 && (
            <button
              className="text-button"
              aria-pressed={merged}
              disabled={busy || editing}
              onClick={() => selectView(null, true)}
            >
              合并预览
            </button>
          )}
        </div>
      )}
      {merged && (
        <MergedMinuteReading
          items={items}
          onCopy={(text) => void copy(text, '已复制合并全文。')}
          onSelect={selectView}
        />
      )}
      {!merged && item && current && (
        <div className="meeting-minute-version" role="tabpanel" aria-label={item.label}>
          <div className="meeting-minute-meta">
            <span>{current.filename ?? '粘贴纪要'}</span>
            {current.download_url && (
              <a href={current.download_url} download>
                下载原文件
              </a>
            )}
            <span className={`meeting-minute-raw-status${current.raw_registered ? ' registered' : ''}`}>
              {current.raw_registered ? '已登记 Raw' : '未登记 Raw'}
            </span>
            <button
              type="button"
              disabled={
                busy || !view || meeting.confidentiality === 'Restricted' || meeting.storage_mode !== 'local_archive'
              }
              onClick={() =>
                void operate(async () => {
                  if (!view) return;
                  let revision = view.revision;
                  const base = '/api/meetings/' + meeting.meeting_id;
                  if (!current.raw_registered) {
                    if (
                      !window.confirm(
                        'M04 本机授权：允许将本次纪要登记为仅限本机的 Raw，并关联到工作事项？会议内容不可发送到外部 AI。',
                      )
                    )
                      return;
                    if (!meeting.raw_transfer_authorized) {
                      revision = (
                        await api<Meeting>(base + '/policy', {
                          method: 'PATCH',
                          body: JSON.stringify({
                            baseRevision: revision,
                            raw_transfer_authorized: true,
                            confirm_raw_transfer: true,
                          }),
                        })
                      ).revision;
                    }
                    const result = await api<import('./api/meeting').MeetingRawBatchResult>(base + '/raw/register', {
                      method: 'POST',
                      body: JSON.stringify({
                        baseRevision: revision,
                        requestId: crypto.randomUUID(),
                        confirm: true,
                        force_reregister: false,
                        mode: 'separate',
                        targets: [{ item_id: item.item_id, version_id: current.version_id }],
                      }),
                    });
                    if (!result.results[0]?.raw_record_id)
                      throw new Error(result.results[0]?.message ?? 'Raw 登记失败。');
                    revision = result.meeting.revision;
                  }
                  await api(base + '/minute-work', {
                    method: 'POST',
                    body: JSON.stringify({
                      itemId: item.item_id,
                      versionId: current.version_id,
                      baseRevision: revision,
                    }),
                  });
                  await load();
                  onRefresh();
                  setNotice('已创建或找回关联工作事项。');
                })
              }
            >
              转为工作事项
            </button>
            <span className="meeting-minute-digest">
              <button
                className="text-button"
                aria-label="复制 SHA-256"
                aria-describedby="minute-sha-tooltip"
                onClick={() => void copy(current.sha256, '已复制 SHA-256。')}
              >
                ⓘ
              </button>
              <span id="minute-sha-tooltip" role="tooltip">
                SHA-256 {current.sha256}（点击图标复制）
              </span>
            </span>
            <details className="meeting-minute-more meeting-minute-item-more">
              <summary data-minute-id={item.item_id} aria-label="此份纪要更多操作">
                ⋯
              </summary>
              <div
                onClick={(event) => {
                  const details = event.currentTarget.closest('details');
                  if (details) details.open = false;
                }}
              >
                <button
                  disabled={busy || editing}
                  onClick={() => {
                    setRename(item.label);
                    setOverlay({ type: 'rename', targetMinuteId: item.item_id });
                  }}
                >
                  重命名
                </button>
                {mayImport && (
                  <button
                    disabled={busy || editing}
                    onClick={() => openImport({ type: 'replace', targetMinuteId: item.item_id })}
                  >
                    替换这份内容
                  </button>
                )}
                {item.legacyVersionCount > 1 && (
                  <button disabled={busy || editing} onClick={() => void openHistory()}>
                    查看历史版本（{item.legacyVersionCount}）
                  </button>
                )}
                <hr />
                <button
                  className="danger-button"
                  disabled={busy || editing}
                  onClick={() => setOverlay({ type: 'delete', targetMinuteId: item.item_id })}
                >
                  删除此份
                </button>
              </div>
            </details>
          </div>
          {editing ? (
            <>
              <label className="field">
                工作副本
                <textarea
                  aria-label="编辑纪要工作副本"
                  value={draft.body}
                  disabled={busy}
                  onChange={(event) => setDraft({ ...draft, body: event.target.value })}
                />
              </label>
              <div className="meeting-minute-actions">
                <button className="primary-button" disabled={busy || !dirty} onClick={() => void saveDraft()}>
                  {busy ? '正在保存…' : '保存工作副本'}
                </button>
                <button className="secondary-button" disabled={busy} onClick={() => setDraft(null)}>
                  取消编辑
                </button>
              </div>
            </>
          ) : (
            <>
              {showOriginal ? (
                <pre className="meeting-minute-source-text" aria-label="纪要原始文本">
                  {current.content_text}
                </pre>
              ) : (
                <div className="meeting-minute-reader">
                  <MinuteMarkdown text={current.editable_minutes} />
                </div>
              )}
              <div className="meeting-minute-actions">
                <button className="text-button" disabled={busy} onClick={() => setShowOriginal(!showOriginal)}>
                  {showOriginal ? '阅读工作副本' : '查看原文'}
                </button>
                {mayImport && (
                  <button
                    className="secondary-button"
                    disabled={busy || activeOverlay.type !== 'none'}
                    onClick={() => setDraft({ versionId: current.version_id, body: current.editable_minutes })}
                  >
                    编辑工作副本
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}
      {activeOverlay.type !== 'none' && (
        <MinuteOverlay
          key={activeOverlay.type + ('targetMinuteId' in activeOverlay ? activeOverlay.targetMinuteId : '')}
          title={
            activeOverlay.type === 'add'
              ? '添加会议纪要'
              : activeOverlay.type === 'replace'
                ? '替换这份内容'
                : activeOverlay.type === 'rename'
                  ? '重命名纪要'
                  : activeOverlay.type === 'legacyHistory'
                    ? `「${target?.label}」的历史版本`
                    : activeOverlay.type === 'clear'
                      ? '清空全部本地纪要'
                      : '删除此份纪要'
          }
          busy={busy}
          onClose={closeOverlay}
          getReturnFocus={getReturnFocus}
          drawer={activeOverlay.type === 'legacyHistory'}
        >
          {error && (
            <div role="alert" className="meeting-error">
              {error}
              {conflict && (
                <button disabled={busy} onClick={() => void load()}>
                  重载最新版
                </button>
              )}
            </div>
          )}
          {(activeOverlay.type === 'add' || activeOverlay.type === 'replace') && (
            <MeetingMinuteImport
              itemLabel={target?.label}
              updating={updating}
              drawerDisabled={busy}
              source={source}
              paste={paste}
              pasteLabel={pasteLabel}
              files={files}
              fileInput={fileInput}
              setSource={setSource}
              setPaste={setPaste}
              setPasteLabel={setPasteLabel}
              setFiles={setFiles}
              chooseFiles={chooseFiles}
              onSubmit={() => void importMinutes()}
              onClear={clearInput}
            />
          )}
          {activeOverlay.type === 'rename' && target && (
            <form
              className="meeting-minute-rename"
              onSubmit={(event) => {
                event.preventDefault();
                if (rename.trim()) void changeItems(`/${target.item_id}`, 'PATCH', { label: rename });
              }}
            >
              <label className="field">
                标签名称
                <input
                  aria-label="分场标签"
                  autoFocus
                  maxLength={100}
                  value={rename}
                  disabled={busy}
                  onChange={(event) => setRename(event.target.value)}
                />
              </label>
              <button className="primary-button" type="submit" disabled={busy || !rename.trim()}>
                保存名称
              </button>
              <button className="text-button" type="button" disabled={busy} onClick={closeOverlay}>
                取消
              </button>
            </form>
          )}
          {activeOverlay.type === 'delete' && target && (
            <>
              <p>确认删除「{target.label}」？删除后将无法恢复。</p>
              <p>同一会议的其他纪要与已登记的本机 Raw 会保留。</p>
              <div className="meeting-minute-actions">
                <button
                  className="primary-button danger-fill"
                  disabled={busy}
                  onClick={() =>
                    void changeItems(`/${target.item_id}`, 'DELETE', { confirm: true }, (result) =>
                      finish(result, { type: 'deleteSuccess', id: target.item_id }),
                    )
                  }
                >
                  确认删除
                </button>
                <button className="secondary-button" disabled={busy} onClick={closeOverlay}>
                  取消
                </button>
              </div>
            </>
          )}
          {activeOverlay.type === 'clear' && (
            <>
              <p>清空全部 {retainedCount} 个本地纪要版本？</p>
              <label className="meeting-check">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={checkedClear}
                  onChange={(event) => setCheckedClear(event.target.checked)}
                />
                我确认清空原件、工作副本和已删除的分场。飞书资料和已登记的本机 Raw 会保留。
              </label>
              <div className="meeting-minute-actions">
                <button
                  className="primary-button danger-fill"
                  disabled={busy || !checkedClear}
                  onClick={() => void clearAll()}
                >
                  确认清空全部
                </button>
                <button className="secondary-button" disabled={busy} onClick={closeOverlay}>
                  取消
                </button>
              </div>
            </>
          )}
          {activeOverlay.type === 'legacyHistory' && target && (
            <>
              {history === null ? (
                <p role="status">正在读取历史版本…</p>
              ) : (
                <>
                  <p>历史版本只读。拆分后每个版本会成为独立纪要。</p>
                  <button
                    className="primary-button"
                    disabled={busy}
                    onClick={() =>
                      void changeItems(`/${target.item_id}/split-versions`, 'POST', {}, (result) => {
                        selectView(
                          result.items.some((entry) => entry.item_id === item?.item_id)
                            ? item.item_id
                            : (result.items[0]?.item_id ?? null),
                          false,
                          false,
                        );
                        setNotice('历史版本已拆分。');
                      })
                    }
                  >
                    拆分为独立纪要
                  </button>
                  {history.map((version) => (
                    <section className="meeting-minute-history-entry" key={version.versionId}>
                      <h4>
                        {version.versionLabel} · {version.originalFilename ?? '粘贴纪要'}
                      </h4>
                      <time>{new Date(version.createdAt).toLocaleString('zh-CN')}</time>
                      <MinuteMarkdown text={version.content} />
                    </section>
                  ))}
                </>
              )}
            </>
          )}
        </MinuteOverlay>
      )}
      <div className="meeting-minute-save">
        <span role="status">{busy ? '处理中…' : editing && dirty ? '工作副本尚未保存' : notice}</span>
        {editing && (
          <button className="primary-button" disabled={busy || !dirty} onClick={() => void saveDraft()}>
            保存会议档案
          </button>
        )}
      </div>
    </section>
  );
}
