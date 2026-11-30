import type { Blueprint, Feature, Milestone, Pain, Persona, Value } from './types.ts';

export const blueprintAiCapabilities = [
  'extract_roles_pains',
  'challenge_value',
  'derive_features',
  'draft_blueprint',
  'draft_weekly_tasks',
] as const;
export type BlueprintAiCapability = (typeof blueprintAiCapabilities)[number];

export type BlueprintAiRequest = {
  baseRevision: number;
  capability: BlueprintAiCapability;
  rawIds?: string[];
  valueIds?: string[];
  featureIds?: string[];
  milestoneIds?: string[];
  weeks?: string[];
};

export type BlueprintAiConcept = Pick<Blueprint, 'oneLiner'> &
  Blueprint['context'] &
  Pick<Blueprint['vision'], 'northStar' | 'targetScope' | 'outOfScope'>;
export type BlueprintAiInput = {
  capability: BlueprintAiCapability;
  blueprint: Pick<Blueprint, 'id' | 'title'> & Partial<BlueprintAiConcept>;
  raws?: { id: string; title: string; body?: string }[];
  values?: Pick<Value, 'id' | 'advantage' | 'confidence' | 'validation'>[];
  features?: Pick<Feature, 'id' | 'title' | 'description' | 'priority' | 'phase'>[];
  milestones?: Pick<Milestone, 'id' | 'title' | 'targetWeek' | 'deliverable'>[];
  weeks?: string[];
};
export type BlueprintAiReference = {
  kind: 'raw' | 'blueprint' | 'value' | 'feature' | 'milestone';
  id: string;
  quote?: string;
};
type Draft<T extends string, D> = { id: string; type: T; references: BlueprintAiReference[]; data: D };
export type BlueprintAiItem =
  | Draft<'persona', Omit<Persona, 'id' | 'wikiId'>>
  | Draft<'pain', Pick<Pain, 'text' | 'kind' | 'severity'>>
  | Draft<'value_challenge', { valueId: string; challenge: string; validation: string }>
  | Draft<'feature', Omit<Feature, 'id'>>
  | Draft<'blueprint', BlueprintAiConcept>
  | Draft<
      'weekly_task',
      { week: string; title: string; deliverable: string; estimatedDays: number; milestoneId?: string }
    >;

export type BlueprintAiReceipt = {
  runId: string;
  itemId: string;
  target: 'personas' | 'pains' | 'risks' | 'features' | 'blueprint' | 'weekly_task';
  id: string;
  week?: string;
  at: string;
};

type BlueprintAiRunBase = {
  id: string;
  blueprintId: string;
  baseRevision: number;
  capability: BlueprintAiCapability;
  startedAt: string;
  provider: { name: string; model: string };
  finishedAt?: string;
  receipts?: BlueprintAiReceipt[];
};
type RunError = { code: string; message: string };
export type BlueprintAiRunComplete = BlueprintAiRunBase & {
  status: 'completed';
  finishedAt: string;
  input: BlueprintAiInput;
  items: BlueprintAiItem[];
};
export type BlueprintAiRun =
  | BlueprintAiRunComplete
  | (BlueprintAiRunBase & { status: 'running'; input: BlueprintAiInput })
  | (BlueprintAiRunBase & { status: 'failed' | 'interrupted'; input: BlueprintAiInput; error: RunError })
  | (BlueprintAiRunBase & { status: 'unavailable'; error: RunError });
