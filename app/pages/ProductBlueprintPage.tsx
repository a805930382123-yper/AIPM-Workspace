import { SlidingIndicator } from '../motion';
import { useCallback, useEffect, useRef, useState } from 'react';
import { hasStudioDrafts, type StudioSessions } from './product-blueprint/studioSessionStore';
import { BlueprintWorkspace } from './product-blueprint/BlueprintWorkspace';
import { WeeklyPlanPanel } from './weekly-plan/WeeklyPlanPanel';
import { updateRouteQuery } from '../router/routes';
import '../weekly-plan.css';
import { currentWeek } from '../../services/weekly-plans/week';

export function ProductBlueprintPage({
  onOpenRaw,
  onOpenWorkItem = () => {},
  onOpenWeeklyReview,
  onDirtyChange,
  onBusyChange,
  onStudioDirtyChange,
  navigationGeneration = 0,
}: {
  onOpenRaw: (id: string) => void;
  onOpenWorkItem?: (id: string) => void;
  onOpenWeeklyReview?: (week: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  onBusyChange: (busy: boolean) => void;
  onStudioDirtyChange?: (dirty: boolean) => void;
  navigationGeneration?: number;
}) {
  const readTab = () =>
    new URLSearchParams(window.location.search).get('blueprintTab') === 'weekly' ? 'weekly' : 'blueprint';
  const [tab, setTab] = useState(readTab);
  useEffect(() => {
    setTab(readTab());
  }, [navigationGeneration]);
  const [studioSessions] = useState<StudioSessions>(() => new Map());
  const reportStudioDirty = useCallback(
    () => onStudioDirtyChange?.(hasStudioDrafts(studioSessions)),
    [onStudioDirtyChange, studioSessions],
  );
  useEffect(() => () => onStudioDirtyChange?.(false), [onStudioDirtyChange]);
  const dirty = useRef(false);
  const busy = useRef(false);
  const reportDirty = useCallback(
    (value: boolean) => {
      dirty.current = value;
      onDirtyChange(value);
    },
    [onDirtyChange],
  );
  const reportBusy = useCallback(
    (value: boolean) => {
      busy.current = value;
      onBusyChange(value);
    },
    [onBusyChange],
  );
  useEffect(
    () => () => {
      onDirtyChange(false);
      onBusyChange(false);
    },
    [onDirtyChange, onBusyChange],
  );
  const changeTab = (next: string, week?: string) => {
    if (next === tab || busy.current) return;
    if (dirty.current && !window.confirm('存在未保存的修改，确定切换页签吗？')) return;
    reportDirty(false);
    updateRouteQuery((params) => {
      if (next === 'weekly') {
        params.set('blueprintTab', 'weekly');
        if (week) params.set('week', week);
      } else {
        params.delete('blueprintTab');
        params.delete('week');
      }
    });
    window.history.replaceState({ ...window.history.state, appPage: 'blueprint' }, '');
    setTab(next);
  };
  return (
    <>
      <nav className="weekly-top-tabs" aria-label="产品构想与周计划">
        <button type="button" aria-pressed={tab === 'blueprint'} onClick={() => changeTab('blueprint')}>
          {tab === 'blueprint' && <SlidingIndicator layoutId="blueprint-top-tabs-pill" />}
          <span className="tab-label">产品构想</span>
        </button>
        <button type="button" aria-pressed={tab === 'weekly'} onClick={() => changeTab('weekly')}>
          {tab === 'weekly' && <SlidingIndicator layoutId="blueprint-top-tabs-pill" />}
          <span className="tab-label">周计划</span>
        </button>
        {tab === 'weekly' && onOpenWeeklyReview && (
          <button type="button" onClick={() => onOpenWeeklyReview(currentWeek())}>
            打开本周回顾
          </button>
        )}
      </nav>
      {tab === 'weekly' ? (
        <WeeklyPlanPanel key={navigationGeneration} onDirtyChange={reportDirty} onBusyChange={reportBusy} />
      ) : (
        <BlueprintWorkspace
          key={navigationGeneration}
          studioSessions={studioSessions}
          onStudioChange={reportStudioDirty}
          onOpenRaw={onOpenRaw}
          onOpenWorkItem={onOpenWorkItem}
          onDirtyChange={reportDirty}
          onBusyChange={reportBusy}
          onOpenWeek={(week) => changeTab('weekly', week)}
        />
      )}
    </>
  );
}
