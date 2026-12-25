import type { WikiSchema, WikiSummary } from '../../api';

export type WikiMapViewProps = {
  schema: WikiSchema | null;
  items: WikiSummary[];
  categoryCounts: Record<string, number>;
  onOpenWiki: (id: string) => void;
  onSelectCategory: (id: string) => void;
};

const MAX_PREVIEW_PAGES = 5;

export function WikiMapView({ schema, items, categoryCounts, onOpenWiki, onSelectCategory }: WikiMapViewProps) {
  const schemaCategories = schema?.categories ?? [];
  const knownIds = new Set(schemaCategories.map((c) => c.id));
  const extraCategories = Object.keys(categoryCounts)
    .filter((id) => !knownIds.has(id))
    .map((id) => ({ id, label: id }));
  const categories = [...schemaCategories, ...extraCategories];

  const totalCount =
    Object.keys(categoryCounts).length > 0
      ? Object.values(categoryCounts).reduce((sum, count) => sum + count, 0)
      : items.length;
  const activeCategoryCount = categories.filter(({ id }) => (categoryCounts[id] ?? 0) > 0).length;

  return (
    <section className="wiki-map-view" aria-label="按主题浏览知识地图">
      <div className="panel wiki-map-header">
        <div>
          <h2>知识地图</h2>
          <p>按业务分类汇总现有 Wiki 摘要与真实篇数，点击即可直达对应页面或按分类筛选百科。</p>
        </div>
        <div className="wiki-map-summary" aria-label="知识地图统计">
          <span>
            共 <strong>{totalCount}</strong> 篇 Wiki
          </span>
          <span aria-hidden="true">·</span>
          <span>
            <strong>{activeCategoryCount}</strong> 个有内容主题
          </span>
        </div>
      </div>

      {totalCount === 0 && categories.length === 0 ? (
        <div className="panel wiki-map-empty">
          <h3>还没有可展示的知识主题</h3>
          <p>导入资料并形成 Wiki 主题页后，这里会按真实分类与篇数自动生成主题卡片。</p>
        </div>
      ) : (
        <>
          {totalCount === 0 && (
            <p className="panel wiki-map-empty-hint" role="status">
              当前暂无已发布的 Wiki 页面。导入资料并维护后，各主题卡片将显示真实篇数与直达链接。
            </p>
          )}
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
                    <button
                      type="button"
                      className="text-button wiki-map-all-link"
                      onClick={() => onSelectCategory(id)}
                    >
                      在百科中查看全部 →
                    </button>
                  </footer>
                </article>
              );
            })}
          </div>
        </>
      )}

      <aside className="panel wiki-map-future-slot" aria-label="WK06 动态目录与关联图谱预留槽位">
        <strong>后续规划预留（WK06）</strong>
        <p>动态目录、跨主题关联图谱与知识缺口分析将基于此入口增量扩展，当前仅展示真实分类统计与摘要直达。</p>
      </aside>
    </section>
  );
}
