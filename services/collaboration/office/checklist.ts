import { fromMarkdown } from 'mdast-util-from-markdown';
import { markdownBlocks, officeZip, officeRelationships, plainCell, relationships, wrapText, xml } from './common.ts';

const namespace = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const root = 'xl/workbook.xml';
const columns = ['核对项', '待确认口径或条件', '验证样例', '预期与失败处理'];

function tableCells(line: string): string[] {
  const row = line.trim();
  const values = [''];
  for (const token of row.match(/\\.|[^\\|]+|[\\|]/gu) ?? []) {
    if (token === '|') values.push('');
    else values[values.length - 1] += token;
  }
  if (row.startsWith('|')) values.shift();
  if (row.endsWith('|') && values.at(-1) === '') values.pop();
  return values.map((value) => value.trim());
}

function extractTable(markdown: string): { header: string[]; rows: string[][]; notes: string } {
  const lines = markdown.split(/\r\n?|\n/u);
  let candidate: ReturnType<typeof extractTable> | undefined;
  for (const node of fromMarkdown(markdown).children) {
    if (node.type !== 'paragraph' || !node.position) continue;
    const start = node.position.start.line - 1;
    const end = node.position.end.line;
    if (end - start < 3) continue;
    const divider = tableCells(lines[start + 1]);
    if (divider.length !== columns.length || !divider.every((cell) => /^:?-{3,}:?$/u.test(cell))) continue;
    const header = tableCells(lines[start]).map(plainCell);
    const cells = lines.slice(start + 2, end).map(tableCells);
    if (header.length !== columns.length || cells.some((row) => row.length !== columns.length)) continue;
    let before = start - 1;
    while (before >= 0 && !lines[before].trim()) before -= 1;
    const noteEnd = /^##\s+核对表\s*$/u.test(lines[before] ?? '') ? before : start;
    const table = {
      header,
      rows: cells.map((row) => row.map(plainCell)),
      notes: [...lines.slice(0, noteEnd), ...lines.slice(end)].join('\n'),
    };
    if (columns.every((name, index) => name === header[index]) || noteEnd !== start) return table;
    candidate ??= table;
  }
  return candidate ?? { header: columns, rows: [], notes: markdown };
}

type Row = { values: string[]; height: number; style: number; merged?: boolean };

