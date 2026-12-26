import { MotionDialog } from '../../motion';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useDialogFocus } from '../../components/useDialogFocus';
import { useLlmDisabled } from '../../hooks/llmAvailability';
import type { Raw, RawImportResult, RawTranslation, SourceType } from '../../api';
import { ApiError, bytesText, sourceLabels } from '../../api';
import {
  continueRawPdf,
  createIngestedRaw,
  importRawContent,
  importRawFile,
  importRawFiles,
  rawPipelineStatus,
  retryRawPipeline,
  type RawPipelineStage,
  type RawPipelineStatus,
} from '../../api/wiki';
import { MAX_BODY_CHARS, MAX_UPLOAD_BYTES } from '../../../services/raw/limits.ts';
import {
  BatchResultPanel,
  extractPendingLinkInfo,
  isPipelineActive,
  PartialPanel,
  ResultPanel,
  type BatchImportItem,
} from './ImportResultPanels';

const ACCEPTED_FILES = '.md,.markdown,.txt,.docx,.pdf';
const MAX_UPLOAD_MIB = MAX_UPLOAD_BYTES / 1024 / 1024;
const MAX_BATCH_FILES = 5;
const BATCH_POLL_INTERVAL_MS = 1500;
// F03-03: a single separator rule for the tag field, shared by the prefill text, the input
// hint and the parser, so an untouched tag list can never silently merge into one tag.
const TAG_SEPARATOR = /[，,、;；]+/u;
const parseTags = (value: string) =>
  value
    .split(TAG_SEPARATOR)
    .map((item) => item.trim())
    .filter(Boolean);
const tagsText = (tags: string[]) => tags.join('、');

export type ImportFailure = {
  code: string;
  message: string;
  retained?: boolean;
  committed?: boolean;
  recoverable?: boolean;
  assetId?: string;
  rawId?: string;
  raw?: Raw;
  byteSize?: number;
  sha256?: string;
  fileName?: string;
  format?: string;
};

type Mode = 'paste' | 'file' | 'url';

const fileKey = (file: File) => `${file.name}:${file.size}:${file.lastModified}`;

