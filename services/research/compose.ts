import { normalizedTitle } from '../news/normalize.ts';
import { signals, windowDates, type GroupedEvent } from './catalog.ts';
import { fingerprint, type ResearchSnapshot } from './record.ts';
import {
  researchThemes,
  type ResearchCitation,
  type ResearchComparison,
  type ResearchIssue,
  type ResearchPreview,
  type ResearchPreviewRequest,
} from './types.ts';

const metric =
  /\d+(?:[.,]\d+)?\s*(?:[%％]|个百分点|万人|个?门店|亿|万|秒|分钟|小时|天|条|元|倍|家|笔|款|\b(?:bps|hours?|days?|seconds?|minutes?|million|billion)\b)/iu;
const scope =
  /样本|口径|覆盖|^面向|试点|试用范围|地区|样本库|上线范围|可见范围|权限范围|基线|验证集|仅限|\b(?:pilot|sample|coverage|baseline|dataset|cohort|users? in)\b/iu;
const measure =
  /缺货率|准确率|耗时|用时|延迟|每(?:家|次|单|人)|增长|降低|降[至为]|同比|环比|latency|accuracy|elapsed|decreas|increas|per (?:person|order|shop)/iu;
const finding =
  /上线|推出|采用|支持|对照|发现|结果|结论|允许|降[低至]|增长|下降|延迟|阅读|核对|试点|访谈|放弃|回退|\b(?:released|supports?|allows?|found|reduc(?:e[ds]?|tion)|improv(?:e[ds]?|ement)|trial|pilot|observed|increas(?:es?|ed)|tested|measure[ds]?)\b/iu;
const notReported = /(?:尚未|未)公布|未披露|未报告|\b(?:not reported|not disclosed)\b/iu;

function excerptLines(citation: ResearchCitation): string[] {
  const lines = citation.excerpt
    .replace(/\r/gu, '')
    .split(/[。！？；\n]+|(?<=[.!?;])\s+(?=[A-Z\p{Script=Han}])/u)
    .map((line) => line.trim())
    .filter((line) => line.length >= 6);
  return lines.length ? lines : [citation.excerpt];
}

function quote(line: string): string {
  const chars = Array.from(line.replace(/\s+/gu, ' '));
  return `“${chars.slice(0, 180).join('')}${chars.length > 180 ? '…' : ''}”`;
}

