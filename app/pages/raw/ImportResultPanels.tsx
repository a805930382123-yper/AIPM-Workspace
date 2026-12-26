import type { Raw, RawImportResult } from '../../api';
import { bytesText, formatLabels } from '../../api';
import type {
  PdfScanProgress,
  RawBatchImportResult,
  RawIndexStatus,
  RawPipelineAction,
  RawPipelineStage,
  RawPipelineStatus,
} from '../../api/wiki';
import { isScannedPdf } from './rawPdf';
import type { ImportFailure } from './ImportDialog';

export const noteStrategyLabels: Record<NonNullable<RawPipelineStatus['strategy']>, string> = {
  light: '轻量',
  standard: '标准',
  deep: '深度',
};

export const pipelineStageLabels: Record<RawPipelineStage, string> = {
  index: '本地索引',
  note: '来源笔记整理',
  pdf_scan: '扫描 PDF 识别',
  wiki_maintenance: 'Wiki 自动维护',
};

export function noteStatusMeta(status: RawPipelineStatus['noteStatus']): {
  label: string;
  tone: 'idle' | 'local' | 'pending' | 'partial' | 'ready' | 'failed' | 'empty';
} {
  switch (status) {
    case 'local_only':
      return { label: '仅本地归档', tone: 'local' };
    case 'queued':
      return { label: '整理排队中', tone: 'pending' };
    case 'running':
      return { label: '整理中', tone: 'pending' };
    case 'partial':
      return { label: '部分完成', tone: 'partial' };
    case 'ready':
      return { label: '已完成', tone: 'ready' };
    case 'failed':
      return { label: '整理失败', tone: 'failed' };
    case 'skipped_no_model':
      return { label: '未配置模型', tone: 'empty' };
    case 'skipped_empty':
      return { label: '无可用正文', tone: 'empty' };
    default:
      return { label: '未开始', tone: 'idle' };
  }
}

export function indexStatusMeta(indexStatus?: RawIndexStatus | null): {
  label: string;
  tone: 'pending' | 'ready' | 'empty' | 'failed' | 'idle';
} {
  if (!indexStatus) return { label: '索引状态读取中', tone: 'idle' };
  switch (indexStatus.ftsStatus) {
    case 'ready':
      return { label: '已可检索问答', tone: 'ready' };
    case 'pending':
      return { label: '索引中', tone: 'pending' };
    case 'empty_body':
      return { label: '无可用正文', tone: 'empty' };
    case 'failed':
      return { label: '索引失败', tone: 'failed' };
    default:
      return { label: '未开始', tone: 'idle' };
  }
}

export function isPipelineActive(status?: RawPipelineStatus | null): boolean {
  return !!status && (status.noteStatus === 'queued' || status.noteStatus === 'running');
}

export function formatPages(pages: number[]): string {
  if (pages.length === 0) return '无';
  return `第 ${pages.join('、')} 页`;
}

export function pdfGapSummary(pdfScan?: PdfScanProgress): string {
  if (!pdfScan) return '';
  if (pdfScan.unprocessedPages.length > 0) {
    return `已自动识别前 ${pdfScan.autoCap} 页，剩余 ${pdfScan.unprocessedPages.length} 页可按需续识`;
  }
  if (pdfScan.failedPages.length > 0) {
    return `仍有 ${pdfScan.failedPages.length} 页识别失败，可重试失败页`;
  }
  return `扫描页已全部处理（共 ${pdfScan.pageCount} 页）`;
}

export function preferredRetryStage(status?: RawPipelineStatus | null): RawPipelineStage | null {
  if (!status) return null;
  if (status.failedStage) {
    if (status.failedStage === 'index' && status.availableActions.includes('retry_index')) return 'index';
    if (status.failedStage === 'pdf_scan' && status.availableActions.includes('retry_pdf')) return 'pdf_scan';
    if (status.failedStage === 'note' && status.availableActions.includes('retry_note')) return 'note';
  }
  if (status.availableActions.includes('retry_pdf')) return 'pdf_scan';
  if (status.availableActions.includes('retry_note')) return 'note';
  if (status.availableActions.includes('retry_index')) return 'index';
  return null;
}

