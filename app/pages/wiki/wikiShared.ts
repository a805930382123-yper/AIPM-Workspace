import type { RawCitationTarget } from '../../components/WikiQuestionPanel';
import { ApiError, type WikiInput, type WikiSchema, type WikiType } from '../../api';
import type { LearningStepId } from '../../../services/wiki/learning-map';

export const statusLabels: Record<string, string> = {
  verified: '已核实',
  source_supported: '有来源支持',
  ai_organized: 'AI整理',
  inferred: '推断',
  needs_verification: '待验证',
  reviewed: '已人工审核',
  unreviewed: '未审核',
};
export const typeLabel = (schema: WikiSchema | null, type: WikiType) =>
  schema?.types.find((item) => item.id === type)?.label ?? type;
export type WikiForm = WikiInput;
export type WikiCreatePreset = Partial<Pick<WikiForm, 'category' | 'type' | 'tags'>>;
export const LEARNING_STEP_LABELS: Record<LearningStepId, string> = {
  channel: '渠道',
  store: '门店',
  'sellthrough-metric': '动销指标',
  'stockout-case': '缺货案例',
};
export const LEARNING_STEP_PRESETS: Record<LearningStepId, WikiCreatePreset> = {
  channel: { category: 'channel', type: 'concept' },
  store: { category: 'store', type: 'business_process' },
  'sellthrough-metric': { category: 'metric', type: 'metric' },
  'stockout-case': { category: 'store', type: 'concept', tags: ['缺货案例'] },
};
export const REVOKED_WIKI_NOTICE = '当前页面已不可访问或已移除，已刷新学习地图与列表';

export function isWikiRevokedError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 403 && error.code === 'MEETING_SOURCE_RESTRICTED') return true;
  if (error.status === 404) return true;
  if (error.status === 409 && error.code === 'KNOWLEDGE_SOURCE_MISSING') return true;
  return false;
}

let dispatchingRevocation = false;
export function emitSourceRevoked(detail: { kind: 'raw' | 'wiki'; id: string }) {
  if (dispatchingRevocation || typeof window === 'undefined') return;
  dispatchingRevocation = true;
  try {
    window.dispatchEvent(new window.CustomEvent('workspace-source-revoked', { detail }));
  } finally {
    dispatchingRevocation = false;
  }
}

export const wikiViews = [
  { key: 'hub', label: '概览' },
  { key: 'ask', label: '知识问答' },
  { key: 'overview', label: 'Wiki百科' },
  { key: 'raw', label: '原始资料' },
  { key: 'map', label: '知识地图' },
] as const;
export type WikiSubView = (typeof wikiViews)[number]['key'] | 'metric-compare' | 'manage';
export const wikiManageViews = [
  { key: 'overview', label: '维护概览' },
  { key: 'lint', label: '结构检查（Lint）' },
  { key: 'active-check', label: '主动知识检查' },
  { key: 'raw-to-wiki', label: '从 Raw 生成 Wiki 草稿' },
] as const;
export type WikiManageView = (typeof wikiManageViews)[number]['key'];
export type WikiCheckEntry = { view: 'lint' } | { view: 'active-check'; inspectionId?: string };
export type WikiRouteEntry = {
  view: WikiSubView;
  manageView?: WikiManageView;
  wikiId?: string;
  check?: WikiCheckEntry;
  rawId?: string;
  rawCitation?: RawCitationTarget;
  rawOriginal?: boolean;
  returnToWiki?: boolean;
};
export function templateBody(schema: WikiSchema | null, type: WikiType) {
  return (schema?.pageTemplates[type]?.sections ?? [])
    .map((section) => {
      const label =
        type === 'business_process' && section.key === 'ai_opportunities'
          ? '可能的 AI 机会（分析建议）'
          : section.label;
      return `## ${label}\n\n`;
    })
    .join('\n');
}
