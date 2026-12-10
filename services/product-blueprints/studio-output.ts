import { array, choice, featurePhase, featurePriority, object, text } from './ai-input.ts';
import { validateSchema, type JsonSchemaNode } from '../llm/schema-validator.ts';
import type { BlueprintProposal } from './types.ts';

const ref = text(80, 1),
  title = text(120, 1),
  prose = text(4000),
  refs = array(ref, 200),
  lines = array(prose, 100);
const node = object({ id: ref, label: title, featureIds: refs, painIds: refs }, ['featureIds', 'painIds']);
const edge = object({ from: ref, to: ref, label: title }, ['label']);
const flow = object({ id: ref, name: title, nodes: array(node, 200, 1), edges: array(edge, 500) });
const fields: Record<BlueprintProposal['kind'], JsonSchemaNode> = {
  positioning: object({ oneLiner: text(300), background: prose, businessGoal: prose, constraints: prose }, [
    'oneLiner',
    'background',
    'businessGoal',
    'constraints',
  ]),
  persona: object(
    {
      id: ref,
      name: title,
      side: choice('internal', 'external'),
      relations: array(choice('decision_maker', 'user', 'affected', 'payer'), 4),
      profile: prose,
      frequency: text(500),
      wikiId: ref,
    },
    ['wikiId'],
  ),
  scenario: object({ id: ref, personaId: ref, when: text(500), task: text(500), outcome: text(500) }, ['personaId']),
  pain: object(
    {
      id: ref,
      text: prose,
      personaId: ref,
      scenarioId: ref,
      kind: choice('fact', 'inference', 'question'),
      severity: choice('high', 'medium', 'low'),
      evidence: object({ rawId: text(80), quote: prose }, ['rawId', 'quote']),
    },
    ['personaId', 'scenarioId', 'evidence'],
  ),
  value: object({
    id: ref,
    personaIds: refs,
    painIds: refs,
    advantage: prose,
    confidence: choice('assumed'),
    validation: text(4000, 1),
  }),
  feature: object(
    {
      id: ref,
      title,
      description: prose,
      valueIds: refs,
      priority: featurePriority,
      phase: featurePhase,
      wontReason: prose,
      moduleId: ref,
      userStory: prose,
      trigger: prose,
      interactionFlow: lines,
      businessRules: lines,
      edgeCases: lines,
      acceptanceCriteria: lines,
      assumptionDriven: { type: 'boolean' },
    },
    [
      'moduleId',
      'userStory',
      'trigger',
      'interactionFlow',
      'businessRules',
      'edgeCases',
      'acceptanceCriteria',
      'assumptionDriven',
    ],
  ),
  module: object({ id: ref, name: title, summary: prose }, ['summary']),
  flow,
  stateMachine: flow,
  boundary: object({ id: ref, name: title, description: prose }),
  entity: object({ id: ref, name: title, fields: lines }),
  decision: object({ id: ref, title, rationale: prose }),
  question: object({ text: text(4000, 1) }),
};

export function validProposal(kind: BlueprintProposal['kind'], data: Record<string, unknown>, partial: boolean) {
  const schema = fields[kind];
  if (!Object.keys(data).some((k) => k !== 'id')) return false;
  if (
    data.id !== undefined &&
    (typeof data.id !== 'string' ||
      !/^(new:[a-zA-Z0-9_-]{1,64}|[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})$/u.test(data.id))
  )
    return false;
  return !validateSchema(data, partial ? { ...schema, required: ['id'] } : schema).length;
}
