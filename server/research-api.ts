import express, { type Express, type Request } from 'express';
import { ResearchService, type ResearchDependencies } from '../services/research/service.ts';
import { commandInput, draftInput, previewInput, viewInput } from '../services/research/validation.ts';
import { StorageError } from '../services/storage/files.ts';
import { localOrigin } from './automation-api.ts';

export function registerResearchRoutes(
  app: Express,
  deps: ResearchDependencies,
  canWriteWeek: (req: Request) => boolean,
) {
  const routes = express.Router();
  const research = new ResearchService(deps);
  routes.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!localOrigin(req)) throw new StorageError('RESEARCH_ORIGIN_FORBIDDEN', '仅允许本机可信页面访问资讯研究。', 403);
    if (req.method === 'POST') {
      if (!req.is('application/json')) throw new StorageError('RESEARCH_JSON_REQUIRED', '资讯研究操作需要 JSON。', 415);
      if (!canWriteWeek(req)) throw new StorageError('RESEARCH_TOKEN_INVALID', '会话令牌已失效，请刷新后重试。', 403);
    }
    next();
  });
  const json = express.json({ limit: '32kb', strict: true });
  routes.get('/', async (req, res) => {
    const { date, spaceId } = viewInput(req.query, research.today());
    res.json(await research.get(date, spaceId));
  });
  routes.get('/headlines', async (req, res) => {
    const { date } = viewInput(req.query, research.today(), true);
    res.json(await research.headlines(date));
  });
  routes.get('/drafts/:id', async (req, res) => {
    const { id, markdown } = draftInput(req.params.id, req.query);
    if (markdown) {
      const content = await research.markdown(id);
      res.attachment(`research-${id}.md`).type('text/markdown').send(content);
    } else {
      res.json(await research.draft(id));
    }
  });
  routes.post('/preview', json, async (req, res) => res.json(await research.preview(previewInput(req.body))));
  routes.post('/commands', json, async (req, res) =>
    res.json(await research.command(commandInput(req.body, research.today()))),
  );
  app.use('/api/research', routes);
}
