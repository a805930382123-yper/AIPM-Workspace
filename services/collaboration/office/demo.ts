import { markdownBlocks, officeRelationships, officeZip, relationships, wrapText, xml, type Block } from './common.ts';

const presentation = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const ns = `xmlns:p="${presentation}" xmlns:a="${drawing}" xmlns:r="${officeRelationships}"`;
const root = 'ppt/presentation.xml';
const master = 'ppt/slideMasters/slideMaster1.xml';
const layout = 'ppt/slideLayouts/slideLayout1.xml';
const theme = 'ppt/theme/theme1.xml';
const width = 960;
const height = 540;
const emu = (points: number) => Math.round(points * 12700);
const colorMap =
  '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>';
const inheritColors = '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>';
const emptyGroup =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

function solid(color: string): string {
  return `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`;
}

type Shape = {
  x: number;
  y: number;
  w: number;
  h: number;
  name: string;
  fill?: string;
  lines?: string[];
  size?: number;
  spacing?: number;
  color?: string;
  bold?: boolean;
};

function slide(background: string, shapes: Shape[]): string {
  return `<p:sld ${ns}><p:cSld><p:bg><p:bgPr>${solid(background)}<a:effectLst/></p:bgPr></p:bg><p:spTree>${emptyGroup}${shapes
    .map((shape, index) => {
      const { x, y, w, h, name, fill, lines, size = 18, spacing = 25, color = '243247', bold = false } = shape;
      const style = `lang="zh-CN" sz="${Math.round(size * 100)}" b="${Number(bold)}"`;
      const text = lines
        ?.map(
          (line) =>
            `<a:p><a:pPr><a:lnSpc><a:spcPts val="${spacing * 100}"/></a:lnSpc></a:pPr><a:r><a:rPr ${style}>${solid(color)}<a:latin typeface="Aptos"/><a:ea typeface="Microsoft YaHei"/></a:rPr><a:t xml:space="preserve">${xml(line.replace(/\t/gu, '    '))}</a:t></a:r><a:endParaRPr ${style}/></a:p>`,
        )
        .join('');
      return `<p:sp><p:nvSpPr><p:cNvPr id="${index + 2}" name="${xml(name)}"/><p:cNvSpPr${lines ? ' txBox="1"' : ''}/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill ? solid(fill) : '<a:noFill/>'}<a:ln><a:noFill/></a:ln></p:spPr>${text === undefined ? '' : `<p:txBody><a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0"><a:noAutofit/></a:bodyPr><a:lstStyle/>${text}</p:txBody>`}</p:sp>`;
    })
    .join('')}</p:spTree></p:cSld>${inheritColors}</p:sld>`;
}

type StoryPage = { heading: string[]; entries: { role: Block['role']; lines: string[] }[] };

function storyPages(blocks: Block[], metadata: string[]): StoryPage[] {
  const pages: StoryPage[] = [];
  let page: StoryPage = { heading: ['开场'], entries: [] };
  let space = 320;
  let named = false;
  function newPage(heading: string[] = page.heading, namedPage = named) {
    if (page.entries.length || named) pages.push(page);
    page = { heading, entries: [] };
    named = namedPage;
    space = 320 - (heading.length - 1) * 35;
  }

  for (const { role, text } of blocks) {
    if (role === 'heading' || role === 'title') {
      const heading = wrapText(text, 54);
      if (heading.length <= 2) {
        newPage(heading, true);
        continue;
      }
      newPage(['草稿正文'], false);
    }
    const lines = wrapText(text, 76);
    let offset = 0;
    while (offset < lines.length) {
      const room = Math.floor((space - 22) / 26);
      const remaining = lines.length - offset;
      if (room < 1 || (page.entries.length && room < remaining && remaining <= 5)) {
        newPage();
        continue;
      }
      const take = Math.min(room, remaining);
      page.entries.push({ role, lines: lines.slice(offset, offset + take) });
      space -= take * 26 + 22;
      offset += take;
    }
  }
  if (page.entries.length || named) pages.push(page);

  const lines = metadata.slice(1).flatMap((entry, index) => [...(index ? [''] : []), ...wrapText(entry, 94)]);
  for (let offset = 0; offset < lines.length; offset += 11) {
    pages.push({ heading: ['输入与修订'], entries: [{ role: 'quote', lines: lines.slice(offset, offset + 11) }] });
  }
  return pages;
}

