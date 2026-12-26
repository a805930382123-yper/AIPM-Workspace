import type { WeeklyPlanCommand, WeeklyTask } from '../weekly-plans/types.ts';

function latestCompletion(task: WeeklyTask): { at: string; previousStatus: 'todo' | 'doing' } | null {
  if (task.status !== 'done') return null;
  for (let i = task.history.length - 1; i >= 0; i--) {
    const entry = task.history[i]!;
    const status = entry.changes?.status;
    if (
      entry.type !== 'update_task' ||
      !status ||
      typeof status !== 'object' ||
      !('from' in status) ||
      !('to' in status)
    )
      continue;
    return status.to === 'done' && (status.from === 'todo' || status.from === 'doing')
      ? { at: entry.at, previousStatus: status.from }
      : null;
  }
  return null;
}

export function weeklyCompletedAt(task: WeeklyTask): string | null {
  return latestCompletion(task)?.at ?? null;
}

export function plannerWeekCommand(
  task: WeeklyTask,
  change: { done: boolean } | { targetWeek: string },
): WeeklyPlanCommand {
  const { id: taskId, ownerWeek, title, expectedOutput, actualOutput, estimateDays, links } = task;
  if ('targetWeek' in change) {
    return { type: 'carry_task', taskId, ownerWeek, targetWeek: change.targetWeek, reason: '通过首页工作日历顺延' };
  }
  const openStatus = task.status === 'doing' ? 'doing' : (latestCompletion(task)?.previousStatus ?? 'todo');
  return {
    type: 'update_task',
    taskId,
    ownerWeek,
    title,
    expectedOutput,
    actualOutput,
    estimateDays,
    links,
    status: change.done ? 'done' : openStatus,
  };
}
