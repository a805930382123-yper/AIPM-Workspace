import type { ComponentProps, RefObject } from 'react';
import { dateText, type KnowledgeWorkflowSummary } from '../../api';
import type { AutoWikiPolicy, RawPipelineStatus, WikiMaintenanceOutcome, WikiMaintenanceStatus } from '../../api/wiki';
import { WikiInspectionPanel } from '../../components/WikiInspectionPanel';
import { WikiLintPanel } from '../../components/WikiLintPanel';
import { WikiRawGenerator } from './WikiRawGenerator';
import { wikiManageViews, type WikiManageView } from './wikiShared';

export type WikiManagePanelProps = {
  active?: boolean;
  view: WikiManageView;
  onViewChange: (view: WikiManageView) => void;
  focusedView?: WikiManageView;
  focusRef: RefObject<HTMLButtonElement | null>;
  policy: AutoWikiPolicy | null;
  recent: WikiMaintenanceOutcome[];
  deferred: WikiMaintenanceOutcome[];
  pipeline: Record<string, RawPipelineStatus>;
  additionalRetries: Array<{ id: string; title: string }>;
  loading: boolean;
  errors: string[];
  notice: string;
  busyId: string | null;
  onReload: () => void;
  onOpenSettings?: () => void;
  onOpenRaw: (id: string) => void;
  onOpenWiki: (id: string) => void;
  onRetryMaintenance: (rawId: string) => void;
  onRollback: (operationId: string) => void;
  onOpenReview?: () => void;
  lint: ComponentProps<typeof WikiLintPanel>;
  inspection: ComponentProps<typeof WikiInspectionPanel>;
  generator: ComponentProps<typeof WikiRawGenerator>;
  pendingDrafts: Array<{ id: string; rawId: string; rawTitle: string; title: string; updatedAt: string }>;
  pendingWorkflows: KnowledgeWorkflowSummary[];
  onOpenDraft?: (id: string) => void;
  onOpenWorkflow?: (id: string) => void;
};

const POLICY_LABELS: Record<AutoWikiPolicy['mode'], string> = {
  auto_wiki: '全自动维护',
  note_only: '仅自动来源笔记',
  local_only: '仅本地索引',
};

const POLICY_DESCRIPTIONS: Record<AutoWikiPolicy['mode'], string> = {
  auto_wiki: '新资料导入后会建立索引、整理来源笔记，并在边界保护下自动维护合规 Wiki 主题页。',
  note_only: '新资料会建立索引并整理来源笔记，不自动改写正式 Wiki 页面。',
  local_only: '新资料仅保存在本机并建立检索索引，不自动调用外部模型。',
};

const STATUS_META: Record<
  WikiMaintenanceStatus,
  { label: string; tone: 'idle' | 'local' | 'pending' | 'partial' | 'ready' | 'failed' | 'empty' }
> = {
  idle: { label: '未开始', tone: 'idle' },
  disabled_mode: { label: '未开启自动维护', tone: 'local' },
  queued: { label: '排队中', tone: 'pending' },
  running: { label: '维护中', tone: 'pending' },
  ready: { label: '已自动维护', tone: 'ready' },
  partial: { label: '部分维护', tone: 'partial' },
  deferred: { label: '已暂缓', tone: 'empty' },
  failed: { label: '维护失败', tone: 'failed' },
  rolled_back: { label: '已撤回', tone: 'local' },
};

const DEFERRED_REASON_LABELS: Record<string, string> = {
  human_content_protected: '人工内容受保护',
  anchor_corrupt: '锚点异常',
  dependency_deferred: '依赖项暂缓',
  review_required: '归属或口径待核',
  scope_or_definition_uncertain: '归属或口径待核',
  insufficient_evidence: '证据不足',
};

