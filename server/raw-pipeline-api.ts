import type { Express, Request, Response, NextFunction } from 'express';
import {
  MAX_PDF_PAGES_PER_REQUEST,
  type IngestOptions,
  type RawIngestPipeline,
} from '../services/raw/ingest-pipeline.ts';
import { InputError } from './validation.ts';
import { workspaceReadBoundary } from './workspace-search-api.ts';

export function validateIngestOptions(fields: Record<string, unknown>, multipart: boolean): IngestOptions {
  if (
    ['authorizationMode', 'autoApproved', 'wikiMaintenanceMode'].some((key) => Object.hasOwn(fields, key)) ||
    fields.mode === 'auto_wiki'
  )
    throw new InputError('AUTO_WIKI_HTTP_FORBIDDEN', 'HTTP 写入不能自行声明 Wiki 自动维护授权。');
  const boolean = (key: 'localOnly' | 'autoOrganize') => {
    const value = fields[key];
    if (value === undefined || typeof value === 'boolean') return value;
    if (multipart && (value === 'true' || value === 'false')) return value === 'true';
    throw new InputError('INVALID_INGEST_OPTION', key + ' 必须为 true 或 false。');
  };
  const value = fields.autoScannedPdfMaxPages;
  const cap = multipart && typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : value;
  if (
    cap !== undefined &&
    (typeof cap !== 'number' || !Number.isSafeInteger(cap) || cap < 0 || cap > MAX_PDF_PAGES_PER_REQUEST)
  )
    throw new InputError('INVALID_INGEST_OPTION', '扫描 PDF 自动识别页数须为 0 至 ' + MAX_PDF_PAGES_PER_REQUEST + '。');
  return { localOnly: boolean('localOnly'), autoOrganize: boolean('autoOrganize'), autoScannedPdfMaxPages: cap };
}

export function registerRawPipelineRoutes(app: Express, pipeline: RawIngestPipeline) {
  const route =
    (work: (req: Request<{ id: string }>) => Promise<unknown>, code = 200) =>
    async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
      if (!workspaceReadBoundary(req, res)) return;
      try {
        res.status(code).json(await work(req));
      } catch (error) {
        next(error);
      }
    };
  app.get(
    '/api/raw/pipeline',
    route(() => pipeline.list()),
  );
  app.get(
    '/api/raw/:id/pipeline',
    route((req) => pipeline.status(req.params.id)),
  );
  app.get(
    '/api/raw/:id/note',
    route((req) => pipeline.note(req.params.id)),
  );
  app.post(
    '/api/raw/:id/pipeline/retry',
    route((req) => {
      const stage: unknown = req.body?.stage;
      if (
        Object.keys(req.body ?? {}).some((key) => key !== 'stage') ||
        (stage !== undefined &&
          stage !== 'index' &&
          stage !== 'note' &&
          stage !== 'pdf_scan' &&
          stage !== 'wiki_maintenance')
      )
        throw new InputError('INVALID_PIPELINE_STAGE', '请选择有效的单一处理阶段。');
      return pipeline.retry(req.params.id, stage);
    }, 202),
  );
  app.post(
    '/api/raw/:id/pipeline/continue-pdf',
    route((req) => {
      const { pages, maxPages } = req.body ?? {};
      const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
      if (
        (pages !== undefined &&
          (!Array.isArray(pages) ||
            !pages.length ||
            pages.length > MAX_PDF_PAGES_PER_REQUEST ||
            !pages.every(count) ||
            new Set(pages).size !== pages.length ||
            maxPages !== undefined)) ||
        (maxPages !== undefined && (!count(maxPages) || maxPages > MAX_PDF_PAGES_PER_REQUEST))
      )
        throw new InputError('INVALID_PDF_PAGE', '请提供有效的不重复页码或本批最多处理的页数。');
      return pipeline.continuePdf(req.params.id, { pages, maxPages });
    }, 202),
  );
}
