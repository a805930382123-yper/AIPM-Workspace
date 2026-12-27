import assert from 'node:assert/strict';
import { posix } from 'node:path';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { renderBundle } from '../services/collaboration/files.ts';
import type { ExportBundle } from '../services/collaboration/types.ts';

const { window } = new JSDOM('');
const parser = new window.DOMParser();
const elements = (doc: Document | Element, name: string) => Array.from(doc.getElementsByTagNameNS('*', name));

async function officeParts(bytes: Buffer): Promise<Map<string, Document>> {
  const packageZip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const parts = new Map<string, Document>();
  for (const [name, entry] of Object.entries(packageZip.files)) {
    assert.match(name, /\.(xml|rels)$/u);
    const doc = parser.parseFromString(await entry.async('string'), 'application/xml');
    assert.equal(elements(doc, 'parsererror').length, 0, name);
    parts.set(name, doc);
  }
  const types = parts.get('[Content_Types].xml')!;
  for (const override of elements(types, 'Override')) assert.ok(parts.has(override.getAttribute('PartName')!.slice(1)));
  for (const [name, doc] of parts) {
    if (!name.endsWith('.rels')) continue;
    const base = posix.dirname(posix.dirname(name));
    for (const relation of elements(doc, 'Relationship')) {
      assert.equal(relation.getAttribute('TargetMode'), null);
      const target = posix.normalize(posix.join(base, relation.getAttribute('Target')!));
      assert.ok(parts.has(target), target);
    }
  }
  return parts;
}

const revision = '74966188-3228-4f07-a503-78573cccc3bb';
const sample = (items: ExportBundle['items']): ExportBundle => ({
  title: '../导出任务 🧪',
  method: 'local',
  perspectives: ['business', 'data'],
  inputBoundary: '本轮选定的合成输入\n边界说明',
  materials: [{ title: '所选 & 资料 <库存> 🧪' }],
  items,
});

const item = (kind: ExportBundle['items'][number]['kind'], markdown: string): ExportBundle['items'][number] => ({
  kind,
  title: '库存/采购:测试? 🧪',
  markdown,
  revision,
  updatedAt: '2026-12-27T03:00:00.000Z',
  edited: true,
  status: 'succeeded',
});

