import type { MeetingRawSource, MeetingRawTarget } from '../../services/meeting/types';

export type { MeetingRawSource, MeetingRawTarget } from '../../services/meeting/types';
export type MeetingConfidentiality = 'Public' | 'Internal' | 'Sensitive' | 'Restricted';
export type MeetingRawMode = 'separate' | 'merged';

export type MeetingCatalogEntry = { id: string; name: string; active: boolean };

export type MeetingCatalog = {
  schema_version: 1;
  revision: number;
  types: MeetingCatalogEntry[];
  tags: MeetingCatalogEntry[];
};

export type MeetingCapabilities = {
  canImportMinutes: boolean;
  canRegisterRaw: boolean;
  canUseAi: false;
  importReason: string;
  rawReason: string;
  aiReason: string;
};

export type MeetingMinuteVersion = {
  import_id: string;
  imported_at: string;
  imported_minutes: string;
  editable_minutes: string;
  original_filename: string | null;
  original_sha256: string;
  file_sha256?: string;
};

export type MeetingRawLinkError = { code: string; at: string };

export type MeetingRawLink = {
  request_id: string;
  import_id: string;
  raw_id: string;
  original_sha256: string;
  created_at: string;
  status: 'pending' | 'linked' | 'failed' | 'unlinked' | 'raw_deleted';
  request_fingerprint: string;
  sources?: MeetingRawSource[];
  raw_title: string;
  source_name: string;
  tags: string[];
  registered_at?: string;
  error?: MeetingRawLinkError;
};

export type MeetingSummary = {
  schema_version: 1;
  meeting_id: string;
  revision: number;
  created_at: string;
  updated_at: string;
  title: string;
  meeting_date: string;
  meeting_time: string | null;
  meeting_type: string;
  tags: string[];
  customer: string | null;
  project: string | null;
  description: string | null;
  recording_url: string | null;
  minutes_url: string | null;
  confidentiality: MeetingConfidentiality;
  storage_mode: 'cloud_index' | 'local_archive';
  local_storage_authorized: boolean;
  external_ai_authorized: false;
  raw_transfer_authorized: boolean;
  policy_updated_at: string;
};

export type Meeting = MeetingSummary & {
  imports: MeetingMinuteVersion[];
  local_minute_version_count?: number;
  active_import_id: string | null;
  raw_links: MeetingRawLink[];
  raw_source_id: string | null;
  capabilities: MeetingCapabilities;
  reused?: boolean;
};

export type MeetingMinuteItemVersion = {
  version_id: string;
  version_no: number;
  source_type: 'file' | 'text';
  filename: string | null;
  sha256: string;
  download_url: string | null;
  raw_registered: boolean;
  raw_record_id: string | null;
  raw_registered_at: string | null;
  raw_registrations?: { raw_id: string; registered_at: string | null; mode: MeetingRawMode }[];
  created_at: string;
  content_text: string;
  editable_minutes: string;
};

export type LegacyMinuteVersion = {
  versionId: string;
  versionLabel: string;
  originalFilename: string | null;
  content: string;
  createdAt: string;
};
export type ActiveOverlay =
  | { type: 'none' }
  | { type: 'add' }
  | { type: 'replace' | 'rename' | 'delete' | 'legacyHistory'; targetMinuteId: string }
  | { type: 'clear' };

export type MeetingMinuteItem = {
  id: string;
  content: string;
  originalFilename: string | null;
  downloadUrl: string | null;
  sha256: string;
  updatedAt: string;
  legacyVersionCount: number;
  item_id: string;
  label: string;
  sort_order: number;
  current_version_id: string;
  version_count: number;
  current_version: MeetingMinuteItemVersion;
  versions: MeetingMinuteItemVersion[];
};

export type MeetingMinutesView = {
  meeting_id: string;
  revision: number;
  item_count: number;
  local_minute_version_count: number;
  items: MeetingMinuteItem[];
};

export type MeetingMinuteUploadFailure = { index: number; filename: string; code: string; reason: string };
export type MeetingMinuteDuplicate = { index: number; filename: string; label: string };
export type MeetingMinuteUpload = MeetingMinutesView & {
  created_items: MeetingMinuteItem[];
  failed_files: MeetingMinuteUploadFailure[];
  duplicate_files: MeetingMinuteDuplicate[];
};

export type MeetingRawBatchResult = {
  meeting: Meeting;
  mode: MeetingRawMode;
  results: (MeetingRawTarget & {
    request_id: string;
    status: 'registered' | 'skipped_duplicate' | 'failed';
    raw_record_id?: string;
    code?: string;
    message?: string;
  })[];
};
