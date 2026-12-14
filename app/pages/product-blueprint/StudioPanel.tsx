import { ProposalDiff } from './ProposalDiff';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { newStudioDraft, type StudioDraftSnapshot, type StudioSessions } from './studioSessionStore';
import { listBlueprintStudioRuns } from '../../api/product-blueprints';
import { api, ApiError } from '../../api/client';
import { getWeeklyPlanWriteToken } from '../../api/weekly-plans';
import type {
  StudioEvent,
  StudioItem as Row,
  StudioRunSummary,
} from '../../../services/product-blueprints/studio-runs';
import type { BlueprintDetail } from '../../../services/product-blueprints/types';

type Run = { id: string; status: string; rejected: number; items: Row[]; selectedRawIds: string[] };
type Sources = Record<'raw' | 'wiki' | 'workItems', [string, string][]>;
const kinds: Record<Row['kind'], string> = {
  positioning: '定位',
  persona: '角色',
  scenario: '场景',
  pain: '痛点',
  value: '价值',
  module: '模块',
  feature: '功能',
  flow: '流程',
  boundary: '系统边界',
  question: '待确认问题',
  stateMachine: '状态机',
  entity: '数据实体',
  decision: '决策',
};
const labels = { raw: 'Raw', wiki: 'Wiki', workItems: '工作事项' };
export function StudioPanel({
  detail,
  sessions,
  onSessionChange,
  choices,
  restricted,
  dirty,
  busy,
  setBusy,
  create,
  apply,
}: {
  detail: BlueprintDetail | null;
  sessions: StudioSessions;
  onSessionChange: () => void;
  choices: Sources;
  restricted: [string, string][];
  dirty: boolean;
  busy: boolean;
  setBusy: (v: boolean) => void;
  create: (brief: string) => Promise<BlueprintDetail>;
  apply: (d: BlueprintDetail) => void;
}) {
  const b = detail?.blueprint;
  const scope = useRef(b?.id ?? '__new__');
  const [snapshot, setSnapshot] = useState(() => sessions.get(b?.id ?? '__new__') ?? newStudioDraft());
  const draftRef = useRef(snapshot);
  const update = useCallback(
    (patch: Partial<StudioDraftSnapshot>) => {
      const next = { ...draftRef.current, ...patch };
      draftRef.current = next;
      sessions.set(scope.current, next);
      setSnapshot(next);
      onSessionChange();
    },
    [onSessionChange, sessions],
  );
  const { brief, query, target, selected, activeRunId: runId } = snapshot;
  const ids = snapshot.idsByRun[runId] ?? [];
  const corrections = snapshot.correctionsByRun[runId] ?? {};
  const setIds = (next: string[]) => update({ idsByRun: { ...draftRef.current.idsByRun, [runId]: next } });
  const setCorrections = (next: typeof corrections) =>
    update({ correctionsByRun: { ...draftRef.current.correctionsByRun, [runId]: next } });

  const [items, setItems] = useState<Row[]>([]);
  const [phase, setPhase] = useState('');
  const [error, setError] = useState('');
  const [listError, setListError] = useState('');
  const [complete, setComplete] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [rejected, setRejected] = useState(0);
  const [runs, setRuns] = useState<StudioRunSummary[]>([]);
  const [historyRefresh, refreshHistory] = useState(0);
  const [runSources, setRunSources] = useState<string[]>([]);
  const [baseRevision, setBaseRevision] = useState<number>();
  const controller = useRef<AbortController | null>(null);
  const cancelledRun = useRef('');
  useEffect(() => () => controller.current?.abort(), []);
  const chooseRun = useCallback(
    (id: string) => {
      setItems([]);
      setRunSources([]);
      setRejected(0);
      setComplete(false);
      setBaseRevision(undefined);
      setError('');
      setPhase('');
      update({ activeRunId: id });
    },
    [update],
  );
  useEffect(() => {
    if (!b?.id) return;
    const id = b.id;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (remaining: number) => {
      try {
        const result = await listBlueprintStudioRuns(id, abort.signal);
        if (abort.signal.aborted) return;
        setRuns(result);
        setListError('');
        if (!controller.current && !draftRef.current.activeRunId && result[0]) chooseRun(result[0].id);
        if (
          remaining &&
          cancelledRun.current &&
          !result.some((run) => run.id === cancelledRun.current && !['running', 'interrupted'].includes(run.status))
        )
          timer = setTimeout(() => void load(remaining - 1), 200);
      } catch (error) {
        if (abort.signal.aborted) return;
        setRuns([]);
        if (error instanceof ApiError && [403, 404, 409].includes(error.status)) {
          setItems([]);
          setRunSources([]);
          setComplete(false);
          setPhase('');
        }
        setListError('无法读取历史生成轮次，请重新打开构想。');
      }
    };
    void load(8);
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [b?.id, chooseRun, historyRefresh]);
  const summary = runs.find((run) => run.id === runId);
  useEffect(() => {
    const id = b?.id;
    if (!id || !runId || generating || summary?.accessible === false) return;
    const abort = new AbortController();
    void getWeeklyPlanWriteToken()
      .then((token) =>
        token && !abort.signal.aborted
          ? api<Run & { baseRevision: number }>('/api/product-blueprints/' + id + '/ai-runs-v2/' + runId, {
              signal: abort.signal,
              headers: { 'X-FMCG-Weekly-Plan-Token': token },
            })
          : null,
      )
      .then((run) => {
        if (!run || abort.signal.aborted || controller.current) return;
        setItems(run.items);
        setRunSources(run.selectedRawIds);
        setRejected(run.rejected);
        setComplete(run.status === 'completed');
        setBaseRevision(run.baseRevision);
        setError('');
        setPhase(run.status === 'completed' ? '已读取草稿' : run.status === 'cancelled' ? '已取消' : '生成未完成');
      })
      .catch((e) => {
        if (abort.signal.aborted) return;
        setItems([]);
        setRunSources([]);
        setRejected(0);
        setComplete(false);
        setPhase('');
        setError(
          e instanceof ApiError && [403, 404, 409].includes(e.status) ? '该轮次来源已受限或缺失。' : '无法读取该轮次。',
        );
      });
    return () => abort.abort();
  }, [b?.id, runId, generating, summary?.accessible, summary?.status]);
  const targets = b
    ? [
        ...b.features.map((x) => ['feature', x.id, x.title]),
        ...(b.modules ?? []).map((x) => ['module', x.id, x.name]),
        ...(b.businessLogic?.coreFlows ?? []).map((x) => ['flow', x.id, x.name]),
        ...b.values.map((x) => ['value', x.id, x.advantage]),
      ]
    : [];
  const rankedWiki = useMemo(() => {
    const context = [brief, b?.title, b?.oneLiner].filter(Boolean).join(' ').toLowerCase();
    const terms = new Set(context.match(/[a-z0-9]{2,}/g));
    for (const word of context.match(/[\p{Script=Han}]+/gu) ?? []) {
      for (let i = 1; i < word.length; i++) terms.add(word.slice(i - 1, i + 1));
    }
    const scores = choices.wiki
      .map(([id, title]) => ({
        id,
        title,
        score: [...terms].reduce((n, t) => n + Number(title.toLowerCase().includes(t)), 0),
      }))
      .sort((a, b) => b.score - a.score);
    return scores.map(({ id, title, score }): [string, string] => [id, score > 0 ? title + ' · 相关候选' : title]);
  }, [brief, b?.title, b?.oneLiner, choices.wiki]);
  const generate = async () => {
    if (controller.current || busy || dirty) return;
    const abort = new AbortController();
    controller.current = abort;
    setGenerating(true);
    setRejected(0);
    setBusy(true);
    setError('');
    setPhase('正在准备草稿');
    setComplete(false);
    setItems([]);
    setBaseRevision(undefined);
    update({ activeRunId: '' });
    cancelledRun.current = '';
    let started = '';
    try {
      const doc = b ?? (await create(brief)).blueprint;
      if (abort.signal.aborted) return;
      if (scope.current === '__new__') {
        sessions.delete(scope.current);
        scope.current = doc.id;
        update({});
      }
      setBaseRevision(doc.revision);
      const token = await getWeeklyPlanWriteToken();
      const [kind, id] = target.split(':');
      const response = await fetch('/api/product-blueprints/' + doc.id + '/ai-runs/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-FMCG-Weekly-Plan-Token': token },
        signal: abort.signal,
        body: JSON.stringify({
          baseRevision: doc.revision,
          capability: target ? 'refine_section' : 'synthesize_draft',
          ...(brief.trim() ? { brief: brief.trim() } : {}),
          rawIds: selected.raw,
          wikiIds: selected.wiki,
          workItemIds: selected.workItems,
          ...(target ? { target: { kind, id } } : {}),
        }),
      });
      if (!response.ok) throw new Error((await response.json()).error?.message ?? '草稿请求失败');
      if (!response.body) throw new Error('未收到流式响应。');
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '',
        finished = false;
      const receive = (line: string) => {
        if (!line.trim()) return;
        const e: StudioEvent | { type: 'error'; message: string } = JSON.parse(line);
        if (e.type === 'start') {
          started = e.runId;
          update({ activeRunId: started });
          setRunSources(selected.raw);
          setPhase('正在生成草稿');
        } else if (e.type === 'item') setItems((old) => [...old, e.item]);
        else if (e.type === 'error') throw new Error(e.message);
        else if (e.type === 'done') {
          finished = true;
          setRejected(e.rejected);
          setPhase('生成完成，可核对并采纳');
          setComplete(true);
        }
      };
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        lines.forEach(receive);
      }
      receive(buffer);
      if (!finished) throw new Error('草稿流已中断，请重试。');
    } catch (e) {
      if (abort.signal.aborted) cancelledRun.current = started;
      setPhase(abort.signal.aborted ? '已取消' : '生成失败');
      if (!abort.signal.aborted) setError(e instanceof Error ? e.message : '生成失败');
    } finally {
      abort.abort();
      controller.current = null;
      setGenerating(false);
      setBusy(false);
      refreshHistory((value) => value + 1);
    }
  };
  const action = async (mode: 'adopt' | 'infer' | 'discard' | 'correct', itemId?: string) => {
    if (!b || busy || dirty || (stale && mode !== 'adopt')) return;
    setBusy(true);
    setError('');
    try {
      const headers = { 'X-FMCG-Weekly-Plan-Token': await getWeeklyPlanWriteToken() };
      const url = '/api/product-blueprints/' + b.id + '/ai-runs/' + runId;
      if (mode === 'adopt') {
        const result = await api<{ detail: BlueprintDetail }>(url + '/adopt-batch', {
          method: 'POST',
          headers,
          body: JSON.stringify({ baseRevision: b.revision, itemIds: ids }),
        });
        apply(result.detail);
        setIds([]);
        setPhase('所选草稿已采纳');
      } else {
        const run = await api<Run>(url + '/resolve', {
          method: 'POST',
          headers,
          body: JSON.stringify({ itemId, action: mode, ...(mode === 'correct' && itemId ? corrections[itemId] : {}) }),
        });
        setItems(run.items);
        if (itemId) {
          const next = { ...corrections };
          delete next[itemId];
          setCorrections(next);
        }
        refreshHistory((value) => value + 1);
      }
    } catch (e) {
      if (
        e instanceof ApiError &&
        (e.status === 403 ||
          (e.status === 409 && ['MEETING_SOURCE_RESTRICTED', 'KNOWLEDGE_SOURCE_MISSING'].includes(e.code)))
      ) {
        setItems([]);
        setComplete(false);
        refreshHistory((value) => value + 1);
      }
      setError(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };
  const adopted = new Set(b?.batchAdoptions?.filter((x) => x.runId === runId).map((x) => x.itemId));
  const revision = baseRevision ?? summary?.baseRevision;
  const lastReceipt = b?.batchAdoptions?.filter((receipt) => receipt.runId === runId).at(-1);
  const stale = revision !== undefined && b?.revision !== (lastReceipt?.revision ?? revision);
  const recentComplete = runs.find((run) => run.accessible && run.status === 'completed' && run.itemCount > 0);
  const emptyLatest =
    !generating &&
    summary &&
    runs[0]?.id === summary.id &&
    summary.accessible &&
    !summary.itemCount &&
    ['cancelled', 'failed', 'interrupted'].includes(summary.status);
  const statuses: Record<StudioRunSummary['status'], string> = {
    running: '生成中',
    completed: '已完成',
    cancelled: '已取消',
    failed: '失败',
    interrupted: '已中断',
    restricted: '来源受限',
  };
  return (
    <section className="pb-panel pb-studio">
      <h2>构想工作室</h2>
      <fieldset disabled={busy || dirty}>
        <label className="pb-field">
          <span>想法或调研需求</span>
          <textarea
            rows={3}
            maxLength={12000}
            value={brief}
            onChange={(e) => update({ brief: e.target.value })}
            placeholder="描述目标用户、遇到的问题或希望验证的想法"
          />
        </label>
        <details>
          <summary>选择参考资料（已选 {Object.values(selected).flat().length}）</summary>
          <label>
            搜索资料 <input value={query} onChange={(e) => update({ query: e.target.value })} />
          </label>
          {(Object.keys(labels) as (keyof Sources)[]).map((k) => (
            <fieldset key={k}>
              <legend>{labels[k]}</legend>
              {(k === 'wiki' ? rankedWiki : choices[k])
                .filter(([, name]) => name.includes(query))
                .map(([id, name]) => (
                  <label className="pb-chip" key={id}>
                    <input
                      type="checkbox"
                      checked={selected[k].includes(id)}
                      onChange={(e) =>
                        update({
                          selected: {
                            ...selected,
                            [k]: e.target.checked ? [...selected[k], id] : selected[k].filter((v) => v !== id),
                          },
                        })
                      }
                    />
                    {name}
                  </label>
                ))}
              {k === 'raw' &&
                restricted.map(([id, name]) => (
                  <label key={id} className="pb-chip">
                    <input type="checkbox" disabled />
                    {name} · 仅限本地
                  </label>
                ))}
            </fieldset>
          ))}
        </details>
        {!!targets.length && (
          <label>
            深化目标{' '}
            <select value={target} onChange={(e) => update({ target: e.target.value })}>
              <option value="">整份构想</option>
              {targets.map(([k, id, label]) => (
                <option key={id} value={k + ':' + id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          type="button"
          className="primary-button"
          disabled={
            !target &&
            brief.trim().length < 10 &&
            !(
              b &&
              (b.personas.length ||
                b.pains.length ||
                b.scenarios.length ||
                b.features.length ||
                b.values.length ||
                b.seed?.brief ||
                b.oneLiner)
            )
          }
          onClick={() => void generate()}
        >
          {target ? '深化选中部分' : b ? '基于当前内容继续深化' : '生成构想草稿'}
        </button>
      </fieldset>
      {dirty && <p>请先保存画布修改。</p>}
      {generating && <button onClick={() => controller.current?.abort()}>取消生成</button>}
      {!!runs.length && (
        <label className="pb-field">
          历史生成轮次
          <select disabled={busy} value={runId} onChange={(event) => chooseRun(event.target.value)}>
            {!runs.some((run) => run.id === runId) && <option value={runId}>当前轮次</option>}
            {runs.map((run, index) => (
              <option key={run.id} value={run.id}>
                {runs.length - index} · {run.capability === 'refine_section' ? '局部深化' : '综合起草'} ·{' '}
                {statuses[run.status]} · {run.itemCount} 项
                {(run.updatedAt ?? run.createdAt) ? ' · ' + (run.updatedAt ?? run.createdAt) : ''}
              </option>
            ))}
          </select>
        </label>
      )}
      {emptyLatest && recentComplete && (
        <p>
          最近一轮没有留下候选。{' '}
          <button disabled={busy} onClick={() => chooseRun(recentComplete.id)}>
            切回最近已完成轮次
          </button>
        </p>
      )}
      {summary?.accessible === false && <p role="alert">该轮次来源已受限或缺失。</p>}
      {listError && <p role="alert">{listError}</p>}
      {stale && summary?.accessible !== false && <p>该轮次基于旧版构想，仅供参考。</p>}
      {phase && summary?.accessible !== false && (
        <p role="status">
          {phase}
          {rejected > 0 && ' · ' + rejected + ' 条未通过校验，已排除'}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {!!items.length && summary?.accessible !== false && (
        <section>
          <h3>草稿差异 · 待采纳内容</h3>
          {Object.entries(kinds).map(([kind, label]) => {
            const rows = items.filter((x) => x.kind === kind);
            if (!rows.length) return null;
            const pending = rows.filter((x) => x.status === 'ready' && !adopted.has(x.id)).map((x) => x.id);
            return (
              <fieldset key={kind} disabled={busy || !complete || dirty}>
                <legend>{label}</legend>
                {pending.length > 0 && (
                  <button onClick={() => setIds([...new Set([...ids, ...pending])])}>勾选本区</button>
                )}
                {rows.map((row) => (
                  <article className="pb-card" key={row.id}>
                    <label>
                      <input
                        type="checkbox"
                        checked={ids.includes(row.id)}
                        disabled={row.status !== 'ready' || adopted.has(row.id)}
                        onChange={(e) =>
                          setIds(e.target.checked ? [...ids, row.id] : ids.filter((id) => id !== row.id))
                        }
                      />{' '}
                      {adopted.has(row.id)
                        ? '已采纳'
                        : row.status === 'ready'
                          ? '待采纳'
                          : row.status === 'discarded'
                            ? '已丢弃'
                            : '证据待核'}
                    </label>
                    <ProposalDiff row={row} b={b} />
                    {row.status === 'evidence_pending' && !stale && (
                      <>
                        <p>{row.reason}</p>
                        <label>
                          依据 Raw{' '}
                          <select
                            value={corrections[row.id]?.rawId ?? ''}
                            onChange={(e) =>
                              setCorrections({
                                ...corrections,
                                [row.id]: { ...corrections[row.id], rawId: e.target.value },
                              })
                            }
                          >
                            <option value="">选择</option>
                            {choices.raw
                              .filter(([id]) => runSources.includes(id))
                              .map(([id, name]) => (
                                <option key={id} value={id}>
                                  {name}
                                </option>
                              ))}
                          </select>
                        </label>
                        <label>
                          修正引文{' '}
                          <textarea
                            value={corrections[row.id]?.quote ?? ''}
                            onChange={(e) =>
                              setCorrections({
                                ...corrections,
                                [row.id]: { ...corrections[row.id], quote: e.target.value },
                              })
                            }
                          />
                        </label>
                        <button
                          disabled={!corrections[row.id]?.quote?.trim() || !corrections[row.id]?.rawId}
                          onClick={() => void action('correct', row.id)}
                        >
                          复验引文
                        </button>
                        <button onClick={() => void action('infer', row.id)}>明确转为推断</button>
                        <button onClick={() => void action('discard', row.id)}>丢弃此条</button>
                      </>
                    )}
                  </article>
                ))}
              </fieldset>
            );
          })}
          <button disabled={!complete || !ids.length || busy || dirty} onClick={() => void action('adopt')}>
            采纳所选草稿（{ids.length}）
          </button>
        </section>
      )}
    </section>
  );
}
