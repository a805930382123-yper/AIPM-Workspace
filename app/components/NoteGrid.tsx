import { memo, type ReactNode } from 'react';
import { fromMarkdown } from 'mdast-util-from-markdown';
import type { PhrasingContent } from 'mdast';
import { defaultUrlTransform } from 'react-markdown';

function inline(node: PhrasingContent, key: number, lineBreaks: boolean): ReactNode {
  switch (node.type) {
    case 'text':
      return node.value;
    case 'inlineCode':
      return <code key={key}>{node.value}</code>;
    case 'strong':
    case 'emphasis':
    case 'link': {
      const children = node.children.map((child, index) => inline(child, index, lineBreaks));
      if (node.type === 'strong') return <strong key={key}>{children}</strong>;
      if (node.type === 'emphasis') return <em key={key}>{children}</em>;
      return (
        <a key={key} href={defaultUrlTransform(node.url)} title={node.title ?? undefined}>
          {children}
        </a>
      );
    }
    case 'html':
      return lineBreaks && /^<br\s*\/?>$/iu.test(node.value) ? <br key={key} /> : null;
    default:
      return null;
  }
}

export const NoteGrid = memo(function NoteGrid({
  headings,
  rows,
  lineBreaks = false,
}: {
  headings: string[];
  rows: string[][];
  lineBreaks?: boolean;
}) {
  // A leading literal makes every single-line cell its own paragraph, including empty cells.
  const paragraphs = fromMarkdown(
    [headings, ...rows]
      .flat()
      .map((cell) => 'x ' + cell)
      .join('\n\n'),
  ).children;
  const cells = paragraphs.map((paragraph) => {
    if (paragraph.type !== 'paragraph') return null;
    return paragraph.children.map((node, i) =>
      i === 0 && node.type === 'text' ? node.value.slice(2) : inline(node, i, lineBreaks),
    );
  });
  return (
    <div className="note-table-scroll">
      <table>
        <thead>
          <tr>
            {headings.map((_, i) => (
              <th key={i}>{cells[i]}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((_, j) => (
                <td key={j}>{cells[(i + 1) * headings.length + j]}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
});