test('Word contains the saved review text, editable paragraphs and provenance', async () => {
  const saved =
    '# 保存后标题 🧪\r\n\r\n## 一句话建议\r\n\r\n建议保留 A&B <数据>\t手工修订。\r\n同段换行\u0001。\r\n\r\n## 待确认\n\n- [批准凭据](https://example.invalid/receipt)';
  const result = await renderBundle(sample([item('brief', saved)]), 'office');
  assert.equal(result.contentType, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert.match(result.filename, /^老板汇报[^/:?]*\.docx$/u);
  const parts = await officeParts(result.bytes);
  const document = parts.get('word/document.xml')!;
  const text = elements(document, 't')
    .map((node) => node.textContent)
    .join('\n');
  for (const value of [
    '保存后标题 🧪',
    '建议保留 A&B <数据>',
    '手工修订',
    '同段换行⟦U+0001⟧',
    '视角：业务、数据',
    '本轮输入边界',
    '所选 & 资料 <库存> 🧪',
    revision,
    '已人工修改',
    '待确认',
    '批准凭据',
  ]) {
    assert.ok(text.includes(value), value);
  }
  assert.equal(elements(document, 'tab').length, 1);
  assert.ok(elements(document, 'br').length >= 2);
  assert.equal(elements(document, 'pageBreakBefore').length, 0);
  assert.equal(elements(document, 'hyperlink').length, 0);
  assert.ok(elements(parts.get('word/styles.xml')!, 'style').length > 3);
  const extracted = await mammoth.extractRawText({ buffer: result.bytes });
  assert.ok(extracted.value.includes('建议保留 A&B <数据>\t手工修订。'));
  assert.ok(extracted.value.includes('同段换行⟦U+0001⟧。'));
});

test('Word starts the appendix after the decision and preserves long review material', async () => {
  const evidence = `已选合成依据。${'逐项核对采购额与账期。'.repeat(1_000)}最后一条复核 🧪`;
  const saved = [
    '# 采购月报汇报',
    '## 一句话建议',
    '安排采购和财务并行试跑。',
    '## 当前依据与缺口',
    '保留两期月报及脱敏凭证。',
    '## 试点范围与风险',
    '换岗反例需要权限复核。',
    '## 请决策',
    '请先批准有限范围试点。',
    '## 所选视角的验证动作',
    '请按本轮视角逐项复核。',
    '## 输入与可核查依据',
    evidence,
    '## 待确认',
    '记下尾项及负责人。',
  ].join('\n\n');
  const { bytes } = await renderBundle(sample([item('brief', saved)]), 'office');
  const parts = await officeParts(bytes);
  const paragraphs = elements(parts.get('word/document.xml')!, 'p');
  const content = paragraphs.map((paragraph) => paragraph.textContent);
  const breaks = paragraphs.filter((paragraph) => elements(paragraph, 'pageBreakBefore').length > 0);
  assert.deepEqual(
    breaks.map((paragraph) => paragraph.textContent),
    ['所选视角的验证动作'],
  );
  assert.ok(content.indexOf('请先批准有限范围试点。') < paragraphs.indexOf(breaks[0]));
  assert.ok(content.includes(evidence));
  assert.ok(content.indexOf('记下尾项及负责人。') < content.indexOf('交付与复核'));
  const normal = elements(parts.get('word/styles.xml')!, 'style').find(
    (style) => style.getAttribute('w:styleId') === 'Normal',
  )!;
  assert.equal(elements(normal, 'sz')[0].getAttribute('w:val'), '22');
});

test('Excel uses four text columns and preserves escapes, break markers and formula-shaped values', async () => {
  const saved = [
    '# 保存的技术清单',
    '',
    '## 核对表',
    '',
    '| 核对项 | 待确认口径或条件 | 验证样例 | 预期与失败处理 |',
    '| --- | :--- | ---: | :---: |',
    String.raw`| =SUM(1,2) | A\|B \& C \\ 文件 | +00123 | @条件<br>第二行 🧪 \_x0041\_ |`,
    '| 口径 | 复核 | -01 | https://example.invalid/evidence |',
    '',
    '## 联调与回退',
    '',
    '人工加写的补充',
    '',
    '## 待确认',
    '',
    '核对库存时点。',
  ].join('\n');
  const result = await renderBundle(sample([item('checklist', saved)]), 'office');
  assert.equal(result.contentType, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  const parts = await officeParts(result.bytes);
  const sheet = parts.get('xl/worksheets/sheet1.xml')!;
  const cells = (row: Element) => elements(row, 'c').map((cell) => [cell.getAttribute('t'), cell.textContent]);
  const rows = elements(sheet, 'row');
  assert.deepEqual(
    cells(rows[2]),
    ['核对项', '待确认口径或条件', '验证样例', '预期与失败处理'].map((text) => ['inlineStr', text]),
  );
  assert.deepEqual(cells(rows[3]), [
    ['inlineStr', '=SUM(1,2)'],
    ['inlineStr', 'A|B & C \\ 文件'],
    ['inlineStr', '+00123'],
    ['inlineStr', '@条件\n第二行 🧪 _x005F_x0041_'],
  ]);
  assert.ok(elements(sheet, 'pane').length === 1);
  assert.equal(elements(sheet, 'f').length, 0);
  assert.equal(elements(sheet, 'hyperlinks').length, 0);
  const review = parts.get('xl/worksheets/sheet2.xml')!;
  for (const [worksheet, orientation] of [
    [sheet, 'landscape'],
    [review, 'portrait'],
  ] as const) {
    const children = Array.from(worksheet.documentElement.children);
    assert.deepEqual(
      children.slice(0, 2).map((element) => element.localName),
      ['sheetPr', 'sheetViews'],
    );
    assert.equal(elements(children[0], 'pageSetUpPr')[0].getAttribute('fitToPage'), '1');
    assert.deepEqual(
      children.slice(-2).map((element) => element.localName),
      ['pageMargins', 'pageSetup'],
    );
    const margins = Object.fromEntries(Array.from(children.at(-2)!.attributes, ({ name, value }) => [name, value]));
    assert.deepEqual(margins, {
      left: '0.32',
      right: '0.32',
      top: '0.35',
      bottom: '0.35',
      header: '0.18',
      footer: '0.18',
    });
    const setup = Object.fromEntries(Array.from(children.at(-1)!.attributes, ({ name, value }) => [name, value]));
    assert.deepEqual(setup, {
      paperSize: '9',
      orientation,
      fitToWidth: '1',
      fitToHeight: '0',
      horizontalDpi: '96',
      verticalDpi: '96',
    });
  }
  const notes = review.documentElement.textContent!;
  for (const value of ['人工加写的补充', '核对库存时点。', '已人工修改', '边界说明', revision])
    assert.ok(notes.includes(value));
});

test('Excel renders an edited table with a very long cell and keeps drafts with a changed structure', async () => {
  const paragraph = `${'扩展字体'.repeat(8_250)}尾部 🧪`;
  const saved = `| 核对项 | 待确认口径或条件 | 验证样例 | 预期与失败处理 |\n| --- | --- | --- | --- |\n| 长内容 | ${paragraph} | 样例 | 预期 |`;
  const { bytes } = await renderBundle(sample([item('checklist', saved)]), 'office');
  const parts = await officeParts(bytes);
  const grid = parts.get('xl/worksheets/sheet1.xml')!;
  assert.ok(elements(grid, 'row').every((row) => Number(row.getAttribute('ht')) <= 409));
  assert.equal(
    elements(grid, 'c')
      .filter((cell) => /^B[4-9]|^B\d{2,}/u.test(cell.getAttribute('r')!))
      .map((cell) => cell.textContent)
      .join('')
      .replace(/\n/gu, ''),
    paragraph,
  );

  const draft = '### 人工改写\n\n改用文本清单，保留特殊样例 A|B 及末尾。';
  const fallback = await renderBundle(sample([item('checklist', draft)]), 'office');
  const fallbackParts = await officeParts(fallback.bytes);
  assert.match(fallbackParts.get('xl/worksheets/sheet1.xml')!.documentElement.textContent!, /未识别出完整四列核对表/u);
  assert.match(
    fallbackParts.get('xl/worksheets/sheet2.xml')!.documentElement.textContent!,
    /改用文本清单，保留特殊样例 A\|B 及末尾。/u,
  );
});

test('PowerPoint creates editable story sections and continues a long saved paragraph over slides', async () => {
  const long = `${'动态账期ABCDEFGHIJKLMN🧪'.repeat(100)}最后一句🧪`;
  const saved = [
    '# 保存的故事线',
    '',
    '## 角色与触发',
    '',
    '采购专员选择本期 & 对照期。',
    '',
    '## 操作与页面反馈',
    '',
    '1. 操作：确认账期。页面反馈：显示快照。',
    `2. ${long}`,
    '',
    '## 模拟边界与验收',
    '',
    '- 成功验收：显示同口径样本。',
    '- 反例验收：撤权后重新选择。',
    '',
    '## 待确认',
    '',
    '核对现场结果。',
  ].join('\n');
  const output = await renderBundle(sample([item('demo', saved)]), 'office');
  assert.equal(output.contentType, 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
  const parts = await officeParts(output.bytes);
  const slides = [...parts].filter(([path]) => /^ppt\/slides\/slide\d+\.xml$/u.test(path)).map(([, doc]) => doc);
  assert.ok(slides.length >= 8);
  assert.equal(elements(parts.get('ppt/presentation.xml')!, 'sldId').length, slides.length);
  const allText = slides.flatMap((doc) => elements(doc, 't').map((node) => node.textContent)).join('');
  for (const text of [
    '保存的故事线',
    '角色与触发',
    '操作与页面反馈',
    '模拟边界与验收',
    '撤权后重新选择',
    '待确认',
    '核对现场结果。',
    '输入与修订',
    '已人工修改',
    revision,
  ])
    assert.ok(allText.includes(text), text);
  // Page labels and headings are outside the editable content boxes.
  const content = slides.flatMap((doc) =>
    elements(doc, 'sp').filter((shape) => elements(shape, 'cNvPr')[0].getAttribute('name') === '可编辑内容'),
  );
  assert.ok(content.every((shape) => elements(shape, 'cNvSpPr')[0].getAttribute('txBox') === '1'));
  assert.ok(
    content
      .flatMap((shape) => elements(shape, 't').map((element) => element.textContent))
      .join('')
      .includes(long),
  );
  assert.ok(slides.every((doc) => elements(doc, 'pic').length === 0 && elements(doc, 'hlinkClick').length === 0));
});

test('ZIP contains only selected Markdown and their editable counterparts, with safe names', async () => {
  const saved = '# 已保存的手工草稿\r\n\r\n保留空格与实际正文 🧪  \r\n';
  const bundle = sample([item('brief', saved), item('demo', '# 只选中的演示')]);
  const zip = await renderBundle(bundle, 'zip');
  assert.equal(zip.contentType, 'application/zip');
  assert.equal(zip.filename, '导出任务 🧪-任务包.zip');
  const files = await JSZip.loadAsync(zip.bytes, { checkCRC32: true });
  const names = Object.keys(files.files).sort();
  assert.equal(names.length, 4);
  assert.ok(names.every((name) => !/[/:?\\]/u.test(name) && !name.includes('技术核对清单')));
  const markdown = await files.file(names.find((name) => /^老板汇报.*\.md$/u.test(name))!)!.async('string');
  assert.ok(markdown.endsWith(saved));
  assert.ok(markdown.includes('已人工修改'));
  for (const name of names.filter((name) => !name.endsWith('.md')))
    await officeParts(await files.file(name)!.async('nodebuffer'));
  const direct = await renderBundle({ ...bundle, items: [bundle.items[0]] }, 'markdown');
  assert.equal(direct.bytes.toString(), markdown);
});