function compare(event: GroupedEvent): ResearchComparison {
  const citations = event.citations.map(
    ({ ref, title, sourceName, url, publishedAt, excerpt, evidenceKind, independent }) => ({
      ref,
      title,
      sourceName,
      url,
      publishedAt,
      excerpt,
      evidenceKind,
      independent,
    }),
  );
  const independent = citations.filter((entry) => entry.independent);
  const used = independent.length ? independent : citations.slice(0, 1);
  const excerpts = used.map((entry) => ({ entry, lines: excerptLines(entry) }));
  const signalsInExcerpts = signals
    .flatMap((signal) => {
      const matches = excerpts.flatMap(({ entry, lines }) => {
        const line = lines.find((candidate) => signal.match.test(candidate));
        return line ? [{ entry, line }] : [];
      });
      return matches.length ? [{ signal, matches }] : [];
    })
    .sort(
      (a, b) =>
        Number(Boolean(a.signal.general)) - Number(Boolean(b.signal.general)) || b.matches.length - a.matches.length,
    );
  const common: string[] = [],
    differences: string[] = [],
    limits: string[] = [],
    questions: string[] = [],
    actions: string[] = [];
  const scopeQuotes: string[] = [];

  if (independent.length < 2) {
    limits.push(
      independent.length
        ? '只有一条可视为独立的出处，关键结论仍为单源待核。'
        : '可用摘录均标明转载或援引，未找到可单独核实的原始出处。',
    );
  } else {
    const shared = signalsInExcerpts.filter(({ matches }) => matches.length > 1);
    const specific = shared.filter(({ signal }) => !signal.general);
    for (const { signal, matches } of (specific.length ? specific : shared).slice(0, 3)) {
      const examples = matches.slice(0, 2).map(({ entry, line }) => `${entry.sourceName}摘录写到${quote(line)}`);
      common.push(`两条出处都涉及${signal.label}。${examples.join('，')}。`);
    }
    const normalizedLines = excerpts.map(({ lines }) => new Map(lines.map((line) => [normalizedTitle(line), line])));
    const sameClaims = [...normalizedLines[0]].filter(
      ([key, line]) =>
        key.length >= 10 &&
        (metric.test(line) || finding.test(line)) &&
        normalizedLines.slice(1).some((lines) => lines.has(key)),
    );
    for (const [key, line] of sameClaims.slice(0, 2)) {
      const sources = excerpts
        .filter((_, index) => normalizedLines[index].has(key))
        .map(({ entry }) => entry.sourceName);
      common.push(`${sources.join('、')}的摘录均写到${quote(line)}。这可能出自同一底层材料。`);
    }
    if (!common.length) differences.push('现有摘录没有足够重叠的观察对象，不能用相近标题互证。');
  }

  const detailKeys = new Set<string>();
  for (const { entry, lines } of excerpts) {
    const claim =
      lines.find((line) => metric.test(line) && measure.test(line)) ??
      lines.find((line) => metric.test(line) && !scope.test(line)) ??
      lines.find((line) => finding.test(line)) ??
      lines[0];
    const key = normalizedTitle(claim);
    if (!detailKeys.has(key))
      differences.push(
        `${entry.sourceName}的${entry.evidenceKind === 'source_summary' ? '来源摘要' : '正文摘录'}写到${quote(claim)}。`,
      );
    detailKeys.add(key);
    const boundary = lines.find((line) => scope.test(line));
    if (boundary) scopeQuotes.push(`${entry.sourceName}注明${quote(boundary)}。`);
  }
  if (independent.length >= 2 && detailKeys.size > 1) {
    const numbers = excerpts.filter(({ lines }) => lines.some((line) => metric.test(line)));
    if (numbers.length === 1)
      differences.push(`只有${numbers[0].entry.sourceName}的摘录提供可提取的数字，无法做横向数值核对。`);
    if (numbers.length > 1)
      differences.push('摘录中的数字先按各条来源分别保留。指标、样本和统计期需要对齐后才能判断差异。');
  }
  limits.push(...scopeQuotes, '本稿只依据资讯缓存中的摘录或来源摘要。');
  if (!scopeQuotes.length) limits.push('摘录未明确可对齐的样本或覆盖范围，适用边界待核。');
  if (citations.some((entry) => entry.publishedAt === null)) limits.push('部分出处缺少发布日期。');
  if (citations.length > independent.length) limits.push('附列的转载、同一发布方或同文条目未计入独立出处。');

  const relevant = signalsInExcerpts.map(({ signal }) => signal);
  const unavailable = excerpts.flatMap(({ entry, lines }) => {
    const line = lines.find((candidate) => notReported.test(candidate));
    return line ? [{ entry, line }] : [];
  });
  for (const { entry, line } of unavailable.slice(0, 2)) {
    questions.push(`${entry.sourceName}写到${quote(line)}。是否已有可核对的试用记录？`);
  }
  const numericClaim = excerpts.flatMap(({ lines }) => lines).find((line) => metric.test(line));
  if (numericClaim) {
    questions.push(`在${quote(numericClaim)}中，分母、比较基线与统计期分别是什么？`);
    actions.push(
      `打开${excerpts.find(({ lines }) => lines.includes(numericClaim))!.entry.sourceName}的原文，定位该数字的表格或方法说明，并记录指标、时期与样本。`,
    );
  } else {
    questions.push(`目前哪些公开证据可以复现“${relevant[0]?.label ?? event.title}”所述的实际使用结果？`);
    actions.push('先定位原始发布页的测试记录或可复现步骤，逐条标记观察与推断。');
  }
  actions.push(...relevant.slice(0, 2).map((signal) => `${signal.label}：${signal.action}`));
  return {
    event: { id: event.id, title: event.title, date: event.date },
    common,
    differences,
    limits,
    questions,
    actions,
    citations,
  };
}