function sheet(rows: Row[], widths: number[], orientation: 'landscape' | 'portrait', freeze = 0): string {
  const merged: string[] = [];
  const body = rows.map(({ values, height, style, merged: fullWidth }, index) => {
    const row = index + 1;
    if (fullWidth) merged.push(`A${row}:${String.fromCharCode(64 + widths.length)}${row}`);
    const cells = values.map((text, column) => {
      // Excel reserves _xHHHH_ for escaped Unicode. Protect a literal occurrence in saved text.
      const value = xml(text.replace(/_(?=x[\da-f]{4}_)/giu, '_x005F_')).replace(/\r/gu, '&#13;');
      return `<c r="${String.fromCharCode(65 + column)}${row}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${value}</t></is></c>`;
    });
    return `<row r="${row}" ht="${height}" customHeight="1">${cells.join('')}</row>`;
  });
  return `<worksheet xmlns="${namespace}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0" showGridLines="0">${freeze ? `<pane ySplit="${freeze}" topLeftCell="A${freeze + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A${freeze + 1}" sqref="A${freeze + 1}"/>` : ''}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="19"/><cols>${widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('')}</cols><sheetData>${body.join('')}</sheetData>${merged.length ? `<mergeCells count="${merged.length}">${merged.map((ref) => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>` : ''}<pageMargins left="0.32" right="0.32" top="0.35" bottom="0.35" header="0.18" footer="0.18"/><pageSetup paperSize="9" orientation="${orientation}" fitToWidth="1" fitToHeight="0" horizontalDpi="96" verticalDpi="96"/></worksheet>`;
}

function displayRows(cells: string[], capacity: number[], lineHeight: number, style: number, merged = false): Row[] {
  const maxLines = 16;
  const wrapped = cells.map((cell, index) => wrapText(cell, capacity[index]));
  const longest = Math.max(...wrapped.map((lines) => lines.length));
  const rows: Row[] = [];
  for (let offset = 0; offset < longest; offset += maxLines) {
    rows.push({
      values: longest <= maxLines ? cells : wrapped.map((lines) => lines.slice(offset, offset + maxLines).join('\n')),
      height: Math.min(maxLines, longest - offset) * lineHeight + 8,
      style,
      merged,
    });
  }
  return rows;
}

export function writeChecklist(title: string, markdown: string, metadata: string[]): Promise<Buffer> {
  const { header, rows, notes } = extractTable(markdown);
  const blocks = markdownBlocks(notes);
  const displayTitle = blocks[0]?.role === 'title' ? blocks.shift()!.text : title;
  const widths = [21, 47, 45, 53];
  const gridTitles = [
    ...displayRows([displayTitle], [115], 24, 1, true),
    ...displayRows([`${metadata[0]}\n${metadata[1]}`], [147], 16, 2, true),
  ];
  const capacities = [16, 37, 35, 42];
  const gridHeader = displayRows(header, capacities, 19, 3).map((row) => ({
    ...row,
    height: Math.max(30, row.height),
  }));
  const frozenRows = [...gridTitles, ...gridHeader];
  const freeze = frozenRows.reduce((height, row) => height + row.height, 0) <= 150 ? frozenRows.length : 0;
  const grid = [
    ...frozenRows,
    ...rows.flatMap((cells, index) => displayRows(cells, capacities, 17, index % 2 ? 4 : 6)),
    ...(!rows.length
      ? displayRows(['保存版本未识别出完整四列核对表。请查看「联调与复核」中的草稿正文。'], [147], 17, 6, true)
      : []),
  ];
  const review = [
    ...displayRows(['交付与复核'], [90], 24, 1),
    ...metadata.flatMap((line) => displayRows([line], [89], 17, 2)),
    ...blocks.flatMap(({ role, text }) =>
      displayRows([text], [88], 17, role === 'heading' || role === 'title' ? 5 : 6),
    ),
  ];
  const fills = ['EAF4F2', '204C49', 'F2F6F8', 'DFEBEF'].map(
    (color) =>
      `<fill><patternFill patternType="solid"><fgColor rgb="FF${color}"/><bgColor indexed="64"/></patternFill></fill>`,
  );
  const fonts = [
    [11, '243247'],
    [18, '122B3B', true],
    [10, '45596B'],
    [11, 'FFFFFF', true],
    [12, '204C49', true],
  ];
  const formats = [
    [0, 0, 0],
    [1, 0, 0],
    [2, 2, 0],
    [3, 3, 0],
    [0, 4, 1],
    [4, 5, 0],
    [0, 0, 1],
  ];
  return officeZip(
    root,
    {
      [root]: `<workbook xmlns="${namespace}" xmlns:r="${officeRelationships}"><bookViews><workbookView activeTab="0"/></bookViews><sheets><sheet name="技术核对清单" sheetId="1" r:id="rId1"/><sheet name="联调与复核" sheetId="2" r:id="rId2"/></sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': relationships([
        ['worksheet', 'worksheets/sheet1.xml'],
        ['worksheet', 'worksheets/sheet2.xml'],
        ['styles', 'styles.xml'],
      ]),
      'xl/worksheets/sheet1.xml': sheet(grid, widths, 'landscape', freeze),
      'xl/worksheets/sheet2.xml': sheet(review, [115], 'portrait'),
      'xl/styles.xml': `<styleSheet xmlns="${namespace}"><fonts count="${fonts.length}">${fonts.map(([size, color, bold]) => `<font>${bold ? '<b/>' : ''}<sz val="${size}"/><color rgb="FF${color}"/><name val="Microsoft YaHei"/></font>`).join('')}</fonts><fills count="${fills.length + 2}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fills.join('')}</fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FFD7E2E7"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${formats.length}">${formats.map(([fontId, fillId, borderId]) => `<xf numFmtId="0" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>`).join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    },
    [
      [root, 'spreadsheetml.sheet.main'],
      ['xl/worksheets/sheet1.xml', 'spreadsheetml.worksheet'],
      ['xl/worksheets/sheet2.xml', 'spreadsheetml.worksheet'],
      ['xl/styles.xml', 'spreadsheetml.styles'],
    ],
  );
}
