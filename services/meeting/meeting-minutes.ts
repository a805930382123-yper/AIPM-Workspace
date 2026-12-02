import { createHash, randomUUID } from 'node:crypto';
import {
  cleanClone,
  exactKeys,
  hasControlChar,
  MAX_MINUTE_BYTES,
  MAX_MINUTE_CHARS,
  meetingRawSourceId,
  minuteDigest,
  validUnicodeText,
  visibleMeetingVersions,
} from './meeting-validators.ts';
import {
  backupMeetingMinutesMigration,
  clearMeetingMinutesMigrationBackups,
  readAllMeetingRecords,
  readMeetingRecord,
  saveMeetingRecord,
  type MeetingStorePaths,
} from './meeting-catalog.ts';
import { MeetingError } from './errors.ts';
import { capabilities, requireUuid } from './policy.ts';
import type { Meeting, MeetingMinuteItem, MeetingMinuteVersion } from './types.ts';

function buildMinuteVersion(source: Record<string, unknown>, now: string): MeetingMinuteVersion {
  if (typeof source.text !== 'string')
    throw new MeetingError('INVALID_MINUTES', '纪要正文必须是文本。', 400, { field: 'text' });
  const text = source.text;
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > MAX_MINUTE_BYTES)
    throw new MeetingError('MINUTES_TOO_LARGE', '纪要原文超过 2 MiB 上限，未保存。', 413, {
      limitBytes: MAX_MINUTE_BYTES,
    });
  if (text.length > MAX_MINUTE_CHARS)
    throw new MeetingError('MINUTES_TOO_LARGE', '纪要正文超过 500000 字符上限，未保存。', 413, {
      limitCharacters: MAX_MINUTE_CHARS,
    });
  if (!text.length || !text.trim() || text.includes('\0') || !validUnicodeText(text))
    throw new MeetingError('INVALID_MINUTES', '纪要正文不能为空、不能全为空白或包含不支持的字符。', 400, {
      field: 'text',
    });
  const filename = source.original_filename === undefined ? null : source.original_filename;
  if (
    filename !== null &&
    (typeof filename !== 'string' ||
      !filename ||
      filename.length > 255 ||
      /[\\/]/.test(filename) ||
      hasControlChar(filename) ||
      !validUnicodeText(filename) ||
      !/\.(md|txt|docx|pdf)$/i.test(filename))
  )
    throw new MeetingError('INVALID_FILENAME', '文件名无效或格式不支持。', 415, { field: 'file' });
  if (
    filename !== null &&
    source.file_sha256 !== undefined &&
    (typeof source.file_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(source.file_sha256))
  )
    throw new MeetingError('INVALID_FILE_DIGEST', '上传文件摘要格式无效。');
  if (filename === null && source.file_sha256 !== undefined)
    throw new MeetingError('INVALID_FILE_DIGEST', '粘贴纪要不接受上传文件摘要。');
  const textSha256 = createHash('sha256').update(text, 'utf8').digest('hex');
  if (
    filename !== null &&
    source.file_base64 === undefined &&
    source.file_sha256 !== undefined &&
    source.file_sha256 !== textSha256
  )
    throw new MeetingError('INVALID_FILE_DIGEST', '上传文件字节摘要与原文不一致。');
  return {
    import_id: randomUUID(),
    imported_at: now,
    imported_minutes: text,
    editable_minutes: text,
    original_filename: filename,
    original_sha256: textSha256,
    ...(source.file_base64 !== undefined
      ? {
          file_base64: source.file_base64 as string,
          file_format: source.file_format as MeetingMinuteVersion['file_format'],
        }
      : {}),
    ...(filename !== null && source.file_sha256 !== undefined ? { file_sha256: source.file_sha256 as string } : {}),
  };
}