export function writeDemo(title: string, markdown: string, metadata: string[]): Promise<Buffer> {
  const blocks = markdownBlocks(markdown);
  if (blocks[0]?.role === 'title' && blocks[0].text === title) blocks.shift();
  const status =
    blocks[0]?.role === 'quote' && /^草稿 · (本机规则整理|模型整理) · 视角：/u.test(blocks[0].text)
      ? wrapText(blocks[0].text, 86)
      : [];
  if (status.length > 0 && status.length <= 2) blocks.shift();
  const coverTitle = wrapText(title.replace(/\s+/gu, ' '), 48);
  const pages = storyPages(blocks, metadata);
  const slides = [
    slide('132F3F', [
      { name: '侧边线', x: 0, y: 0, w: 15, h: 540, fill: '5CD2B6' },
      { name: '草稿标记', x: 68, y: 60, w: 825, h: 26, lines: [metadata[0]], size: 15, color: '9DE8D4', bold: true },
      {
        name: '演示标题',
        x: 68,
        y: 112,
        w: 824,
        h: coverTitle.length * 43 + 10,
        lines: coverTitle,
        size: 35,
        spacing: 43,
        color: 'FFFFFF',
        bold: true,
      },
      { name: '分隔线', x: 68, y: 418, w: 105, h: 3, fill: '5CD2B6' },
      {
        name: '演示说明',
        x: 68,
        y: 445,
        w: 824,
        h: 52,
        lines: status.length && status.length <= 2 ? status : [metadata[1]],
        size: 16,
        spacing: 23,
        color: 'D2E1E6',
      },
    ]),
    ...pages.map(({ heading, entries }, index) => {
      const shapes: Shape[] = [
        { name: '顶部色条', x: 0, y: 0, w: 960, h: 8, fill: '16665B' },
        {
          name: '草稿标记',
          x: 62,
          y: 30,
          w: 700,
          h: 24,
          lines: ['Demo 故事线 · 草稿'],
          size: 13,
          spacing: 20,
          color: '16665B',
          bold: true,
        },
        {
          name: '分节标题',
          x: 62,
          y: 63,
          w: 836,
          h: heading.length * 35 + 8,
          lines: heading,
          size: 30,
          spacing: 35,
          color: '132F3F',
          bold: true,
        },
        { name: '页脚线', x: 62, y: 492, w: 836, h: 1, fill: 'CDDDD9' },
        {
          name: '页码',
          x: 62,
          y: 501,
          w: 836,
          h: 23,
          lines: [`${index + 2} / ${pages.length + 1}`],
          size: 11,
          spacing: 18,
          color: '526873',
        },
      ];
      let y = 117 + (heading.length - 1) * 35;
      for (const { role, lines } of entries) {
        const card = role === 'step' || role === 'bullet' || role === 'quote';
        if (card) {
          shapes.push({
            name: '内容底色',
            x: 62,
            y,
            w: 836,
            h: lines.length * 26 + 13,
            fill: role === 'quote' ? 'EAF0F3' : 'E5F2EE',
          });
          shapes.push({
            name: '内容标记',
            x: 62,
            y,
            w: 4,
            h: lines.length * 26 + 13,
            fill: role === 'quote' ? '809EA8' : '2A8979',
          });
        }
        shapes.push({
          name: '可编辑内容',
          x: card ? 80 : 62,
          y: y + 7,
          w: card ? 800 : 836,
          h: lines.length * 26 + 5,
          lines,
          size: role === 'quote' ? 16 : 18,
          spacing: 26,
          bold: role === 'heading' || role === 'title',
        });
        y += lines.length * 26 + 22;
      }
      return slide('F7FAF9', shapes);
    }),
  ];
  const parts: Record<string, string> = {
    [root]: `<p:presentation ${ns}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 2}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${emu(width)}" cy="${emu(height)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': relationships([
      ['slideMaster', 'slideMasters/slideMaster1.xml'],
      ...slides.map((_, index): [string, string] => ['slide', `slides/slide${index + 1}.xml`]),
    ]),
    [master]: `<p:sldMaster ${ns}><p:cSld name="深度协作"><p:spTree>${emptyGroup}</p:spTree></p:cSld>${colorMap}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`,
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': relationships([
      ['slideLayout', '../slideLayouts/slideLayout1.xml'],
      ['theme', '../theme/theme1.xml'],
    ]),
    [layout]: `<p:sldLayout ${ns} type="blank" preserve="1"><p:cSld name="空白"><p:spTree>${emptyGroup}</p:spTree></p:cSld>${inheritColors}</p:sldLayout>`,
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': relationships([
      ['slideMaster', '../slideMasters/slideMaster1.xml'],
    ]),
    [theme]: themeXml(),
  };
  const types: [string, string][] = [
    [root, 'presentationml.presentation.main'],
    [master, 'presentationml.slideMaster'],
    [layout, 'presentationml.slideLayout'],
    [theme, 'theme'],
  ];
  slides.forEach((content, index) => {
    const path = `ppt/slides/slide${index + 1}.xml`;
    parts[path] = content;
    parts[`ppt/slides/_rels/slide${index + 1}.xml.rels`] = relationships([
      ['slideLayout', '../slideLayouts/slideLayout1.xml'],
    ]);
    types.push([path, 'presentationml.slide']);
  });
  return officeZip(root, parts, types);
}

function themeXml(): string {
  const palette = {
    dk1: '132F3F',
    lt1: 'FFFFFF',
    dk2: '243247',
    lt2: 'F7FAF9',
    accent1: '16665B',
    accent2: '2A8979',
    accent3: '5CD2B6',
    accent4: 'CA9645',
    accent5: '809EA8',
    accent6: '526873',
    hlink: '16665B',
    folHlink: '526873',
  };
  const fonts = '<a:latin typeface="Aptos"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Arial"/>';
  const fills = `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>`.repeat(3);
  const strokes = [6350, 12700, 19050]
    .map((w) => `<a:ln w="${w}">${solid('16665B')}<a:prstDash val="solid"/></a:ln>`)
    .join('');
  return `<a:theme xmlns:a="${drawing}" name="深度协作"><a:themeElements><a:clrScheme name="深度协作">${Object.entries(
    palette,
  )
    .map(([key, color]) => `<a:${key}><a:srgbClr val="${color}"/></a:${key}>`)
    .join(
      '',
    )}</a:clrScheme><a:fontScheme name="深度协作"><a:majorFont>${fonts}</a:majorFont><a:minorFont>${fonts}</a:minorFont></a:fontScheme><a:fmtScheme name="深度协作"><a:fillStyleLst>${fills}</a:fillStyleLst><a:lnStyleLst>${strokes}</a:lnStyleLst><a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${fills}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
}
