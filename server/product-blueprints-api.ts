import type { Express, Request } from 'express';
import type { BlueprintAiAdoption } from '../services/product-blueprints/ai-adoption.ts';
import type { BlueprintAiRuns } from '../services/product-blueprints/ai-runs.ts';
import { exportBlueprint } from '../services/product-blueprints/export.ts';
import type { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { StorageError } from '../services/storage/files.ts';
import type { WorkItemStore } from '../services/work-items/store.ts';
import { localOrigin } from './automation-api.ts';

export function registerProductBlueprintRoutes(
  app: Express,
  store: ProductBlueprintStore,
  runs: BlueprintAiRuns,
  adoption: BlueprintAiAdoption,
  canWriteWeek: (req: Request) => boolean,
  work: WorkItemStore,
) {
  app.get('/api/product-blueprints', async (_req, res) => res.json(await store.list()));
  app.post('/api/product-blueprints', async (req, res) => res.status(201).json(await store.create(req.body)));
  app.get('/api/product-blueprints/sources', async (_req, res) => res.json(await store.candidates()));
  app.get('/api/product-blueprints/:id/export', async (req, res) =>
    res
      .type('text/markdown')
      .set('Content-Disposition', 'attachment; filename="product-blueprint.md"')
      .send(exportBlueprint(await store.get(req.params.id))),
  );
  app.get('/api/product-blueprints/:id', async (req, res) => res.json(await store.get(req.params.id)));
  app.put('/api/product-blueprints/:id', async (req, res) => res.json(await store.update(req.params.id, req.body)));
  app.delete('/api/product-blueprints/:id', async (req, res) => {
    await store.delete(req.params.id, req.body?.baseRevision);
    res.json({ deleted: true });
  });
  const verificationPath = '/api/product-blueprints/:id/verifications';
  app.use(verificationPath, (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!localOrigin(req) || !canWriteWeek(req))
      return next(new StorageError('BLUEPRINT_VERIFICATION_FORBIDDEN', '验证操作令牌已失效，请刷新后重试。', 403));
    if (req.method === 'POST' && !req.is('application/json'))
      return next(new StorageError('BLUEPRINT_VERIFICATION_JSON_REQUIRED', '验证操作需要 JSON。', 415));
    next();
  });
  app.post(verificationPath, async (req, res) =>
    res.json(await store.createVerification(req.params.id, req.body, work)),
  );
  app.post(`${verificationPath}/confirm` as const, async (req, res) =>
    res.json(await store.confirmVerification(req.params.id, req.body, work)),
  );
  const aiPath = '/api/product-blueprints/:id/ai-runs';
  app.use(aiPath, (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!localOrigin(req))
      return next(new StorageError('BLUEPRINT_AI_ORIGIN_FORBIDDEN', '仅允许本机可信页面访问产品构想草稿。', 403));
    if (req.method === 'POST' && !req.is('application/json'))
      return next(new StorageError('BLUEPRINT_AI_JSON_REQUIRED', '草稿操作需要 JSON。', 415));
    next();
  });
  app.get(aiPath, async (req, res) =>
    res.json({ items: await adoption.withRunReceipts(await runs.list(req.params.id)) }),
  );
  app.post(aiPath, async (req, res) => res.status(201).json(await runs.start(req.params.id, req.body)));
  app.get(`${aiPath}/:runId` as const, async (req, res) =>
    res.json(await adoption.withReceipts(await runs.get(req.params.id, req.params.runId))),
  );
  app.post(`${aiPath}/:runId/adopt` as const, async (req, res) => {
    if (!canWriteWeek(req))
      throw new StorageError('WEEKLY_PLAN_TOKEN_INVALID', '草稿采纳操作令牌已失效，请刷新后重试。', 403);
    res.json(await adoption.adopt(req.params.id, req.params.runId, req.body));
  });
}
