import type { RawMeetingOrigin, RawRecord } from '../raw/store.ts';
import { CONFIDENTIALITY, type Confidentiality, type MeetingRawSource } from './types.ts';
import { UUID_PATTERN } from './policy.ts';

export type { RawMeetingOrigin } from '../raw/store.ts';

function uuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value) && value === value.toLowerCase();
}

function sha256(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

export function validMeetingRawSources(value: unknown): value is MeetingRawSource[] {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    value.length <= 1000 &&
    value.every((entry: unknown) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
      const source = entry as MeetingRawSource;
      return (
        Object.keys(source).length === 6 &&
        uuid(source.item_id) &&
        uuid(source.version_id) &&
        typeof source.label === 'string' &&
        !!source.label.trim() &&
        source.label === source.label.trim() &&
        source.label.length <= 100 &&
        (source.filename === null ||
          (typeof source.filename === 'string' && source.filename.length > 0 && source.filename.length <= 255)) &&
        sha256(source.sha256) &&
        sha256(source.original_sha256)
      );
    }) &&
    new Set(value.map((source) => source.item_id)).size === value.length &&
    new Set(value.map((source) => source.version_id)).size === value.length
  );
}

export class SourcePolicyError extends Error {
  readonly code = 'MEETING_SOURCE_RESTRICTED';
  constructor(
    message: string,
    public status = 403,
    public details?: unknown,
  ) {
    super(message);
    this.name = 'SourcePolicyError';
  }
}

function exactOrigin(value: unknown): value is RawMeetingOrigin {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return (
    (item.sources === undefined
      ? Object.keys(item).length === 6
      : Object.keys(item).length === 7 &&
        validMeetingRawSources(item.sources) &&
        item.sources[0].version_id === item.import_id) &&
    item.kind === 'meeting' &&
    typeof item.meeting_id === 'string' &&
    UUID_PATTERN.test(item.meeting_id) &&
    typeof item.import_id === 'string' &&
    UUID_PATTERN.test(item.import_id) &&
    typeof item.original_sha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(item.original_sha256) &&
    CONFIDENTIALITY.includes(item.registered_confidentiality as Confidentiality) &&
    item.processing_policy === 'meeting_local_only'
  );
}

export function meetingOrigin(record: unknown): RawMeetingOrigin | null {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  const origin = (record as { origin?: unknown }).origin;
  if (origin === undefined) return null;
  return exactOrigin(origin) ? origin : null;
}

export function isMeetingRestricted(record: unknown): boolean {
  return meetingOrigin(record) !== null;
}

/** Missing origin is legacy-compatible; present but malformed origin is always denied. */
export function assertRawNotMeeting(record: unknown): void {
  if (!record) throw new SourcePolicyError('来源记录不存在或不可读取，已拒绝处理。', 409);
  const rawOrigin = (record as { origin?: unknown }).origin;
  if (rawOrigin !== undefined && meetingOrigin(record) === null) {
    throw new SourcePolicyError('会议来源标识无效，已拒绝AI处理。');
  }
  if (isMeetingRestricted(record)) {
    throw new SourcePolicyError('Meeting Raw 仅允许本机保存，不能进入AI处理。');
  }
}

export function assertRawsNotMeeting(records: Array<RawRecord | undefined | null>): void {
  for (const record of records) assertRawNotMeeting(record);
}
