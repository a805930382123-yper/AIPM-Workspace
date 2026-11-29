import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { WeeklyPlanStore } from '../../services/weekly-plans/store.ts';
import type { WeeklyPlanCommand, WeeklyTask, WeeklyTaskLinks } from '../../services/weekly-plans/types.ts';
import type { Blueprint } from '../../services/product-blueprints/types.ts';
import type { ProductBlueprintStore } from '../../services/product-blueprints/store.ts';
import type { WorkItemStore } from '../../services/work-items/store.ts';
import type { WorkItemSummary } from '../../services/work-items/types.ts';
import { StorageError } from '../../services/storage/files.ts';

export const NOW = new Date('2026-11-29T04:00:00Z');
export const WEEK = '2026-W48';
export const NEXT = '2026-W49';
export const PAST = '2026-W47';

export function blueprint(title: string, targetWeek = WEEK): Blueprint {
  const featureId = randomUUID();
  return {
    id: randomUUID(),
    revision: 1,
    title,
    oneLiner: '',
    status: 'planning',
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    context: { background: '', businessGoal: '', constraints: '' },
    links: { rawIds: [], wikiIds: [], workItemIds: [] },
    personas: [],
    scenarios: [],
    pains: [],
    alternatives: [],
    values: [
      { id: randomUUID(), personaIds: [], painIds: [], advantage: '价值假设', confidence: 'assumed', validation: '' },
    ],
    features: [
      { id: featureId, title: '功能', description: '', valueIds: [], priority: 'must', phase: 'mvp', wontReason: '' },
    ],
    vision: { northStar: '', targetScope: '', outOfScope: '', metrics: [], risks: [] },
    milestones: [{ id: randomUUID(), title: '里程碑', targetWeek, featureIds: [featureId], deliverable: '' }],
  };
}

export async function fixture(t: TestContext, products: Blueprint[] = []) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb02-store-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workItems: WorkItemSummary[] = [
    {
      id: randomUUID(),
      title: '工作事项',
      kind: 'customer_issue',
      revision: 1,
      status: 'triage',
      updatedAt: NOW.toISOString(),
    },
  ];
  const reads = { list: 0, details: new Map<string, number>(), work: 0 };
  const failures = { product: false, details: false, work: false };
  const productStore: Pick<ProductBlueprintStore, 'list' | 'get'> = {
    list: async () => {
      reads.list++;
      if (failures.product) throw Error('secret product path C:/private');
      return {
        items: products.map(({ id, title, oneLiner, status, updatedAt, revision }) => ({
          id,
          title,
          oneLiner,
          status,
          updatedAt,
          revision,
        })),
        errors: [],
      };
    },
    get: async (id) => {
      reads.details.set(id, (reads.details.get(id) ?? 0) + 1);
      if (failures.details) throw Error('secret detail path C:/private');
      const product = products.find((b) => b.id === id);
      if (!product) throw new StorageError('PRODUCT_BLUEPRINT_NOT_FOUND', 'missing', 404);
      return { blueprint: structuredClone(product), checks: [], sources: { raw: [], wiki: [], workItems: [] } };
    },
  };
  const workStore: Pick<WorkItemStore, 'list'> = {
    list: async () => {
      reads.work++;
      if (failures.work) throw Error('secret work path C:/private');
      return structuredClone(workItems);
    },
  };
  const restart = () => new WeeklyPlanStore(root, productStore, workStore);
  const store = restart();
  const command = async (weekKey: string, value: WeeklyPlanCommand, operationId = randomUUID()) =>
    store.execute(
      weekKey,
      { operationId, baseRevision: (await store.get(weekKey, NOW)).revision, command: value },
      NOW,
    );
  const create = async (weekKey = WEEK, title = '任务', estimateDays = 1, links: WeeklyTaskLinks = {}) => {
    const result = await command(weekKey, {
      type: 'create_task',
      title,
      estimateDays,
      links,
      expectedOutput: '预期产出',
      actualOutput: '',
    });
    return result.view.tasks.find((task) => task.id === result.taskIds[0])!;
  };
  const file = (weekKey = WEEK) => path.join(root, 'weekly-plans', weekKey + '.json');
  const record = async (weekKey = WEEK) => JSON.parse(await readFile(file(weekKey), 'utf8'));
  return { root, store, products, workItems, reads, failures, restart, command, create, file, record };
}

export const editTask = (task: WeeklyTask, changes: Partial<WeeklyTask> = {}): WeeklyPlanCommand =>
  ({
    type: 'update_task',
    ownerWeek: task.ownerWeek,
    taskId: task.id,
    title: task.title,
    expectedOutput: task.expectedOutput,
    actualOutput: task.actualOutput,
    estimateDays: task.estimateDays,
    links: task.links,
    status: 'doing',
    ...changes,
  }) as WeeklyPlanCommand;

export const statusError = (status: number) => (error: unknown) => {
  assert.ok(error instanceof StorageError, String(error));
  assert.equal(error.status, status);
  return true;
};
