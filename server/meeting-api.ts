import type { SerialQueue } from '../services/storage/files.ts';
import type { WorkItemStore } from '../services/work-items/store.ts';
import type { Express, Request, Response, NextFunction } from 'express';
import express from 'express';
import multer from 'multer';
import { createHash } from 'node:crypto';
import { MeetingError } from '../services/meeting/errors.ts';
import { MeetingStore } from '../services/meeting/store.ts';
import { capabilities, requireUuid } from '../services/meeting/policy.ts';
import { withMeetingMinuteItems, type MinuteItemInput } from '../services/meeting/meeting-minutes.ts';
import { hasControlChar, validUnicodeText, visibleMeetingVersions } from '../services/meeting/meeting-validators.ts';
import type { Meeting, MeetingMinuteVersion } from '../services/meeting/types.ts';
import { detectFileFormat, extractBody, fileExtension, ParseError } from '../services/raw/parse.ts';
import type { MeetingRawBridge } from '../services/meeting/raw-bridge.ts';

function exposeLegacyVersion({
  file_base64: _bytes,
  item_id: _item,
  version_no: _number,
  ...version
}: MeetingMinuteVersion) {
  return version;
}

function expose(meeting: Meeting | undefined, includeRequests = true) {
  if (!meeting) return undefined;
  const {
    creation: _creation,
    minute_items: _items,
    raw_batch_requests: _batches,
    minute_requests,
    ...publicRecord
  } = meeting;
  const visible = visibleMeetingVersions(meeting);
  const hiddenIds = new Set(
    meeting.imports.filter((version) => !visible.includes(version)).map((version) => version.import_id),
  );
  return {
    ...publicRecord,
    imports: visible.map(exposeLegacyVersion),
    local_minute_version_count: meeting.imports.length,
    ...(includeRequests
      ? { minute_requests: minute_requests.filter((request) => !hiddenIds.has(request.importId)) }
      : {}),
    capabilities: capabilities(meeting),
  };
}
function wrap(work: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      await work(req, res);
    } catch (error) {
      next(error);
    }
  };
}

