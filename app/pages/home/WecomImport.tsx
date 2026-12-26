import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import { confirmWecom, previewWecom } from '../../api/planner';
import type {
  WecomConfirm,
  WecomInput,
  WecomPreview,
  WecomResult,
  WecomRow,
} from '../../../services/planner/wecom-types';
import { HomeDialog } from './HomeDialog';

const demo = '明天 14:30-15:30 运营复盘 [ID:demo-01]\n下周一 全天 整理访谈\n明天 9:00 跟进试点\n整理需求清单';
const statusLabels: Record<WecomRow['status'], string> = {
  new: '新增',
  existing: '已有',
  changed: '变更',
  cancelled: '取消',
  review: '待核实',
  conflict: '冲突',
  invalid: '无法识别',
};
const actionLabels = {
  add: '加入日历',
  update: '采用变更',
  remove: '移除本地副本',
  pending: '保留为未排期',
};
const schedule = ({ date, time }: Pick<WecomRow, 'date' | 'time'>) =>
  date ? date + ' ' + (time ?? '全天') : '未排期' + (time ? ' · ' + time : '');

export function WecomImport({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const [text, setText] = useState('');
  const [kind, setKind] = useState<WecomInput['kind']>('meeting');
  const [preview, setPreview] = useState<WecomPreview>();
  const [selected, setSelected] = useState<number[]>([]);
  const [result, setResult] = useState<WecomResult>();
  const [activity, setActivity] = useState<'preview' | 'confirm'>();
  const [error, setError] = useState('');
  const request = useRef<AbortController | undefined>(undefined);
  const retry = useRef<WecomConfirm | undefined>(undefined);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const textInput = useRef<HTMLTextAreaElement>(null);
  const focusText = useRef(false);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (preview || result) previewHeading.current?.focus();
    else if (focusText.current) {
      textInput.current?.focus();
      focusText.current = false;
    }
  }, [preview, result]);

  const clearPreview = () => {
    retry.current = undefined;
    setPreview(undefined);
    setSelected([]);
    setError('');
  };
  const start = (next: 'preview' | 'confirm') => {
    const controller = new AbortController();
    request.current = controller;
    setActivity(next);
    setError('');
    return controller.signal;
  };

  const end = (signal: AbortSignal) => {
    if (!signal.aborted) {
      request.current = undefined;
      setActivity(undefined);
    }
  };

  const load = async () => {
    if (request.current || !text.trim()) return;
    clearPreview();
    const signal = start('preview');
    try {
      const next = await previewWecom({ text, kind }, signal);
      if (signal.aborted) return;
      setPreview(next);
      setSelected(next.rows.filter((row) => row.action === 'add' && row.selected).map(({ index }) => index));
    } catch (problem) {
      if (!signal.aborted)
        setError(problem instanceof ApiError ? problem.message : '预览读取失败。已保留原文，可以重试。');
    } finally {
      end(signal);
    }
  };

  const confirm = async () => {
    if (request.current || !preview || !selected.length) return;
    const input = {
      text,
      kind,
      revision: preview.revision,
      today: preview.today,
      selected: [...selected].sort((a, b) => a - b),
    };
    const submission = retry.current ?? { ...input, operationId: crypto.randomUUID() };
    retry.current = submission;
    const signal = start('confirm');
    try {
      const saved = await confirmWecom(submission, signal);
      if (signal.aborted) return;
      clearPreview();
      setText('');
      setResult(saved);
      onImported();
    } catch (problem) {
      if (signal.aborted) return;
      if (problem instanceof ApiError && problem.status < 500) {
        retry.current = undefined;
        if ([401, 403, 409].includes(problem.status)) {
          focusText.current = true;
          clearPreview();
        }
        setError(problem.status === 409 ? '日历或解析日期已有更新。已保留原文，请重新预览并核对。' : problem.message);
      } else {
        setError('无法确认导入结果。可再次确认同一选择，系统会核对这次是否已写入。');
      }
    } finally {
      end(signal);
    }
  };

  return (
    <HomeDialog
      title="企微文本导入"
      onClose={onClose}
      closingDisabled={activity === 'confirm'}
      footer={
        preview && (
          <div className="home-planner-dialog-actions">
            <p className="home-focus-empty" aria-live="polite">
              已选 {selected.length} / {preview.rows.length} 条
            </p>
            <button
              type="button"
              className="primary-button"
              disabled={Boolean(activity) || !selected.length}
              onClick={() => void confirm()}
            >
              {activity === 'confirm' ? '正在导入…' : '确认导入'}
            </button>
          </div>
        )
      }
    >
      {result ? (
        <>
          <h3 ref={previewHeading} tabIndex={-1}>
            导入结果
          </h3>
          <p role="status">
            新增 {result.added} 条 · 更新 {result.updated} 条 · 移除 {result.removed} 条 · 未排期 {result.pending} 条 ·
            跳过 {result.skipped} 条
          </p>
          {result.pending > 0 && (
            <p className="home-focus-empty">缺日期的事项可在工作日历的「未排期企微事项」安排日期。</p>
          )}
          <div className="home-planner-dialog-actions">
            <button type="button" className="secondary-button" onClick={() => setResult(undefined)}>
              继续导入
            </button>
            <button type="button" className="primary-button" onClick={onClose}>
              返回工作日历
            </button>
          </div>
        </>
      ) : (
        <>
          {error && (
            <p className="home-planner-error" role="alert">
              {error}
            </p>
          )}
          {!preview && (
            <>
              <p className="home-focus-empty">
                手动粘贴企微日程或待办。文本仅在本机处理，无需授予账号权限。确认后只更新本地工作日历。
              </p>
              <form
                className="home-planner-dialog-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void load();
                }}
              >
                <div className="home-planner-dialog-actions">
                  <div className="home-focus-modes" role="group" aria-label="导入类型">
                    {(['meeting', 'task'] as const).map((option) => (
                      <button
                        key={option}
                        type="button"
                        aria-pressed={option === kind}
                        disabled={Boolean(activity)}
                        onClick={() => {
                          if (option !== kind) {
                            setKind(option);
                            clearPreview();
                          }
                        }}
                      >
                        {option === 'meeting' ? '日程' : '待办'}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={Boolean(activity) || Boolean(text && text !== demo)}
                    onClick={() => {
                      setText(demo);
                      clearPreview();
                    }}
                  >
                    使用演示文本
                  </button>
                </div>
                <label className="home-planner-dialog-label">
                  企微文本
                  <textarea
                    ref={textInput}
                    rows={5}
                    placeholder={'2026-12-28 14:30-15:30 运营复盘\n明天 9:00 跟进试点'}
                    value={text}
                    disabled={Boolean(activity)}
                    onChange={(event) => {
                      setText(event.currentTarget.value);
                      clearPreview();
                    }}
                  />
                </label>
                <p className="home-focus-empty">
                  每行一条，也可粘贴按标题、时间、地点分行的内容。时间范围只取开始时间，请核对识别出的完整日期。
                </p>
                <details className="home-personal-facts">
                  <summary>改期和取消如何标记</summary>
                  <p className="home-focus-empty">
                    [ID:a01] 匹配已导入的安排，[实例:2026-12-28] 区分系列中的单次日程，[已取消]
                    标明取消。标记供本地识别。
                  </p>
                </details>
                <div className="home-planner-dialog-actions">
                  <button type="submit" className="primary-button" disabled={Boolean(activity) || !text.trim()}>
                    {activity === 'preview' ? '正在预览…' : '预览导入'}
                  </button>
                </div>
              </form>
            </>
          )}
          {preview && (
            <section className="home-wecom-preview" aria-label="导入预览">
              <div className="home-planner-dialog-actions home-wecom-preview-heading">
                <h3 ref={previewHeading} tabIndex={-1}>
                  核对{kind === 'meeting' ? '日程' : '待办'}
                </h3>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={Boolean(activity)}
                  onClick={() => {
                    focusText.current = true;
                    clearPreview();
                  }}
                >
                  修改原文
                </button>
              </div>
              <p className="home-focus-empty">
                「今天」按上海日期 {preview.today} 解析。变更、取消或保留未排期需勾选确认。
              </p>
              {!preview.rows.length && <p className="home-focus-empty">没有可以核对的事项，请修改原文后重新预览。</p>}
              <ul className="home-wecom-rows">
                {preview.rows.map((row) => (
                  <li key={row.index}>
                    <label className="home-wecom-row">
                      <input
                        type="checkbox"
                        checked={selected.includes(row.index)}
                        disabled={Boolean(activity) || !row.action}
                        onChange={(event) => {
                          retry.current = undefined;
                          setError('');
                          setSelected(
                            event.currentTarget.checked
                              ? [...selected, row.index]
                              : selected.filter((index) => index !== row.index),
                          );
                        }}
                      />
                      <span className="home-wecom-row-copy">
                        <span className="home-wecom-row-heading">
                          <strong>{row.title || '标题待核对'}</strong>
                          <span className="home-wecom-status" data-status={row.status}>
                            {statusLabels[row.status]}
                          </span>
                        </span>
                        <span className="home-focus-empty">
                          第 {row.index} 行 · {schedule(row)}
                          {row.action && ' · ' + actionLabels[row.action]}
                        </span>
                        {row.previous && (
                          <span className="home-wecom-previous">
                            原本是「{row.previous.title}」，{schedule(row.previous)}。
                            {row.action === 'remove' && ' 确认后将移除本地副本。'}
                          </span>
                        )}
                        <span className="home-focus-empty">{row.message}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </HomeDialog>
  );
}
