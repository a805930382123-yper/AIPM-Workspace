import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WikiSchema, WikiSummary } from '../../api';
import { ApiError } from '../../api/client';
import {
  getWikiMap,
  getWikiMapPage,
  moveWikiPageCategory,
  type BusinessDomainId,
  type KnowledgeMapSnapshot,
  type WikiMapDomain,
  type WikiMapFilters,
  type WikiMapGap,
  type WikiMapMoveInput,
  type WikiMapPage,
  type WikiMapPageDetail,
  type WikiScopeHint,
} from '../../api/wiki-map';
import '../../wk06.css';
import { WikiDirectoryTree } from './WikiDirectoryTree';

export type WikiMapViewProps = {
  schema: WikiSchema | null;
  items: WikiSummary[];
  categoryCounts: Record<string, number>;
  onOpenWiki: (id: string) => void;
  onSelectCategory: (id: string) => void;
  onOpenRaw?: (id: string) => void;
  onMapChanged?: () => void | Promise<void>;
};

const MAX_PREVIEW_PAGES = 5;
const SUBTOPIC_MAX_LENGTH = 120;
const DEFAULT_DISCLAIMER =
  '以下为基于当前资料与链接生成的知识缺口建议，并非已确认的业务事实，也不会自动写入正式 Wiki。';

const SCOPE_HINT_LABELS: Record<WikiScopeHint, string> = {
  company: '企业范围',
  customer_project: '客户项目',
};

const GAP_TYPE_LABELS: Record<WikiMapGap['type'], string> = {
  missing_link_target: '待建概念',
  single_source_topic: '单源/薄弱主题',
  uncovered_raw: '未覆盖资料',
  unclassified_pages: '待分类页面',
  empty_domain: '空业务目录',
};

type MapFilterState = {
  domainId: BusinessDomainId | null;
  subtopic: string | null;
  legacyCategory: string;
  q: string;
};

const emptyFilters: MapFilterState = { domainId: null, subtopic: null, legacyCategory: '', q: '' };

function toApiFilters(state: MapFilterState): WikiMapFilters {
  const filters: WikiMapFilters = {};
  if (state.domainId) filters.domainId = state.domainId;
  if (state.subtopic) filters.subtopic = state.subtopic;
  if (state.legacyCategory) filters.legacyCategory = state.legacyCategory;
  const trimmedQ = state.q.trim();
  if (trimmedQ) filters.q = trimmedQ;
  return filters;
}

function errorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.message || fallback;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

