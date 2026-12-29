import type { RootContent } from 'mdast';
import { StorageError } from './storage/files.ts';
import { hasContent, parseCopyMarkdown, renderCopy, renderCopyTitle } from './feishu-copy/markdown.ts';
import { collaborationContent, draftContent, isTemplateNotice } from './feishu-copy/templates.ts';

export type FeishuCopy = { html: string; text: string };
export type FeishuSource =
  | { kind: 'draft'; title: string; body: string; questions: string }
  | { kind: 'brief' | 'checklist'; title: string; markdown: string; method: 'local' | 'model' };

export function formatFeishuCopy(source: FeishuSource): FeishuCopy {
  let nodes: RootContent[];
  let questions: RootContent[] = [];
  if (source.kind === 'draft') {
    nodes = draftContent(parseCopyMarkdown(source.body), source.body);
    questions = parseCopyMarkdown(source.questions).map((node) =>
      node.type === 'list' ? { ...node, children: node.children.filter(hasContent) } : node,
    );
  } else {
    nodes = collaborationContent(parseCopyMarkdown(source.markdown), source.method, source.markdown);
  }

  const hasQuestions = questions.some(hasContent);
  if (!hasQuestions && !nodes.some((node) => !isTemplateNotice(node) && hasContent(node))) {
    throw new StorageError('FEISHU_COPY_EMPTY', '没有可复制的已保存内容。请补充正文或待确认问题并保存。', 400);
  }

  const parts = nodes.map(renderCopy);
  const title = source.title.trim();
  if (title && !nodes.some((node) => node.type === 'heading' && node.depth === 1 && node.children.length)) {
    parts.unshift(renderCopyTitle(title));
  }
  if (hasQuestions) {
    parts.push(renderCopy({ type: 'heading', depth: 2, children: [{ type: 'text', value: '待确认问题' }] }));
    parts.push(...questions.map(renderCopy));
  }
  return {
    html: `<div>${parts.map(({ html }) => html).join('')}</div>`,
    text: parts
      .map(({ text }) => text)
      .filter(Boolean)
      .join('\n\n'),
  };
}
