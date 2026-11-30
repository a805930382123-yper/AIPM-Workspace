import { randomBytes } from 'node:crypto';
import type { Express, Request } from 'express';
import type { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { StorageError } from '../services/storage/files.ts';
import { localOrigin } from './automation-api.ts';

export function registerWeeklyPlanRoutes(app: Express, store: WeeklyPlanStore) {
  const writeToken = randomBytes(24).toString('base64url');
  const canWrite = (req: Request) => req.get('x-fmcg-weekly-plan-token') === writeToken;
  app.use('/api/weekly-plans', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!localOrigin(req))
      return next(new StorageError('WEEKLY_PLAN_ORIGIN_FORBIDDEN', '仅允许本机可信页面访问周计划。', 403));
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (!req.is('application/json'))
        return next(new StorageError('WEEKLY_PLAN_JSON_REQUIRED', '周计划写入需要 JSON。', 415));
      if (!canWrite(req))
        return next(new StorageError('WEEKLY_PLAN_TOKEN_INVALID', '周计划操作令牌已失效，请刷新后重试。', 403));
    }
    next();
  });
  app.get('/api/weekly-plans/session', (_req, res) => res.json({ writeToken }));
  app.get('/api/weekly-plans/sources', async (_req, res) => res.json(await store.sources()));
  app.get('/api/weekly-plans/current', async (_req, res) => res.json(await store.current()));
  app.get('/api/weekly-plans/:weekKey', async (req, res) => res.json(await store.get(req.params.weekKey)));
  app.post('/api/weekly-plans/:weekKey/commands', async (req, res) =>
    res.json(await store.execute(req.params.weekKey, req.body)),
  );
  return canWrite;
}
