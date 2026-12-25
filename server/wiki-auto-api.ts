import { randomBytes } from 'node:crypto';
import type { Express, RequestHandler } from 'express';
import { isOffset, isRecord } from '../services/raw/notes.ts';
import type { WikiAutoMaintenanceService } from '../services/wiki/auto-maintenance.ts';
import { isAutoWikiMode } from '../services/wiki/auto-maintenance-policy.ts';
import { InputError } from './validation.ts';
import { workspaceReadBoundary } from './workspace-search-api.ts';

export function registerWikiAutoRoutes(app: Express, service: WikiAutoMaintenanceService) {
  const prefix = '/api/wiki/auto-maintenance';
  const writeToken = randomBytes(24).toString('base64url');
  const route =
    (
      work: (req: Parameters<RequestHandler<{ operationId: string }>>[0]) => Promise<unknown>,
      write = false,
    ): RequestHandler<{ operationId: string }> =>
    async (req, res, next) => {
      if (!workspaceReadBoundary(req, res)) return;
      try {
        if (write && !req.is('application/json'))
          throw new InputError('WIKI_AUTO_JSON_REQUIRED', '请使用 application/json。', 415);
        if (write && req.get('x-fmcg-wiki-auto-token') !== writeToken)
          throw new InputError('WIKI_AUTO_TOKEN_INVALID', '请刷新设置并重新提交。', 403);
        res.json(await work(req));
      } catch (error) {
        next(error);
      }
    };
  app.get(
    prefix + '/policy',
    route(async () => ({ ...(await service.policy.view()), writeToken })),
  );
  app.post(
    prefix + '/policy',
    route(async (req) => {
      const body: unknown = req.body;
      if (
        !isRecord(body) ||
        Object.keys(body).some((key) => !['revision', 'mode', 'acknowledge'].includes(key)) ||
        !isOffset(body.revision) ||
        !isAutoWikiMode(body.mode) ||
        (body.acknowledge !== undefined && typeof body.acknowledge !== 'boolean')
      )
        throw new InputError('INVALID_WIKI_AUTO_POLICY', '策略字段无效。');
      return { ...(await service.policy.update(body.revision, body.mode, body.acknowledge === true)), writeToken };
    }, true),
  );
  app.get(
    prefix + '/recent',
    route((req) => {
      const { limit = '20' } = req.query;
      if (typeof limit !== 'string' || !/^\d{1,3}$/u.test(limit) || +limit < 1 || +limit > 100)
        throw new InputError('INVALID_LIMIT', 'limit 须为 1 至 100 的整数。');
      return service.recent(+limit);
    }),
  );
  app.get(
    prefix + '/deferred',
    route(() => service.recent(100, true)),
  );
  app.post(
    prefix + '/:operationId/rollback',
    route((req) => {
      if (!isRecord(req.body) || Object.keys(req.body).length)
        throw new InputError('INVALID_WIKI_AUTO_ROLLBACK', '撤回只接受空 JSON 对象。');
      return service.rollback(req.params.operationId);
    }, true),
  );
}
