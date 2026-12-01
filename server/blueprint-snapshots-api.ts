import type { Express, Request } from 'express';
import type { BlueprintSnapshotStore } from '../services/product-blueprints/snapshots.ts';
import { StorageError } from '../services/storage/files.ts';
import { localOrigin } from './automation-api.ts';

export function registerBlueprintSnapshotRoutes(
  app: Express,
  snapshots: BlueprintSnapshotStore,
  canWriteWeek: (req: Request) => boolean,
) {
  const route = '/api/product-blueprints/:id/snapshots';
  app.use(route, (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!localOrigin(req))
      return next(new StorageError('BLUEPRINT_SNAPSHOT_ORIGIN_FORBIDDEN', '仅允许本机可信页面访问阶段评审。', 403));
    if (req.method === 'POST') {
      if (!req.is('application/json'))
        return next(new StorageError('BLUEPRINT_SNAPSHOT_JSON_REQUIRED', '保存评审快照需要 JSON。', 415));
      if (!canWriteWeek(req))
        return next(new StorageError('WEEKLY_PLAN_TOKEN_INVALID', '操作令牌已失效，请刷新后重试。', 403));
    }
    next();
  });
  app.get(route, async (req, res) => res.json({ items: await snapshots.list(req.params.id) }));
  app.get(`${route}/:snapshotId`, async (req, res) =>
    res.json(await snapshots.get(req.params.id, req.params.snapshotId)),
  );
  app.post(route, async (req, res) => res.status(201).json(await snapshots.create(req.params.id, req.body)));
}
