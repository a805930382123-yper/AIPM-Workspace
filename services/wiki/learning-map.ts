import path from 'node:path';
import { readJsonRecord, SerialQueue, StorageError, writeJsonAtomic } from '../storage/files.ts';
import { isUuid } from '../storage/record-validators.ts';
import type { WorkspaceVisibility } from '../workspace/visibility.ts';
import type { WikiCatalogEntry, WikiRecord, WikiStore, WikiType } from './store.ts';

export const LEARNING_MAP_MAX_LEARNED = 5000;
export const LEARNING_STEP_IDS = ['channel', 'store', 'sellthrough-metric', 'stockout-case'] as const;
export type LearningStepId = (typeof LEARNING_STEP_IDS)[number];

export type LearningLastRead = {
  stepId: LearningStepId;
  wikiId: string;
  updatedAt: string;
};

export type LearningProgressRecord = {
  format: 'fmcg-learning-map';
  version: 1;
  revision: number;
  updatedAt: string;
  learnedWikiIds: string[];
  lastRead: LearningLastRead | null;
};

export type LearningMapItem = {
  id: string;
  title: string;
  type: WikiType;
  category: string;
  updated: string;
  isDemo: boolean;
  learned: boolean;
};

export type LearningMapStep = {
  id: LearningStepId;
  title: string;
  description: string;
  gapHint: string;
  hasGap: boolean;
  learnedCount: number;
  totalCount: number;
  completed: boolean;
  items: LearningMapItem[];
};

export type LearningResumeReason = 'last_read' | 'next_unlearned' | 'review_last_read' | 'review_start';

export type LearningResumeTarget = {
  stepId: LearningStepId;
  wikiId: string;
  title: string;
  reason: LearningResumeReason;
};

export type LearningStockoutTarget = {
  stepId: 'stockout-case';
  wikiId: string;
  title: string;
};

export type LearningMapView = {
  revision: number;
  steps: LearningMapStep[];
  summary: {
    completedSteps: number;
    totalSteps: 4;
    learnedCount: number;
    totalVisibleCount: number;
  };
  resumeTarget: LearningResumeTarget | null;
  stockoutTarget: LearningStockoutTarget | null;
};

type StepMeta = {
  id: LearningStepId;
  title: string;
  description: string;
  gapHint: string;
};

export const LEARNING_STEPS: readonly StepMeta[] = [
  {
    id: 'channel',
    title: '渠道',
    description: '理解快消多级经销、KA/BC/终端等渠道结构',
    gapHint: '暂无渠道类 Wiki，建议补充渠道结构概念或从 Raw 整理相关资料。',
  },
  {
    id: 'store',
    title: '门店',
    description: '理解门店铺货、陈列、补货与日常执行',
    gapHint: '暂无门店类 Wiki，建议补充门店执行流程或从 Raw 整理相关资料。',
  },
  {
    id: 'sellthrough-metric',
    title: '动销指标',
    description: '理解动销率、售罄、周转及缺货率等核心指标与口径差异',
    gapHint: '暂无动销或指标类 Wiki，建议补充核心指标页以便进行口径对比。',
  },
  {
    id: 'stockout-case',
    title: '缺货案例',
    description: '结合门店与动销指标，复盘缺货成因与应对经验',
    gapHint: '暂无缺货案例 Wiki，建议补充非指标类复盘案例（可加标签“缺货案例”）。',
  },
] as const;

const STOCKOUT_CN = /缺货|断货|缺品/u;
const STOCKOUT_EN = /(?<![a-z0-9])(oos|stock-?out|out[- ]of[- ]stock)(?![a-z0-9])/i;
const SELLTHROUGH_CN = /动销|售罄|周转/u;
const SELLTHROUGH_EN = /(?<![a-z0-9])(sell-?out|sellthrough)(?![a-z0-9])/i;
const ISO_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const RECORD_KEYS = new Set(['format', 'version', 'revision', 'updatedAt', 'learnedWikiIds', 'lastRead']);
const LAST_READ_KEYS = new Set(['stepId', 'wikiId', 'updatedAt']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isLearningStepId(value: unknown): value is LearningStepId {
  return typeof value === 'string' && (LEARNING_STEP_IDS as readonly string[]).includes(value);
}

function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = ISO_TIMESTAMP_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return false;
  if (match[7]) {
    const offHour = Number(match[8]);
    const offMinute = Number(match[9]);
    if (offHour > 23 || offMinute > 59) return false;
  }
  const calendar = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day)
    return false;
  return Number.isFinite(Date.parse(value));
}