export function actionLabel(action: RawPipelineAction): string {
  switch (action) {
    case 'retry_index':
      return '重试索引';
    case 'retry_note':
      return '重试整理';
    case 'retry_pdf':
      return '重试失败扫描页';
    case 'retry_wiki_maintenance':
      return '重试 Wiki 自动维护';
    case 'continue_pdf':
      return '继续识别其余扫描页';
  }
}

export type BatchImportItem = RawBatchImportResult['items'][number];

export function extractPendingLinkInfo(item: BatchImportItem): {
  isPending: boolean;
  rawId?: string;
  raw?: Raw;
} {
  if (!('error' in item)) return { isPending: false };
  const details = (item.error.details ?? {}) as { committed?: boolean; rawId?: string; raw?: Raw };
  const isPending = item.error.code === 'IMPORT_LINK_PENDING' || details.committed === true;
  if (!isPending) return { isPending: false };
  return {
    isPending: true,
    rawId: details.rawId ?? details.raw?.id,
    raw: details.raw,
  };
}

export function ResultPanel({
  result,
  prefill,
  localOnly = false,
  onClose,
  onOpen,
  onAgain,
}: {
  result: RawImportResult;
  prefill: boolean;
  localOnly?: boolean;
  onClose: () => void;
  onOpen: () => void;
  onAgain: () => void;
}) {
  const scanned = isScannedPdf(result.raw);
  return (
    <section className="result-panel">
      <div className="result-head">
        <span className="result-dot" />
        {localOnly
          ? scanned
            ? '已仅本地归档：扫描 PDF 原件已保存（未调用外部模型）'
            : '已仅本地归档：正文与原件已保存（未调用外部模型）'
          : scanned
            ? '导入成功：扫描 PDF 原件已保存'
            : '导入成功：正文与原件已保存'}
      </div>
      <ul className="result-list">
        <li>
          <span>Raw ID</span>
          <code>{result.raw.id}</code>
        </li>
        <li>
          <span>资料标题</span>
          <span>{result.raw.title}</span>
        </li>
        <li>
          <span>处理模式</span>
          <span>
            {localOnly
              ? '仅本地归档（仅建本地检索索引，零外部模型调用）'
              : '保存后建立本地索引，后台整理遵循 Wiki 自动维护策略。正式 Wiki 自动写入须启用并授权「全自动维护 Wiki」。'}
          </span>
        </li>
        <li>
          <span>正文</span>
          <span>
            {scanned ? (
              '无文字层，可逐页查看图像'
            ) : (
              <>
                {result.extraction.bodyChars.toLocaleString()} 字符 · SHA-256{' '}
                <code>{result.raw.bodySha256.slice(0, 16)}…</code>
              </>
            )}
          </span>
        </li>
        <li>
          <span>提取方式</span>
          <span>{result.extraction.parser}</span>
        </li>
        <li>
          <span>原件</span>
          <span>
            {result.asset.fileName} · {formatLabels[result.asset.format] ?? result.asset.format} ·{' '}
            {bytesText(result.asset.byteSize)}
          </span>
        </li>
        <li>
          <span>原件位置</span>
          <code>knowledge/raw/assets/{result.asset.storedFile}</code>
        </li>
        <li>
          <span>原件 SHA-256</span>
          <code>{result.asset.sha256}</code>
        </li>
      </ul>
      <p className="extract-note">{result.extraction.note}</p>
      <div className="dialog-footer">
        <span className="footer-note">
          {localOnly
            ? '已仅本地归档，未触发外部模型'
            : scanned
              ? '打开详情可查看识别进度、页图与按需续识入口。'
              : prefill
                ? '旧记录保持不变'
                : '正文与原件关联都已保存；列表与统计已同步'}
        </span>
        <div>
          <button type="button" className="secondary-button" onClick={onAgain}>
            继续导入下一条
          </button>
          <button type="button" className="secondary-button" onClick={onClose}>
            关闭
          </button>
          <button type="button" className="primary-button" onClick={onOpen}>
            {scanned ? '查看 PDF 页面' : '查看这条资料'}
          </button>
        </div>
      </div>
    </section>
  );
}

