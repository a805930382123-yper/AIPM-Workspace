import path from 'node:path';
import { metadataStamp, type WorkspaceMetadata } from './metadata.ts';
import { MeetingError } from '../meeting/errors.ts';
import {
  listMeetingIds,
  readOrInitMeetingCatalog,
  readMeetingRecord,
  type MeetingStorePaths,
} from '../meeting/meeting-catalog.ts';
import { toMeetingSummary } from '../meeting/meeting-validators.ts';

export function meetingProjection(metadata: WorkspaceMetadata) {
  return {
    invalidate: () => metadata.invalidate('meeting_meta'),
    list: (paths: MeetingStorePaths) => {
      return metadata.list('meeting_meta', [paths.base, paths.records], async () => {
        const ids = await listMeetingIds(paths);
        if (!ids.length) return [];
        await readOrInitMeetingCatalog(paths);
        const catalogStamp = await metadataStamp(paths.catalogFile);
        return Promise.all(
          ids.map(async (id) => {
            const file = path.join(paths.records, id + '.json');
            const stamp = await metadataStamp(file).catch(() => undefined);
            const read = async () => {
              const record = await readMeetingRecord(paths, id);
              if (!record)
                throw new MeetingError('CORRUPT_MEETING', '会议记录在读取期间消失，请重试。', 409, { meeting_id: id });
              return toMeetingSummary(record);
            };
            return stamp ? metadata.project('meeting_meta', file, catalogStamp + ':' + stamp, read) : read();
          }),
        );
      });
    },
  };
}
