import type {
  WeeklyPlanRecord,
  WeeklyPlanSources,
  WeeklyPlanView,
  WeeklyPlanWarning,
  WeeklyTask,
  WeeklyTaskView,
} from './types.ts';
import { labelLinks } from './sources.ts';
import { validWeekKey, weeksBetween } from './week.ts';

const unfinished = (t: WeeklyTask) => t.status === 'todo' || t.status === 'doing';
const sum = (tasks: WeeklyTask[]) => tasks.reduce((n, t) => n + t.estimateDays, 0);
export function projectPlan(
  records: WeeklyPlanRecord[],
  sources: WeeklyPlanSources,
  weekKey: string,
  currentWeek: string,
  revision: string,
): WeeklyPlanView {
  const all = records
    .flatMap((r) => r.tasks)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const project = (task: WeeklyTask): WeeklyTaskView => ({ ...task, linkLabels: labelLinks(task.links, sources) });
  const tasks = all.filter((t) => t.scheduledWeek === weekKey).map(project);
  const overdueTasks = all.filter((t) => t.scheduledWeek < currentWeek && unfinished(t)).map(project);
  const metadata = records.find((r) => r.weekKey === weekKey);
  const availableDays = metadata?.availableDays ?? null;
  const active = tasks.filter((t) => t.status !== 'abandoned' && t.status !== 'split');
  const plannedDays = sum(active);
  const summary = {
    total: active.length,
    done: active.filter((t) => t.status === 'done').length,
    plannedDays,
    availableDays,
    overloaded: availableDays === null ? null : plannedDays > availableDays,
  };
  const warnings: WeeklyPlanWarning[] = [];
  if (summary.overloaded)
    warnings.push({
      code: 'week_overload',
      message: `本周计划 ${plannedDays} 天，可用 ${availableDays} 天，超载 ${plannedDays - availableDays!} 天。`,
      taskIds: active.map((t) => t.id),
      requiredDays: plannedDays,
      capacityDays: availableDays!,
    });
  if (availableDays === null)
    warnings.push({
      code: 'capacity_unknown',
      message: '本周容量待设置，无法判断是否超载。',
      taskIds: active.map((t) => t.id),
    });
  for (const task of all) {
    const labels = labelLinks(task.links, sources);
    if (Object.values(labels).some((label) => !label.available))
      warnings.push({
        code: 'link_unavailable',
        message: `任务“${task.title}”的关联不可用，相关里程碑风险不可全面评估。`,
        taskIds: [task.id],
      });
  }
  const milestones = sources.blueprints.flatMap((b) => b.milestones.map((m) => ({ ...m, blueprintId: b.id })));
  const linked = (m: (typeof milestones)[number], t: WeeklyTask) =>
    t.links.blueprintId === m.blueprintId &&
    (t.links.milestoneId === m.id ||
      (!!t.links.featureId &&
        m.featureIds.includes(t.links.featureId) &&
        !!sources.blueprints.find((b) => b.id === m.blueprintId)?.features.some((f) => f.id === t.links.featureId)));
  for (const m of milestones) {
    const related = all.filter((t) => linked(m, t));
    const remaining = related.filter(unfinished);
    const fields = {
      blueprintId: m.blueprintId,
      milestoneId: m.id,
      targetWeek: m.targetWeek,
      taskIds: remaining.map((t) => t.id),
    };
    if (!validWeekKey(m.targetWeek)) {
      warnings.push({ ...fields, code: 'capacity_unknown', message: `里程碑“${m.title}”未设置有效目标周，无法评估。` });
      continue;
    }
    if (!related.length)
      warnings.push({ ...fields, code: 'milestone_unplanned', message: `里程碑“${m.title}”尚未拆为任务。` });
    if (remaining.some((t) => t.scheduledWeek > m.targetWeek))
      warnings.push({
        ...fields,
        code: 'milestone_late',
        message: `里程碑“${m.title}”有任务排期晚于里程碑 ${m.targetWeek}。`,
      });
    if (m.targetWeek < currentWeek && remaining.length)
      warnings.push({
        ...fields,
        code: 'milestone_overdue',
        message: `里程碑“${m.title}”已延期，仍有 ${sum(remaining)} 天未完成。`,
      });
  }
  // Evaluate each distinct deadline across products, so shared tasks and capacity count once.
  const deadlines = [
    ...new Set(milestones.map((m) => m.targetWeek).filter((w) => validWeekKey(w) && w >= currentWeek)),
  ].sort();
  const currentDone = sum(all.filter((t) => t.scheduledWeek === currentWeek && t.status === 'done'));
  for (const deadline of deadlines) {
    const dueMilestones = milestones.filter((m) => validWeekKey(m.targetWeek) && m.targetWeek <= deadline);
    const required = all.filter(
      (t) =>
        unfinished(t) &&
        ((t.scheduledWeek >= currentWeek && t.scheduledWeek <= deadline) || dueMilestones.some((m) => linked(m, t))),
    );
    const requiredDays = sum(required);
    const declared = records.filter(
      (r) => r.weekKey >= currentWeek && r.weekKey <= deadline && r.availableDays !== null,
    );
    const capacityDays = declared.reduce((n, r) => n + r.availableDays!, 0) - currentDone;
    const fields = { targetWeek: deadline, taskIds: required.map((t) => t.id), requiredDays, capacityDays };
    const basis = `从 ${currentWeek} 至 ${deadline}，跨产品去重需求 ${requiredDays} 天；当前周按整周声明容量计算，并扣除本周已完成 ${currentDone} 天。`;
    if (declared.length !== weeksBetween(currentWeek, deadline))
      warnings.push({ ...fields, code: 'capacity_unknown', message: `${basis}窗口内有周未设容量，容量信息不足。` });
    else if (requiredDays > capacityDays)
      warnings.push({
        ...fields,
        code: 'capacity_shortfall',
        message: `${basis}可用容量 ${capacityDays} 天，缺口 ${requiredDays - capacityDays} 天。`,
      });
  }
  return {
    weekKey,
    currentWeek,
    revision,
    goal: metadata?.goal ?? '',
    availableDays,
    tasks,
    overdueTasks,
    warnings,
    summary,
    departures: all.flatMap((t) =>
      t.history
        .filter(
          (h) =>
            h.fromWeek === weekKey && ((h.type === 'carry_task' && h.toWeek !== weekKey) || h.type === 'split_task'),
        )
        .map((h) => ({ ...h, taskId: t.id, ownerWeek: t.ownerWeek, title: t.title })),
    ),
  };
}
