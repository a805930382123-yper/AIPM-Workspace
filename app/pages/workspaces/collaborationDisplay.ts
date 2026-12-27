import type { DeliverableKind, Perspective, HandoffTarget } from '../../../services/collaboration/types';

export const deliverableLabels: Record<DeliverableKind, string> = {
  brief: '老板汇报',
  checklist: '技术核对清单',
  demo: 'Demo 故事线',
};

export const perspectiveLabels: Record<Perspective, string> = {
  business: '业务',
  product: '产品',
  data: '数据',
  solution: '方案',
};

export const handoffLabels: Record<HandoffTarget, string> = {
  feishu: '飞书文档',
  developer: '开发工具',
};

export function saveCollaborationFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
