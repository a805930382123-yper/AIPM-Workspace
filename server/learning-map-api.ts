import type { Express, Request } from 'express';
import { StorageError } from '../services/storage/files.ts';
import { isUuid } from '../services/storage/record-validators.ts';
import { isLearningStepId, type LearningMapStore } from '../services/wiki/learning-map.ts';
import { localOrigin } from './automation-api.ts';

const prefix = '/api/wiki-learning-map';
const LEARNED_KEYS = new Set(['baseRevision', 'wikiId', 'learned']);
const LAST_READ_KEYS = new Set(['baseRevision', 'stepId', 'wikiId']);

function invalid(message = '学习进度请求参数无效。'): never {
  throw new StorageError('INVALID_INPUT', message, 400);
}

function strictBody(value: unknown, allowed: Set<string>): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) invalid();
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== allowed.size || !keys.every((key) => allowed.has(key))) invalid();
  return record;
}

function baseRevision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid('请提供有效的版本号。');
  return value;
}

function wikiId(value: unknown): string {
  if (!isUuid(value)) invalid('请提供有效的 Wiki ID。');
  return value;
}

export function registerLearningMapBoundary(app: Express, canWriteWeek: (req: Request) => boolean) {
  app.use(prefix, (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!localOrigin(req)) return next(new StorageError('LEARNING_MAP_ORIGIN_FORBIDDEN', '仅允许本机可信页面。', 403));
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (!req.is('application/json'))
        return next(new StorageError('LEARNING_MAP_JSON_REQUIRED', '学习进度操作需要 JSON。', 415));
      if (!canWriteWeek(req))
        return next(new StorageError('LEARNING_MAP_TOKEN_INVALID', '操作令牌已失效，请刷新。', 403));
    }
    next();
  });
}

export function registerLearningMapRoutes(app: Express, store: LearningMapStore) {
  app.get(prefix, async (_req, res) => {
    res.json(await store.getView());
  });

  app.put(prefix + '/learned', async (req, res) => {
    const body = strictBody(req.body, LEARNED_KEYS);
    if (typeof body.learned !== 'boolean') invalid('请提供有效的已学标记。');
    res.json(
      await store.setLearned({
        baseRevision: baseRevision(body.baseRevision),
        wikiId: wikiId(body.wikiId),
        learned: body.learned,
      }),
    );
  });

  app.put(prefix + '/last-read', async (req, res) => {
    const body = strictBody(req.body, LAST_READ_KEYS);
    if (!isLearningStepId(body.stepId)) invalid('请提供有效的学习步骤。');
    res.json(
      await store.setLastRead({
        baseRevision: baseRevision(body.baseRevision),
        stepId: body.stepId,
        wikiId: wikiId(body.wikiId),
      }),
    );
  });
}
