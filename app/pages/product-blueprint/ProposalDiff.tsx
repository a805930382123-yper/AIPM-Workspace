import type { ReactNode } from 'react';
import type { Blueprint, BlueprintProposal } from '../../../services/product-blueprints/types';
import { equalFields } from '../../equalFields';

const labels: Record<string, string> = {
  oneLiner: '一句话定位',
  background: '背景',
  businessGoal: '业务目标',
  constraints: '约束',
  name: '名称',
  title: '标题',
  text: '内容',
  quote: '引文',
  rawId: '来源 Raw',
  kind: '证据类别',
  userStory: '用户故事',
  trigger: '触发条件',
  interactionFlow: '交互流程',
  businessRules: '业务规则',
  edgeCases: '异常路径',
  acceptanceCriteria: '验收标准',
  description: '描述',
  nodes: '流程节点',
  edges: '流转关系',
  advantage: '价值主张',
  summary: '模块说明',
  side: '角色类型',
  profile: '角色画像',
  relations: '角色关系',
  frequency: '使用频率',
  when: '触发时机',
  task: '任务',
  outcome: '预期结果',
  confidence: '可信程度',
  validation: '验证方法',
  severity: '严重度',
  from: '起点',
  to: '终点',
  label: '名称',
  evidence: '原文依据',
  phase: '阶段',
  priority: '优先级',
  wontReason: '暂缓原因',
  assumptionDriven: '基于假设',
  moduleId: '所属模块',
  valueIds: '价值来源',
  personaId: '相关角色',
  personaIds: '相关角色',
  scenarioId: '场景',
  painIds: '关联痛点',
  featureIds: '关联功能',
  fields: '字段',
  rationale: '取舍理由',
};
const values: Record<string, string> = {
  fact: '事实',
  inference: '推断',
  question: '待确认',
  assumed: '假设',
  verified: '已验证',
};
function display(v: unknown): ReactNode {
  if (Array.isArray(v))
    return (
      <ul>
        {v.map((entry, i) => (
          <li key={i}>{display(entry)}</li>
        ))}
      </ul>
    );
  if (v && typeof v === 'object')
    return (
      <dl>
        {Object.entries(v).map(([k, value]) => (
          <div key={k}>
            <dt>{labels[k] ?? k}</dt>
            <dd>{display(value)}</dd>
          </div>
        ))}
      </dl>
    );
  if (typeof v === 'boolean') return v ? '是' : '否';
  return values[String(v)] ?? String(v ?? '');
}
export function ProposalDiff({ row, b }: { row: BlueprintProposal; b?: Blueprint }) {
  const groups = b
    ? {
        persona: b.personas,
        scenario: b.scenarios,
        pain: b.pains,
        value: b.values,
        module: b.modules,
        feature: b.features,
        flow: b.businessLogic?.coreFlows,
        boundary: b.businessLogic?.systemBoundaries,
        stateMachine: b.businessLogic?.stateMachines,
        entity: b.dataModel?.entities,
        decision: b.decisions,
      }
    : undefined;
  const current =
    row.kind === 'positioning' && b
      ? { oneLiner: b.oneLiner, ...b.context }
      : groups && row.kind !== 'question' && row.kind !== 'positioning'
        ? groups[row.kind]?.find((x) => x.id === row.data.id)
        : undefined;
  return (
    <dl className="pb-proposal-diff">
      {Object.entries(row.data)
        .filter(([k]) => k !== 'id')
        .map(([k, v]) => {
          const hasOriginal = !!current && Object.hasOwn(current, k);
          const original = hasOriginal ? Reflect.get(current, k) : undefined;
          const changed = !hasOriginal || !equalFields(original, v);
          return (
            <div key={k}>
              <dt>{labels[k] ?? k}</dt>
              <dd>
                {hasOriginal && changed && (
                  <div>
                    原值：<del>{display(original)}</del>
                  </div>
                )}
                {changed ? <ins>{display(v)}</ins> : display(v)}
              </dd>
            </div>
          );
        })}
    </dl>
  );
}