function inferLabel(filename: string | null): string | undefined {
  if (!filename) return;
  const stem = filename.replace(/\.[^.]+$/, '').trim();
  const session = stem.match(
    /(?:^|[_\s-])(第[一二三四五六七八九十百\d]+(?:部分|[场段节])|上午场|下午场|晚场|上篇|下篇|补充[版记录]*|Part\s*\d+)$/i,
  )?.[1];
  const fallback = stem
    .replace(/^\d{8}[_\s-]*/, '')
    .replace(/会议纪要/g, '')
    .replace(/^[_\s-]+|[_\s-]+$/g, '');
  return (
    (session && session.length <= 100 ? session : undefined) ??
    (Array.from(fallback).slice(0, 16).join('').trim() || undefined)
  );
}

function makeItem(
  version: MeetingMinuteVersion,
  label: string,
  order: number,
  itemId: string = randomUUID(),
): MeetingMinuteItem {
  return {
    item_id: itemId,
    label,
    sort_order: order,
    current_version_id: version.import_id,
    is_deleted: false,
    created_at: version.imported_at,
    updated_at: version.imported_at,
  };
}

export function withMeetingMinuteItems(record: Meeting): Meeting & { minute_items: MeetingMinuteItem[] } {
  if (record.minute_items) return { ...record, minute_items: record.minute_items };
  const active = record.imports.at(-1);
  if (!active) return { ...record, minute_items: [] };
  const first = record.imports[0]!;
  const item = {
    ...makeItem(active, inferLabel(active.original_filename) ?? '主纪要', 10, first.import_id),
    created_at: first.imported_at <= active.imported_at ? first.imported_at : active.imported_at,
  };
  return {
    ...record,
    minute_items: [item],
    imports: record.imports.map((version, index) => ({ ...version, item_id: item.item_id, version_no: index + 1 })),
  };
}

export async function migrateMeetingMinutes(paths: MeetingStorePaths): Promise<void> {
  const records = await readAllMeetingRecords(paths);
  const pending = records.filter((record) => record.minute_items === undefined && record.imports.length > 0);
  if (!pending.length) return;
  await backupMeetingMinutesMigration(paths, records);
  for (const record of pending) {
    await saveMeetingRecord(paths, withMeetingMinuteItems(record));
    const migrated = await readMeetingRecord(paths, record.meeting_id);
    if (
      migrated?.imports.length !== record.imports.length ||
      migrated.imports.some((version, index) => {
        const { item_id: _item, version_no: _number, ...legacy } = version;
        return JSON.stringify(legacy) !== JSON.stringify(record.imports[index]);
      })
    )
      throw new MeetingError('MINUTES_MIGRATION_FAILED', '纪要迁移未通过校验，迁移前备份已保留。', 500);
  }
}

async function getMinutesMeeting(paths: MeetingStorePaths, id: unknown) {
  const current = await readMeetingRecord(paths, id);
  if (!current) throw new MeetingError('NOT_FOUND', '没有找到这条会议记录。', 404);
  return withMeetingMinuteItems(current);
}

function requireMinutesRevision(current: Meeting, revision: unknown): void {
  if (!Number.isSafeInteger(revision) || (revision as number) < 1)
    throw new MeetingError('INVALID_REVISION', 'baseRevision 必须是大于 0 的整数。', 400, { field: 'baseRevision' });
  if (revision !== current.revision)
    throw new MeetingError('REVISION_CONFLICT', '会议记录已有更新，请刷新后重试。', 409, {
      currentRevision: current.revision,
    });
}

function requireMinutesImport(current: Meeting, count: number): void {
  const { canImportMinutes, importReason } = capabilities(current);
  if (!canImportMinutes) throw new MeetingError('MINUTES_NOT_AUTHORIZED', importReason, 403);
  if (current.imports.length + count > 1000)
    throw new MeetingError('MINUTES_VERSION_LIMIT', '会议纪要版本已达到 1000 个上限，请先清除本地纪要。', 413, {
      limit: 1000,
    });
  if (current.minute_requests.length + count > 10000)
    throw new MeetingError('MINUTES_REQUEST_LIMIT', '会议纪要请求记录已达到上限，暂不能继续导入。', 413, {
      limit: 10000,
    });
}

