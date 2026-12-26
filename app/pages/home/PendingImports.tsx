import { useEffect, useRef, useState } from 'react';
import type { PlannerCommand, PlannerView } from '../../../services/planner/types';
import { formatCalendarDate, isDateKey } from './calendarProjection';

export function PendingImports({
  view,
  selectedDate,
  busy,
  readError,
  apply,
  onScheduled,
  onDismiss,
}: {
  view: PlannerView | null;
  selectedDate: string;
  busy: boolean;
  readError: string;
  apply: (command: PlannerCommand, message: string) => Promise<boolean>;
  onScheduled: (date: string) => void;
  onDismiss: () => void;
}) {
  const [action, setAction] = useState<{ id: string; type: 'move' | 'remove' }>();
  const [date, setDate] = useState(selectedDate);
  const dateInput = useRef<HTMLInputElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const pending = view?.pending ?? [];

  useEffect(() => {
    if (action?.type === 'move') dateInput.current?.focus();
    if (action?.type === 'remove') confirmButton.current?.focus();
  }, [action]);

  const dismiss = () => {
    setAction(undefined);
    onDismiss();
  };

  return pending.length ? (
    <ul className="home-pending-list">
      {pending.map((item) => (
        <li key={item.id}>
          <div className="home-pending-title">
            <b>{item.title}</b>
            <small>
              {item.kind === 'meeting' ? '日程' : '待办'}
              {item.time && ' · ' + item.time}
            </small>
          </div>
          {action?.id !== item.id ? (
            <div className="home-planner-dialog-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={busy}
                aria-label={`排期「${item.title}」`}
                onClick={() => {
                  setDate(selectedDate);
                  setAction({ id: item.id, type: 'move' });
                }}
              >
                排期
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={busy}
                aria-label={`移除「${item.title}」`}
                onClick={() => setAction({ id: item.id, type: 'remove' })}
              >
                移除
              </button>
            </div>
          ) : action.type === 'move' ? (
            <form
              className="home-planner-dialog-actions"
              onSubmit={async (event) => {
                event.preventDefault();
                if (!isDateKey(date) || busy) return;
                if (await apply({ type: 'move', id: item.id, date }, '已安排到' + formatCalendarDate(date) + '。')) {
                  dismiss();
                  onScheduled(date);
                }
              }}
            >
              <label className="home-planner-dialog-label">
                安排日期
                <input
                  type="date"
                  ref={dateInput}
                  value={date}
                  required
                  min="0001-01-01"
                  max="9999-12-31"
                  readOnly={busy}
                  onChange={(event) => setDate(event.currentTarget.value)}
                />
              </label>
              <button type="submit" className="primary-button" disabled={busy || !isDateKey(date)}>
                排入日历
              </button>
              <button type="button" className="secondary-button" disabled={busy} onClick={dismiss}>
                取消
              </button>
            </form>
          ) : (
            <div className="home-planner-dialog-actions" role="group" aria-label="确认移除未排期事项">
              <p>移除本地事项「{item.title}」？</p>
              <button
                type="button"
                ref={confirmButton}
                className="primary-button"
                disabled={busy}
                onClick={async () => {
                  if (await apply({ type: 'remove', id: item.id }, '已移除未排期事项。')) dismiss();
                }}
              >
                确认移除
              </button>
              <button type="button" className="secondary-button" disabled={busy} onClick={dismiss}>
                取消
              </button>
            </div>
          )}
        </li>
      ))}
    </ul>
  ) : (
    <p className="home-focus-empty">
      {view ? '暂无未排期的企微事项。' : readError ? '未排期事项暂不可用。' : '正在读取…'}
    </p>
  );
}
