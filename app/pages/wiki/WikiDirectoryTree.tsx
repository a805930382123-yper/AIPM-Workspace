import { useState } from 'react';
import type { BusinessDomainId, WikiMapDomain, WikiMapLegacyCategory } from '../../api/wiki-map';

export type WikiDirectoryTreeProps = {
  domains: WikiMapDomain[];
  legacyCategories: WikiMapLegacyCategory[];
  selectedDomainId: BusinessDomainId | null;
  selectedSubtopic: string | null;
  selectedLegacyCategory: string;
  searchQuery: string;
  unclassifiedCount: number;
  hasActiveFilters: boolean;
  loading?: boolean;
  onSelectDomain: (domainId: BusinessDomainId | null) => void;
  onSelectSubtopic: (domainId: BusinessDomainId, subtopic: string) => void;
  onSelectLegacyCategory: (categoryId: string) => void;
  onSearchChange: (q: string) => void;
  onSearchSubmit: () => void;
  onResetFilters: () => void;
  onOpenLegacyInEncyclopedia: (categoryId: string) => void;
};

export function WikiDirectoryTree({
  domains,
  legacyCategories,
  selectedDomainId,
  selectedSubtopic,
  selectedLegacyCategory,
  searchQuery,
  unclassifiedCount,
  hasActiveFilters,
  loading = false,
  onSelectDomain,
  onSelectSubtopic,
  onSelectLegacyCategory,
  onSearchChange,
  onSearchSubmit,
  onResetFilters,
  onOpenLegacyInEncyclopedia,
}: WikiDirectoryTreeProps) {
  const [collapsedDomains, setCollapsedDomains] = useState<Record<string, boolean>>({});
  const knownLegacyIds = new Set(legacyCategories.map((item) => item.id));
  const hasUnknownSelectedLegacy =
    Boolean(selectedLegacyCategory) && !knownLegacyIds.has(selectedLegacyCategory as never);

  const toggleExpanded = (domainId: BusinessDomainId) => {
    setCollapsedDomains((prev) => ({ ...prev, [domainId]: !prev[domainId] }));
  };

  return (
    <aside className="panel wk06-tree-panel" aria-label="业务目录树">
      <div className="wk06-tree-head">
        <h3>业务目录</h3>
        {hasActiveFilters && (
          <button type="button" className="text-button wk06-reset-btn" onClick={onResetFilters}>
            清空筛选
          </button>
        )}
      </div>

      <form
        className="wk06-search-form"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          onSearchSubmit();
        }}
      >
        <div className="wk06-search-box">
          <input
            type="search"
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="搜索标题、标签、子主题…"
            aria-label="搜索目录或主题"
          />
          {searchQuery && (
            <button
              type="button"
              className="wk06-search-clear"
              aria-label="清空搜索词"
              onClick={() => onSearchChange('')}
            >
              ×
            </button>
          )}
        </div>
      </form>

      <div className="wk06-legacy-filter">
        <label htmlFor="wk06-legacy-category-select">旧分类兼容筛选</label>
        <select
          id="wk06-legacy-category-select"
          value={selectedLegacyCategory}
          onChange={(event) => onSelectLegacyCategory(event.target.value)}
          disabled={loading && legacyCategories.length === 0}
        >
          <option value="">全部旧分类（{legacyCategories.length} 类）</option>
          {legacyCategories.map((cat) => (
            <option key={cat.id} value={cat.id}>
              {cat.label}（{cat.count}）
            </option>
          ))}
          {hasUnknownSelectedLegacy && (
            <option value={selectedLegacyCategory}>{selectedLegacyCategory}（自定义旧值）</option>
          )}
        </select>
        {selectedLegacyCategory && (
          <button
            type="button"
            className="text-button wk06-legacy-open-link"
            onClick={() => onOpenLegacyInEncyclopedia(selectedLegacyCategory)}
          >
            在百科中按旧分类查看全部 →
          </button>
        )}
      </div>

      <div className="wk06-quick-filters" aria-label="快捷目录筛选">
        <button
          type="button"
          className={`wk06-quick-chip ${selectedDomainId === null && !selectedSubtopic ? 'is-active' : ''}`}
          aria-pressed={selectedDomainId === null && !selectedSubtopic}
          onClick={() => onSelectDomain(null)}
        >
          全部目录
        </button>
        <button
          type="button"
          className={`wk06-quick-chip ${unclassifiedCount > 0 ? 'is-warn' : ''} ${
            selectedDomainId === 'unclassified' && !selectedSubtopic ? 'is-active' : ''
          }`}
          aria-pressed={selectedDomainId === 'unclassified' && !selectedSubtopic}
          onClick={() => onSelectDomain('unclassified')}
        >
          查看待分类
          <span className="wk06-chip-count">{unclassifiedCount}</span>
        </button>
      </div>

      <nav className="wk06-domain-list" aria-label="业务域与子主题">
        {domains.map((domain) => {
          const isUnclassified = domain.id === 'unclassified';
          const isDomainSelected = selectedDomainId === domain.id && !selectedSubtopic;
          const hasSubtopics = domain.subtopics.length > 0;
          const defaultExpanded = hasSubtopics && (domain.count > 0 || selectedDomainId === domain.id);
          const isExpanded = collapsedDomains[domain.id] === undefined ? defaultExpanded : !collapsedDomains[domain.id];

          return (
            <div
              key={domain.id}
              className={`wk06-domain-item ${isUnclassified ? 'is-unclassified' : ''} ${
                selectedDomainId === domain.id ? 'is-selected-branch' : ''
              }`}
            >
              <div className="wk06-domain-row">
                {hasSubtopics ? (
                  <button
                    type="button"
                    className="wk06-expand-btn"
                    aria-label={`${isExpanded ? '收起' : '展开'}${domain.label}子主题`}
                    aria-expanded={isExpanded}
                    onClick={() => toggleExpanded(domain.id)}
                  >
                    {isExpanded ? '▾' : '▸'}
                  </button>
                ) : (
                  <span className="wk06-expand-spacer" aria-hidden="true" />
                )}
                <button
                  type="button"
                  className={`wk06-domain-btn ${isDomainSelected ? 'is-active' : ''}`}
                  aria-current={isDomainSelected ? 'true' : undefined}
                  onClick={() => onSelectDomain(domain.id)}
                >
                  <span className="wk06-domain-title">
                    <span className="wk06-domain-name">{domain.label}</span>
                    {isUnclassified && <span className="wk06-unclassified-badge">未归属</span>}
                  </span>
                  <span className="wk06-domain-counts">
                    <span className="wk06-count-pill">{domain.count} 页</span>
                    <span className="wk06-source-mini">{domain.sourceCount} 源</span>
                  </span>
                </button>
              </div>

              {hasSubtopics && isExpanded && (
                <ul className="wk06-subtopic-list" aria-label={`${domain.label}子主题`}>
                  {domain.subtopics.map((subtopic) => {
                    const isSubSelected = selectedDomainId === domain.id && selectedSubtopic === subtopic.label;
                    return (
                      <li key={subtopic.label}>
                        <button
                          type="button"
                          className={`wk06-subtopic-btn ${isSubSelected ? 'is-active' : ''}`}
                          aria-current={isSubSelected ? 'true' : undefined}
                          onClick={() => onSelectSubtopic(domain.id, subtopic.label)}
                        >
                          <span className="wk06-subtopic-name">{subtopic.label}</span>
                          <span className="wk06-subtopic-meta">
                            {subtopic.count} 页 · {subtopic.sourceCount} 源
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </nav>
    </aside>
  );
}
