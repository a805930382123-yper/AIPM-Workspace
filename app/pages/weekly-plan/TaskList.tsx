import { BlurSwap, isMotionDisabled } from '../../motion';
import { Fragment } from 'react';
import { AnimatePresence, m } from 'motion/react';
import type { WeeklyTaskView } from '../../../services/weekly-plans/types';
import { dateText } from '../../api/client';
import { taskStatusLabels } from './TaskEditor';
import { SplitHistory } from './SplitHistory';
import type { WorkspaceTab } from '../product-blueprint/BlueprintWorkspace';

export type TaskAction = 'edit' | 'carry' | 'abandon' | 'split';
const historyLabels = {
  create_task: '创建',
  update_task: '编辑',
  carry_task: '顺延',
  abandon_task: '放弃',
  split_task: '拆分',
};
const linkLabels = {
  blueprintId: '产品',
  milestoneId: '里程碑',
  featureId: '功能',
  hypothesisId: '价值假设',
  workItemId: '工作事项',
};

const linkSections = {
  blueprintId: 'background',
  milestoneId: 'concept',
  featureId: 'features',
  hypothesisId: 'values',
} as const;

export function TaskList({
  tasks,
  busy,
  onAction,
  onOpenWorkItem,
  onOpenBlueprint,
}: {
  tasks: WeeklyTaskView[];
  busy: boolean;
  onAction: (task: WeeklyTaskView, action: TaskAction) => void;
  onOpenWorkItem?: (id: string) => void;
  onOpenBlueprint?: (id: string, section: WorkspaceTab) => void;
}) {
  const animated = !isMotionDisabled() && tasks.length <= 50;
  const Presence = animated ? AnimatePresence : Fragment;
  const Row = animated ? m.li : 'li';
  const motionProps = animated
    ? {
        layout: 'position' as const,
        initial: { opacity: 0 },
        animate: { opacity: 1 },
        exit: { opacity: 0 },
        transition: { duration: 0.16 },
      }
    : {};
  const ordered = [...tasks].sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done'));
  return (
    <ul className="weekly-task-list">
      <Presence>
        {ordered.map((task) => (
          <Row {...motionProps} key={task.id} className="weekly-task">
            <div className="weekly-task-heading">
              <h3>{task.title}</h3>
              <span className={`weekly-status weekly-status-${task.status}`}>
                <BlurSwap swapKey={task.status}>{taskStatusLabels[task.status]}</BlurSwap>
              </span>
            </div>
            <p className="weekly-task-meta">
              {task.scheduledWeek} · 计划投入 {task.estimateDays} 天
            </p>
            {task.expectedOutput && (
              <p className="weekly-output">
                <strong>预期产出：</strong>
                {task.expectedOutput}
              </p>
            )}
            {task.actualOutput && (
              <p className="weekly-output">
                <strong>实际产出：</strong>
                {task.actualOutput}
              </p>
            )}
            <ul className="weekly-link-labels">
              {(Object.keys(linkLabels) as (keyof typeof task.links)[]).map((key) => {
                const id = task.links[key];
                if (!id) return null;
                const label = task.linkLabels[key];
                const blueprintId = task.links.blueprintId;
                const open =
                  key === 'workItemId'
                    ? onOpenWorkItem && (() => onOpenWorkItem(id))
                    : onOpenBlueprint && blueprintId && (() => onOpenBlueprint(blueprintId, linkSections[key]));
                return (
                  <li key={key}>
                    {linkLabels[key]}：
                    {label?.available && open ? (
                      <button className="text-button" type="button" disabled={busy} onClick={open}>
                        {label.title}
                      </button>
                    ) : label?.available ? (
                      label.title
                    ) : (
                      (label?.message ?? '关联不可用')
                    )}
                  </li>
                );
              })}
            </ul>
            <div className="weekly-actions">
              {task.status !== 'abandoned' && task.status !== 'split' && (
                <button type="button" disabled={busy} onClick={() => onAction(task, 'edit')}>
                  编辑任务
                </button>
              )}
              {(task.status === 'todo' || task.status === 'doing') && (
                <>
                  <button type="button" disabled={busy} onClick={() => onAction(task, 'carry')}>
                    顺延
                  </button>
                  <button type="button" disabled={busy} onClick={() => onAction(task, 'abandon')}>
                    放弃
                  </button>
                  <button type="button" disabled={busy} onClick={() => onAction(task, 'split')}>
                    拆分
                  </button>
                </>
              )}
            </div>
            <details className="weekly-history">
              <summary>任务历史</summary>
              <p>
                任务 ID：{task.id} · 创建周：{task.ownerWeek}
                {task.parentId ? ` · 父任务：${task.parentId}` : ''}
              </p>
              <ol>
                {task.history.map((entry, index) => (
                  <li key={`${entry.operationId}-${index}`}>
                    <strong>{historyLabels[entry.type]}</strong> · {dateText(entry.at)} · 来源周 {entry.fromWeek}
                    {entry.toWeek ? ` → ${entry.toWeek}` : ''}
                    {entry.reason && <p>原因：{entry.reason}</p>}
                    {entry.parentId && <p>父任务：{entry.parentId}</p>}
                    {!!entry.childIds?.length && <p>子任务：{entry.childIds.join('、')}</p>}
                    <SplitHistory entry={entry} />
                  </li>
                ))}
              </ol>
            </details>
          </Row>
        ))}
      </Presence>
    </ul>
  );
}