export function registerMeetingRoutes(
  app: Express,
  store: MeetingStore,
  bridge?: MeetingRawBridge,
  work?: { store: WorkItemStore; meetingQueue: SerialQueue },
): void {
  app.get(
    '/api/meeting-catalog',
    wrap(async (_req, res) => {
      res.json(await store.getCatalog());
    }),
  );
  for (const kind of ['types', 'tags'] as const) {
    app.post(
      `/api/meeting-catalog/${kind}`,
      wrap(async (req, res) => {
        res.json(await store.mutateCatalog(req.body, kind));
      }),
    );
    app.patch(
      `/api/meeting-catalog/${kind}/:id`,
      wrap(async (req, res) => {
        res.json(await store.mutateCatalog(req.body, kind, req.params.id));
      }),
    );
  }
  app.get(
    '/api/meetings',
    wrap(async (_req, res) => {
      res.json({ items: await store.list() });
    }),
  );
  app.post(
    '/api/meetings',
    wrap(async (req, res) => {
      const result = await store.create(req.body);
      res.status(result.reused ? 200 : 201).json({ ...expose(result.meeting), reused: result.reused });
    }),
  );
  app.get(
    '/api/meetings/:id',
    wrap(async (req, res) => {
      const meeting = await store.get(req.params.id);
      if (!meeting) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: '没有找到这条会议记录。' } });
        return;
      }
      res.json(expose(meeting));
    }),
  );
  app.patch(
    '/api/meetings/:id/policy',
    wrap(async (req, res) => {
      res.json(expose(await store.updatePolicy(req.params.id, req.body)));
    }),
  );
  app.patch(
    '/api/meetings/:id',
    wrap(async (req, res) => {
      res.json(expose(await store.update(req.params.id, req.body)));
    }),
  );
  app.delete(
    '/api/meetings/:id',
    wrap(async (req, res) => {
      res.json({ deleted: true, ...(await store.delete(req.params.id, req.body)) });
    }),
  );
  if (bridge && work) {
    app.post(
      '/api/meetings/:id/minute-work',
      wrap(async (req, res) => {
        const itemId = requireUuid(req.body.itemId, 'itemId'),
          versionId = requireUuid(req.body.versionId, 'versionId');
        const result = await work.meetingQueue.run(async () => {
          const meeting = await store.get(req.params.id);
          if (!meeting || !capabilities(meeting).canRegisterRaw)
            throw new MeetingError('RAW_AUTHORIZATION_REQUIRED', '请先核对本机登记授权。', 403);
          if (meeting.revision !== req.body.baseRevision)
            throw new MeetingError('REVISION_CONFLICT', '纪要已变化，请刷新后重试。', 409);
          const item = presentMinuteItems(meeting, false).items.find(
            (x) => x.item_id === itemId && x.current_version_id === versionId,
          );
          const link = meeting.raw_links.find(
            (x) => x.status === 'linked' && x.raw_id === item?.current_version.raw_record_id,
          );
          if (!link) throw new MeetingError('RAW_REGISTRATION_REQUIRED', '请先登记当前纪要版本。', 409);
          await bridge.readLinked(meeting, link);
          const hex = createHash('sha256')
            .update('minute-work:' + meeting.meeting_id + ':' + itemId + ':' + versionId)
            .digest('hex');
          const id = [
            hex.slice(0, 8),
            hex.slice(8, 12),
            '4' + hex.slice(13, 16),
            'a' + hex.slice(17, 20),
            hex.slice(20, 32),
          ].join('-');
          return work.store.create(
            { kind: 'product_analysis', title: '会议纪要跟进', goal: '请在本机打开关联 Raw 核对纪要并填写跟进行动。' },
            { id, rawIds: [link.raw_id] },
          );
        });
        res.json({ id: result.id });
      }),
    );
  }
  if (bridge) {
    app.post(
      '/api/meetings/:id/raw/register',
      wrap(async (req, res) => {
        const { meeting, mode, results } = await bridge.registerBatch(req.params.id, req.body);
        res.json({ meeting: expose(meeting, false), mode, results });
      }),
    );
    app.post(
      '/api/meetings/:id/raw-links/:requestId/retry',
      wrap(async (req, res) => {
        const result = await bridge.retry(req.params.id, req.params.requestId, req.body);
        res.json({ ...expose(result.meeting, false), raw_id: result.rawId, reused: result.reused });
      }),
    );
    app.post(
      '/api/meetings/:id/raw-links',
      wrap(async (req, res) => {
        const result = await bridge.register(req.params.id, req.body);
        res
          .status(result.reused ? 200 : 201)
          .json({ ...expose(result.meeting), raw_id: result.rawId, reused: result.reused });
      }),
    );
    app.delete(
      '/api/meetings/:id/raw-links/:rawId',
      wrap(async (req, res) => {
        const meeting = await bridge.unlink(req.params.id, req.params.rawId, req.body);
        res.json(expose(meeting));
      }),
    );
  }
}

const minutesUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 3, parts: 4, fieldSize: 1024 },
  defParamCharset: 'utf8',
});
const minuteItemsUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 8, fields: 10, parts: 19, fieldSize: 1024 },
  defParamCharset: 'utf8',
}).array('files[]', 8);
function parseBooleanField(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new MeetingError('INVALID_FIELD', `${field} 必须是 true 或 false。`, 400, { field });
}
function preflightImport(store: MeetingStore) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const meeting = await store.get(req.params.id);
      if (!meeting) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: '没有找到这条会议记录。' } });
        return;
      }
      const canImport =
        meeting.storage_mode === 'local_archive' &&
        meeting.confidentiality !== 'Restricted' &&
        (meeting.confidentiality === 'Public' || meeting.local_storage_authorized);
      if (!canImport) {
        res.status(403).json({
          error: {
            code: 'MINUTES_NOT_AUTHORIZED',
            message:
              meeting.confidentiality === 'Restricted'
                ? 'Restricted 会议禁止保存本地正文。'
                : '当前会议策略不允许导入纪要。',
          },
        });
        return;
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}
async function parseMinutesFile(file: Express.Multer.File) {
  const ext = fileExtension(file.originalname);
  if (!['.md', '.txt', '.docx', '.pdf'].includes(ext))
    throw new MeetingError('UNSUPPORTED_FILE', '支持 DOCX、PDF、MD、TXT；旧版 DOC 请先另存为 DOCX。', 415);
  const detection = detectFileFormat(file.buffer, ext);
  if ('failure' in detection)
    throw new MeetingError(
      detection.failure.code,
      detection.failure.message.replaceAll('未创建 Raw', '未保存纪要'),
      detection.failure.status,
    );
  let text: string;
  try {
    text =
      detection.format === 'markdown' || detection.format === 'txt'
        ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(file.buffer)
        : (await extractBody(file.buffer, detection.format)).body;
  } catch (error) {
    if (error instanceof ParseError)
      throw new MeetingError(error.code, error.message.replaceAll('未创建 Raw', '未保存纪要'), error.status);
    if (detection.format === 'markdown' || detection.format === 'txt')
      throw new MeetingError('INVALID_UTF8', '文本纪要必须采用 UTF-8 编码。', 422);
    throw error;
  }
  return {
    text,
    original_filename: file.originalname,
    file_base64: file.buffer.toString('base64'),
    file_format: detection.format,
    file_sha256: createHash('sha256').update(file.buffer).digest('hex'),
  };
}
function minutesRoute(store: MeetingStore) {
  return wrap(async (req, res) => {
    let payload: Record<string, unknown>;
    if (req.is('application/json')) {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body))
        throw new MeetingError('INVALID_BODY', '导入请求必须是 JSON 对象。');
      const allowed = ['baseRevision', 'requestId', 'text', 'confirmReimport'];
      if (Object.keys(body).some((key) => !allowed.includes(key)))
        throw new MeetingError('UNKNOWN_FIELD', '导入请求包含不支持的字段。');
      payload = body;
    } else if (req.is('multipart/form-data')) {
      const file = req.file;
      if (!file) throw new MeetingError('MISSING_FILE', '请上传一个字段名为 file 的 DOCX、PDF、MD 或 TXT 文件。');
      const allowed = ['baseRevision', 'requestId', 'confirmReimport'];
      if (Object.keys(req.body ?? {}).some((key) => !allowed.includes(key)))
        throw new MeetingError('UNKNOWN_FIELD', '上传请求包含不支持的字段。');
      payload = {
        ...req.body,
        confirmReimport: parseBooleanField(req.body?.confirmReimport, 'confirmReimport'),
        ...(await parseMinutesFile(file)),
      };
      if (typeof payload.baseRevision === 'string' && /^\d+$/.test(payload.baseRevision))
        payload.baseRevision = Number(payload.baseRevision);
    } else {
      throw new MeetingError(
        'UNSUPPORTED_CONTENT_TYPE',
        '请使用 JSON 粘贴纪要或 multipart/form-data 上传 DOCX、PDF、MD 或 TXT 文件。',
        415,
      );
    }
    const result = await store.importMinutes(req.params.id, payload);
    res.status(result.reused ? 200 : 201).json({
      ...expose(result.meeting, false),
      imported: exposeLegacyVersion(result.imported),
      reused: result.reused,
    });
  });
}

