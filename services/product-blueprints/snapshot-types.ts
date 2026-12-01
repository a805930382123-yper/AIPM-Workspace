import type { BlueprintStatus } from './types.ts';

export const blueprintStageLabels: Record<BlueprintStatus, string> = {
  exploring: '探索中',
  defining: '定义中',
  planning: '规划中',
  executing: '执行中',
  paused: '暂停',
  archived: '已归档',
};

export const MAX_BLUEPRINT_REVIEW_LENGTH = 4000;

export type BlueprintSnapshotSummary = {
  id: string;
  stage: BlueprintStatus;
  blueprintRevision: number;
  createdAt: string;
};

export type BlueprintSnapshot = BlueprintSnapshotSummary &
  ({ available: true; review: string; markdown: string } | { available: false });
