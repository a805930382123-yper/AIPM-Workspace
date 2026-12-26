import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import { executePlannerCommand, getPlanner } from '../../api/planner';
import type { PlannerCommand, PlannerRequest, PlannerView } from '../../../services/planner/types';

export type PlannerBase = Pick<PlannerRequest, 'baseRevision' | 'baseWeeklyRevision'>;
export const plannerBase = (view: PlannerView): PlannerBase => ({
  baseRevision: view.revision,
  baseWeeklyRevision: view.weeklyRevision,
});

export function useHomePlanner(
  from: string,
  to: string,
  setToday: (date: string) => void,
  refreshKey: number,
  accessDenied: boolean,
  onAccessDenied?: () => void,
) {
  const [readVersion, setReadVersion] = useState(0);
  const range = useMemo(
    () => ({ from, to, refreshKey, readVersion, accessDenied }),
    [from, to, refreshKey, readVersion, accessDenied],
  );
  const [result, setResult] = useState<{ range: typeof range; view?: PlannerView; error?: string }>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; error: boolean }>();
  const read = useRef<AbortController | undefined>(undefined);
  const write = useRef<AbortController | undefined>(undefined);
  const retryRequest = useRef<PlannerRequest | undefined>(undefined);

  const refresh = useCallback(() => {
    read.current?.abort();
    setReadVersion((version) => version + 1);
  }, []);

  useEffect(() => {
    if (range.accessDenied) {
      write.current?.abort();
      return;
    }
    const controller = new AbortController();
    read.current = controller;
    void getPlanner(range.from, range.to, controller.signal)
      .then((view) => {
        if (controller.signal.aborted) return;
        setResult({ range, view });
        setToday(view.today);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          setResult({ range, error: '日历访问权限已失效，请重新读取。' });
          onAccessDenied?.();
        } else {
          setResult({ range, error: error instanceof ApiError ? error.message : '工作日历读取失败，请重试。' });
        }
      });
    return () => controller.abort();
  }, [range, onAccessDenied, setToday]);

  useEffect(() => () => write.current?.abort(), []);

  const current = result?.range === range ? result : undefined;
  const view = current?.view?.from === from && current.view.to === to ? current.view : null;
  const apply = async (command: PlannerCommand, message: string, base?: PlannerBase, onWeeklyChanged?: () => void) => {
    if (!view || write.current) return false;
    const previous = retryRequest.current;
    const request =
      previous && JSON.stringify(previous.command) === JSON.stringify(command)
        ? previous
        : { ...(base ?? plannerBase(view)), command, operationId: crypto.randomUUID() };
    retryRequest.current = request;
    const controller = new AbortController();
    write.current = controller;
    setBusy(true);
    setFeedback(undefined);
    try {
      await executePlannerCommand(request, controller.signal);
      if (controller.signal.aborted) return false;
      retryRequest.current = undefined;
      setFeedback({ message, error: false });
      refresh();
      onWeeklyChanged?.();
      return true;
    } catch (error) {
      if (controller.signal.aborted) return false;
      if (error instanceof ApiError && error.status < 500) retryRequest.current = undefined;
      const message =
        error instanceof ApiError && error.code === 'PLANNER_CARRY_PARTIAL'
          ? '周任务已顺延，日期未保存。请根据刷新后的周计划重新选日期。'
          : error instanceof ApiError && error.status === 409
            ? '安排已更新。请核对最新内容后再保存。'
            : error instanceof ApiError && error.status < 500
              ? error.message
              : '无法确认保存结果。请核对刷新后的安排，再决定是否重试。';
      setFeedback({ message, error: true });
      refresh();
      if (error instanceof ApiError && error.code === 'PLANNER_CARRY_PARTIAL') onWeeklyChanged?.();
      return false;
    } finally {
      write.current = undefined;
      setBusy(false);
    }
  };

  return {
    view,
    readError: accessDenied ? '日历访问权限已失效，请重新读取。' : (current?.error ?? ''),
    busy,
    feedback,
    refresh,
    apply,
  };
}
