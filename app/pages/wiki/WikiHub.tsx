import { useRef, useState } from 'react';
import { bytesText, dateText, type RawSummary } from '../../api';
import type { RawPipelineStatus, WikiMaintenanceOutcome } from '../../api/wiki';
import type { KnowledgeAnswerSummary } from '../../../services/llm/knowledge-answers';
import { indexStatusMeta, noteStatusMeta } from '../raw/ImportResultPanels';

export type WikiHubImport = { file: File } | { url: string };

export type WikiHubProps = {
  recentImports: Array<{ raw: RawSummary; pipeline?: RawPipelineStatus }>;
  recentUpdates: Array<{ id: string; title: string; updatedAt: string }>;
  recentMaintenance: WikiMaintenanceOutcome[];
  topics: Array<{ id: string; label: string; count: number }>;
  recentAnswers: KnowledgeAnswerSummary[];
  stats: { rawCount: number; wikiCount: number; processingCount: number; deferredCount: number } | null;
  loading: boolean;
  errors: string[];
  submitting: boolean;
  submitError: string;
  submitNotice: string;
  onRetry: () => void;
  onAsk: (question: string) => void;
  onImportAndAsk: (source: WikiHubImport, question: string) => Promise<void>;
  onImport: (source: WikiHubImport) => Promise<void>;
  onSaveMaterial: (body: string) => Promise<void>;
  onOpenImport: () => void;
  onOpenRaw: (id: string) => void;
  onOpenWiki: (id: string) => void;
  onSelectCategory: (id: string) => void;
  onOpenMap: () => void;
  learningSummary?: { completedSteps: number; totalSteps: number };
  onOpenLearningPath?: () => void;
  onOpenAnswer: (id: string) => void;
};

const QUICK_PROMPTS: ReadonlyArray<{ label: string; value: string }> = [
  { label: '行业学习', value: '我想了解快消行业的核心商业模式、渠道结构与关键术语。' },
  { label: '流程拆解', value: '请拆解一个典型的快消业务流程，列出关键节点、角色与痛点。' },
  { label: 'AI机会', value: '结合资料库内容，有哪些适合优先落地的快消业务 AI 机会？' },
  { label: '行业研究', value: '资料库中已有哪些行业研究、核心事实和待核验结论？' },
];

const MAINTENANCE_ACTION_LABELS: Record<WikiMaintenanceOutcome['action'], string> = {
  create: '新建主题',
  update: '增量融合',
  link: '补充来源',
  noop: '已检查',
  deferred: '已暂缓',
};

const ANSWER_STATUS_LABELS: Record<KnowledgeAnswerSummary['status'], string> = {
  running: '处理中',
  completed: '已完成',
  partial: '部分完成',
  insufficient: '证据不足',
  failed: '失败',
};

const PURE_URL_PATTERN = /^https?:\/\/[^\s]+$/i;

function buildMaintenanceMeta(outcomes: WikiMaintenanceOutcome[]) {
  const meta = new Map<string, { actionLabel: string; status: WikiMaintenanceOutcome['status'] }>();
  for (const outcome of outcomes) {
    if (outcome.status === 'rolled_back') continue;
    const actionLabel = MAINTENANCE_ACTION_LABELS[outcome.action] ?? '已维护';
    for (const page of outcome.targetPages) {
      if (!meta.has(page.id)) {
        meta.set(page.id, { actionLabel, status: outcome.status });
      }
    }
    if (outcome.targetWikiId && !meta.has(outcome.targetWikiId)) {
      meta.set(outcome.targetWikiId, { actionLabel, status: outcome.status });
    }
  }
  return meta;
}

