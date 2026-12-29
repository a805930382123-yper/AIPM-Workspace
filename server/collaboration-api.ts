import express, { type Express, type Request } from 'express';
import type { DemoFileRequest, DemoRequest } from '../services/collaboration/demo-types.ts';
import type { CollaborationStore } from '../services/collaboration/store.ts';
import type {
  CollaborationFileRequest,
  CollaborationPreviewRequest,
  CollaborationRetryRequest,
  HandoffPreviewRequest,
} from '../services/collaboration/types.ts';
import {
  fields,
  id,
  invalid,
  isCollaborationInput,
  isHandoffTarget,
  isKind,
  isSavedDeliverable,
  validMarkdown,
} from '../services/collaboration/validation.ts';
import { formatFeishuCopy } from '../services/feishu-copy.ts';
import { StorageError } from '../services/storage/files.ts';
import { isRecord } from '../services/storage/record-validators.ts';
import { localOrigin } from './automation-api.ts';

const previewFields = ['spaceRevision', 'input'];
const retryFields = ['spaceRevision', 'runId', 'revision'];
const demoFields = ['runId', 'revision'];
const handoffFields = ['runId', 'kind', 'revision', 'target'];
const operationFields = ['proof', 'operationId'];

function initial(value: Record<string, unknown>): CollaborationPreviewRequest {
  if (!isCollaborationInput(value.input)) throw invalid();
  return { spaceRevision: id(value.spaceRevision), input: value.input };
}

function retry(value: Record<string, unknown>): CollaborationRetryRequest {
  return { spaceRevision: id(value.spaceRevision), runId: id(value.runId), revision: id(value.revision) };
}

function handoff(value: Record<string, unknown>): HandoffPreviewRequest {
  if (!isKind(value.kind) || !isHandoffTarget(value.target)) throw invalid();
  return { runId: id(value.runId), kind: value.kind, revision: id(value.revision), target: value.target };
}

function confirmation(value: Record<string, unknown>) {
  const proof = value.proof;
  if (typeof proof !== 'string' || !/^[a-f0-9-]{36}\.[a-f0-9]{64}$/u.test(proof)) throw invalid();
  id(proof.split('.')[0]);
  return { operationId: id(value.operationId), proof };
}

