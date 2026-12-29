import { fromMarkdown } from 'mdast-util-from-markdown';
import type { Heading, Paragraph, PhrasingContent, RootContent, TableCell } from 'mdast';
import { businessModes } from '../workspaces/business.ts';
import { renderCopy } from './markdown.ts';

const businessTypes = Object.values(businessModes);
const localNotice = '依据本次提供的文字和本地业务规则生成，未调用模型。数据和判断待人工核实。';
const modelNotice = '根据本轮材料形成。推断、待核对项和拟议行动须由人复核，实际状态以独立核验为准。';
const collaborationNotice = /^草稿 · (?:本机规则|模型)整理 · 视角：[^\n]+。拟议动作待确认。$/u;
const materialEvidence = /^【资料 [1-9]\d*(?: · [^】]+)?】/u;
const inputEvidence = /^【(?:本轮输入|本轮评审选段)】/u;

function inlineText(children: PhrasingContent[]): string {
  return children.map((node) => renderCopy(node).text).join('');
}

function paragraphText(node: RootContent | undefined): string {
  return node?.type === 'paragraph' ? inlineText(node.children) : '';
}

export function isTemplateNotice(node: RootContent): boolean {
  if (node.type === 'blockquote' && node.children.length === 1) {
    const quote = paragraphText(node.children[0]);
    return quote === modelNotice || collaborationNotice.test(quote);
  }
  return paragraphText(node) === localNotice;
}

function sections(
  nodes: RootContent[],
  isBoundary: (heading: Heading) => boolean,
  project: (heading: Heading | undefined, body: RootContent[]) => RootContent[],
): RootContent[] {
  const result: RootContent[] = [];
  let heading: Heading | undefined;
  let body: RootContent[] = [];
  for (const node of nodes) {
    if (node.type === 'heading' && isBoundary(node)) {
      result.push(...project(heading, body));
      heading = node;
      body = [];
    } else body.push(node);
  }
  result.push(...project(heading, body));
  return result;
}

function headingText(heading?: Heading): string {
  return heading ? inlineText(heading.children) : '';
}

