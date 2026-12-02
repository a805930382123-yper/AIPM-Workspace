import type { Meeting, MeetingMinutesView } from '../../app/api';

export function singleMeetingMinutesView(meeting: Meeting): MeetingMinutesView {
  const versions = meeting.imports.map((version, index) => ({
    version_id: version.import_id,
    version_no: index + 1,
    source_type: version.original_filename ? ('file' as const) : ('text' as const),
    filename: version.original_filename,
    sha256: version.file_sha256 ?? version.original_sha256,
    download_url: null,
    raw_registered: false,
    raw_record_id: null,
    raw_registered_at: null,
    created_at: version.imported_at,
    content_text: version.imported_minutes,
    editable_minutes: version.editable_minutes,
  }));
  const current = versions.at(-1);
  const items = current
    ? [
        {
          id: 'original-item',
          content: current.editable_minutes,
          originalFilename: current.filename,
          downloadUrl: current.download_url,
          sha256: current.sha256,
          updatedAt: current.created_at,
          legacyVersionCount: versions.length,
          item_id: 'original-item',
          label: '主纪要',
          sort_order: 10,
          current_version_id: current.version_id,
          version_count: versions.length,
          current_version: current,
          versions,
        },
      ]
    : [];
  return {
    meeting_id: meeting.meeting_id,
    revision: meeting.revision,
    item_count: items.length,
    local_minute_version_count: versions.length,
    items,
  };
}
