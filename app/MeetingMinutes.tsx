import { useCallback, useEffect, useRef, useState } from 'react';
import {
  api,
  apiForm,
  ApiError,
  type Meeting,
  type MeetingMinuteDuplicate,
  type MeetingMinuteItem,
  type MeetingMinutesView,
  type MeetingMinuteUpload,
  type MeetingMinuteUploadFailure,
} from './api';
import { MeetingMinuteImport, type ImportFile } from './MeetingMinuteImport';
import { MergedMinuteReading, MinuteMarkdown } from './MeetingMinuteReading';
import { readQueryParams, updateRouteQuery } from './router/routes';
import { subscribePopState } from './router/useAppRoute';

type Props = { meeting: Meeting; onRefresh: () => void };
type Confirmation = 'delete' | 'clear' | 'split';
const errorText = (error: unknown) => (error instanceof Error ? error.message : '操作失败，请重试。');

function readSelection(meetingId: string) {
  const params = readQueryParams();
  return params.get('meeting') === meetingId
    ? { item: params.get('minuteItem'), merged: params.get('minuteView') === 'merged' }
    : { item: null, merged: false };
}

function fileLabel(filename: string) {
  const stem = filename.replace(/\.[^.]+$/, '').trim();
  const session = stem.match(
    /(?:^|[_\s-])(第[一二三四五六七八九十百\d]+(?:部分|[场段节])|上午场|下午场|晚场|上篇|下篇|补充[版记录]*|Part\s*\d+)$/i,
  )?.[1];
  return session && session.length <= 100
    ? session
    : Array.from(
        stem
          .replace(/^\d{8}[_\s-]*/, '')
          .replace(/会议纪要/g, '')
          .replace(/^[_\s-]+|[_\s-]+$/g, ''),
      )
        .slice(0, 16)
        .join('')
        .trim();
}