export function BatchResultPanel({
  items,
  localOnly,
  statuses,
  busyIds,
  rowErrors,
  refreshing,
  onRefresh,
  onRetry,
  onContinuePdf,
  onOpenRaw,
  onAgain,
  onClose,
}: {
  items: BatchImportItem[];
  localOnly: boolean;
  statuses: Record<string, RawPipelineStatus>;
  busyIds: Record<string, string>;
  rowErrors: Record<string, string>;
  refreshing: boolean;
  onRefresh: () => void;
  onRetry: (rawId: string, stage: RawPipelineStage) => void;
  onContinuePdf: (rawId: string) => void;
  onOpenRaw: (raw: Raw) => void;
  onAgain: () => void;
  onClose: () => void;
}) {
  const succeeded = items.filter((item) => !('error' in item)).length;
  const failed = items.length - succeeded;
  const hasPartial = failed > 0 && succeeded > 0;
  return (
    <section className={`result-panel ${hasPartial ? 'partial' : ''}`} aria-label="批量导入结果">
      <div className={`result-head ${failed > 0 ? 'warn' : ''}`}>
        <span className={`result-dot ${failed > 0 ? 'warn' : ''}`} />
        {failed === 0
          ? `批量导入完成：成功 ${succeeded} / ${items.length} 个文件`
          : `批量导入部分完成：成功 ${succeeded}，失败 ${failed}（共 ${items.length} 个文件）`}
      </div>
      <div className="batch-summary-bar">
        <span>{localOnly ? '模式：仅本地归档（不调用外部模型）' : '后台整理遵循 Wiki 自动维护策略'}</span>
        <button type="button" className="text-button" disabled={refreshing} onClick={onRefresh}>
          {refreshing ? '正在刷新…' : '刷新进度'}
        </button>
      </div>
      <ul className="batch-result-list">
        {items.map((item, index) => {
          const isError = 'error' in item;
          const pendingInfo = extractPendingLinkInfo(item);
          const raw = !isError ? item.raw : pendingInfo.raw;
          const rawId = raw?.id ?? pendingInfo.rawId;
          const status = rawId ? statuses[rawId] : undefined;
          const idxMeta = status ? indexStatusMeta(status.indexStatus) : null;
          const noteMeta = status
            ? noteStatusMeta(status.noteStatus)
            : localOnly && rawId
              ? noteStatusMeta('local_only')
              : null;
          const retryStage = preferredRetryStage(status);
          const canContinue = !!status?.availableActions.includes('continue_pdf');
          const busyAction = rawId ? busyIds[rawId] : undefined;
          const rowError = rawId ? rowErrors[rawId] : undefined;
          return (
            <li key={`${item.fileName}-${index}`} className="batch-result-item">
              <div className="batch-result-head">
                <b className="batch-file-name">{item.fileName}</b>
                {!isError ? (
                  <span className="raw-index-badge ready">已保存</span>
                ) : pendingInfo.isPending ? (
                  <span className="raw-index-badge empty">已保存（原件关联待恢复）</span>
                ) : (
                  <span className="raw-index-badge failed">保存失败</span>
                )}
              </div>
              {isError && (
                <p
                  className={pendingInfo.isPending ? 'notice-warn batch-item-message' : 'form-error batch-item-message'}
                >
                  {pendingInfo.isPending
                    ? `数据已保存（${item.error.code}）：${item.error.message}${rawId ? ` · Raw ID：${rawId}` : ''}`
                    : `${item.error.code}：${item.error.message}`}
                </p>
              )}
              {rawId && (
                <div className="batch-status-badges">
                  {idxMeta && <span className={`raw-index-badge ${idxMeta.tone}`}>检索：{idxMeta.label}</span>}
                  {noteMeta && <span className={`raw-index-badge ${noteMeta.tone}`}>整理：{noteMeta.label}</span>}
                  {!status && !localOnly && <span className="raw-index-badge idle">正在读取流水线状态…</span>}
                  {status?.strategy && (
                    <span className="raw-strategy-chip">档位：{noteStrategyLabels[status.strategy]}</span>
                  )}
                </div>
              )}
              {status?.pdfScan && (
                <p className="extract-note batch-item-message">
                  {pdfGapSummary(status.pdfScan)}
                  {status.pdfScan.unprocessedPages.length > 0
                    ? `（未识别：${formatPages(status.pdfScan.unprocessedPages)}）`
                    : ''}
                </p>
              )}
              {status?.error && (
                <p className="notice-warn batch-item-message">
                  {status.failedStage ? `${pipelineStageLabels[status.failedStage]}：` : ''}
                  {status.error.message}
                </p>
              )}
              {rowError && (
                <p className="form-error batch-item-message" role="alert">
                  {rowError}
                </p>
              )}
              {rawId && (
                <div className="batch-item-actions">
                  {raw && (
                    <button type="button" className="secondary-button" onClick={() => onOpenRaw(raw)}>
                      打开详情
                    </button>
                  )}
                  {retryStage && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={!!busyAction}
                      onClick={() => onRetry(rawId, retryStage)}
                    >
                      {busyAction === 'retry' ? '正在重试…' : '重试失败阶段'}
                    </button>
                  )}
                  {canContinue && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={!!busyAction}
                      onClick={() => onContinuePdf(rawId)}
                    >
                      {busyAction === 'continue_pdf' ? '正在提交…' : '继续识别剩余页'}
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <div className="dialog-footer">
        <span className="footer-note">后台整理进行时，原文索引就绪后即可提问。</span>
        <div>
          <button type="button" className="secondary-button" onClick={onAgain}>
            继续导入下一批
          </button>
          <button type="button" className="primary-button" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </section>
  );
}

export function PartialPanel({
  failure,
  raw,
  onClose,
  onOpen,
  onAgain,
}: {
  failure: ImportFailure;
  raw: Raw;
  onClose: () => void;
  onOpen: () => void;
  onAgain: () => void;
}) {
  if (failure.code === 'RAW_MEDIA_IMPORT_INCOMPLETE')
    return (
      <section className="result-panel partial">
        <div className="result-head warn">
          <span className="result-dot warn" />
          正文已保存，图片解析记录未完成
        </div>
        <p className="notice-warn">{failure.message}</p>
        <ul className="result-list">
          <li>
            <span>Raw ID</span>
            <code>{raw.id}</code>
          </li>
          <li>
            <span>资料标题</span>
            <span>{raw.title}</span>
          </li>
        </ul>
        <p className="extract-note">这条资料已保存在列表中，请打开查看已保存内容，不要重复导入同一篇网页。</p>
        <div className="dialog-footer">
          <span className="footer-note">图片解析记录未完成</span>
          <div>
            <button type="button" className="secondary-button" onClick={onAgain}>
              继续导入下一条
            </button>
            <button type="button" className="secondary-button" onClick={onClose}>
              关闭
            </button>
            <button type="button" className="primary-button" onClick={onOpen}>
              打开已保存资料
            </button>
          </div>
        </div>
      </section>
    );
  return (
    <section className="result-panel partial">
      <div className="result-head warn">
        <span className="result-dot warn" />
        部分提交：正文已入库，原件关联待恢复
      </div>
      <ul className="result-list">
        <li>
          <span>Raw ID</span>
          <code>{raw.id}</code>
        </li>
        <li>
          <span>资料标题</span>
          <span>{raw.title}</span>
        </li>
        <li>
          <span>原件</span>
          <span>
            {failure.fileName || raw.assetFileName || '上传的文件'} · {bytesText(failure.byteSize ?? raw.assetByteSize)}
          </span>
        </li>
        <li>
          <span>asset ID</span>
          <code>{failure.assetId || raw.assetId}</code>
        </li>
        <li>
          <span>原件 SHA-256</span>
          <code>{failure.sha256 || raw.assetSha256}</code>
        </li>
        <li>
          <span>未完成</span>
          <span>
            {failure.code} · {failure.message}
          </span>
        </li>
      </ul>
      <p className="notice-warn">
        正文与原件字节都已保存在本机，只有「原件 ↔
        Raw」的关联记录没有写完。请不要重复导入同一文件；解除磁盘故障后，在本目录下次启动工作台会自动补齐该关联（若 Raw
        实际未提交，则只把原件记为待处理并保留原件）。
      </p>
      <p className="extract-note">
        这条 Raw 已经出现在资料列表与首页统计中；原件保存在 knowledge/raw/assets/，请勿手工移动或改名。
      </p>
      <div className="dialog-footer">
        <span className="footer-note">待恢复 · 重启工作台自动对账</span>
        <div>
          <button type="button" className="secondary-button" onClick={onAgain}>
            继续导入下一条
          </button>
          <button type="button" className="secondary-button" onClick={onClose}>
            关闭
          </button>
          <button type="button" className="primary-button" onClick={onOpen}>
            查看已创建的 Raw
          </button>
        </div>
      </div>
    </section>
  );
}
