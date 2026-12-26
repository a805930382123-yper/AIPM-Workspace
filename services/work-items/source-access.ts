import { assertRawNotMeeting } from '../meeting/source-policy.ts';
import type { RawStore } from '../raw/store.ts';
import { StorageError } from '../storage/files.ts';

export async function assertWorkSourceAccess(raws: Pick<RawStore, 'get'>, ids: readonly string[]) {
  for (const id of ids) {
    try {
      assertRawNotMeeting(await raws.get(id));
    } catch {
      throw new StorageError('SOURCE_RESTRICTED', '事项来源受限或不可用。', 403);
    }
  }
}

export function isWorkSourceRestricted(error: unknown) {
  return error instanceof StorageError && error.code === 'SOURCE_RESTRICTED' && error.status === 403;
}