export function MeetingMinutes({ meeting, onRefresh }: Props) {
  const endpoint = `/api/meetings/${encodeURIComponent(meeting.meeting_id)}/minutes`;
  const [view, setView] = useState<MeetingMinutesView | null>(null);
  const [selection, setSelection] = useState(() => readSelection(meeting.meeting_id));
  const [historyId, setHistoryId] = useState('');
  const [showOriginal, setShowOriginal] = useState(false);
  const [draft, setDraft] = useState<{ versionId: string; body: string } | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [revisionTarget, setRevisionTarget] = useState<string | null>(null);
  const [source, setSource] = useState<'paste' | 'file'>('paste');
  const [paste, setPaste] = useState('');
  const [pasteLabel, setPasteLabel] = useState('');
  const [files, setFiles] = useState<ImportFile[]>([]);
  const [rename, setRename] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [checkedClear, setCheckedClear] = useState(false);
  const [splitHintDismissed, setSplitHintDismissed] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const alive = useRef(false);
  const lock = useRef(false);
  const serial = useRef(0);
  const fileSequence = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const drag = useRef<string | null>(null);
  const navigation = useRef(0);
  const items = view?.items ?? [];
  const merged = selection.merged && items.length > 1;
  const item = items.find((entry) => entry.item_id === selection.item) ?? items[0];
  const current = item?.current_version;
  const viewed = item?.versions.find((version) => version.version_id === historyId) ?? current;
  const editing = !merged && !!draft && draft.versionId === current?.version_id;
  const dirty = editing && draft.body !== current?.editable_minutes;
  const pendingImport = !!paste.trim() || files.length > 0;
  const updating = !merged && !!item && item.item_id === revisionTarget;
  const blockedImport = !!revisionTarget && !updating && pendingImport;
  const mayImport = meeting.capabilities?.canImportMinutes;
  const drawerOpen = !!view && mayImport && (drawer || !items.length);
  const retainedCount =
    view?.local_minute_version_count ?? meeting.local_minute_version_count ?? meeting.imports.length;
  const activeIndex = items.indexOf(item);

  useEffect(() => {
    alive.current = true;
    const unsubscribe = subscribePopState(() => {
      navigation.current += 1;
      setSelection(readSelection(meeting.meeting_id));
      setHistoryId('');
      setShowOriginal(false);
      setRename(null);
      setConfirmation(null);
    });
    return () => {
      alive.current = false;
      serial.current += 1;
      unsubscribe();
    };
  }, [meeting.meeting_id]);

  const apply = useCallback((result: MeetingMinutesView) => {
    setView((previous) => (!previous || previous.revision <= result.revision ? result : previous));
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
    setSelection({ item: id, merged: showMerged });
    setHistoryId('');
    setShowOriginal(false);
    setRename(null);
    setConfirmation(null);
    if (readQueryParams().get('meeting') === meeting.meeting_id) {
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
      if (!alive.current) return;
      setError([errorText(e), retained].filter(Boolean).join(' '));
      setConflict(e instanceof ApiError && e.code === 'REVISION_CONFLICT');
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

  function chooseFiles(selected: File[]) {
    if (!selected.length) return;
    const next = (updating ? selected.slice(0, 1) : selected).map((file) => ({
      id: ++fileSequence.current,
      file,
      label: fileLabel(file.name),
      ...(file.size > 2 * 1024 * 1024 ? { reason: '文件超过 2 MiB，请移除后换一份。' } : {}),
    }));
    setFiles((previous) => (updating ? next : [...previous, ...next]));
    if (fileInput.current) fileInput.current.value = '';
    setError('');
    setNotice('');
  }

  function startUpdate() {
    if (!item) return;
    if (pendingImport && !updating) {
      setError('请先保存或清空待导入内容，再更新当前份。');
      return;
    }
    setRevisionTarget(item.item_id);
    setDrawer(true);
  }

  async function importMinutes(force = false) {
    if (!view || blockedImport) return;
    const target = updating ? `${endpoint}/items/${item.item_id}/versions` : `${endpoint}/items`;
    const started = navigation.current;
    await operate(async () => {
      setDrawer(true);
      if (source === 'paste' || updating) {
        let result: MeetingMinutesView & { item?: MeetingMinuteItem; created_items?: MeetingMinuteItem[] };
        if (source === 'paste') {
          result = await api(target, {
            method: 'POST',
            body: JSON.stringify({
              baseRevision: view.revision,
              source_type: 'text',
              content_text: paste,
              ...(!updating && pasteLabel.trim() ? { label: pasteLabel } : {}),
            }),
          });
        } else {
          const body = new FormData();
          body.append('file', files[0].file);
          body.append('baseRevision', String(view.revision));
          result = await apiForm(target, body);
        }
        if (!alive.current) return;
        apply(result);
        if (navigation.current === started)
          selectView((result.item ?? result.created_items?.[0])!.item_id, false, false);
        clearInput();
        setDrawer(false);
        setRevisionTarget(null);
        setNotice('纪要已保存。');
        onRefresh();
        return;
      }

      const queued = files.filter((entry) => entry.file.size <= 2 * 1024 * 1024 && !!entry.duplicate === force);
      let revision = view.revision;
      let firstCreated: string | undefined;
      let saved = 0;
      let remaining = files;
      try {
        for (let offset = 0; offset < queued.length; offset += 8) {
          const batch = queued.slice(offset, offset + 8);
          const form = new FormData();
          form.append('baseRevision', String(revision));
          if (force) form.append('allow_duplicate', 'true');
          for (const entry of batch) {
            form.append('files[]', entry.file);
            form.append('labels[]', entry.label);
          }
          let failures: MeetingMinuteUploadFailure[];
          let duplicates: MeetingMinuteDuplicate[];
          try {
            const result = await apiForm<MeetingMinuteUpload>(target, form, 422);
            if (!alive.current) return;
            apply(result);
            revision = result.revision;
            failures = result.failed_files;
            duplicates = result.duplicate_files;
            if (result.created_items.length) {
              firstCreated ??= result.created_items[0].item_id;
              saved += result.created_items.length;
            }
          } catch (e) {
            if (!(e instanceof ApiError) || e.code !== 'DUPLICATE_MINUTE_FILE') throw e;
            ({ failed_files: failures, duplicate_files: duplicates } = e.details as {
              failed_files: MeetingMinuteUploadFailure[];
              duplicate_files: MeetingMinuteDuplicate[];
            });
          }
          const rejected = new Map<number, ImportFile>();
          for (const failed of failures)
            rejected.set(batch[failed.index].id, { ...batch[failed.index], reason: failed.reason, duplicate: false });
          for (const duplicate of duplicates)
            rejected.set(batch[duplicate.index].id, {
              ...batch[duplicate.index],
              reason: `与「${duplicate.label}」内容完全一致`,
              duplicate: true,
            });
          const submitted = new Set(batch.map((entry) => entry.id));
          remaining = remaining.flatMap((entry) => {
            const rejectedEntry = rejected.get(entry.id);
            return rejectedEntry ? [rejectedEntry] : submitted.has(entry.id) ? [] : [entry];
          });
          if (!alive.current) return;
          setFiles(remaining);
        }
      } finally {
        if (alive.current && firstCreated) {
          if (navigation.current === started) selectView(firstCreated, false, false);
          setNotice(`已导入 ${saved} 份纪要。`);
          onRefresh();
        }
      }
      if (!alive.current) return;
      if (!remaining.length) {
        setDrawer(false);
        clearInput();
      }
    }, '待导入内容仍保留。');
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
        items: view.items.map((entry) =>
          entry.current_version_id === draft.versionId
            ? {
                ...entry,
                current_version: { ...entry.current_version, editable_minutes: body },
                versions: entry.versions.map((version) =>
                  version.version_id === draft.versionId ? { ...version, editable_minutes: body } : version,
                ),
              }
            : entry,
        ),
      });
      setDraft(null);
      setNotice('纪要已保存。');
      onRefresh();
    }, '工作副本仍保留。');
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
      setRename(null);
      setConfirmation(null);
      after?.(result);
      onRefresh();
    });
  }

  function reorder(itemId: string, index: number) {
    const ids = items.map((entry) => entry.item_id);
    const oldIndex = ids.indexOf(itemId);
    if (oldIndex < 0 || oldIndex === index || index < 0 || index >= ids.length) return;
    ids.splice(oldIndex, 1);
    ids.splice(index, 0, itemId);
    void changeItems('/reorder', 'PUT', { item_ids: ids });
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
      setRevisionTarget(null);
      setCheckedClear(false);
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

  const splitHint =
    item &&
    !splitHintDismissed.includes(item.item_id) &&
    new Set(item.versions.map((version) => (version.filename ? fileLabel(version.filename) : '')).filter(Boolean))
      .size > 1;
  const drawerDisabled = busy || editing;

  return (
    <section className="meeting-minutes">
      <header className="meeting-minute-header">
        <h3>{view ? `本地会议纪要 · ${view.item_count} 份` : '本地会议纪要'}</h3>
        <div className="meeting-minute-header-actions">
          {mayImport && !!items.length && (
            <button
              type="button"
              className="primary-button"
              disabled={drawerDisabled}
              aria-expanded={drawerOpen}
              aria-controls="meeting-minute-import"
              onClick={() => {
                setRevisionTarget(null);
                setDrawer(!drawer);
              }}
            >
              ＋ 添加纪要
            </button>
          )}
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
                    setConfirmation('clear');
                  }}
                >
                  清空全部本地纪要
                </button>
              </div>
            </details>
          )}
        </div>
      </header>
      {error && (
        <div className="meeting-error" role="alert">
          <span>{error}</span>
          {(conflict || !view) && (
            <button
              className="text-button"
              disabled={busy}
              onClick={() => {
                setError('');
                void load();
              }}
            >
              重载最新版
            </button>
          )}
        </div>
      )}
      {!view && !error && (
        <p className="meeting-minutes-empty" role="status">
          正在读取本地纪要…
        </p>
      )}
      {view && !items.length && (
        <p className="meeting-minutes-empty">
          {mayImport
            ? '没有可见分场。上传文件或粘贴纪要。'
            : meeting.capabilities?.importReason || '当前策略不允许保存本地纪要。'}
        </p>
      )}
      {!!items.length && (
        <nav className="meeting-minute-pills" aria-label="会议纪要分场">
          {items.map((entry, index) => (
            <button
              key={entry.item_id}
              type="button"
              className="meeting-minute-pill"
              title={[
                entry.label,
                entry.current_version.filename,
                new Date(entry.current_version.created_at).toLocaleString('zh-CN'),
              ]
                .filter(Boolean)
                .join('\n')}
              aria-pressed={!merged && item?.item_id === entry.item_id}
              draggable={!busy && !editing && items.length > 1}
              disabled={busy || editing}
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
              onClick={() => {
                if (merged || item?.item_id !== entry.item_id || !selection.item) selectView(entry.item_id);
              }}
              onDoubleClick={() => {
                if (!busy && !editing) setRename(entry.label);
              }}
            >
              {entry.label}
            </button>
          ))}
          {items.length > 1 && (
            <button
              type="button"
              className="meeting-minute-pill meeting-minute-merge"
              aria-pressed={merged}
              disabled={busy || editing}
              onClick={() => {
                if (!merged) selectView(null, true);
              }}
            >
              合并预览
            </button>
          )}
        </nav>
      )}
      {merged && (
        <MergedMinuteReading
          items={items}
          onCopy={(text) => void copy(text, '已复制合并全文。')}
          onSelect={selectView}
        />
      )}
      {!merged && item && viewed && (
        <div className="meeting-minute-version">
          <div className="meeting-minute-meta">
            <span>{viewed.filename ?? '粘贴纪要'}</span>
            <button
              className="meeting-minute-hash text-button"
              title={viewed.sha256}
              aria-label="复制 SHA-256"
              onClick={() => void copy(viewed.sha256, '已复制 SHA-256。')}
            >
              <code>SHA-256 {viewed.sha256.slice(0, 8)}</code>
              <span aria-hidden="true"> ⧉</span>
            </button>
            {viewed.download_url && (
              <a href={viewed.download_url} download>
                下载原文件
              </a>
            )}
            <span className={`meeting-minute-raw-status${viewed.raw_registered ? ' registered' : ''}`}>
              {viewed.raw_registered ? '已登记 Raw' : '未登记 Raw'}
            </span>
            {item.version_count > 1 && (
              <label className="field meeting-version-picker">
                <span className="sr-only">版本</span>
                <select
                  aria-label="查看纪要版本"
                  disabled={busy || editing}
                  value={viewed.version_id}
                  onChange={(e) => {
                    if (e.target.value === 'split') setConfirmation('split');
                    else {
                      setHistoryId(e.target.value);
                      setShowOriginal(false);
                    }
                  }}
                >
                  {item.versions.map((version) => (
                    <option key={version.version_id} value={version.version_id}>
                      v{version.version_no} {version.version_id === item.current_version_id ? '（当前）' : '（只读）'}
                    </option>
                  ))}
                  <option value="split">拆分历史版本为独立纪要</option>
                </select>
              </label>
            )}
          </div>
          {rename !== null ? (
            <form
              className="meeting-minute-rename"
              onSubmit={(event) => {
                event.preventDefault();
                if (rename.trim()) void changeItems(`/${item.item_id}`, 'PATCH', { label: rename });
              }}
            >
              <input
                aria-label="分场标签"
                autoFocus
                maxLength={100}
                value={rename}
                disabled={busy}
                onChange={(event) => setRename(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    setRename(null);
                  }
                }}
              />
              <button className="secondary-button" type="submit" disabled={busy || !rename.trim()}>
                保存名称
              </button>
              <button className="text-button" type="button" disabled={busy} onClick={() => setRename(null)}>
                取消重命名
              </button>
            </form>
          ) : (
            <div className="meeting-minute-item-actions">
              <button className="text-button" disabled={busy || editing} onClick={() => setRename(item.label)}>
                重命名
              </button>
              {mayImport && (
                <button className="text-button" disabled={busy || editing} onClick={startUpdate}>
                  更新当前份
                </button>
              )}
              <button
                className="text-button danger-button"
                disabled={busy || editing}
                onClick={() => setConfirmation('delete')}
              >
                删除此份
              </button>
            </div>
          )}
          {!editing && splitHint && item.version_count > 1 && !confirmation && (
            <div className="meeting-minute-split-hint">
              <span>历史版本的文件名不同。如果它们属于不同分场，可以分别保留。</span>
              <button className="text-button" disabled={busy} onClick={() => setConfirmation('split')}>
                拆分历史版本
              </button>
              <button
                className="text-button"
                onClick={() => setSplitHintDismissed([...splitHintDismissed, item.item_id])}
              >
                关闭提示
              </button>
            </div>
          )}
          {editing ? (
            <>
              <label className="field">
                工作副本
                <textarea
                  aria-label="编辑纪要工作副本"
                  value={draft.body}
                  disabled={busy}
                  onChange={(e) => setDraft({ ...draft, body: e.target.value })}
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
                  {viewed.content_text}
                </pre>
              ) : (
                <div className="meeting-minute-reader">
                  <MinuteMarkdown text={viewed.editable_minutes} />
                </div>
              )}
              <div className="meeting-minute-actions">
                <button className="text-button" disabled={busy} onClick={() => setShowOriginal(!showOriginal)}>
                  {showOriginal ? '阅读工作副本' : '查看原文'}
                </button>
                {viewed.version_id === current?.version_id && mayImport && (
                  <button
                    className="secondary-button"
                    disabled={busy}
                    onClick={() => {
                      if (pendingImport) {
                        setError('请先保存或清空待导入的纪要，再编辑工作副本。');
                        return;
                      }
                      setError('');
                      setNotice('');
                      setDraft({ versionId: viewed.version_id, body: viewed.editable_minutes });
                    }}
                  >
                    编辑工作副本
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}
      {confirmation && (
        <div className="meeting-confirm meeting-minute-confirm">
          <b>
            {confirmation === 'clear'
              ? `清空全部 ${retainedCount} 个本地纪要版本？`
              : confirmation === 'split'
                ? `拆分「${item?.label}」的历史版本？`
                : `删除「${item?.label}」（共 ${item?.version_count} 个版本）？`}
          </b>
          {confirmation === 'clear' ? (
            <label className="meeting-check">
              <input
                type="checkbox"
                disabled={busy}
                checked={checkedClear}
                onChange={(event) => setCheckedClear(event.target.checked)}
              />
              我确认清空原件、工作副本和已删除的分场。飞书资料和已登记的本机 Raw 会保留。
            </label>
          ) : (
            <span>
              {confirmation === 'split'
                ? '最早版本留在此份，其他版本分别成为独立分场。'
                : item?.versions.some((version) => version.raw_registered)
                  ? '只删除此份分场。已登记的本机 Raw 会保留。'
                  : '同一会议的其他分场会保留。'}
            </span>
          )}
          <div>
            <button
              className={confirmation === 'split' ? 'primary-button' : 'primary-button danger-fill'}
              disabled={busy || (confirmation === 'clear' && !checkedClear)}
              onClick={() => {
                if (confirmation === 'clear') void clearAll();
                else if (confirmation === 'split')
                  void changeItems(`/${item.item_id}/split-versions`, 'POST', {}, () => {
                    setHistoryId('');
                    setNotice('历史版本已拆分。');
                  });
                else if (item)
                  void changeItems(`/${item.item_id}`, 'DELETE', { confirm: true }, (result) => {
                    const next = result.items[Math.max(0, activeIndex - 1)];
                    selectView(next?.item_id ?? null, false, false);
                    if (revisionTarget === item.item_id) setRevisionTarget(null);
                    setNotice('分场已删除。');
                  });
              }}
            >
              {confirmation === 'clear' ? '确认清空全部' : confirmation === 'split' ? '确认拆分' : '确认删除此份'}
            </button>
            <button className="secondary-button" disabled={busy} onClick={() => setConfirmation(null)}>
              取消
            </button>
          </div>
        </div>
      )}
      {drawerOpen && (
        <MeetingMinuteImport
          itemLabel={item?.label}
          updating={updating}
          merged={merged}
          blockedImport={blockedImport}
          drawerDisabled={drawerDisabled}
          source={source}
          paste={paste}
          pasteLabel={pasteLabel}
          files={files}
          fileInput={fileInput}
          onChooseNew={() => setRevisionTarget(null)}
          onChooseUpdate={() => setRevisionTarget(item.item_id)}
          setSource={setSource}
          setPaste={setPaste}
          setPasteLabel={setPasteLabel}
          setFiles={setFiles}
          chooseFiles={chooseFiles}
          onSubmit={(force) => void importMinutes(force)}
          onClear={() => {
            clearInput();
            setError('');
          }}
        />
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
