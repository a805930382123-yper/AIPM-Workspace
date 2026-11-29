import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { buildWeeklyPlanReviewSection, weeklyReviewPeriod } from '../services/automation/weekly-review-snapshot.ts';
import {
  emptyWeeklyReviewUsage,
  WeeklyReviewStore,
  weeklyReviewMarkdown,
} from '../services/automation/weekly-review-store.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';

test('PB03 actual backup and fresh-root restore preserve legacy and plan review bytes and edit/archive behavior', async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb03-backup-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'source');
  const now = Date.parse('2026-11-23T01:00:00.000Z');
  const directory = path.join(root, 'state', 'automation', 'weekly-reviews');
  await mkdir(directory, { recursive: true });
  // A pre-PB03 persisted record has neither a weekly-plan section nor local optional fields.
  const oldPeriod = weeklyReviewPeriod(now, '2026-W46');
  const old = {
    weekKey: oldPeriod.weekKey,
    period: oldPeriod,
    revision: 1,
    status: 'draft',
    aiStatus: 'facts_only',
    snapshot: {
      hasActivity: true,
      sections: [
        {
          key: 'work',
          title: '工作事项进展',
          scope: 'period',
          status: 'ok',
          metrics: [{ ref: 'metric:work:closed', label: '本周关闭事项', count: 1 }],
          entries: [
            {
              ref: 'work:synthetic-legacy',
              title: '合成旧事项',
              status: '关闭',
              target: { kind: 'work', id: 'synthetic-legacy' },
            },
          ],
        },
      ],
    },
    draft: null,
    userMarkdown: '',
    generatedAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
    usage: emptyWeeklyReviewUsage(),
  };
  const oldFile = path.join(directory, '2026-W46.json');
  const oldBytes = JSON.stringify(old) + '\n';
  await writeFile(oldFile, oldBytes);
  const reviews = new WeeklyReviewStore(root, () => now);
  assert.equal((await reviews.get('2026-W46')).snapshot.sections[0].key, 'work');
  assert.equal(await readFile(oldFile, 'utf8'), oldBytes);
  const fixture = JSON.parse(await readFile('evals/cases/weekly-review/synthetic-v1.json', 'utf8'));
  const plan = fixture.cases.find((row: { id: string }) => row.id === 'plan-private-body').weeklyPlan;
  await mkdir(path.join(root, 'weekly-plans'), { recursive: true });
  await writeFile(path.join(root, 'weekly-plans', '2026-W47.json'), JSON.stringify(plan.records[0]));
  const unread = async (): Promise<never> => {
    throw Error('Synthetic backup does not read linked titles');
  };
  const plans = new WeeklyPlanStore(root, { list: unread, get: unread }, { list: unread });
  const period = weeklyReviewPeriod(now, '2026-W47');
  const section = await buildWeeklyPlanReviewSection(plans, period, now);
  assert.equal(section.status, 'ok');
  const current = await reviews.writeFacts(period, 0, { sections: [section], hasActivity: true });
  const newFile = path.join(directory, '2026-W47.json');
  const newBytes = await readFile(newFile);
  const archive = path.join(temp, 'backup.json');
  await exportWorkspace(root, archive);
  const stored = JSON.parse(await readFile(archive, 'utf8'));
  assert.equal(stored.version, 1);
  assert.ok(
    stored.files.some((file: { path: string }) => file.path === 'state/automation/weekly-reviews/2026-W46.json'),
  );
  assert.ok(
    stored.files.some((file: { path: string }) => file.path === 'state/automation/weekly-reviews/2026-W47.json'),
  );
  const restoredRoot = path.join(temp, 'restored');
  await restoreWorkspace(archive, restoredRoot);
  const restored = new WeeklyReviewStore(restoredRoot, () => now);
  assert.equal(
    await readFile(path.join(restoredRoot, 'state/automation/weekly-reviews/2026-W46.json'), 'utf8'),
    oldBytes,
  );
  assert.deepEqual(await readFile(path.join(restoredRoot, 'state/automation/weekly-reviews/2026-W47.json')), newBytes);
  assert.deepEqual(await restored.get('2026-W47'), current);
  assert.equal((await restored.list()).issues.length, 0);
  assert.equal((await restored.list()).items.length, 2);
  for (const week of ['2026-W46', '2026-W47']) {
    const record = await restored.get(week);
    const markdown = weeklyReviewMarkdown(record);
    if (week === '2026-W46') assert.ok(markdown.includes('合成旧事项'));
    else {
      for (const sentinel of ['GOAL_PRIVATE_SENTINEL', 'EXPECTED_PRIVATE_SENTINEL', 'ACTUAL_PRIVATE_SENTINEL'])
        assert.ok(markdown.replaceAll('\\_', '_').includes(sentinel), sentinel);
      assert.ok(markdown.includes('生成时点'));
      assert.deepEqual(record.snapshot.sections[0].entries[0].target, {
        kind: 'weekly-plan',
        id: '00000000-0000-4000-8000-000000000020',
        weekKey: '2026-W47',
      });
    }
    const edited = await restored.patch(week, record.revision, { userMarkdown: '合成人工审阅' });
    const archived = await restored.patch(week, edited.revision, { status: 'reviewed' });
    assert.equal((await restored.get(week)).status, 'reviewed');
    assert.equal(await restored.prepare(week), null);
    assert.ok(weeklyReviewMarkdown(archived).includes('合成人工审阅'));
  }
  assert.equal(await readFile(oldFile, 'utf8'), oldBytes);
  assert.deepEqual(await readFile(newFile), newBytes);
});
