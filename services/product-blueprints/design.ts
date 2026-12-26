import { randomUUID } from 'node:crypto';
import { validateSchema, type JsonSchemaNode } from '../llm/schema-validator.ts';
import { isUuid } from '../storage/record-validators.ts';
import { StorageError } from '../storage/files.ts';
import type { Blueprint, BlueprintProposal } from './types.ts';
import { verificationActionLabels, verificationVerdictLabels } from './verification.ts';

const short: JsonSchemaNode = { type: 'string', minLength: 1, maxLength: 120 };
const text: JsonSchemaNode = { type: 'string', maxLength: 4000 };
const list = (items: JsonSchemaNode, maxItems = 100): JsonSchemaNode => ({ type: 'array', items, maxItems });
const obj = (properties: Record<string, JsonSchemaNode>, required: string[] = []): JsonSchemaNode => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const flow = obj(
  {
    id: short,
    name: short,
    nodes: list(
      obj({ id: short, label: short, featureIds: list(short, 200), painIds: list(short, 200) }, ['id', 'label']),
      200,
    ),
    edges: list(obj({ from: short, to: short, label: text }, ['from', 'to']), 500),
  },
  ['id', 'name', 'nodes', 'edges'],
);
const designSchema = obj({
  seed: obj({ brief: { type: 'string', maxLength: 12000 }, researchQuestions: list(text) }),
  modules: list(obj({ id: short, name: short, summary: text }, ['id', 'name'])),
  businessLogic: obj({
    coreFlows: list(flow),
    stateMachines: list(flow),
    systemBoundaries: list(obj({ id: short, name: short, description: text }, ['id', 'name', 'description'])),
  }),
  dataModel: obj({ entities: list(obj({ id: short, name: short, fields: list(text) }, ['id', 'name', 'fields'])) }),
  decisions: list(
    obj(
      {
        id: short,
        title: short,
        rationale: text,
        verificationSource: obj({ kind: { type: 'string', enum: ['pain', 'value'] }, id: short }, ['kind', 'id']),
        verdict: { type: 'string', enum: Object.keys(verificationVerdictLabels) },
        scope: { type: 'string', maxLength: 1000 },
        action: { type: 'string', enum: Object.keys(verificationActionLabels) },
        redacted: { type: 'boolean' },
      },
      ['id', 'title', 'rationale'],
    ),
  ),
  batchAdoptions: list(
    obj(
      {
        runId: short,
        itemId: short,
        key: short,
        targetId: short,
        revision: { type: 'integer', minimum: 1 },
        sources: obj({ rawIds: list(short, 5000), wikiIds: list(short, 5000), workItemIds: list(short, 5000) }, [
          'rawIds',
          'wikiIds',
          'workItemIds',
        ]),
      },
      ['runId', 'itemId', 'revision'],
    ),
    10000,
  ),
});
const featureFields = obj({
  moduleId: short,
  userStory: text,
  trigger: text,
  interactionFlow: list(text),
  businessRules: list(text),
  edgeCases: list(text),
  acceptanceCriteria: list(text),
  assumptionDriven: { type: 'boolean' },
});
function invalid(message: string): never {
  throw new StorageError('INVALID_PRODUCT_BLUEPRINT', message, 400);
}
function checkFields(value: object, schema: JsonSchemaNode) {
  const fields = Object.fromEntries(Object.entries(value).filter(([key]) => Object.hasOwn(schema.properties!, key)));
  const [error] = validateSchema(fields, schema);
  if (error) invalid(error);
}

export function hasVerificationFields(decision: object) {
  return ['verificationSource', 'verdict', 'scope', 'action'].some((key) => Object.hasOwn(decision, key));
}

export function designRows(b: Blueprint) {
  return [
    b.modules ?? [],
    b.businessLogic?.coreFlows ?? [],
    b.businessLogic?.stateMachines ?? [],
    b.businessLogic?.systemBoundaries ?? [],
    b.dataModel?.entities ?? [],
    b.decisions ?? [],
  ];
}

