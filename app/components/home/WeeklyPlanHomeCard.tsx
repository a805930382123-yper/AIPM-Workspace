import { AnimatedNumber, ProgressRing } from '../../motion';
import { useEffect, useState } from 'react';
import { getCurrentWeeklyPlan } from '../../api/weekly-plans';
import type { WeeklyPlanView } from '../../../services/weekly-plans/types';
import '../../weekly-plan.css';

export function WeeklyPlanHomeCard({ onOpenWeeklyPlan }: { onOpenWeeklyPlan: (weekKey?: string) => void }) {
  const [view, setView] = useState<WeeklyPlanView | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    void getCurrentWeeklyPlan()
      .then((result) => {
        if (active) setView(result);
      })
      .catch((cause) => {
        if (active) setError(cause instanceof Error ? cause.message : '本周计划读取失败。');
      });
    return () => {
      active = false;
    };
  }, [reload]);
  return (
    <section className="weekly-home-card" aria-labelledby="weekly-home-title">
      <div>
        <div className="weekly-progress-heading">
          {view && <ProgressRing done={view.summary.done} total={view.summary.total} />}
          <h2 id="weekly-home-title">本周计划</h2>
        </div>
        {error ? (
          <div role="alert">
            <p>{error}</p>
            <button
              type="button"
              onClick={() => {
                setError('');
                setView(null);
                setReload(reload + 1);
              }}
            >
              重试本周计划
            </button>
          </div>
        ) : !view ? (
          <p role="status">正在读取本周计划…</p>
        ) : (
          <>
            <p className="weekly-home-goal">{view.goal || '还未设置本周目标'}</p>
            <p>
              {view.weekKey} · 已完成 <AnimatedNumber value={view.summary.done} /> /{' '}
              <AnimatedNumber value={view.summary.total} /> 项 · 投入{' '}
              <AnimatedNumber value={view.summary.plannedDays} /> 天 /{' '}
              {view.summary.availableDays === null ? (
                '容量待设置'
              ) : (
                <>
                  可用 <AnimatedNumber value={view.summary.availableDays} /> 天
                </>
              )}
            </p>
            <p>
              {view.summary.overloaded === true
                ? '本周超载'
                : view.summary.overloaded === null
                  ? '容量未设置'
                  : '本周未超载'}{' '}
              · 往周未完成 <AnimatedNumber value={view.overdueTasks.length} /> 项
            </p>
          </>
        )}
      </div>
      <button type="button" className="primary-button" onClick={() => onOpenWeeklyPlan(view?.weekKey)}>
        安排本周
      </button>
    </section>
  );
}
