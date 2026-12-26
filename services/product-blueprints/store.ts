import type { WorkspaceMetadata } from '../search/metadata.ts';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { assertRawNotMeeting, SourcePolicyError } from '../meeting/source-policy.ts';
import type { RawStore, RawRecord } from '../raw/store.ts';
import type { WikiStore } from '../wiki/store.ts';
import { assertWikiSourcesAllowed } from '../wiki/source-lineage.ts';
import { workItemAllRawIds } from '../work-items/types.ts';
import type { WorkItemStore } from '../work-items/store.ts';
import { isUuid } from '../storage/record-validators.ts';
import { readJsonRecord, scanProjectedRecords, SerialQueue, StorageError, writeJsonAtomic } from '../storage/files.ts';
import { assertFormalWriteAllowed } from '../automation/context.ts';
import { applyProposal, hasVerificationFields, remapDesign, validateDesign } from './design.ts';
import { blueprintGuardRawIds, type BlueprintProposal } from './types.ts';
import { checksFor } from './checks.ts';
import type { BlueprintAiReceipt } from './ai-types.ts';
import type { WeeklyPlanSources } from '../weekly-plans/types.ts';
import { weeklyBlueprintSummary } from '../weekly-plans/sources.ts';
import type { VerificationCandidate } from '../home/today-model.ts';
import { verificationActionLabels, verificationVerdictLabels } from './verification.ts';
import type {
  Blueprint,
  BlueprintDecision,
  BlueprintDetail,
  BlueprintVerification,
  SourceDisplay,
  VerificationDecisionAction,
  VerificationVerdict,
} from './types.ts';

type AiAdoption = { receipt: BlueprintAiReceipt; apply?: (blueprint: Blueprint) => void };

const collections = [
  'personas',
  'scenarios',
  'pains',
  'alternatives',
  'values',
  'features',
  'metrics',
  'risks',
  'milestones',
] as const;
type Collection = (typeof collections)[number];
type Row = Record<string, unknown> & { id: string };
const rules: Record<
  Collection,
  {
    limit: number;
    text: Record<string, number>;
    optional?: string[];
    enums?: Record<string, string[]>;
    arrays?: Record<string, string[]>;
  }
> = {
  personas: {
    limit: 30,
    text: { name: 120, profile: 4000, frequency: 500 },
    optional: ['wikiId'],
    enums: { side: ['internal', 'external'] },
    arrays: { relations: ['decision_maker', 'user', 'affected', 'payer'] },
  },
  scenarios: { limit: 100, text: { when: 500, task: 500, outcome: 500 }, optional: ['personaId'] },
  pains: {
    limit: 200,
    text: { text: 4000 },
    optional: ['personaId', 'scenarioId'],
    enums: { kind: ['fact', 'inference', 'question'], severity: ['high', 'medium', 'low'] },
  },
  alternatives: { limit: 100, text: { currentApproach: 4000, cost: 4000 }, optional: ['personaId'] },
  values: {
    limit: 100,
    text: { advantage: 4000, validation: 4000 },
    enums: { confidence: ['verified', 'assumed'] },
    arrays: { personaIds: [], painIds: [] },
  },
  features: {
    limit: 200,
    text: { title: 120, description: 4000, wontReason: 4000 },
    enums: { priority: ['must', 'should', 'could', 'wont'], phase: ['mvp', 'v1', 'later'] },
    arrays: { valueIds: [] },
  },
  metrics: { limit: 20, text: { name: 120, definition: 500, target: 500 } },
  risks: { limit: 50, text: { text: 4000 } },
  milestones: { limit: 30, text: { title: 120, targetWeek: 500, deliverable: 4000 }, arrays: { featureIds: [] } },
};
const refs: Record<string, Collection> = {
  personaId: 'personas',
  personaIds: 'personas',
  scenarioId: 'scenarios',
  painIds: 'pains',
  valueIds: 'values',
  featureIds: 'features',
};
function invalid(message: string): never {
  throw new StorageError('INVALID_PRODUCT_BLUEPRINT', message, 400);
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('数据格式不正确。');
  return value as Record<string, unknown>;
}
function verificationSource(value: unknown) {
  const { kind, id } = record(value);
  if ((kind !== 'value' && kind !== 'pain') || !isUuid(id)) invalid('请选择已保存的假设。');
  return { kind, id } as const;
}
function str(value: unknown, limit: number, field: string): string {
  if (typeof value !== 'string' || value.length > limit) invalid(`${field}必须为不超过 ${limit} 字的文本。`);
  return value;
}
function array(value: unknown, max: number, field: string): unknown[] {
  if (!Array.isArray(value) || value.length > max) invalid(`${field}数量不能超过 ${max}。`);
  return value;
}
function weekValid(value: string) {
  if (!value) return true;
  const m = /^(\d{4})-W(\d{2})$/.exec(value);
  if (!m) return false;
  const y = Number(m[1]),
    w = Number(m[2]);
  if (y < 1 || w < 1 || w > 53) return false;
  const d = new Date(0);
  d.setUTCFullYear(y, 11, 28);
  d.setUTCHours(0, 0, 0, 0);
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const start = new Date(0);
  start.setUTCFullYear(d.getUTCFullYear(), 0, 1);
  start.setUTCHours(0, 0, 0, 0);
  return w <= Math.ceil(((d.getTime() - start.getTime()) / 86400000 + 1) / 7);
}
function rows(b: Blueprint, key: Collection): Row[] {
  return (key === 'metrics' || key === 'risks' ? b.vision[key] : b[key]) as unknown as Row[];
}
function validate(b: Blueprint): void {
  b.title = str(b.title, 120, '名称').trim();
  if (!b.title) invalid('请填写构想名称。');
  str(b.oneLiner, 300, '一句话定义');
  if (!['exploring', 'defining', 'planning', 'executing', 'paused', 'archived'].includes(b.status))
    invalid('状态无效。');
  const ctx = record(b.context);
  for (const k of ['background', 'businessGoal', 'constraints']) str(ctx[k], 4000, k);
  const links = record(b.links);
  for (const [k, n] of [
    ['rawIds', 100],
    ['wikiIds', 100],
    ['workItemIds', 50],
  ] as const) {
    const ids = array(links[k], n, k);
    if (!ids.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 200)) invalid('关联 ID 无效。');
    links[k] = [...new Set(ids)];
  }
  const vision = record(b.vision);
  for (const k of ['northStar', 'targetScope', 'outOfScope']) str(vision[k], 4000, k);
  const ids = new Set<string>();
  for (const key of collections) {
    const rule = rules[key];
    const items = array(key === 'metrics' || key === 'risks' ? vision[key] : b[key], rule.limit, key);
    for (const item of items) {
      const row = record(item);
      if (!isUuid(row.id) || ids.has(row.id)) invalid('条目 ID 无效或重复。');
      ids.add(row.id);
      for (const [field, limit] of Object.entries(rule.text)) str(row[field], limit, field);
      for (const [field, options] of Object.entries(rule.enums ?? {}))
        if (typeof row[field] !== 'string' || !options.includes(row[field] as string)) invalid(`${field}无效。`);
      for (const [field, options] of Object.entries(rule.arrays ?? {})) {
        const values = array(row[field], 200, field);
        if (!values.every((x) => typeof x === 'string' && (options.length ? options.includes(x) : isUuid(x))))
          invalid(`${field}无效。`);
        row[field] = [...new Set(values)];
      }
      for (const field of rule.optional ?? []) {
        if (row[field] === '' || row[field] == null) delete row[field];
        else if (typeof row[field] !== 'string' || (field !== 'wikiId' && !isUuid(row[field])))
          invalid(`${field}无效。`);
      }
      if (key === 'values' && row.confidence === 'assumed' && !(row.validation as string).trim())
        invalid('假设价值需要验证方式。');
      if (key === 'features' && row.priority === 'wont' && !(row.wontReason as string).trim())
        invalid('不做功能需要理由。');
      if (key === 'milestones' && !weekValid(row.targetWeek as string)) invalid('目标周不是有效的 ISO 周。');
      if (key === 'pains' && row.kind === 'fact') {
        const evidence = record(row.evidence);
        if (!isUuid(evidence.rawId)) invalid('事实依据的 Raw ID 无效。');
        str(evidence.quote, 500, '引文');
        if (!(evidence.quote as string).trim()) invalid('请填写原文引文。');
      } else if (key === 'pains') {
        delete row.evidence;
        delete row.evidenceRedacted;
      }
    }
  }
  validateDesign(b, ids);
}
function references(b: Blueprint) {
  const result: { collection: Collection; id: string; field: string; target: Collection; targetId: string }[] = [];
  for (const key of collections)
    for (const row of rows(b, key))
      for (const [field, target] of Object.entries(refs)) {
        const val = row[field];
        for (const id of Array.isArray(val) ? val : val ? [val] : [])
          result.push({ collection: key, id: row.id, field, target, targetId: id as string });
      }
  return result;
}
function checkRefs(b: Blueprint, old: Blueprint) {
  const referencesIn = references(b);
  const removed = new Map(
    collections.map((k) => [
      k,
      new Set(
        rows(old, k)
          .filter((r) => !rows(b, k).some((x) => x.id === r.id))
          .map((r) => r.id),
      ),
    ]),
  );
  const conflicts = referencesIn.filter((r) => removed.get(r.target)!.has(r.targetId));
  if (conflicts.length)
    throw new StorageError('REFERENCE_CONFLICT', '请先解除条目引用。', 409, {
      references: conflicts.map(({ collection, id, field }) => ({ collection, id, field })),
    });
  for (const r of referencesIn)
    if (!rows(b, r.target).some((x) => x.id === r.targetId)) invalid(`${r.field}引用的条目不存在。`);
  for (const p of b.pains)
    if (p.personaId && p.scenarioId && b.scenarios.find((s) => s.id === p.scenarioId)?.personaId !== p.personaId)
      invalid('痛点的角色与场景角色不匹配。');
}
function redactDecision<T extends { scope?: string; rationale: string; redacted?: boolean }>(decision: T): T {
  const projected = { ...decision, rationale: '', redacted: true };
  delete projected.scope;
  return projected;
}

