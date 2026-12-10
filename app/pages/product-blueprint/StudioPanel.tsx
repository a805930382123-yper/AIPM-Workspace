import { ProposalDiff } from './ProposalDiff';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import { getWeeklyPlanWriteToken } from '../../api/weekly-plans';
import type { StudioEvent, StudioItem as Row } from '../../../services/product-blueprints/studio-runs';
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
  choices,
  restricted,
  dirty,
  busy,
  setBusy,
  create,
  apply,
}: {
  detail: BlueprintDetail | null;
  choices: Sources;
  restricted: [string, string][];
  dirty: boolean;
  busy: boolean;
  setBusy: (v: boolean) => void;
  create: (brief: string) => Promise<BlueprintDetail>;
  apply: (d: BlueprintDetail) => void;
}) {
  const b = detail?.blueprint;
  const [brief, setBrief] = useState(''),
    [query, setQuery] = useState(''),
    [target, setTarget] = useState(''),
    [selected, setSelected] = useState<Record<keyof Sources, string[]>>({ raw: [], wiki: [], workItems: [] });
  const [runId, setRunId] = useState(''),
    [items, setItems] = useState<Row[]>([]),
    [ids, setIds] = useState<string[]>([]),
    [phase, setPhase] = useState(''),
    [error, setError] = useState(''),
    [complete, setComplete] = useState(false);
  const [corrections, setCorrections] = useState<Record<string, { quote?: string; rawId?: string }>>({});
  const [generating, setGenerating] = useState(false);
  const [rejected, setRejected] = useState(0);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const [runSources, setRunSources] = useState<string[]>([]);
  useEffect(() => {
    const id = b?.id;
    if (!id || controller.current) return;
    const last = window.sessionStorage.getItem('pb-studio-' + id);
    if (!last) return;
    const abort = new AbortController();
    void getWeeklyPlanWriteToken()
      .then((token) =>
        api<Run>('/api/product-blueprints/' + id + '/ai-runs-v2/' + last, {
          signal: abort.signal,
          headers: { 'X-FMCG-Weekly-Plan-Token': token },
        }),
      )
      .then((run) => {
        if (abort.signal.aborted || controller.current) return;
        setRunId(run.id);
        setItems(run.items);
        setRunSources(run.selectedRawIds);
        setRejected(run.rejected);
        setComplete(run.status === 'completed');
        setPhase(run.status === 'completed' ? '已恢复上次草稿' : '上次生成未完成');
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(e instanceof Error ? e.message : '无法恢复上次草稿');
      });
    return () => abort.abort();
  }, [b?.id]);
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
    setIds([]);
    setRunId('');
    setCorrections({});
    try {
      const doc = b ?? (await create(brief)).blueprint;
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
          setRunId(e.runId);
          setRunSources(selected.raw);
          window.sessionStorage.setItem('pb-studio-' + doc.id, e.runId);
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
      setPhase(abort.signal.aborted ? '已取消' : '生成失败');
      if (!abort.signal.aborted) setError(e instanceof Error ? e.message : '生成失败');
    } finally {
      abort.abort();
      controller.current = null;
      setGenerating(false);
      setBusy(false);
    }
  };
  const action = async (mode: 'adopt' | 'infer' | 'discard' | 'correct', itemId?: string) => {
    if (!b || busy || dirty) return;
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
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };
  const adopted = new Set(b?.batchAdoptions?.filter((x) => x.runId === runId).map((x) => x.itemId));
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
            onChange={(e) => setBrief(e.target.value)}
            placeholder="描述目标用户、遇到的问题或希望验证的想法"
          />
        </label>
        <details>
          <summary>选择参考资料（已选 {Object.values(selected).flat().length}）</summary>
          <label>
            搜索资料 <input value={query} onChange={(e) => setQuery(e.target.value)} />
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
                        setSelected({
                          ...selected,
                          [k]: e.target.checked ? [...selected[k], id] : selected[k].filter((v) => v !== id),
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
            <select value={target} onChange={(e) => setTarget(e.target.value)}>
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
      {phase && (
        <p role="status">
          {phase}
          {rejected > 0 && ' · ' + rejected + ' 条未通过校验，已排除'}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {!!items.length && (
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
                    {row.status === 'evidence_pending' && (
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
