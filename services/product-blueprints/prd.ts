import type { BlueprintDetail, BlueprintFlow } from './types.ts';

function prose(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[`~]{3,}/g, (m) => [...m].join(' '));
}
function heading(value: string) {
  return prose(value).replace(/\s+/g, ' ').trim();
}
function mermaid(flow: BlueprintFlow) {
  const nodes = new Map(flow.nodes.map((n, i) => [n.id, 'n' + i]));
  const label = (s: string) => s.replace(/[^\p{L}\p{N} ，。！？、（）]/gu, (c) => '#' + c.codePointAt(0) + ';');
  return [
    '```mermaid',
    'flowchart TD',
    ...flow.nodes.map((n) => '  ' + nodes.get(n.id) + '["' + label(n.label) + '"]'),
    ...flow.edges.map(
      (e) => '  ' + nodes.get(e.from) + ' -->' + (e.label ? '|"' + label(e.label) + '"|' : '') + ' ' + nodes.get(e.to),
    ),
    '```',
  ];
}

export function exportPrd({ blueprint: b, checks, sources }: BlueprintDetail): string {
  const lines = [
    '# ' + heading(b.title),
    '',
    '## 定位与问题定义',
    '',
    prose(b.oneLiner),
    '',
    ...[
      ['需求简述', b.seed?.brief],
      ['业务背景', b.context.background],
      ['业务目标', b.context.businessGoal],
      ['约束', b.context.constraints],
    ].flatMap(([label, value]) => (value ? ['- ' + label + '：' + prose(value)] : [])),
    '',
    '## 使用者与证据',
    '',
  ];
  for (const p of b.personas) lines.push('- 角色：' + heading(p.name) + (p.profile ? ' — ' + prose(p.profile) : ''));
  for (const s of b.scenarios)
    lines.push(
      '- 场景：' +
        [b.personas.find((p) => p.id === s.personaId)?.name, s.when, s.task, s.outcome]
          .filter(Boolean)
          .map((x) => prose(x!))
          .join(' · '),
    );
  for (const p of b.pains) {
    const stale = checks.some((c) => c.code === 'C6' && c.id === p.id);
    lines.push(
      '- ' +
        (p.kind === 'fact' ? (stale ? '事实（依据待复核）' : '事实') : p.kind === 'inference' ? '推断' : '待确认') +
        '：' +
        prose(p.text),
    );
    const source = sources.raw.find((s) => s.id === p.evidence?.rawId && s.available);
    if (p.kind === 'fact' && source && p.evidence?.quote && !p.evidenceRedacted)
      lines.push('  - ' + heading(source.title ?? source.id) + '：' + prose(p.evidence.quote));
  }
  for (const v of b.values)
    lines.push(
      '- ' +
        (v.confidence === 'verified' ? '已验证价值' : '价值假设') +
        '：' +
        prose(v.advantage) +
        (v.validation ? '；验证方式：' + prose(v.validation) : ''),
    );
  lines.push('', '## 整体业务逻辑', '');
  for (const f of [...(b.businessLogic?.coreFlows ?? []), ...(b.businessLogic?.stateMachines ?? [])])
    lines.push('### ' + heading(f.name), '', ...mermaid(f), '');
  for (const boundary of b.businessLogic?.systemBoundaries ?? [])
    lines.push('- ' + heading(boundary.name) + '：' + prose(boundary.description));
  lines.push('', '## 功能模块与详细设计', '');
  for (const m of [...(b.modules ?? []), { id: undefined, name: '未分组功能', summary: '' }]) {
    const features = b.features.filter((f) => f.moduleId === m.id);
    if (!features.length && !m.id) continue;
    lines.push('### ' + heading(m.name), '');
    if (m.summary) lines.push(prose(m.summary), '');
    for (const f of features) {
      lines.push('#### ' + heading(f.title), '', prose(f.description), '');
      if (f.assumptionDriven) lines.push('- 设计依据：待验证假设');
      for (const [label, value] of Object.entries({
        用户故事: f.userStory,
        触发条件: f.trigger,
        交互流程: f.interactionFlow,
        业务规则: f.businessRules,
        异常路径: f.edgeCases,
        验收标准: f.acceptanceCriteria,
      })) {
        if (Array.isArray(value) && value.length) lines.push('- ' + label, ...value.map((v) => '  - ' + prose(v)));
        else if (typeof value === 'string' && value) lines.push('- ' + label + '：' + prose(value));
      }
      lines.push('');
    }
  }
  if (b.dataModel?.entities?.length)
    lines.push(
      '## 数据实体',
      '',
      ...b.dataModel.entities.map((e) => '- ' + heading(e.name) + '：' + e.fields.map(prose).join('、')),
      '',
    );
  if (b.decisions?.length)
    lines.push('## 决策取舍', '', ...b.decisions.map((d) => '- ' + heading(d.title) + '：' + prose(d.rationale)), '');
  lines.push(
    '## 待确认问题',
    '',
    ...[
      ...new Set([
        ...(b.seed?.researchQuestions ?? []),
        ...b.pains.filter((p) => p.kind === 'question').map((p) => p.text),
      ]),
    ].map((q) => '- ' + prose(q)),
    '',
  );
  return lines.join('\n');
}
