import type { SpaceRef } from '../workspaces/types.ts';

export const memoryLimits = { preference: 240, experience: 500, product: 60 } as const;

export type MemoryPreference = {
  id: string;
  text: string;
  paused: boolean;
  origin: 'explicit' | 'accepted';
};

export type MemoryCandidate = {
  id: string;
  text: string;
  reason: string;
};

export type MemoryScope = {
  kind: 'customer' | 'product';
  label: string;
};

type ConfirmedExperience = {
  id: string;
  text: string;
  scope: MemoryScope;
  confirmedAt: string;
};

export type MemoryExperience =
  | (ConfirmedExperience & { status: 'active'; source: { ref: SpaceRef; title: string } })
  | (ConfirmedExperience & { status: 'paused'; ownPaused: boolean; source: { title: string } })
  | { id: string; status: 'unavailable' };

export type MemoryView = {
  revision: string;
  paused: boolean;
  preferences: MemoryPreference[];
  space?: {
    id: string;
    scope: MemoryScope | null;
    canSetProduct: boolean;
    sourceRefs: SpaceRef[];
    experiences: MemoryExperience[];
    candidates: MemoryCandidate[];
  };
};

export type MemoryCommand =
  | { type: 'add-preference'; text: string }
  | { type: 'accept-candidate'; id: string }
  | { type: 'reject-candidate'; id: string }
  | { type: 'add-experience'; ref: SpaceRef; text: string }
  | { type: 'edit-preference'; id: string; text: string }
  | { type: 'edit-experience'; id: string; text: string }
  | { type: 'pause-preference'; id: string; paused: boolean }
  | { type: 'pause-experience'; id: string; paused: boolean }
  | { type: 'delete-preference'; id: string }
  | { type: 'delete-experience'; id: string }
  | { type: 'set-product-scope'; product: string | null }
  | { type: 'set-paused'; paused: boolean };

export type MemoryRequest = {
  revision: string;
  operationId: string;
  spaceId?: string;
  command: MemoryCommand;
};
