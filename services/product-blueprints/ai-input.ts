import { validateSchema, type JsonSchemaNode } from '../llm/schema-validator.ts';
import { assertRawNotMeeting } from '../meeting/source-policy.ts';
import type { RawStore } from '../raw/store.ts';
import { StorageError } from '../storage/files.ts';
import { isUuid } from '../storage/record-validators.ts';
import { validWeekKey } from '../weekly-plans/week.ts';
import { blueprintAiCapabilities, type BlueprintAiInput, type BlueprintAiRequest } from './ai-types.ts';
import type { Blueprint } from './types.ts';

export const MAX_AI_ITEMS = 8;
const MAX_RAW_BYTES = 128 * 1024;
export const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const text = (maxLength: number, minLength = 0): JsonSchemaNode => ({ type: 'string', minLength, maxLength });
export const choice = (...values: string[]): JsonSchemaNode => ({ type: 'string', enum: values });
export const array = (items: JsonSchemaNode, maxItems: number, minItems = 0): JsonSchemaNode => ({
  type: 'array',
  items,
  minItems,
  maxItems,
});
export const object = (properties: Record<string, JsonSchemaNode>, optional: string[] = []): JsonSchemaNode => ({
  type: 'object',
  properties: Object.assign(Object.create(null) as Record<string, JsonSchemaNode>, properties),
  required: Object.keys(properties).filter((key) => !optional.includes(key)),
  additionalProperties: false,
});
export const uuid = text(36, 36);
export const conceptProperties = {
  oneLiner: text(300),
  background: text(4000),
  businessGoal: text(4000),
  constraints: text(4000),
  northStar: text(4000),
  targetScope: text(4000),
  outOfScope: text(4000),
};
export const featurePriority = choice('must', 'should', 'could', 'wont');
export const featurePhase = choice('mvp', 'v1', 'later');

const sourceKeys = {
  extract_roles_pains: ['rawIds'],
  challenge_value: ['valueIds'],
  derive_features: ['valueIds'],
  draft_blueprint: ['rawIds'],
  draft_weekly_tasks: ['featureIds', 'milestoneIds', 'weeks'],
};
const invalid = (message: string) => new StorageError('INVALID_BLUEPRINT_AI_INPUT', message, 400);

export function blueprintAiRequest(value: unknown): BlueprintAiRequest {
  if (!isRecord(value) || !blueprintAiCapabilities.some((capability) => capability === value.capability)) {
    throw invalid('请选择有效的 AI 草稿能力。');
  }
  const input = value as BlueprintAiRequest;
  if (!Number.isSafeInteger(input.baseRevision) || input.baseRevision < 1) {
    throw invalid('请提供构想的已保存版本。');
  }
  if (
    Object.keys(value).some((key) => !['baseRevision', 'capability', ...sourceKeys[input.capability]].includes(key))
  ) {
    throw invalid('当前能力只接受对应的来源 ID 和计划周。');
  }
  for (const field of ['rawIds', 'valueIds', 'featureIds', 'milestoneIds', 'weeks'] as const) {
    const items = input[field];
    if (items === undefined) continue;
    if (
      !Array.isArray(items) ||
      items.length > MAX_AI_ITEMS ||
      new Set(items).size !== items.length ||
      !items.every(field === 'weeks' ? validWeekKey : isUuid)
    ) {
      throw invalid('请选择至多 8 条不同的来源或有效的 ISO 周。');
    }
  }
  if (input.capability === 'extract_roles_pains' && !input.rawIds?.length) throw invalid('请选择至少一条关联 Raw。');
  if (input.capability === 'challenge_value' && input.valueIds?.length !== 1) throw invalid('请选择一条价值。');
  if (input.capability === 'derive_features' && !input.valueIds?.length) throw invalid('请选择至少一条已验证价值。');
  if (input.capability === 'draft_weekly_tasks' && (input.weeks?.length ?? 0) < 2)
    throw invalid('请选择至少两个不同的 ISO 周。');
  return input;
}

export async function loadAiRaw(read: Pick<RawStore, 'get'>, id: string) {
  const raw = await read.get(id).catch(() => undefined);
  if (!raw) throw new StorageError('BLUEPRINT_AI_RAW_UNAVAILABLE', '所选 Raw 已不存在或不可读取。', 409);
  assertRawNotMeeting(raw);
  return { id, title: raw.title, body: raw.body };
}