export function researchTitle(request: ResearchPreviewRequest, firstTitle: string, count: number): string {
  return request.kind === 'weekly'
    ? `${windowDates(request.date).at(-1)} 至 ${request.date} 行业周报`
    : count === 1
      ? firstTitle
      : `${firstTitle}等 ${count} 项资讯对照`;
}

export function prepareResearch(request: ResearchPreviewRequest, events: GroupedEvent[], issues: ResearchIssue[] = []) {
  const snapshot: ResearchSnapshot = {
    request,
    groups: events.map((event) => ({
      id: event.id,
      sources: event.evidence.map(({ citation, fingerprint }) => ({ ref: citation.ref, fingerprint })),
    })),
  };
  const startDate = windowDates(request.date).at(-1)!;
  const title = researchTitle(request, events[0].title, events.length);
  const comparisons = events.map(compare);
  const themes = Object.entries(researchThemes).flatMap(([key, label]) => {
    const matches = events.filter((event) => event.themes.some((theme) => theme === key));
    return matches.length ? [`${label}：${matches.map((event) => event.title).join('；')}。`] : [];
  });
  const preview: ResearchPreview = {
    request,
    title,
    startDate,
    proof: fingerprint(snapshot),
    comparisons,
    issues,
    ...(request.kind === 'weekly'
      ? {
          overview: [
            `本期合并了 ${events.length} 项公开事件，其中 ${events.filter((event) => event.independentSources > 1).length} 项有多个初步独立出处。`,
            ...themes,
          ],
        }
      : events.length > 1
        ? {
            overview: [
              ...themes,
              ...signals
                .flatMap((signal) => {
                  const matches = events.filter((event) =>
                    event.citations.some(({ excerpt }) => signal.match.test(excerpt)),
                  );
                  return matches.length > 1
                    ? [
                        `${matches.map(({ title }) => `《${title}》`).join('、')}的摘录都涉及${signal.label}，可用同一问题对照各方做法。${signal.action}`,
                      ]
                    : [];
                })
                .slice(0, 3),
              '逐项保留各出处的对象和口径。相近的做法或主题需要各自的成效证据。',
            ],
          }
        : {}),
  };
  return { preview, snapshot };
}

function markdownText(value: string): string {
  return value
    .replace(/\s+/gu, ' ')
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/[\\[\]*_`!~]/gu, (char) => `\\${char}`);
}

export function researchMarkdown(preview: ResearchPreview): string {
  const lines = [`# ${markdownText(preview.title)}`];
  for (const item of preview.overview ?? []) lines.push('', markdownText(item));
  for (const entry of preview.comparisons) {
    lines.push('', `## ${markdownText(entry.event.title)}`);
    for (const [heading, rows] of [
      ['摘录共同点', entry.common],
      ['来源对照', entry.differences],
      ['证据范围和限制', entry.limits],
      ['待核问题', entry.questions],
      ['可验证的下一步', entry.actions],
    ] as const) {
      if (rows.length) lines.push('', `### ${heading}`, '', ...rows.map((row) => `- ${markdownText(row)}`));
    }
    lines.push('', '### 原始资讯', '');
    for (const citation of entry.citations) {
      const label = citation.evidenceKind === 'article_excerpt' ? '来源正文摘录' : '来源摘要';
      const independence = citation.independent ? '初步独立出处' : '未计为独立出处';
      lines.push(
        `- [${markdownText(citation.title)}](<${citation.url}>) · ${markdownText(citation.sourceName)} · ${markdownText(citation.publishedAt ?? '发布日期未注明')} · ${label} · ${independence}`,
        `  > ${markdownText(citation.excerpt)}`,
      );
    }
  }
  if (preview.issues.length)
    lines.push(
      '',
      '### 资讯可用性',
      '',
      ...preview.issues.map(
        (issue) =>
          `- ${issue.date} ${issue.sourceName ? markdownText(issue.sourceName) + ' ' : ''}${issue.status === 'partial' ? '部分读取失败' : issue.status === 'interrupted' ? '未完成' : '读取失败'}。`,
      ),
    );
  return `${lines.join('\n')}\n`;
}