export function ImportDialog({
  onClose,
  onCommitted,
  onOpen,
  prefill,
}: {
  onClose: () => void;
  onCommitted: (raw: Raw) => Promise<void>;
  onOpen: (raw: Raw, translation?: RawTranslation) => void;
  onGenerate?: (raw: Raw) => Promise<void>;
  prefill?: Raw | null;
}) {
  const modelDisabled = useLlmDisabled();
  // The original tag array is kept verbatim; the text field is only a view of it until edited.
  const dialogRef = useDialogFocus<HTMLElement>();
  const initialTags = prefill?.tags ?? [];
  const [mode, setMode] = useState<Mode>(prefill?.assetId ? 'file' : 'paste');
  const [form, setForm] = useState({
    title: prefill?.title ?? '',
    sourceType: (prefill?.sourceType ?? 'article') as SourceType,
    sourceName: prefill?.sourceName ?? '',
    author: prefill?.author ?? '',
    publishedAt: prefill?.publishedAt ?? '',
    url: prefill?.url ?? '',
    tags: tagsText(initialTags),
    body: '',
  });
  const [tagsTouched, setTagsTouched] = useState(false);
  const [translateToChinese, setTranslateToChinese] = useState(true);
  const [localOnly, setLocalOnly] = useState(false);
  const [submittedLocalOnly, setSubmittedLocalOnly] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [failure, setFailure] = useState<ImportFailure | null>(null);
  const [result, setResult] = useState<RawImportResult | null>(null);
  const [batchItems, setBatchItems] = useState<BatchImportItem[] | null>(null);
  const [batchStatuses, setBatchStatuses] = useState<Record<string, RawPipelineStatus>>({});
  const batchStatusesRef = useRef<Record<string, RawPipelineStatus>>({});
  const [batchBusyIds, setBatchBusyIds] = useState<Record<string, string>>({});
  const [batchRowErrors, setBatchRowErrors] = useState<Record<string, string>>({});
  const [batchRefreshing, setBatchRefreshing] = useState(false);
  const [batchPollTick, setBatchPollTick] = useState(0);
  const batchGeneration = useRef(0);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const batchRawIds = (batchItems ?? [])
    .map((item) => (!('error' in item) ? item.raw.id : extractPendingLinkInfo(item).rawId))
    .filter((id): id is string => Boolean(id));
  const batchRawIdsKey = batchRawIds.join(',');

  const oversizedFiles = files.filter((item) => item.size > MAX_UPLOAD_BYTES);
  const tooManyFiles = files.length > MAX_BATCH_FILES;
  const material =
    mode === 'url'
      ? form.url.trim()
        ? 'url'
        : null
      : files.length > 0
        ? 'file'
        : form.body.trim()
          ? 'paste'
          : form.url.trim()
            ? 'url'
            : null;
  const urlOnly = mode === 'url' || material === 'url';
  const pdfOnlySingle = files.length === 1 && /\.pdf$/iu.test(files[0].name);

  const update = (key: keyof typeof form, value: string) => {
    if (key === 'tags') setTagsTouched(true);
    setForm((previous) => ({ ...previous, [key]: value }));
  };
  const toggleLocalOnly = (checked: boolean) => {
    setLocalOnly(checked);
    if (checked) setTranslateToChinese(false);
  };
  const commitTags = () => (tagsTouched ? parseTags(form.tags) : initialTags);
  const metadata = () => ({
    title: form.title,
    sourceType: form.sourceType,
    sourceName: form.sourceName,
    author: form.author || undefined,
    publishedAt: form.publishedAt || undefined,
    url: form.url || undefined,
    tags: commitTags(),
  });

  const resetForNext = () => {
    batchGeneration.current += 1;
    setResult(null);
    setBatchItems(null);
    batchStatusesRef.current = {};
    setBatchStatuses({});
    setBatchBusyIds({});
    setBatchRowErrors({});
    setFailure(null);
    setFiles([]);
    if (fileInput.current) fileInput.current.value = '';
    setTagsTouched(false);
    setTranslateToChinese(true);
    setLocalOnly(false);
    setSubmittedLocalOnly(false);
    setForm((previous) => ({
      ...previous,
      title: prefill ? previous.title : '',
      sourceName: prefill ? previous.sourceName : '',
      url: '',
      tags: tagsText(initialTags),
      body: '',
    }));
  };

  const applySelectedFiles = (incoming: FileList | null) => {
    setFailure(null);
    setResult(null);
    setBatchItems(null);
    if (!incoming || incoming.length === 0) return;
    const picked = Array.from(incoming);
    if (fileInput.current) fileInput.current.value = '';
    setFiles((previous) => {
      const seen = new Set(previous.map(fileKey));
      const merged = [...previous];
      for (const item of picked) {
        const key = fileKey(item);
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(item);
        }
      }
      return merged;
    });
  };

  const removeFileAt = (targetIndex: number) => {
    setFiles((previous) => previous.filter((_, index) => index !== targetIndex));
    setFailure(null);
  };

  const clearFiles = () => {
    if (fileInput.current) fileInput.current.value = '';
    setFiles([]);
    setFailure(null);
  };

  const switchToPaste = () => {
    setMode('paste');
    clearFiles();
  };

  const fetchBatchStatuses = useCallback(async (ids: string[], signal: AbortSignal, generation: number) => {
    const entries = await Promise.all(
      ids.map(async (id) => {
        try {
          const status = await rawPipelineStatus(id, signal);
          return [id, status] as const;
        } catch {
          return null;
        }
      }),
    );
    if (signal.aborted || generation !== batchGeneration.current) return false;
    const next: Record<string, RawPipelineStatus> = { ...batchStatusesRef.current };
    const failedIds = new Set<string>();
    entries.forEach((entry, index) => {
      if (!entry) {
        failedIds.add(ids[index]);
        return;
      }
      next[entry[0]] = entry[1];
    });
    batchStatusesRef.current = next;
    setBatchStatuses(next);
    return ids.some((id) => {
      const status = next[id];
      return failedIds.has(id) || !status || isPipelineActive(status) || status.indexStatus.ftsStatus === 'pending';
    });
  }, []);

  useEffect(() => {
    if (!batchItems || !batchRawIdsKey) return;
    const ids = batchRawIdsKey.split(',');
    const generation = batchGeneration.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let cancelled = false;
    const cancelPending = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      controller?.abort();
      controller = undefined;
    };
    const isHidden = () => document.visibilityState === 'hidden';
    const run = async () => {
      if (cancelled || isHidden()) return;
      cancelPending();
      const activeController = new AbortController();
      controller = activeController;
      const more = await fetchBatchStatuses(ids, activeController.signal, generation);
      if (cancelled || activeController.signal.aborted || generation !== batchGeneration.current) return;
      if (more && !isHidden()) {
        timer = setTimeout(() => void run(), BATCH_POLL_INTERVAL_MS);
      }
    };
    const onVisibility = () => {
      if (isHidden()) cancelPending();
      else void run();
    };
    document.addEventListener('visibilitychange', onVisibility);
    void run();
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      cancelPending();
    };
  }, [batchItems, batchRawIdsKey, batchPollTick, fetchBatchStatuses]);

  const handleRefreshBatch = async () => {
    if (!batchRawIds.length || batchRefreshing) return;
    setBatchRefreshing(true);
    const generation = batchGeneration.current;
    const controller = new AbortController();
    try {
      await fetchBatchStatuses(batchRawIds, controller.signal, generation);
    } finally {
      if (generation === batchGeneration.current) setBatchRefreshing(false);
    }
  };

  const handleRetryBatch = async (rawId: string, stage: RawPipelineStage) => {
    if (batchBusyIds[rawId]) return;
    const generation = batchGeneration.current;
    setBatchBusyIds((previous) => ({ ...previous, [rawId]: 'retry' }));
    setBatchRowErrors((previous) => {
      const next = { ...previous };
      delete next[rawId];
      return next;
    });
    try {
      const updated = await retryRawPipeline(rawId, stage);
      if (generation !== batchGeneration.current) return;
      const next = { ...batchStatusesRef.current, [rawId]: updated };
      batchStatusesRef.current = next;
      setBatchStatuses(next);
      if (isPipelineActive(updated) || updated.indexStatus.ftsStatus === 'pending')
        setBatchPollTick((value) => value + 1);
    } catch (error) {
      if (generation !== batchGeneration.current) return;
      setBatchRowErrors((previous) => ({
        ...previous,
        [rawId]: error instanceof Error ? error.message : '重试失败，请稍后重试。',
      }));
    } finally {
      if (generation === batchGeneration.current) {
        setBatchBusyIds((previous) => {
          const next = { ...previous };
          delete next[rawId];
          return next;
        });
      }
    }
  };

  const handleContinueBatchPdf = async (rawId: string) => {
    if (batchBusyIds[rawId]) return;
    const generation = batchGeneration.current;
    setBatchBusyIds((previous) => ({ ...previous, [rawId]: 'continue_pdf' }));
    setBatchRowErrors((previous) => {
      const next = { ...previous };
      delete next[rawId];
      return next;
    });
    try {
      const updated = await continueRawPdf(rawId);
      if (generation !== batchGeneration.current) return;
      const next = { ...batchStatusesRef.current, [rawId]: updated };
      batchStatusesRef.current = next;
      setBatchStatuses(next);
      if (isPipelineActive(updated) || updated.indexStatus.ftsStatus === 'pending')
        setBatchPollTick((value) => value + 1);
    } catch (error) {
      if (generation !== batchGeneration.current) return;
      setBatchRowErrors((previous) => ({
        ...previous,
        [rawId]: error instanceof Error ? error.message : '提交继续识别失败，请稍后重试。',
      }));
    } finally {
      if (generation === batchGeneration.current) {
        setBatchBusyIds((previous) => {
          const next = { ...previous };
          delete next[rawId];
          return next;
        });
      }
    }
  };

  const submit = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setFailure(null);
    setSaving(true);
    const chosenLocalOnly = localOnly;
    setSubmittedLocalOnly(chosenLocalOnly);
    try {
      if (mode !== 'url' && files.length > 0) {
        if (tooManyFiles) {
          setFailure({
            code: 'TOO_MANY_FILES',
            retained: false,
            message: `单次批量导入最多支持 ${MAX_BATCH_FILES} 个文件（当前已选 ${files.length} 个），请先移除多余文件。`,
          });
          return;
        }
        if (oversizedFiles.length > 0) {
          const first = oversizedFiles[0];
          setFailure({
            code: 'FILE_TOO_LARGE',
            retained: false,
            fileName: first.name,
            byteSize: first.size,
            message: `文件「${first.name}」为 ${bytesText(first.size)}，超过 ${MAX_UPLOAD_MIB} MiB 上限，未上传。请先移除该文件或改用粘贴文本。`,
          });
          return;
        }
        if (files.length === 1) {
          const outcome = await importRawFile(files[0], metadata(), { localOnly: chosenLocalOnly });
          setResult(outcome);
          await onCommitted(outcome.raw);
        } else {
          batchGeneration.current += 1;
          const batch = await importRawFiles(files, metadata(), { localOnly: chosenLocalOnly });
          batchStatusesRef.current = {};
          setBatchStatuses({});
          setBatchBusyIds({});
          setBatchRowErrors({});
          setBatchItems(batch.items);
          for (const item of batch.items) {
            const committedRaw = !('error' in item) ? item.raw : extractPendingLinkInfo(item).raw;
            if (committedRaw) {
              try {
                await onCommitted(committedRaw);
              } catch {
                /* Keep showing batch outcome for all files. */
              }
            }
          }
        }
      } else if (material === 'paste') {
        const raw = await createIngestedRaw({ ...metadata(), body: form.body, localOnly: chosenLocalOnly });
        await onCommitted(raw);
        onOpen(raw);
      } else if (material === 'url') {
        const outcome = await importRawContent({
          metadata: metadata(),
          translateToChinese: !chosenLocalOnly && translateToChinese && !modelDisabled,
          localOnly: chosenLocalOnly,
        });
        await onCommitted(outcome.raw);
        onOpen(outcome.raw, 'translation' in outcome ? outcome.translation : undefined);
      } else {
        setFailure({
          code: 'IMPORT_MATERIAL_REQUIRED',
          message: '请上传文件、粘贴正文或填写一个可读取的公开网页链接。',
        });
      }
    } catch (error) {
      const problem = toFailure(error);
      setFailure(problem);
      // F03-01: a partial commit did create a Raw — surface it in the list immediately instead
      // of waiting for the user to reopen or reload the page.
      if (problem.committed && problem.raw) {
        try {
          await onCommitted(problem.raw);
        } catch {
          /* 待恢复信息优先显示 */
        }
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const submitLabel = saving
    ? urlOnly
      ? '正在读取网页…'
      : files.length > 1
        ? `正在导入 ${files.length} 个文件…`
        : '正在导入…'
    : localOnly
      ? urlOnly
        ? '从网页仅本地归档'
        : files.length > 1
          ? `仅本地归档（${files.length} 个文件）`
          : '仅本地归档'
      : urlOnly
        ? '从网页导入并整理'
        : files.length > 1
          ? `导入 ${files.length} 个文件并自动整理`
          : '导入资料';

  return (
    <MotionDialog
      onScrimMouseDown={(event) => {
        if (!saving && event.target === event.currentTarget) onClose();
      }}
      ref={dialogRef}
      tabIndex={-1}
      className="import-dialog"
      aria-labelledby="import-title"
      aria-busy={saving}
    >
      <div className="dialog-header">
        <div>
          <p className="eyebrow">{prefill ? '重新导入 Raw' : '新建 Raw'}</p>
          <h2 id="import-title">{prefill ? `重新导入「${prefill.title}」` : '导入原始资料'}</h2>
          <p>原始正文按输入保存，AI 整理结果另存为来源笔记。正式 Wiki 自动写入须启用并授权「全自动维护 Wiki」。</p>
        </div>
        <button className="icon-button" aria-label="关闭" disabled={saving} onClick={onClose}>
          ×
        </button>
      </div>
      {prefill && (
        <p className="reimport-hint">
          重新导入会创建新的 Raw ID，旧记录及其原件保持不变；工作台不会自动复制上一条的原文件或转移 Wiki 来源。
          {prefill.assetId ? ' 如需按文件导入，请重新选择原文件。' : ''}
        </p>
      )}
      {batchItems ? (
        <BatchResultPanel
          items={batchItems}
          localOnly={submittedLocalOnly}
          statuses={batchStatuses}
          busyIds={batchBusyIds}
          rowErrors={batchRowErrors}
          refreshing={batchRefreshing}
          onRefresh={() => void handleRefreshBatch()}
          onRetry={(rawId, stage) => void handleRetryBatch(rawId, stage)}
          onContinuePdf={(rawId) => void handleContinueBatchPdf(rawId)}
          onOpenRaw={(raw) => onOpen(raw)}
          onAgain={resetForNext}
          onClose={onClose}
        />
      ) : result ? (
        <ResultPanel
          result={result}
          prefill={!!prefill}
          localOnly={submittedLocalOnly}
          onClose={onClose}
          onOpen={() => onOpen(result.raw)}
          onAgain={resetForNext}
        />
      ) : failure?.committed && failure.raw ? (
        <PartialPanel
          failure={failure}
          raw={failure.raw}
          onClose={onClose}
          onOpen={() => onOpen(failure.raw as Raw)}
          onAgain={resetForNext}
        />
      ) : (
        <>
          <div className="dialog-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'paste'}
              disabled={saving}
              className={`dialog-tab ${mode === 'paste' ? 'active' : ''}`}
              onClick={() => setMode('paste')}
            >
              粘贴文本<small>从文章或笔记复制全文</small>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'file'}
              disabled={saving}
              className={`dialog-tab ${mode === 'file' ? 'active' : ''}`}
              onClick={() => setMode('file')}
            >
              上传文件<small>单选或批量（最多 5 个）</small>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'url'}
              disabled={saving}
              className={`dialog-tab ${mode === 'url' ? 'active' : ''}`}
              onClick={() => {
                setMode('url');
                clearFiles();
              }}
            >
              网页链接<small>从公开网页读取原文</small>
            </button>
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            {failure && !failure.committed && (
              <div className="form-error" role="alert">
                <b className="error-code">{failure.code}</b>
                <p>{failure.message}</p>
                {urlOnly && !failure.message.includes('上传文件或粘贴正文') && <p>可以上传文件或粘贴可读取的原文。</p>}
                {failure.retained && (
                  <p className="retained-note">
                    原件已保留：{failure.fileName || '上传的文件'} · {bytesText(failure.byteSize)} · SHA-256{' '}
                    <code>{failure.sha256}</code> · assetId <code>{failure.assetId}</code>
                  </p>
                )}
                {failure.retained && (
                  <div className="error-actions">
                    <button type="button" className="secondary-button" onClick={switchToPaste}>
                      改用粘贴文本补救
                    </button>
                  </div>
                )}
              </div>
            )}
            <fieldset className="form-grid import-fields" disabled={saving}>
              <label className="field span-two">
                <span>标题 {material === 'paste' && <em>*</em>}</span>
                <input
                  value={form.title}
                  onChange={(event) => update('title', event.target.value)}
                  required={material === 'paste'}
                  maxLength={300}
                  placeholder={files.length > 1 ? '批量上传时留空将使用各自文件名' : '例如：经销商订货流程访谈纪要'}
                  data-autofocus
                />
              </label>
              <label className="field">
                <span>
                  来源类型 <em>*</em>
                </span>
                <select
                  value={form.sourceType}
                  onChange={(event) => update('sourceType', event.target.value as SourceType)}
                >
                  {Object.entries(sourceLabels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>来源名称 {material === 'paste' && <em>*</em>}</span>
                <input
                  value={form.sourceName}
                  onChange={(event) => update('sourceName', event.target.value)}
                  required={material === 'paste'}
                  maxLength={300}
                  placeholder="例如：客户访谈 / 公众号名称"
                />
              </label>
              <label className="field">
                作者
                <input
                  value={form.author}
                  onChange={(event) => update('author', event.target.value)}
                  maxLength={200}
                  placeholder="可选"
                />
              </label>
              <label className="field">
                原发布日期
                <input
                  type="date"
                  value={form.publishedAt}
                  onChange={(event) => update('publishedAt', event.target.value)}
                />
              </label>
              <label className="field span-two">
                <span>原始链接 {mode === 'url' && <em>*</em>}</span>
                <input
                  type="url"
                  value={form.url}
                  onChange={(event) => update('url', event.target.value)}
                  required={mode === 'url'}
                  placeholder={mode === 'url' ? 'https://…' : 'https://…（可选）'}
                />
                <span className="field-hint">没有文件或粘贴正文时，可从公开网页读取原文。标题和来源可从网页取得。</span>
              </label>
              {urlOnly && (
                <label className="raw-translate-choice span-two">
                  <input
                    type="checkbox"
                    checked={!localOnly && translateToChinese && !modelDisabled}
                    disabled={localOnly || !!modelDisabled}
                    onChange={(event) => setTranslateToChinese(event.target.checked)}
                  />
                  翻译成中文（会调用已配置模型）
                  {localOnly ? (
                    <small>已勾选「仅本地归档」，自动跳过网页翻译</small>
                  ) : (
                    modelDisabled && <small>{modelDisabled}</small>
                  )}
                </label>
              )}
              <label className="field span-two">
                标签
                <input
                  value={form.tags}
                  onChange={(event) => update('tags', event.target.value)}
                  placeholder="用逗号或顿号分隔，例如：渠道、库存"
                />
                <span className="field-hint">
                  分隔符：中文/英文逗号、顿号、分号 · 当前 {commitTags().length} 项
                  {tagsTouched ? '' : '（未修改，按原标签保存）'}
                </span>
              </label>
              {mode === 'paste' && (
                <label className="field span-two body-field">
                  原始正文
                  <textarea
                    value={form.body}
                    onChange={(event) => update('body', event.target.value)}
                    maxLength={MAX_BODY_CHARS}
                    placeholder="粘贴文章、会议纪要或业务资料原文。前后空白和换行会原样保留。"
                  />
                  <span className="field-hint">
                    最多 {MAX_BODY_CHARS.toLocaleString()} 字符 · {form.body.length.toLocaleString()} 字符
                  </span>
                </label>
              )}
              {mode === 'file' && (
                <div className="field span-two file-picker">
                  <span>原文件（支持单选或多选，最多 {MAX_BATCH_FILES} 个）</span>
                  <input
                    ref={fileInput}
                    type="file"
                    multiple
                    accept={ACCEPTED_FILES}
                    onChange={(event) => applySelectedFiles(event.target.files)}
                  />
                  <span className="field-hint">
                    支持 Markdown（.md/.markdown）、TXT（.txt，严格 UTF-8）、DOCX、PDF；单个文件上限 {MAX_UPLOAD_MIB}{' '}
                    MiB，提取正文上限 {MAX_BODY_CHARS.toLocaleString()} 字符。扫描版 PDF 默认自动识别前 10
                    页，其余页可按需续识。加密 PDF 暂不支持。
                  </span>
                </div>
              )}
              {files.length > 0 && (
                <div className="file-picked-list span-two" aria-label="已选文件列表">
                  <div className="file-picked-summary">
                    <span>
                      已选 {files.length} / {MAX_BATCH_FILES} 个文件
                      {tooManyFiles && <b className="file-error-text">（超过单次上限，请移除多余文件）</b>}
                    </span>
                    {files.length > 1 && (
                      <button type="button" className="text-button" onClick={clearFiles}>
                        清空已选
                      </button>
                    )}
                  </div>
                  <ul>
                    {files.map((item, index) => {
                      const oversized = item.size > MAX_UPLOAD_BYTES;
                      return (
                        <li key={fileKey(item)} className={`file-picked ${oversized ? 'oversized' : ''}`}>
                          <span className="file-picked-name">
                            <b>{item.name}</b>
                            <small>{bytesText(item.size)}</small>
                            {oversized && (
                              <small className="file-error-text">超过 {MAX_UPLOAD_MIB} MiB 上限，无法上传</small>
                            )}
                          </span>
                          <button
                            type="button"
                            className="text-button"
                            aria-label={`移除 ${item.name}`}
                            onClick={() => removeFileAt(index)}
                          >
                            移除
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
              {files.length === 0 && material === 'paste' && (
                <p className="field-hint span-two">本次使用已粘贴的正文。链接只记作来源。</p>
              )}
              <label className="raw-local-only-choice span-two">
                <input
                  type="checkbox"
                  checked={localOnly}
                  onChange={(event) => toggleLocalOnly(event.target.checked)}
                />
                <span>
                  仅本地归档（不调用外部模型）
                  <small>仅建立本地 FTS5 检索索引，跳过网页翻译、扫描 PDF 自动识别与后台来源笔记整理。</small>
                </span>
              </label>
            </fieldset>
            <div className="dialog-footer">
              <span>
                {localOnly
                  ? '零外部模型调用 · 仅建立本地检索索引'
                  : pdfOnlySingle
                    ? '启用自动识别时，扫描 PDF 默认识别前 10 页'
                    : files.length > 1
                      ? '批量保存后逐条建立本地索引，后台整理遵循 Wiki 自动维护策略'
                      : '保存后建立本地索引，后台整理遵循 Wiki 自动维护策略'}
              </span>
              <div>
                <button type="button" className="secondary-button" onClick={onClose} disabled={saving}>
                  取消
                </button>
                <button
                  type="submit"
                  className="primary-button"
                  disabled={saving || tooManyFiles || oversizedFiles.length > 0}
                >
                  {submitLabel}
                </button>
              </div>
            </div>
          </form>
        </>
      )}
    </MotionDialog>
  );
}

function toFailure(error: unknown): ImportFailure {
  if (error instanceof ApiError) {
    const details = (error.details ?? {}) as {
      retained?: boolean;
      committed?: boolean;
      recoverable?: boolean;
      assetId?: string;
      rawId?: string;
      raw?: Raw;
      byteSize?: number;
      sha256?: string;
      fileName?: string;
      format?: string;
    };
    return {
      code: error.code,
      message: error.message,
      retained: details.retained,
      committed: details.committed,
      recoverable: details.recoverable,
      assetId: details.assetId,
      rawId: details.rawId,
      raw: details.raw,
      byteSize: details.byteSize,
      sha256: details.sha256,
      fileName: details.fileName,
      format: details.format,
    };
  }
  return { code: 'REQUEST_FAILED', message: error instanceof Error ? error.message : '导入失败，请重试。' };
}
