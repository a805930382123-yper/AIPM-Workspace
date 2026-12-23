import type { Blueprint, Pain } from '../product-blueprints/types.ts';
import type { InsightSuggestion } from './insights-logic.ts';
import type { WorkItem } from './types.ts';

export type InsightBlueprintLink = {
  blueprintId: string;
  painId?: string;
  verificationWorkItemId?: string;
  linkedAt: string;
};

export type InsightMembers = { workItemIds: string[]; directRawIds: string[] };
export type InsightText = { title: string; note?: string };
export type InsightInput = InsightMembers & InsightText;
export type StoredWorkInsight = InsightInput & {
  id: string;
  revision: number;
  memberRawHistory: Record<string, string[]>;
  directRawHistory: string[];
  createdAt: string;
  updatedAt: string;
  blueprintLinks?: InsightBlueprintLink[];
};
export type InsightWorkSource = Pick<
  WorkItem,
  'id' | 'kind' | 'title' | 'status' | 'customer' | 'updatedAt' | 'rawIds'
>;
export type InsightRawSource = { id: string; title: string };
export type InsightFeedback = Omit<InsightWorkSource, 'rawIds'> &
  Pick<WorkItem, 'history' | 'feedback' | 'analysis'> & { raws: InsightRawSource[] };
export type InsightBlueprint = Pick<Blueprint, 'id' | 'title' | 'revision'>;
export type InsightSources = {
  workItems: InsightWorkSource[];
  raws: InsightRawSource[];
  blueprints: (InsightBlueprint & Pick<Blueprint, 'status'>)[];
};
export type WorkInsight = InsightInput & {
  id: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  indirectRawIds: string[];
  uniqueRawCount: number;
  uniqueWorkItemCount: number;
  removedMemberCount: number;
  restrictedClosed: boolean;
  titleRedacted?: true;
  noteRedacted?: true;
  blueprintLinks: (InsightBlueprintLink & { title: string })[];
};
export type InsightList = {
  insights: WorkInsight[];
  hiddenCount: number;
  hiddenBatchToken: string;
  readErrorCount: number;
};
export type InsightMerge = InsightText & {
  operationId: string;
  targetId: string;
  sourceIds: string[];
  baseRevisions: Record<string, number>;
};
export type InsightSplit = {
  operationId: string;
  baseRevision: number;
  newTitle: string;
  newNote?: string;
  moveWorkItemIds: string[];
  moveRawIds: string[];
};
export type InsightLink = {
  operationId: string;
  insightBaseRevision: number;
  blueprintId: string;
  blueprintBaseRevision: number;
};
export type InsightStartVerification = InsightLink & { questionText: string; severity: Pain['severity'] };
export type InsightLinkResult = { blueprint: InsightBlueprint; painId?: string; verificationWorkItemId?: string };
export type InsightPruneHidden = { operationId: string; hiddenBatchToken: string; expectedCount: number };
export type { InsightSuggestion };