function presentMinuteItems(meeting: Meeting, includeContent: boolean, legacy = false) {
  const record = withMeetingMinuteItems(meeting);
  const links = new Map<string, { raw_id: string; registered_at: string | null; mode: 'merged' | 'separate' }[]>();
  for (const link of record.raw_links) {
    if (link.status !== 'linked') continue;
    const modes = {
      raw_id: link.raw_id,
      registered_at: link.registered_at ?? null,
      mode: link.sources ? ('merged' as const) : ('separate' as const),
    };
    for (const id of link.sources?.map((source) => source.version_id) ?? [link.import_id]) {
      const matches = links.get(id) ?? [];
      matches.push(modes);
      links.set(id, matches);
    }
  }
  const versionsByItem = new Map<string, ReturnType<typeof presentVersion>[]>();
  function presentVersion(version: MeetingMinuteVersion) {
    const registrations = links.get(version.import_id) ?? [];
    const raw = registrations[0];
    return {
      version_id: version.import_id,
      version_no: version.version_no!,
      source_type: version.original_filename === null ? 'text' : 'file',
      filename: version.original_filename,
      sha256: version.file_sha256 ?? version.original_sha256,
      download_url:
        version.file_base64 && version.original_filename
          ? `/api/meetings/${meeting.meeting_id}/minutes/${version.import_id}/file`
          : null,
      raw_registered: !!raw,
      raw_record_id: raw?.raw_id ?? null,
      raw_registered_at: raw?.registered_at ?? null,
      raw_registrations: registrations,
      created_at: version.imported_at,
      ...(includeContent ? { content_text: version.imported_minutes, editable_minutes: version.editable_minutes } : {}),
    };
  }
  for (const version of visibleMeetingVersions(record)) {
    const versions = versionsByItem.get(version.item_id!) ?? [];
    versions.push(presentVersion(version));
    versionsByItem.set(version.item_id!, versions);
  }
  const items = record.minute_items
    .filter((item) => !item.is_deleted)
    .sort((a, b) => a.sort_order - b.sort_order)
    .map(({ is_deleted: _deleted, ...item }) => {
      const versions = versionsByItem.get(item.item_id)!;
      const current = versions.find((version) => version.version_id === item.current_version_id)!;
      return {
        ...item,
        id: item.item_id,
        content: current.editable_minutes,
        originalFilename: current.filename,
        downloadUrl: current.download_url,
        sha256: current.sha256,
        updatedAt: item.updated_at,
        legacyVersionCount: versions.length,
        version_count: versions.length,
        current_version: current,
        versions: legacy ? versions : [],
      };
    });
  return {
    meeting_id: record.meeting_id,
    revision: record.revision,
    item_count: items.length,
    local_minute_version_count: record.imports.length,
    items,
  };
}

function minuteBody(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new MeetingError('INVALID_BODY', '纪要请求必须是对象。');
  if (Object.keys(value).some((key) => !keys.includes(key)))
    throw new MeetingError('UNKNOWN_FIELD', '纪要请求包含不支持的字段。');
  return value as Record<string, unknown>;
}

function minuteLabel(value: unknown): string | undefined {
  if (value === undefined) return;
  if (typeof value !== 'string' || value.trim().length > 100 || hasControlChar(value) || !validUnicodeText(value))
    throw new MeetingError('INVALID_MINUTE_LABEL', '分场标签最多使用 100 个字符，且不能包含控制字符。');
  return value.trim() || undefined;
}

