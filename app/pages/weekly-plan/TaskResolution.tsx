import { useEffect, useState } from 'react';
import type { WeeklyPlanCommand, WeeklyTaskView } from '../../../services/weekly-plans/types';

export function TaskResolution({
  task,
  action,
  currentWeek,
  busy,
  onSubmit,
  onCancel,
  onDirtyChange,
  onInputChange,
}: {
  task: WeeklyTaskView;
  action: 'carry' | 'abandon' | 'split';
  currentWeek: string;
  busy: boolean;
  onSubmit: (command: WeeklyPlanCommand) => Promise<boolean>;
  onCancel: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onInputChange: () => void;
}) {
  const [reason, setReason] = useState('');
  const [targetWeek, setTargetWeek] = useState(currentWeek > task.scheduledWeek ? currentWeek : '');
  const [children, setChildren] = useState([
    {
      title: '',
      expectedOutput: '',
      estimateDays: 0.5,
      scheduledWeek: currentWeek > task.scheduledWeek ? currentWeek : task.scheduledWeek,
    },
    {
      title: '',
      expectedOutput: '',
      estimateDays: 0.5,
      scheduledWeek: currentWeek > task.scheduledWeek ? currentWeek : task.scheduledWeek,
    },
  ]);
  const [dirty, setDirty] = useState(false);
  const labels = { carry: '顺延任务', abandon: '放弃任务', split: '拆分任务' };
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  const changed = () => {
    setDirty(true);
    onInputChange();
  };
  return (
    <section className="pb-panel weekly-editor" aria-label={labels[action]}>
      <h2>
        {labels[action]}：{task.title}
      </h2>
      <p>
        原计划 {task.scheduledWeek} · {task.estimateDays} 天。
        {action === 'split' ? '原任务保留为已拆分，子任务继承关联，实际产出清空。' : '保留任务 ID 和处理历史。'}
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const base = { ownerWeek: task.ownerWeek, taskId: task.id, reason };
          void onSubmit(
            action === 'carry'
              ? { type: 'carry_task', ...base, targetWeek }
              : action === 'abandon'
                ? { type: 'abandon_task', ...base }
                : { type: 'split_task', ...base, children },
          );
        }}
      >
        <fieldset className="weekly-form" disabled={busy}>
          {action === 'carry' && (
            <label className="pb-field">
              顺延到周
              <input
                type="week"
                required
                value={targetWeek}
                onChange={(event) => {
                  changed();
                  setTargetWeek(event.target.value);
                }}
              />
            </label>
          )}
          {action === 'split' && (
            <>
              {children.map((child, index) => (
                <fieldset key={index} className="weekly-split-child">
                  <legend>子任务 {index + 1}</legend>
                  <label className="pb-field">
                    子任务 {index + 1} 标题
                    <input
                      required
                      maxLength={120}
                      value={child.title}
                      onChange={(event) => {
                        changed();
                        setChildren(
                          children.map((item, i) => (i === index ? { ...item, title: event.target.value } : item)),
                        );
                      }}
                    />
                  </label>
                  <label className="pb-field">
                    子任务 {index + 1} 预期产出
                    <textarea
                      rows={2}
                      maxLength={4000}
                      value={child.expectedOutput}
                      onChange={(event) => {
                        changed();
                        setChildren(
                          children.map((item, i) =>
                            i === index ? { ...item, expectedOutput: event.target.value } : item,
                          ),
                        );
                      }}
                    />
                  </label>
                  <div className="weekly-two-cols">
                    <label className="pb-field">
                      子任务 {index + 1} 计划投入（天）
                      <input
                        type="number"
                        required
                        min={0.5}
                        max={7}
                        step={0.5}
                        value={child.estimateDays}
                        onChange={(event) => {
                          changed();
                          setChildren(
                            children.map((item, i) =>
                              i === index ? { ...item, estimateDays: event.target.valueAsNumber } : item,
                            ),
                          );
                        }}
                      />
                    </label>
                    <label className="pb-field">
                      子任务 {index + 1} 计划周
                      <input
                        type="week"
                        required
                        min={task.scheduledWeek}
                        value={child.scheduledWeek}
                        onChange={(event) => {
                          changed();
                          setChildren(
                            children.map((item, i) =>
                              i === index ? { ...item, scheduledWeek: event.target.value } : item,
                            ),
                          );
                        }}
                      />
                    </label>
                  </div>
                  {children.length > 2 && (
                    <button
                      type="button"
                      onClick={() => {
                        changed();
                        setChildren(children.filter((_, i) => i !== index));
                      }}
                    >
                      移除子任务 {index + 1}
                    </button>
                  )}
                </fieldset>
              ))}
              <p>
                拆分后总投入 {children.reduce((sum, child) => sum + (child.estimateDays || 0), 0)} 天（原投入{' '}
                {task.estimateDays} 天）。请在原因中说明投入调整。
              </p>
              <button
                type="button"
                disabled={children.length >= 10}
                onClick={() => {
                  changed();
                  setChildren([
                    ...children,
                    {
                      title: '',
                      expectedOutput: '',
                      estimateDays: 0.5,
                      scheduledWeek: currentWeek > task.scheduledWeek ? currentWeek : task.scheduledWeek,
                    },
                  ]);
                }}
              >
                添加子任务
              </button>
            </>
          )}
          <label className="pb-field">
            处理原因
            <textarea
              rows={3}
              required
              maxLength={1000}
              value={reason}
              onChange={(event) => {
                changed();
                setReason(event.target.value);
              }}
            />
          </label>
          <div className="weekly-actions">
            <button type="submit" className="primary-button">
              {busy ? '保存中…' : `确认${labels[action]}`}
            </button>
            <button type="button" onClick={onCancel}>
              取消处理
            </button>
            {dirty && <span>未保存</span>}
          </div>
        </fieldset>
      </form>
    </section>
  );
}
