import type { Express, RequestHandler } from 'express';
import type { RawStore } from '../services/raw/store.ts';
import { StorageError } from '../services/storage/files.ts';
import { isBusinessDomainId } from '../services/wiki/category-taxonomy.ts';
import { KnowledgeMapService } from '../services/wiki/knowledge-map.ts';
import { WikiError, type WikiStore } from '../services/wiki/store.ts';
import { workspaceReadBoundary } from './workspace-search-api.ts';

export function registerWikiMapRoutes(app: Express, deps: { root: string; wiki: WikiStore; raws: RawStore }) {
  const service = new KnowledgeMapService(deps.root, deps.wiki, deps.raws);
  const prefix = '/api/wiki/map';
  type Handler = RequestHandler<{ id: string }>;
  const route =
    (work: (req: Parameters<Handler>[0]) => Promise<unknown>): Handler =>
    async (req, res) => {
      if (!workspaceReadBoundary(req, res)) return;
      try {
        res.json(await work(req));
      } catch (error) {
        if (error instanceof WikiError || error instanceof StorageError) {
          res
            .status(error.status)
            .json({ error: { code: error.code, message: error.message, details: error.details } });
          return;
        }
        res.status(500).json({ error: { code: 'WIKI_MAP_UNAVAILABLE', message: '无法读取知识地图。' } });
      }
    };

  app.get(
    prefix,
    route((req) => {
      const { domainId, legacyCategory, subtopic, q } = req.query;
      if (domainId !== undefined && !isBusinessDomainId(domainId))
        throw new WikiError('INVALID_DOMAIN', '业务目录无效。');
      if (
        (legacyCategory !== undefined && typeof legacyCategory !== 'string') ||
        (subtopic !== undefined && typeof subtopic !== 'string') ||
        (q !== undefined && typeof q !== 'string')
      )
        throw new WikiError('INVALID_MAP_FILTER', '分类、子主题与搜索条件须为单个字符串。');
      return service.snapshot({ domainId, legacyCategory, subtopic: subtopic?.trim(), q });
    }),
  );

  app.get(
    prefix + '/pages/:id',
    route((req) => service.pageDetail(req.params.id)),
  );

  app.post(
    prefix + '/pages/:id/move',
    route((req) => {
      if (!req.is('application/json')) throw new WikiError('WIKI_MAP_JSON_REQUIRED', '请使用 application/json。', 415);
      const body: unknown = req.body;
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => !['baseRevision', 'category', 'domainId', 'subtopic'].includes(key))
      )
        throw new WikiError('INVALID_WIKI_MAP_MOVE', '分类移动字段无效。');
      const { baseRevision, category, domainId, subtopic } = body as Record<string, unknown>;
      if (typeof baseRevision !== 'number' || !Number.isSafeInteger(baseRevision) || baseRevision < 1)
        throw new WikiError('INVALID_REVISION', 'baseRevision 须为正整数。');
      if (category !== undefined && typeof category !== 'string')
        throw new WikiError('INVALID_CATEGORY', 'Wiki 分类无效。');
      if (domainId !== undefined && !isBusinessDomainId(domainId))
        throw new WikiError('INVALID_DOMAIN', '业务目录无效。');
      if (subtopic !== undefined && subtopic !== null && typeof subtopic !== 'string')
        throw new WikiError('INVALID_SUBTOPIC', '子主题须为字符串或 null。');
      if (category === undefined && domainId === undefined && subtopic === undefined)
        throw new WikiError('INVALID_WIKI_MAP_MOVE', '请至少提供一项归属变更。');
      return service.movePagePlacement(req.params.id, { baseRevision, category, domainId, subtopic });
    }),
  );
}