export function validateDesign(b: Blueprint, ids: Set<string>) {
  checkFields(b, designSchema);
  for (const group of designRows(b))
    for (const row of group) {
      if (!isUuid(row.id) || ids.has(row.id)) invalid('设计条目 ID 无效或重复。');
      ids.add(row.id);
    }
  for (const feat of b.features) {
    checkFields(feat, featureFields);
    if (feat.moduleId && !b.modules?.some((m) => m.id === feat.moduleId)) invalid('关联模块不存在。');
  }
  for (const g of [...(b.businessLogic?.coreFlows ?? []), ...(b.businessLogic?.stateMachines ?? [])]) {
    const local = new Set(g.nodes.map((n) => n.id));
    if (local.size !== g.nodes.length || g.edges.some((e) => !local.has(e.from) || !local.has(e.to)))
      invalid('流程节点重复或连线端点不存在。');
    for (const n of g.nodes)
      if (
        n.featureIds?.some((id) => !b.features.some((f) => f.id === id)) ||
        n.painIds?.some((id) => !b.pains.some((p) => p.id === id))
      )
        invalid('流程引用的功能或痛点不存在。');
  }
  const receipts = new Set<string>();
  for (const r of b.batchAdoptions ?? []) {
    const key = r.runId + '/' + r.itemId;
    if (!isUuid(r.runId) || !isUuid(r.itemId) || receipts.has(key) || (r.targetId && !isUuid(r.targetId)))
      invalid('批量采纳回执无效。');
    receipts.add(key);
  }
}

export function remapDesign(b: Blueprint, old: Blueprint, map: Record<string, string>) {
  checkFields(b, designSchema);
  const prior = designRows(old);
  for (const [i, rows] of designRows(b).entries())
    for (const row of rows) {
      if (typeof row.id === 'string' && /^new:[A-Za-z0-9_-]{1,64}$/.test(row.id)) {
        if (map[row.id]) invalid('临时 ID 重复。');
        row.id = map[row.id] = randomUUID();
      } else if (!prior[i].some((r) => r.id === row.id)) invalid('设计条目 ID 不属于此构想。');
    }
  for (const f of b.features) if (f.moduleId && Object.hasOwn(map, f.moduleId)) f.moduleId = map[f.moduleId];
  for (const g of [...(b.businessLogic?.coreFlows ?? []), ...(b.businessLogic?.stateMachines ?? [])])
    for (const n of g.nodes) {
      if (n.featureIds) n.featureIds = n.featureIds.map((id) => (Object.hasOwn(map, id) ? map[id] : id));
      if (n.painIds) n.painIds = n.painIds.map((id) => (Object.hasOwn(map, id) ? map[id] : id));
    }
}

// Apply to the clone only; the store validates the complete graph before writing.
export function applyProposal(b: Blueprint, item: BlueprintProposal) {
  const d = structuredClone(item.data);
  if (item.kind === 'positioning') {
    if (d.oneLiner !== undefined) b.oneLiner = d.oneLiner as string;
    for (const k of ['background', 'businessGoal', 'constraints'] as const)
      if (d[k] !== undefined) b.context[k] = d[k] as string;
    return;
  }
  if (item.kind === 'question') {
    ((b.seed ??= {}).researchQuestions ??= []).push(d.text as string);
    return;
  }
  let group: { id: string }[];
  switch (item.kind) {
    case 'persona':
      group = b.personas;
      break;
    case 'scenario':
      group = b.scenarios;
      break;
    case 'pain':
      delete d.sourceRawIds;
      group = b.pains;
      break;
    case 'value':
      group = b.values;
      break;
    case 'module':
      group = b.modules ??= [];
      break;
    case 'feature':
      group = b.features;
      break;
    case 'flow':
      group = (b.businessLogic ??= {}).coreFlows ??= [];
      break;
    case 'stateMachine':
      group = (b.businessLogic ??= {}).stateMachines ??= [];
      break;
    case 'boundary':
      group = (b.businessLogic ??= {}).systemBoundaries ??= [];
      break;
    case 'entity':
      group = (b.dataModel ??= {}).entities ??= [];
      break;
    case 'decision':
      group = b.decisions ??= [];
      break;
    default:
      invalid('草稿条目类型无效。');
  }
  const id = d.id ?? 'new:' + item.id;
  if (typeof id !== 'string') invalid('草稿目标 ID 无效。');
  if (
    item.kind === 'decision' &&
    (hasVerificationFields(d) ||
      Object.hasOwn(d, 'redacted') ||
      b.verifications?.some(({ decision }) => decision?.decisionId === id) ||
      group.some((row) => row.id === id && hasVerificationFields(row)))
  )
    invalid('验证决策只能通过假设验证操作记录。');
  const existing = group.find((r) => r.id === id);
  if (existing && !id.startsWith('new:')) Object.assign(existing, d);
  else group.push({ ...d, id });
  if (item.kind === 'pain' && d.kind === 'fact') {
    const evidence = d.evidence as { rawId?: string } | undefined;
    if (evidence?.rawId && !b.links.rawIds.includes(evidence.rawId)) b.links.rawIds.push(evidence.rawId);
  }
  return id;
}
