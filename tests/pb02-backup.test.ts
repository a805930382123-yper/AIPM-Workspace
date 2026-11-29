import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import type { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import type { WorkItemStore } from '../services/work-items/store.ts';
import { fixture, NEXT, NOW, PAST, WEEK } from './support/pb02-fixture.ts';

test('PB02 backup v1 contains owner records and receipts; legacy v1 without weekly plans remains readable', async (t) => {
  const f = await fixture(t);
  const archiveRoot = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb02-backup-'));
  t.after(() => rm(archiveRoot, { recursive: true, force: true }));
  const oldArchive = path.join(archiveRoot, 'legacy.json');
  await exportWorkspace(f.root, oldArchive);
  const original = await f.create(PAST, '保留归属周', 3);
  await f.command(WEEK, { type: 'carry_task', ownerWeek: PAST, taskId: original.id, targetWeek: WEEK, reason: '顺延' });
  const request = {
    operationId: randomUUID(),
    baseRevision: (await f.store.get(WEEK, NOW)).revision,
    command: {
      type: 'split_task',
      ownerWeek: PAST,
      taskId: original.id,
      reason: '备份前拆分',
      children: [
        { title: '本周子任务', expectedOutput: '输出一', estimateDays: 1, scheduledWeek: WEEK },
        { title: '下周子任务', expectedOutput: '输出二', estimateDays: 2, scheduledWeek: NEXT },
      ],
    },
  };
  const result = await f.store.execute(WEEK, request, NOW);
  const before = await readFile(f.file(PAST));
  const archive = path.join(archiveRoot, 'new.json');
  await exportWorkspace(f.root, archive);
  const parsed = JSON.parse(await readFile(archive, 'utf8'));
  assert.equal(parsed.version, 1);
  assert.ok(parsed.files.some((file: { path: string }) => file.path === 'weekly-plans/' + PAST + '.json'));
  const restoredRoot = path.join(archiveRoot, 'restored');
  await restoreWorkspace(archive, restoredRoot);
  assert.deepEqual(await readFile(path.join(restoredRoot, 'weekly-plans', PAST + '.json')), before);
  const noProducts: Pick<ProductBlueprintStore, 'list' | 'get'> = {
    list: async () => ({ items: [], errors: [] }),
    get: async () => {
      throw Error('no linked products');
    },
  };
  const noWork: Pick<WorkItemStore, 'list'> = { list: async () => [] };
  const restored = new WeeklyPlanStore(restoredRoot, noProducts, noWork);
  assert.equal((await restored.get(WEEK, NOW)).summary.plannedDays, 1);
  assert.equal((await restored.get(NEXT, NOW)).summary.plannedDays, 2);
  assert.ok((await restored.get(PAST, NOW)).departures.some((h) => h.taskId === original.id));
  const replay = await restored.execute(WEEK, request, NOW);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.taskIds, result.taskIds);
  assert.deepEqual(await readFile(path.join(restoredRoot, 'weekly-plans', PAST + '.json')), before);
  const legacyRoot = path.join(archiveRoot, 'legacy');
  await restoreWorkspace(oldArchive, legacyRoot);
  const legacy = await new WeeklyPlanStore(legacyRoot, noProducts, noWork).get(WEEK, NOW);
  assert.deepEqual(legacy.tasks, []);
  assert.equal(legacy.availableDays, null);
});
