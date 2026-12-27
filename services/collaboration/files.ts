import JSZip from 'jszip';
import { writeBrief } from './office/brief.ts';
import { writeChecklist } from './office/checklist.ts';
import { writeDemo } from './office/demo.ts';
import type { DeliverableKind, ExportBundle, ExportFormat, Perspective } from './types.ts';

type Item = ExportBundle['items'][number];
const labels = { brief: '老板汇报', checklist: '技术核对清单', demo: 'Demo 故事线' } satisfies Record<
  DeliverableKind,
  string
>;
const perspectiveLabels = { business: '业务', product: '产品', data: '数据', solution: '方案' } satisfies Record<
  Perspective,
  string
>;
const office = {
  brief: ['docx', 'wordprocessingml.document', writeBrief],
  checklist: ['xlsx', 'spreadsheetml.sheet', writeChecklist],
  demo: ['pptx', 'presentationml.presentation', writeDemo],
} as const;

function safeStem(title: string): string {
  const cleaned = title
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\uD800-\uDFFF<>:"/\\|?*]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .replace(/^[. ]+|[. ]+$/gu, '');
  return (
    Array.from(cleaned)
      .slice(0, 46)
      .join('')
      .replace(/[. ]+$/u, '') || '深度协作'
  );
}

export async function renderBundle(
  bundle: ExportBundle,
  format: ExportFormat,
): Promise<{ bytes: Buffer; filename: string; contentType: string }> {
  async function renderItem(item: Item, as: 'markdown' | 'office') {
    const method = bundle.method === 'local' ? '本机规则整理' : '模型整理';
    const perspectives = bundle.perspectives.map((perspective) => perspectiveLabels[perspective]).join('、');
    const metadata = [
      `草稿 · ${item.edited ? '已人工修改' : '生成版本'} · 待人工核实`,
      `整理方式：${method} · 视角：${perspectives || '未选择'}`,
      `本轮输入边界：${bundle.inputBoundary}`,
      `明确选用的资料：${bundle.materials.map(({ title }) => title).join('、') || '无'}`,
      `保存版本：${item.revision} · ${item.updatedAt}`,
    ];
    const label = labels[item.kind];
    const stem = safeStem(item.title.startsWith(label) ? item.title : `${label} · ${item.title}`);
    if (as === 'markdown') {
      const header = metadata
        .flatMap((line) => line.split(/\r\n?|\n/u))
        .map((line) => `> ${line.replace(/[!-/:-@\u005B-\u0060{-~]/gu, '\\$&')}`)
        .join('\n');
      return {
        bytes: Buffer.from(`${header}\n\n${item.markdown}`, 'utf8'),
        filename: `${stem}.md`,
        contentType: 'text/markdown; charset=utf-8',
      };
    }
    const [extension, mime, write] = office[item.kind];
    return {
      bytes: await write(item.title, item.markdown, metadata),
      filename: `${stem}.${extension}`,
      contentType: `application/vnd.openxmlformats-officedocument.${mime}`,
    };
  }

  if (format !== 'zip') return renderItem(bundle.items[0], format);
  const archive = new JSZip();
  for (const item of bundle.items) {
    for (const as of ['markdown', 'office'] as const) {
      const { bytes, filename } = await renderItem(item, as);
      archive.file(filename, bytes);
    }
  }
  return {
    bytes: await archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
    filename: `${safeStem(bundle.title)}-任务包.zip`,
    contentType: 'application/zip',
  };
}
