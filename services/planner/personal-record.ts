import { isIsoDate } from '../automation/ledger.ts';
import { isRecord, isUuid } from '../storage/record-validators.ts';
import { validWeekKey } from '../weekly-plans/week.ts';

export const personalWeeklyDirectory = 'state/personal-weekly';
export const personalNoteLimit = 4000;

export type PersonalRecord = {
  schemaVersion: 1;
  weekKey: string;
  revision: string;
  supplement?: { basis: string; note: string };
  prepared?: { basis: string; at: string; refs: string[] };
};

export function isPersonalBasis(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
}

export function isPersonalNote(value: unknown): value is string {
  return typeof value === 'string' && value.length <= personalNoteLimit;
}

export function isPersonalRecord(value: unknown, weekKey: string): value is PersonalRecord {
  if (
    !validWeekKey(weekKey) ||
    !isRecord(value) ||
    value.weekKey !== weekKey ||
    value.schemaVersion !== 1 ||
    !isUuid(value.revision) ||
    Object.keys(value).some((key) => !['weekKey', 'schemaVersion', 'revision', 'supplement', 'prepared'].includes(key))
  )
    return false;
  const { supplement, prepared } = value;
  if (supplement === undefined && prepared === undefined) return false;
  if (
    supplement !== undefined &&
    (!isRecord(supplement) ||
      Object.keys(supplement).length !== 2 ||
      !isPersonalBasis(supplement.basis) ||
      !isPersonalNote(supplement.note))
  )
    return false;
  return (
    prepared === undefined ||
    (isRecord(prepared) &&
      Object.keys(prepared).length === 3 &&
      isPersonalBasis(prepared.basis) &&
      isIsoDate(prepared.at) &&
      Array.isArray(prepared.refs) &&
      prepared.refs.every((ref: unknown) => typeof ref === 'string' && isUuid(ref.replace(/^(?:weekly|work):/u, ''))))
  );
}