function hasExactKeys(record: Record<string, unknown>, allowed: Set<string>): boolean {
  const keys = Object.keys(record);
  return keys.length === allowed.size && keys.every((key) => allowed.has(key));
}

export function isLearningProgressRecord(value: unknown): value is LearningProgressRecord {
  if (!isPlainObject(value) || !hasExactKeys(value, RECORD_KEYS)) return false;
  if (value.format !== 'fmcg-learning-map' || value.version !== 1) return false;
  if (typeof value.revision !== 'number' || !Number.isSafeInteger(value.revision) || value.revision < 0) return false;
  if (!isIsoTimestamp(value.updatedAt)) return false;
  if (!Array.isArray(value.learnedWikiIds) || value.learnedWikiIds.length > LEARNING_MAP_MAX_LEARNED) return false;
  const seen = new Set<string>();
  for (const item of value.learnedWikiIds) {
    if (!isUuid(item)) return false;
    const folded = item.toLowerCase();
    if (seen.has(folded)) return false;
    seen.add(folded);
  }
  if (value.lastRead === null) return true;
  if (!isPlainObject(value.lastRead) || !hasExactKeys(value.lastRead, LAST_READ_KEYS)) return false;
  return (
    isLearningStepId(value.lastRead.stepId) && isUuid(value.lastRead.wikiId) && isIsoTimestamp(value.lastRead.updatedAt)
  );
}

function matchesText(page: WikiRecord, cn: RegExp, en: RegExp): boolean {
  const values = [
    page.title,
    ...(Array.isArray(page.aliases) ? page.aliases : []),
    ...(Array.isArray(page.tags) ? page.tags : []),
  ];
  return values.some((entry) => typeof entry === 'string' && (cn.test(entry) || en.test(entry)));
}

/** Deterministic single-ownership classification for the fixed 4-step learning path. */
export function matchLearningStep(page: WikiRecord): LearningStepId | null {
  const hasStockoutTag =
    Array.isArray(page.tags) && page.tags.some((tag) => typeof tag === 'string' && tag.trim() === '缺货案例');
  if (hasStockoutTag || (page.type !== 'metric' && matchesText(page, STOCKOUT_CN, STOCKOUT_EN))) return 'stockout-case';
  if (page.type === 'metric' || page.category === 'metric') return 'sellthrough-metric';
  if (page.category === 'channel') return 'channel';
  if (page.category === 'store') return 'store';
  return null;
}

function isSellthroughPriority(page: WikiRecord): boolean {
  return matchesText(page, SELLTHROUGH_CN, SELLTHROUGH_EN);
}

function compareEntries(a: WikiRecord, b: WikiRecord): number {
  const updatedDiff = String(b.updated ?? '').localeCompare(String(a.updated ?? ''));
  if (updatedDiff !== 0) return updatedDiff;
  const titleDiff = String(a.title ?? '').localeCompare(String(b.title ?? ''), 'zh-CN');
  if (titleDiff !== 0) return titleDiff;
  return String(a.id ?? '').localeCompare(String(b.id ?? ''));
}

/** Strict 7-field whitelist projection; never spreads raw WikiRecord fields. */
function projectItem(page: WikiRecord, learnedSet: Set<string>): LearningMapItem {
  return {
    id: page.id,
    title: page.title,
    type: page.type,
    category: page.category,
    updated: page.updated,
    isDemo: Boolean(page.isDemo),
    learned: learnedSet.has(page.id.toLowerCase()),
  };
}