function MaintenanceItemCard({
  item,
  pipelineStatus,
  busyId,
  isDeferred,
  onOpenRaw,
  onOpenWiki,
  onRetryMaintenance,
  onRollback,
}: {
  item: WikiMaintenanceOutcome;
  pipelineStatus?: RawPipelineStatus;
  busyId: string | null;
  isDeferred: boolean;
  onOpenRaw: (id: string) => void;
  onOpenWiki: (id: string) => void;
  onRetryMaintenance: (rawId: string) => void;
  onRollback: (operationId: string) => void;
}) {
  const statusInfo = STATUS_META[item.status] ?? { label: item.status, tone: 'idle' as const };
  const deferredActions = item.actions.filter((action) => action.status === 'deferred');
  const canRetry = Boolean(pipelineStatus?.availableActions.includes('retry_wiki_maintenance'));
  const canRollback = item.rollbackAvailable && item.status !== 'rolled_back';
  const isBusy = Boolean(busyId);

  return (
    <article className={`wiki-manage-record${isDeferred ? ' is-deferred' : ''}`}>
      <div className="wiki-manage-record-head">
        <button type="button" className="text-button wiki-manage-raw-link" onClick={() => onOpenRaw(item.rawId)}>
          {item.rawTitle}
        </button>
        <div className="wiki-manage-badges">
          <span className={`raw-index-badge ${statusInfo.tone}`}>{statusInfo.label}</span>
          <small className="wiki-manage-time">{dateText(item.completedAt ?? item.createdAt)}</small>
        </div>
      </div>

      <p className="wiki-manage-summary">{item.summary}</p>

      {deferredActions.length > 0 && (
        <ul className="wiki-manage-reasons">
          {deferredActions.map((action) => (
            <li key={action.changeId}>
              <span className="wiki-manage-reason-tag">
                {action.deferredReason
                  ? (DEFERRED_REASON_LABELS[action.deferredReason] ?? action.deferredReason)
                  : '暂缓处理'}
              </span>
              {action.suggestion && <span>{action.suggestion}</span>}
            </li>
          ))}
        </ul>
      )}

      {item.status !== 'rolled_back' && item.targetPages.length > 0 && (
        <div className="wiki-manage-targets">
          <span>关联页面：</span>
          {item.targetPages.map((page) => (
            <button
              type="button"
              className="text-button wiki-manage-page-link"
              key={page.id}
              onClick={() => onOpenWiki(page.id)}
            >
              {page.title}
            </button>
          ))}
        </div>
      )}

      <div className="wiki-manage-record-actions">
        <button type="button" className="text-button" onClick={() => onOpenRaw(item.rawId)}>
          打开原文
        </button>
        {canRetry && (
          <button
            type="button"
            className="secondary-button"
            disabled={isBusy}
            onClick={() => onRetryMaintenance(item.rawId)}
          >
            {busyId === item.rawId ? '正在重试…' : '重试维护'}
          </button>
        )}
        {canRollback && (
          <button
            type="button"
            className="secondary-button"
            disabled={isBusy}
            onClick={() => onRollback(item.operationId)}
          >
            {busyId === item.operationId ? '正在撤回…' : '撤回'}
          </button>
        )}
      </div>
    </article>
  );
}

