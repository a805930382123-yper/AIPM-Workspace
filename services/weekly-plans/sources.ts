import type { Blueprint } from '../product-blueprints/types.ts';
import type { ProductBlueprintStore } from '../product-blueprints/store.ts';
import type { WorkItemStore } from '../work-items/store.ts';
import { isUuid } from '../storage/record-validators.ts';
import { StorageError } from '../storage/files.ts';
import type { WorkspaceVisibility } from '../workspace/visibility.ts';
import type { WeeklyPlanSources, WeeklyTaskLinks, WeeklyTaskView } from './types.ts';
import { invalid } from './validation.ts';

export type WeeklyBlueprintReader = Pick<ProductBlueprintStore, 'list' | 'get'> &
  Partial<Pick<ProductBlueprintStore, 'weeklySummaries'>>;
export function weeklyBlueprintSummary(b: Blueprint) {
  return {
    id: b.id,
    title: b.title,
    milestones: b.milestones.map(({ id, title, targetWeek, featureIds }) => ({
      id,
      title,
      targetWeek,
      featureIds,
    })),
    features: b.features.map(({ id, title }) => ({ id, title })),
    hypotheses: b.values
      .filter((v) => v.confidence === 'assumed')
      .map((v) => ({ id: v.id, title: v.advantage.trim() || '未命名价值假设' })),
  };
}
export async function loadSources(
  blueprints: WeeklyBlueprintReader,
  work: Pick<WorkItemStore, 'list'>,
): Promise<WeeklyPlanSources> {
  const result: WeeklyPlanSources = { blueprints: [], workItems: [], errors: [] };
  try {
    if (blueprints.weeklySummaries) Object.assign(result, await blueprints.weeklySummaries());
    else {
      const list = await blueprints.list();
      result.errors.push(
        ...list.errors.map((e) => ({
          id: isUuid(e.id) ? e.id : 'blueprints',
          message: '产品来源读取失败，无法全面评估风险。',
        })),
      );
      for (const item of list.items) {
        try {
          const { blueprint: b } = await blueprints.get(item.id);
          result.blueprints.push(weeklyBlueprintSummary(b));
        } catch {
          result.errors.push({ id: item.id, message: '产品详情读取失败，无法全面评估风险。' });
        }
      }
    }
  } catch {
    result.errors.push({ id: 'blueprints', message: '产品来源读取失败，无法全面评估风险。' });
  }
  try {
    result.workItems = (await work.list()).map(({ id, title }) => ({ id, title }));
  } catch {
    result.errors.push({ id: 'workItems', message: '工作事项来源读取失败，无法全面评估风险。' });
  }
  return result;
}
export async function visibleSources(sources: WeeklyPlanSources, visibility?: WorkspaceVisibility) {
  const restrictedWork = new Set<string>(),
    restrictedBlueprints = new Set<string>();
  if (!visibility) return { sources, restrictedWork, restrictedBlueprints };

  const errors = new Map(sources.errors.map((issue) => [issue.id, issue]));
  const blueprints: WeeklyPlanSources['blueprints'] = [];
  const workItems: WeeklyPlanSources['workItems'] = [];
  for (const id of new Set([...sources.blueprints.map((b) => b.id), ...errors.keys()].filter(isUuid))) {
    const result = await visibility.blueprint(id);
    if (result.status === 'visible') blueprints.push(weeklyBlueprintSummary(result.value));
    else if (result.status === 'restricted') {
      restrictedBlueprints.add(id);
      errors.delete(id);
    } else errors.set(id, { id, message: '产品关联来源读取失败。' });
  }
  for (const item of sources.workItems) {
    const result = await visibility.work(item.id);
    if (result.status === 'visible') workItems.push(item);
    else if (result.status === 'restricted') restrictedWork.add(item.id);
    else if (result.status === 'unavailable')
      errors.set(item.id, { id: item.id, message: '工作事项关联来源读取失败。' });
  }
  return { sources: { blueprints, workItems, errors: [...errors.values()] }, restrictedWork, restrictedBlueprints };
}

export function requireCompleteSources(sources: WeeklyPlanSources) {
  if (sources.errors.length)
    throw new StorageError(
      'WEEKLY_PLAN_SOURCE_ERROR',
      '关联来源读取失败，暂时无法全面评估周计划风险。请检查或恢复来源后重试。',
      500,
      {
        category: 'recovery',
        nextAction: 'inspect_or_restore',
        errors: sources.errors,
      },
    );
}
export function labelLinks(links: WeeklyTaskLinks, sources: WeeklyPlanSources): WeeklyTaskView['linkLabels'] {
  const result: WeeklyTaskView['linkLabels'] = {};
  const blueprint = sources.blueprints.find((b) => b.id === links.blueprintId);
  for (const key of Object.keys(links) as (keyof WeeklyTaskLinks)[]) {
    const source =
      key === 'blueprintId'
        ? blueprint
        : key === 'milestoneId'
          ? blueprint?.milestones.find((m) => m.id === links[key])
          : key === 'featureId'
            ? blueprint?.features.find((f) => f.id === links[key])
            : key === 'hypothesisId'
              ? blueprint?.hypotheses.find((h) => h.id === links[key])
              : sources.workItems.find((w) => w.id === links[key]);
    result[key] = source
      ? { available: true, title: source.title }
      : { available: false, message: key === 'hypothesisId' ? '关联不可用或已不再是假设' : '关联已不可用' };
  }
  return result;
}
export function validateNewLinks(
  links: WeeklyTaskLinks,
  previous: WeeklyTaskLinks | undefined,
  sources: WeeklyPlanSources,
) {
  const labels = labelLinks(links, sources);
  for (const key of Object.keys(links) as (keyof WeeklyTaskLinks)[]) {
    // Changing product also changes the ownership context of all its child references.
    const unchanged =
      previous?.[key] === links[key] && (key === 'workItemId' || previous?.blueprintId === links.blueprintId);
    if (!unchanged && !labels[key]?.available) invalid('关联不存在、不可访问或不属于所选产品，请重新选择。');
  }
}
