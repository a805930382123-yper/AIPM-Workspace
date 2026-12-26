import { PdfPages } from '../../PdfPages';
import { RawWebContent } from '../../components/RawWebContent';
import { SpaceSourceActions } from '../../components/SpaceSourceActions';
import { api, bytesText, dateText, formatLabels, pdfOriginalPageUrl, rawStatusLabels, sourceLabels } from '../../api';
import { useRawDetail } from './useRawDetail';
import type { RawDetailProps } from './useRawDetail';
import { RawBodyEditor, RawBodyHistory } from './RawBodyEditor';
import type { RawNote, RawPipelineStatus, WikiMaintenanceStatus } from '../../api/wiki';
import {
  formatPages,
  noteStatusMeta,
  noteStrategyLabels,
  pdfGapSummary,
  pipelineStageLabels,
} from './ImportResultPanels';

const wikiMaintenanceMeta: Record<
  WikiMaintenanceStatus,
  { label: string; tone: 'idle' | 'local' | 'pending' | 'partial' | 'ready' | 'failed' | 'empty'; noteHint: string }
> = {
  idle: { label: '未开始', tone: 'idle', noteHint: '未开始自动维护' },
  disabled_mode: { label: '当前模式未开启自动维护', tone: 'local', noteHint: '当前模式未开启自动维护' },
  queued: { label: '维护中', tone: 'pending', noteHint: 'Wiki 自动维护中' },
  running: { label: '维护中', tone: 'pending', noteHint: 'Wiki 自动维护中' },
  ready: { label: '已自动维护', tone: 'ready', noteHint: '已自动维护正式 Wiki' },
  partial: { label: '部分维护 · 含暂缓项', tone: 'partial', noteHint: '部分已维护 · 含暂缓项' },
  deferred: { label: '已暂缓', tone: 'empty', noteHint: '自动维护已暂缓' },
  failed: { label: '维护失败', tone: 'failed', noteHint: '自动维护失败' },
  rolled_back: { label: '已撤回', tone: 'local', noteHint: '本次自动写入已撤回' },
};

const deferredReasonLabels: Record<string, string> = {
  human_content_protected: '人工内容受保护',
  anchor_corrupt: '锚点异常',
  dependency_deferred: '依赖项暂缓',
  review_required: '归属或口径待核',
  scope_or_definition_uncertain: '归属或口径待核',
  insufficient_evidence: '证据不足',
};

