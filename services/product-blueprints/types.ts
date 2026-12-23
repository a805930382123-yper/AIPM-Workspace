import type { BlueprintAiReceipt } from './ai-types.ts';

export type BlueprintStatus = 'exploring' | 'defining' | 'planning' | 'executing' | 'paused' | 'archived';
export type Persona = {
  id: string;
  name: string;
  side: 'internal' | 'external';
  relations: ('decision_maker' | 'user' | 'affected' | 'payer')[];
  profile: string;
  frequency: string;
  wikiId?: string;
};
export type Scenario = { id: string; personaId?: string; when: string; task: string; outcome: string };
export type Pain = {
  id: string;
  personaId?: string;
  scenarioId?: string;
  text: string;
  kind: 'fact' | 'inference' | 'question';
  severity: 'high' | 'medium' | 'low';
  evidence?: { rawId: string; quote?: string };
  evidenceRedacted?: boolean;
  sourceRawIds?: string[];
};
export type Alternative = { id: string; personaId?: string; currentApproach: string; cost: string };
export type Value = {
  id: string;
  personaIds: string[];
  painIds: string[];
  advantage: string;
  confidence: 'verified' | 'assumed';
  validation: string;
};
export type Feature = {
  id: string;
  title: string;
  description: string;
  valueIds: string[];
  priority: 'must' | 'should' | 'could' | 'wont';
  phase: 'mvp' | 'v1' | 'later';
  moduleId?: string;
  userStory?: string;
  trigger?: string;
  interactionFlow?: string[];
  businessRules?: string[];
  edgeCases?: string[];
  acceptanceCriteria?: string[];
  assumptionDriven?: boolean;
  wontReason: string;
};
export type Metric = { id: string; name: string; definition: string; target: string };
export type Risk = { id: string; text: string };
export type Milestone = { id: string; title: string; targetWeek: string; featureIds: string[]; deliverable: string };
export type BlueprintVerificationSource = { kind: 'value' | 'pain'; id: string };
export type VerificationVerdict = 'supported' | 'partial' | 'refuted' | 'insufficient';
export type VerificationDecisionAction = 'adopt' | 'defer' | 'drop';
export type BlueprintVerificationDecision = {
  decisionId: string;
  verdict: VerificationVerdict;
  scope?: string;
  action: VerificationDecisionAction;
  rationale: string;
  decidedAt: string;
  blueprintRevision: number;
  sourceRawIds?: string[];
  redacted?: boolean;
};
export type BlueprintVerification = {
  decision?: BlueprintVerificationDecision;
  sourceRestricted?: boolean;
  sourceRawIds?: string[];
  source: BlueprintVerificationSource;
  workItemId: string;
  result?: { painId: string; workItemRevision: number; blueprintRevision: number };
};
export type BlueprintVerificationCreate = { source: BlueprintVerificationSource; baseRevision: number };
export type BlueprintVerificationDecisionInput = BlueprintVerificationCreate &
  Pick<BlueprintVerificationDecision, 'verdict' | 'scope' | 'action' | 'rationale'> & { workItemId: string };
export type BlueprintVerificationConfirmation = BlueprintVerificationCreate & {
  workItemId: string;
  workItemRevision: number;
  rawId: string;
  quote: string;
  text: string;
  severity: Pain['severity'];
};
export type BlueprintFlow = {
  id: string;
  name: string;
  nodes: { id: string; label: string; featureIds?: string[]; painIds?: string[] }[];
  edges: { from: string; to: string; label?: string }[];
};
export type BlueprintStateMachine = BlueprintFlow;
export type BlueprintBoundary = { id: string; name: string; description: string };
export type BlueprintEntity = { id: string; name: string; fields: string[] };
export type BlueprintDecision = {
  id: string;
  title: string;
  rationale: string;
  verificationSource?: BlueprintVerificationSource;
  verdict?: VerificationVerdict;
  scope?: string;
  action?: VerificationDecisionAction;
  redacted?: boolean;
};
export type BlueprintProposal = {
  id: string;
  kind:
    | 'positioning'
    | 'persona'
    | 'scenario'
    | 'pain'
    | 'value'
    | 'module'
    | 'feature'
    | 'flow'
    | 'boundary'
    | 'question'
    | 'stateMachine'
    | 'entity'
    | 'decision';
  data: Record<string, unknown>;
};
export type Blueprint = {
  seed?: { brief?: string; researchQuestions?: string[] };
  businessLogic?: {
    coreFlows?: BlueprintFlow[];
    stateMachines?: BlueprintStateMachine[];
    systemBoundaries?: BlueprintBoundary[];
  };
  modules?: { id: string; name: string; summary?: string }[];
  dataModel?: { entities?: BlueprintEntity[] };
  decisions?: BlueprintDecision[];
  batchAdoptions?: {
    runId: string;
    itemId: string;
    key?: string;
    targetId?: string;
    revision: number;
    sources?: Blueprint['links'];
  }[];
  id: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  title: string;
  oneLiner: string;
  status: BlueprintStatus;
  context: { background: string; businessGoal: string; constraints: string };
  links: { rawIds: string[]; wikiIds: string[]; workItemIds: string[] };
  personas: Persona[];
  scenarios: Scenario[];
  pains: Pain[];
  alternatives: Alternative[];
  values: Value[];
  features: Feature[];
  vision: { northStar: string; targetScope: string; outOfScope: string; metrics: Metric[]; risks: Risk[] };
  milestones: Milestone[];
  aiAdoptions?: BlueprintAiReceipt[];
  verifications?: BlueprintVerification[];
};
export function blueprintGuardRawIds(b: Pick<Blueprint, 'pains' | 'verifications'>): string[] {
  return [
    ...new Set([
      ...b.pains.flatMap((pain) => pain.sourceRawIds ?? []),
      ...(b.verifications ?? []).flatMap((entry) => entry.sourceRawIds ?? []),
    ]),
  ];
}

export type BlueprintCheck = {
  code: 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6' | 'C7';
  collection: string;
  id: string;
  message: string;
};
export type SourceDisplay = { id: string; title?: string; available: boolean };
export type BlueprintDetail = {
  blueprint: Blueprint;
  checks: BlueprintCheck[];
  sources: { raw: SourceDisplay[]; wiki: SourceDisplay[]; workItems: SourceDisplay[] };
};
