import type { SpaceRef } from './types.ts';

export type EvidenceDoc = {
  ref: SpaceRef;
  title: string;
  label: string;
  date: string;
  version: string;
  attached: boolean;
  roots: string[];
  fingerprint: string;
  body: string;
};

export type EvidenceGuide = {
  hint: string;
  impact: string;
  question: string;
  resolved: boolean;
};

export type EvidenceMatch = {
  hits: { index: number; start: number; end: number }[];
  guide?: EvidenceGuide & { topic: string };
};

export type EvidenceItem = Pick<EvidenceDoc, 'ref' | 'title' | 'label' | 'date' | 'version' | 'attached'> & {
  quote: string;
  before: string;
  after: string;
};

export type EvidenceRequest = { revision: string; turnId: string } & (
  { step: 'hint' | 'manual' } | { step: 'open' | 'follow'; proof: string } | { step: 'resume'; key: string }
);

export type EvidenceResult =
  | { kind: 'hint'; key: string; proof: string; hint: string }
  | {
      kind: 'details';
      key: string;
      proof: string;
      scope: 'current' | 'customer';
      items: EvidenceItem[];
      guide?: EvidenceGuide;
    }
  | { kind: 'empty' | 'link' | 'failed' | 'changed' };
