import type { Express, Request } from 'express';
import { StorageError } from '../services/storage/files.ts';
import { isRecord, isUuid } from '../services/storage/record-validators.ts';
import { isRevision, sha, uuidList } from '../services/work-items/insights-operations.ts';
import type { WorkInsightStore } from '../services/work-items/insights-store.ts';
import type { InsightLink, InsightMembers, InsightText } from '../services/work-items/insights-types.ts';
import { localOrigin } from './automation-api.ts';

const prefix = '/api/work-insights';

export function registerWorkInsightBoundary(app: Express, canWriteWeek: (req: Request) => boolean) {
  app.use(prefix, (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!localOrigin(req)) return next(new StorageError('INSIGHT_ORIGIN_FORBIDDEN', '仅允许本机可信页面。', 403));
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (!req.is('application/json'))
        return next(new StorageError('INSIGHT_JSON_REQUIRED', '主题操作需要 JSON。', 415));
      if (!canWriteWeek(req)) return next(new StorageError('INSIGHT_TOKEN_INVALID', '操作令牌已失效，请刷新。', 403));
    }
    next();
  });
}

function invalid(message: string): never {
  throw new StorageError('INVALID_WORK_INSIGHT', message, 400);
}
function record(value: unknown) {
  if (!isRecord(value)) invalid('请填写主题操作参数。');
  return value;
}
function id(value: unknown) {
  if (!isUuid(value)) invalid('请选择有效的记录。');
  return value;
}
function revision(value: unknown) {
  if (!isRevision(value)) invalid('请提供记录版本。');
  return value;
}
function ids(value: unknown) {
  if (!uuidList(value)) invalid('请选择有效且不重复的来源。');
  return value;
}
function text(value: unknown, max: number, optional?: false): string;
function text(value: unknown, max: number, optional: true): string | undefined;
function text(value: unknown, max: number, optional = false) {
  if (optional && value === undefined) return undefined;
  if (typeof value !== 'string') invalid('输入为空或超出长度限制。');
  const normalized = optional ? value : value.trim();
  if (normalized.length > max || (!optional && !normalized)) invalid('输入为空或超出长度限制。');
  return normalized;
}
function members(v: Record<string, unknown>): InsightMembers {
  const workItemIds = ids(v.workItemIds);
  const directRawIds = ids(v.directRawIds);
  if (!workItemIds.length && !directRawIds.length) invalid('至少选择一个来源。');
  return { workItemIds, directRawIds };
}
function topicText(v: Record<string, unknown>): InsightText {
  return { title: text(v.title, 120), note: text(v.note, 4000, true) };
}
function link(v: Record<string, unknown>): InsightLink {
  return {
    operationId: id(v.operationId),
    insightBaseRevision: revision(v.insightBaseRevision),
    blueprintId: id(v.blueprintId),
    blueprintBaseRevision: revision(v.blueprintBaseRevision),
  };
}

export function registerWorkInsightRoutes(app: Express, store: WorkInsightStore) {
  app.get(prefix + '/sources', async (_req, res) => res.json(await store.sources()));
  app.get(prefix + '/work-items/:workItemId', async (req, res) =>
    res.json(await store.feedback(id(req.params.workItemId))),
  );
  app.post(prefix + '/suggest', async (req, res) => res.json(await store.suggest(members(record(req.body)))));
  app.post(prefix + '/merge', async (req, res) => {
    const v = record(req.body);
    const targetId = id(v.targetId);
    const sourceIds = ids(v.sourceIds);
    const base = record(v.baseRevisions);
    if (
      !sourceIds.length ||
      sourceIds.length > 19 ||
      sourceIds.includes(targetId) ||
      Object.keys(base).length !== sourceIds.length + 1
    )
      invalid('合并需要 2 到 20 个主题的版本。');
    const baseRevisions = Object.fromEntries([targetId, ...sourceIds].map((key) => [key, revision(base[key])]));
    res.json(
      await store.merge({ ...topicText(v), operationId: id(v.operationId), targetId, sourceIds, baseRevisions }),
    );
  });
  app.post(prefix + '/prune-hidden', async (req, res) => {
    const v = record(req.body);
    if (!sha(v.hiddenBatchToken)) invalid('请刷新已隐藏的主题。');
    res.json(
      await store.pruneHidden({
        operationId: id(v.operationId),
        hiddenBatchToken: v.hiddenBatchToken,
        expectedCount: revision(v.expectedCount),
      }),
    );
  });
  app.get(prefix, async (_req, res) => res.json(await store.list()));
  app.post(prefix, async (req, res) => {
    const v = record(req.body);
    res.status(201).json(await store.create({ ...topicText(v), ...members(v) }));
  });

  app.get(prefix + '/:id', async (req, res) => res.json(await store.get(id(req.params.id))));
  app.put(prefix + '/:id', async (req, res) => {
    const v = record(req.body);
    res.json(await store.update(id(req.params.id), revision(v.baseRevision), { ...topicText(v), ...members(v) }));
  });
  app.delete(prefix + '/:id', async (req, res) =>
    res.json(await store.delete(id(req.params.id), revision(record(req.body).baseRevision))),
  );
  app.post(prefix + '/:id/prune-unavailable', async (req, res) => {
    const v = record(req.body);
    res.json(
      await store.pruneUnavailable(
        id(req.params.id),
        revision(v.baseRevision),
        v.title === undefined ? undefined : text(v.title, 120),
      ),
    );
  });
  app.post(prefix + '/:id/split', async (req, res) => {
    const v = record(req.body);
    res.json(
      await store.split(id(req.params.id), {
        operationId: id(v.operationId),
        baseRevision: revision(v.baseRevision),
        newTitle: text(v.newTitle, 120),
        newNote: text(v.newNote, 4000, true),
        moveWorkItemIds: ids(v.moveWorkItemIds),
        moveRawIds: ids(v.moveRawIds),
      }),
    );
  });
  app.post(prefix + '/:id/link-blueprint', async (req, res) =>
    res.json(await store.linkBlueprint(id(req.params.id), link(record(req.body)))),
  );
  app.post(prefix + '/:id/start-verification', async (req, res) => {
    const v = record(req.body);
    const { severity } = v;
    if (severity !== 'high' && severity !== 'medium' && severity !== 'low') invalid('请选择严重程度。');
    res.json(
      await store.startVerification(id(req.params.id), {
        ...link(v),
        severity,
        questionText: text(v.questionText, 4000),
      }),
    );
  });
}
