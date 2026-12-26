import type { BusinessMode } from './business.ts';

export type SpaceRef =
  | { kind: 'raw' | 'wiki' | 'meeting' | 'work' | 'blueprint' | 'weekly' | 'local'; id: string }
  | { kind: 'news'; id: string; date: string; section: 'ai' | 'fmcg' };
export type SpaceSource = {
  ref: SpaceRef;
  title: string;
  excerpt: string;
  sendable: boolean;
  reason?: string;
  unavailable?: boolean;
  original?: { text: string; url?: string };
};
export type SpaceSummary = { id: string; title: string; updatedAt: string; blocked?: boolean };
export type Target = { endpoint: 'primary' | 'backup'; tier: 'light' | 'heavy' };
export type ModelOption = Target & { label: string; model: string };
export type Mode = 'discuss' | 'organize' | 'rewrite' | BusinessMode;
export type Span = { start: number; end: number };
export type Ask = { mode: Mode; target: Target; text: string; refs: SpaceRef[]; history: boolean; selection?: Span };
export const emptyQuestionText = '（本轮未补充问题）';
export type SpaceReply = {
  facts: string[];
  summary: string;
  inferences: string[];
  questions: string[];
  suggestion: string;
};
export type SpaceLineage = {
  customer?: string;
  sources: Array<{ ref: SpaceRef; customer?: string; dependencies: SpaceRef[] }>;
};
export type SpaceMessage =
  | { id: string; at: string; role: 'user'; text: string }
  | {
      id: string;
      at: string;
      role: 'assistant';
      answer: SpaceReply;
      model: ModelOption;
      refs: SpaceRef[];
      sourceFingerprint?: string;
      lineage?: SpaceLineage;
      mode: Mode;
      draftRevision: string;
      selection?: Span & { original: string };
      adopted?: boolean;
      usage?: { totalTokens?: number; promptTokens?: number; completionTokens?: number };
    };
export type DraftInput = { body: string; questions: string; cursor: number };
export type SpaceView = SpaceSummary & {
  revision: string;
  messages: SpaceMessage[];
  sources: SpaceSource[];
  draft: DraftInput & { revision: string };
  calls: number;
  limit: number | null;
};
export type Preview = { proof: string; model: ModelOption; content: string; cost: string };
export type SpaceCommand =
  | { type: 'save'; draft: DraftInput }
  | { type: 'rename'; title: string }
  | { type: 'note'; text: string }
  | { type: 'attach' | 'detach'; ref: SpaceRef }
  | { type: 'limit'; limit: number | null }
  | { type: 'adopt'; messageId: string };
export type SpaceContext = {
  resolve(refs: SpaceRef[], guards?: SpaceLineage[]): Promise<SpaceSource[]>;
  models(): Promise<{ options: ModelOption[]; warning?: string }>;
  prepare(
    view: SpaceView,
    ask: Ask,
  ): Promise<{
    preview: Preview;
    sourceFingerprint?: string;
    lineage?: SpaceLineage;
    run: (signal: AbortSignal) => Promise<{
      answer: SpaceReply;
      lineage?: SpaceLineage;
      usage?: { totalTokens?: number; promptTokens?: number; completionTokens?: number };
    }>;
  }>;
};