function validGuardIds(value: unknown) {
  return value === undefined || (Array.isArray(value) && value.every(isUuid) && new Set(value).size === value.length);
}

function validStored(value: unknown, id: string): value is Blueprint {
  try {
    const b = structuredClone(value) as Blueprint;
    if (
      !b ||
      b.id !== id ||
      !isUuid(id) ||
      !Number.isSafeInteger(b.revision) ||
      b.revision < 1 ||
      typeof b.createdAt !== 'string' ||
      typeof b.updatedAt !== 'string'
    )
      return false;
    if (b.aiAdoptions !== undefined) {
      if (!Array.isArray(b.aiAdoptions)) return false;
      const seen = new Set<string>();
      for (const value of b.aiAdoptions) {
        const receipt = record(value);
        if (
          !isUuid(receipt.runId) ||
          !isUuid(receipt.itemId) ||
          seen.has(receipt.itemId) ||
          typeof receipt.target !== 'string' ||
          !['blueprint', 'personas', 'pains', 'risks', 'features'].includes(receipt.target) ||
          receipt.week !== undefined ||
          receipt.id !== (receipt.target === 'blueprint' ? id : receipt.itemId) ||
          typeof receipt.at !== 'string' ||
          !Number.isFinite(Date.parse(receipt.at))
        )
          return false;
        seen.add(receipt.itemId);
      }
    }
    if (b.verifications !== undefined) {
      if (!Array.isArray(b.verifications)) return false;
      const seen = new Set<string>();
      for (const value of b.verifications) {
        const entry = record(value);
        const source = record(entry.source);
        if (
          (source.kind !== 'value' && source.kind !== 'pain') ||
          !isUuid(source.id) ||
          seen.has(source.id) ||
          !isUuid(entry.workItemId) ||
          !validGuardIds(entry.sourceRawIds) ||
          Object.hasOwn(entry, 'sourceRestricted')
        )
          return false;
        seen.add(source.id);
        if (entry.result !== undefined) {
          const result = record(entry.result);
          if (
            !isUuid(result.painId) ||
            !Number.isSafeInteger(result.workItemRevision) ||
            Number(result.workItemRevision) < 1 ||
            !Number.isSafeInteger(result.blueprintRevision) ||
            Number(result.blueprintRevision) < 2 ||
            Number(result.blueprintRevision) > b.revision
          )
            return false;
        }
        if (entry.decision !== undefined) {
          const d = record(entry.decision);
          if (
            !isUuid(d.decisionId) ||
            typeof d.verdict !== 'string' ||
            !Object.hasOwn(verificationVerdictLabels, d.verdict) ||
            typeof d.action !== 'string' ||
            !Object.hasOwn(verificationActionLabels, d.action) ||
            (d.scope !== undefined && (typeof d.scope !== 'string' || d.scope.length > 1000)) ||
            typeof d.rationale !== 'string' ||
            !d.rationale.trim() ||
            d.rationale.length > 4000 ||
            typeof d.decidedAt !== 'string' ||
            !Number.isFinite(Date.parse(d.decidedAt)) ||
            new Date(d.decidedAt).toISOString() !== d.decidedAt ||
            !Number.isSafeInteger(d.blueprintRevision) ||
            Number(d.blueprintRevision) < 2 ||
            Number(d.blueprintRevision) > b.revision ||
            (d.sourceRawIds !== undefined &&
              (!Array.isArray(d.sourceRawIds) ||
                !d.sourceRawIds.every(
                  (rawId) => typeof rawId === 'string' && rawId.length > 0 && rawId.length <= 200,
                ))) ||
            Object.hasOwn(d, 'redacted')
          )
            return false;
          const row = b.decisions?.find(({ id }) => id === d.decisionId);
          if (
            !row ||
            row.verdict !== d.verdict ||
            row.action !== d.action ||
            row.scope !== d.scope ||
            row.rationale !== d.rationale ||
            !isDeepStrictEqual(row.verificationSource, source)
          )
            return false;
        }
      }
    }
    const managedIds = (b.verifications ?? []).flatMap(({ decision }) => (decision ? [decision.decisionId] : []));
    if (
      new Set(managedIds).size !== managedIds.length ||
      b.decisions?.some(
        (d) => Object.hasOwn(d, 'redacted') || (hasVerificationFields(d) && !managedIds.includes(d.id)),
      ) ||
      b.pains.some((p) => Object.hasOwn(p, 'evidenceRedacted') || !validGuardIds(p.sourceRawIds))
    )
      return false;
    validate(b);
    checkRefs(b, b);
    return true;
  } catch {
    return false;
  }
}