export async function importMeetingMinutes(
  paths: MeetingStorePaths,
  id: unknown,
  value: unknown,
): Promise<{ meeting: Meeting; imported: MeetingMinuteVersion; reused: boolean }> {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const allowed = [
    'baseRevision',
    'requestId',
    'text',
    'confirmReimport',
    'original_filename',
    'file_sha256',
    'file_base64',
    'file_format',
  ];
  if (Object.keys(source).some((key) => !allowed.includes(key)))
    throw new MeetingError('UNKNOWN_FIELD', '导入请求包含不支持的字段。');
  if (!Number.isSafeInteger(source.baseRevision) || (source.baseRevision as number) < 1)
    throw new MeetingError('INVALID_REVISION', 'baseRevision 必须是大于 0 的整数。', 400, { field: 'baseRevision' });
  const requestId = requireUuid(source.requestId, 'requestId');
  const now = new Date().toISOString();
  const imported = buildMinuteVersion(source, now);
  if (source.confirmReimport !== undefined && typeof source.confirmReimport !== 'boolean')
    throw new MeetingError('INVALID_FIELD', 'confirmReimport 必须是布尔值。', 400, { field: 'confirmReimport' });
  const inputSha256 = minuteDigest(imported);
  const current = await getMinutesMeeting(paths, id);
  const ledger = current.minute_requests ?? [];
  const priorRequest = ledger.find((item) => item.requestId === requestId);
  if (priorRequest) {
    if (priorRequest.inputSha256 !== inputSha256)
      throw new MeetingError('IDEMPOTENCY_CONFLICT', 'requestId 已用于不同的纪要内容。', 409);
    if (priorRequest.deleted)
      throw new MeetingError('MINUTES_REQUEST_DELETED', '该纪要请求对应的本地副本已删除，旧请求不会恢复它。', 409);
    const imported = current.imports.find((item) => item.import_id === priorRequest.importId);
    if (!imported) throw new MeetingError('CORRUPT_MEETING', '纪要幂等记录与版本不一致，原文件已保留。', 409);
    if (current.minute_items.find((item) => item.item_id === imported.item_id)?.is_deleted)
      throw new MeetingError('MINUTES_REQUEST_DELETED', '该纪要请求对应的本地副本已删除，旧请求不会恢复它。', 409);
    return { meeting: cleanClone(current), imported: cleanClone(imported), reused: true };
  }
  requireMinutesRevision(current, source.baseRevision);
  requireMinutesImport(current, 1);
  const visible = visibleMeetingVersions(current);
  if (visible.length && source.confirmReimport !== true)
    throw new MeetingError('REIMPORT_CONFIRMATION_REQUIRED', '已有纪要版本；确认后才会新增版本并切换工作副本。', 409, {
      versionCount: visible.length,
    });
  const active = visible.at(-1);
  const item = active
    ? current.minute_items.find((entry) => entry.item_id === active.item_id)!
    : makeItem(imported, inferLabel(imported.original_filename) ?? '主纪要', 10);
  imported.item_id = item.item_id;
  imported.version_no = (active?.version_no ?? 0) + 1;
  const next: Meeting = {
    ...current,
    minute_items: active
      ? current.minute_items.map((entry) =>
          entry === item ? { ...item, current_version_id: imported.import_id, updated_at: now } : entry,
        )
      : [...current.minute_items, item],
    imports: [...current.imports, imported],
    active_import_id: imported.import_id,
    raw_source_id: null,
    minute_requests: [...ledger, { requestId, inputSha256, importId: imported.import_id, deleted: false }],
    revision: current.revision + 1,
    updated_at: now,
  };
  await saveMeetingRecord(paths, next);
  return { meeting: cleanClone(next), imported: cleanClone(imported), reused: false };
}

export type MinuteItemInput = { index: number; label?: string; source: Record<string, unknown> };

