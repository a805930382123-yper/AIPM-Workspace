import { AnimatedNumber, ProgressRing, BlurSwap, useToast } from '../../motion';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, dateText } from '../../api/client';
import {
  executeWeeklyPlanCommand,
  getCurrentWeeklyPlan,
  getWeeklyPlan,
  getWeeklyPlanSources,
} from '../../api/weekly-plans';
import type {
  WeeklyPlanCommand,
  WeeklyPlanRequest,
  WeeklyPlanSources,
  WeeklyPlanView,
  WeeklyTaskView,
} from '../../../services/weekly-plans/types';
import { recordRecentTarget } from '../home/recentTargets';
import type { WorkspaceTab } from '../product-blueprint/BlueprintWorkspace';
import { validWeekKey, weeksBetween } from '../../../services/weekly-plans/week';
import { updateRouteQuery } from '../../router/routes';
import { TaskEditor } from './TaskEditor';
import { TaskResolution } from './TaskResolution';
import { TaskList, type TaskAction } from './TaskList';
import { SplitHistory } from './SplitHistory';

type Editor = { action: 'new' } | { action: TaskAction; task: WeeklyTaskView };

export function WeeklyPlanPanel({
  onDirtyChange,
  onBusyChange,
  onWeekViewed,
  onOpenWorkItem,
  onOpenBlueprint,
}: {
  onDirtyChange: (dirty: boolean) => void;
  onBusyChange: (busy: boolean) => void;
  onWeekViewed?: (week: string) => void;
  onOpenWorkItem?: (id: string) => void;
  onOpenBlueprint?: (id: string, section: WorkspaceTab) => void;
}) {
  const toast = useToast();
  const [view, setView] = useState<WeeklyPlanView | null>(null);
  const viewedWeek = view?.weekKey;
  useEffect(() => {
    if (viewedWeek) {
      recordRecentTarget('weekly-plan', viewedWeek);
      onWeekViewed?.(viewedWeek);
    }
  }, [viewedWeek, onWeekViewed]);
  const [sources, setSources] = useState<WeeklyPlanSources | null>(null);
  const [weekInput, setWeekInput] = useState(() => new URLSearchParams(window.location.search).get('week') ?? '');
  const [goal, setGoal] = useState('');
  const [availableDays, setAvailableDays] = useState(5);
  const [metaTouched, setMetaTouched] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [editorDirty, setEditorDirty] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [sourceError, setSourceError] = useState('');
  const [notice, setNotice] = useState('');
  const working = useRef(false);
  const retry = useRef<{ fingerprint: string; request: WeeklyPlanRequest } | null>(null);
  const invalidateRetry = useCallback(() => {
    retry.current = null;
    setNotice('');
  }, []);
  const metaDirty =
    !!view &&
    (goal !== view.goal || availableDays !== (view.availableDays ?? 5) || (view.availableDays === null && metaTouched));
  const dirty = metaDirty || editorDirty;
  useEffect(() => {
    if (editor)
      document.querySelector<HTMLElement>('.weekly-editor')?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }, [editor]);
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    onBusyChange(busy);
  }, [busy, onBusyChange]);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (dirty || busy) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty, busy]);
  useEffect(() => {
    let active = true;
    const week = new URLSearchParams(window.location.search).get('week');
    void Promise.allSettled([
      validWeekKey(week) ? getWeeklyPlan(week) : getCurrentWeeklyPlan(),
      getWeeklyPlanSources(),
    ]).then(([plan, refs]) => {
      if (!active) return;
      if (plan.status === 'fulfilled') {
        setView(plan.value);
        setGoal(plan.value.goal);
        setAvailableDays(plan.value.availableDays ?? 5);
        setWeekInput(plan.value.weekKey);
        updateRouteQuery((params) => {
          params.set('blueprintTab', 'weekly');
          params.set('week', plan.value.weekKey);
        });
      } else setReadError(plan.reason instanceof Error ? plan.reason.message : '周计划读取失败，请重试。');
      if (refs.status === 'fulfilled') setSources(refs.value);
      else setSourceError('关联候选读取失败，请重试；容量和里程碑提示可能不完整。');
      setBusy(false);
    });
    return () => {
      active = false;
    };
  }, []);
  const reload = async (week?: string, replaceDrafts = false) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setReadError('');
    setNotice('');
    try {
      const [plan, refs] = await Promise.allSettled([
        week ? getWeeklyPlan(week) : getCurrentWeeklyPlan(),
        getWeeklyPlanSources(),
      ]);
      if (refs.status === 'fulfilled') {
        setSources(refs.value);
        setSourceError('');
      } else {
        setSources(null);
        setSourceError('关联候选读取失败，请重试；容量和里程碑提示可能不完整。');
      }
      if (plan.status === 'rejected') throw plan.reason;
      const next = plan.value;
      setView(next);
      setWeekInput(next.weekKey);
      if (replaceDrafts || !view) {
        setGoal(next.goal);
        setAvailableDays(next.availableDays ?? 5);
        setMetaTouched(false);
        setEditor(null);
        setEditorDirty(false);
        retry.current = null;
      }
      updateRouteQuery((params) => {
        params.set('blueprintTab', 'weekly');
        params.set('week', next.weekKey);
      });
      setNotice(replaceDrafts ? `已打开 ${next.weekKey}` : '已读取最新版本，未保存输入仍保留。');
    } catch (cause) {
      setReadError(cause instanceof Error ? cause.message : '周计划读取失败，请重试。');
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  const refreshSources = async () => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setSourceError('');
    try {
      setSources(await getWeeklyPlanSources());
    } catch {
      setSources(null);
      setSourceError('关联候选读取失败，请重试；容量和里程碑提示可能不完整。');
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  const execute = async (command: WeeklyPlanCommand) => {
    if (!view || working.current) return false;
    const fingerprint = JSON.stringify(command);
    const request =
      retry.current?.fingerprint === fingerprint
        ? retry.current.request
        : { operationId: crypto.randomUUID(), baseRevision: view.revision, command };
    retry.current = { fingerprint, request };
    working.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await executeWeeklyPlanCommand(view.weekKey, request);
      setView(result.view);
      retry.current = null;
      if (command.type === 'set_week') {
        setGoal(result.view.goal);
        setAvailableDays(result.view.availableDays ?? 5);
        setMetaTouched(false);
      } else {
        setEditor(null);
        setEditorDirty(false);
      }
      let message = '周计划已更新';
      if (command.type === 'carry_task') {
        const nextWeek = weeksBetween(result.view.currentWeek, command.targetWeek) === 2;
        message = nextWeek ? '已顺延至下周' : `已顺延至 ${command.targetWeek}`;
      }
      toast({ message, tone: 'success' });
      setNotice(result.replayed ? '已确认上次操作成功，未重复创建。' : '已保存周计划。');
      return true;
    } catch (cause) {
      if (cause instanceof ApiError && cause.status < 500) retry.current = null;
      setError(
        cause instanceof ApiError && cause.status === 409
          ? `${cause.message}。输入已保留，请读取最新版本后检查并重试。`
          : `${cause instanceof Error ? cause.message : '保存失败'}。输入已保留，可再次提交重试。`,
      );
      return false;
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  const openEditor = (next: Editor | null) => {
    if (busy || (editorDirty && !window.confirm('任务有未保存的修改，确定离开当前编辑吗？'))) return;
    setEditor(next);
    setEditorDirty(false);
    setError('');
    invalidateRetry();
  };
  const openTask = (task: WeeklyTaskView, action: TaskAction) => openEditor({ task, action });
  return (
    <div className="pb-page weekly-page">
      <header className="pb-heading">
        <div>
          <h1>个人周计划</h1>
          <p>跨产品安排目标、任务与产出，手工确认每一次跨周处理。</p>
        </div>
      </header>
      <form
        className="weekly-week-picker"
        onSubmit={(event) => {
          event.preventDefault();
          if (dirty && !window.confirm('存在未保存的修改，确定切换计划周吗？')) return;
          void reload(weekInput, true);
        }}
      >
        <label className="pb-field">
          计划周
          <input
            type="week"
            required
            value={weekInput}
            disabled={busy}
            onChange={(event) => setWeekInput(event.target.value)}
          />
        </label>
        <button type="submit" disabled={busy}>
          打开所选周
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (dirty && !window.confirm('存在未保存的修改，确定返回本周吗？')) return;
            void reload(undefined, true);
          }}
        >
          返回本周
        </button>
        <button type="button" disabled={busy} onClick={() => void reload(view?.weekKey)}>
          读取最新版本
        </button>
        <button type="button" disabled={busy} onClick={() => void refreshSources()}>
          刷新关联候选
        </button>
      </form>
      {busy && <p role="status">正在读取或保存周计划…</p>}
      {readError && (
        <div className="global-error" role="alert">
          {readError}
          {view && '。下方保留上次快照，风险提示尚未刷新。'}
        </div>
      )}
      {error && (
        <div className="global-error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <p className="weekly-notice" role="status">
          {notice}
        </p>
      )}
      {(sourceError || !!sources?.errors.length) && (
        <div className="weekly-source-error" role="alert">
          {sourceError || '部分关联来源无法读取，不能据此断言无风险。'}
          {sources?.errors.map((item) => (
            <p key={item.id}>{item.message}</p>
          ))}
          <button type="button" disabled={busy} onClick={() => void refreshSources()}>
            重试读取关联
          </button>
        </div>
      )}
      {view && (
        <>
          <section className="pb-panel" aria-label="周目标与容量">
            <div className="pb-card-head">
              <h2>{view.weekKey} 周目标与容量</h2>
              <span>{metaDirty ? '未保存' : view.availableDays === null ? '容量未设置' : '已保存'}</span>
            </div>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void execute({ type: 'set_week', goal, availableDays });
              }}
            >
              <fieldset className="weekly-form" disabled={busy}>
                <label className="pb-field">
                  本周目标
                  <textarea
                    rows={3}
                    maxLength={4000}
                    value={goal}
                    onChange={(event) => {
                      setGoal(event.target.value);
                      setMetaTouched(true);
                      invalidateRetry();
                    }}
                  />
                </label>
                <label className="pb-field weekly-capacity-input">
                  可用天数
                  <input
                    type="number"
                    required
                    min={0}
                    max={7}
                    step={0.5}
                    value={availableDays}
                    onChange={(event) => {
                      setAvailableDays(event.target.valueAsNumber);
                      setMetaTouched(true);
                      invalidateRetry();
                    }}
                  />
                </label>
                {view.availableDays === null && <p>建议 5 天，尚未设置；保存后才用于容量计算。</p>}
                <button type="submit" className="primary-button">
                  保存周设置
                </button>
              </fieldset>
            </form>
            <p className="weekly-summary">
              <ProgressRing done={view.summary.done} total={view.summary.total} />
              已完成 <AnimatedNumber value={view.summary.done} /> / <AnimatedNumber value={view.summary.total} /> 项 ·
              计划投入 <AnimatedNumber value={view.summary.plannedDays} /> 天 /{' '}
              {view.summary.availableDays === null ? (
                '容量待设置'
              ) : (
                <>
                  可用 <AnimatedNumber value={view.summary.availableDays} /> 天
                </>
              )}
              <BlurSwap swapKey={String(view.summary.overloaded)}>
                {view.summary.overloaded === true
                  ? ' · 本周超载'
                  : view.summary.overloaded === false
                    ? ' · 本周未超载'
                    : ''}
              </BlurSwap>
            </p>
          </section>
          <section className="pb-panel" aria-label="容量与里程碑提示">
            <h2>容量与里程碑提示</h2>
            <p>当前周按整周已声明容量计算，不按今天折算；已完成任务仍占本周投入。提示基于已保存内容。</p>
            {view.warnings.length ? (
              <ul className="weekly-warnings">
                {view.warnings.map((warning, index) => (
                  <li key={`${warning.code}-${index}`}>
                    <strong>{warning.message}</strong>
                    {warning.targetWeek && <p>目标周：{warning.targetWeek}</p>}
                    {(warning.requiredDays !== undefined || warning.capacityDays !== undefined) && (
                      <p>
                        需求 {warning.requiredDays ?? '未知'} 天 / 容量 {warning.capacityDays ?? '未知'} 天
                      </p>
                    )}
                    {!!warning.taskIds.length && (
                      <details>
                        <summary>查看计算任务</summary>
                        <p>{warning.taskIds.join('、')}</p>
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p>
                {sourceError || sources?.errors.length || readError
                  ? '来源或计划读取不完整，风险无法全面评估。'
                  : '当前没有容量或里程碑提示。'}
              </p>
            )}
          </section>
          <section className="pb-panel" aria-label="本周任务">
            <div className="pb-card-head">
              <h2>{view.weekKey} 任务</h2>
              <button
                type="button"
                className="primary-button"
                disabled={busy}
                onClick={() => openEditor({ action: 'new' })}
              >
                新建任务
              </button>
            </div>
            {!view.tasks.length && <p>这一周还没有任务。可以先安排一项，无需先创建产品构想。</p>}
            <TaskList
              tasks={view.tasks}
              busy={busy}
              onAction={openTask}
              onOpenWorkItem={onOpenWorkItem}
              onOpenBlueprint={onOpenBlueprint}
            />
          </section>
          {editor &&
            (editor.action === 'new' || editor.action === 'edit' ? (
              <TaskEditor
                key={editor.action === 'new' ? 'new' : editor.task.id + '-edit'}
                task={editor.action === 'new' ? undefined : editor.task}
                sources={sources}
                busy={busy}
                onSubmit={execute}
                onCancel={() => openEditor(null)}
                onDirtyChange={setEditorDirty}
                onInputChange={invalidateRetry}
              />
            ) : (
              <TaskResolution
                key={editor.task.id + editor.action}
                task={editor.task}
                action={editor.action}
                currentWeek={view.currentWeek}
                busy={busy}
                onSubmit={execute}
                onCancel={() => openEditor(null)}
                onDirtyChange={setEditorDirty}
                onInputChange={invalidateRetry}
              />
            ))}
          <section className="pb-panel" aria-label="往周未完成任务">
            <h2>
              往周未完成（
              <AnimatedNumber value={view.overdueTasks.length} />）
            </h2>
            <p>汇总 {view.currentWeek} 之前的待开始与进行中任务。仅查看不会顺延或关闭任务。</p>
            {!view.overdueTasks.length && <p>没有往周未完成任务。</p>}
            <TaskList
              tasks={view.overdueTasks}
              busy={busy}
              onAction={openTask}
              onOpenWorkItem={onOpenWorkItem}
              onOpenBlueprint={onOpenBlueprint}
            />
          </section>
          <section className="pb-panel" aria-label="离开本周的历史">
            <h2>离开本周的历史</h2>
            {view.departures.length ? (
              <ul className="weekly-departures">
                {view.departures.map((entry, index) => (
                  <li key={`${entry.operationId}-${entry.taskId}-${index}`}>
                    <strong>{entry.title}</strong> · {entry.fromWeek}
                    {entry.toWeek ? ` → ${entry.toWeek}` : ' · 已拆分'} · {dateText(entry.at)}
                    <p>
                      任务 ID：{entry.taskId}
                      {entry.reason ? ` · 原因：${entry.reason}` : ''}
                    </p>
                    {!!entry.childIds?.length && <p>子任务：{entry.childIds.join('、')}</p>}
                    <SplitHistory entry={entry} />
                  </li>
                ))}
              </ul>
            ) : (
              <p>没有离开记录。</p>
            )}
          </section>
        </>
      )}
    </div>
  );
}
