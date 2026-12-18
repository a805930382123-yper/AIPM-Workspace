import type { Express, Request } from 'express';
import type { BlueprintAiAdoption } from '../services/product-blueprints/ai-adoption.ts';
import type { BlueprintAiRuns } from '../services/product-blueprints/ai-runs.ts';
import { exportBlueprint } from '../services/product-blueprints/export.ts';
import { exportPrd } from '../services/product-blueprints/prd.ts';
import type { BlueprintStudioRuns } from '../services/product-blueprints/studio-runs.ts';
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
  studio?: BlueprintStudioRuns,
) {
  app.get('/api/product-blueprints', async (_req, res) => res.json(await store.list()));
  app.post('/api/product-blueprints', async (req, res) => res.status(201).json(await store.create(req.body)));
  app.get('/api/product-blueprints/sources', async (req, res) =>
    res.json(await store.candidates(req.query.studio === 'true')),
  );
  app.get('/api/product-blueprints/:id/export', async (req, res) =>
    res
      .type('text/markdown')
      .set('Content-Disposition', 'attachment; filename="product-blueprint.md"')
      .send((req.query.format === 'prd' ? exportPrd : exportBlueprint)(await store.get(req.params.id))),
  );
  app.get('/api/product-blueprints/:id', async (req, res) => res.json(await store.get(req.params.id)));
  app.put('/api/product-blueprints/:id', async (req, res) => {
    if (req.body?.section === 'document' && (!localOrigin(req) || !canWriteWeek(req) || !req.is('application/json')))
      throw new StorageError('BLUEPRINT_DOCUMENT_FORBIDDEN', '请从工作台重新打开并保存构想。', 403);
    res.json(await store.update(req.params.id, req.body));
  });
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
  app.get(`${verificationPath}/:workItemId/quotes` as const, async (req, res) =>
    res.json(await store.verificationQuotes(req.params.id, req.params.workItemId)),
  );
  app.post(verificationPath, async (req, res) =>
    res.json(await store.createVerification(req.params.id, req.body, work)),
  );
  app.post(`${verificationPath}/confirm` as const, async (req, res) =>
    res.json(await store.confirmVerification(req.params.id, req.body, work)),
  );
  app.post(`${verificationPath}/decision` as const, async (req, res) =>
    res.json(await store.recordVerificationDecision(req.params.id, req.body)),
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
  if (!studio) return;
  const requireStudioToken = (req: Request) => {
    if (!localOrigin(req) || !canWriteWeek(req))
      throw new StorageError('BLUEPRINT_STUDIO_FORBIDDEN', '请刷新工作台后重试。', 403);
  };
  app.get('/api/product-blueprints/:id/ai-runs-v2', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    requireStudioToken(req);
    res.json({ items: await studio.list(req.params.id) });
  });
  app.get('/api/product-blueprints/:id/ai-runs-v2/:runId', async (req, res) => {
    requireStudioToken(req);
    res.set('Cache-Control', 'no-store').json(await studio.get(req.params.id, req.params.runId));
  });
  app.post(`${aiPath}/stream` as const, async (req, res, next) => {
    requireStudioToken(req);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    res.on('close', cancel);
    try {
      res.type('application/x-ndjson').set('X-Content-Type-Options', 'nosniff');
      for await (const event of studio.stream(req.params.id, req.body, controller.signal)) {
        if (controller.signal.aborted) break;
        res.write(JSON.stringify(event) + '\n');
      }
      res.end();
    } catch (error) {
      if (controller.signal.aborted) return;
      if (!res.headersSent) {
        next(error);
        return;
      }
      res.end(JSON.stringify({ type: 'error', message: '生成中断，请检查草稿状态。' }) + '\n');
    } finally {
      res.off('close', cancel);
    }
  });
  app.post(`${aiPath}/:runId/resolve` as const, async (req, res) => {
    requireStudioToken(req);
    res.json(await studio.resolve(req.params.id, req.params.runId, req.body?.itemId, req.body));
  });
  app.post(`${aiPath}/:runId/adopt-batch` as const, async (req, res) => {
    requireStudioToken(req);
    const { id, runId } = req.params;
    const { baseRevision, itemIds } = req.body ?? {};
    const detail = await store.adoptBatch(id, runId, baseRevision, itemIds, async () => {
      const run = await studio.get(id, runId);
      if (run.status !== 'completed')
        throw new StorageError('BLUEPRINT_STUDIO_INCOMPLETE', '请选择已生成完成的草稿。', 409);
      return {
        items: run.items.filter((item) => item.status === 'ready'),
        baseRevision: run.baseRevision,
        sources: run.sources,
      };
    });
    res.json({ detail });
  });
}