export async function addMeetingMinuteItems(
  paths: MeetingStorePaths,
  id: unknown,
  options: {
    baseRevision: unknown;
    entries: MinuteItemInput[];
    allowDuplicate?: boolean;
    targetItemId?: unknown;
    replace?: boolean;
    fullFilenameLabel?: boolean;
  },
) {
  const current = await getMinutesMeeting(paths, id);
  requireMinutesRevision(current, options.baseRevision);
  requireMinutesImport(current, 0);
  const active = current.minute_items.filter((item) => !item.is_deleted);
  const target = options.targetItemId === undefined ? undefined : requireMinuteItem(active, options.targetItemId);
  const now = new Date().toISOString();
  const failedFiles: { index: number; filename: string; code: string; reason: string }[] = [];
  const imported = options.entries.flatMap(({ index, label, source }) => {
    try {
      return [{ index, label, version: buildMinuteVersion(source, now) }];
    } catch (error) {
      if (!(error instanceof MeetingError) || target || typeof source.original_filename !== 'string') throw error;
      failedFiles.push({ index, filename: source.original_filename, code: error.code, reason: error.message });
      return [];
    }
  });
  const created: MeetingMinuteItem[] = [];
  const versions: MeetingMinuteVersion[] = [];
  const duplicateFiles: {
    index: number;
    filename: string;
    sha256: string;
    item_id: string;
    label: string;
    version_id: string;
  }[] = [];
  const labels = new Set(active.map((item) => item.label));
  const duplicateSources = new Map(
    visibleMeetingVersions(current)
      .filter((version) => version.original_filename !== null)
      .map((version) => [
        version.file_sha256 ?? version.original_sha256,
        {
          item_id: version.item_id!,
          label: active.find((item) => item.item_id === version.item_id)!.label,
          version_id: version.import_id,
        },
      ]),
  );
  let sort = Math.max(0, ...active.map((item) => item.sort_order));
  let ordinal = active.length + 1;
  for (const { index, label, version } of imported) {
    if (target) {
      version.item_id = target.item_id;
      version.version_no = current.imports.find((old) => old.import_id === target.current_version_id)!.version_no! + 1;
      created.push({ ...target, current_version_id: version.import_id, updated_at: now });
      versions.push(version);
      continue;
    }
    const sha = version.file_sha256 ?? version.original_sha256;
    const match = duplicateSources.get(sha);
    if (!options.allowDuplicate && version.original_filename !== null && match) {
      duplicateFiles.push({ index, filename: version.original_filename, sha256: sha, ...match });
      continue;
    }
    while (labels.has(`纪要 ${ordinal}`)) ordinal += 1;
    const resolvedLabel =
      label ??
      (options.fullFilenameLabel
        ? version.original_filename
            ?.replace(/\.[^.]+$/, '')
            .trim()
            .slice(0, 100)
            .replace(/[\uD800-\uDBFF]$/, '') || '未命名纪要'
        : (inferLabel(version.original_filename) ?? `纪要 ${ordinal}`));
    labels.add(resolvedLabel);
    sort += 10;
    const item = makeItem(version, resolvedLabel, sort);
    created.push(item);
    version.item_id = item.item_id;
    version.version_no = 1;
    versions.push(version);
    if (version.original_filename !== null)
      duplicateSources.set(sha, { item_id: item.item_id, label: item.label, version_id: version.import_id });
  }
  if (!versions.length) return { meeting: current, createdIds: [], failedFiles, duplicateFiles };
  requireMinutesImport(current, versions.length);
  const next: Meeting = {
    ...current,
    minute_items: target
      ? current.minute_items.map((entry) => (entry === target ? created[0]! : entry))
      : [...current.minute_items, ...created],
    imports: [
      ...current.imports.map((version) =>
        options.replace && version.import_id === target?.current_version_id
          ? { ...version, is_archived: true }
          : version,
      ),
      ...versions,
    ],
    active_import_id: versions.at(-1)!.import_id,
    raw_source_id: null,
    minute_requests: [
      ...current.minute_requests,
      ...versions.map((version) => ({
        requestId: randomUUID(),
        inputSha256: minuteDigest(version),
        importId: version.import_id,
        deleted: false,
      })),
    ],
    revision: current.revision + 1,
    updated_at: now,
  };
  await saveMeetingRecord(paths, next);
  return { meeting: next, createdIds: created.map((item) => item.item_id), failedFiles, duplicateFiles };
}

function requireMinuteItem(items: MeetingMinuteItem[], value: unknown): MeetingMinuteItem {
  const id = requireUuid(value, 'item_id');
  const item = items.find((entry) => entry.item_id === id);
  if (!item) throw new MeetingError('NOT_FOUND', '没有找到这份纪要。', 404);
  return item;
}

