import { randomUUID } from 'node:crypto';
import type { Meeting, MeetingRawLink, MeetingRawTarget } from './types.ts';
import { MeetingStore } from './store.ts';
import { MeetingError } from './errors.ts';
import { capabilities, requireUuid } from './policy.ts';
import { digest, exactKeys } from './meeting-validators.ts';
import type { RawMeetingOrigin, RawRecord, RawStore } from '../raw/store.ts';

type RawBatchResult = MeetingRawTarget & {
  request_id: string;
  status: 'registered' | 'skipped_duplicate' | 'failed';
  raw_record_id?: string;
  code?: string;
  message?: string;
};

/** Owns the pending -> fixed-ID Raw -> linked handoff for both registration entry points. */
export class MeetingRawBridge {
  constructor(
    private readonly meetings: MeetingStore,
    private readonly raws: RawStore,
  ) {}

  async register(meetingId: unknown, value: unknown) {
    const begun = await this.meetings.beginRawRegistration(meetingId, value);
    if (begun.link.status === 'linked') {
      await this.readLinked(begun.meeting, begun.link);
      return { meeting: begun.meeting, link: begun.link, rawId: begun.link.raw_id, reused: true };
    }
    return this.finish(meetingId, begun.link.request_id);
  }

  async registerBatch(meetingId: unknown, value: unknown) {
    const { meeting, mode, targets, links } = await this.meetings.beginRawBatch(meetingId, value);
    const outcomes = new Map<string, Omit<RawBatchResult, 'item_id' | 'version_id'>>();
    const results: RawBatchResult[] = [];
    for (const [index, target] of targets.entries()) {
      const link = links[mode === 'merged' ? 0 : index];
      let outcome = outcomes.get(link.request_id);
      if (!outcome) {
        try {
          if (link.status === 'linked') {
            await this.readLinked(meeting, link);
            outcome = {
              request_id: link.request_id,
              status: 'skipped_duplicate',
              raw_record_id: link.raw_id,
              message: '该版本已有相同登记。',
            };
          } else {
            const result = await this.finish(meetingId, link.request_id);
            outcome = { request_id: link.request_id, status: 'registered', raw_record_id: result.rawId };
          }
        } catch (error) {
          outcome = {
            request_id: link.request_id,
            status: 'failed',
            code: (error as { code?: string })?.code ?? 'RAW_REGISTRATION_FAILED',
            message: error instanceof MeetingError ? error.message : '本机 Raw 保存失败，可以使用同一请求重试。',
          };
        }
        outcomes.set(link.request_id, outcome);
      }
      results.push({ ...target, ...outcome });
    }
    const latest = await this.meetings.get(meetingId);
    if (!latest) throw new MeetingError('NOT_FOUND', '没有找到这条会议记录。', 404);
    return { meeting: latest, mode, results };
  }

  async retry(meetingId: unknown, requestValue: unknown, value: unknown) {
    const requestId = requireUuid(requestValue, 'request_id');
    if (
      !value ||
      typeof value !== 'object' ||
      !exactKeys(value as Record<string, unknown>, ['confirm']) ||
      (value as { confirm?: unknown }).confirm !== true
    )
      throw new MeetingError('CONFIRMATION_REQUIRED', '重新登记 Raw 前必须明确确认。', 403);
    const meeting = await this.meetings.get(meetingId);
    const link = meeting?.raw_links.find((entry) => entry.request_id === requestId);
    if (!meeting || !link) throw new MeetingError('NOT_FOUND', '没有找到 Raw 登记请求。', 404);
    if (!capabilities(meeting).canRegisterRaw)
      throw new MeetingError('RAW_NOT_AUTHORIZED', '当前会议策略不允许恢复该 Raw 登记。', 403);
    if (link.status === 'linked') {
      await this.readLinked(meeting, link);
      return { meeting, link, rawId: link.raw_id, reused: true };
    }
    return this.finish(meetingId, requestId);
  }

  async unlink(meetingId: unknown, rawId: unknown, value: unknown): Promise<Meeting> {
    return this.meetings.unlinkRaw(meetingId, rawId, value);
  }

  async deleteRaw(rawId: unknown): Promise<void> {
    await this.meetings.markRawDeleted(rawId);
  }

  async reconcile(): Promise<{ resumed: string[]; deleted: string[]; failed: string[] }> {
    const resumed: string[] = [];
    const deleted: string[] = [];
    const failed: string[] = [];
    for (const meeting of await this.meetings.allDetailed()) {
      for (const link of meeting.raw_links) {
        if (['linked', 'unlinked'].includes(link.status) && !(await this.raws.get(link.raw_id))) {
          await this.meetings.markRawDeleted(link.raw_id);
          deleted.push(link.raw_id);
          continue;
        }
        if (link.status !== 'pending') continue;
        try {
          resumed.push((await this.finish(meeting.meeting_id, link.request_id)).rawId);
        } catch {
          failed.push(link.raw_id);
        }
      }
    }
    return { resumed, deleted, failed };
  }

  private async finish(meetingId: unknown, requestId: string) {
    const settled = await this.meetings.settleRawRegistration(
      meetingId,
      requestId,
      async ({ meeting, link, imported }) => {
        if (!capabilities(meeting).canRegisterRaw)
          throw new MeetingError('RAW_REGISTRATION_NOT_AUTHORIZED', 'Raw 登记发起后策略已变化，已停止补写。', 403);
        if (link.status === 'linked') return { record: await this.readLinked(meeting, link), created: false };
        return this.raws.createMeetingRegistration({
          title: link.raw_title,
          sourceName: link.source_name,
          tags: [...link.tags],
          id: link.raw_id,
          body: imported.imported_minutes,
          importedAt: link.created_at,
          origin: this.origin(meeting, link),
        });
      },
    );
    return { meeting: settled.meeting, link: settled.link, rawId: settled.raw.id, reused: !settled.created };
  }

  private async readLinked(meeting: Meeting, link: MeetingRawLink): Promise<RawRecord> {
    const raw = await this.raws.get(link.raw_id).catch(() => undefined);
    if (
      !raw ||
      raw.id !== link.raw_id ||
      raw.sourceType !== 'meeting' ||
      raw.title !== link.raw_title ||
      raw.sourceName !== link.source_name ||
      digest(raw.tags ?? []) !== digest(link.tags) ||
      raw.bodySha256 !== link.original_sha256 ||
      digest(raw.origin) !== digest(this.origin(meeting, link))
    )
      throw new MeetingError(
        'RAW_LINK_INTEGRITY_ERROR',
        '已关联 Raw 缺失或与会议来源记录不一致，未复用该登记结果。',
        409,
      );
    return raw;
  }

  private origin(meeting: Meeting, link: MeetingRawLink): RawMeetingOrigin {
    return {
      kind: 'meeting',
      meeting_id: meeting.meeting_id,
      import_id: link.import_id,
      original_sha256: link.original_sha256,
      registered_confidentiality: meeting.confidentiality,
      processing_policy: 'meeting_local_only',
      ...(link.sources ? { sources: link.sources } : {}),
    };
  }
}

export function newRegistrationRequest(
  baseRevision: number,
  importId: string,
): { baseRevision: number; requestId: string; import_id: string; confirm: true } {
  return { baseRevision, requestId: randomUUID(), import_id: importId, confirm: true };
}
