import { fromMarkdown } from 'mdast-util-from-markdown';
import type { PhrasingContent, RootContent, TableRow } from 'mdast';
import type { FeishuCopy } from '../feishu-copy.ts';

function cells(line: string): string[] {
  const row = line.trim();
  const values = [''];
  for (const part of row.match(/\\.|[^\\|]+|[\\|]/gu) ?? []) {
    if (part === '|') values.push('');
    else values[values.length - 1] += part;
  }
  if (row.startsWith('|')) values.shift();
  if (row.endsWith('|') && values.at(-1) === '') values.pop();
  return values.map((value) => value.trim());
}

function tableRow(values: string[]): TableRow {
  return {
    type: 'tableRow',
    children: values.map((value) => {
      // Start with ordinary text so a cell beginning with Markdown block syntax stays inline.
      const paragraph = fromMarkdown(`a ${value}`).children[0];
      if (paragraph?.type !== 'paragraph') return { type: 'tableCell', children: [{ type: 'text', value }] };
      const first = paragraph.children[0];
      if (first?.type === 'text') first.value = first.value.slice(2);
      return { type: 'tableCell', children: paragraph.children };
    }),
  };
}

export function parseCopyMarkdown(markdown: string): RootContent[] {
  return fromMarkdown(markdown).children.flatMap((node): RootContent[] => {
    if (node.type !== 'paragraph' || !node.position) return [node];
    const lines = markdown.slice(node.position.start.offset, node.position.end.offset).split(/\r\n?|\n/u);
    const blocks: RootContent[] = [];
    let next = 0;
    for (let start = 0; start + 1 < lines.length; start += 1) {
      if (!lines[start].includes('|') || !/^[|:\- \t]+$/u.test(lines[start + 1])) continue;
      const header = cells(lines[start]);
      const divider = cells(lines[start + 1]);
      if (header.length !== divider.length || !divider.every((cell) => /^:?-{3,}:?$/u.test(cell))) continue;
      blocks.push(...fromMarkdown(lines.slice(next, start).join('\n')).children);
      const rows = [tableRow(header)];
      let end = start + 2;
      for (; end < lines.length && lines[end].includes('|'); end += 1) {
        const row = cells(lines[end]);
        if (row.length !== header.length) break;
        rows.push(tableRow(row));
      }
      blocks.push({ type: 'table', children: rows });
      next = end;
      start = end - 1;
    }
    return blocks.length ? [...blocks, ...fromMarkdown(lines.slice(next).join('\n')).children] : [node];
  });
}

export function hasContent(node: RootContent): boolean {
  switch (node.type) {
    case 'heading':
    case 'definition':
    case 'thematicBreak':
    case 'break':
      return false;
    case 'html':
      return meaningful(node.value.replace(/<!--[^]*?-->|<[^>]*>/gu, ''));
    case 'text':
    case 'inlineCode':
    case 'code':
      return meaningful(node.value);
    case 'image':
    case 'imageReference':
      return meaningful(node.alt ?? '');
    default:
      return 'children' in node && node.children.some(hasContent);
  }
}

function meaningful(value: string): boolean {
  return /[^\s\p{Cc}\p{Cf}#*`_~|>+-]/u.test(value);
}

function escape(value: string): string {
  return value.replace(/[&<>]/gu, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character]!);
}

function literal(text: string): FeishuCopy {
  return { text, html: escape(text).replace(/\r\n?|\n/gu, '<br>') };
}

function join(parts: FeishuCopy[], separator = ''): FeishuCopy {
  return { text: parts.map(({ text }) => text).join(separator), html: parts.map(({ html }) => html).join('') };
}

function wrap(tag: string, inner: FeishuCopy): FeishuCopy {
  return { text: inner.text, html: `<${tag}>${inner.html}</${tag}>` };
}

export function renderCopyTitle(title: string): FeishuCopy {
  return wrap('h1', literal(title));
}

export function renderCopy(node: RootContent): FeishuCopy {
  const inline = (children: PhrasingContent[]) => join(children.map(renderCopy));
  switch (node.type) {
    case 'text':
    case 'html':
      return literal(node.value);
    case 'paragraph':
      return wrap('p', inline(node.children));
    case 'heading': {
      const heading = wrap(`h${node.depth}`, inline(node.children));
      return node.depth > 2 ? { ...heading, text: '  '.repeat(node.depth - 2) + heading.text } : heading;
    }
    case 'strong':
    case 'emphasis':
      return wrap(node.type === 'strong' ? 'strong' : 'em', inline(node.children));
    case 'inlineCode':
      return wrap('code', literal(node.value));
    case 'code':
      return wrap('pre', wrap('code', { text: node.value, html: escape(node.value) }));
    case 'break':
      return { html: '<br>', text: '\n' };
    case 'thematicBreak':
      return { html: '<hr>', text: '—' };
    case 'blockquote': {
      const quote = join(node.children.map(renderCopy), '\n\n');
      return { html: `<blockquote>${quote.html}</blockquote>`, text: quote.text.replace(/^/gmu, '│ ') };
    }
    case 'listItem':
      return wrap('li', join(node.children.map(renderCopy), '\n'));
    case 'list': {
      const start = node.start ?? 1;
      const list = join(
        node.children.map((child, index) => {
          const item = renderCopy(child);
          const marker = node.ordered ? `${start + index}. ` : '• ';
          return { ...item, text: marker + item.text.replace(/\n/gu, '\n' + ' '.repeat(marker.length)) };
        }),
        '\n',
      );
      return {
        ...list,
        html: node.ordered ? `<ol${start === 1 ? '' : ` start="${start}"`}>${list.html}</ol>` : `<ul>${list.html}</ul>`,
      };
    }
    case 'table': {
      const [header, ...body] = node.children.map(({ children }, index) =>
        wrap(
          'tr',
          join(
            children.map((cell) => wrap(index ? 'td' : 'th', inline(cell.children))),
            '\t',
          ),
        ),
      );
      return {
        html: `<table><thead>${header.html}</thead><tbody>${join(body).html}</tbody></table>`,
        text: join([header, ...body], '\n').text,
      };
    }
    case 'link':
    case 'linkReference':
      return inline(node.children);
    case 'image':
    case 'imageReference':
      return literal(node.alt ?? '');
    case 'definition':
    case 'footnoteReference':
    case 'yaml':
      return { html: '', text: '' };
    case 'delete':
    case 'footnoteDefinition':
    case 'tableRow':
    case 'tableCell':
      return join(node.children.map(renderCopy));
  }
}
