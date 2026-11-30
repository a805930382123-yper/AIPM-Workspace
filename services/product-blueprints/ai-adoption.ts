import { isDeepStrictEqual } from 'node:util';
import { StorageError } from '../storage/files.ts';
import { isUuid } from '../storage/record-validators.ts';
import type { WeeklyPlanStore } from '../weekly-plans/store.ts';
import type { BlueprintAiItem, BlueprintAiReceipt, BlueprintAiRun, BlueprintAiRunComplete } from './ai-types.ts';
import type { ProductBlueprintStore } from './store.ts';
import type { Blueprint } from './types.ts';

function stale(): never {
  throw new StorageError('BLUEPRINT_AI_STALE_INPUT', '草稿的来源或目标已经修改，请核对现有内容并重新生成。', 409);
}

function assertCurrentInput(blueprint: Blueprint, run: BlueprintAiRunComplete) {
  const { input } = run;
  const current = {
    id: blueprint.id,
    title: blueprint.title,
    oneLiner: blueprint.oneLiner,
    ...blueprint.context,
    northStar: blueprint.vision.northStar,
    targetScope: blueprint.vision.targetScope,
    outOfScope: blueprint.vision.outOfScope,
  };
  const changed = <T extends { id: string }>(before: Partial<T>[] | undefined, rows: T[]) =>
    before?.some((snapshot) => {
      const row = rows.find((entry) => entry.id === snapshot.id);
      return !row || Object.entries(snapshot).some(([key, value]) => !isDeepStrictEqual(row[key as keyof T], value));
    });
  if (
    Object.entries(input.blueprint).some(([key, value]) => current[key as keyof typeof current] !== value) ||
    changed(input.values, blueprint.values) ||
    changed(input.features, blueprint.features) ||
    changed(input.milestones, blueprint.milestones)
  )
    stale();
  return current;
}

type BlueprintItem = Exclude<BlueprintAiItem, { type: 'weekly_task' }>;
const destinations = {
  persona: 'personas',
  pain: 'pains',
  value_challenge: 'risks',
  feature: 'features',
  blueprint: 'blueprint',
} as const;

function applyItem(blueprint: Blueprint, item: BlueprintItem) {
  const id = item.id;
  switch (item.type) {
    case 'persona':
      blueprint.personas.push({ id, ...item.data });
      break;
    case 'pain': {
      const quote = item.references.find((ref) => ref.kind === 'raw' && ref.quote);
      blueprint.pains.push({
        id,
        ...item.data,
        ...(item.data.kind === 'fact' && quote ? { evidence: { rawId: quote.id, quote: quote.quote } } : {}),
      });
      break;
    }
    case 'value_challenge':
      blueprint.vision.risks.push({
        id,
        text: `待验证 · ${item.data.challenge}\n验证建议：${item.data.validation}`,
      });
      break;
    case 'feature':
      blueprint.features.push({ id, ...item.data });
      break;
    case 'blueprint': {
      const { oneLiner, background, businessGoal, constraints, northStar, targetScope, outOfScope } = item.data;
      blueprint.oneLiner = oneLiner;
      Object.assign(blueprint.context, { background, businessGoal, constraints });
      Object.assign(blueprint.vision, { northStar, targetScope, outOfScope });
      break;
    }
  }
}

export class BlueprintAiAdoption {
  constructor(
    private readonly blueprints: ProductBlueprintStore,
    private readonly weeklyPlans: WeeklyPlanStore,
    private readonly runs: {
      get(blueprintId: string, runId: string): Promise<BlueprintAiRun>;
      requireCompleted(blueprintId: string, runId: string): Promise<BlueprintAiRunComplete>;
    },
  ) {}

  private async weeklyReceipts(blueprintId: string): Promise<BlueprintAiReceipt[]> {
    const { records } = await this.weeklyPlans.automationSnapshot();
    return records.flatMap(({ tasks }) =>
      tasks.flatMap(({ aiSource, id, ownerWeek, createdAt }) =>
        aiSource?.blueprintId === blueprintId
          ? [
              {
                runId: aiSource.runId,
                itemId: aiSource.itemId,
                target: 'weekly_task' as const,
                id,
                week: ownerWeek,
                at: createdAt,
              },
            ]
          : [],
      ),
    );
  }

