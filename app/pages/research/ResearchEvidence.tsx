import type { ReactNode } from 'react';
import type { ResearchCitation, ResearchIssue, ResearchPreview } from '../../../services/research/types';

const issueLabels = { failed: '读取失败', partial: '读取不完整', interrupted: '准备中断' };

export function sourceCountLabel(count: number) {
  if (count === 0) return '来源独立性待核';
  return count === 1 ? '单源待核' : `${count} 个可能独立的来源`;
}

export function ResearchIssues({ issues }: { issues: ResearchIssue[] }) {
  if (issues.length === 0) return null;
  return (
    <details className="p4-source-issues">
      <summary>部分来源未能完整读取（{issues.length}）</summary>
      <ul>
        {issues.map(({ date, section, sourceName, status }, index) => (
          <li key={`${date}-${section}-${sourceName}-${index}`}>
            {date} · {sourceName || (section === 'ai' ? 'AI 前沿' : section === 'fmcg' ? '快消研报与洞察' : '资讯缓存')}{' '}
            · {issueLabels[status]}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function ResearchCitations({
  items,
  actions,
}: {
  items: ResearchCitation[];
  actions?: (item: ResearchCitation) => ReactNode;
}) {
  return (
    <ul className="p4-items p4-citations">
      {items.map((item) => {
        const { ref, url, title, sourceName, publishedAt, excerpt, evidenceKind, analysis, independent } = item;
        const link = URL.canParse(url) ? new URL(url) : null;
        const safe = link && ['https:', 'http:'].includes(link.protocol) && !link.username && !link.password;
        return (
          <li key={`${ref.date}:${ref.section}:${ref.id}`}>
            <p>
              <strong>{title}</strong>
            </p>
            <p className="p4-muted">
              {sourceName || '来源名称未标注'} ·{' '}
              {publishedAt ? <time dateTime={publishedAt}>{publishedAt.slice(0, 10)}</time> : '发布日期未标注'}
              {' · '}
              {independent ? '可能独立的来源' : '重复或独立性未证实'}
            </p>
            <p className="p4-evidence">
              {evidenceKind === 'article_excerpt' ? '原文摘录' : '来源摘要'} · {excerpt || '库内没有可对照的摘录。'}
            </p>
            {safe && (
              <a href={link.href} target="_blank" rel="noopener noreferrer">
                打开原文
              </a>
            )}
            {analysis && (
              <details>
                <summary>既有模型解读</summary>
                <p>{analysis.fact}</p>
                <p>{analysis.whyItMatters}</p>
                <p>{analysis.possibleImpact}</p>
              </details>
            )}
            {actions?.(item)}
          </li>
        );
      })}
    </ul>
  );
}

export function ResearchComparisons({
  preview,
  citationActions,
}: {
  preview: ResearchPreview;
  citationActions?: (item: ResearchCitation) => ReactNode;
}) {
  return (
    <>
      <p className="p4-note">
        {preview.startDate} 至 {preview.request.date} · 依据本机现有的来源摘录或摘要进行对照。
      </p>
      <ResearchIssues issues={preview.issues} />
      {Boolean(preview.overview?.length) && (
        <ul className="p4-overview">
          {preview.overview?.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      )}
      {preview.comparisons.length === 0 && <p>本期没有可用于研究的公开报道。</p>}
      {preview.comparisons.map(({ event, citations, common, differences, limits, questions, actions }) => (
        <article key={event.id} className="p4-section p4-comparison">
          {(preview.comparisons.length > 1 || event.title !== preview.title) && <h4>{event.title}</h4>}
          <p className="p4-muted">{sourceCountLabel(citations.filter(({ independent }) => independent).length)}</p>
          {(
            [
              ['共同点', common],
              ['差异与可比性', differences],
              ['适用边界', limits],
              ['待证问题', questions],
              ['可验证动作', actions],
            ] as const
          ).map(
            ([label, lines]) =>
              lines.length > 0 && (
                <section key={label} className="p4-findings">
                  <h5>{label}</h5>
                  <ul>
                    {lines.map((line, index) => (
                      <li key={index}>{line}</li>
                    ))}
                  </ul>
                </section>
              ),
          )}
          <details open={Boolean(citationActions) || undefined}>
            <summary>查看原始资讯（{citations.length}）</summary>
            <ResearchCitations items={citations} actions={citationActions} />
          </details>
        </article>
      ))}
    </>
  );
}
