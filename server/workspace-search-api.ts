import type { Express, Request, Response } from 'express';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { localOrigin } from './automation-api.ts';
import { isUuid } from '../services/storage/record-validators.ts';
import { wikiPageIdFromFilename } from '../services/wiki/store.ts';
import { validWeekKey } from '../services/weekly-plans/week.ts';
import type { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { taskLinksPass, workspaceVisibility } from '../services/workspace/visibility.ts';
import { SourcePolicyError } from '../services/meeting/source-policy.ts';

export function workspaceReadBoundary(req: Request, res: Response) {
  res.set('Cache-Control', 'no-store');
  if (localOrigin(req)) return true;
  res.status(403).json({ error: { code: 'FORBIDDEN', message: '仅允许本机访问。' } });
  return false;
}

export function workspaceReadError(res: Response, error: unknown) {
  if (error instanceof SourcePolicyError)
    return res.status(error.status).json({ error: { code: error.code, message: '来源不可用。' } });
  if ((error as { code?: string } | null)?.code === 'KNOWLEDGE_SOURCE_MISSING')
    return res.status(409).json({ error: { code: 'KNOWLEDGE_SOURCE_MISSING', message: '来源不可用。' } });
  return res.status(500).json({ error: { code: 'WORKSPACE_READ_ERROR', message: '无法读取工作区数据。' } });
}

type Deps = Parameters<typeof workspaceVisibility>[0] & {
  root: string;
  weeklyPlans: WeeklyPlanStore;
  visibility: ReturnType<typeof workspaceVisibility>;
};

export function registerWorkspaceSearchRoutes(app: Express, deps: Deps) {
  const { root, work, blueprints, prompts, weeklyPlans, visibility } = deps;
  type Summary = { kind: keyof typeof visibility | 'week'; id: string; title: string };

  app.get('/api/workspace/search-summary', async (req, res) => {
    if (!workspaceReadBoundary(req, res)) return;
    try {
      const fileNames = (directory: string) =>
        readdir(directory).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
          return [];
        });
      const rawDir = path.join(root, 'knowledge', 'raw');
      const [rawFolders, wikiFiles, workRows, blueprintIds, meetingFiles, promptRows, weeks] = await Promise.all([
        readdir(rawDir, { withFileTypes: true }),
        fileNames(path.join(root, 'knowledge', 'wiki')),
        work.scanForReminders(),
        blueprints.searchIds(),
        fileNames(path.join(root, 'meetings', 'records')),
        prompts.quickSearchSummary(),
        weeklyPlans.readSnapshot(),
      ]);
      const rawFiles = (
        await Promise.all(
          rawFolders.filter((entry) => entry.isDirectory()).map(({ name }) => fileNames(path.join(rawDir, name))),
        )
      ).flat();
      const rawIds = new Set(
        rawFiles
          .filter((file) => file.endsWith('.md'))
          .map((file) => path.basename(file, '.md'))
          .filter(isUuid),
      );
      const result: Summary[] = [];
      const add = <T>(
        kind: Summary['kind'],
        id: string,
        decision: { status: 'visible'; value: T } | { status: string },
        title: (value: T) => string,
      ) => {
        if ('value' in decision) result.push({ kind, id, title: title(decision.value) });
      };
      for (const id of rawIds) add('raw', id, await visibility.raw(id), (r) => r.title);
      for (const file of wikiFiles) {
        const id = wikiPageIdFromFilename(file);
        if (id) add('wiki', id, await visibility.wiki(id), (p) => p.title);
      }
      for (const { id } of workRows.items) add('work', id, await visibility.work(id), (i) => i.title);
      for (const id of blueprintIds) add('blueprint', id, await visibility.blueprint(id), (b) => b.title);
      for (const file of meetingFiles) {
        const id = path.basename(file, '.json');
        if (file.endsWith('.json') && isUuid(id)) add('meeting', id, await visibility.meeting(id), (m) => m.title);
      }
      for (const { id } of promptRows) add('prompt', id, await visibility.prompt(id), (p) => p.name);
      for (const { weekKey } of weeks.records) result.push({ kind: 'week', id: weekKey, title: weekKey });
      res.json(result);
    } catch (error) {
      workspaceReadError(res, error);
    }
  });

  function preview<T>(
    kind: string,
    read: (
      id: string,
    ) => Promise<{ status: 'visible'; value: T } | { status: 'missing' | 'restricted' | 'unavailable' }>,
    project: (item: T) => unknown,
  ) {
    app.get('/api/workspace/inspect-' + kind + '/:id', async (req, res) => {
      if (!workspaceReadBoundary(req, res)) return;
      const { id } = req.params;
      if (!isUuid(id)) {
        res.status(400).json({ error: { code: 'INVALID_ID', message: '来源标识无效。' } });
        return;
      }
      const item = await read(id);
      if (item.status === 'visible') res.json(project(item.value));
      else if (item.status === 'missing')
        res.status(404).json({ error: { code: 'NOT_FOUND', message: '没有找到这条来源。' } });
      else res.status(403).json({ error: { code: 'SOURCE_UNAVAILABLE', message: '来源不可用。' } });
    });
  }
  preview('work', visibility.work, (item) => ({
    title: item.title,
    ...(item.kind === 'product_analysis' ? { analysis: { goal: item.analysis.goal } } : { feedback: item.feedback }),
  }));
  preview('meeting', visibility.meeting, ({ title, meeting_date, description }) => ({
    title,
    meeting_date,
    description,
  }));
  preview('prompt', visibility.prompt, ({ name, body }) => ({ title: name, body }));
  preview('blueprint', visibility.blueprint, ({ title, oneLiner, context }) => ({
    title,
    oneLiner,
    background: context.background,
  }));
  app.get('/api/workspace/inspect-week/:weekKey', async (req, res) => {
    if (!workspaceReadBoundary(req, res)) return;
    const { weekKey } = req.params;
    if (!validWeekKey(weekKey)) {
      res.status(400).json({ error: { code: 'INVALID_WEEK', message: '周标识无效。' } });
      return;
    }
    try {
      const { records } = await weeklyPlans.readSnapshot();
      const owner = records.find((r) => r.weekKey === weekKey);
      const scheduled = records.flatMap((r) => r.tasks.filter((task) => task.scheduledWeek === weekKey));
      if (!owner && !scheduled.length) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: '没有找到这条周计划。' } });
        return;
      }
      const allowedWork = new Set<string>(),
        allowedBlueprint = new Set<string>();
      const workIds = new Set(scheduled.flatMap((t) => (t.links.workItemId ? [t.links.workItemId] : [])));
      const blueprintIds = new Set(scheduled.flatMap((t) => [t.links.blueprintId, t.aiSource?.blueprintId]));
      for (const id of workIds) if ((await visibility.work(id)).status === 'visible') allowedWork.add(id);
      for (const id of blueprintIds)
        if (id && (await visibility.blueprint(id)).status === 'visible') allowedBlueprint.add(id);
      const tasks = scheduled
        .filter((t) =>
          taskLinksPass(
            t,
            (id) => allowedWork.has(id),
            (id) => allowedBlueprint.has(id),
          ),
        )
        .map(({ title }) => ({ title }));
      res.json({ weekKey, goal: owner?.goal ?? '', tasks });
    } catch (error) {
      workspaceReadError(res, error);
    }
  });
}
