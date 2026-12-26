import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import { getPersonalWeekly, savePersonalWeekly } from '../../api/planner';
import type { PersonalWeekly } from '../../../services/planner/personal-types';
import { calendarWeek, shiftCalendarDate } from './calendarProjection';
import { HomeDialog } from './HomeDialog';

type NoteDraft = { value: string; baseNote: string };
type Week = 'current' | 'previous';
type Activity = 'read' | 'save' | 'copy' | 'export';
const factKinds = { task: '个人待办', meeting: '会议已勾选', weekly: '周任务', work: '已关闭的工作事项' };

function difference(before: PersonalWeekly, after: PersonalWeekly) {
  const previous = new Map(before.facts.map((fact) => [fact.id, fact]));
  const current = new Set(after.facts.map((fact) => fact.id));
  let added = 0;
  let revised = 0;
  for (const fact of after.facts) {
    const old = previous.get(fact.id);
    if (!old) added++;
    else if (old.date !== fact.date || old.title !== fact.title || old.kind !== fact.kind) revised++;
  }
  const removed = before.facts.filter(({ id }) => !current.has(id)).length;
  return added || removed || revised
    ? `完成依据有变化。新增 ${added} 条，移出 ${removed} 条，更新 ${revised} 条。请核对下方当前可见的依据。`
    : '周报有更新，请核对当前摘要、来源提示和个人补充。';
}

function markdown(report: PersonalWeekly, note: string) {
  return [
    `# 个人周报（${report.start} 至 ${report.end}）`,
    report.partialWeek ? '本周截至预览时。' : '',
    report.lines.length ? report.lines.map((line) => '- ' + line).join('\n') : '暂无可汇报的完成记录。',
    note.trim() ? '## 个人补充\n\n' + note : '',
    report.warnings.length ? '## 来源缺口\n\n' + report.warnings.map((line) => '- ' + line).join('\n') : '',
    '',
  ]
    .filter(Boolean)
    .join('\n\n')
    .concat('\n');
}

