import express, { type Express, type Request } from 'express';
import type { MemoryStore } from '../services/memory/store.ts';
import { StorageError } from '../services/storage/files.ts';
import { localOrigin } from './automation-api.ts';

export function registerMemoryRoutes(app: Express, store: MemoryStore, canWriteWeek: (req: Request) => boolean) {
  const routes = express.Router();
  routes.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!localOrigin(req)) throw new StorageError('MEMORY_ORIGIN_FORBIDDEN', '仅允许本机可信页面访问记忆。', 403);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (!req.is('application/json')) throw new StorageError('MEMORY_JSON_REQUIRED', '记忆操作需要 JSON。', 415);
      if (!canWriteWeek(req)) throw new StorageError('MEMORY_TOKEN_INVALID', '记忆操作令牌已失效，请刷新后重试。', 403);
    }
    next();
  });
  routes.get('/', async (req, res) => {
    if (Object.keys(req.query).some((key) => key !== 'spaceId'))
      throw new StorageError('MEMORY_INVALID_REQUEST', '记忆请求包含无效查询字段。', 400);
    return res.json(await store.get(req.query.spaceId));
  });
  routes.post('/commands', express.json({ limit: '16kb', strict: true }), async (req, res) => {
    if (Object.keys(req.query).length)
      throw new StorageError('MEMORY_INVALID_REQUEST', '记忆操作参数应在 JSON 请求内。', 400);
    return res.json(await store.command(req.body));
  });
  app.use('/api/memory', routes);
}
