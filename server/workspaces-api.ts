import express, { type Express, type Request } from 'express';
import { StorageError } from '../services/storage/files.ts';
import type { createWorkspaceEvidence } from '../services/workspaces/evidence.ts';
import type { WorkspaceStore } from '../services/workspaces/store.ts';
import { invalid } from '../services/workspaces/validation.ts';
import { localOrigin } from './automation-api.ts';

export function registerWorkspaceRoutes(
  app: Express,
  store: WorkspaceStore,
  canWriteWeek: (req: Request) => boolean,
  evidence?: ReturnType<typeof createWorkspaceEvidence>,
) {
  const routes = express.Router();
  routes.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!localOrigin(req)) throw new StorageError('SPACE_ORIGIN_FORBIDDEN', '仅允许本机可信页面访问工作空间。', 403);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (!req.is('application/json')) throw new StorageError('SPACE_JSON_REQUIRED', '工作空间操作需要 JSON。', 415);
      if (!canWriteWeek(req))
        throw new StorageError('SPACE_TOKEN_INVALID', '工作空间会话令牌已失效，请刷新后重试。', 403);
    }
    next();
  });
  const json = express.json({ limit: '512kb', strict: true });
  routes.get('/', async (_req, res) => res.json(await store.list()));
  routes.get('/models', async (_req, res) => res.json(await store.models()));
  routes.get('/:id', async (req, res) => res.json(await store.get(req.params.id)));
  routes.post('/', json, async (req, res) => res.json(await store.create(req.body)));
  routes.post('/:id/commands', json, async (req, res) => res.json(await store.command(req.params.id, req.body)));
  if (evidence) {
    routes.post('/:id/evidence', json, async (req, res) => {
      const result = await evidence(req.params.id, req.body);
      if (!res.destroyed) res.json(result);
    });
  }
  routes.post('/:id/preview', json, async (req, res) => res.json(await store.preview(req.params.id, req.body)));
  routes.post('/:id/ask', json, async (req, res) => {
    const controller = new AbortController();
    const abort = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.once('close', abort);
    if (res.destroyed || req.aborted) abort();
    try {
      const view = await store.ask(req.params.id, req.body, controller.signal);
      if (!res.destroyed) res.json(view);
    } catch (error) {
      if (!res.destroyed) throw error;
    } finally {
      res.off('close', abort);
    }
  });
  routes.post('/:id/export', json, async (req, res) => res.json(await store.export(req.params.id, req.body)));
  routes.post('/:id/feishu-copy', json, async (req, res) => {
    if (Object.keys(req.query).length) invalid('工作空间请求包含无效字段。');
    return res.json(await store.feishuCopy(req.params.id, req.body));
  });
  app.use('/api/workspaces', routes);
}
