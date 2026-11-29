import type { WeeklyTaskHistory } from '../../../services/weekly-plans/types';

export function SplitHistory({ entry }: { entry: WeeklyTaskHistory }) {
  if (entry.type !== 'split_task') return null;
  const targets = entry.changes?.targets;
  const days = entry.changes?.estimateDays;
  return (
    <>
      {days &&
      typeof days === 'object' &&
      'from' in days &&
      'to' in days &&
      typeof days.from === 'number' &&
      typeof days.to === 'number' ? (
        <p>
          计划投入调整：{days.from} 天 → {days.to} 天
        </p>
      ) : null}
      {Array.isArray(targets) && (
        <ul>
          {targets.map((target: unknown, index) => {
            if (
              !target ||
              typeof target !== 'object' ||
              !('taskId' in target) ||
              !('weekKey' in target) ||
              typeof target.taskId !== 'string' ||
              typeof target.weekKey !== 'string'
            )
              return null;
            return (
              <li key={index}>
                子任务 {target.taskId} → {target.weekKey}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