export function buildLearningMapView(catalog: WikiCatalogEntry[], progress: LearningProgressRecord): LearningMapView {
  const learnedSet = new Set(progress.learnedWikiIds.map((id) => id.toLowerCase()));
  const buckets = new Map<LearningStepId, WikiRecord[]>(LEARNING_STEP_IDS.map((id) => [id, []]));
  const pages = catalog.map(({ page }) => page).sort(compareEntries);
  for (const page of pages) {
    const stepId = matchLearningStep(page);
    if (stepId) buckets.get(stepId)!.push(page);
  }
  const metricPages = buckets.get('sellthrough-metric')!;
  const priorityMetrics = metricPages.filter(isSellthroughPriority);
  const otherMetrics = metricPages.filter((page) => !isSellthroughPriority(page));
  buckets.set('sellthrough-metric', [...priorityMetrics, ...otherMetrics]);

  const steps: LearningMapStep[] = LEARNING_STEPS.map((meta) => {
    const items = buckets.get(meta.id)!.map((page) => projectItem(page, learnedSet));
    const totalCount = items.length;
    const learnedCount = items.filter((item) => item.learned).length;
    return {
      id: meta.id,
      title: meta.title,
      description: meta.description,
      gapHint: meta.gapHint,
      hasGap: totalCount === 0,
      learnedCount,
      totalCount,
      completed: totalCount > 0 && learnedCount === totalCount,
      items,
    };
  });

  const flat = steps.flatMap((step) => step.items.map((item) => ({ stepId: step.id, item })));
  const lastRead = progress.lastRead;
  const matchedLastRead = lastRead
    ? flat.findIndex((entry) => entry.stepId === lastRead.stepId && entry.item.id === lastRead.wikiId)
    : -1;

  let resumeTarget: LearningResumeTarget | null = null;
  if (matchedLastRead >= 0) {
    const current = flat[matchedLastRead]!;
    if (!current.item.learned) {
      resumeTarget = {
        stepId: current.stepId,
        wikiId: current.item.id,
        title: current.item.title,
        reason: 'last_read',
      };
    } else {
      const next =
        flat.slice(matchedLastRead + 1).find((entry) => !entry.item.learned) ??
        flat.slice(0, matchedLastRead).find((entry) => !entry.item.learned);
      resumeTarget = next
        ? {
            stepId: next.stepId,
            wikiId: next.item.id,
            title: next.item.title,
            reason: 'next_unlearned',
          }
        : {
            stepId: current.stepId,
            wikiId: current.item.id,
            title: current.item.title,
            reason: 'review_last_read',
          };
    }
  } else {
    const firstUnlearned = flat.find((entry) => !entry.item.learned);
    if (firstUnlearned) {
      resumeTarget = {
        stepId: firstUnlearned.stepId,
        wikiId: firstUnlearned.item.id,
        title: firstUnlearned.item.title,
        reason: 'next_unlearned',
      };
    } else if (flat.length > 0) {
      const first = flat[0]!;
      resumeTarget = {
        stepId: first.stepId,
        wikiId: first.item.id,
        title: first.item.title,
        reason: 'review_start',
      };
    }
  }

  const stockoutStep = steps.find((step) => step.id === 'stockout-case')!;
  const stockoutPicked =
    stockoutStep.items.length === 0
      ? null
      : ((lastRead?.stepId === 'stockout-case'
          ? stockoutStep.items.find((item) => item.id === lastRead.wikiId)
          : undefined) ??
        stockoutStep.items.find((item) => !item.learned) ??
        stockoutStep.items[0]!);
  const stockoutTarget: LearningStockoutTarget | null = stockoutPicked
    ? { stepId: 'stockout-case', wikiId: stockoutPicked.id, title: stockoutPicked.title }
    : null;

  return {
    revision: progress.revision,
    steps,
    summary: {
      completedSteps: steps.filter((step) => step.completed).length,
      totalSteps: 4,
      learnedCount: steps.reduce((sum, step) => sum + step.learnedCount, 0),
      totalVisibleCount: steps.reduce((sum, step) => sum + step.totalCount, 0),
    },
    resumeTarget,
    stockoutTarget,
  };
}

function restrictedError(): StorageError {
  return new StorageError('SOURCE_RESTRICTED', '当前页面不可访问或不存在，未更新学习进度。', 403);
}

function sourceUnavailableError(): StorageError {
  return new StorageError('LEARNING_MAP_SOURCE_UNAVAILABLE', '当前页面或知识库目录暂不可用，未更新学习进度。', 500);
}

export class LearningMapStore {
  private readonly file: string;
  private readonly queue = new SerialQueue();

  constructor(
    private readonly root: string,
    private readonly wikiStore: Pick<WikiStore, 'visibleCatalog'>,
    private readonly visibility: Pick<WorkspaceVisibility, 'wiki'>,
  ) {
    this.file = path.join(root, 'state', 'learning-map', 'progress.json');
  }

  private emptyProgress(): LearningProgressRecord {
    return {
      format: 'fmcg-learning-map',
      version: 1,
      revision: 0,
      updatedAt: new Date(0).toISOString(),
      learnedWikiIds: [],
      lastRead: null,
    };
  }

  private async readProgress(): Promise<LearningProgressRecord> {
    return (await readJsonRecord(this.root, this.file, isLearningProgressRecord)) ?? this.emptyProgress();
  }

  private async readCatalog(): Promise<WikiCatalogEntry[]> {
    try {
      return await this.wikiStore.visibleCatalog(true);
    } catch {
      throw sourceUnavailableError();
    }
  }