export type MinuteItemsChange =
  | { type: 'patch'; itemId: unknown; label?: string; sortOrder?: number }
  | { type: 'split'; itemId: unknown; versionIds?: string[] }
  | { type: 'delete'; itemId: unknown }
  | { type: 'reorder'; itemIds: string[] };

export async function changeMeetingMinuteItems(
  paths: MeetingStorePaths,
  id: unknown,
  revision: unknown,
  change: MinuteItemsChange,
): Promise<Meeting> {
  const current = await getMinutesMeeting(paths, id);
  requireMinutesRevision(current, revision);
  const now = new Date().toISOString();
  const active = current.minute_items.filter((item) => !item.is_deleted).sort((a, b) => a.sort_order - b.sort_order);
  const deleted = current.minute_items.filter((item) => item.is_deleted);
  let imports = current.imports;
  if (change.type === 'reorder') {
    if (new Set(change.itemIds).size !== active.length || change.itemIds.length !== active.length)
      throw new MeetingError('INVALID_ITEM_ORDER', '请提供全部可见分场的唯一 ID。');
    active.splice(0, active.length, ...change.itemIds.map((itemId) => requireMinuteItem(active, itemId)));
  } else {
    const item = requireMinuteItem(active, change.itemId);
    const index = active.indexOf(item);
    if (change.type === 'delete') {
      deleted.push({ ...item, is_deleted: true, updated_at: now });
      active.splice(index, 1);
    } else if (change.type === 'patch') {
      active[index] = { ...item, ...(change.label === undefined ? {} : { label: change.label }), updated_at: now };
      const sortOrder = change.sortOrder;
      if (sortOrder !== undefined && sortOrder !== item.sort_order) {
        const [updated] = active.splice(index, 1);
        const newIndex = active.findIndex(
          (entry) => entry.sort_order > sortOrder || (entry.sort_order === sortOrder && sortOrder < item.sort_order),
        );
        active.splice(newIndex < 0 ? active.length : newIndex, 0, updated!);
      }
    } else {
      const versions = visibleMeetingVersions(current).filter((version) => version.item_id === item.item_id);
      const first = versions[0]!;
      const requested = new Set(change.versionIds);
      if (change.versionIds?.some((versionId) => !versions.some((version) => version.import_id === versionId)))
        throw new MeetingError('INVALID_SPLIT_VERSIONS', '拆分的版本必须属于指定分场。');
      const selected = versions.slice(1).filter((version) => !requested.size || requested.has(version.import_id));
      if (!selected.length) throw new MeetingError('MINUTES_SPLIT_EMPTY', '至少选择一个可移出的纪要版本。', 409);
      const moved = new Map(
        selected.map((version, offset) => [
          version.import_id,
          makeItem(
            version,
            version.original_filename
              ?.replace(/\.[^.]+$/, '')
              .slice(0, 100)
              .replace(/[\uD800-\uDBFF]$/, '') || `纪要 ${index + offset + 2}`,
            0,
          ),
        ]),
      );
      const retainedCurrent = versions.filter((version) => !moved.has(version.import_id)).at(-1)!;
      active[index] = {
        ...item,
        label:
          first.original_filename
            ?.replace(/\.[^.]+$/, '')
            .slice(0, 100)
            .replace(/[\uD800-\uDBFF]$/, '') || '未命名纪要',
        current_version_id: retainedCurrent.import_id,
        updated_at: now,
      };
      active.splice(index + 1, 0, ...moved.values());
      imports = imports.map((version) => {
        const destination = moved.get(version.import_id);
        return destination ? { ...version, item_id: destination.item_id, version_no: 1 } : version;
      });
    }
  }
  const minute_items = [
    ...active.map((item, index) => {
      const sort_order = (index + 1) * 10;
      return item.sort_order === sort_order ? item : { ...item, sort_order, updated_at: now };
    }),
    ...deleted,
  ];
  const next = { ...current, minute_items, imports, revision: current.revision + 1, updated_at: now };
  const activeId = visibleMeetingVersions(next).at(-1)?.import_id ?? null;
  next.active_import_id = activeId;
  next.raw_source_id = meetingRawSourceId(current.raw_links, activeId);
  await saveMeetingRecord(paths, next);
  return next;
}

