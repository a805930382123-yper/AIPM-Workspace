import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { PlannerStore } from '../services/planner/store.ts';
import type { PlannerCommand, PlannerRequest, PlannerView } from '../services/planner/types.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { fixture, NOW, WEEK } from './support/pb02-fixture.ts';

test('P1b old backup restores read-only and new backup preserves planning order, weekly history, and retries', async (t) => {
  const f = await fixture(t);
  const archiveRoot = await mkdtemp(path.join(os.tmpdir(), 'aipm-p1b-backup-'));
  t.after(() => rm(archiveRoot, { recursive: true, force: true }));
  const day = '2026-11-29';
  const task = await f.create(WEEK, '旧库留存周任务');
  const weeklyId = 'weekly:' + task.id;
  const ownerBytes = await readFile(f.file());
  const former = path.join(archiveRoot, 'former.json');
  await exportWorkspace(f.root, former);

  function open(root: string) {
    const weekly = new WeeklyPlanStore(
      root,
      {
        list: async () => ({ items: [], errors: [] }),
        get: async () => {
          throw new Error('合成库无构想');
        },
      },
      { list: async () => [] },
    );
    return new PlannerStore(root, weekly);
  }
  function request(view: PlannerView, command: PlannerCommand): PlannerRequest {
    return { baseRevision: view.revision, baseWeeklyRevision: view.weeklyRevision, operationId: randomUUID(), command };
  }

  const legacyRoot = path.join(archiveRoot, 'restored-legacy');
  await restoreWorkspace(former, legacyRoot);
  const legacy = open(legacyRoot);
  const initial = await legacy.get(day, day, NOW);
  assert.deepEqual(initial.items, []);
  assert.deepEqual(initial.unscheduled, [{ id: weeklyId, title: task.title, scheduledWeek: WEEK }]);
  assert.deepEqual(await legacy.get(day, day, NOW), initial);
  await assert.rejects(access(path.join(legacyRoot, 'state', 'planner')), { code: 'ENOENT' });
  const ownerFile = path.join('weekly-plans', WEEK + '.json');
  assert.deepEqual(await readFile(path.join(legacyRoot, ownerFile)), ownerBytes);

  const planner = new PlannerStore(f.root, f.store);
  await planner.execute(request(await planner.get(day, day, NOW), { type: 'move', id: weeklyId, date: day }), NOW);
  const create = request(await planner.get(day, day, NOW), {
    type: 'create',
    title: '手记会议',
    kind: 'meeting',
    date: day,
    time: '09:30',
  });
  const localId = (await planner.execute(create, NOW)).id;
  assert.ok(localId);
  await planner.execute(
    request(await planner.get(day, day, NOW), { type: 'order', date: day, ids: [localId, weeklyId] }),
    NOW,
  );
  const ordered = await planner.get(day, day, NOW);
  assert.deepEqual(
    ordered.items.map(({ id }) => id),
    [localId, weeklyId],
  );
  const done = request(ordered, { type: 'complete', id: weeklyId, done: true });
  await planner.execute(done, NOW);
  const planned = await planner.get(day, day, NOW);
  assert.equal(planned.items.find(({ id }) => id === weeklyId)?.completedAt, NOW.toISOString());
  assert.deepEqual(planned.stats, { todayOpen: 1, todayMeetings: 1, weekDone: 1 });

  const archive = path.join(archiveRoot, 'current.json');
  await exportWorkspace(f.root, archive);
  const entries = JSON.parse(await readFile(archive, 'utf8')) as { version: number; files: { path: string }[] };
  assert.equal(entries.version, 1);
  const plannerFiles = entries.files.filter(({ path }) => path.startsWith('state/planner/'));
  assert.ok(plannerFiles.length);
  const restoredRoot = path.join(archiveRoot, 'restored-current');
  await restoreWorkspace(archive, restoredRoot);
  const restored = open(restoredRoot);
  assert.deepEqual(await restored.get(day, day, NOW), planned);
  assert.equal((await restored.execute(create, NOW)).replayed, true);
  assert.equal((await restored.execute(done, NOW)).replayed, true);
  assert.deepEqual(await restored.get(day, day, NOW), planned);
  for (const name of [...plannerFiles.map(({ path }) => path), ownerFile])
    assert.deepEqual(await readFile(path.join(restoredRoot, name)), await readFile(path.join(f.root, name)));
});
