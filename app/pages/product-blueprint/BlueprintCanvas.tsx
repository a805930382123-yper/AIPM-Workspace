import { inspectSource } from '../../components/InspectorDrawer';
import { useState } from 'react';
import {
  verificationActionLabels,
  verificationEvidence,
  verificationVerdictLabels,
} from '../../../services/product-blueprints/verification';
import type { Blueprint, BlueprintCheck, BlueprintFlow } from '../../../services/product-blueprints/types';
import { Field } from './Fields';

export function FlowDiagram({ flow, select }: { flow: BlueprintFlow; select: (ids: string[]) => void }) {
  const rows = new Map(flow.nodes.map(({ id }, i) => [id, i]));
  const height = Math.max(64, flow.nodes.length * 64);
  return (
    <svg className="pb-flow" role="group" aria-label={flow.name} viewBox={`0 0 520 ${height}`}>
      {flow.edges.map((edge, i) => {
        const from = rows.get(edge.from),
          to = rows.get(edge.to);
        if (from === undefined || to === undefined) return null;
        const x = 322 + (i % 7) * 12,
          y = from * 64 + 24,
          end = to * 64 + 30;
        return (
          <g key={i}>
            <path d={`M300 ${y} H${x} V${end} H300 l6 -3 m-6 3 l6 3`} fill="none" stroke="currentColor" />
            <title>{edge.label || edge.from + ' → ' + edge.to}</title>
          </g>
        );
      })}
      {flow.nodes.map((node, i) => {
        const click = () => select([...(node.featureIds ?? []), ...(node.painIds ?? [])]);
        return (
          <g
            role="button"
            tabIndex={0}
            aria-label={node.label}
            onClick={click}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                click();
              }
            }}
            key={node.id}
            transform={`translate(0 ${i * 64})`}
          >
            <rect x="4" y="4" width="296" height="44" rx="5" fill="#eef5f2" stroke="#728b80" />
            <text x="15" y="31">
              {node.label.length > 20 ? node.label.slice(0, 20) + '…' : node.label}
            </text>
            <title>{node.label}</title>
          </g>
        );
      })}
    </svg>
  );
}
const headings = ['定位与问题', '角色、场景与痛点', '业务逻辑', '功能设计', '待确认问题与决策'];
export function BlueprintCanvas({
  draft: b,
  change,
  checks = [],
}: {
  draft: Blueprint;
  change: (value: Blueprint) => void;
  checks?: BlueprintCheck[];
}) {
  const [highlight, setHighlight] = useState<string[]>([]);
  return (
    <div className="pb-canvas">
      <nav aria-label="画布大纲">
        {headings.map((h, i) => (
          <button
            key={h}
            onClick={() => document.getElementById('canvas-section-' + i)?.scrollIntoView({ block: 'start' })}
          >
            {h}
          </button>
        ))}
      </nav>
      <article>
        <section id="canvas-section-0">
          <h2>{headings[0]}</h2>
          <Field label="一句话定义" value={b.oneLiner} onChange={(oneLiner) => change({ ...b, oneLiner })} />
          <Field
            multiline
            label="业务背景"
            value={b.context.background}
            onChange={(background) => change({ ...b, context: { ...b.context, background } })}
          />
          <Field
            multiline
            label="业务目标"
            value={b.context.businessGoal}
            onChange={(businessGoal) => change({ ...b, context: { ...b.context, businessGoal } })}
          />
        </section>
        <section id="canvas-section-1">
          <h2>{headings[1]}</h2>
          {b.personas.map((p) => (
            <p key={p.id}>
              <b>{p.name}</b> {p.profile}
            </p>
          ))}
          {b.scenarios.map((s) => (
            <p key={s.id}>
              {s.when} · {s.task} → {s.outcome}
            </p>
          ))}
          {b.pains.map((p) => (
            <div className={highlight.includes(p.id) ? 'pb-linked' : ''} key={p.id}>
              <small>{{ fact: '事实', inference: '推断', question: '待确认' }[p.kind]}</small>
              {p.evidenceRedacted ? (
                <p>来源受限或不可用，内容与依据已隐去。</p>
              ) : b.verifications?.some((entry) => entry.result?.painId === p.id) ? (
                <p>{p.text}</p>
              ) : (
                <Field
                  label="痛点"
                  value={p.text}
                  onChange={(text) =>
                    change({ ...b, pains: b.pains.map((row) => (row.id === p.id ? { ...row, text } : row)) })
                  }
                />
              )}
              {p.evidence?.quote && (
                <blockquote>
                  <button
                    onClick={() => inspectSource({ kind: 'raw', id: p.evidence!.rawId, quote: p.evidence!.quote })}
                  >
                    {p.evidence.quote}
                  </button>
                </blockquote>
              )}
            </div>
          ))}
          {b.values.map((v) => (
            <p key={v.id}>
              {v.confidence === 'verified' ? '已验证价值' : '价值假设'} · {v.advantage}
            </p>
          ))}
        </section>
        <section id="canvas-section-2">
          <h2>{headings[2]}</h2>
          {[...(b.businessLogic?.coreFlows ?? []), ...(b.businessLogic?.stateMachines ?? [])].map((flow) => (
            <figure key={flow.id}>
              <figcaption>{flow.name}</figcaption>
              <FlowDiagram flow={flow} select={setHighlight} />
            </figure>
          ))}
          {b.businessLogic?.systemBoundaries?.map((x) => (
            <p key={x.id}>
              <b>{x.name}</b> {x.description}
            </p>
          ))}
        </section>
        <section id="canvas-section-3">
          <h2>{headings[3]}</h2>
          {[...(b.modules ?? []), { id: '', name: '未分组功能', summary: '' }].map((m) => (
            <div key={m.id}>
              <h3>{m.name}</h3>
              {m.summary && <p>{m.summary}</p>}
              {b.features
                .filter((f) => (f.moduleId ?? '') === m.id)
                .map((f) => (
                  <div key={f.id} className={'pb-card ' + (highlight.includes(f.id) ? 'pb-linked' : '')}>
                    <h4>{f.title}</h4>
                    {f.assumptionDriven && <small>基于假设</small>}
                    <p>{f.description}</p>
                    {(['userStory', 'trigger'] as const).map((k, i) => (
                      <Field
                        key={k}
                        label={['用户故事', '触发条件'][i]}
                        value={f[k] ?? ''}
                        onChange={(value) =>
                          change({ ...b, features: b.features.map((x) => (x.id === f.id ? { ...x, [k]: value } : x)) })
                        }
                      />
                    ))}
                    {(['interactionFlow', 'businessRules', 'edgeCases', 'acceptanceCriteria'] as const).map((k, i) => (
                      <Field
                        multiline
                        key={k}
                        label={['交互流程', '业务规则', '异常路径', '验收标准'][i]}
                        value={f[k]?.join('\n') ?? ''}
                        onChange={(value) =>
                          change({
                            ...b,
                            features: b.features.map((x) => (x.id === f.id ? { ...x, [k]: value.split('\n') } : x)),
                          })
                        }
                      />
                    ))}
                  </div>
                ))}
            </div>
          ))}
          {b.dataModel?.entities?.map((e) => (
            <p key={e.id}>
              <b>{e.name}</b> {e.fields.join('、')}
            </p>
          ))}
        </section>
        <section id="canvas-section-4">
          <h2>{headings[4]}</h2>
          <Field
            label="待确认问题（每行一项）"
            multiline
            value={b.seed?.researchQuestions?.join('\n') ?? ''}
            onChange={(value) => change({ ...b, seed: { ...b.seed, researchQuestions: value.split('\n') } })}
          />
          {b.decisions?.map((d) => {
            const entry = b.verifications?.find(({ decision }) => decision?.decisionId === d.id);
            const state = entry && verificationEvidence(b, entry, checks).state;
            return (
              <div key={d.id}>
                <b>{d.title}</b>
                {d.redacted || state === 'redacted' ? (
                  <p>关联来源受限或不可用，内容已隐去，待复核。</p>
                ) : d.verdict && d.action ? (
                  <>
                    <p>验证判断：{verificationVerdictLabels[d.verdict]}</p>
                    {d.scope && <p>适用范围：{d.scope}</p>}
                    <p>
                      产品决策：{verificationActionLabels[d.action]} — {d.rationale}
                    </p>
                    {state && state !== 'valid' && state !== 'pending' && <p>依据待复核</p>}
                  </>
                ) : (
                  <p>{d.rationale}</p>
                )}
              </div>
            );
          })}
        </section>
      </article>
    </div>
  );
}