export class ProductBlueprintStore {
  private readonly dir: string;
  readonly queue = new SerialQueue();
  constructor(
    private readonly root: string,
    private readonly raws: Pick<RawStore, 'get' | 'list'> & Partial<Pick<RawStore, 'listSummaries'>>,
    private readonly wiki: Pick<WikiStore, 'get' | 'list'> & Partial<Pick<WikiStore, 'visibleCatalog'>>,
    private readonly work: Pick<WorkItemStore, 'get' | 'list'> & Partial<Pick<WorkItemStore, 'getStored'>>,
    private readonly metadata?: WorkspaceMetadata,
  ) {
    this.dir = path.join(root, 'product-blueprints');
  }
  private file(id: string) {
    return path.join(this.dir, `${id}.json`);
  }
  private async current(id: string) {
    const b = isUuid(id)
      ? await readJsonRecord(this.root, this.file(id), (v): v is Blueprint => validStored(v, id))
      : undefined;
    if (!b) throw new StorageError('PRODUCT_BLUEPRINT_NOT_FOUND', '没有找到产品构想。', 404);
    return b;
  }
  private assertSize(b: Blueprint) {
    if (Buffer.byteLength(`${JSON.stringify(b, null, 2)}\n`) > 2 * 1024 * 1024)
      throw new StorageError('PRODUCT_BLUEPRINT_TOO_LARGE', '构想超过 2 MiB。', 413);
  }
  private async save(b: Blueprint) {
    assertFormalWriteAllowed();
    this.assertSize(b);
    await writeJsonAtomic(this.file(b.id), b);
    this.metadata?.invalidate('blueprint_meta');
  }
  // Called by the insight transaction while holding the blueprint and work-item queues.
  async prepareInsightLink(
    id: string,
    baseRevision: number,
    updatedAt: string,
    businessRawIds: string[],
    workItemIds: string[],
    verification?: { pain: Blueprint['pains'][number]; entry: BlueprintVerification },
  ) {
    const blueprint = await this.revision(id, baseRevision);
    await this.checkStudioSources(blueprint);
    blueprint.links.rawIds = [...new Set([...blueprint.links.rawIds, ...businessRawIds])];
    blueprint.links.workItemIds = [
      ...new Set([
        ...blueprint.links.workItemIds,
        ...workItemIds,
        ...(verification ? [verification.entry.workItemId] : []),
      ]),
    ];
    if (verification) {
      blueprint.pains.push(verification.pain);
      (blueprint.verifications ??= []).push(verification.entry);
    }
    blueprint.revision++;
    blueprint.updatedAt = updatedAt;
    validate(blueprint);
    this.assertSize(blueprint);
    if (!validStored(blueprint, id)) invalid('构想验证的数据结构无效。');
    return { blueprint, commit: () => this.save(blueprint) };
  }

