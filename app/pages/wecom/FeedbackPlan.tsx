import { useEffect, useRef, useState } from 'react';
import { shanghaiDateKey } from '../../../services/home/today-model';
import type { WecomConfirm, WecomInput, WecomPreview, WecomRow } from '../../../services/planner/wecom-types';
import { ApiError } from '../../api/client';
import { confirmWecom, previewWecom } from '../../api/planner';
import { isDateKey, shiftCalendarDate } from '../home/calendarProjection';
import './feedback-plan.css';

type Preview = Pick<WecomPreview, 'revision' | 'today'> & { input: WecomInput; row: WecomRow };
type Schedule = Pick<WecomRow, 'date' | 'time'>;

const scheduleText = ({ date, time }: Schedule) => [date ?? '未排期', time].filter(Boolean).join(' · ');
const uncertainSave = '暂时无法确认保存结果。可重试确认同一安排，系统会核对这次是否已写入。';

export function FeedbackPlan({
  initialTitle,
  onBusyChange,
  onDirty,
  onSaved,
}: {
  initialTitle: string;
  onBusyChange: (busy: boolean) => void;
  onDirty: () => void;
  onSaved: (date: string | null) => void;
}) {
  const [title, setTitle] = useState(initialTitle);
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [preview, setPreview] = useState<Preview>();
  const [saved, setSaved] = useState<WecomRow>();
  const [activity, setActivity] = useState<'preview' | 'confirm'>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState<WecomConfirm>();
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);

  const edited = () => {
    setPreview(undefined);
    setError('');
    setRetry(undefined);
    onDirty();
  };

  const changeDate = (next: string) => {
    if (next === date) return;
    setDate(next);
    if (!next) setTime('');
    edited();
  };

  const load = async () => {
    const trimmed = title.trim();
    if (request.current || !trimmed) return;
    if ((date && !isDateKey(date)) || (time && !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(time))) {
      setError('请检查日期和开始时间。');
      return;
    }
    setTitle(trimmed);
    const input: WecomInput = {
      kind: 'task',
      text: `标题：${trimmed}${date ? `\n时间：${date}${time ? ` ${time}` : ''}` : ''}`,
    };
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setActivity('preview');
    try {
      const { rows, revision, today } = await previewWecom(input, controller.signal);
      if (controller.signal.aborted) return;
      const [row] = rows;
      // The text importer can interpret source markers and attachments even inside a title field.
      const matches =
        rows.length === 1 &&
        row.index === 1 &&
        row.title === trimmed &&
        row.date === (date || null) &&
        row.time === (time || null);
      const canAdd =
        matches && (row.status === 'new' || row.status === 'review') && row.action === (date ? 'add' : 'pending');
      if (canAdd || (matches && row.status === 'existing' && row.action === null)) {
        setPreview({ input, revision, today, row });
      } else {
        setError('预览与填写的安排不一致。请检查标题中的标记、链接或附加信息，再重新预览。');
      }
    } catch (problem) {
      if (!controller.signal.aborted)
        setError(problem instanceof ApiError ? problem.message : '暂时无法预览。已保留填写内容，可以重试。');
    } finally {
      if (!controller.signal.aborted) {
        request.current = undefined;
        setActivity(undefined);
      }
    }
  };

  const confirm = async () => {
    if (request.current || !preview || preview.row.action === null) return;
    const { input, revision, today, row } = preview;
    const submission = retry ?? {
      ...input,
      revision,
      today,
      selected: [row.index],
      operationId: crypto.randomUUID(),
    };
    const controller = new AbortController();
    request.current = controller;
    setRetry(submission);
    setError('');
    setActivity('confirm');
    onBusyChange(true);
    try {
      const result = await confirmWecom(submission, controller.signal);
      if (controller.signal.aborted) return;
      if (
        result.added !== (row.date ? 1 : 0) ||
        result.pending !== (row.date ? 0 : 1) ||
        result.updated !== 0 ||
        result.removed !== 0 ||
        result.skipped !== 0
      ) {
        setError(uncertainSave);
        return;
      }
      setSaved(row);
      onSaved(row.date);
    } catch (problem) {
      if (controller.signal.aborted) return;
      if (problem instanceof ApiError && problem.status < 500) {
        setPreview(undefined);
        setRetry(undefined);
        setError(problem.status === 409 ? '日历或日期已有变化。已保留填写内容，请重新预览并核对。' : problem.message);
      } else {
        setError(uncertainSave);
      }
    } finally {
      if (!controller.signal.aborted) {
        request.current = undefined;
        setActivity(undefined);
        onBusyChange(false);
      }
    }
  };

  if (saved) {
    return (
      <div className="feedback-plan-summary" role="status">
        <strong>{saved.date ? '已加入工作日历' : '已保留为未排期'}</strong>
        <p>
          {saved.title} · {scheduleText(saved)}
        </p>
        {!saved.date && <p>可在工作日历的「未排期企微事项」中安排日期。</p>}
      </div>
    );
  }

  const today = shanghaiDateKey();
  const row = preview?.row;
  const ready = row && row.action !== null;
  const confirmLabel = row?.previous ? '确认另建待办' : row?.date ? '确认加入工作日历' : '确认保留为未排期';
  return (
    <div className="feedback-plan">
      <fieldset className="feedback-plan-fields" aria-label="跟进安排" disabled={Boolean(activity)}>
        <label>
          跟进标题
          <input
            value={title}
            maxLength={120}
            onChange={(event) => {
              setTitle(event.currentTarget.value);
              edited();
            }}
          />
        </label>
        <div className="feedback-plan-quick" role="group" aria-label="快速选日期（上海时间）">
          {[
            { label: '今天', offset: 0 },
            { label: '明天', offset: 1 },
            { label: '未排期', offset: null },
          ].map(({ label, offset }) => (
            <button
              key={label}
              type="button"
              className="secondary-button"
              aria-pressed={date === (offset === null ? '' : shiftCalendarDate('day', today, offset))}
              onClick={() => changeDate(offset === null ? '' : shiftCalendarDate('day', shanghaiDateKey(), offset))}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="feedback-plan-schedule">
          <label>
            日期（上海时间）
            <input
              type="date"
              min="0001-01-01"
              max="9999-12-31"
              value={date}
              onChange={(event) => changeDate(event.currentTarget.value)}
            />
          </label>
          {date && (
            <label>
              开始时间（可选）
              <input
                type="time"
                value={time}
                onChange={(event) => {
                  setTime(event.currentTarget.value);
                  edited();
                }}
              />
            </label>
          )}
        </div>
      </fieldset>
      {row && (
        <div className="feedback-plan-summary" role="status">
          {row.status === 'existing' ? (
            <>
              <strong>已匹配安排记录</strong>
              <p>本次填写与现有或历史安排相符，不会重复新增。实际安排以工作日历为准。</p>
            </>
          ) : (
            <>
              <strong>核对新增待办</strong>
              <p>
                {row.title} · {scheduleText(row)}
              </p>
              {row.previous && (
                <p>
                  已有同名安排「{row.previous.title}」 · {scheduleText(row.previous)}。确认后另建一条。
                </p>
              )}
            </>
          )}
        </div>
      )}
      {error && (
        <p className="feedback-plan-error" role="alert">
          {error}
        </p>
      )}
      {ready ? (
        <button
          key="confirm"
          type="button"
          className="primary-button feedback-plan-action"
          disabled={Boolean(activity)}
          onClick={() => void confirm()}
        >
          {activity === 'confirm' ? '正在确认…' : retry ? '重试确认' : confirmLabel}
        </button>
      ) : (
        row?.status !== 'existing' && (
          <button
            key="preview"
            type="button"
            className="primary-button feedback-plan-action"
            disabled={Boolean(activity) || !title.trim()}
            onClick={() => void load()}
          >
            {activity === 'preview' ? '正在预览…' : '预览待办'}
          </button>
        )
      )}
    </div>
  );
}