export async function updateEditableMeetingMinutes(
  paths: MeetingStorePaths,
  id: unknown,
  importIdValue: unknown,
  value: unknown,
): Promise<Meeting> {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  if (!exactKeys(source, ['baseRevision', 'editable_minutes']))
    throw new MeetingError('INVALID_BODY', '工作副本请求只接受 baseRevision 和 editable_minutes。');
  if (!Number.isSafeInteger(source.baseRevision) || (source.baseRevision as number) < 1)
    throw new MeetingError('INVALID_REVISION', 'baseRevision 必须是大于 0 的整数。', 400, {
      field: 'baseRevision',
    });
  const importId = requireUuid(importIdValue, 'import_id');
  if (typeof source.editable_minutes === 'string' && source.editable_minutes.length > MAX_MINUTE_CHARS)
    throw new MeetingError('MINUTES_TOO_LARGE', '工作副本超过 500000 字符上限，未保存。', 413, {
      limitCharacters: MAX_MINUTE_CHARS,
    });
  if (
    typeof source.editable_minutes !== 'string' ||
    !source.editable_minutes.length ||
    !source.editable_minutes.trim() ||
    source.editable_minutes.includes('\0') ||
    !validUnicodeText(source.editable_minutes)
  )
    throw new MeetingError('INVALID_MINUTES', '工作副本不能为空、不能全为空白或包含不支持的字符。', 400, {
      field: 'editable_minutes',
    });
  const current = await readMeetingRecord(paths, id);
  if (!current) throw new MeetingError('NOT_FOUND', '没有找到这条会议记录。', 404);
  if (source.baseRevision !== current.revision)
    throw new MeetingError('REVISION_CONFLICT', '会议记录已有更新，请重载后检查。', 409, {
      currentRevision: current.revision,
    });
  const isCurrent = current.minute_items
    ? current.minute_items.some((item) => !item.is_deleted && item.current_version_id === importId)
    : current.active_import_id === importId;
  if (!isCurrent)
    throw new MeetingError('MINUTES_VERSION_READ_ONLY', '只有当前纪要版本的工作副本可以编辑。', 409, {
      currentImportId: current.active_import_id,
    });
  const now = new Date().toISOString();
  const next: Meeting = {
    ...current,
    imports: current.imports.map((item) =>
      item.import_id === importId ? { ...item, editable_minutes: source.editable_minutes as string } : item,
    ),
    revision: current.revision + 1,
    updated_at: now,
  };
  await saveMeetingRecord(paths, next);
  return cleanClone(next);
}

export async function clearMeetingMinutes(paths: MeetingStorePaths, id: unknown, value: unknown): Promise<Meeting> {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  if (!exactKeys(source, ['baseRevision', 'confirm']) || source.confirm !== true)
    throw new MeetingError('CONFIRMATION_REQUIRED', '清除全部本地纪要前必须明确确认。', 403, {
      required: ['baseRevision', 'confirm'],
    });
  const current = await readMeetingRecord(paths, id);
  if (!current) throw new MeetingError('NOT_FOUND', '没有找到这条会议记录。', 404);
  if (!Number.isSafeInteger(source.baseRevision) || source.baseRevision !== current.revision)
    throw new MeetingError('REVISION_CONFLICT', '会议记录已有更新，请重新确认删除。', 409, {
      currentRevision: current.revision,
    });
  const removedIds = new Set(current.imports.map((item) => item.import_id));
  const next: Meeting = {
    ...current,
    imports: [],
    minute_items: [],
    active_import_id: null,
    raw_source_id: null,
    minute_requests: (current.minute_requests ?? []).map((item) =>
      removedIds.has(item.importId) ? { ...item, deleted: true } : item,
    ),
    revision: current.revision + 1,
    updated_at: new Date().toISOString(),
  };
  await clearMeetingMinutesMigrationBackups(paths, current.meeting_id);
  await saveMeetingRecord(paths, next);
  return cleanClone(next);
}
