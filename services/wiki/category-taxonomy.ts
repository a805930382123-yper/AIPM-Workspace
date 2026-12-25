import path from 'node:path';
import { SerialQueue, readJsonRecord } from '../storage/files.ts';

export const businessDomains = [
  {
    id: 'industry_model',
    label: '行业与商业模式',
    description: '快消行业基础、品类与商业模式。',
    legacyCategoryIds: ['industry_basics', 'category'],
  },
  {
    id: 'channel_sales',
    label: '渠道与销售',
    description: '渠道经营、销售管理与经销商。',
    legacyCategoryIds: ['channel', 'sales', 'distributor'],
  },
  {
    id: 'retail_store',
    label: '零售与门店',
    description: '零售经营与门店执行。',
    legacyCategoryIds: ['store'],
  },
  {
    id: 'product_marketing',
    label: '商品与营销',
    description: '商品规划、品牌与营销活动。',
    legacyCategoryIds: ['product'],
  },
  {
    id: 'supply_chain_fulfillment',
    label: '供应链与履约',
    description: '供应链协同、库存及履约。',
    legacyCategoryIds: ['supply_chain'],
  },
  {
    id: 'data_metrics',
    label: '数据指标',
    description: '指标定义、计算口径与业务分析。',
    legacyCategoryIds: ['metric'],
  },
  {
    id: 'enterprise_digital',
    label: '企业数字化',
    description: '公司业务、数字化能力与客户项目。',
    legacyCategoryIds: ['company_business', 'customer'],
  },
  {
    id: 'ai_product_app',
    label: 'AI 与产品应用',
    description: 'AI 能力、应用场景与产品实践。',
    legacyCategoryIds: ['ai_application'],
  },
  {
    id: 'unclassified',
    label: '待分类',
    description: '等待确认业务归属的页面。',
    legacyCategoryIds: ['other'],
  },
] as const;

export type BusinessDomainId = (typeof businessDomains)[number]['id'];
export type LegacyCategoryId = (typeof businessDomains)[number]['legacyCategoryIds'][number];
export type WikiScopeHint = 'company' | 'customer_project';
export type WikiPlacement = { domainId?: BusinessDomainId; subtopic?: string; updatedAt: string };
export type WikiTaxonomy = { version: 1; updatedAt: string; placements: Record<string, WikiPlacement> };

const byDomain = new Map(businessDomains.map((domain) => [domain.id, domain]));
const byCategory = new Map<string, BusinessDomainId>(
  businessDomains.flatMap(({ id, legacyCategoryIds }) =>
    [...legacyCategoryIds].map((category) => [category, id] as const),
  ),
);

export function isBusinessDomainId(value: unknown): value is BusinessDomainId {
  return typeof value === 'string' && businessDomains.some(({ id }) => id === value);
}

export function isLegacyCategoryId(value: unknown): value is LegacyCategoryId {
  return typeof value === 'string' && byCategory.has(value);
}

export function domainForCategory(category: string): BusinessDomainId {
  return byCategory.get(category) ?? 'unclassified';
}

export function defaultCategory(domainId: BusinessDomainId): LegacyCategoryId {
  return byDomain.get(domainId)!.legacyCategoryIds[0];
}

export function scopeForCategory(category: string): WikiScopeHint | null {
  if (category === 'company_business') return 'company';
  if (category === 'customer') return 'customer_project';
  return null;
}

export const wikiTaxonomyFile = 'state/wiki-taxonomy.json';
const queues = new Map<string, SerialQueue>();

export function wikiTaxonomyQueue(root: string): SerialQueue {
  const key = path.resolve(root, wikiTaxonomyFile);
  let queue = queues.get(key);
  if (!queue) {
    queue = new SerialQueue();
    queues.set(key, queue);
  }
  return queue;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

export const wikiSubtopicMaxLength = 120;
export function isWikiTaxonomy(value: unknown): value is WikiTaxonomy {
  return (
    isRecord(value) &&
    value.version === 1 &&
    isTimestamp(value.updatedAt) &&
    isRecord(value.placements) &&
    Object.entries(value.placements).every(
      ([id, placement]) =>
        /^[a-f0-9-]{36}$/iu.test(id) &&
        isRecord(placement) &&
        isTimestamp(placement.updatedAt) &&
        (placement.domainId === undefined || isBusinessDomainId(placement.domainId)) &&
        (placement.subtopic === undefined ||
          (typeof placement.subtopic === 'string' &&
            placement.subtopic.length > 0 &&
            placement.subtopic.length <= wikiSubtopicMaxLength &&
            placement.subtopic === placement.subtopic.trim())),
    )
  );
}

export function readWikiTaxonomy(root: string) {
  return readJsonRecord(root, path.join(root, wikiTaxonomyFile), isWikiTaxonomy);
}