export function WikiHub(props: WikiHubProps) {
  const [text, setText] = useState('');
  const [file, setFile] = useState<File>();
  const [urlQuestionMode, setUrlQuestionMode] = useState(false);
  const [followUp, setFollowUp] = useState('');
  const [isDragging, setIsDragging] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const followUpRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);

  const input = text.trim();
  const url = !file && PURE_URL_PATTERN.test(input) ? input : '';
  const question = url ? followUp.trim() : input;
  const source: WikiHubImport | undefined = file ? { file } : url ? { url } : undefined;

  const hasContent = Boolean(input || file);
  const isUrlFollowUpBlocked = Boolean(url && urlQuestionMode && !followUp.trim());
  const isSubmitDisabled = props.submitting || !hasContent || isUrlFollowUpBlocked;

  const intentKind = file
    ? question
      ? 'file-and-ask'
      : 'file-only'
    : url
      ? urlQuestionMode
        ? 'url-and-ask'
        : 'url-only'
      : 'ask';

  const intentLabel =
    intentKind === 'file-only'
      ? '已选择文件 · 导入资料'
      : intentKind === 'file-and-ask'
        ? '已选择文件与问题 · 导入并提问'
        : intentKind === 'url-only'
          ? '已识别网页链接 · 可直接导入'
          : intentKind === 'url-and-ask'
            ? '网页导入并提问 · 请补充问题'
            : input
              ? '普通提问 · 不会自动存入资料库'
              : '';

  const primaryButtonLabel =
    intentKind === 'file-only'
      ? '导入资料'
      : intentKind === 'file-and-ask'
        ? '导入并提问'
        : intentKind === 'url-only'
          ? '导入网页'
          : intentKind === 'url-and-ask'
            ? '导入并提问'
            : '发送提问';

  const executePrimarySubmit = () => {
    if (isSubmitDisabled) return;
    if (source && question) void props.onImportAndAsk(source, question);
    else if (source) void props.onImport(source);
    else if (question) props.onAsk(question);
  };

  const resetDrag = () => {
    dragDepthRef.current = 0;
    setIsDragging(false);
  };

  const maintenanceMeta = buildMaintenanceMeta(props.recentMaintenance);
  const isEmptyLibrary =
    !props.loading && props.errors.length === 0 && props.stats?.rawCount === 0 && props.stats?.wikiCount === 0;

  return (
    <div className="wiki-hub">
      <section className="wiki-hub-hero" aria-labelledby="wiki-hub-hero-title">
        <div className="wiki-hub-hero-header">
          <h2 id="wiki-hub-hero-title">今天想了解什么？</h2>
          <p>直接提问知识库，或拖入文件、粘贴网页链接快速归档与分析。</p>
        </div>

        <form
          className={`wiki-hub-composer${isDragging ? ' is-dragging' : ''}`}
          onSubmit={(event) => {
            event.preventDefault();
            executePrimarySubmit();
          }}
          onDragEnter={(event) => {
            event.preventDefault();
            if (props.submitting) return;
            dragDepthRef.current += 1;
            setIsDragging(true);
          }}
          onDragOver={(event) => {
            event.preventDefault();
            if (!props.submitting && !isDragging) setIsDragging(true);
          }}
          onDragLeave={(event) => {
            event.preventDefault();
            dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
            if (dragDepthRef.current === 0) setIsDragging(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            resetDrag();
            if (props.submitting) return;
            const dropped = event.dataTransfer?.files?.[0];
            if (dropped) {
              setFile(dropped);
              setUrlQuestionMode(false);
              setFollowUp('');
            }
          }}
        >
          <fieldset className="wiki-hub-fieldset" disabled={props.submitting}>
            <legend className="wiki-hub-sr-only">提问或导入资料</legend>

            {isDragging && (
              <div className="wiki-hub-drop-overlay" aria-hidden="true">
                松开以添加 TXT / MD / DOCX / PDF 文件
              </div>
            )}

            <div className="wiki-hub-input-area">
              <label className="wiki-hub-sr-only" htmlFor="wiki-hub-textarea">
                问题、网页链接或正文
              </label>
              <textarea
                id="wiki-hub-textarea"
                ref={textareaRef}
                rows={3}
                value={text}
                placeholder="输入问题、粘贴网页链接，或拖入 TXT / MD / DOCX / PDF 文件…"
                onChange={(event) => {
                  setText(event.target.value);
                  setUrlQuestionMode(false);
                  setFollowUp('');
                }}
                onKeyDown={(event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !isSubmitDisabled) {
                    event.preventDefault();
                    executePrimarySubmit();
                  }
                }}
              />
            </div>

            {file && (
              <div className="wiki-hub-attachment" role="status" aria-label="已附加文件">
                <span className="wiki-hub-file-icon" aria-hidden="true">
                  附
                </span>
                <span className="wiki-hub-file-name">
                  <b>{file.name}</b>
                  {typeof file.size === 'number' && file.size > 0 && <small>{bytesText(file.size)}</small>}
                </span>
                <button
                  type="button"
                  className="text-button wiki-hub-file-remove"
                  aria-label={`移除文件 ${file.name}`}
                  onClick={() => setFile(undefined)}
                >
                  移除文件
                </button>
              </div>
            )}

            {url && urlQuestionMode && (
              <div className="wiki-hub-followup">
                <label htmlFor="wiki-hub-url-question">关于网页的问题</label>
                <input
                  id="wiki-hub-url-question"
                  ref={followUpRef}
                  type="text"
                  value={followUp}
                  placeholder="例如：这篇网页总结了哪些核心结论与数据？"
                  onChange={(event) => setFollowUp(event.target.value)}
                />
              </div>
            )}

            <div className="wiki-hub-toolbar">
              <div className="wiki-hub-toolbar-left">
                <label className="wiki-hub-attach-button" title="选择 TXT、MD、DOCX 或 PDF 文件" aria-label="选择文件">
                  <span aria-hidden="true">＋</span>
                  <span className="wiki-hub-attach-label">文件</span>
                  <input
                    ref={fileInputRef}
                    type="file"
                    aria-label="选择文件"
                    accept=".txt,.md,.markdown,.docx,.pdf"
                    onChange={(event) => {
                      const picked = event.target.files?.[0];
                      if (picked) {
                        setFile(picked);
                        setUrlQuestionMode(false);
                        setFollowUp('');
                      }
                      event.target.value = '';
                    }}
                  />
                </label>

                <div className="wiki-hub-scope-slots" aria-label="知识库范围与回答模式（WK05 预留）">
                  <span
                    className="wiki-hub-slot-chip"
                    aria-label="检索范围：全部可用知识（只读预留，WK05 支持切换）"
                    title="后续批次将支持按主题或资料集切换范围"
                  >
                    全部可用知识
                  </span>
                  <span
                    className="wiki-hub-slot-chip"
                    aria-label="回答模式：知识库优先（只读预留，WK05 支持切换）"
                    title="后续批次将支持切换多种回答模式"
                  >
                    知识库优先
                  </span>
                </div>
              </div>

              <div className="wiki-hub-actions">
                {intentKind === 'file-and-ask' && file && (
                  <button type="button" className="secondary-button" onClick={() => void props.onImport({ file })}>
                    仅导入资料
                  </button>
                )}

                {intentKind === 'url-only' && url && (
                  <>
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => {
                        setUrlQuestionMode(true);
                        requestAnimationFrame(() => followUpRef.current?.focus());
                      }}
                    >
                      导入并提问
                    </button>
                    <button type="button" className="secondary-button" onClick={() => props.onAsk(input)}>
                      按问题直接提问
                    </button>
                  </>
                )}

                {intentKind === 'url-and-ask' && url && (
                  <>
                    <button type="button" className="secondary-button" onClick={() => void props.onImport({ url })}>
                      仅导入网页
                    </button>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        setUrlQuestionMode(false);
                        setFollowUp('');
                      }}
                    >
                      取消
                    </button>
                  </>
                )}

                {intentKind === 'ask' && input && !source && (
                  <button type="button" className="secondary-button" onClick={() => void props.onSaveMaterial(text)}>
                    存为资料
                  </button>
                )}

                <button type="submit" className="primary-button wiki-hub-submit" disabled={isSubmitDisabled}>
                  {primaryButtonLabel}
                </button>
              </div>
            </div>

            {intentLabel && (
              <div className="wiki-hub-intent-bar">
                <span className={`wiki-hub-intent-tag is-${intentKind}`}>{intentLabel}</span>
                {!file && !url && <span className="wiki-hub-hint-shortcut">Ctrl + Enter 发送</span>}
              </div>
            )}
          </fieldset>

          {(props.submitting || props.submitNotice) && (
            <p className="wiki-hub-feedback is-status" role="status">
              {props.submitting && <span className="answer-spinner" aria-hidden="true" />}
              <span>{props.submitNotice || '正在处理中，请稍候…'}</span>
            </p>
          )}
          {props.submitError && (
            <p className="wiki-hub-feedback is-error" role="alert">
              {props.submitError}
            </p>
          )}
        </form>

        <div className="wiki-hub-quick-prompts" role="group" aria-label="快捷提问场景">
          {QUICK_PROMPTS.map(({ label, value }) => (
            <button
              className="wiki-hub-prompt-chip"
              type="button"
              key={label}
              disabled={props.submitting}
              onClick={() => {
                setText(value);
                setUrlQuestionMode(false);
                setFollowUp('');
                textareaRef.current?.focus();
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      {props.loading && (
        <p className="wiki-hub-banner" role="status">
          <span className="answer-spinner" aria-hidden="true" />
          正在读取资料库概览…
        </p>
      )}

      {props.errors.length > 0 && (
        <div className="panel wiki-hub-error-card" role="alert">
          <div className="wiki-hub-error-copy">
            <strong>部分概览信息读取失败</strong>
            <ul>
              {props.errors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          </div>
          <button type="button" className="secondary-button" onClick={props.onRetry}>
            重试
          </button>
        </div>
      )}

      {isEmptyLibrary ? (
        <section className="panel wiki-hub-empty-card" aria-label="空资料库引导">
          <h3>资料库还是空的</h3>
          <p>导入第一份文章、行业报告、PDF 或业务记录后，即可在这里统一检索、提问与查看知识主题。</p>
          <button type="button" className="primary-button" onClick={props.onOpenImport}>
            <span aria-hidden="true">＋</span> 导入第一份资料
          </button>
        </section>
      ) : (
        <div className="wiki-hub-grid">
          <section className="panel wiki-hub-card">
            <div className="wiki-hub-card-head">
              <h2>最近导入</h2>
              <span className="wiki-hub-card-meta">最多显示 6 条</span>
            </div>
            {props.recentImports.length > 0 ? (
              <ul className="wiki-hub-list">
                {props.recentImports.map(({ raw, pipeline }) => {
                  const idxMeta = pipeline ? indexStatusMeta(pipeline.indexStatus) : null;
                  const noteMeta = pipeline ? noteStatusMeta(pipeline.noteStatus) : null;
                  const isRestricted = Boolean(raw.origin);
                  return (
                    <li key={raw.id} className="wiki-hub-list-row">
                      <button type="button" className="wiki-hub-item-link" onClick={() => props.onOpenRaw(raw.id)}>
                        <span className="wiki-hub-item-title">{raw.title}</span>
                        <span className="wiki-hub-item-sub">
                          <span>{raw.sourceName || '未填写来源'}</span>
                          <span>{dateText(raw.importedAt)}</span>
                        </span>
                      </button>
                      <div className="wiki-hub-badges">
                        {isRestricted && <span className="raw-index-badge meeting">本机专用</span>}
                        {idxMeta && (
                          <span className={`raw-index-badge ${idxMeta.tone}`}>
                            {pipeline?.indexStatus.ftsStatus === 'ready' ? '已可问答' : idxMeta.label}
                          </span>
                        )}
                        {noteMeta && pipeline && pipeline.noteStatus !== 'idle' && (
                          <span className={`raw-index-badge ${noteMeta.tone}`}>{noteMeta.label}</span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : !props.loading && props.errors.length === 0 ? (
              <div className="wiki-hub-section-empty">
                <p>还没有导入任何原始资料。</p>
                <button type="button" className="secondary-button" onClick={props.onOpenImport}>
                  <span aria-hidden="true">＋</span> 导入第一份资料
                </button>
              </div>
            ) : null}
          </section>

          <section className="panel wiki-hub-card">
            <div className="wiki-hub-card-head">
              <h2>最近更新的知识</h2>
              <span className="wiki-hub-card-meta"> Wiki 主题与自动维护</span>
            </div>
            {props.recentUpdates.length > 0 ? (
              <ul className="wiki-hub-list">
                {props.recentUpdates.map((item) => {
                  const meta = maintenanceMeta.get(item.id);
                  return (
                    <li key={item.id} className="wiki-hub-list-row">
                      <button type="button" className="wiki-hub-item-link" onClick={() => props.onOpenWiki(item.id)}>
                        <span className="wiki-hub-item-title">{item.title}</span>
                        <span className="wiki-hub-item-sub">
                          <span>{dateText(item.updatedAt)}</span>
                        </span>
                      </button>
                      {meta && <span className="wiki-hub-action-pill">{meta.actionLabel}</span>}
                    </li>
                  );
                })}
              </ul>
            ) : !props.loading && props.errors.length === 0 ? (
              <p className="wiki-hub-section-empty">暂无最近更新的 Wiki 主题。</p>
            ) : null}
          </section>

          <section className="panel wiki-hub-card">
            <div className="wiki-hub-card-head">
              <h2>知识主题</h2>
              <div className="wiki-hub-topic-actions">
                {props.onOpenLearningPath && (
                  <button type="button" className="text-button" onClick={props.onOpenLearningPath}>
                    示范学习路径
                    {props.learningSummary &&
                      ' · 已完成 ' +
                        props.learningSummary.completedSteps +
                        '/' +
                        props.learningSummary.totalSteps +
                        ' 步'}
                    {' →'}
                  </button>
                )}
                <button type="button" className="text-button" onClick={props.onOpenMap}>
                  查看地图 →
                </button>
              </div>
            </div>
            {props.topics.length > 0 ? (
              <div className="wiki-hub-topic-grid">
                {props.topics.map((topic) => (
                  <button
                    type="button"
                    key={topic.id}
                    className="wiki-hub-topic-card"
                    onClick={() => props.onSelectCategory(topic.id)}
                  >
                    <span className="wiki-hub-topic-label">{topic.label}</span>
                    <strong className="wiki-hub-topic-count">{topic.count} 页</strong>
                  </button>
                ))}
              </div>
            ) : !props.loading && props.errors.length === 0 ? (
              <p className="wiki-hub-section-empty">暂无主题分类统计。</p>
            ) : null}
          </section>

          <section className="panel wiki-hub-card">
            <div className="wiki-hub-card-head">
              <h2>最近问答</h2>
              <span className="wiki-hub-card-meta">点击继续查看</span>
            </div>
            {props.recentAnswers.length > 0 ? (
              <ul className="wiki-hub-list">
                {props.recentAnswers.map((answer) => (
                  <li key={answer.id} className="wiki-hub-list-row">
                    <button type="button" className="wiki-hub-item-link" onClick={() => props.onOpenAnswer(answer.id)}>
                      <span className="wiki-hub-item-title">{answer.question}</span>
                      <span className="wiki-hub-item-sub">
                        <span>{dateText(answer.updatedAt || answer.createdAt)}</span>
                      </span>
                    </button>
                    <span className={`wiki-hub-answer-status is-${answer.status}`}>
                      {ANSWER_STATUS_LABELS[answer.status] ?? answer.status}
                    </span>
                  </li>
                ))}
              </ul>
            ) : !props.loading && props.errors.length === 0 ? (
              <p className="wiki-hub-section-empty">还没有问答记录，试试在上方输入框直接提问。</p>
            ) : null}
          </section>
        </div>
      )}

      {props.stats && (
        <footer className="wiki-hub-stats-bar" aria-label="资料库轻量统计">
          <span>
            原始资料 <strong>{props.stats.rawCount}</strong>
          </span>
          <span className="wiki-hub-stats-dot" aria-hidden="true">
            ·
          </span>
          <span>
            Wiki 主题 <strong>{props.stats.wikiCount}</strong>
          </span>
          <span className="wiki-hub-stats-dot" aria-hidden="true">
            ·
          </span>
          <span>
            后台处理中 <strong>{props.stats.processingCount}</strong> / 暂缓待处理{' '}
            <strong>{props.stats.deferredCount}</strong>
          </span>
        </footer>
      )}
    </div>
  );
}
