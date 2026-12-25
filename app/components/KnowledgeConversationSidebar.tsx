import { useState } from 'react';
import type { KnowledgeAnswerMode, KnowledgeConversationSummary, KnowledgeScopeFilter } from '../api/llm';

const scopeSummaryLabel = (scope?: KnowledgeScopeFilter) => {
  if (!scope || scope.preset !== 'custom') return '全库';
  const count =
    (scope.scopeTypes?.length ?? 0) +
    (scope.entityRefs?.length ?? 0) +
    (scope.categories?.length ?? 0) +
    (scope.rawIds?.length ?? 0) +
    (scope.wikiIds?.length ?? 0);
  return count > 0 ? `限定 ${count} 项` : '限定范围';
};

export function KnowledgeConversationSidebar({
  conversations,
  activeConversationId,
  loading,
  busy,
  openMobile,
  onToggleMobile,
  onNewConversation,
  onSelectConversation,
  onRenameConversation,
  onDeleteConversation,
  modeLabels,
}: {
  conversations: KnowledgeConversationSummary[];
  activeConversationId: string;
  loading: boolean;
  busy: boolean;
  openMobile: boolean;
  onToggleMobile: () => void;
  onNewConversation: () => void;
  onSelectConversation: (conversationId: string) => void;
  onRenameConversation: (conversationId: string, title: string) => Promise<void> | void;
  onDeleteConversation: (conversationId: string) => Promise<void> | void;
  modeLabels: Record<KnowledgeAnswerMode, string>;
}) {
  const [editingId, setEditingId] = useState('');
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState('');

  const activeConv = conversations.find((item) => item.conversationId === activeConversationId);

  const startRename = (item: KnowledgeConversationSummary) => {
    setConfirmDeleteId('');
    setEditingId(item.conversationId);
    setEditingTitle(item.title);
  };

  const submitRename = async (conversationId: string) => {
    const trimmed = editingTitle.trim();
    if (!trimmed) return;
    await onRenameConversation(conversationId, trimmed);
    setEditingId('');
    setEditingTitle('');
  };

  return (
    <div className="wk05-sidebar-wrap">
      <div className="wk05-sidebar-mobile-bar">
        <button type="button" className="secondary-button" aria-expanded={openMobile} onClick={onToggleMobile}>
          对话列表{conversations.length > 0 ? `（${conversations.length}）` : ''}
        </button>
        <button type="button" className="primary-button" disabled={busy} onClick={onNewConversation}>
          新建对话
        </button>
        {activeConv && <span className="wk05-conv-chip">{activeConv.title}</span>}
      </div>
      <aside className={'wk05-sidebar' + (openMobile ? ' is-open' : '')} aria-label="知识对话侧栏">
        <div className="wk05-sidebar-header">
          <h3>知识对话</h3>
          <span className="wk05-conv-chip">{conversations.length}</span>
        </div>
        <button type="button" className="primary-button wk05-new-conv-btn" disabled={busy} onClick={onNewConversation}>
          新建对话
        </button>
        {loading && conversations.length === 0 ? (
          <p className="wk05-conv-empty">正在加载对话列表…</p>
        ) : conversations.length === 0 ? (
          <p className="wk05-conv-empty">暂无历史对话。点击「新建对话」即可开启多轮追问并保留上下文。</p>
        ) : (
          <ul className="wk05-conv-list">
            {conversations.map((item) => {
              const isActive = item.conversationId === activeConversationId;
              const isEditing = editingId === item.conversationId;
              const isConfirmingDelete = confirmDeleteId === item.conversationId;
              return (
                <li key={item.conversationId} className={'wk05-conv-item' + (isActive ? ' is-active' : '')}>
                  {isEditing ? (
                    <form
                      className="wk05-conv-rename-form"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void submitRename(item.conversationId);
                      }}
                    >
                      <input
                        aria-label="编辑对话标题"
                        value={editingTitle}
                        maxLength={160}
                        onChange={(event) => setEditingTitle(event.target.value)}
                      />
                      <div className="wk05-conv-actions">
                        <button type="submit" disabled={busy || !editingTitle.trim()}>
                          保存名称
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId('');
                            setEditingTitle('');
                          }}
                        >
                          取消
                        </button>
                      </div>
                    </form>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="wk05-conv-select"
                        aria-current={isActive ? 'true' : undefined}
                        aria-pressed={isActive}
                        onClick={() => {
                          setConfirmDeleteId('');
                          onSelectConversation(item.conversationId);
                        }}
                      >
                        <span className="wk05-conv-title">{item.title}</span>
                        <span className="wk05-conv-meta">
                          <span className="wk05-conv-chip">{modeLabels[item.currentMode]}</span>
                          <span className="wk05-conv-chip">{scopeSummaryLabel(item.currentScope)}</span>
                          <span>{item.turnCount} 轮</span>
                        </span>
                      </button>
                      <div className="wk05-conv-actions">
                        {isConfirmingDelete ? (
                          <>
                            <button
                              type="button"
                              className="wk05-danger-action"
                              disabled={busy}
                              aria-label={'确认删除对话 ' + item.title}
                              onClick={() => {
                                setConfirmDeleteId('');
                                void onDeleteConversation(item.conversationId);
                              }}
                            >
                              确认删除
                            </button>
                            <button type="button" onClick={() => setConfirmDeleteId('')}>
                              取消
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={busy}
                              aria-label={'重命名对话 ' + item.title}
                              onClick={() => startRename(item)}
                            >
                              重命名
                            </button>
                            <button
                              type="button"
                              className="wk05-danger-action"
                              disabled={busy}
                              aria-label={'删除对话 ' + item.title}
                              onClick={() => setConfirmDeleteId(item.conversationId)}
                            >
                              删除
                            </button>
                          </>
                        )}
                      </div>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </aside>
    </div>
  );
}