function registerMinuteItemRoutes(app: Express, store: MeetingStore): void {
  const path = '/api/meetings/:id/minutes';
  const preflight = preflightImport(store);
  const json = express.json({ limit: '3mb', strict: true });
  app.get(
    path,
    wrap(async (req, res) => {
      const includeContent = parseBooleanField(req.query.include_content, 'include_content') ?? true;
      const meeting = await store.get(req.params.id);
      if (!meeting) throw new MeetingError('NOT_FOUND', '没有找到这条会议记录。', 404);
      res.json(
        presentMinuteItems(
          meeting,
          includeContent,
          req.query.view === 'legacy' || req.query.include_content !== undefined,
        ),
      );
    }),
  );
  for (const kind of ['create', 'legacyCreate', 'revision', 'replace'] as const) {
    const revision = kind === 'revision' || kind === 'replace';
    const explicit = kind === 'create' || kind === 'replace';
    const endpoint =
      kind === 'create'
        ? path
        : kind === 'replace'
          ? `${path}/:itemId/content`
          : revision
            ? `${path}/items/:itemId/versions`
            : `${path}/items`;
    const importItems = wrap(async (req, res) => {
      let baseRevision: unknown;
      let allowDuplicate = false;
      const entries: MinuteItemInput[] = [];
      const failures: { index: number; filename: string; code: string; reason: string }[] = [];
      if (req.is('application/json')) {
        const body = minuteBody(
          req.body,
          revision
            ? ['baseRevision', 'content_text', 'content', 'source_type']
            : ['baseRevision', 'content_text', 'content', 'source_type', 'label'],
        );
        if (body.source_type !== undefined && body.source_type !== 'text')
          throw new MeetingError('INVALID_SOURCE_TYPE', 'JSON 纪要的 source_type 必须为 text。');
        baseRevision = body.baseRevision;
        entries.push({ index: 0, label: minuteLabel(body.label), source: { text: body.content ?? body.content_text } });
      } else {
        const body = minuteBody(
          req.body,
          revision ? ['baseRevision'] : ['baseRevision', 'label', 'labels', 'allow_duplicate'],
        );
        baseRevision =
          typeof body.baseRevision === 'string' && /^\d+$/.test(body.baseRevision)
            ? Number(body.baseRevision)
            : body.baseRevision;
        allowDuplicate = parseBooleanField(body.allow_duplicate, 'allow_duplicate') ?? false;
        const files = revision
          ? req.file
            ? [req.file]
            : []
          : explicit
            ? Object.values((req.files as Record<string, Express.Multer.File[]>) ?? {}).flat()
            : ((req.files as Express.Multer.File[]) ?? []);
        if (!files.length) throw new MeetingError('MISSING_FILE', '请先选择要导入的纪要文件。');
        const labels = body.labels ?? (body.label === undefined ? undefined : [body.label]);
        if (labels !== undefined && (!Array.isArray(labels) || labels.length !== files.length))
          throw new MeetingError('INVALID_MINUTE_LABELS', 'labels[] 必须与 files[] 顺序及数量对应，自动标签可留空。');
        const uploadLabels = (labels as unknown[] | undefined)?.map(minuteLabel) ?? [];
        for (const [index, file] of files.entries()) {
          try {
            entries.push({ index, label: uploadLabels[index], source: await parseMinutesFile(file) });
          } catch (error) {
            if (revision || !(error instanceof MeetingError)) throw error;
            failures.push({ index, filename: file.originalname, code: error.code, reason: error.message });
          }
        }
      }
      const result = await store.addMinuteItems(req.params.id, {
        baseRevision,
        entries,
        allowDuplicate: explicit || allowDuplicate,
        replace: kind === 'replace',
        fullFilenameLabel: explicit,
        targetItemId: revision ? req.params.itemId : undefined,
      });
      const view = presentMinuteItems(result.meeting, true, !explicit);
      const created = view.items.filter((item) => result.createdIds.includes(item.item_id));
      const failedFiles = [...failures, ...result.failedFiles].sort((a, b) => a.index - b.index);
      if (!created.length && result.duplicateFiles.length)
        throw new MeetingError('DUPLICATE_MINUTE_FILE', '纪要文件与已有分场完全一致。', 409, {
          currentRevision: view.revision,
          duplicate_files: result.duplicateFiles,
          failed_files: failedFiles,
        });
      res.status(created.length ? (kind === 'replace' ? 200 : 201) : 422).json({
        ...view,
        ...(revision
          ? { item: created[0] }
          : {
              created_items: created,
              failed_files: failedFiles,
              duplicate_files: result.duplicateFiles,
            }),
      });
    });
    const register = kind === 'replace' ? app.put.bind(app) : app.post.bind(app);
    register(endpoint, preflight, (req, res, next) => {
      if (req.is('application/json')) {
        json(req, res, (error) => (error ? next(error) : void importItems(req, res, next)));
        return;
      }
      if (!req.is('multipart/form-data')) {
        next(
          new MeetingError('UNSUPPORTED_CONTENT_TYPE', '请粘贴 JSON 文本或上传 multipart/form-data 纪要文件。', 415),
        );
        return;
      }
      const upload = revision
        ? minutesUpload.single('file')
        : explicit
          ? multer({
              storage: multer.memoryStorage(),
              limits: { fileSize: 2 * 1024 * 1024, files: 8, fields: 10, fieldSize: 1024 },
              defParamCharset: 'utf8',
            }).fields([
              { name: 'file', maxCount: 1 },
              { name: 'files[]', maxCount: 8 },
            ])
          : minuteItemsUpload;
      upload(req, res, (error) => {
        if (error instanceof multer.MulterError) {
          const tooLarge = error.code === 'LIMIT_FILE_SIZE';
          next(
            new MeetingError(
              tooLarge ? 'MINUTES_TOO_LARGE' : 'INVALID_UPLOAD',
              tooLarge ? '纪要文件超过 2 MiB 上限，未保存。' : '上传字段不正确或文件数量超限，每批最多 8 份。',
              tooLarge ? 413 : 400,
            ),
          );
        } else if (error) next(error);
        else void importItems(req, res, next);
      });
    });
  }
  for (const endpoint of [`${path}/:itemId/versions`, `${path}/items/:itemId/versions`]) {
    app.get(
      endpoint,
      wrap(async (req, res) => {
        const meeting = await store.get(req.params.id);
        if (!meeting) throw new MeetingError('NOT_FOUND', '没有找到会议。', 404);
        const item = presentMinuteItems(meeting, true, true).items.find((entry) => entry.item_id === req.params.itemId);
        if (!item) throw new MeetingError('NOT_FOUND', '没有找到这份纪要。', 404);
        res.json({
          versions: item.versions.map((version) => ({
            ...version,
            versionId: version.version_id,
            versionLabel: `v${version.version_no}`,
            originalFilename: version.filename,
            content: version.content_text,
            createdAt: version.created_at,
          })),
        });
      }),
    );
  }
  app.patch(
    `${path}/items/:itemId`,
    json,
    wrap(async (req, res) => {
      const body = minuteBody(req.body, ['baseRevision', 'label', 'sort_order']);
      const label = minuteLabel(body.label);
      if (body.label !== undefined && label === undefined)
        throw new MeetingError('INVALID_MINUTE_LABEL', '分场标签不能为空。');
      if (body.sort_order !== undefined && (!Number.isSafeInteger(body.sort_order) || (body.sort_order as number) < 1))
        throw new MeetingError('INVALID_ITEM_ORDER', 'sort_order 必须为正整数。');
      if (label === undefined && body.sort_order === undefined)
        throw new MeetingError('INVALID_BODY', '请提供标签或顺序。');
      const result = await store.changeMinuteItems(req.params.id, body.baseRevision, {
        type: 'patch',
        itemId: req.params.itemId,
        label,
        sortOrder: body.sort_order as number | undefined,
      });
      res.json(presentMinuteItems(result, true, true));
    }),
  );
  app.put(
    `${path}/items/reorder`,
    json,
    wrap(async (req, res) => {
      const body = minuteBody(req.body, ['baseRevision', 'item_ids']);
      if (!Array.isArray(body.item_ids)) throw new MeetingError('INVALID_ITEM_ORDER', 'item_ids 必须为 ID 数组。');
      const itemIds = body.item_ids.map((id) => requireUuid(id, 'item_id'));
      res.json(
        presentMinuteItems(
          await store.changeMinuteItems(req.params.id, body.baseRevision, { type: 'reorder', itemIds }),
          true,
        ),
      );
    }),
  );
  app.delete(
    [`${path}/items/:itemId`, `${path}/:itemId`],
    json,
    wrap(async (req, res) => {
      const body = minuteBody(req.body, ['baseRevision', 'confirm']);
      if (body.confirm !== true) throw new MeetingError('CONFIRMATION_REQUIRED', '删除分场前必须明确确认。', 403);
      const result = await store.changeMinuteItems(req.params.id, body.baseRevision, {
        type: 'delete',
        itemId: req.params.itemId,
      });
      res.json(presentMinuteItems(result, true, true));
    }),
  );
  app.post(
    [`${path}/items/:itemId/split-versions`, `${path}/:itemId/split-versions`],
    json,
    wrap(async (req, res) => {
      const body = minuteBody(req.body, ['baseRevision', 'version_ids']);
      if (body.version_ids !== undefined && !Array.isArray(body.version_ids))
        throw new MeetingError('INVALID_SPLIT_VERSIONS', 'version_ids 必须为 ID 数组。');
      const versionIds = (body.version_ids as unknown[] | undefined)?.map((id) => requireUuid(id, 'version_id'));
      const result = await store.changeMinuteItems(req.params.id, body.baseRevision, {
        type: 'split',
        itemId: req.params.itemId,
        versionIds,
      });
      res.json(presentMinuteItems(result, true, true));
    }),
  );
}