export function registerCollaborationRoutes(
  app: Express,
  store: CollaborationStore,
  canWriteWeek: (req: Request) => boolean,
) {
  const routes = express.Router({ mergeParams: true });
  routes.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!localOrigin(req))
      throw new StorageError('COLLABORATION_ORIGIN_FORBIDDEN', '仅允许本机可信页面访问协作。', 403);
    if (Object.keys(req.query).length) throw invalid();
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (!req.is('application/json'))
        throw new StorageError('COLLABORATION_JSON_REQUIRED', '协作操作需要 JSON。', 415);
      if (!canWriteWeek(req))
        throw new StorageError('COLLABORATION_TOKEN_INVALID', '会话令牌已失效，请刷新后重试。', 403);
    }
    next();
  });
  const json = express.json({ limit: '512kb', strict: true });
  const space = (req: Request) => id(req.params.spaceId);
  routes.get('/', async (req, res) => res.json(await store.get(space(req))));
  routes.post('/preview', json, async (req, res) =>
    res.json(await store.preview(space(req), initial(fields(req.body, previewFields)))),
  );
  routes.post('/retry', json, async (req, res) =>
    res.json(await store.preview(space(req), retry(fields(req.body, retryFields)))),
  );
  routes.post('/execute', json, async (req, res) => {
    const retrying = isRecord(req.body) && Object.hasOwn(req.body, 'runId');
    const value = fields(req.body, [...(retrying ? retryFields : previewFields), ...operationFields]);
    return res.json(
      await store.execute(space(req), { ...(retrying ? retry(value) : initial(value)), ...confirmation(value) }),
    );
  });
  routes.post('/cancel', json, async (req, res) => {
    const { runId, execution, operationId } = fields(req.body, ['runId', 'execution', 'operationId']);
    return res.json(
      await store.cancel(space(req), { runId: id(runId), execution: id(execution), operationId: id(operationId) }),
    );
  });
  routes.post('/edit', json, async (req, res) => {
    const { runId, kind, revision, markdown, operationId } = fields(req.body, [
      'runId',
      'kind',
      'revision',
      'markdown',
      'operationId',
    ]);
    if (!isKind(kind) || !validMarkdown(markdown)) throw invalid();
    return res.json(
      await store.edit(space(req), {
        runId: id(runId),
        kind,
        revision: id(revision),
        markdown,
        operationId: id(operationId),
      }),
    );
  });
  routes.post('/file', json, async (req, res) => {
    const { runId, items, format } = fields(req.body, ['runId', 'items', 'format']);
    if (
      (format !== 'markdown' && format !== 'office' && format !== 'zip') ||
      !Array.isArray(items) ||
      !items.length ||
      items.length > 3 ||
      (format !== 'zip' && items.length !== 1) ||
      !items.every(isSavedDeliverable) ||
      new Set(items.map(({ kind }) => kind)).size !== items.length
    )
      throw invalid();
    const request: CollaborationFileRequest = { runId: id(runId), items, format };
    const bundle = await store.bundle(space(req), request);
    const { renderBundle } = await import('../services/collaboration/files.ts');
    const { filename, bytes, contentType } = await renderBundle(bundle, format);
    await store.bundle(space(req), request);
    return res.attachment(filename).type(contentType).send(bytes);
  });
  routes.post('/feishu-copy', json, async (req, res) => {
    const { runId, kind, revision } = fields(req.body, ['runId', 'kind', 'revision']);
    if (kind !== 'brief' && kind !== 'checklist') throw invalid();
    const spaceId = space(req);
    const request: CollaborationFileRequest = {
      runId: id(runId),
      items: [{ kind, revision: id(revision) }],
      format: 'markdown',
    };
    const {
      method,
      items: [{ title, markdown }],
    } = await store.bundle(spaceId, request);
    const result = formatFeishuCopy({ kind, title, markdown, method });
    await store.bundle(spaceId, request);
    return res.json(result);
  });
  routes.post('/demo/preview', json, async (req, res) => {
    const { runId, revision } = fields(req.body, demoFields);
    const request: DemoRequest = { runId: id(runId), revision: id(revision) };
    const { previewDemo } = await import('../services/collaboration/demo.ts');
    return res.json(await previewDemo(store, space(req), request));
  });
  routes.post('/demo/file', json, async (req, res) => {
    const { runId, revision, format } = fields(req.body, [...demoFields, 'format']);
    if (format !== 'html' && format !== 'zip') throw invalid();
    const request: DemoFileRequest = { runId: id(runId), revision: id(revision), format };
    const { downloadDemo } = await import('../services/collaboration/demo.ts');
    const { bytes, filename, contentType } = await downloadDemo(store, space(req), request);
    return res.set('X-Content-Type-Options', 'nosniff').attachment(filename).type(contentType).send(bytes);
  });
  routes.post('/handoff/preview', json, async (req, res) =>
    res.json(await store.previewHandoff(space(req), handoff(fields(req.body, handoffFields)))),
  );
  routes.post('/handoff/execute', json, async (req, res) => {
    const value = fields(req.body, [...handoffFields, ...operationFields]);
    return res.json(await store.executeHandoff(space(req), { ...handoff(value), ...confirmation(value) }));
  });
  routes.post('/handoff/cancel', json, async (req, res) => {
    const value = fields(req.body, ['id', 'operationId']);
    return res.json(await store.cancelHandoff(space(req), { id: id(value.id), operationId: id(value.operationId) }));
  });
  app.use('/api/collaboration/:spaceId', routes);
}
