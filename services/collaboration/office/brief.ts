import { markdownBlocks, officeZip, relationships, xml } from './common.ts';

const namespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const root = 'word/document.xml';

const styles = [
  [
    'Normal',
    '正文',
    '<w:spacing w:after="95" w:line="270" w:lineRule="auto"/>',
    '<w:color w:val="243247"/><w:sz w:val="22"/>',
  ],
  [
    'AipmTitle',
    '汇报标题',
    '<w:keepNext/><w:spacing w:before="65" w:after="160"/><w:outlineLvl w:val="0"/>',
    '<w:b/><w:color w:val="122B3B"/><w:sz w:val="48"/>',
  ],
  [
    'AipmKicker',
    '草稿标识',
    '<w:keepNext/><w:spacing w:after="65"/>',
    '<w:b/><w:color w:val="16665B"/><w:sz w:val="20"/>',
  ],
  [
    'Heading1',
    '汇报分节',
    '<w:keepNext/><w:pBdr><w:bottom w:val="single" w:sz="5" w:space="3" w:color="CDDCD9"/></w:pBdr><w:spacing w:before="190" w:after="100"/><w:outlineLvl w:val="1"/>',
    '<w:b/><w:color w:val="16665B"/><w:sz w:val="29"/>',
  ],
  [
    'AipmLead',
    '核心建议',
    '<w:shd w:val="clear" w:fill="E9F5F1"/><w:spacing w:before="45" w:after="110" w:line="285" w:lineRule="auto"/><w:ind w:left="225" w:right="225"/>',
    '<w:b/><w:color w:val="163F3A"/><w:sz w:val="24"/>',
  ],
  [
    'AipmQuote',
    '依据摘录',
    '<w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="65A797"/></w:pBdr><w:spacing w:after="90"/><w:ind w:left="300" w:right="120"/>',
    '<w:color w:val="45596B"/>',
  ],
  ['AipmList', '行动与核对', '<w:spacing w:after="75"/><w:ind w:left="315" w:hanging="235"/>', ''],
  [
    'AipmCode',
    '文本示例',
    '<w:shd w:val="clear" w:fill="EFF3F6"/><w:ind w:left="190"/>',
    '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="21"/>',
  ],
  [
    'AipmMeta',
    '交付与复核信息',
    '<w:spacing w:after="55" w:line="260" w:lineRule="auto"/>',
    '<w:color w:val="45596B"/><w:sz w:val="21"/>',
  ],
];

function paragraph(style: string, text: string, newPage = false): string {
  const runs = text.split(/(\r\n?|\n|\t)/u).map((part) => {
    if (part === '\t') return '<w:tab/>';
    if (/^(?:\r\n?|\n)$/u.test(part)) return '<w:br/>';
    return `<w:t xml:space="preserve">${xml(part)}</w:t>`;
  });
  return `<w:p><w:pPr><w:pStyle w:val="${style}"/>${newPage ? '<w:pageBreakBefore/>' : ''}</w:pPr><w:r>${runs.join('')}</w:r></w:p>`;
}

export function writeBrief(title: string, markdown: string, metadata: string[]): Promise<Buffer> {
  const blocks = markdownBlocks(markdown);
  const documentTitle = blocks[0]?.role === 'title' ? blocks.shift()!.text : title;
  const body = [paragraph('AipmKicker', metadata[0]), paragraph('AipmTitle', documentTitle)];
  const decision = blocks.findIndex(({ role, text }) => role === 'heading' && text === '请决策');
  const appendix =
    decision < 0
      ? -1
      : blocks.findIndex(
          ({ role, text }, index) =>
            index > decision &&
            role === 'heading' &&
            ['所选视角的验证动作', '输入与可核查依据', '待确认'].includes(text),
        );
  let recommendation = false;
  for (const [index, { role, text }] of blocks.entries()) {
    if (role === 'heading' || role === 'title') recommendation = text === '一句话建议';
    const style = {
      title: 'Heading1',
      heading: 'Heading1',
      text: recommendation ? 'AipmLead' : 'Normal',
      quote: 'AipmQuote',
      bullet: 'AipmList',
      step: 'AipmList',
      code: 'AipmCode',
    }[role];
    body.push(paragraph(style, text, index === appendix));
  }
  body.push(paragraph('Heading1', '交付与复核'), ...metadata.slice(1).map((line) => paragraph('AipmMeta', line)));
  return officeZip(
    root,
    {
      [root]: `<w:document xmlns:w="${namespace}"><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="900" w:right="1100" w:bottom="950" w:left="1100" w:header="420" w:footer="420" w:gutter="0"/></w:sectPr></w:body></w:document>`,
      'word/_rels/document.xml.rels': relationships([['styles', 'styles.xml']]),
      'word/styles.xml': `<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Aptos" w:hAnsi="Aptos" w:eastAsia="Microsoft YaHei"/><w:lang w:val="zh-CN" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:widowControl/></w:pPr></w:pPrDefault></w:docDefaults>${styles.map(([id, name, p, r]) => `<w:style w:type="paragraph" w:styleId="${id}"${id === 'Normal' ? ' w:default="1"' : ''}><w:name w:val="${name}"/>${id === 'Normal' ? '' : '<w:basedOn w:val="Normal"/>'}<w:pPr>${p}</w:pPr><w:rPr>${r}</w:rPr></w:style>`).join('')}</w:styles>`,
    },
    [
      [root, 'wordprocessingml.document.main'],
      ['word/styles.xml', 'wordprocessingml.styles'],
    ],
  );
}