  // All runs in a history response belong to the same blueprint.
  async withRunReceipts<T extends BlueprintAiRun>(runs: T[]): Promise<T[]> {
    const visible = runs.filter((run) => run.status === 'completed');
    if (!visible.length) return runs;
    const blueprintId = visible[0].blueprintId;
    const [blueprint, weekly] = await Promise.all([
      this.blueprints.aiAdoptions(blueprintId),
      visible.some((run) => run.capability === 'draft_weekly_tasks') ? this.weeklyReceipts(blueprintId) : [],
    ]);
    const receipts = [...blueprint, ...weekly];
    return runs.map((run) =>
      run.status === 'completed' ? { ...run, receipts: receipts.filter((receipt) => receipt.runId === run.id) } : run,
    );
  }

  async withReceipts<T extends BlueprintAiRun>(run: T): Promise<T> {
    return (await this.withRunReceipts([run]))[0];
  }

  async adopt(blueprintId: string, runId: string, input: unknown) {
    const request =
      input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
    const { itemId, baseRevision } = request;
    if (!isUuid(itemId) || typeof baseRevision !== 'number' || !Number.isSafeInteger(baseRevision) || baseRevision < 1)
      throw new StorageError('INVALID_BLUEPRINT_AI_ADOPTION', '请提供草稿条目和有效的构想版本。', 400);

    const result = await this.blueprints.adoptAiItem(blueprintId, async ({ blueprint }) => {
      const visible = await this.runs.get(blueprintId, runId);
      if (visible.status === 'completed' && visible.items.some((item) => item.id === itemId)) {
        const receipts =
          visible.capability === 'draft_weekly_tasks' ? await this.weeklyReceipts(blueprintId) : blueprint.aiAdoptions;
        const existing = receipts?.find((receipt) => receipt.runId === runId && receipt.itemId === itemId);
        if (existing) return { receipt: existing };
      }

      const run = await this.runs.requireCompleted(blueprintId, runId);
      const item = run.items.find((candidate) => candidate.id === itemId);
      if (!item) throw new StorageError('BLUEPRINT_AI_ITEM_NOT_FOUND', '没有找到该轮草稿条目。', 404);

      if (blueprint.revision !== baseRevision)
        throw new StorageError('REVISION_CONFLICT', '构想已有更新，请重新读取。', 409, {
          currentRevision: blueprint.revision,
        });
      const current = assertCurrentInput(blueprint, run);
      if (
        item.type === 'blueprint' &&
        Object.entries(item.data).every(([key, value]) => current[key as keyof typeof current] === value)
      )
        throw new StorageError('BLUEPRINT_AI_NO_CHANGE', '草稿与当前构想一致，无需采纳。', 409);

      const now = new Date();
      const source = { blueprintId, runId, itemId };
      const provenance = { runId, itemId, at: now.toISOString() };
      if (item.type === 'weekly_task') {
        const { week, title, deliverable, estimatedDays, milestoneId } = item.data;
        const { taskIds } = await this.weeklyPlans.createAiTask(
          week,
          {
            title,
            expectedOutput: deliverable,
            estimateDays: estimatedDays,
            links: { blueprintId, ...(milestoneId ? { milestoneId } : {}) },
          },
          source,
          now,
        );
        return { receipt: { ...provenance, target: 'weekly_task', id: taskIds[0], week } };
      }
      return {
        receipt: {
          ...provenance,
          target: destinations[item.type],
          id: item.type === 'blueprint' ? blueprintId : itemId,
        },
        apply: (draft: Blueprint) => applyItem(draft, item),
      };
    });
    return { ...result, run: await this.withReceipts(await this.runs.get(blueprintId, runId)) };
  }
}
