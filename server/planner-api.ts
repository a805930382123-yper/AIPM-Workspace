import express, { type Express, type Request } from 'express';
import type { PlannerStore } from '../services/planner/store.ts';
import { StorageError } from '../services/storage/files.ts';
import { localOrigin } from './automation-api.ts';

export function registerPlannerRoutes(app: Express, store: PlannerStore, canWriteWeek: (req: Request) => boolean) {
  app.use('/api/planner', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!localOrigin(req))
      return next(new StorageError('PLANNER_ORIGIN_FORBIDDEN', '仅允许本机可信页面访问个人排期。', 403));
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (!req.is('application/json'))
        return next(new StorageError('PLANNER_JSON_REQUIRED', '排期操作需要 JSON。', 415));
      if (!canWriteWeek(req))
        return next(new StorageError('PLANNER_TOKEN_INVALID', '排期操作令牌已失效，请刷新后重试。', 403));
    }
    next();
  });
  app.get('/api/planner', async (req, res) => res.json(await store.get(req.query.from, req.query.to)));
  app.post('/api/planner/commands', express.json({ limit: '3mb', strict: true }), async (req, res) =>
    res.json(await store.execute(req.body)),
  );
  const wecomJson = express.json({ limit: '128kb', strict: true });
  app.post('/api/planner/wecom/preview', wecomJson, async (req, res) => res.json(await store.previewWecom(req.body)));
  app.post('/api/planner/wecom/confirm', wecomJson, async (req, res) => res.json(await store.confirmWecom(req.body)));
}