export async function projectBlueprintAiInput(
  blueprint: Blueprint,
  request: BlueprintAiRequest,
  raws: Pick<RawStore, 'get'>,
): Promise<BlueprintAiInput> {
  const { id, title, oneLiner } = blueprint;
  const input: BlueprintAiInput = { capability: request.capability, blueprint: { id, title } };
  if (request.capability === 'draft_blueprint') {
    const { background, businessGoal, constraints } = blueprint.context;
    const { northStar, targetScope, outOfScope } = blueprint.vision;
    Object.assign(input.blueprint, {
      oneLiner,
      background,
      businessGoal,
      constraints,
      northStar,
      targetScope,
      outOfScope,
    });
  }
  if (request.rawIds?.length) {
    input.raws = [];
    let rawBytes = 0;
    for (const rawId of request.rawIds) {
      if (!blueprint.links.rawIds.includes(rawId)) throw invalid('只能选择该构想已关联的 Raw。');
      const raw = await loadAiRaw(raws, rawId);
      rawBytes += Buffer.byteLength(raw.body, 'utf8');
      if (rawBytes > MAX_RAW_BYTES) {
        throw new StorageError('BLUEPRINT_AI_INPUT_TOO_LARGE', '所选 Raw 原文合计超过 128 KiB，请减少本轮资料。', 413);
      }
      input.raws.push(raw);
    }
  }
  if (request.valueIds?.length) {
    input.values = request.valueIds.map((valueId) => {
      const value = blueprint.values.find(({ id }) => id === valueId);
      if (!value) throw invalid('只能选择该构想已保存的价值。');
      const { advantage, confidence, validation } = value;
      if (request.capability === 'derive_features' && confidence !== 'verified')
        throw invalid('功能草稿只接受已验证价值。');
      return { id: value.id, advantage, confidence, validation };
    });
  }
  if (request.capability === 'draft_weekly_tasks') {
    input.blueprint.oneLiner = oneLiner;
    input.weeks = request.weeks;
    if (request.featureIds?.length)
      input.features = request.featureIds.map((featureId) => {
        const feature = blueprint.features.find(({ id }) => id === featureId);
        if (!feature) throw invalid('只能选择该构想已保存的功能。');
        const { id, title, description, priority, phase } = feature;
        return { id, title, description, priority, phase };
      });
    if (request.milestoneIds?.length)
      input.milestones = request.milestoneIds.map((milestoneId) => {
        const milestone = blueprint.milestones.find(({ id }) => id === milestoneId);
        if (!milestone) throw invalid('只能选择该构想已保存的里程碑。');
        const { id, title, targetWeek, deliverable } = milestone;
        return { id, title, targetWeek, deliverable };
      });
  }
  return input;
}

const blueprintIdentity = { id: uuid, title: text(120, 1) };
const rawSchema = array(object({ id: uuid, title: { type: 'string' }, body: { type: 'string' } }), MAX_AI_ITEMS, 1);
const valueProperties = { id: uuid, advantage: text(4000), validation: text(4000) };
const inputSchemas: Record<BlueprintAiRequest['capability'], JsonSchemaNode> = {
  extract_roles_pains: object({
    capability: choice('extract_roles_pains'),
    blueprint: object(blueprintIdentity),
    raws: rawSchema,
  }),
  challenge_value: object({
    capability: choice('challenge_value'),
    blueprint: object(blueprintIdentity),
    values: array(object({ ...valueProperties, confidence: choice('verified', 'assumed') }), 1, 1),
  }),
  derive_features: object({
    capability: choice('derive_features'),
    blueprint: object(blueprintIdentity),
    values: array(object({ ...valueProperties, confidence: choice('verified') }), MAX_AI_ITEMS, 1),
  }),
  draft_blueprint: object(
    {
      capability: choice('draft_blueprint'),
      blueprint: object({ ...blueprintIdentity, ...conceptProperties }),
      raws: rawSchema,
    },
    ['raws'],
  ),
  draft_weekly_tasks: object(
    {
      capability: choice('draft_weekly_tasks'),
      blueprint: object({ ...blueprintIdentity, oneLiner: text(300) }),
      weeks: array(text(8, 8), MAX_AI_ITEMS, 2),
      features: array(
        object({ id: uuid, title: text(120), description: text(4000), priority: featurePriority, phase: featurePhase }),
        MAX_AI_ITEMS,
        1,
      ),
      milestones: array(
        object({ id: uuid, title: text(120), targetWeek: text(500), deliverable: text(4000) }),
        MAX_AI_ITEMS,
        1,
      ),
    },
    ['features', 'milestones'],
  ),
};

export function validBlueprintAiInput(
  value: unknown,
  blueprintId: string,
  capability: BlueprintAiRequest['capability'],
): value is BlueprintAiInput {
  if (validateSchema(value, inputSchemas[capability]).length) return false;
  const input = value as BlueprintAiInput;
  return (
    input.blueprint.id === blueprintId &&
    [input.raws, input.values, input.features, input.milestones].every(
      (sources) =>
        !sources ||
        (sources.every(({ id }) => isUuid(id)) && new Set(sources.map(({ id }) => id)).size === sources.length),
    ) &&
    (!input.weeks || (input.weeks.every(validWeekKey) && new Set(input.weeks).size === input.weeks.length))
  );
}
