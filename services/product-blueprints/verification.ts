import type {
  Blueprint,
  BlueprintCheck,
  BlueprintVerification,
  Pain,
  VerificationDecisionAction,
  VerificationVerdict,
} from './types.ts';

export const verificationVerdictLabels: Record<VerificationVerdict, string> = {
  supported: '支持',
  partial: '部分支持',
  refuted: '否定',
  insufficient: '证据不足',
};
export const verificationActionLabels: Record<VerificationDecisionAction, string> = {
  adopt: '采纳',
  defer: '暂缓',
  drop: '放弃',
};

export function factEvidenceState(b: Blueprint, fact: Pain, checks: BlueprintCheck[]) {
  if (fact.evidenceRedacted) return 'redacted';
  if (fact.evidence && !b.links.rawIds.includes(fact.evidence.rawId)) return 'unlinked';
  if (checks.some((c) => c.code === 'C6' && c.id === fact.id)) return 'mismatch';
  return 'valid';
}

export function verificationEvidence(b: Blueprint, entry: BlueprintVerification, checks: BlueprintCheck[]) {
  const fact = b.pains.find((p) => p.id === entry.result?.painId && p.kind === 'fact');
  const state =
    entry.sourceRestricted || entry.decision?.redacted
      ? 'redacted'
      : fact
        ? factEvidenceState(b, fact, checks)
        : entry.result
          ? 'missingFact'
          : 'pending';
  return { fact, state } as const;
}