export function WikiManagePanel(props: WikiManagePanelProps) {
  const active = props.active ?? true;
  const activeView = active ? props.view : undefined;
  const hasDeferredOrRetry = props.deferred.length > 0 || props.additionalRetries.length > 0;
  const hasLegacyPending = props.pendingDrafts.length > 0 || props.pendingWorkflows.length > 0;

  return (
    <section className="wiki-manage-panel" aria-label="资料库管理" hidden={!active}>
      <div
        className="wiki-view-tabs wiki-manage-tabs"
        role="tablist"
        aria-label="管理工具"
        onKeyDown={(event) => {
          const index = wikiManageViews.findIndex((item) => item.key === props.view);
          const last = wikiManageViews.length - 1;
          const next =
            event.key === 'ArrowRight'
              ? (index + 1) % wikiManageViews.length
              : event.key === 'ArrowLeft'
                ? (index + last) % wikiManageViews.length
                : event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? last
                    : -1;
          if (next < 0) return;
          event.preventDefault();
          props.onViewChange(wikiManageViews[next].key);
          event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
        }}
      >
        {wikiManageViews.map(({ key, label }) => (
          <button
            type="button"
            role="tab"
            id={'wiki-manage-tab-' + key}
            aria-selected={props.view === key}
            aria-controls={key === 'raw-to-wiki' ? 'wiki-view-raw-to-wiki' : 'wiki-manage-tool'}
            tabIndex={props.view === key ? 0 : -1}
            key={key}
            ref={props.focusedView === key ? props.focusRef : undefined}
            onClick={() => props.onViewChange(key)}
          >
            {label}
          </button>
        ))}
      </div>

      <div
        className="wiki-manage-content"
        role="tabpanel"
        id="wiki-manage-tool"
        hidden={!active || activeView === 'raw-to-wiki'}
        aria-labelledby={'wiki-manage-tab-' + props.view}
      >
        {activeView === 'lint' && <WikiLintPanel {...props.lint} />}
        {activeView === 'active-check' && (
          <WikiInspectionPanel key={props.inspection.initialInspectionId} {...props.inspection} />
        )}

        {activeView === 'overview' && (
          <div className="wiki-manage-overview">
            <section className="panel wiki-manage-card">
              <div className="wiki-manage-card-head">
                <div>
                  <h2>自动维护策略</h2>
                  {props.policy ? (
                    <p className="wiki-manage-policy-desc">
                      当前模式：<strong className="wiki-manage-policy-pill">{POLICY_LABELS[props.policy.mode]}</strong>{' '}
                      {POLICY_DESCRIPTIONS[props.policy.mode]}
                    </p>
                  ) : (
                    <p className="wiki-manage-policy-desc">管理资料导入后的自动整理与 Wiki 维护边界。</p>
                  )}
                </div>
                <div className="action-group wiki-manage-head-actions">
                  {props.onOpenSettings && (
                    <button type="button" className="secondary-button" onClick={props.onOpenSettings}>
                      前往设置调整
                    </button>
                  )}
                  {props.onOpenReview && (
                    <button type="button" className="secondary-button" onClick={props.onOpenReview}>
                      打开复核工作台
                    </button>
                  )}
                  <button type="button" className="secondary-button" onClick={props.onReload}>
                    刷新状态
                  </button>
                </div>
              </div>

              {props.loading && (
                <p className="wiki-manage-feedback" role="status">
                  正在读取维护状态…
                </p>
              )}
              {props.errors.map((error) => (
                <p className="wiki-manage-feedback is-error" role="alert" key={error}>
                  {error}
                </p>
              ))}
              {props.notice && (
                <p className="wiki-manage-feedback is-status" role="status">
                  {props.notice}
                </p>
              )}
            </section>

            <section className="panel wiki-manage-card">
              <div className="wiki-manage-card-head">
                <h2>暂缓与失败维护</h2>
                <span className="wiki-manage-count">{props.deferred.length + props.additionalRetries.length} 项</span>
              </div>

              {!hasDeferredOrRetry && !props.loading ? (
                <p className="wiki-manage-empty">当前没有暂缓或失败的维护任务。</p>
              ) : (
                <div className="wiki-manage-list">
                  {props.deferred.map((item) => (
                    <MaintenanceItemCard
                      key={item.operationId}
                      item={item}
                      pipelineStatus={props.pipeline[item.rawId]}
                      busyId={props.busyId}
                      isDeferred
                      onOpenRaw={props.onOpenRaw}
                      onOpenWiki={props.onOpenWiki}
                      onRetryMaintenance={props.onRetryMaintenance}
                      onRollback={props.onRollback}
                    />
                  ))}
                  {props.additionalRetries.map(({ id, title }) => (
                    <article key={id} className="wiki-manage-record is-deferred">
                      <div className="wiki-manage-record-head">
                        <button
                          type="button"
                          className="text-button wiki-manage-raw-link"
                          onClick={() => props.onOpenRaw(id)}
                        >
                          {title}
                        </button>
                        <span className="raw-index-badge failed">待重试</span>
                      </div>
                      <p className="wiki-manage-summary">该资料的 Wiki 自动维护可重新发起。</p>
                      <div className="wiki-manage-record-actions">
                        <button type="button" className="text-button" onClick={() => props.onOpenRaw(id)}>
                          打开原文
                        </button>
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={Boolean(props.busyId)}
                          onClick={() => props.onRetryMaintenance(id)}
                        >
                          {props.busyId === id ? '正在重试…' : '重试维护'}
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>

            <section className="panel wiki-manage-card">
              <div className="wiki-manage-card-head">
                <h2>最近自动维护记录</h2>
                <span className="wiki-manage-count">{props.recent.length} 条</span>
              </div>

              {props.recent.length === 0 && !props.loading ? (
                <p className="wiki-manage-empty">暂无最近自动维护记录。</p>
              ) : (
                <div className="wiki-manage-list">
                  {props.recent.map((item) => (
                    <MaintenanceItemCard
                      key={item.operationId}
                      item={item}
                      pipelineStatus={props.pipeline[item.rawId]}
                      busyId={props.busyId}
                      isDeferred={false}
                      onOpenRaw={props.onOpenRaw}
                      onOpenWiki={props.onOpenWiki}
                      onRetryMaintenance={props.onRetryMaintenance}
                      onRollback={props.onRollback}
                    />
                  ))}
                </div>
              )}
            </section>

            <section className="panel wiki-manage-card">
              <div className="wiki-manage-card-head">
                <h2>历史兼容：待审核草稿与多来源工作流</h2>
                <span className="wiki-manage-count">
                  {props.pendingDrafts.length + props.pendingWorkflows.length} 项
                </span>
              </div>

              {!hasLegacyPending ? (
                <p className="wiki-manage-empty">当前没有待审核的旧草稿或多来源工作流。</p>
              ) : (
                <div className="wiki-manage-legacy-grid">
                  {props.pendingDrafts.length > 0 && (
                    <div className="wiki-manage-legacy-group">
                      <h3>待审核草稿</h3>
                      <div className="wiki-manage-legacy-list">
                        {props.pendingDrafts.map((item) => (
                          <button
                            type="button"
                            className="raw-list-item wiki-manage-legacy-item"
                            key={item.id}
                            onClick={() => props.onOpenDraft?.(item.id)}
                          >
                            <span className="file-icon">稿</span>
                            <span className="recent-copy">
                              <b>{item.title}</b>
                              <small>
                                来源：{item.rawTitle} · {dateText(item.updatedAt)}
                              </small>
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {props.pendingWorkflows.length > 0 && (
                    <div className="wiki-manage-legacy-group">
                      <h3>多来源综合与更新工作流</h3>
                      <div className="wiki-manage-legacy-list">
                        {props.pendingWorkflows.map((item) => (
                          <button
                            type="button"
                            className="raw-list-item wiki-manage-legacy-item"
                            key={item.id}
                            onClick={() => props.onOpenWorkflow?.(item.id)}
                          >
                            <span className="file-icon">{item.kind === 'update' ? '更' : '综'}</span>
                            <span className="recent-copy">
                              <b>{item.title}</b>
                              <small>
                                {item.kind === 'update' ? '旧 Wiki 更新' : '多来源综合'} · v{item.revision} ·{' '}
                                {item.status === 'conflict' ? '提交冲突' : '待确认'}
                              </small>
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
      <div
        className="wiki-manage-content"
        role="tabpanel"
        id="wiki-view-raw-to-wiki"
        aria-labelledby="wiki-manage-tab-raw-to-wiki"
        hidden={activeView !== 'raw-to-wiki'}
      >
        <WikiRawGenerator {...props.generator} />
      </div>
    </section>
  );
}