function LegacyFallbackGrid({
  schema,
  items,
  categoryCounts,
  onOpenWiki,
  onSelectCategory,
}: Pick<WikiMapViewProps, 'schema' | 'items' | 'categoryCounts' | 'onOpenWiki' | 'onSelectCategory'>) {
  const schemaCategories = schema?.categories ?? [];
  const knownIds = new Set(schemaCategories.map((c) => c.id));
  const extraCategories = Object.keys(categoryCounts)
    .filter((id) => !knownIds.has(id))
    .map((id) => ({ id, label: id }));
  const categories = [...schemaCategories, ...extraCategories];
  if (categories.length === 0) return null;

  return (
    <div className="wiki-map-grid">
      {categories.map(({ id, label }) => {
        const count = categoryCounts[id] ?? 0;
        const categoryItems = items
          .filter((item) => item.category === id)
          .sort((a, b) => b.updated.localeCompare(a.updated));
        const previewItems = categoryItems.slice(0, MAX_PREVIEW_PAGES);
        return (
          <article key={id} className="panel wiki-map-category">
            <header className="wiki-map-category-head">
              <h3>{label}</h3>
              <span className="wiki-map-count">{count} 页</span>
            </header>

            {previewItems.length > 0 ? (
              <ul className="wiki-map-page-list">
                {previewItems.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="text-button wiki-map-page-link"
                      onClick={() => onOpenWiki(item.id)}
                    >
                      {item.title}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="wiki-map-category-empty">
                {count > 0 ? '摘要暂未载入，可在百科中查看全部。' : '该主题暂无页面。'}
              </p>
            )}

            <footer className="wiki-map-category-foot">
              {categoryItems.length > MAX_PREVIEW_PAGES && <small>已显示最近 {MAX_PREVIEW_PAGES} 篇</small>}
              <button type="button" className="text-button wiki-map-all-link" onClick={() => onSelectCategory(id)}>
                在百科中查看全部 →
              </button>
            </footer>
          </article>
        );
      })}
    </div>
  );
}

export function WikiMapView({
  schema,
  items,
  categoryCounts,
  onOpenWiki,
  onSelectCategory,
  onOpenRaw,
  onMapChanged,
}: WikiMapViewProps) {
  const [filters, setFilters] = useState<MapFilterState>(emptyFilters);
  const [searchDraft, setSearchDraft] = useState('');
  const [snapshot, setSnapshot] = useState<KnowledgeMapSnapshot | null>(null);
  const [mapLoading, setMapLoading] = useState(true);
  const [mapError, setMapError] = useState('');

  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [pageDetail, setPageDetail] = useState<WikiMapPageDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  const [moveDomainId, setMoveDomainId] = useState<BusinessDomainId>('unclassified');
  const [moveCategory, setMoveCategory] = useState('');
  const [moveSubtopic, setMoveSubtopic] = useState('');
  const [subtopicCleared, setSubtopicCleared] = useState(false);
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState('');
  const [moveConflict, setMoveConflict] = useState<number | null>(null);
  const [moveNotice, setMoveNotice] = useState('');

  const mapRequestRef = useRef(0);
  const detailRequestRef = useRef(0);
  const mountedRef = useRef(true);
  const suggestionsRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Debounce free-text search while letting click filters / Enter / clear run immediately.
  useEffect(() => {
    if (searchDraft === filters.q) return;
    if (searchDraft === '') {
      setFilters((prev) => ({ ...prev, q: '' }));
      return;
    }
    const timer = window.setTimeout(() => {
      setFilters((prev) => (prev.q === searchDraft ? prev : { ...prev, q: searchDraft }));
    }, 180);
    return () => window.clearTimeout(timer);
  }, [searchDraft, filters.q]);

  const fetchMap = useCallback(async (nextFilters: MapFilterState) => {
    const requestId = ++mapRequestRef.current;
    setMapLoading(true);
    setMapError('');
    try {
      const data = await getWikiMap(toApiFilters(nextFilters));
      if (!mountedRef.current || requestId !== mapRequestRef.current) return;
      setSnapshot(data);
    } catch (err) {
      if (!mountedRef.current || requestId !== mapRequestRef.current) return;
      setMapError(errorText(err, '无法读取动态知识地图数据，请稍后重试。'));
    } finally {
      if (mountedRef.current && requestId === mapRequestRef.current) {
        setMapLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void fetchMap(filters);
  }, [filters, fetchMap]);

  const syncMoveForm = useCallback((detail: WikiMapPageDetail) => {
    setMoveDomainId(detail.page.domainId);
    setMoveCategory('');
    setMoveSubtopic(detail.subtopic ?? '');
    setSubtopicCleared(false);
    setMoveError('');
    setMoveConflict(null);
  }, []);

  const loadPageDetail = useCallback(
    async (id: string, preserveNotice = false) => {
      const requestId = ++detailRequestRef.current;
      setFocusedId(id);
      setDetailLoading(true);
      setDetailError('');
      setMoveError('');
      setMoveConflict(null);
      if (!preserveNotice) setMoveNotice('');
      try {
        const detail = await getWikiMapPage(id);
        if (!mountedRef.current || requestId !== detailRequestRef.current) return;
        setPageDetail(detail);
        syncMoveForm(detail);
      } catch (err) {
        if (!mountedRef.current || requestId !== detailRequestRef.current) return;
        setPageDetail(null);
        if (err instanceof ApiError && err.status === 403) {
          setDetailError('此 Wiki 页面的来源当前不可用，无法查看局部关联。');
        } else if (err instanceof ApiError && err.status === 404) {
          setDetailError('没有找到这条 Wiki 页面，可能已被删除或移动。');
        } else {
          setDetailError(errorText(err, '读取页面局部关联失败，请稍后重试。'));
        }
      } finally {
        if (mountedRef.current && requestId === detailRequestRef.current) {
          setDetailLoading(false);
        }
      }
    },
    [syncMoveForm],
  );

  const closeFocusPanel = () => {
    detailRequestRef.current += 1;
    setFocusedId(null);
    setPageDetail(null);
    setDetailError('');
    setMoveError('');
    setMoveConflict(null);
    setMoveNotice('');
  };

  const handleSelectDomain = (domainId: BusinessDomainId | null) => {
    setFilters((prev) => ({ ...prev, domainId, subtopic: null }));
  };

  const handleSelectSubtopic = (domainId: BusinessDomainId, subtopic: string) => {
    setFilters((prev) => ({ ...prev, domainId, subtopic }));
  };

  const handleSelectLegacyCategory = (legacyCategory: string) => {
    setFilters((prev) => ({ ...prev, legacyCategory }));
  };

  const handleResetFilters = () => {
    setSearchDraft('');
    setFilters(emptyFilters);
  };

  const handleSearchSubmit = () => {
    setFilters((prev) => (prev.q === searchDraft ? prev : { ...prev, q: searchDraft }));
  };

  const handleDomainSelectChange = (nextDomain: BusinessDomainId) => {
    setMoveDomainId(nextDomain);
    setMoveCategory('');
    setMoveError('');
    setMoveConflict(null);
  };

  const handleCategorySelectChange = (nextCategory: string) => {
    setMoveCategory(nextCategory);
    setMoveError('');
    setMoveConflict(null);
    if (!nextCategory || !snapshot) return;
    const match = snapshot.legacyCategories.find((item) => item.id === nextCategory);
    if (match) setMoveDomainId(match.domainId);
  };

  const handleClearSubtopic = () => {
    setMoveSubtopic('');
    setSubtopicCleared(true);
    setMoveError('');
  };

  const movePayload = useMemo<WikiMapMoveInput | null>(() => {
    if (!pageDetail) return null;
    const payload: WikiMapMoveInput = { baseRevision: pageDetail.page.revision };
    let changed = false;

    if (moveCategory && moveCategory !== pageDetail.page.legacyCategory) {
      payload.category = moveCategory;
      const match = snapshot?.legacyCategories.find((item) => item.id === moveCategory);
      if (match) payload.domainId = match.domainId;
      changed = true;
    } else if (moveDomainId !== pageDetail.page.domainId) {
      payload.domainId = moveDomainId;
      changed = true;
    }

    const trimmedSubtopic = moveSubtopic.trim();
    const currentSubtopic = pageDetail.subtopic ?? '';
    if (subtopicCleared) {
      payload.subtopic = null;
      changed = true;
    } else if (trimmedSubtopic !== currentSubtopic) {
      payload.subtopic = trimmedSubtopic.length > 0 ? trimmedSubtopic : null;
      changed = true;
    }

    return changed ? payload : null;
  }, [pageDetail, moveCategory, moveDomainId, moveSubtopic, subtopicCleared, snapshot]);

  const handleMoveSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!pageDetail || !movePayload || moving) return;
    setMoving(true);
    setMoveError('');
    setMoveConflict(null);
    setMoveNotice('');
    try {
      const result = await moveWikiPageCategory(pageDetail.page.id, movePayload);
      if (!mountedRef.current) return;
      setMoveNotice(`已更新归属（当前版本 r${result.page.revision}），页面 ID 未改变，原有外部引用与链接保持有效。`);
      await Promise.all([fetchMap(filters), loadPageDetail(pageDetail.page.id, true)]);
      if (onMapChanged) {
        try {
          await onMapChanged();
        } catch {
          // Keep the committed move success visible even if parent summary refresh fails.
        }
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError && (err.status === 409 || err.code === 'REVISION_CONFLICT')) {
        const currentRev = (err.details as { currentRevision?: unknown } | undefined)?.currentRevision;
        setMoveConflict(typeof currentRev === 'number' ? currentRev : -1);
        setMoveError(
          typeof currentRev === 'number'
            ? `页面已被其他操作更新（最新版本 r${currentRev}），本次修改未覆盖，请刷新后重试。`
            : '页面已被其他操作更新，存在版本冲突，请刷新最新版本后重试。',
        );
      } else if (err instanceof ApiError && err.status === 403) {
        setMoveError('此 Wiki 页面的来源当前不可用，无法移动分类。');
      } else if (err instanceof ApiError && err.status === 404) {
        setMoveError('未找到该 Wiki 页面，可能已被删除。');
      } else if (
        err instanceof ApiError &&
        err.code === 'WIKI_TAXONOMY_WRITE_FAILED' &&
        (err.details as { categoryCommitted?: unknown } | undefined)?.categoryCommitted === true
      ) {
        setMoveError('旧分类已提交成功，但子主题归属写入失败，请刷新页面后重试子主题设置。');
        await Promise.all([fetchMap(filters), loadPageDetail(pageDetail.page.id, true)]);
      } else {
        setMoveError(errorText(err, '移动分类失败，请稍后重试。'));
      }
    } finally {
      if (mountedRef.current) setMoving(false);
    }
  };

  const hasActiveFilters = Boolean(filters.domainId || filters.subtopic || filters.legacyCategory || filters.q.trim());
  const hasLegacyFallbackData =
    (schema?.categories?.length ?? 0) > 0 || items.length > 0 || Object.keys(categoryCounts).length > 0;

  const pageTitleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of items) map.set(item.id, item.title);
    if (snapshot) {
      for (const domain of snapshot.domains) {
        for (const page of domain.pages) map.set(page.id, page.title);
      }
      for (const cluster of snapshot.clusters) {
        for (const page of cluster.pages) map.set(page.id, page.title);
      }
    }
    return map;
  }, [items, snapshot]);

  const visibleDomains: WikiMapDomain[] = useMemo(() => {
    if (!snapshot) return [];
    if (filters.domainId) {
      return snapshot.domains.filter((domain) => domain.id === filters.domainId);
    }
    return snapshot.domains.filter((domain) => domain.pages.length > 0);
  }, [snapshot, filters.domainId]);

  const filteredPageCount = useMemo(
    () => (snapshot ? snapshot.domains.reduce((sum, domain) => sum + domain.pages.length, 0) : 0),
    [snapshot],
  );

  const selectedDomainObj = useMemo(
    () => (snapshot && filters.domainId ? (snapshot.domains.find((d) => d.id === filters.domainId) ?? null) : null),
    [snapshot, filters.domainId],
  );

  const disclaimerText = snapshot?.clusters[0]?.disclaimer ?? snapshot?.gaps[0]?.disclaimer ?? DEFAULT_DISCLAIMER;

  const renderPageCard = (page: WikiMapPage) => {
    const isFocused = focusedId === page.id;
    return (
      <article key={page.id} className={`wk06-page-card ${isFocused ? 'is-focused' : ''}`}>
        <div className="wk06-page-card-head">
          <h5 className="wk06-page-title">{page.title}</h5>
          <div className="wk06-badge-row">
            <span className="wk06-badge">{page.legacyCategoryLabel}</span>
            {page.subtopic && <span className="wk06-badge is-subtopic">{page.subtopic}</span>}
            {page.scopeHint && <span className="wk06-badge is-scope">{SCOPE_HINT_LABELS[page.scopeHint]}</span>}
            <span className="wk06-badge">{page.sourceCount} 来源</span>
          </div>
        </div>
        <div className="wk06-page-card-actions">
          <button
            type="button"
            className="secondary-button wk06-btn-compact"
            aria-pressed={isFocused}
            onClick={() => void loadPageDetail(page.id)}
          >
            查看局部关联
          </button>
          <button type="button" className="text-button wk06-btn-compact" onClick={() => onOpenWiki(page.id)}>
            打开全文 →
          </button>
        </div>
      </article>
    );
  };

  return (
    <section className="wk06-view wiki-map-view" aria-label="动态知识体系与知识地图">
      <header className="panel wk06-header">
        <div className="wk06-header-copy">
          <h2>知识地图</h2>
          <p>按 8 大业务目录与待分类浏览全部可用知识，查看正反向关联、来源覆盖与安全分类调整。</p>
        </div>

        {snapshot && (
          <div className="wk06-summary-bar" aria-label="知识地图统计">
            <span className="wk06-stat-chip">
              共 <strong>{snapshot.summary.totalWikiCount}</strong> 篇 Wiki
            </span>
            <span className="wk06-stat-chip">
              <strong>{snapshot.summary.activeDomainCount}</strong> 个有内容业务域
            </span>
            <span className="wk06-stat-chip">
              来源覆盖{' '}
              <strong>
                {snapshot.summary.coveredRawCount} / {snapshot.summary.totalRawCount}
              </strong>
            </span>
            <span className="wk06-stat-chip">
              跨页关联 <strong>{snapshot.summary.linkCount}</strong>
            </span>
            <button
              type="button"
              className={`wk06-stat-chip is-button ${snapshot.summary.unclassifiedCount > 0 ? 'is-warn' : ''}`}
              onClick={() => handleSelectDomain('unclassified')}
            >
              待分类 <strong>{snapshot.summary.unclassifiedCount}</strong>
            </button>
            <button
              type="button"
              className="wk06-stat-chip is-button"
              onClick={() => suggestionsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
            >
              缺口建议 <strong>{snapshot.summary.gapSuggestionCount}</strong>
            </button>
          </div>
        )}
      </header>

      {mapError && (
        <div className="wk06-alert" role="alert">
          <div className="wk06-alert-body">
            <strong>动态知识地图加载失败</strong>
            <span>
              {!snapshot && hasLegacyFallbackData
                ? `动态知识地图（WK06）加载失败：${mapError}。以下暂示已载入的分类摘要，点击「重试」可重新连接。`
                : mapError}
            </span>
          </div>
          <div className="wk06-alert-actions">
            <button type="button" className="secondary-button wk06-btn-compact" onClick={() => void fetchMap(filters)}>
              重试
            </button>
          </div>
        </div>
      )}

      {!snapshot && mapLoading && !mapError && (
        <div className="panel wk06-loading" role="status">
          正在加载动态知识目录与关联图谱…
        </div>
      )}

      {!snapshot && mapError && hasLegacyFallbackData && (
        <LegacyFallbackGrid
          schema={schema}
          items={items}
          categoryCounts={categoryCounts}
          onOpenWiki={onOpenWiki}
          onSelectCategory={onSelectCategory}
        />
      )}

      {snapshot && (
        <>
          <div className="wk06-layout">
            <WikiDirectoryTree
              domains={snapshot.domains}
              legacyCategories={snapshot.legacyCategories}
              selectedDomainId={filters.domainId}
              selectedSubtopic={filters.subtopic}
              selectedLegacyCategory={filters.legacyCategory}
              searchQuery={searchDraft}
              unclassifiedCount={snapshot.summary.unclassifiedCount}
              hasActiveFilters={hasActiveFilters}
              loading={mapLoading}
              onSelectDomain={handleSelectDomain}
              onSelectSubtopic={handleSelectSubtopic}
              onSelectLegacyCategory={handleSelectLegacyCategory}
              onSearchChange={setSearchDraft}
              onSearchSubmit={handleSearchSubmit}
              onResetFilters={handleResetFilters}
              onOpenLegacyInEncyclopedia={onSelectCategory}
            />

            <div className="wk06-main">
              <section className="panel wk06-panel" aria-label="目录页面列表">
                <div className="wk06-panel-head">
                  <div className="wk06-panel-title-group">
                    <h3>
                      {selectedDomainObj
                        ? filters.subtopic
                          ? `${selectedDomainObj.label} · ${filters.subtopic}`
                          : selectedDomainObj.label
                        : '全部业务目录'}
                    </h3>
                    <p>
                      {selectedDomainObj
                        ? selectedDomainObj.description
                        : '点击左侧业务域、子主题或使用旧分类兼容筛选，查看页面及其来源覆盖。'}
                    </p>
                  </div>
                  <div className="wk06-panel-actions">
                    {selectedDomainObj && selectedDomainObj.legacyCategoryIds.length > 0 && (
                      <button
                        type="button"
                        className="text-button wk06-btn-compact"
                        onClick={() =>
                          onSelectCategory(filters.legacyCategory || selectedDomainObj.legacyCategoryIds[0])
                        }
                      >
                        在百科中查看全部 →
                      </button>
                    )}
                    <button
                      type="button"
                      className="secondary-button wk06-btn-compact"
                      disabled={mapLoading}
                      onClick={() => void fetchMap(filters)}
                    >
                      {mapLoading ? '刷新中…' : '刷新地图'}
                    </button>
                  </div>
                </div>

                {snapshot.summary.totalWikiCount === 0 && !hasActiveFilters ? (
                  <div className="wk06-empty-box">
                    <h4>还没有可展示的知识页面</h4>
                    <p>导入资料并形成 Wiki 主题页后，这里会按真实业务目录、子主题与关联边自动汇总。</p>
                  </div>
                ) : filteredPageCount === 0 ? (
                  <div className="wk06-empty-box">
                    <h4>当前筛选条件下暂无匹配页面</h4>
                    <p>
                      {filters.domainId === 'unclassified'
                        ? '目前没有滞留在「待分类」的页面。'
                        : '可以调整搜索词、旧分类筛选，或回到全部目录查看。'}
                    </p>
                    {hasActiveFilters && (
                      <button type="button" className="secondary-button wk06-btn-compact" onClick={handleResetFilters}>
                        清空筛选
                      </button>
                    )}
                  </div>
                ) : (
                  visibleDomains.map((domain) => (
                    <section key={domain.id} className="wk06-domain-section" aria-label={domain.label}>
                      {!filters.domainId && (
                        <header className="wk06-domain-section-head">
                          <h4>
                            {domain.label}
                            {domain.id === 'unclassified' && <span className="wk06-unclassified-badge">未归属</span>}
                          </h4>
                          <span className="wk06-domain-section-meta">
                            {domain.count} 页 · {domain.sourceCount} 来源
                          </span>
                        </header>
                      )}
                      {domain.pages.length > 0 ? (
                        <div className="wk06-page-grid">{domain.pages.map(renderPageCard)}</div>
                      ) : (
                        <p className="wk06-empty-inline">该目录下暂无匹配页面。</p>
                      )}
                    </section>
                  ))
                )}
              </section>

              {focusedId && (
                <section className="panel wk06-panel wk06-focus-panel" aria-label="局部关联与分类调整">
                  <div className="wk06-panel-head">
                    <div className="wk06-panel-title-group">
                      <h3>{pageDetail ? `局部关联：${pageDetail.page.title}` : '局部关联'}</h3>
                      {pageDetail && (
                        <p>
                          当前归属：{pageDetail.domain.label}
                          {pageDetail.subtopic ? ` / ${pageDetail.subtopic}` : ''} · 旧分类：
                          {pageDetail.page.legacyCategoryLabel} · 版本 r{pageDetail.page.revision}
                          {pageDetail.page.scopeHint ? ` · ${SCOPE_HINT_LABELS[pageDetail.page.scopeHint]}` : ''}
                        </p>
                      )}
                    </div>
                    <div className="wk06-panel-actions">
                      {pageDetail && (
                        <button
                          type="button"
                          className="secondary-button wk06-btn-compact"
                          onClick={() => onOpenWiki(pageDetail.page.id)}
                        >
                          打开全文 →
                        </button>
                      )}
                      <button type="button" className="text-button wk06-btn-compact" onClick={closeFocusPanel}>
                        关闭
                      </button>
                    </div>
                  </div>

                  {detailLoading && (
                    <div className="wk06-loading" role="status">
                      正在读取页面正反向关联与来源…
                    </div>
                  )}

                  {detailError && (
                    <div className="wk06-alert" role="alert">
                      <div className="wk06-alert-body">
                        <strong>无法加载局部关联</strong>
                        <span>{detailError}</span>
                      </div>
                      <div className="wk06-alert-actions">
                        <button
                          type="button"
                          className="secondary-button wk06-btn-compact"
                          onClick={() => void loadPageDetail(focusedId)}
                        >
                          重试
                        </button>
                      </div>
                    </div>
                  )}

                  {moveNotice && (
                    <div className="wk06-status-bar" role="status">
                      {moveNotice}
                    </div>
                  )}

                  {pageDetail && (
                    <>
                      <div className="wk06-relations-grid">
                        <div className="wk06-relation-box">
                          <h4>
                            <span>正向链接</span>
                            <span className="wk06-relation-meta">{pageDetail.outgoingLinks.length}</span>
                          </h4>
                          {pageDetail.outgoingLinks.length === 0 ? (
                            <p className="wk06-empty-inline">暂无正向 Wiki 链接。</p>
                          ) : (
                            <ul className="wk06-relation-list">
                              {pageDetail.outgoingLinks.map((link, index) => (
                                <li key={`${link.text}-${index}`} className="wk06-relation-item">
                                  {link.status === 'found' && link.targets[0] ? (
                                    <>
                                      <button
                                        type="button"
                                        className="text-button wk06-relation-link"
                                        onClick={() => onOpenWiki(link.targets[0].id)}
                                      >
                                        {link.targets[0].title}
                                      </button>
                                      {link.text !== link.targets[0].title && (
                                        <span className="wk06-relation-meta">引用：{link.text}</span>
                                      )}
                                      <button
                                        type="button"
                                        className="wk06-focus-mini-btn"
                                        onClick={() => void loadPageDetail(link.targets[0].id)}
                                      >
                                        聚焦
                                      </button>
                                    </>
                                  ) : link.status === 'ambiguous' ? (
                                    <>
                                      <span className="wk06-badge is-ambiguous">存在同名候选</span>
                                      <span>{link.text}</span>
                                      <div className="wk06-suggestion-links">
                                        {link.targets.map((target) => (
                                          <button
                                            key={target.id}
                                            type="button"
                                            className="wk06-page-chip"
                                            onClick={() => onOpenWiki(target.id)}
                                          >
                                            {target.title}
                                          </button>
                                        ))}
                                      </div>
                                    </>
                                  ) : (
                                    <>
                                      <span className="wk06-badge is-missing">尚未建页</span>
                                      <span>{link.text}</span>
                                    </>
                                  )}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>

                        <div className="wk06-relation-box">
                          <h4>
                            <span>反向链接</span>
                            <span className="wk06-relation-meta">{pageDetail.backlinks.length}</span>
                          </h4>
                          {pageDetail.backlinks.length === 0 ? (
                            <p className="wk06-empty-inline">暂无其他可见页面引用此页。</p>
                          ) : (
                            <ul className="wk06-relation-list">
                              {pageDetail.backlinks.map((item) => (
                                <li key={`${item.id}-${item.linkText}`} className="wk06-relation-item">
                                  <button
                                    type="button"
                                    className="text-button wk06-relation-link"
                                    onClick={() => onOpenWiki(item.id)}
                                  >
                                    {item.title}
                                  </button>
                                  <span className="wk06-relation-meta">引用词：{item.linkText}</span>
                                  <button
                                    type="button"
                                    className="wk06-focus-mini-btn"
                                    onClick={() => void loadPageDetail(item.id)}
                                  >
                                    聚焦
                                  </button>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>

                        <div className="wk06-relation-box">
                          <h4>
                            <span>共同来源关联</span>
                            <span className="wk06-relation-meta">{pageDetail.sharedSourcePages.length}</span>
                          </h4>
                          {pageDetail.sharedSourcePages.length === 0 ? (
                            <p className="wk06-empty-inline">暂无共享来源的关联页面。</p>
                          ) : (
                            <ul className="wk06-relation-list">
                              {pageDetail.sharedSourcePages.map((item) => (
                                <li key={item.id} className="wk06-relation-item">
                                  <button
                                    type="button"
                                    className="text-button wk06-relation-link"
                                    onClick={() => onOpenWiki(item.id)}
                                  >
                                    {item.title}
                                  </button>
                                  <span className="wk06-badge">共 {item.sharedRawCount} 份来源</span>
                                  <button
                                    type="button"
                                    className="wk06-focus-mini-btn"
                                    onClick={() => void loadPageDetail(item.id)}
                                  >
                                    聚焦
                                  </button>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>

                        <div className="wk06-relation-box">
                          <h4>
                            <span>关联原始资料</span>
                            <span className="wk06-relation-meta">{pageDetail.sources.length}</span>
                          </h4>
                          {pageDetail.sources.length === 0 ? (
                            <p className="wk06-empty-inline">暂无已关联的可用原始资料。</p>
                          ) : (
                            <ul className="wk06-relation-list">
                              {pageDetail.sources.map((source) => (
                                <li key={source.id} className="wk06-relation-item">
                                  {onOpenRaw ? (
                                    <button
                                      type="button"
                                      className="text-button wk06-relation-link"
                                      onClick={() => onOpenRaw(source.id)}
                                    >
                                      {source.title}
                                    </button>
                                  ) : (
                                    <span>{source.title}</span>
                                  )}
                                  <span className="wk06-badge">{source.sourceType}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </div>

                      <form className="wk06-move-form" onSubmit={(event) => void handleMoveSubmit(event)}>
                        <h4>安全移动分类 / 调整子主题</h4>
                        <p className="wk06-move-note">移动分类不会改变页面 ID，原有外部引用与链接保持有效。</p>

                        {moveError && (
                          <div className={`wk06-alert ${moveConflict !== null ? 'is-warning' : ''}`} role="alert">
                            <div className="wk06-alert-body">
                              <strong>{moveConflict !== null ? '版本冲突（409）' : '保存失败'}</strong>
                              <span>{moveError}</span>
                            </div>
                            {moveConflict !== null && (
                              <div className="wk06-alert-actions">
                                <button
                                  type="button"
                                  className="secondary-button wk06-btn-compact"
                                  onClick={() =>
                                    void Promise.all([fetchMap(filters), loadPageDetail(pageDetail.page.id)])
                                  }
                                >
                                  刷新最新版本
                                </button>
                              </div>
                            )}
                          </div>
                        )}

                        <div className="wk06-move-fields">
                          <div className="wk06-field">
                            <label htmlFor="wk06-move-domain">目标业务目录</label>
                            <select
                              id="wk06-move-domain"
                              value={moveDomainId}
                              onChange={(event) => handleDomainSelectChange(event.target.value as BusinessDomainId)}
                              disabled={moving}
                            >
                              {snapshot.domains.map((domain) => (
                                <option key={domain.id} value={domain.id}>
                                  {domain.label}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="wk06-field">
                            <label htmlFor="wk06-move-category">精确旧分类（可选）</label>
                            <select
                              id="wk06-move-category"
                              value={moveCategory}
                              onChange={(event) => handleCategorySelectChange(event.target.value)}
                              disabled={moving}
                            >
                              <option value="">跟随所选业务域默认/保持</option>
                              {snapshot.legacyCategories.map((cat) => (
                                <option key={cat.id} value={cat.id}>
                                  {cat.label}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="wk06-field">
                            <label htmlFor="wk06-move-subtopic">子主题归属</label>
                            <div className="wk06-subtopic-input-row">
                              <input
                                id="wk06-move-subtopic"
                                type="text"
                                value={moveSubtopic}
                                maxLength={SUBTOPIC_MAX_LENGTH}
                                placeholder="留空恢复动态归属"
                                disabled={moving}
                                onChange={(event) => {
                                  setMoveSubtopic(event.target.value);
                                  setSubtopicCleared(false);
                                }}
                              />
                              <button
                                type="button"
                                className="secondary-button wk06-btn-compact"
                                disabled={moving}
                                onClick={handleClearSubtopic}
                              >
                                清空子主题
                              </button>
                            </div>
                          </div>
                        </div>

                        <div className="wk06-move-actions">
                          <button
                            type="submit"
                            className="primary-button wk06-btn-compact"
                            disabled={moving || !movePayload}
                          >
                            {moving ? '保存中…' : '保存分类与子主题'}
                          </button>
                          <span className="wk06-move-hint">
                            {subtopicCleared
                              ? '保存后将清除固定子主题并恢复动态归属。'
                              : movePayload
                                ? `将基于版本 r${pageDetail.page.revision} 提交更新。`
                                : '调整业务域、旧分类或子主题后再保存。'}
                          </span>
                        </div>
                      </form>
                    </>
                  )}
                </section>
              )}
            </div>
          </div>

          <section
            ref={suggestionsRef}
            className="panel wk06-panel wk06-suggestions-panel"
            aria-label="专题聚合与知识缺口（建议）"
          >
            <div className="wk06-panel-head">
              <div className="wk06-panel-title-group">
                <h3>
                  专题聚合与知识缺口（建议） <span className="wk06-badge is-suggestion">建议 · 非正式业务事实</span>
                </h3>
              </div>
            </div>

            <div className="wk06-disclaimer" role="note">
              <span className="wk06-badge is-suggestion">建议</span>
              <span>{disclaimerText}</span>
            </div>

            <div className="wk06-suggestions-grid">
              <div className="wk06-suggestion-group">
                <h4>
                  <span>可聚合专题候选</span>
                  <span className="wk06-relation-meta">{snapshot.clusters.length}</span>
                </h4>
                {snapshot.clusters.length === 0 ? (
                  <p className="wk06-empty-inline">当前暂无可聚合的多页专题簇。</p>
                ) : (
                  snapshot.clusters.map((cluster) => (
                    <article key={cluster.clusterId} className="wk06-suggestion-card">
                      <div className="wk06-suggestion-card-head">
                        <strong>{cluster.label}</strong>
                        <div className="wk06-badge-row">
                          <span className="wk06-badge is-suggestion">
                            {cluster.kind === 'merge_suggestion' ? '建议 · 合并核对' : '建议 · 专题聚合'}
                          </span>
                          <span className="wk06-badge">{cluster.sourceCount} 来源</span>
                        </div>
                      </div>
                      <p className="wk06-suggestion-reason">{cluster.reason}</p>
                      <div className="wk06-suggestion-links">
                        {cluster.pages.map((page) => (
                          <button
                            key={page.id}
                            type="button"
                            className="wk06-page-chip"
                            onClick={() => onOpenWiki(page.id)}
                          >
                            {page.title}
                          </button>
                        ))}
                      </div>
                    </article>
                  ))
                )}
              </div>

              <div className="wk06-suggestion-group">
                <h4>
                  <span>知识缺口提示</span>
                  <span className="wk06-relation-meta">{snapshot.gaps.length}</span>
                </h4>
                {snapshot.gaps.length === 0 ? (
                  <p className="wk06-empty-inline">当前暂无明显的知识缺口建议。</p>
                ) : (
                  snapshot.gaps.map((gap) => (
                    <article key={gap.gapId} className="wk06-suggestion-card">
                      <div className="wk06-suggestion-card-head">
                        <strong>{gap.title}</strong>
                        <div className="wk06-badge-row">
                          <span className="wk06-badge is-suggestion">{gap.label}</span>
                          <span className="wk06-badge">{GAP_TYPE_LABELS[gap.type]}</span>
                        </div>
                      </div>
                      <p className="wk06-suggestion-reason">{gap.reason}</p>
                      <div className="wk06-suggestion-links">
                        {gap.type === 'unclassified_pages' && (
                          <button
                            type="button"
                            className="wk06-page-chip"
                            onClick={() => handleSelectDomain('unclassified')}
                          >
                            筛选待分类 →
                          </button>
                        )}
                        {gap.type === 'empty_domain' && gap.domainId && (
                          <button
                            type="button"
                            className="wk06-page-chip"
                            onClick={() => handleSelectDomain(gap.domainId!)}
                          >
                            查看目录 →
                          </button>
                        )}
                        {gap.pageIds.slice(0, 4).map((pageId) => (
                          <button
                            key={pageId}
                            type="button"
                            className="wk06-page-chip"
                            onClick={() => onOpenWiki(pageId)}
                          >
                            {pageTitleById.get(pageId) ?? '查看相关页'}
                          </button>
                        ))}
                        {onOpenRaw &&
                          gap.sourceRawIds.slice(0, 2).map((rawId) => (
                            <button
                              key={rawId}
                              type="button"
                              className="wk06-page-chip"
                              onClick={() => onOpenRaw(rawId)}
                            >
                              查看原始资料 →
                            </button>
                          ))}
                      </div>
                    </article>
                  ))
                )}
              </div>
            </div>
          </section>
        </>
      )}
    </section>
  );
}
