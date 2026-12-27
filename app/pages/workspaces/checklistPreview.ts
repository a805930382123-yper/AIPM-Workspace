import { fromMarkdown } from 'mdast-util-from-markdown';
import type { Root, RootContent, TableCell } from 'mdast';
import type { VFile } from 'vfile';

function tableCells(line: string) {
  const row = line.trim();
  const cells = [''];
  for (const token of row.match(/\\.|[^\\|]+|[\\|]/gu) ?? []) {
    if (token === '|') cells.push('');
    else cells[cells.length - 1] += token === '\\|' ? '|' : token;
  }
  if (row.startsWith('|')) cells.shift();
  if (row.endsWith('|') && cells.at(-1) === '') cells.pop();
  return cells.map((cell) => cell.trim());
}

// ReactMarkdown already renders mdast tables. Recognize only the four-column
// checklist in ordinary root-level paragraphs, leaving fenced examples alone.
export function checklistPreview() {
  return (tree: Root, file: VFile) => {
    const markdown = file.toString();
    tree.children = tree.children.flatMap((node): RootContent[] => {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (node.type !== 'paragraph' || start === undefined || end === undefined) return [node];
      const lines = markdown.slice(start, end).split(/\r\n?|\n/u);
      if (lines.length < 3) return [node];
      const header = tableCells(lines[0]);
      const divider = tableCells(lines[1]);
      if (header.length !== 4 || divider.length !== 4 || !divider.every((cell) => /^:?-{3,}:?$/u.test(cell))) {
        return [node];
      }
      const rows = [header];
      let next = 2;
      for (; next < lines.length; next += 1) {
        const row = tableCells(lines[next]);
        if (row.length !== header.length) break;
        rows.push(row);
      }
      if (rows.length === 1) return [node];
      return [
        {
          type: 'table',
          children: rows.map((cells) => ({
            type: 'tableRow',
            children: cells.map((cell): TableCell => {
              const block = fromMarkdown(cell).children[0];
              return {
                type: 'tableCell',
                children: block?.type === 'paragraph' ? block.children : [{ type: 'text', value: cell }],
              };
            }),
          })),
        },
        ...fromMarkdown(lines.slice(next).join('\n')).children,
      ];
    });
  };
}
