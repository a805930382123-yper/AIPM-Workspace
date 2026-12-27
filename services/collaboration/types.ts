import type { BusinessMode } from '../workspaces/business.ts';
import type { ModelOption, SpaceRef, Target } from '../workspaces/types.ts';

export const deliverableKinds = ['brief', 'checklist', 'demo'] as const;
export const perspectives = ['business', 'product', 'data', 'solution'] as const;
export type DeliverableKind = (typeof deliverableKinds)[number];
export type Perspective = (typeof perspectives)[number];
export type GenerationMethod = 'local' | 'model';
export type DeliverableStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted' | 'blocked';

export type CollaborationInput = {
  text: string;
  useLastNote: boolean;
  useDraft: boolean;
  useQuestions: boolean;
  refs: SpaceRef[];
  kinds: DeliverableKind[];
  perspectives: Perspective[];
  target: { method: 'local' } | { method: 'model'; model: Target };
};
export type CollaborationMaterial = { ref: SpaceRef; title: string; excerpt: string };
export type CollaborationContext = {
  input: string;
  lastNote?: string;
  draft?: string;
  questions?: string;
  materials: CollaborationMaterial[];
  perspectives: Perspective[];
};
export type CollaborationDraft = { title: string; markdown: string };
export type CollaborationModelTask = { mode: BusinessMode; instruction: string; sections: readonly string[] };

export type Deliverable = {
  kind: DeliverableKind;
  status: DeliverableStatus;
  result?: CollaborationDraft & {
    revision: string;
    updatedAt: string;
    edited: boolean;
  };
  error?: string;
};
export type CollaborationRun = {
  id: string;
  execution: string;
  revision: string;
  createdAt: string;
  method: GenerationMethod;
  kinds: DeliverableKind[];
  perspectives: Perspective[];
  items: Deliverable[];
  stale: boolean;
  resumable: boolean;
  blocked?: boolean;
};
export type CollaborationView = {
  spaceRevision: string;
  contextRevision?: string;
  blocked: boolean;
  runs: CollaborationRun[];
  hasLastNote: boolean;
  recommendation: { kinds: DeliverableKind[]; perspectives: Perspective[] };
  handoffs: HandoffReceipt[];
};
export type CollaborationPreviewRequest = { spaceRevision: string; input: CollaborationInput };
export type CollaborationRetryRequest = { runId: string; revision: string; spaceRevision: string };
export type CollaborationPreview = {
  proof: string;
  method: GenerationMethod;
  kinds: DeliverableKind[];
  perspectives: Perspective[];
  context: CollaborationContext;
  model?: ModelOption;
  payloads: { kind: DeliverableKind; content: string }[];
  estimatedCalls: number;
  remainingCalls: number | null;
  cost: string;
};
export type CollaborationExecuteRequest =
  | (CollaborationPreviewRequest & { proof: string; operationId: string })
  | (CollaborationRetryRequest & { proof: string; operationId: string });
export type CollaborationCancelRequest = { runId: string; execution: string; operationId: string };
export type CollaborationEditRequest = {
  runId: string;
  kind: DeliverableKind;
  revision: string;
  markdown: string;
  operationId: string;
};
export type SavedDeliverable = { kind: DeliverableKind; revision: string };
export type ExportFormat = 'markdown' | 'office' | 'zip';
export type ExportBundle = {
  title: string;
  method: GenerationMethod;
  perspectives: Perspective[];
  materials: { title: string }[];
  inputBoundary: string;
  items: (CollaborationDraft & SavedDeliverable & { updatedAt: string; edited: boolean; status: 'succeeded' })[];
};
export type CollaborationFileRequest = { runId: string; items: SavedDeliverable[]; format: ExportFormat };

export type HandoffTarget = 'feishu' | 'developer';
export type HandoffContent = { target: HandoffTarget; targetLabel: string; markdown: string; notice: string };
export type HandoffPreviewRequest = SavedDeliverable & { runId: string; target: HandoffTarget };
export type HandoffPreview = HandoffContent & { proof: string };
export type HandoffExecuteRequest = HandoffPreviewRequest & { proof: string; operationId: string };
export type HandoffReceipt = {
  id: string;
  runId: string;
  kind: DeliverableKind;
  target: HandoffTarget;
  status: 'running' | 'simulated' | 'failed' | 'cancelled' | 'interrupted' | 'blocked';
};
export type HandoffCancelRequest = { id: string; operationId: string };
