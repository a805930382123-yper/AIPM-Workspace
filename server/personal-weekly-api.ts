import express, { type Express } from 'express';
import type { PersonalWeeklyStore } from '../services/planner/personal-weekly.ts';
import { StorageError } from '../services/storage/files.ts';

export function registerPersonalWeeklyRoutes(app: Express, store: PersonalWeeklyStore) {
  app.get('/api/planner/personal-weekly', async (req, res) => {
    if (Object.keys(req.query).some((key) => key !== 'week')) {
      throw new StorageError('PERSONAL_WEEKLY_INVALID', '周报查询只接受一个周标识。', 400);
    }
    res.json(await store.get(req.query.week));
  });
  app.post('/api/planner/personal-weekly', express.json({ limit: '32kb', strict: true }), async (req, res) => {
    if (Object.keys(req.query).length) {
      throw new StorageError('PERSONAL_WEEKLY_INVALID', '请在保存内容中提供周标识。', 400);
    }
    res.json(await store.save(req.body));
  });
}
