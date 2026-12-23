import { useEffect, useState } from 'react';
import { recordRecentTarget } from './home/recentTargets';
import { BlurSwap } from '../motion';
import type { RawListItem, WorkItemKind } from '../api';
import { WorkItemDetail } from './work-items/WorkItemDetail';
import { WorkInsightsPanel } from './work-items/WorkInsightsPanel';
import { WorkItemForm } from './work-items/WorkItemForm';
import { useWorkItemsState } from './work-items/useWorkItemsState';
import { Status, workKindLabel } from './work-items/workItemShared';
export { workKindLabel, workStatusLabel } from './work-items/workItemShared';

export function WorkItemsPage({
  initialId,
  initialFocusMaterials = false,
  raws,
  onOpenRaw,
  onOpenBlueprint,
  onChanged,
}: {
  initialId: string | null;
  initialFocusMaterials?: boolean;
  raws: RawListItem[];
  onOpenRaw: (id: string) => void;
  onOpenBlueprint?: (id: string, section?: 'verification') => void;
  onChanged: () => void;
}) {
  const [insights, setInsights] = useState(false);
  const [insightActivation, setInsightActivation] = useState(0);
  const [lastOpened, setLastOpened] = useState(initialId);
  const state = useWorkItemsState({ initialId, initialFocusMaterials, onChanged });
  const {
    mode,
    id,
    focusMaterials,
    items,
    item,
    loadError,
    setReload,
    createKind,
    creating,
    searchQuery,
    setSearchQuery,
    kindFilter,
    setKindFilter,
    statusFilter,
    setStatusFilter,
    back,
    open,
    beginCreate,
    hasFilters,
    filteredItems,
  } = state;
  const openedId = mode === 'detail' && item?.id === id ? item?.id : undefined;
  useEffect(() => {
    if (openedId) recordRecentTarget('work', openedId);
  }, [openedId]);
  if (mode === 'detail' && item?.id === id && item) {
    return (
      <BlurSwap block swapKey={item.id}>
        <WorkItemDetail
          key={item.id}
          item={item}
          focusMaterials={focusMaterials}
          raws={raws}
          onBack={back}
          onOpenRaw={onOpenRaw}
          onChanged={onChanged}
        />
      </BlurSwap>
    );
  }
  return (
    <div className="page work-page">
      <div className="page-heading">
        <div>
          <h1>{mode === 'create' ? `新建${workKindLabel(createKind)}` : '工作事项'}</h1>
          {mode === 'list' && <p className="subheading">跟进客户问题和产品分析，保留每一步进展。</p>}
        </div>
        {mode === 'list' && !insights ? (
          <div className="work-buttons">
            <button className="primary-button" onClick={() => beginCreate('customer_issue')}>
              新建客户问题
            </button>
            <button className="secondary-button" onClick={() => beginCreate('product_analysis')}>
              新建产品分析
            </button>
          </div>
        ) : mode !== 'list' ? (
          <button className="secondary-button" disabled={creating} onClick={back}>
            返回工作事项
          </button>
        ) : null}
      </div>
      {mode === 'list' && (
        <div className="work-buttons" role="tablist" aria-label="工作事项视图">
          <button
            id="work-list-tab"
            role="tab"
            aria-selected={!insights}
            aria-controls="work-list-panel"
            className={!insights ? 'primary-button' : 'secondary-button'}
            onClick={() => setInsights(false)}
          >
            事项列表
          </button>
          <button
            id="work-insights-tab"
            role="tab"
            aria-selected={insights}
            aria-controls="work-insights-panel"
            className={insights ? 'primary-button' : 'secondary-button'}
            onClick={() => {
              if (!insights) setInsightActivation((value) => value + 1);
              setInsights(true);
            }}
          >
            共性需求
          </button>
        </div>
      )}
      {insightActivation > 0 && (
        <div
          id="work-insights-panel"
          role="tabpanel"
          aria-labelledby="work-insights-tab"
          hidden={!insights || mode !== 'list'}
        >
          <WorkInsightsPanel
            activation={insights && mode === 'list' ? insightActivation : 0}
            onOpenBlueprint={onOpenBlueprint}
          />
        </div>
      )}
      {mode === 'create' && <WorkItemForm state={state} />}
      <div
        id="work-list-panel"
        role={mode === 'list' ? 'tabpanel' : undefined}
        aria-labelledby={mode === 'list' ? 'work-list-tab' : undefined}
        hidden={mode === 'list' && insights}
      >
        {mode !== 'create' &&
          !insights &&
          (loadError ? (
            <div className="panel work-section">
              <p className="form-error" role="alert">
                {loadError}
              </p>
              <button className="secondary-button" onClick={() => setReload((value) => value + 1)}>
                重新读取
              </button>
            </div>
          ) : mode === 'detail' || items === null || filteredItems === null ? (
            <p role="status">正在读取工作事项…</p>
          ) : (
            <section className="panel work-section" aria-labelledby="work-list-heading">
              <div className="work-section-heading">
                <h2 id="work-list-heading">事项列表</h2>
                <span className="work-note">
                  {filteredItems.length === items.length
                    ? `${items.length} 项`
                    : `${filteredItems.length} / ${items.length} 项`}
                </span>
              </div>
              {items.length > 0 && (
                <div className="work-list-filters">
                  <input
                    type="search"
                    aria-label="搜索工作事项"
                    placeholder="搜索事项标题…"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                  />
                  <select
                    aria-label="筛选事项类型"
                    value={kindFilter}
                    onChange={(event) => setKindFilter(event.target.value as 'all' | WorkItemKind)}
                  >
                    <option value="all">全部类型</option>
                    <option value="customer_issue">客户问题</option>
                    <option value="product_analysis">产品分析</option>
                  </select>
                  <select
                    aria-label="筛选进展状态"
                    value={statusFilter}
                    onChange={(event) => setStatusFilter(event.target.value as 'all' | 'active' | 'closed')}
                  >
                    <option value="all">全部状态</option>
                    <option value="active">进行中（未关闭）</option>
                    <option value="closed">已解决或已完成</option>
                  </select>
                  {hasFilters && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        setSearchQuery('');
                        setKindFilter('all');
                        setStatusFilter('all');
                      }}
                    >
                      重置筛选
                    </button>
                  )}
                </div>
              )}
              {items.length === 0 ? (
                <p className="work-note">还没有工作事项。可先记录一条客户反馈或产品分析目标。</p>
              ) : filteredItems.length === 0 ? (
                <p className="work-note" role="status">
                  没有匹配筛选条件的工作事项。
                </p>
              ) : (
                <ul className="work-list">
                  {filteredItems.map((entry) => (
                    <li key={entry.id}>
                      <button
                        className="work-list-row"
                        aria-current={lastOpened === entry.id ? 'true' : undefined}
                        onClick={() => {
                          setLastOpened(entry.id);
                          open(entry.id);
                        }}
                      >
                        <span className="work-list-title">{entry.title}</span>
                        <span className="work-note">{workKindLabel(entry.kind)}</span>
                        {entry.followUpOn && (
                          <span className="work-note">
                            跟进 <time dateTime={entry.followUpOn}>{entry.followUpOn}</time>
                          </span>
                        )}
                        <Status kind={entry.kind} value={entry.status} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
      </div>
    </div>
  );
}
