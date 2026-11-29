import { useEffect, useState } from 'react';
import type {
  WeeklyPlanCommand,
  WeeklyPlanSources,
  WeeklyTaskLinks,
  WeeklyTaskView,
} from '../../../services/weekly-plans/types';

export const taskStatusLabels = {
  todo: '待开始',
  doing: '进行中',
  done: '已完成',
  abandoned: '已放弃',
  split: '已拆分',
};
const linkNames: Record<keyof WeeklyTaskLinks, string> = {
  blueprintId: '产品构想',
  milestoneId: '里程碑',
  featureId: '功能',
  hypothesisId: '价值假设',
  workItemId: '工作事项',
};

export function TaskEditor({
  task,
  sources,
  busy,
  onSubmit,
  onCancel,
  onDirtyChange,
  onInputChange,
}: {
  task?: WeeklyTaskView;
  sources: WeeklyPlanSources | null;
  busy: boolean;
  onSubmit: (command: WeeklyPlanCommand) => Promise<boolean>;
  onCancel: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onInputChange: () => void;
}) {
  const initial = {
    title: task?.title ?? '',
    expectedOutput: task?.expectedOutput ?? '',
    actualOutput: task?.actualOutput ?? '',
    estimateDays: task?.estimateDays ?? 0.5,
    links: task?.links ?? {},
    status: (task?.status ?? 'todo') as 'todo' | 'doing' | 'done',
  };
  const [draft, setDraft] = useState(initial);
  const [baseline] = useState(JSON.stringify(initial));
  const dirty = JSON.stringify(draft) !== baseline;
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  const change = (patch: Partial<typeof draft>) => {
    onInputChange();
    setDraft({ ...draft, ...patch });
  };
  const blueprint = sources?.blueprints.find((item) => item.id === draft.links.blueprintId);
  const candidates = {
    blueprintId: sources?.blueprints ?? [],
    milestoneId: blueprint?.milestones ?? [],
    featureId: blueprint?.features ?? [],
    hypothesisId: blueprint?.hypotheses ?? [],
    workItemId: sources?.workItems ?? [],
  };
  return (
    <section className="pb-panel weekly-editor" aria-label={task ? '编辑任务' : '新建任务'}>
      <h2>{task ? '编辑任务' : '新建任务'}</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const { status, ...fields } = draft;
          void onSubmit(
            task
              ? { type: 'update_task', ownerWeek: task.ownerWeek, taskId: task.id, ...fields, status }
              : { type: 'create_task', ...fields },
          );
        }}
      >
        <fieldset className="weekly-form" disabled={busy}>
          <label className="pb-field">
            任务标题
            <input
              required
              maxLength={120}
              value={draft.title}
              onChange={(event) => change({ title: event.target.value })}
            />
          </label>
          <div className="weekly-two-cols">
            <label className="pb-field">
              预期产出
              <textarea
                rows={3}
                maxLength={4000}
                value={draft.expectedOutput}
                onChange={(event) => change({ expectedOutput: event.target.value })}
              />
            </label>
            <label className="pb-field">
              实际产出
              <textarea
                rows={3}
                maxLength={4000}
                value={draft.actualOutput}
                onChange={(event) => change({ actualOutput: event.target.value })}
              />
            </label>
          </div>
          <div className="weekly-two-cols">
            <label className="pb-field">
              计划投入（天）
              <input
                type="number"
                required
                min={0.5}
                max={7}
                step={0.5}
                value={draft.estimateDays}
                onChange={(event) => change({ estimateDays: event.target.valueAsNumber })}
              />
            </label>
            {task && (
              <label className="pb-field">
                任务状态
                <select
                  value={draft.status}
                  onChange={(event) => change({ status: event.target.value as typeof draft.status })}
                >
                  <option value="todo">待开始</option>
                  <option value="doing">进行中</option>
                  <option value="done">已完成</option>
                </select>
              </label>
            )}
          </div>
          <p>计划投入用于容量预估。完成时可稍后补充实际产出。</p>
          <fieldset className="weekly-links">
            <legend>关联（可选）</legend>
            {!sources && <p role="alert">关联候选暂不可读，已有引用仍保留；可重试读取或解除引用。</p>}
            {(Object.keys(linkNames) as (keyof WeeklyTaskLinks)[]).map((key) => {
              const selected = draft.links[key] ?? '';
              const missing = selected && !candidates[key].some((item) => item.id === selected);
              return (
                <label className="pb-field" key={key}>
                  {linkNames[key]}
                  <select
                    value={selected}
                    onChange={(event) => {
                      const links = { ...draft.links };
                      if (key === 'blueprintId') {
                        delete links.milestoneId;
                        delete links.featureId;
                        delete links.hypothesisId;
                      }
                      if (event.target.value) links[key] = event.target.value;
                      else delete links[key];
                      change({ links });
                    }}
                  >
                    <option value="">不关联</option>
                    {missing && <option value={selected}>关联不可用（保留原 ID）</option>}
                    {candidates[key].map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.title}
                      </option>
                    ))}
                  </select>
                  {missing && <small>{task?.linkLabels[key]?.message ?? '引用不可用，可保留或解除。'}</small>}
                </label>
              );
            })}
          </fieldset>
          <div className="weekly-actions">
            <button className="primary-button" type="submit">
              {busy ? '保存中…' : task ? '保存任务' : '创建任务'}
            </button>
            <button type="button" onClick={onCancel}>
              取消编辑
            </button>
            {dirty && <span>未保存</span>}
          </div>
        </fieldset>
      </form>
    </section>
  );
}