export function registerMeetingMinutesRoutes(app: Express, store: MeetingStore): void {
  registerMinuteItemRoutes(app, store);
  const preflight = preflightImport(store);
  app.get(
    '/api/meetings/:id/minutes/:importId/file',
    wrap(async (req, res) => {
      const meeting = await store.get(req.params.id);
      const item =
        meeting &&
        meeting.imports.find(
          (version) =>
            version.import_id === req.params.importId &&
            !meeting.minute_items?.find((entry) => entry.item_id === version.item_id)?.is_deleted,
        );
      if (!item?.file_base64 || !item.original_filename)
        throw new MeetingError('NOT_FOUND', '该版本没有可下载的原文件。', 404);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(item.original_filename)}`,
      );
      res.send(Buffer.from(item.file_base64, 'base64'));
    }),
  );
  app.post('/api/meetings/:id/minutes/import', preflight, (req, res, next) => {
    if (req.is('application/json')) {
      express.json({ limit: '3mb', strict: true })(req, res, (error) =>
        error ? next(error) : minutesRoute(store)(req, res, next),
      );
      return;
    }
    if (req.is('multipart/form-data')) {
      minutesUpload.single('file')(req, res, (error) => {
        if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
          next(
            new MeetingError('MINUTES_TOO_LARGE', '纪要文件超过 2 MiB 上限，未保存。', 413, {
              limitBytes: 2 * 1024 * 1024,
            }),
          );
          return;
        }
        if (error instanceof multer.MulterError) {
          next(new MeetingError('INVALID_UPLOAD', '上传请求格式不正确，请只上传一个 file 字段和允许的纪要字段。', 400));
          return;
        }
        if (error) {
          next(error);
          return;
        }
        void minutesRoute(store)(req, res, next);
      });
      return;
    }
    next(
      new MeetingError(
        'UNSUPPORTED_CONTENT_TYPE',
        '请使用 JSON 粘贴纪要或 multipart/form-data 上传 DOCX、PDF、MD 或 TXT 文件。',
        415,
      ),
    );
  });
  app.patch('/api/meetings/:id/minutes/:importId', preflight, (req, res, next) =>
    express.json({ limit: '3mb', strict: true })(req, res, (error) =>
      error
        ? next(error)
        : wrap(async (innerReq, innerRes) => {
            const result = await store.updateEditableMinutes(
              innerReq.params.id,
              innerReq.params.importId,
              innerReq.body,
            );
            innerRes.json(expose(result, false));
          })(req, res, next),
    ),
  );
  app.delete('/api/meetings/:id/minutes', (req, res, next) =>
    express.json({ limit: '32kb', strict: true })(req, res, (error) =>
      error
        ? next(error)
        : wrap(async (innerReq, innerRes) => {
            const body = innerReq.query.confirm === 'true' ? { ...innerReq.body, confirm: true } : innerReq.body;
            const result = await store.clearMinutes(innerReq.params.id, body);
            innerRes.json(expose(result, false));
          })(req, res, next),
    ),
  );
}

export function meetingErrorMiddleware(error: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (!(error instanceof MeetingError)) {
    next(error);
    return;
  }
  res.status(error.status).json({
    error: {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    },
  });
}