const deferredReasonLabel = (reason?: string) => (reason ? (deferredReasonLabels[reason] ?? reason) : '暂缓处理');
export function RawDetail({
  initialOriginal = false,
  initialCitation,
  initialTranslation,
  item,
  bodyLength = item.body.length,
  state,
  job,
  busy,
  error,
  onStartAi,
  onReimport,
  onDelete,
  onOpenDraft,
  onOpenWiki,
  onOpenSpace,
  onStorageReconciled,
  onBodySaved,
  onOpenAsk,
  onPipelineStatusChange,
}: RawDetailProps & { onOpenSpace?: (id: string) => void }) {
  const {
    modelDisabled,
    editing,
    setEditing,
    historyOpen,
    setHistoryOpen,
    savedBodyNotice,
    setSavedBodyNotice,
    citationMark,
    citation,
    citationMatches,
    translation,
    translationError,
    translationActionError,
    translationAction,
    setTranslationRead,
    setReadingOriginal,
    canReadTranslation,
    readingOriginal,
    updateTranslation,
    status,
    topicSummary,
    topicError,
    mode,
    setMode,
    savingState,
    savingError,
    meetingOnly,
    detailTab,
    setDetailTab,
    relatedWikis,
    linkedWikisStatus,
    indexStatus,
    indexError,
    indexLoading,
    indexRebuilding,
    pipelineStatus,
    rawNote,
    pipelineActionBusy,
    pipelineActionError,
    wikiRollbackBusy,
    wikiRollbackError,
    wikiRollbackNotice,
    retryPipelineStage,
    retryWikiMaintenance,
    rollbackWikiMaintenanceAction,
    continuePdfScan,
    handleRebuildIndex,
    refreshIndexStatus,
    acquiredRevision,
    editedPdf,
    pdf,
    scannedPdf,
    citationPageNumber,
    activeJob,
    storageBlocked,
    retryStorage,
    stage,
    recoveryStatus,
    draftStatus,
    draftId,
    legacyPdfTask,
    pdfPrimary,
  } = useRawDetail({
    initialOriginal,
    initialCitation,
    initialTranslation,
    item,
    state,
    job,
    busy,
    error,
    onStartAi,
    onReimport,
    onDelete,
    onOpenDraft,
    onStorageReconciled,
    onBodySaved,
    onPipelineStatusChange,
  });
  const translationCurrent = translation?.rawSha256 === item.bodySha256;
  const translatedBody = translationCurrent && translation.status === 'completed' ? translation.body : undefined;
  const showTranslation = !!translatedBody && !readingOriginal && !citation;
  const translating = translationCurrent && (translation.status === 'queued' || translation.status === 'running');
  return (
    <article className="raw-detail">
      <h2>{item.title}</h2>
      <div className="detail-actions">
        <span className={`status ai-status ${storageBlocked ? 'failed' : status}`}>
          <i />
          {recoveryStatus ??
            draftStatus ??
            (pdfPrimary && status === 'unprocessed' ? 'PDF 原件已保存' : rawStatusLabels[status])}
        </span>
        <span className="detail-type">{sourceLabels[item.sourceType]}</span>
        {meetingOnly && <span className="detail-type meeting-local-badge">本机专用</span>}
        <div className="action-group">
          {!meetingOnly && (
            <>
              <button
                className="text-button"
                onClick={() => {
                  setSavedBodyNotice('');
                  setEditing(true);
                }}
              >
                编辑原文
              </button>
              <button className="text-button" onClick={onReimport}>
                重新导入
              </button>
            </>
          )}
          <button className="text-button danger" onClick={onDelete}>
            删除
          </button>
        </div>
      </div>
      {onOpenSpace && !editing && !storageBlocked && (
        <SpaceSourceActions source={{ kind: 'raw', id: item.id }} onOpen={onOpenSpace} />
      )}
      {!meetingOnly && (
        <div className="raw-detail-tabs" role="tablist" aria-label="资料视图">
          <button
            type="button"
            role="tab"
            id="raw-view-tab-source"
            aria-selected={detailTab === 'source'}
            aria-controls="raw-view-panel-source"
            className={`raw-detail-tab ${detailTab === 'source' ? 'active' : ''}`}
            onClick={() => setDetailTab('source')}
          >
            原始资料
          </button>
          <button
            type="button"
            role="tab"
            id="raw-view-tab-note"
            aria-selected={detailTab === 'note'}
            aria-controls="raw-view-panel-note"
            className={`raw-detail-tab ${detailTab === 'note' ? 'active' : ''}`}
            onClick={() => setDetailTab('note')}
          >
            AI 来源笔记
            {pipelineStatus?.noteStatus && (
              <span className={`raw-tab-dot ${noteStatusMeta(pipelineStatus.noteStatus).tone}`} aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            role="tab"
            id="raw-view-tab-wiki"
            aria-selected={detailTab === 'wiki'}
            aria-controls="raw-view-panel-wiki"
            className={`raw-detail-tab ${detailTab === 'wiki' ? 'active' : ''}`}
            onClick={() => setDetailTab('wiki')}
          >
            关联 Wiki
          </button>
        </div>
      )}
      {savedBodyNotice && <p role="status">{savedBodyNotice}</p>}
      <section className="raw-index-status" aria-label="本地检索索引状态">
        {meetingOnly ? (
          <div className="raw-index-status-main">
            <span className="raw-index-badge meeting">本机专用</span>
            <span className="raw-index-note">本机专用 · 不进入问答检索索引与自动整理</span>
          </div>
        ) : indexLoading ? (
          <p className="raw-index-note" role="status">
            正在读取本地检索索引状态…
          </p>
        ) : indexError ? (
          <div className="raw-index-status-main" role="alert">
            <span className="raw-index-badge failed">只读提示</span>
            <span className="raw-index-note">{indexError}</span>
          </div>
        ) : indexStatus?.ftsStatus === 'pending' ? (
          <div className="raw-index-status-main" role="status">
            <span className="raw-index-badge pending">索引中</span>
            <span className="raw-index-note">正在建立本地检索索引，完成后可直接提问。</span>
            <button type="button" className="text-button" onClick={refreshIndexStatus}>
              刷新状态
            </button>
          </div>
        ) : indexStatus?.ftsStatus === 'ready' ? (
          <div className="raw-index-status-main" role="status">
            <span className="raw-index-badge ready">已可检索问答</span>
            <span className="raw-index-note">已建立 {indexStatus.chunkCount} 个检索分块，无需先整理 Wiki。</span>
            {onOpenAsk && (
              <button type="button" className="secondary-button" onClick={() => onOpenAsk(item)}>
                向知识库提问
              </button>
            )}
          </div>
        ) : indexStatus?.ftsStatus === 'empty_body' ? (
          <div className="raw-index-status-main" role="status">
            <span className="raw-index-badge empty">无可用正文（仅链接/扫描件）</span>
            <span className="raw-index-note">
              {indexStatus.unlocatedPages.length > 0
                ? `有 ${indexStatus.unlocatedPages.length} 页未定位到文字层（第 ${indexStatus.unlocatedPages.join('、')} 页）。`
                : ''}
              当前资料无法直接作为正文依据回答。
            </span>
          </div>
        ) : indexStatus?.ftsStatus === 'failed' ? (
          <div className="raw-index-status-main" role="alert">
            <span className="raw-index-badge failed">索引失败</span>
            <span className="raw-index-note">{indexStatus.error?.message || '原文索引失败，请重试。'}</span>
            <button
              type="button"
              className="secondary-button"
              disabled={indexRebuilding || !!pipelineActionBusy}
              onClick={() => void handleRebuildIndex()}
            >
              {indexRebuilding || pipelineActionBusy === 'index' ? '正在重试…' : '重试索引'}
            </button>
          </div>
        ) : null}
      </section>
      {!meetingOnly &&
        pipelineStatus &&
        (() => {
          const wikiStatus = pipelineStatus.wikiMaintenanceStatus ?? 'idle';
          const wikiMeta = wikiMaintenanceMeta[wikiStatus] ?? wikiMaintenanceMeta.idle;
          const outcome = pipelineStatus.wikiMaintenanceOutcome;
          const deferredActions =
            outcome?.actions.filter((change) => change.status === 'deferred' || change.action === 'deferred') ?? [];
          const canRollback = Boolean(
            outcome?.rollbackAvailable && outcome.status !== 'rolled_back' && !outcome.rolledBackAt,
          );
          const canRetryWiki = pipelineStatus.availableActions.includes('retry_wiki_maintenance');
          const hasActions =
            pipelineStatus.availableActions.some(
              (action) => action !== 'retry_index' || indexStatus?.ftsStatus !== 'failed',
            ) || canRollback;
          return (
            <section className="raw-pipeline-status" aria-label="AI 来源笔记整理状态">
              <div className="raw-pipeline-head">
                <span className="raw-pipeline-title">AI 来源笔记</span>
                <span className={`raw-index-badge ${noteStatusMeta(pipelineStatus.noteStatus).tone}`}>
                  {noteStatusMeta(pipelineStatus.noteStatus).label}
                </span>
                {pipelineStatus.strategy && (
                  <span className="raw-strategy-chip">档位：{noteStrategyLabels[pipelineStatus.strategy]}</span>
                )}
              </div>
              <div className="raw-wiki-maintenance" aria-label="Wiki 自动维护状态">
                <div className="raw-pipeline-head">
                  <span className="raw-pipeline-title">Wiki 自动维护</span>
                  <span className={`raw-index-badge ${wikiMeta.tone}`}>{wikiMeta.label}</span>
                </div>
                {outcome?.summary && <p className="raw-pipeline-detail">{outcome.summary}</p>}
                {outcome?.conflictReason && (
                  <p className="notice-warn raw-pipeline-alert" role="alert">
                    {outcome.conflictReason}
                  </p>
                )}
                {detailTab !== 'wiki' && outcome && outcome.targetPages.length > 0 && (
                  <div className="raw-wiki-targets" aria-label="目标 Wiki 页面">
                    <span className="raw-wiki-targets-label">目标页面：</span>
                    {outcome.targetPages.map((page) =>
                      onOpenWiki ? (
                        <button
                          key={page.id}
                          type="button"
                          className="text-button raw-wiki-target-link"
                          onClick={() => onOpenWiki(page.id)}
                        >
                          {page.title}（v{page.revision}）
                        </button>
                      ) : (
                        <span key={page.id} className="raw-strategy-chip">
                          {page.title}（v{page.revision}）
                        </span>
                      ),
                    )}
                  </div>
                )}
                {deferredActions.length > 0 && (
                  <ul className="raw-wiki-deferred-list" aria-label="Wiki 自动维护暂缓明细">
                    {deferredActions.map((change) => (
                      <li key={change.changeId}>
                        <span className="raw-index-badge empty">{deferredReasonLabel(change.deferredReason)}</span>
                        {change.suggestion && <span>{change.suggestion}</span>}
                      </li>
                    ))}
                  </ul>
                )}
                {wikiRollbackNotice && (
                  <p className="notice-ok raw-pipeline-alert" role="status">
                    {wikiRollbackNotice}
                  </p>
                )}
                {wikiRollbackError && (
                  <p className="form-error raw-pipeline-alert" role="alert">
                    {wikiRollbackError}
                  </p>
                )}
              </div>
              {pipelineStatus.segments && pipelineStatus.segments.total > 0 && (
                <p className="raw-pipeline-detail">
                  长文分段：已完成 {pipelineStatus.segments.completed} / {pipelineStatus.segments.total} 段
                  {pipelineStatus.segments.failed > 0 ? ` · 失败 ${pipelineStatus.segments.failed} 段` : ''}
                  {pipelineStatus.segments.missingRanges.length > 0
                    ? ` · 缺失段：${pipelineStatus.segments.missingRanges
                        .map((seg) => `#${seg.segmentIndex + 1} [${seg.globalStart}, ${seg.globalEnd})`)
                        .join('、')}`
                    : ''}
                </p>
              )}
              {pipelineStatus.pdfScan && (
                <div className="raw-pipeline-detail">
                  <p>
                    扫描 PDF：总计 {pipelineStatus.pdfScan.pageCount} 页 · 已识别{' '}
                    {pipelineStatus.pdfScan.recognizedPages.length} 页 · 空白 {pipelineStatus.pdfScan.blankPages.length}{' '}
                    页 · 失败 {pipelineStatus.pdfScan.failedPages.length} 页 · 待按需识别{' '}
                    {pipelineStatus.pdfScan.unprocessedPages.length} 页
                  </p>
                  <p>
                    {pdfGapSummary(pipelineStatus.pdfScan)}
                    {pipelineStatus.pdfScan.unprocessedPages.length > 0
                      ? `（待按需识别：${formatPages(pipelineStatus.pdfScan.unprocessedPages)}）`
                      : ''}
                    {pipelineStatus.pdfScan.failedPages.length > 0
                      ? `（失败：${formatPages(pipelineStatus.pdfScan.failedPages)}）`
                      : ''}
                    {pipelineStatus.pdfScan.blankPages.length > 0
                      ? `（空白：${formatPages(pipelineStatus.pdfScan.blankPages)}）`
                      : ''}
                  </p>
                </div>
              )}
              {pipelineStatus.error && (
                <p className="notice-warn raw-pipeline-alert" role="alert">
                  {pipelineStatus.failedStage ? `${pipelineStageLabels[pipelineStatus.failedStage]}：` : ''}
                  {pipelineStatus.error.message}
                  {pipelineStatus.error.code ? `（${pipelineStatus.error.code}）` : ''}
                </p>
              )}
              {pipelineActionError && (
                <p className="form-error raw-pipeline-alert" role="alert">
                  {pipelineActionError}
                </p>
              )}
              {hasActions && (
                <div className="raw-pipeline-actions">
                  {pipelineStatus.availableActions.includes('retry_note') && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={!!pipelineActionBusy || wikiRollbackBusy}
                      onClick={() => void retryPipelineStage('note')}
                    >
                      {pipelineActionBusy === 'note' ? '正在重试…' : '重试整理'}
                    </button>
                  )}
                  {pipelineStatus.availableActions.includes('retry_pdf') && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={!!pipelineActionBusy || wikiRollbackBusy}
                      onClick={() => void retryPipelineStage('pdf_scan')}
                    >
                      {pipelineActionBusy === 'pdf_scan' ? '正在重试…' : '重试失败扫描页'}
                    </button>
                  )}
                  {pipelineStatus.availableActions.includes('continue_pdf') && (
                    <button
                      type="button"
                      className="primary-button"
                      disabled={!!pipelineActionBusy || wikiRollbackBusy}
                      onClick={() => void continuePdfScan()}
                    >
                      {pipelineActionBusy === 'continue_pdf' ? '正在提交…' : '继续识别其余扫描页'}
                    </button>
                  )}
                  {pipelineStatus.availableActions.includes('retry_index') && indexStatus?.ftsStatus !== 'failed' && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={!!pipelineActionBusy || wikiRollbackBusy}
                      onClick={() => void retryPipelineStage('index')}
                    >
                      {pipelineActionBusy === 'index' ? '正在重试…' : '重试索引'}
                    </button>
                  )}
                  {canRetryWiki && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={!!pipelineActionBusy || wikiRollbackBusy}
                      onClick={() => void retryWikiMaintenance()}
                    >
                      {pipelineActionBusy === 'wiki_maintenance' ? '正在重试…' : '重试 Wiki 维护'}
                    </button>
                  )}
                  {canRollback && outcome && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={wikiRollbackBusy || !!pipelineActionBusy}
                      onClick={() => void rollbackWikiMaintenanceAction(outcome.operationId)}
                    >
                      {wikiRollbackBusy ? '撤回中…' : '撤回本次自动写入'}
                    </button>
                  )}
                </div>
              )}
            </section>
          );
        })()}
      {!!item.bodyRevision && (
        <p className="extract-note">
          {(item.bodyRevision ?? 0) === acquiredRevision && item.newsMaterial ? '已补采来源正文。' : '原文已人工修改。'}
          旧版正文仍可在修改历史中查看，依赖旧版正文的整理成果需要重新核对。
        </p>
      )}
      <section className="raw-status-summary" aria-label="整理状态">
        <p>
          <b>当前阶段：</b>
          {recoveryStatus ??
            draftStatus ??
            (pdfPrimary && status === 'unprocessed' ? '请查看下方 PDF 处理进度' : stage)}
          {!storageBlocked &&
          !draftStatus &&
          status === 'pending_confirmation' &&
          (activeJob?.stage === 'done' || activeJob?.checkpoint?.deepStage === 'ready')
            ? '（草稿阶段结束，正式写入仍需确认）'
            : ''}
        </p>
        <div>
          <b>已保留结果：</b>
          {topicSummary?.sourceChanged ? (
            '草稿基于旧原文，无法用来确认新入库。'
          ) : topicSummary?.deferred ? (
            '已保存草稿及剩余成果。'
          ) : status === 'pending_confirmation' && draftId ? (
            '草稿已保存，待你审核。'
          ) : status === 'generated' && (state?.generatedWikiIds?.length ?? 0) > 0 ? (
            <>
              已确认写入：<code className="mono">{state?.generatedWikiIds?.join('、')}</code>
            </>
          ) : pdfPrimary ? (
            '原 PDF 已保存。'
          ) : (
            '暂无可确认的已保存结果。'
          )}
          {activeJob?.checkpoint && (
            <p className="extract-note">
              已验证 {activeJob.checkpoint.validatedChunks}/{activeJob.checkpoint.totalChunks} 提取段，累计{' '}
              {activeJob.checkpoint.attempts} 次调用，复用 {activeJob.checkpoint.reusedChunks} 段；这不是整项完成比例。
            </p>
          )}
        </div>
        {topicError && (
          <p className="form-error" role="alert">
            受影响主题读取失败：{topicError}
          </p>
        )}
        {topicSummary && (
          <div aria-label="受影响知识主题">
            {topicSummary.draft.length > 0 && (
              <p>
                <b>草稿拟影响主题：</b>
                {topicSummary.draft.join('；')}
              </p>
            )}
            {topicSummary.written.length > 0 && (
              <p>
                <b>已写入主题：</b>
                {topicSummary.written.join('、')}
              </p>
            )}
          </div>
        )}
        {storageBlocked && (
          <section className="notice-warn" role="alert">
            <b>{activeJob?.execution === 'running' ? '任务正在停止，状态保存失败' : '任务已停止，状态保存失败'}</b>
            <p>
              {activeJob?.recovery?.message}（{activeJob?.recovery?.phase}）
            </p>
            {savingError && <p className="form-error">{savingError}</p>}
          </section>
        )}
        {status === 'failed' && state?.lastError && (
          <p className="notice-warn">
            <b>问题：</b>
            {state.lastError.code === 'LLM_ATTEMPT_LIMIT' ? (
              '旧任务曾因调用次数停止。可以显式继续，检查点和累计次数会保留。'
            ) : (
              <>
                {state.lastError.message}（{state.lastError.code}）
                {state.lastError.retryable ? '（可以重试）' : '（需要先处理配置或资料问题）'}
              </>
            )}
          </p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {pdf && (
          <div className="raw-next-actions">
            <b>PDF 处理</b>
            <p>
              {scannedPdf
                ? '这份 PDF 没有文字层，可以用页图进行 AI 页理解。'
                : '可以查看原页图和文字层，再按需开始 AI 页理解。'}
              按页整理后，在成果草稿中审核并选择要入库的主题。
            </p>
            <a href="#pdf-pages" className="text-button">
              前往 PDF 逐页阅读
            </a>
            {draftId && !storageBlocked && (
              <button className="text-button" onClick={() => onOpenDraft(draftId)}>
                {topicSummary?.commitRecovery
                  ? '查看上次确认'
                  : topicSummary?.history
                    ? '查看整理结果'
                    : '打开已保存草稿'}
              </button>
            )}
          </div>
        )}
        {meetingOnly ? (
          <p className="notice-warn">
            Meeting来源仅限本机保存：禁止外部 AI、Wiki沉淀与Prompt背景使用。请在会议档案编辑纪要工作副本。
          </p>
        ) : (
          (!pdf || legacyPdfTask) && (
            <div className="raw-next-actions">
              <b>{legacyPdfTask ? '已有正文整理任务' : '下一步'}</b>
              {(status === 'unprocessed' || status === 'failed' || status === 'generated') && (
                <>
                  <label className="field raw-extraction-mode">
                    整理模式
                    <select
                      aria-label="整理模式"
                      value={mode}
                      disabled={busy}
                      onChange={(e) => setMode(e.target.value as 'standard' | 'deep')}
                    >
                      <option value="deep" disabled={bodyLength > 30000}>
                        深度整理
                      </option>
                      <option value="standard">标准整理</option>
                    </select>
                    <small>
                      {bodyLength > 30000
                        ? '正文超过30000字符，深度整理不可选；标准整理保留全文。'
                        : '深度整理生成结构化阅读笔记，可显式选择标准整理。'}
                    </small>
                  </label>
                  <div>
                    <button
                      className="text-button ai-action"
                      disabled={busy || storageBlocked || !!modelDisabled}
                      title={modelDisabled}
                      onClick={() =>
                        onStartAi(
                          false,
                          false,
                          status === 'failed' && activeJob ? (activeJob.mode ?? 'standard') : mode,
                        )
                      }
                    >
                      {busy
                        ? '正在启动…'
                        : status === 'failed' && activeJob?.pipelineVersion
                          ? '显式继续提取'
                          : status === 'failed'
                            ? '重试 AI 整理'
                            : '整理到知识库'}
                    </button>
                    <p className="extract-note">
                      {modelDisabled ||
                        (status === 'failed' && activeJob?.pipelineVersion
                          ? `从现有检查点尝试继续，沿用原任务${activeJob.mode === 'deep' ? '深度' : '标准'}模式并保留累计调用；可恢复性由服务端判定。`
                          : '自动准备知识页成果，待你选择并确认。')}
                    </p>
                  </div>
                </>
              )}
              {status === 'processing' && activeJob && activeJob.execution !== 'settled' && !storageBlocked && (
                <button
                  className="text-button"
                  onClick={async () => {
                    await api(`/api/extraction-jobs/${encodeURIComponent(activeJob.jobId)}/cancel`, {
                      method: 'POST',
                      body: JSON.stringify({}),
                    });
                  }}
                >
                  取消整理
                </button>
              )}
              {(status === 'pending_confirmation' || topicSummary?.commitRecovery) &&
                draftId &&
                !storageBlocked &&
                !topicSummary?.history && (
                  <div>
                    <button className="text-button ai-action" onClick={() => onOpenDraft(draftId)}>
                      {topicSummary?.commitRecovery
                        ? '查看上次确认'
                        : topicSummary?.sourceChanged
                          ? '查看旧草稿'
                          : topicSummary?.deferred
                            ? '查看暂缓成果'
                            : '继续审核'}
                    </button>
                    <p className="extract-note">
                      {topicSummary?.commitRecovery
                        ? '打开原成果，继续完成上次确认。'
                        : topicSummary?.sourceChanged
                          ? '可以在旧草稿中结束本次选择，再按当前原文整理。'
                          : topicSummary?.deferred
                            ? '打开原草稿后，选择继续处理。'
                            : '先查看整理成果，选出值得入库的主题后统一确认。'}
                    </p>
                  </div>
                )}
              {topicSummary?.history && draftId && (
                <button className="text-button" onClick={() => onOpenDraft(draftId)}>
                  查看整理结果
                </button>
              )}
              {status === 'failed' &&
                activeJob?.mode !== 'deep' &&
                activeJob?.error?.code === 'LLM_PLAN_COVERAGE_INVALID' && (
                  <div>
                    <button
                      className="text-button"
                      disabled={busy || storageBlocked || !!modelDisabled}
                      title={modelDisabled}
                      onClick={() => onStartAi(false, true, 'standard')}
                    >
                      仅重新规划（带覆盖诊断）
                    </button>
                    <p className="extract-note">使用既有提取结果重新规划，模型调用继续累计。</p>
                  </div>
                )}
              {status === 'failed' && activeJob?.pipelineVersion && (
                <div>
                  <button
                    className="text-button"
                    disabled={busy || storageBlocked || !!modelDisabled}
                    title={modelDisabled}
                    onClick={() => onStartAi(true, false, mode)}
                  >
                    明确重新生成
                  </button>
                  <p className="extract-note">按当前选择模式重新生成，仍会显示实际累计调用。</p>
                </div>
              )}
              {storageBlocked && (
                <div>
                  <button
                    className="secondary-button"
                    disabled={savingState || activeJob?.execution !== 'settled'}
                    onClick={() => void retryStorage()}
                  >
                    {savingState ? '正在保存状态…' : '重试保存状态'}
                  </button>
                  <p className="extract-note">
                    {activeJob?.execution === 'running' ? '等待任务停止后再试。' : '仅对账本机状态，不会重新调用模型。'}
                  </p>
                </div>
              )}
            </div>
          )
        )}
      </section>
      {!meetingOnly && detailTab === 'note' ? (
        <section
          id="raw-view-panel-note"
          role="tabpanel"
          aria-labelledby="raw-view-tab-note"
          className="raw-note-panel"
        >
          <RawNoteView note={rawNote} status={pipelineStatus} />
        </section>
      ) : detailTab === 'wiki' && !meetingOnly ? (
        <section id="raw-view-panel-wiki" role="tabpanel" aria-labelledby="raw-view-tab-wiki">
          <h3>关联 Wiki 页面</h3>
          {linkedWikisStatus === 'loading' && <p role="status">正在读取关联页面…</p>}
          {linkedWikisStatus === 'error' && <p role="alert">无法读取全部关联页面，请切回后重试。</p>}
          {linkedWikisStatus === 'ready' && relatedWikis.length === 0 && <p>这条资料尚未关联正式 Wiki 页面。</p>}
          {relatedWikis.length > 0 && (
            <ul>
              {relatedWikis.map((page) => (
                <li key={page.id}>
                  {onOpenWiki ? (
                    <button type="button" className="text-button" onClick={() => onOpenWiki(page.id)}>
                      {page.title}
                    </button>
                  ) : (
                    page.title
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <div
          id="raw-view-panel-source"
          role={!meetingOnly ? 'tabpanel' : undefined}
          aria-labelledby={!meetingOnly ? 'raw-view-tab-source' : undefined}
        >
          {item.isDemo && <p className="demo-notice">【演示数据】虚构教学示例，不代表真实公司或业务事实。</p>}
          <div className="detail-source">
            {item.sourceName}
            {item.author ? ` · ${item.author}` : ''}
          </div>
          <div className="metadata-grid">
            <Meta label="导入时间" value={dateText(item.importedAt)} />
            <Meta label="原发布日期" value={item.publishedAt || '未填写'} />
            <Meta label="来源链接" value={item.url || '未填写'} link={!!item.url} />
          </div>
          {item.urlImport && (
            <section className="detail-asset" aria-label="网页导入来源">
              <div className="detail-asset-head">
                <span>网页导入来源</span>
              </div>
              <div className="metadata-grid">
                <Meta label="实际读取地址" value={item.urlImport.finalUrl} link />
                <Meta label="网页读取时间" value={dateText(item.urlImport.fetchedAt)} />
                <Meta
                  label="解析方式"
                  value={item.extractionParser === 'url_plain_text' ? '网页纯文本' : '静态网页正文'}
                />
              </div>
              {item.extractionNote && <p className="extract-note">{item.extractionNote}</p>}
            </section>
          )}

          {item.tags.length > 0 && (
            <div className="tag-row">
              {item.tags.map((tag) => (
                <span key={tag} className="tag">
                  {tag}
                </span>
              ))}
            </div>
          )}
          {item.assetId && (
            <section className="detail-asset">
              <div className="detail-asset-head">
                <span>原始文件</span>
                <span className="retained-badge">原件已保留</span>
              </div>
              <div className="metadata-grid">
                <Meta label="原文件名" value={item.assetFileName || '未记录'} />
                <Meta
                  label="实际格式"
                  value={formatLabels[item.assetFormat ?? 'unknown'] ?? item.assetFormat ?? '未记录'}
                />
                <Meta label="原文件字节数" value={bytesText(item.assetByteSize)} />
                <Meta label="asset ID" value={item.assetId} mono />
                <Meta label="原文件 SHA-256" value={item.assetSha256 || '未记录'} mono />
              </div>
              {item.extractionNote && <p className="extract-note">提取说明：{item.extractionNote}</p>}
            </section>
          )}
          {editedPdf && (
            <section className="detail-asset" aria-label="PDF 原件">
              <p className="notice-warn">
                PDF 提取文字已人工修改，PDF 原件未改。原页文字位置、页理解与按页整理成果不适用于当前正文。
              </p>
              <a href={pdfOriginalPageUrl(item.id, 1)} target="_blank" rel="noreferrer" className="text-button">
                打开 PDF 原件
              </a>
            </section>
          )}
          {pdf && <PdfPages rawId={item.id} onOpenDraft={onOpenDraft} />}
          {canReadTranslation && (
            <>
              {translating && (
                <section className="raw-translation-status" aria-label="翻译进度">
                  <span role="status">
                    {translation.status === 'queued'
                      ? '等待翻译成中文'
                      : `正在翻译成中文（${translation.completedChunks}/${translation.totalChunks} 段）`}
                  </span>
                  <button
                    className="text-button"
                    disabled={!!translationAction}
                    onClick={() => void updateTranslation('cancel')}
                  >
                    取消翻译
                  </button>
                </section>
              )}
              {translationCurrent && translation.status === 'failed' && (
                <div className="notice-warn raw-translation-status" role="alert">
                  <div>
                    <b>原始资料已保存，中文翻译未完成。</b>
                    {translation.error && <p>{translation.error.message}</p>}
                  </div>
                  <button
                    className="secondary-button"
                    disabled={!!translationAction || !!modelDisabled}
                    title={modelDisabled}
                    onClick={() => void updateTranslation('retry')}
                  >
                    {translationAction === 'retry' ? '正在重试…' : '重试翻译'}
                  </button>
                </div>
              )}
              {translationCurrent && translation.status === 'cancelled' && (
                <div className="raw-translation-status">
                  <span>翻译已取消，仍可阅读原文。</span>
                  <button
                    className="secondary-button"
                    disabled={!!translationAction || !!modelDisabled}
                    title={modelDisabled}
                    onClick={() => void updateTranslation('retry')}
                  >
                    继续翻译
                  </button>
                </div>
              )}
              {translationCurrent && translation.status === 'skipped' && translation.reason && (
                <p className="extract-note">{translation.reason}</p>
              )}
              {translationError && (
                <div className="form-error raw-translation-status" role="alert">
                  <span>翻译状态暂不可用。{translationError}</span>
                  <button
                    className="text-button"
                    disabled={!!translationAction}
                    onClick={() => setTranslationRead((value) => value + 1)}
                  >
                    重读状态
                  </button>
                </div>
              )}
              {translationActionError && (
                <p className="form-error" role="alert">
                  {translationActionError}
                </p>
              )}
            </>
          )}
          <div className="body-divider">
            <span>{showTranslation ? 'AI 中文译文' : editedPdf ? '人工修订后的提取文字' : '原始正文'}</span>
            {translatedBody ? (
              <div className="raw-reader-tabs" role="group" aria-label="正文语言">
                <button
                  className="text-button"
                  aria-pressed={showTranslation}
                  disabled={!!citation}
                  onClick={() => setReadingOriginal(false)}
                >
                  中文译文
                </button>
                <button
                  className="text-button"
                  aria-pressed={!showTranslation}
                  onClick={() => setReadingOriginal(true)}
                >
                  原文
                </button>
              </div>
            ) : (
              <span>SHA-256 已保存</span>
            )}
          </div>
          {citation && (
            <div className="raw-citation-notice">
              <p className={citationMatches ? 'extract-note' : 'form-error'}>
                {citationMatches
                  ? `本次引用原句：[${citation.start}, ${citation.end})${citationPageNumber !== undefined ? ` · 第 ${citationPageNumber} 页` : ''}`
                  : '引用位置或原文版本已变化，未标记旧位置。'}
              </p>
              {citationMatches && citationPageNumber !== undefined && (
                <a
                  href={pdfOriginalPageUrl(item.id, citationPageNumber)}
                  target="_blank"
                  rel="noreferrer"
                  className="text-button"
                >
                  打开 PDF 原件第 {citationPageNumber} 页
                </a>
              )}
            </div>
          )}
          {scannedPdf ? (
            <p className="extract-note">未提取到文字层。请在上方查看原 PDF 页图。</p>
          ) : !showTranslation && !citation && item.webImages?.length ? (
            <RawWebContent key={`${item.id}:${item.bodySha256}`} raw={item} />
          ) : (
            <pre className="raw-body" lang={showTranslation ? 'zh-CN' : undefined}>
              {showTranslation ? (
                translatedBody
              ) : citation && citationMatches ? (
                <>
                  {item.body.slice(0, citation.start)}
                  <mark ref={citationMark} data-citation-start={citation.start} data-citation-end={citation.end}>
                    {item.body.slice(citation.start, citation.end)}
                  </mark>
                  {item.body.slice(citation.end)}
                </>
              ) : (
                item.body
              )}
            </pre>
          )}
        </div>
      )}
      {!!item.bodyRevision && (
        <button className="text-button" onClick={() => setHistoryOpen(true)}>
          查看原文修改历史
        </button>
      )}
      <details className="raw-identifiers">
        <summary>资料标识与校验值</summary>
        <div className="metadata-grid">
          <Meta label="资料 ID" value={item.id} mono />
          {item.origin && (
            <>
              <Meta label="Meeting ID" value={item.origin.meeting_id} mono />
              {item.origin.sources ? (
                <>
                  <Meta label="合并 SHA-256" value={item.origin.original_sha256} mono />
                  {item.origin.sources.map((source) => (
                    <Meta
                      key={source.version_id}
                      label={`来源分场「${source.label}」`}
                      value={`${source.filename ?? '粘贴纪要'} · ${source.version_id} · SHA-256 ${source.sha256}`}
                      mono
                    />
                  ))}
                </>
              ) : (
                <>
                  <Meta label="来源版本" value={item.origin.import_id} mono />
                  <Meta label="原件 SHA-256" value={item.origin.original_sha256} mono />
                </>
              )}
              <Meta label="处理策略" value={item.origin.processing_policy} mono />
            </>
          )}
        </div>
        <div className="hash-line">
          正文校验值 <code>{item.bodySha256}</code>
        </div>
      </details>
      {editing && (
        <RawBodyEditor
          item={item}
          onClose={() => setEditing(false)}
          onSaved={(raw) => {
            onBodySaved(raw);
            if (raw.body.length > 30000) setMode('standard');
            setReadingOriginal(true);
            setSavedBodyNotice(
              raw.bodyRevision === item.bodyRevision ? '原文没有变化。' : '原文已保存，修改前的版本已保留。',
            );
            setEditing(false);
          }}
        />
      )}
      {historyOpen && <RawBodyHistory item={item} onClose={() => setHistoryOpen(false)} />}
    </article>
  );
}
function RawNoteView({ note, status }: { note: RawNote | null; status: RawPipelineStatus | null }) {
  if (note?.stale) {
    return (
      <div className="notice-warn raw-note-stale" role="alert">
        <b>原文已人工修改，旧来源笔记已失效，不作为当前正文依据</b>
        <p>
          旧笔记绑定版本 v{note.bodyRevision}（SHA-256：<code>{note.bodySha256.slice(0, 16)}…</code>
          ），为防止误用旧事实，当前已隐藏旧整理结果。
        </p>
      </div>
    );
  }
  if (!note) {
    const messages: Record<RawPipelineStatus['noteStatus'], string> = {
      local_only: '已仅本地归档，未调用外部模型，未生成 AI 来源笔记。',
      skipped_no_model: '当前未配置可用模型，仅保留本地原文与检索索引；配置模型后可点击上方「重试整理」。',
      skipped_empty: '当前资料没有可用正文（仅链接或未识别扫描件），暂未生成文本来源笔记。',
      queued: '后台正在排队整理来源笔记，完成后会自动显示在这里。',
      running: '后台正在整理来源笔记，完成后会自动显示在这里；整理期间原文已可检索问答。',
      failed: '来源笔记整理失败，请查看上方失败原因后点击「重试整理」。',
      partial: '来源笔记正在分阶段生成或存在未完成部分，请刷新查看最新状态。',
      ready: '暂未读取到来源笔记内容，请刷新重试。',
      idle: '尚未生成 AI 来源笔记。',
    };
    return (
      <p className="raw-note-empty" role="status">
        {status ? messages[status.noteStatus] : '尚未生成 AI 来源笔记。'}
      </p>
    );
  }
  return (
    <div className="raw-note-sections">
      <div className="raw-note-meta">
        <span>档位：{noteStrategyLabels[note.strategy]}</span>
        <span>绑定版本：v{note.bodyRevision}</span>
        <span>
          笔记身份：<code>{note.id.slice(0, 8)}…</code>
        </span>
      </div>

      <section className="raw-note-card">
        <h3>① 整理概要与章节</h3>
        {note.organizedSections.length === 0 ? (
          <p className="extract-note">暂无整理章节。</p>
        ) : (
          <div className="raw-note-list">
            {note.organizedSections.map((section, index) => (
              <div key={`${section.title}-${index}`} className="raw-note-item">
                <b>{section.title}</b>
                <p>{section.text}</p>
                {section.factIds.length > 0 && <small>关联事实：{section.factIds.join('、')}</small>}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="raw-note-card">
        <h3>② 来源事实与定位</h3>
        {note.facts.length === 0 ? (
          <p className="extract-note">暂无可定位来源事实。</p>
        ) : (
          <ul className="raw-note-facts">
            {note.facts.map((fact) => (
              <li key={fact.id} className="raw-note-item">
                <div className="raw-note-fact-head">
                  <code>{fact.id}</code>
                  <span className="raw-strategy-chip">
                    {fact.source === 'pdf_scan'
                      ? `扫描页 · 第 ${fact.pageNumber} 页`
                      : `原文偏移 [${fact.start}, ${fact.end})${fact.pageNumber !== undefined ? ` · 第 ${fact.pageNumber} 页` : ''}`}
                  </span>
                </div>
                <p>{fact.text}</p>
                <blockquote>{fact.quote}</blockquote>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="raw-note-card">
        <h3>③ 推断与建议</h3>
        {note.inferences.length === 0 ? (
          <p className="extract-note">暂无推断或建议。</p>
        ) : (
          <ul className="raw-note-simple-list">
            {note.inferences.map((entry, index) => (
              <li key={index}>{entry}</li>
            ))}
          </ul>
        )}
      </section>

      <section className="raw-note-card">
        <h3>④ 待确认问题</h3>
        {note.openQuestions.length === 0 ? (
          <p className="extract-note">暂无待确认问题。</p>
        ) : (
          <ul className="raw-note-simple-list">
            {note.openQuestions.map((question, index) => (
              <li key={index}>{question}</li>
            ))}
          </ul>
        )}
      </section>

      <section className="raw-note-card">
        <h3>⑤ 覆盖与缺口说明</h3>
        <div className="raw-note-coverage">
          <p>
            分段覆盖：已完成 {note.coverage.completedSegments.length} / {note.coverage.totalSegments} 段
            {note.coverage.failedSegments.length > 0
              ? ` · 失败段：${note.coverage.failedSegments.map((idx) => `#${idx + 1}`).join('、')}`
              : ''}
          </p>
          {note.coverage.missingRanges.length > 0 && (
            <p className="notice-warn">
              缺失范围：
              {note.coverage.missingRanges
                .map((seg) => `第 ${seg.segmentIndex + 1} 段 [${seg.globalStart}, ${seg.globalEnd})`)
                .join('、')}
            </p>
          )}
          {note.coverage.textLayerPages && (
            <p>
              文字层页码：已覆盖 {formatPages(note.coverage.textLayerPages.covered)}
              {note.coverage.textLayerPages.unlocated.length > 0
                ? ` · 未定位 ${formatPages(note.coverage.textLayerPages.unlocated)}`
                : ''}
            </p>
          )}
          {note.coverage.pdfScan && (
            <p>
              扫描 PDF（上限 {note.coverage.pdfScan.autoCap} 页 / 总计 {note.coverage.pdfScan.pageCount} 页）：已识别{' '}
              {formatPages(note.coverage.pdfScan.recognizedPages)} · 空白{' '}
              {formatPages(note.coverage.pdfScan.blankPages)} · 失败 {formatPages(note.coverage.pdfScan.failedPages)} ·
              待按需识别 {formatPages(note.coverage.pdfScan.unprocessedPages)}
            </p>
          )}
        </div>
      </section>

      <section className="raw-note-card">
        <div className="raw-note-candidates-head">
          <h3>⑥ 待沉淀知识候选预览</h3>
          <span className="raw-strategy-chip">
            {(wikiMaintenanceMeta[status?.wikiMaintenanceStatus ?? 'idle'] ?? wikiMaintenanceMeta.idle).noteHint}
          </span>
        </div>
        {note.candidates.length === 0 ? (
          <p className="extract-note">
            暂无待沉淀知识候选（
            {(wikiMaintenanceMeta[status?.wikiMaintenanceStatus ?? 'idle'] ?? wikiMaintenanceMeta.idle).noteHint}）。
          </p>
        ) : (
          <ul className="raw-note-list">
            {note.candidates.map((candidate, index) => (
              <li key={`${candidate.title}-${index}`} className="raw-note-item">
                <div className="raw-note-fact-head">
                  <b>{candidate.title}</b>
                  <span className="raw-strategy-chip">
                    {candidate.type} · {candidate.category}
                  </span>
                </div>
                <p>{candidate.summary}</p>
                {candidate.factIds.length > 0 && <small>支撑事实：{candidate.factIds.join('、')}</small>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Meta({ label, value, link, mono }: { label: string; value: string; link?: boolean; mono?: boolean }) {
  return (
    <div className="meta">
      <span>{label}</span>
      {link ? (
        <a href={value} target="_blank" rel="noreferrer">
          {value}
        </a>
      ) : (
        <b className={mono ? 'mono' : ''}>{value}</b>
      )}
    </div>
  );
}