function afterExcerpt(node: RootContent | undefined, lines: string[]): RootContent[] | undefined {
  if (!node?.position) return undefined;
  const raw = lines.slice(node.position.start.line - 1, node.position.end.line);
  if (node.type === 'blockquote') {
    // CommonMark can include unmarked continuation lines in the quote AST.
    return fromMarkdown(raw.filter((line) => !/^ {0,3}>/u.test(line)).join('\n')).children;
  }
  if (node.type === 'code' && node.lang === 'text') {
    const opening = /^ {0,3}(`{3,}|~{3,})text[ \t]*$/u.exec(raw[0])?.[1];
    const closing = raw.at(-1)?.trim();
    if (opening && closing && closing.length >= opening.length && [...closing].every((char) => char === opening[0])) {
      return [];
    }
  }
  return undefined;
}

function quoteText(node: RootContent): string {
  if (node.type === 'code' && node.lang === 'text') return node.value;
  return node.type === 'blockquote' ? paragraphText(node.children[0]) : '';
}

function withoutQuotePairs(nodes: RootContent[], labels: RegExp, lines: string[]): RootContent[] {
  const kept: RootContent[] = [];
  for (let index = 0; index < nodes.length; index += 1) {
    const remainder = labels.test(paragraphText(nodes[index])) ? afterExcerpt(nodes[index + 1], lines) : undefined;
    if (remainder) {
      index += 1;
      kept.push(...remainder);
    } else kept.push(nodes[index]);
  }
  return kept;
}

const knownDraftSections = new Set([
  '输入摘录',
  '资料摘录',
  '待确认',
  ...businessTypes.flatMap(({ sections }) => sections),
]);
const recapHeading = /^讨论小结(?:（模型整理）)?$/u;
const localExcerptLabel =
  /^(?:本次提供的文字（(?:开头摘录，)?未核实）|记录里标作原话的摘录（待核）|记录里的流程或影响摘录（待核）|记录里的原判断摘录|记录里标作依据的摘录（待核）)$/u;

export function draftContent(nodes: RootContent[], markdown: string): RootContent[] {
  const lines = markdown.split(/\r\n?|\n/u);
  return sections(
    nodes,
    (heading) => {
      const title = headingText(heading);
      return (
        (heading.depth <= 2 && !knownDraftSections.has(title)) ||
        recapHeading.test(title) ||
        businessTypes.some(
          ({ label }) => title === `${label} · 本机建议（未验证）` || title === `${label} · 业务建议草稿`,
        )
      );
    },
    (heading, body) => {
      if (!heading) return body;
      const title = headingText(heading);
      const local = businessTypes.find(({ label }) => title === `${label} · 本机建议（未验证）`);
      const model = businessTypes.some(({ label }) => title === `${label} · 业务建议草稿`);
      const recap = recapHeading.test(title);
      if (!local && !model && !recap) return [heading, ...body];

      return [
        heading,
        ...sections(
          body,
          () => true,
          (subheading, contents) => {
            const subTitle = headingText(subheading);
            if (model && subTitle === '输入摘录') {
              const remaining = contents.flatMap((node) => {
                const quote = quoteText(node);
                if (paragraphText(node) === '当前材料无已核对的引句。') return [];
                return inputEvidence.test(quote) || materialEvidence.test(quote)
                  ? (afterExcerpt(node, lines) ?? [node])
                  : [node];
              });
              return remaining.length ? [subheading!, ...remaining] : [];
            }
            if (recap && subTitle === '资料摘录') {
              const remaining = contents.flatMap((node) =>
                materialEvidence.test(quoteText(node)) ? (afterExcerpt(node, lines) ?? [node]) : [node],
              );
              return remaining.length ? [subheading!, ...remaining] : [];
            }
            if (local) {
              const remaining = withoutQuotePairs(contents, localExcerptLabel, lines).filter(
                (node) =>
                  !/^本机建议使用(?:通用业务框架|草稿选段（第 \d+(?:–\d+)? 行）|当前讨论输入|最近一条有文字的记录)(?:和(?:当前讨论输入|最近一条有文字的记录))*。$/u.test(
                    paragraphText(node),
                  ),
              );
              return subheading ? [subheading, ...remaining] : remaining;
            }
            return subheading ? [subheading, ...contents] : contents;
          },
        ),
      ];
    },
  );
}

const materialLocator = /^资料 [1-9]\d* · 来源定位 \S+$/u;
const excerptLabel =
  /^(?:本轮输入|本人上次记录|选用的已保存手稿|选用的已保存问题|资料摘录)（(?:开头最多 280 字，)?提供的文字待核实）$/u;
// The copied clauses in the local template stop at taskScope's punctuation and line breaks.
const originalTask = /(建议安排一次企微试点，)(针对「[^\r\n，,。！!？?；;]*」)与现行操作做现场对照，再决定是否开发。/gu;
const originalCondition = /(将本轮任务)( 「[^\r\n，,。！!？?；;]*」 )拆为明确输入、一个核心动作和可独立核对的产出。/gu;
const originalSupplement =
  /^()((?:另外|另需|同时|还要|第二项|以及)[^\r\n，,。！!？?；;]*。)请补充操作者、期望产出和可回查样例。/gmu;

function withoutInlineRange(children: PhrasingContent[], start: number, end: number): PhrasingContent[] {
  let offset = 0;
  return children.flatMap((child): PhrasingContent[] => {
    const text = renderCopy(child).text;
    const from = Math.max(start - offset, 0);
    const to = Math.min(end - offset, text.length);
    offset += text.length;
    if (from >= to) return [child];
    if (from === 0 && to === text.length) return [];
    if ('children' in child) return [{ ...child, children: withoutInlineRange(child.children, from, to) }];
    const remaining = text.slice(0, from) + text.slice(to);
    if ('value' in child) return [{ ...child, value: remaining }];
    if ('alt' in child) return [{ ...child, alt: remaining }];
    return [child];
  });
}

function removeTemplateExcerpt(node: Paragraph | TableCell, pattern: RegExp) {
  for (const match of [...inlineText(node.children).matchAll(pattern)].reverse()) {
    const start = match.index + match[1].length;
    node.children = withoutInlineRange(node.children, start, start + match[2].length);
  }
}

function removeLocalExcerpts(node: RootContent, supplementary: boolean) {
  if (node.type === 'paragraph' || node.type === 'tableCell') {
    removeTemplateExcerpt(node, originalTask);
    removeTemplateExcerpt(node, originalCondition);
    if (supplementary) removeTemplateExcerpt(node, originalSupplement);
  } else if ('children' in node && node.type !== 'heading') {
    for (const child of node.children) removeLocalExcerpts(child, supplementary);
  }
}

export function collaborationContent(nodes: RootContent[], method: 'local' | 'model', markdown: string): RootContent[] {
  const lines = markdown.split(/\r\n?|\n/u);
  const isIntro = (intro: string) =>
    method === 'local'
      ? intro === '以下只保留本轮明确选用的文字和出处。摘录可回查，陈述及模拟素材均须先核实。'
      : /^本轮明确选用：[^\n]+。原文陈述待核实。$/u.test(intro);
  const generated = nodes.some((node) => collaborationNotice.test(quoteText(node)) || isIntro(paragraphText(node)));
  if (!generated) return nodes;

  return sections(
    nodes,
    () => true,
    (heading, body) => {
      const title = headingText(heading);
      if (title === '输入与可核查依据') {
        const remaining: RootContent[] = [];
        for (let index = 0; index < body.length; index += 1) {
          const node = body[index];
          const label = paragraphText(node);
          if (
            isIntro(label) ||
            label === '待补充任务意图及一条可独立核查的记录。' ||
            (method === 'model' && label === '本轮没有通过逐字匹配的引句。')
          )
            continue;
          if (materialLocator.test(label) || excerptLabel.test(label)) {
            const next = body[index + 1];
            const rest = paragraphText(next) === '请回到所选材料核对原文。' ? [] : afterExcerpt(next, lines);
            if (rest) {
              remaining.push(...rest);
              index += 1;
              continue;
            }
          }
          const quote = quoteText(node);
          const modelExcerpt = method === 'model' && (materialEvidence.test(quote) || inputEvidence.test(quote));
          remaining.push(...(modelExcerpt ? (afterExcerpt(node, lines) ?? [node]) : [node]));
        }
        return heading && remaining.length ? [heading, ...remaining] : remaining;
      }
      if (method === 'local') {
        if (title === '当前依据与缺口') {
          body = withoutQuotePairs(body, /^本轮任务摘录$/u, lines);
        }
        for (const node of body) removeLocalExcerpts(node, title === '待确认的补充范围');
      }
      return heading ? [heading, ...body] : body;
    },
  );
}