export function PersonalWeeklyPreview({ todayKey, accessDenied }: { todayKey: string; accessDenied: boolean }) {
  const [open, setOpen] = useState(false);
  const [week, setWeek] = useState<Week>('current');
  const [currentStart, setCurrentStart] = useState<string>();
  const [report, setReport] = useState<PersonalWeekly>();
  const [drafts, setDrafts] = useState<Record<string, NoteDraft | undefined>>({});
  const [activity, setActivity] = useState<Activity>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const activeRequest = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => activeRequest.current?.abort(), []);
  useEffect(() => {
    if (accessDenied) activeRequest.current?.abort();
  }, [accessDenied]);
  if (accessDenied && (open || report)) {
    setOpen(false);
    setReport(undefined);
  }

  const draft = report ? drafts[report.weekKey] : undefined;
  const dirty = Boolean(draft && draft.value !== report?.note);
  const noteConflict = dirty && draft?.baseNote !== report?.note;

  const updateDraft = (weekKey: string, update: NoteDraft | undefined) =>
    setDrafts((previous) => ({ ...previous, [weekKey]: update }));
  const start = (next: Activity) => {
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    setActivity(next);
    setNotice('');
    setError('');
    return controller.signal;
  };
  const end = (signal: AbortSignal) => {
    if (!signal.aborted) {
      activeRequest.current = undefined;
      setActivity(undefined);
    }
  };
  const loadError = (problem: unknown) => {
    setReport(undefined);
    setError(
      problem instanceof ApiError && (problem.status === 401 || problem.status === 403)
        ? '个人周报访问权限已失效。已收起周报内容。'
        : '无法读取当前周报或完成依据，请重试。',
    );
  };

  const load = async (next: Week, before?: PersonalWeekly, saveConflict = false) => {
    const signal = start('read');
    setWeek(next);
    setReport(undefined);
    try {
      const key =
        next === 'previous' ? calendarWeek(shiftCalendarDate('week', currentStart ?? todayKey, -1)) : undefined;
      const latest = await getPersonalWeekly(key, signal);
      if (signal.aborted) return;
      if (next === 'current') setCurrentStart(latest.start);
      setReport(latest);
      if (before?.weekKey === latest.weekKey && (before.basis !== latest.basis || before.revision !== latest.revision))
        setNotice(difference(before, latest));
      if (saveConflict) setError('保存遇到更新。已保留你的输入，请核对当前依据与补充后再保存。');
    } catch (problem) {
      if (!signal.aborted) loadError(problem);
    } finally {
      end(signal);
    }
  };

  const save = async () => {
    if (!report || !draft || !dirty || noteConflict || activeRequest.current) return;
    const { weekKey, basis, revision } = report;
    const signal = start('save');
    try {
      const latest = await savePersonalWeekly({ weekKey, basis, revision, note: draft.value }, signal);
      if (signal.aborted) return;
      updateDraft(weekKey, undefined);
      setReport(latest);
      setNotice('已保存个人补充。');
    } catch (problem) {
      if (signal.aborted) return;
      if (problem instanceof ApiError && problem.status === 409) {
        await load(week, report, true);
      } else if (problem instanceof ApiError && (problem.status === 401 || problem.status === 403)) {
        loadError(problem);
      } else {
        setError(
          problem instanceof ApiError && problem.status < 500
            ? problem.message
            : '无法确认补充是否保存。已保留你的输入，请刷新周报核对。',
        );
      }
    } finally {
      end(signal);
    }
  };

  const share = async (kind: 'copy' | 'export') => {
    if (!report || noteConflict || activeRequest.current) return;
    const signal = start(kind);
    let latest: PersonalWeekly;
    try {
      latest = await getPersonalWeekly(report.weekKey, signal);
    } catch (problem) {
      if (!signal.aborted) loadError(problem);
      end(signal);
      return;
    }
    if (signal.aborted) return;
    setReport(latest);
    if (
      latest.weekKey !== report.weekKey ||
      latest.basis !== report.basis ||
      latest.revision !== report.revision ||
      latest.partialWeek !== report.partialWeek ||
      JSON.stringify(latest.warnings) !== JSON.stringify(report.warnings)
    ) {
      setNotice(difference(report, latest) + ' 核对后再复制或导出。');
      end(signal);
      return;
    }
    try {
      const text = markdown(latest, dirty && draft ? draft.value : latest.note);
      if (kind === 'copy') {
        await navigator.clipboard.writeText(text);
      } else {
        const href = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = href;
        link.download = '个人周报-' + latest.weekKey + '.md';
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(href), 1000);
      }
      if (!signal.aborted) setNotice(kind === 'copy' ? '已复制周报。' : '已导出 Markdown。');
    } catch {
      if (!signal.aborted)
        setError(kind === 'copy' ? '未能写入剪贴板，请检查浏览器权限后重试。' : 'Markdown 导出失败，请重试。');
    } finally {
      end(signal);
    }
  };

  return (
    <>
      <button
        type="button"
        className="secondary-button"
        aria-haspopup="dialog"
        disabled={accessDenied}
        onClick={() => {
          setOpen(true);
          void load('current');
        }}
      >
        周报预览
      </button>
      {open && !accessDenied && (
        <HomeDialog
          title="个人周报预览"
          closingDisabled={activity === 'save'}
          onClose={() => {
            activeRequest.current?.abort();
            setReport(undefined);
            setOpen(false);
          }}
        >
          <div className="home-planner-dialog-actions">
            <div className="home-focus-modes" role="group" aria-label="周报周期">
              {(['current', 'previous'] as const).map((key) => (
                <button
                  type="button"
                  key={key}
                  aria-pressed={week === key}
                  disabled={Boolean(activity && activity !== 'read')}
                  onClick={() => {
                    if (key !== week) void load(key);
                  }}
                >
                  {key === 'current' ? '本周' : '上周'}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="secondary-button"
              disabled={Boolean(activity)}
              onClick={() => void load(week, report)}
            >
              刷新周报
            </button>
          </div>
          {activity === 'read' && <p role="status">正在读取完成记录…</p>}
          {error && (
            <p className="home-planner-error" role="alert">
              {error}
            </p>
          )}
          {notice && (
            <p className="home-planner-status" role="status">
              {notice}
            </p>
          )}
          {report && (
            <>
              <p className="home-focus-period">
                <time dateTime={report.start}>{report.start}</time> 至 <time dateTime={report.end}>{report.end}</time>
                {report.partialWeek && '（本周截至预览时）'}
              </p>
              {report.changed && !notice && (
                <p className="home-planner-status">完成记录与此前保存或准备周报时有变化，请核对当前依据。</p>
              )}
              {report.warnings.length > 0 && (
                <div className="home-planner-dialog-warning" role="status">
                  <strong>部分来源暂不可用</strong>
                  <ul>
                    {report.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </div>
              )}
              <section className="home-personal-summary" aria-label="系统摘要">
                {report.lines.length ? (
                  <ul>
                    {report.lines.map((line, index) => (
                      <li key={index}>{line}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="home-focus-empty">这周暂无可汇报的完成记录。</p>
                )}
              </section>
              {report.facts.length > 0 && (
                <details className="home-personal-facts">
                  <summary>查看完成依据（{report.facts.length}）</summary>
                  <ul>
                    {report.facts.map(({ id, title, date, kind }) => (
                      <li key={id}>
                        {title}
                        <small>
                          <time dateTime={date}>{date}</time> · {factKinds[kind]}
                        </small>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              <label className="home-planner-dialog-label">
                个人补充
                <textarea
                  rows={3}
                  maxLength={4000}
                  value={draft?.value ?? report.note}
                  disabled={Boolean(activity)}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    updateDraft(
                      report.weekKey,
                      value === report.note
                        ? undefined
                        : {
                            value,
                            baseNote: draft?.baseNote ?? report.note,
                          },
                    );
                  }}
                />
              </label>
              {dirty && <p className="home-focus-empty">已保留当前输入。保存个人补充后，刷新页面也能找回。</p>}
              {noteConflict && (
                <div className="home-planner-dialog-warning">
                  <b>已保存的补充有更新</b>
                  <p className="home-personal-note">{report.note || '补充已清空。'}</p>
                  <div className="home-planner-dialog-actions">
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => updateDraft(report.weekKey, undefined)}
                    >
                      使用已保存补充
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => updateDraft(report.weekKey, { value: draft!.value, baseNote: report.note })}
                    >
                      保留我的输入
                    </button>
                  </div>
                </div>
              )}
              <div className="home-planner-dialog-actions">
                <button
                  type="button"
                  className="secondary-button"
                  disabled={Boolean(activity) || !dirty || noteConflict}
                  onClick={() => void save()}
                >
                  {activity === 'save' ? '正在保存…' : '保存个人补充'}
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={Boolean(activity) || noteConflict}
                  onClick={() => void share('export')}
                >
                  {activity === 'export' ? '正在核对…' : '导出 Markdown'}
                </button>
                <button
                  type="button"
                  className="primary-button"
                  disabled={Boolean(activity) || noteConflict}
                  onClick={() => void share('copy')}
                >
                  {activity === 'copy' ? '正在核对…' : '复制周报'}
                </button>
              </div>
            </>
          )}
        </HomeDialog>
      )}
    </>
  );
}
