import JSZip from 'jszip';
import { fromMarkdown } from 'mdast-util-from-markdown';

export const xmlHeader = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
export const officeRelationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageNamespace = 'http://schemas.openxmlformats.org/package/2006';

export function officeText(text: string): string {
  // XML 1.0 cannot encode some characters accepted by the Markdown editor.
  return text.replace(
    /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu,
    (character) => `⟦U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟧`,
  );
}

export function xml(text: string): string {
  return officeText(text)
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&apos;');
}

export function relationships(entries: readonly [type: string, target: string][]): string {
  return `<Relationships xmlns="${packageNamespace}/relationships">${entries
    .map(
      ([type, target], index) =>
        `<Relationship Id="rId${index + 1}" Type="${officeRelationships}/${type}" Target="${target}"/>`,
    )
    .join('')}</Relationships>`;
}

export async function officeZip(
  root: string,
  parts: Record<string, string>,
  overrides: readonly [path: string, mimeSuffix: string][],
): Promise<Buffer> {
  const archive = new JSZip();
  archive.file(
    '[Content_Types].xml',
    `${xmlHeader}<Types xmlns="${packageNamespace}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides.map(([path, type]) => `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`).join('')}</Types>`,
    { createFolders: false },
  );
  archive.file('_rels/.rels', xmlHeader + relationships([['officeDocument', root]]), { createFolders: false });
  for (const [path, content] of Object.entries(parts))
    archive.file(path, xmlHeader + content, { createFolders: false });
  return archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export type Block = { role: 'title' | 'heading' | 'text' | 'quote' | 'bullet' | 'step' | 'code'; text: string };
type MarkdownNode = {
  type: string;
  children?: MarkdownNode[];
  value?: string;
  alt?: string | null;
  url?: string;
  label?: string | null;
  title?: string | null;
  start?: number | null;
  ordered?: boolean | null;
};

function inline(node: MarkdownNode): string {
  const text = node.value ?? node.alt ?? node.children?.map(inline).join('') ?? '';
  switch (node.type) {
    case 'break':
      return '\n';
    case 'html':
      return /^<br\s*\/?>$/iu.test(text) ? '\n' : text;
    case 'link':
    case 'image':
      return `${text === node.url ? text : `${text}${text ? ' ' : ''}(${node.url})`}${node.title ? ` ${node.title}` : ''}`;
    case 'linkReference':
    case 'imageReference':
      return text === node.label || !node.label ? text : `${text} [${node.label}]`;
    case 'list':
      return (
        node.children
          ?.map((item, index) => `${node.ordered ? `${(node.start ?? 1) + index}. ` : '• '}${inline(item)}`)
          .join('\n') ?? ''
      );
    case 'listItem':
    case 'blockquote':
      return node.children?.map(inline).join('\n') ?? '';
    case 'definition':
      return `[${node.label}]: ${node.url}${node.title ? ` ${node.title}` : ''}`;
    default:
      return text;
  }
}

export function markdownBlocks(markdown: string): Block[] {
  return fromMarkdown(markdown).children.flatMap((node): Block[] => {
    switch (node.type) {
      case 'heading':
        return [{ role: node.depth === 1 ? 'title' : 'heading', text: inline(node) }];
      case 'blockquote':
        return [{ role: 'quote', text: node.children.map(inline).join('\n\n') }];
      case 'list':
        return node.children.map((item, index) => ({
          role: node.ordered ? 'step' : 'bullet',
          text: `${node.ordered ? `${(node.start ?? 1) + index}. ` : '• '}${item.children.map(inline).join('\n')}`,
        }));
      case 'code':
        return [{ role: 'code', text: node.value }];
      case 'thematicBreak':
        return [{ role: 'text', text: '—' }];
      case 'definition':
        return [
          {
            role: 'text',
            text: `[${node.label ?? node.identifier}]: ${node.url}${node.title ? ` ${node.title}` : ''}`,
          },
        ];
      default:
        return [{ role: 'text', text: inline(node) }];
    }
  });
}

export function plainCell(markdown: string): string {
  // A table cell is inline content even when it starts with a list, heading or formula marker.
  return inline(fromMarkdown(`表格单元 ${markdown}`)).slice('表格单元 '.length);
}

const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });

// Width is measured in approximate half-width characters, with extra room for wide Latin and emoji.
export function wrapText(text: string, width: number): string[] {
  return officeText(text)
    .split(/\r\n?|\n/u)
    .flatMap((source) => {
      const lines: string[] = [];
      let line = '';
      let used = 0;
      for (const { segment } of graphemes.segment(source)) {
        const size = /^[ilI.,:;!' |]$/u.test(segment)
          ? 0.65
          : /^[MW@#]$/u.test(segment)
            ? 1.7
            : /^[\u0020-\u007E]$/u.test(segment)
              ? 1.15
              : segment === '\t'
                ? 8
                : 2.25;
        if (line.length && (used + size > width || line.length + segment.length > 1500)) {
          lines.push(line);
          line = '';
          used = 0;
        }
        line += segment;
        used += size;
      }
      lines.push(line);
      return lines;
    });
}