  private scanBlueprints() {
    const load = () =>
      scanProjectedRecords(
        this.dir,
        (v, file): v is Blueprint => validStored(v, path.basename(file, '.json')),
        this.root,
        (file, stamp, read) => {
          const project = async () => {
            const b = await read();
            return {
              id: b.id,
              title: b.title,
              oneLiner: b.oneLiner,
              status: b.status,
              updatedAt: b.updatedAt,
              revision: b.revision,
              batchAdoptions: b.batchAdoptions?.filter((x) => x.sources).map(({ sources }) => ({ sources })),
              weekly: weeklyBlueprintSummary(b),
              wikiIds: this.wikiSourceIds(b),
              workIds: b.links.workItemIds,
              lineageRawIds: [
                ...new Set([
                  ...b.links.rawIds,
                  ...blueprintGuardRawIds(b),
                  ...(b.verifications ?? []).flatMap(({ decision }) => decision?.sourceRawIds ?? []),
                  ...b.pains.flatMap(({ evidence }) => (evidence ? [evidence.rawId] : [])),
                ]),
              ],
              lineageWorkIds: [
                ...new Set([...b.links.workItemIds, ...(b.verifications ?? []).map(({ workItemId }) => workItemId)]),
              ],
            };
          };
          return this.metadata?.project('blueprint_meta', file, stamp, project) ?? project();
        },
      );
    return this.metadata?.list('blueprint_meta', [this.dir], load) ?? load();
  }
  private async checkStudioSources({ batchAdoptions }: { batchAdoptions?: { sources?: Blueprint['links'] }[] }) {
    const sources = batchAdoptions?.flatMap((r) => (r.sources ? [r.sources] : []));
    const rawIds = new Set(sources?.flatMap((s) => s.rawIds));
    for (const id of new Set(sources?.flatMap((s) => s.workItemIds))) {
      const work = await this.workForLineage(id);
      for (const rawId of workItemAllRawIds(work)) rawIds.add(rawId);
    }
    for (const id of rawIds) if (!(await this.raw(id)).raw) throw new SourcePolicyError('构想草稿的原文依据不可用。');
    for (const id of new Set(sources?.flatMap((s) => s.wikiIds)))
      if (!(await this.wikiDisplay(id)).available) throw new SourcePolicyError('构想草稿的 Wiki 依据不可用。');
  }
  async list() {
    const scan = await this.scanBlueprints();
    const visible: typeof scan.records = [];
    const hidden: { id: string; message: string }[] = [];
    for (const entry of scan.records) {
      try {
        await this.checkStudioSources(entry.value);
        visible.push(entry);
      } catch {
        hidden.push({ id: entry.value.id, message: '构想来源不可用。' });
      }
    }
    return {
      items: visible
        .map(({ value: b }) => ({
          id: b.id,
          title: b.title,
          oneLiner: b.oneLiner,
          status: b.status,
          updatedAt: b.updatedAt,
          revision: b.revision,
        }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      errors: [
        ...hidden,
        ...scan.issues.map((i) => ({
          id: path.basename(i.file, '.json'),
          message: `记录不可读取（${i.reason}），原文件已保留。`,
        })),
      ],
    };
  }
  private async raw(id: string): Promise<{ raw?: RawRecord; restricted: boolean }> {
    let raw: RawRecord | undefined;
    try {
      raw = await this.raws.get(id);
    } catch {
      return { restricted: true };
    }
    if (!raw) return { restricted: false };
    try {
      assertRawNotMeeting(raw);
      return { raw, restricted: false };
    } catch (e) {
      if (e instanceof SourcePolicyError) return { restricted: true };
      throw e;
    }
  }
  private wikiSourceIds(b: Blueprint) {
    return [...new Set([...b.links.wikiIds, ...b.personas.flatMap((p) => (p.wikiId ? [p.wikiId] : []))])];
  }
  private async wikiDisplay(id: string): Promise<SourceDisplay> {
    const page = await this.wiki.get(id);
    if (page) {
      try {
        await assertWikiSourcesAllowed(this.wiki, this.raws, page);
        return { id, available: true, title: page.title };
      } catch (error) {
        if (!(error instanceof SourcePolicyError) && (error as { code?: string }).code !== 'KNOWLEDGE_SOURCE_MISSING')
          throw error;
      }
    }
    return { id, available: false };
  }
  private workForLineage(id: string) {
    return this.work.getStored?.(id) ?? this.work.get(id);
  }

  private async workDisplay(id: string): Promise<SourceDisplay> {
    try {
      const item = await this.workForLineage(id);
      for (const rawId of workItemAllRawIds(item)) if (!(await this.raw(rawId)).raw) return { id, available: false };
      return { id, available: true, title: item.title };
    } catch (error) {
      if (error instanceof StorageError && error.status === 404) return { id, available: false };
      throw error;
    }
  }
  async searchIds() {
    const scan = await this.scanBlueprints();
    return scan.records.map(({ value }) => value.id);
  }
  async weeklySourceEntries() {
    const scan = await this.scanBlueprints();
    return {
      entries: scan.records.map(({ value }) => value).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      issueIds: scan.issues.map(({ file }) => path.basename(file, '.json')),
    };
  }
  async weeklySummaries(): Promise<Pick<WeeklyPlanSources, 'blueprints' | 'errors'>> {
    const scan = await this.scanBlueprints();
    const errors = scan.issues.map((issue) => {
      const id = path.basename(issue.file, '.json');
      return { id: isUuid(id) ? id : 'blueprints', message: '产品来源读取失败，无法全面评估风险。' };
    });
    const blueprints: WeeklyPlanSources['blueprints'] = [];
    const checkedWiki = new Set<string>(),
      checkedWork = new Set<string>();
    for (const { value: b } of scan.records.sort((a, b) => b.value.updatedAt.localeCompare(a.value.updatedAt))) {
      try {
        await this.checkStudioSources(b);
        // Raw availability only affects evidence display, which weekly plans do not expose.
        for (const id of b.wikiIds)
          if (!checkedWiki.has(id)) {
            await this.wikiDisplay(id);
            checkedWiki.add(id);
          }
        for (const id of b.workIds)
          if (!checkedWork.has(id)) {
            await this.workDisplay(id);
            checkedWork.add(id);
          }
        blueprints.push(b.weekly);
      } catch {
        errors.push({ id: b.id, message: '产品详情读取失败，无法全面评估风险。' });
      }
    }
    return { blueprints, errors };
  }
  private async sourceInfo(b: Blueprint) {
    const rawMap = new Map<string, { raw?: RawRecord; restricted: boolean }>();
    for (const id of new Set([...b.links.rawIds, ...b.pains.flatMap((p) => (p.evidence ? [p.evidence.rawId] : []))]))
      rawMap.set(id, await this.raw(id));
    const raw: SourceDisplay[] = b.links.rawIds.map((id) => ({
      id,
      available: !!rawMap.get(id)?.raw,
      ...(rawMap.get(id)?.raw ? { title: rawMap.get(id)!.raw!.title } : {}),
    }));
    const wiki = await Promise.all(this.wikiSourceIds(b).map((id) => this.wikiDisplay(id)));
    const workItems = await Promise.all(b.links.workItemIds.map((id) => this.workDisplay(id)));
    return { rawMap, sources: { raw, wiki, workItems } };
  }
  private async verificationRestricted(
    b: Blueprint,
    entry: BlueprintVerification,
    readRaw = (id: string) => this.raw(id),
  ) {
    const item = await this.workForLineage(entry.workItemId).catch(() => undefined);
    const fact = b.pains.find((p) => p.id === entry.result?.painId && p.kind === 'fact');
    const sourceRawIds = [
      ...new Set([
        ...(item ? workItemAllRawIds(item) : []),
        ...(entry.sourceRawIds ?? []),
        ...(b.pains.find((pain) => entry.source.kind === 'pain' && entry.source.id === pain.id)?.sourceRawIds ?? []),
        ...(fact?.sourceRawIds ?? []),
        ...(fact?.evidence ? [fact.evidence.rawId] : []),
        ...(entry.decision?.sourceRawIds ?? []),
      ]),
    ];
    const restricted =
      item?.kind !== 'product_analysis' || (await Promise.all(sourceRawIds.map(readRaw))).some(({ raw }) => !raw);
    return { restricted, item, fact, sourceRawIds };
  }
  private async painSourcesAvailable(pain: Blueprint['pains'][number]) {
    for (const id of pain.sourceRawIds ?? []) if (!(await this.raw(id)).raw) return false;
    return true;
  }

  private async detail(b: Blueprint): Promise<BlueprintDetail> {
    await this.checkStudioSources(b);
    const { rawMap, sources } = await this.sourceInfo(b);
    const invalidEvidence = new Set<string>();
    const projected = structuredClone(b);
    const restrictedFacts = new Set<string>();
    const restrictedWork = new Set<string>();
    const restrictedDecisions = new Set<string>();
    for (const entry of projected.verifications ?? []) {
      const { restricted, fact } = await this.verificationRestricted(
        b,
        entry,
        async (id) => rawMap.get(id) ?? this.raw(id),
      );
      if (!restricted) continue;
      entry.sourceRestricted = true;
      restrictedWork.add(entry.workItemId);
      if (fact) restrictedFacts.add(fact.id);
      if (entry.decision) {
        restrictedDecisions.add(entry.decision.decisionId);
        entry.decision = redactDecision(entry.decision);
      }
    }
    if (projected.decisions)
      projected.decisions = projected.decisions.map((d) => (restrictedDecisions.has(d.id) ? redactDecision(d) : d));
    sources.workItems = sources.workItems.map((item) =>
      restrictedWork.has(item.id) ? { id: item.id, available: false } : item,
    );
    for (const p of projected.pains) {
      if (!(await this.painSourcesAvailable(p))) {
        p.text = '';
        p.evidenceRedacted = true;
        if (p.evidence) p.evidence = { rawId: p.evidence.rawId };
        invalidEvidence.add(p.id);
      }
      if (p.kind === 'fact' && p.evidence) {
        const source = rawMap.get(p.evidence.rawId);
        if (
          !b.links.rawIds.includes(p.evidence.rawId) ||
          !source?.raw ||
          restrictedFacts.has(p.id) ||
          !source.raw.body.includes(p.evidence.quote ?? '')
        )
          invalidEvidence.add(p.id);
        if (!source?.raw || restrictedFacts.has(p.id)) {
          p.text = '';
          p.evidence = { rawId: p.evidence.rawId };
          p.evidenceRedacted = true;
        }
      }
    }
    return { blueprint: projected, checks: checksFor(b, invalidEvidence), sources };
  }
  async listPendingVerifications(): Promise<VerificationCandidate[]> {
    const scan = await this.scanBlueprints();
    if (scan.issues.length || scan.partial || scan.overflow) throw Error('Incomplete blueprint scan');
    const pending: VerificationCandidate[] = [];
    for (const { value } of scan.records) {
      let blueprint: Blueprint;
      try {
        blueprint = await this.getForAi(value.id);
      } catch {
        continue;
      }
      for (const verification of blueprint.verifications ?? []) {
        const { source, workItemId, result } = verification;
        if (result !== undefined || !blueprint.links.workItemIds.includes(workItemId)) continue;
        const { restricted, item } = await this.verificationRestricted(blueprint, verification);
        if (restricted || item?.kind !== 'product_analysis') continue;
        pending.push({
          blueprintId: blueprint.id,
          source,
          workItemId,
          title: item.title,
          updatedAt: item.updatedAt > blueprint.updatedAt ? item.updatedAt : blueprint.updatedAt,
          readyToBackfill: Boolean(item.analysis?.confirmedConclusions?.trim()),
        });
      }
    }
    return pending;
  }
  async get(id: string) {
    return this.detail(await this.current(id));
  }
  async getForAi(id: string, checkLinks?: (links: Blueprint['links']) => Promise<void>): Promise<Blueprint> {
    const b = await this.current(id);
    if (checkLinks) {
      for (const adoption of b.batchAdoptions ?? []) if (adoption.sources) await checkLinks(adoption.sources);
    } else {
      await this.checkStudioSources(b);
      for (const id of blueprintGuardRawIds(b))
        if (!(await this.raw(id)).raw) throw new SourcePolicyError('构想验证来源不可用。');
    }
    return b;
  }
  async aiAdoptions(id: string): Promise<BlueprintAiReceipt[]> {
    return (await this.current(id)).aiAdoptions ?? [];
  }
  async adoptAiItem(id: string, prepare: (detail: BlueprintDetail) => Promise<AiAdoption>) {
    return this.queue.run(async () => {
      const old = await this.current(id);
      const detail = await this.detail(old);
      const { receipt, apply } = await prepare(detail);
      if (!apply) return { detail, receipt };

      const next = structuredClone(old);
      apply(next);
      validate(next);
      checkRefs(next, old);
      if (receipt.target === 'pains') {
        const pain = next.pains.find((p) => p.id === receipt.id);
        if (pain?.kind === 'fact' && pain.evidence) await this.assertFactEvidence(next, pain.evidence);
      }
      (next.aiAdoptions ??= []).push(receipt);
      next.revision++;
      next.updatedAt = receipt.at;
      const result = await this.detail(next);
      await this.save(next);
      return { detail: result, receipt };
    });
  }
  async candidates(includeRestricted = false) {
    const restrictedRawIds: string[] = [];
    const raw = (await (this.raws.listSummaries?.({ strictScan: true }) ?? this.raws.list({ strictScan: true })))
      .filter((item) => {
        try {
          assertRawNotMeeting(item);
          return true;
        } catch (error) {
          if (error instanceof SourcePolicyError) {
            if (includeRestricted) restrictedRawIds.push(item.id);
            return false;
          }
          throw error;
        }
      })
      .map(({ id, title }) => ({ id, title }));
    const wiki: { id: string; title: string }[] = [];
    if (this.wiki.visibleCatalog) {
      for (const { page } of await this.wiki.visibleCatalog(true, true)) wiki.push({ id: page.id, title: page.title });
    } else
      for (const page of await this.wiki.list()) {
        try {
          await assertWikiSourcesAllowed(this.wiki, this.raws, page);
          wiki.push({ id: page.id, title: page.title });
        } catch (error) {
          if (!(error instanceof SourcePolicyError) && (error as { code?: string }).code !== 'KNOWLEDGE_SOURCE_MISSING')
            throw error;
        }
      }
    const workItems = (await this.work.list()).map(({ id, title }) => ({ id, title }));
    return { raw, wiki, workItems, ...(includeRestricted ? { restrictedRawIds } : {}) };
  }
  async create(input: unknown) {
    const v = record(input),
      now = new Date().toISOString();
    const b: Blueprint = {
      id: randomUUID(),
      revision: 1,
      createdAt: now,
      updatedAt: now,
      title: str(v.title, 120, '名称'),
      ...(v.seed === undefined ? {} : { seed: record(v.seed) }),
      oneLiner: v.oneLiner === undefined ? '' : str(v.oneLiner, 300, '一句话定义'),
      status: 'exploring',
      context: { background: '', businessGoal: '', constraints: '' },
      links: { rawIds: [], wikiIds: [], workItemIds: [] },
      personas: [],
      scenarios: [],
      pains: [],
      alternatives: [],
      values: [],
      features: [],
      vision: { northStar: '', targetScope: '', outOfScope: '', metrics: [], risks: [] },
      milestones: [],
    };
    validate(b);
    return this.queue.run(async () => {
      const detail = await this.detail(b);
      await this.save(b);
      return detail;
    });
  }
  private assertRevision(b: Blueprint, base: unknown) {
    if (!Number.isSafeInteger(base) || Number(base) < 1) invalid('请提供有效版本。');
    if (b.revision !== base)
      throw new StorageError('REVISION_CONFLICT', '构想已有更新，请重新读取。', 409, { currentRevision: b.revision });
  }
  private async revision(id: string, base: unknown) {
    const b = await this.current(id);
    this.assertRevision(b, base);
    return b;
  }
  async delete(id: string, base: unknown) {
    assertFormalWriteAllowed();
    return this.queue.run(async () => {
      await this.revision(id, base);
      await mkdir(path.join(this.dir, 'recycle'), { recursive: true });
      await rename(this.file(id), path.join(this.dir, 'recycle', `${id}.json`));
      this.metadata?.invalidate('blueprint_meta');
    });
  }
  private async assertFactEvidence(b: Blueprint, evidence: NonNullable<Blueprint['pains'][number]['evidence']>) {
    const source = await this.raw(evidence.rawId);
    if (!b.links.rawIds.includes(evidence.rawId) || !source.raw || !source.raw.body.includes(evidence.quote!))
      invalid('事实引文必须逐字来自已关联且可用的 Raw。');
  }
  async verificationQuotes(id: string, workItemId: string) {
    const blueprint = await this.current(id);
    await this.checkStudioSources(blueprint);
    if (
      !blueprint.links.workItemIds.includes(workItemId) ||
      !blueprint.verifications?.some((entry) => entry.workItemId === workItemId)
    )
      invalid('请选择此构想关联的验证事项。');
    const item = await this.work.get(workItemId);
    if (item.kind !== 'product_analysis') invalid('验证事项类型无效。');
    const conclusion = item.analysis.confirmedConclusions?.trim() ?? '';
    const terms = new Set(Array.from(conclusion.matchAll(/(?=([\p{L}\p{N}]{2}))/gu), (match) => match[1]));
    if (!terms.size) return { items: [] };
    const quotes = [];
    for (const rawId of blueprint.links.rawIds.filter((id) => item.rawIds.includes(id))) {
      const { raw } = await this.raw(rawId);
      if (!raw) continue;
      const sentences = raw.body.match(/[^。！？!?\r\n]+[。！？!?]?/gu) ?? [];
      const ranked = sentences
        .map((sentence) => {
          const quote = sentence.trim().slice(0, 500);
          const score = [...terms].reduce((sum, term) => sum + Number(quote.includes(term)), 0);
          return { rawId, quote, score };
        })
        .filter((row) => row.score > 0)
        .sort((a, b) => b.score - a.score);
      quotes.push(...ranked.slice(0, 2));
    }
    return { items: quotes.map(({ rawId, quote }) => ({ rawId, quote })) };
  }
  async createVerification(id: string, input: unknown, work: Pick<WorkItemStore, 'create'>) {
    assertFormalWriteAllowed();
    const v = record(input);
    const source = verificationSource(v.source);
    const { kind, id: sourceId } = source;
    if (!Number.isSafeInteger(v.baseRevision) || Number(v.baseRevision) < 1) invalid('请提供有效版本。');

    return this.queue.run(async () => {
      const b = await this.current(id);
      await this.checkStudioSources(b);
      const existing = b.verifications?.find((entry) => entry.source.kind === kind && entry.source.id === sourceId);
      if (existing && (await this.verificationRestricted(b, existing)).restricted)
        throw new SourcePolicyError('验证来源不可用。');
      if (existing && b.links.workItemIds.includes(existing.workItemId)) return this.detail(b);

      this.assertRevision(b, v.baseRevision);
      const value =
        kind === 'value' ? b.values.find((row) => row.id === sourceId && row.confidence === 'assumed') : undefined;
      const pain = kind === 'pain' ? b.pains.find((row) => row.id === sourceId && row.kind === 'question') : undefined;
      if (pain && !(await this.painSourcesAvailable(pain))) throw new SourcePolicyError('验证来源不可用。');
      const question = value?.advantage ?? pain?.text;
      if (!question?.trim()) invalid('请选择有内容的已保存价值假设或待验证痛点。');

      // A stable ID lets a retry find the same item if linking fails after the item is written.
      const hash = createHash('sha256').update(`blueprint-verification:${b.id}:${kind}:${sourceId}`).digest('hex');
      const workItemId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
      const verification: BlueprintVerification = existing ?? {
        source,
        workItemId,
        ...(pain?.sourceRawIds ? { sourceRawIds: pain.sourceRawIds } : {}),
      };
      if (!b.links.workItemIds.includes(verification.workItemId)) b.links.workItemIds.push(verification.workItemId);
      if (!existing) (b.verifications ??= []).push(verification);
      b.revision++;
      b.updatedAt = new Date().toISOString();
      validate(b);
      this.assertSize(b);

      const raws = await Promise.all(b.links.rawIds.map((rawId) => this.raw(rawId)));
      const label = kind === 'value' ? '价值假设' : '待验证痛点';
      const goal = `${label}：${question}${value ? `\n验证方式：${value.validation}` : ''}`;
      const item = await work.create(
        { kind: 'product_analysis', title: `验证${label}：${question.trim()}`.slice(0, 200), goal },
        {
          id: verification.workItemId,
          rawIds: raws.flatMap(({ raw }) => (raw ? [raw.id] : [])),
          guardRawIds: pain?.sourceRawIds,
        },
      );
      if (item.kind !== 'product_analysis') invalid('关联事项类型无效。');
      const detail = await this.detail(b);
      await this.save(b);
      return detail;
    });
  }
  async confirmVerification(id: string, input: unknown, work: Pick<WorkItemStore, 'withCurrentRevision'>) {
    const v = record(input);
    const source = verificationSource(v.source);
    const { workItemId, workItemRevision, rawId, severity } = v;
    if (!isUuid(workItemId) || !Number.isSafeInteger(workItemRevision) || Number(workItemRevision) < 1)
      invalid('请选择有效的来源事项版本。');
    if (!isUuid(rawId)) invalid('请选择依据 Raw。');
    if (severity !== 'high' && severity !== 'medium' && severity !== 'low') invalid('请选择事实痛点严重程度。');
    const quote = str(v.quote, 500, '引文');
    const text = str(v.text, 4000, '结论').trim();
    if (!quote.trim() || !text) invalid('请填写已确认结论和原文引文。');

    return this.queue.run(async () => {
      const b = await this.current(id);
      await this.checkStudioSources(b);
      const entry = b.verifications?.find(
        (row) => row.workItemId === workItemId && row.source.kind === source.kind && row.source.id === source.id,
      );
      if (!entry || !b.links.workItemIds.includes(workItemId)) invalid('请选择此构想关联的假设验证事项。');
      if ((await this.verificationRestricted(b, entry)).restricted) invalid('验证来源不可用。');
      if (!entry.result || v.baseRevision !== entry.result.blueprintRevision - 1)
        this.assertRevision(b, v.baseRevision);

      return work.withCurrentRevision(workItemId, Number(workItemRevision), async (item) => {
        if (item.kind !== 'product_analysis' || !item.analysis.confirmedConclusions?.includes(text))
          invalid('回填内容必须逐字来自该事项已保存的已确认结论。');
        if (!item.rawIds.includes(rawId)) invalid('事实依据须同时关联构想和该工作事项。');
        const evidence = { rawId, quote };
        if (entry.result) {
          const pain = b.pains.find((row) => row.id === entry.result!.painId);
          if (
            entry.result.workItemRevision !== workItemRevision ||
            pain?.kind !== 'fact' ||
            pain.text !== text ||
            pain.severity !== severity ||
            pain.evidence?.rawId !== rawId ||
            pain.evidence.quote !== quote
          )
            throw new StorageError('VERIFICATION_ALREADY_CONFIRMED', '该假设已有回填记录。', 409);
          await this.assertFactEvidence(b, evidence);
          return this.detail(b);
        }

        const original = source.kind === 'pain' ? b.pains.find((row) => row.id === source.id) : undefined;
        if (!original && (source.kind === 'pain' || !b.values.some((row) => row.id === source.id)))
          invalid('原假设已移除，无法回填事实。');
        const painId = randomUUID();
        b.pains.push({
          id: painId,
          text,
          kind: 'fact',
          severity,
          personaId: original?.personaId,
          scenarioId: original?.scenarioId,
          evidence,
        });
        b.revision++;
        entry.result = { painId, workItemRevision: item.revision, blueprintRevision: b.revision };
        b.updatedAt = new Date().toISOString();
        validate(b);
        const detail = await this.detail(b);
        await this.assertFactEvidence(b, evidence);
        await this.save(b);
        return detail;
      });
    });
  }
  async recordVerificationDecision(id: string, input: unknown) {
    assertFormalWriteAllowed();
    const v = record(input);
    const source = verificationSource(v.source);
    const { workItemId, baseRevision, verdict, action } = v;
    if (!isUuid(workItemId)) invalid('请选择有效的验证事项。');
    if (!Number.isSafeInteger(baseRevision) || Number(baseRevision) < 1) invalid('请提供有效版本。');
    if (typeof verdict !== 'string' || !Object.hasOwn(verificationVerdictLabels, verdict)) invalid('请选择验证判断。');
    if (typeof action !== 'string' || !Object.hasOwn(verificationActionLabels, action)) invalid('请选择产品决策。');
    const rationale = str(typeof v.rationale === 'string' ? v.rationale.trim() : v.rationale, 4000, '决策理由');
    const scope =
      v.scope === undefined
        ? undefined
        : str(typeof v.scope === 'string' ? v.scope.trim() : v.scope, 1000, '适用范围') || undefined;
    if (!rationale) invalid('请填写决策理由。');

    return this.queue.run(async () => {
      const b = await this.current(id);
      await this.checkStudioSources(b);
      const entry = b.verifications?.find(
        (row) => row.workItemId === workItemId && row.source.kind === source.kind && row.source.id === source.id,
      );
      if (!entry || !b.links.workItemIds.includes(workItemId)) invalid('请选择此构想关联的假设验证事项。');
      const question =
        source.kind === 'value'
          ? b.values.find((row) => row.id === source.id)?.advantage
          : b.pains.find((row) => row.id === source.id)?.text;
      if (question === undefined) invalid('原假设已移除，无法记录验证决策。');
      const { restricted, fact, sourceRawIds } = await this.verificationRestricted(b, entry);
      if (restricted) invalid('关联来源受限或不可用，禁止基于受限来源写入。');
      if (verdict !== 'insufficient') {
        if (!fact?.evidence) invalid('请先回填有效事实，或记录为证据不足。');
        await this.assertFactEvidence(b, fact.evidence);
      }

      const previous = entry.decision;
      if (
        previous &&
        (baseRevision === b.revision || baseRevision === previous.blueprintRevision - 1) &&
        previous.verdict === verdict &&
        previous.scope === scope &&
        previous.action === action &&
        previous.rationale === rationale
      )
        return this.detail(b);
      this.assertRevision(b, baseRevision);

      const decidedAt = new Date().toISOString();
      b.revision++;
      const fields = {
        verdict: verdict as VerificationVerdict,
        action: action as VerificationDecisionAction,
        rationale,
        ...(scope ? { scope } : {}),
      };
      entry.decision = {
        decisionId: previous?.decisionId ?? randomUUID(),
        ...fields,
        sourceRawIds,
        decidedAt,
        blueprintRevision: b.revision,
      };
      const decisions = (b.decisions ??= []);
      const row: BlueprintDecision = {
        id: entry.decision.decisionId,
        title: ('验证决策：' + question.trim()).slice(0, 120),
        verificationSource: source,
        ...fields,
      };
      const index = decisions.findIndex(({ id }) => id === row.id);
      if (index < 0) decisions.push(row);
      else decisions[index] = row;
      b.updatedAt = decidedAt;
      validate(b);
      this.assertSize(b);
      const detail = await this.detail(b);
      await this.save(b);
      return detail;
    });
  }
  async update(id: string, input: unknown) {
    const v = record(input);
    return this.queue.run(async () => {
      const old = await this.revision(id, v.baseRevision),
        b = structuredClone(old);
      const data = structuredClone(v.data);
      const section = v.section;
      if (section === 'document') {
        const fields = record(data);
        for (const key of [
          'title',
          'oneLiner',
          'status',
          'context',
          'links',
          'personas',
          'scenarios',
          'pains',
          'alternatives',
          'values',
          'features',
          'vision',
          'milestones',
          'seed',
          'businessLogic',
          'modules',
          'dataModel',
          'decisions',
        ] as const) {
          if (Object.hasOwn(fields, key)) Object.assign(b, { [key]: fields[key] });
        }
      } else if (section === 'background') {
        const d = record(data),
          meta = record(d.meta);
        b.title = meta.title as string;
        b.oneLiner = meta.oneLiner as string;
        b.status = meta.status as Blueprint['status'];
        b.context = d.context as Blueprint['context'];
        b.links = d.links as Blueprint['links'];
      } else if (section === 'meta') {
        const d = record(data);
        b.title = d.title as string;
        b.oneLiner = d.oneLiner as string;
        b.status = d.status as Blueprint['status'];
      } else if (section === 'users') {
        const d = record(data);
        b.personas = d.personas as Blueprint['personas'];
        b.scenarios = d.scenarios as Blueprint['scenarios'];
        b.pains = d.pains as Blueprint['pains'];
        b.alternatives = d.alternatives as Blueprint['alternatives'];
      } else if (section === 'concept') {
        const d = record(data);
        b.vision = d.vision as Blueprint['vision'];
        b.milestones = d.milestones as Blueprint['milestones'];
      } else if (
        typeof section === 'string' &&
        [
          'context',
          'links',
          'personas',
          'scenarios',
          'pains',
          'alternatives',
          'values',
          'features',
          'vision',
          'milestones',
        ].includes(section)
      )
        (b as unknown as Record<string, unknown>)[section] = data;
      else invalid('保存区无效。');
      return this.saveDocument(b, old);
    });
  }
  async adoptBatch(
    id: string,
    runId: string,
    baseRevision: number,
    itemIds: string[],
    loadItems: () => Promise<{ items: BlueprintProposal[]; baseRevision: number; sources: Blueprint['links'] }>,
  ) {
    if (
      !isUuid(runId) ||
      !Array.isArray(itemIds) ||
      !itemIds.length ||
      itemIds.length > 200 ||
      !itemIds.every(isUuid) ||
      new Set(itemIds).size !== itemIds.length
    )
      invalid('请选择有效草稿条目。');
    return this.queue.run(async () => {
      const old = await this.current(id);
      const run = await loadItems();
      const previous = old.batchAdoptions?.filter((r) => r.runId === runId) ?? [];
      const pending = itemIds.filter((item) => !previous.some((r) => r.itemId === item));
      const map = Object.fromEntries(previous.filter((r) => r.key && r.targetId).map((r) => [r.key!, r.targetId!]));
      if (!pending.length) return { ...(await this.detail(old)), idMap: map };
      this.assertRevision(old, previous.at(-1)?.revision ?? run.baseRevision);
      this.assertRevision(old, baseRevision);
      const b = structuredClone(old);
      for (const k of ['rawIds', 'wikiIds', 'workItemIds'] as const)
        b.links[k] = [...new Set([...b.links[k], ...run.sources[k]])];
      const receipts = (b.batchAdoptions ??= []);
      for (const itemId of pending) {
        const item = run.items.find((p) => p.id === itemId);
        if (!item) invalid('草稿条目不可采纳。');
        const key = applyProposal(b, item);
        receipts.push({
          runId,
          itemId,
          revision: old.revision + 1,
          ...(!previous.length && itemId === pending[0] ? { sources: run.sources } : {}),
          ...(key ? { key } : {}),
        });
      }
      return this.saveDocument(b, old, map);
    });
  }
  private async saveDocument(b: Blueprint, old: Blueprint, priorMap: Record<string, string> = {}) {
    const idMap: Record<string, string> = Object.assign(Object.create(null), priorMap);
    const keys = new Set<string>();
    for (const key of collections) {
      const list = array(
        key === 'metrics' || key === 'risks' ? record(b.vision)[key] : (b as unknown as Record<string, unknown>)[key],
        rules[key].limit,
        key,
      );
      for (const item of list) {
        const r = record(item);
        if (typeof r.id !== 'string') invalid('条目 ID 无效。');
        if (r.id.startsWith('new:')) {
          if (!/^new:[A-Za-z0-9_-]{1,64}$/.test(r.id) || keys.has(r.id) || Object.hasOwn(idMap, r.id))
            invalid('临时 ID 无效或重复。');
          keys.add(r.id);
          idMap[r.id] = randomUUID();
          r.id = idMap[r.id];
        } else if (!rows(old, key).some((x) => x.id === r.id)) invalid('已有条目 ID 不属于此构想。');
      }
    }
    for (const key of collections)
      for (const row of rows(b, key))
        for (const field of Object.keys(refs)) {
          const val = row[field];
          if (typeof val === 'string' && idMap[val]) row[field] = idMap[val];
          else if (Array.isArray(val)) row[field] = val.map((x) => (typeof x === 'string' && idMap[x] ? idMap[x] : x));
        }
    remapDesign(b, old, idMap);
    const verifications = new Map(
      (old.verifications ?? []).flatMap((entry) =>
        entry.decision ? [[entry.decision.decisionId, entry] as const] : [],
      ),
    );
    const remaining = new Set(verifications.keys());
    if (b.decisions) {
      for (const [index, decision] of b.decisions.entries()) {
        const entry = verifications.get(decision.id);
        if (!entry) {
          if (hasVerificationFields(decision) || Object.hasOwn(decision, 'redacted'))
            invalid('验证决策只能通过假设验证操作记录。');
          continue;
        }
        const before = old.decisions!.find((row) => row.id === decision.id)!;
        if (!remaining.delete(decision.id)) invalid('验证决策不能重复。');
        if (decision.redacted) {
          if (!(await this.verificationRestricted(old, entry)).restricted) invalid('依据状态已变化，请重新读取。');
          if (!isDeepStrictEqual(decision, redactDecision(before))) invalid('验证决策不能手动修改。');
        } else if (!isDeepStrictEqual(decision, before)) invalid('验证决策不能手动修改。');
        b.decisions[index] = before;
      }
    }
    if (remaining.size) invalid('验证决策不能手动删除。');
    for (const receipt of b.batchAdoptions ?? [])
      if (receipt.key && !receipt.targetId) receipt.targetId = idMap[receipt.key] ?? receipt.key;
    for (const before of old.pains)
      if (before.sourceRawIds?.length && !b.pains.some((pain) => pain.id === before.id))
        invalid('带有验证来源的痛点不能手动移除。');
    for (const p of b.pains) {
      const before = old.pains.find((x) => x.id === p.id);
      const entry = old.verifications?.find((row) => row.result?.painId === p.id);
      if (before?.sourceRawIds) p.sourceRawIds = before.sourceRawIds;
      else delete p.sourceRawIds;
      if (p.evidenceRedacted && before?.sourceRawIds?.length) {
        if (p.kind !== before.kind || p.text !== '' || (await this.painSourcesAvailable(before)))
          invalid('受限条目的依据状态已变化，请重新读取。');
        p.text = before.text;
        p.evidence = before.evidence;
        delete p.evidenceRedacted;
      }
      if (p.evidenceRedacted) {
        if (
          !before?.evidence ||
          p.kind !== before.kind ||
          p.text !== '' ||
          !isDeepStrictEqual(p.evidence, { rawId: before.evidence.rawId })
        )
          invalid('受限事实不能手动修改。');
        if (
          (await this.raw(before.evidence.rawId)).raw &&
          !(entry && (await this.verificationRestricted(old, entry)).restricted)
        )
          invalid('依据状态已变化，请重新读取。');
        p.text = before.text;
        p.evidence = before.evidence;
      }
      if (
        entry &&
        (!before || p.kind !== before.kind || p.text !== before.text || !isDeepStrictEqual(p.evidence, before.evidence))
      )
        invalid('验证回填事实的类型、正文和引文不能手动修改。');
      delete p.evidenceRedacted;
    }
    validate(b);
    checkRefs(b, old);
    for (const [kind, ids, prior] of [
      ['raw', b.links.rawIds, old.links.rawIds],
      ['wiki', b.links.wikiIds, old.links.wikiIds],
      ['work', b.links.workItemIds, old.links.workItemIds],
    ] as const)
      for (const sourceId of ids)
        if (!prior.includes(sourceId)) {
          if (kind === 'raw') {
            if (!(await this.raw(sourceId)).raw) invalid('所选 Raw 来源不可用。');
          } else if (kind === 'wiki') {
            if (!(await this.wiki.get(sourceId))) invalid('所选 Wiki 不存在。');
          } else {
            try {
              await this.work.get(sourceId);
            } catch (e) {
              if (e instanceof StorageError && e.status === 404) invalid('所选工作事项不存在。');
              throw e;
            }
          }
        }
    for (const p of b.personas)
      if (
        p.wikiId &&
        !old.personas.some((x) => x.id === p.id && x.wikiId === p.wikiId) &&
        !(await this.wiki.get(p.wikiId))
      )
        invalid('角色关联的 Wiki 不存在。');
    for (const p of b.pains)
      if (p.kind === 'fact' && p.evidence) {
        const previous = old.pains.find((x) => x.id === p.id);
        const unchanged =
          previous?.kind === 'fact' &&
          previous.evidence?.rawId === p.evidence.rawId &&
          previous.evidence.quote === p.evidence.quote;
        if (!unchanged) await this.assertFactEvidence(b, p.evidence);
      }
    b.revision++;
    b.updatedAt = new Date().toISOString();
    const detail = await this.detail(b);
    await this.save(b);
    return { ...detail, idMap };
  }
}