  private async verifyTarget(
    wikiId: string,
  ): Promise<{ catalog: WikiCatalogEntry[]; page: WikiRecord; step: LearningStepId | null }> {
    const status = await this.visibility.wiki(wikiId).then(
      (result) => result.status,
      () => 'unavailable' as const,
    );
    if (status === 'restricted' || status === 'missing') throw restrictedError();
    if (status === 'unavailable') throw sourceUnavailableError();
    const catalog = await this.readCatalog();
    const targetId = wikiId.toLowerCase();
    const entry = catalog.find((row) => row.page.id.toLowerCase() === targetId);
    if (!entry) throw restrictedError();
    return { catalog, page: entry.page, step: matchLearningStep(entry.page) };
  }

  async getView(): Promise<LearningMapView> {
    const [catalog, progress] = await Promise.all([this.readCatalog(), this.readProgress()]);
    return buildLearningMapView(catalog, progress);
  }

  async setLearned(input: { baseRevision: number; wikiId: string; learned: boolean }): Promise<LearningMapView> {
    return this.queue.run(async () => {
      // (a) visibility check + (b) live visible catalog & path ownership (learned=false exempt from path check)
      const { catalog, page, step } = await this.verifyTarget(input.wikiId);
      if (input.learned && step === null) {
        throw new StorageError('LEARNING_MAP_OUT_OF_PATH', '当前页面不在示范学习路径内，无法标记为已学。', 400);
      }
      // (c) optimistic revision check
      const current = await this.readProgress();
      if (input.baseRevision !== current.revision) {
        throw new StorageError('LEARNING_MAP_CONFLICT', '学习进度已在其他标签页或操作中更新，请刷新后重试。', 409, {
          revision: current.revision,
        });
      }
      // (d) construct & validate full candidate before atomic write
      const foldedTarget = page.id.toLowerCase();
      const kept = current.learnedWikiIds.filter((id) => id.toLowerCase() !== foldedTarget);
      const nextLearned = input.learned ? [...kept, page.id] : kept;
      if (nextLearned.length > LEARNING_MAP_MAX_LEARNED) {
        throw new StorageError(
          'LEARNING_MAP_LIMIT_EXCEEDED',
          '已学记录数量已达上限（5000 条），请取消部分已学标记后再试。',
          400,
        );
      }
      const nextRecord: LearningProgressRecord = {
        format: 'fmcg-learning-map',
        version: 1,
        revision: current.revision + 1,
        updatedAt: new Date().toISOString(),
        learnedWikiIds: nextLearned,
        lastRead: current.lastRead,
      };
      if (!isLearningProgressRecord(nextRecord)) {
        throw new StorageError('LEARNING_MAP_WRITE_INVALID', '学习进度记录校验失败，未写入磁盘。', 500);
      }
      await writeJsonAtomic(this.file, nextRecord);
      return buildLearningMapView(catalog, nextRecord);
    });
  }

  async setLastRead(input: { baseRevision: number; stepId: LearningStepId; wikiId: string }): Promise<LearningMapView> {
    return this.queue.run(async () => {
      // (a) visibility check + (b) live visible catalog & exact step ownership
      const { catalog, page, step } = await this.verifyTarget(input.wikiId);
      if (step !== input.stepId) {
        throw new StorageError('LEARNING_MAP_STEP_MISMATCH', '目标页面不属于指定学习步骤，未更新续读位置。', 400);
      }
      // (c) optimistic revision check
      const current = await this.readProgress();
      if (input.baseRevision !== current.revision) {
        throw new StorageError('LEARNING_MAP_CONFLICT', '学习进度已在其他标签页或操作中更新，请刷新后重试。', 409, {
          revision: current.revision,
        });
      }
      // (d) construct & validate full candidate before atomic write
      const now = new Date().toISOString();
      const nextRecord: LearningProgressRecord = {
        format: 'fmcg-learning-map',
        version: 1,
        revision: current.revision + 1,
        updatedAt: now,
        learnedWikiIds: [...current.learnedWikiIds],
        lastRead: { stepId: input.stepId, wikiId: page.id, updatedAt: now },
      };
      if (!isLearningProgressRecord(nextRecord)) {
        throw new StorageError('LEARNING_MAP_WRITE_INVALID', '学习进度记录校验失败，未写入磁盘。', 500);
      }
      await writeJsonAtomic(this.file, nextRecord);
      return buildLearningMapView(catalog, nextRecord);
    });
  }
}
