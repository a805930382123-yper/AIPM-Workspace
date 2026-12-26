import type { BlueprintDetail, BlueprintFlow, Pain } from './types.ts';
import {
  factEvidenceState,
  verificationActionLabels,
  verificationEvidence,
  verificationVerdictLabels,
} from './verification.ts';

const reviewReason = {
  mismatch: '原文失配',
  unlinked: '来源已取消关联',
  missingFact: '原回填事实已移除',
} as const;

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
  const verifications = (b.verifications ?? []).map((entry) => {
    const question =
      entry.source.kind === 'value'
        ? b.values.find((row) => row.id === entry.source.id)?.advantage
        : b.pains.find((row) => row.id === entry.source.id)?.text;
    return { entry, question, ...verificationEvidence(b, entry, checks) };
  });
  const mountedFacts = new Set(
    verifications.flatMap(({ question, fact }) => (question !== undefined && fact ? [fact.id] : [])),
  );
  const byAssumption = new Map(verifications.map((v) => [v.entry.source.id, v]));
  const byDecision = new Map(verifications.map((v) => [v.entry.decision?.decisionId, v]));
  const evidence = (fact: Pain, state: ReturnType<typeof factEvidenceState>, nested: boolean) => {
    const label = nested ? '  - 已回填事实' : '- 事实';
    if (state === 'redacted') return [label + '：来源受限或不可用（内容与依据已隐去，待复核）'];
    const note = state === 'mismatch' || state === 'unlinked' ? '（' + reviewReason[state] + '，依据待复核）' : '';
    const output = [label + note + '：' + prose(fact.text)];
    const raw = sources.raw.find((source) => source.id === fact.evidence?.rawId && source.available);
    if (state !== 'unlinked' && raw && fact.evidence?.quote) {
      const sourceNote = state === 'mismatch' ? '，原文失配，待复核' : '';
      output.push('  - 依据（' + heading(raw.title ?? raw.id) + sourceNote + '）：' + prose(fact.evidence.quote));
    }
    return output;
  };
  const verificationLines = (id: string) => {
    const v = byAssumption.get(id);
    if (!v) return [];
    const {
      fact,
      state,
      entry: { decision },
    } = v;
    const output: string[] = [];
    if (state === 'redacted') {
      if (v.entry.result) output.push('  - 已回填事实：来源受限或不可用（内容与依据已隐去，待复核）');
    } else if (state === 'missingFact') output.push('  - 已回填事实：原回填事实已移除（待复核）');
    else if (fact && state !== 'pending') output.push(...evidence(fact, state, true));
    if (decision) {
      if (state === 'redacted') output.push('  - 验证结论与决策：关联来源受限或不可用（内容已隐去，待复核）');
      else {
        const note = state === 'pending' || state === 'valid' ? '' : '（' + reviewReason[state] + '，结论待复核）';
        output.push(
          '  - 验证结论：' +
            verificationVerdictLabels[decision.verdict] +
            (decision.scope ? '；适用范围：' + prose(decision.scope) : '') +
            '；产品决策：' +
            verificationActionLabels[decision.action] +
            ' — ' +
            prose(decision.rationale) +
            note,
        );
      }
    }
    return output;
  };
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
    if (mountedFacts.has(p.id)) continue;
    if (p.kind === 'fact') lines.push(...evidence(p, factEvidenceState(b, p, checks), false));
    else if (p.evidenceRedacted) lines.push('- 待确认：来源受限或不可用。');
    else lines.push('- ' + (p.kind === 'inference' ? '推断' : '待确认') + '：' + prose(p.text));
    lines.push(...verificationLines(p.id));
  }
  for (const v of b.values)
    lines.push(
      '- ' +
        (v.confidence === 'verified' ? '已验证价值' : '价值假设') +
        '：' +
        prose(v.advantage) +
        (v.validation ? '；验证方式：' + prose(v.validation) : ''),
      ...verificationLines(v.id),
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
  if (b.decisions?.length) {
    lines.push('## 决策取舍', '');
    for (const d of b.decisions) {
      const title = '- ' + heading(d.title);
      const state = byDecision.get(d.id)?.state;
      if (d.redacted || state === 'redacted')
        lines.push(title + '：关联来源受限或不可用（决策理由与适用范围已隐去，待复核）');
      else if (d.verdict && d.action) {
        const note = state && state in reviewReason ? '；依据待复核' : '';
        lines.push(
          title +
            '（判断：' +
            verificationVerdictLabels[d.verdict] +
            (d.scope ? '；适用范围：' + prose(d.scope) : '') +
            '；决策：' +
            verificationActionLabels[d.action] +
            note +
            '）：' +
            prose(d.rationale),
        );
      } else lines.push(title + '：' + prose(d.rationale));
    }
    lines.push('');
  }
  const questions = new Map<string, string>();
  for (const q of b.seed?.researchQuestions ?? []) questions.set(q, '');
  for (const p of b.pains) if (p.kind === 'question' && !p.evidenceRedacted) questions.set(p.text, '');
  const resolved = new Set<string>();
  const unresolved = new Set<string>();
  for (const { entry, question, state } of verifications) {
    if (!question) continue;
    if (state === 'valid' && entry.decision && entry.decision.verdict !== 'insufficient') {
      resolved.add(question);
      continue;
    }
    unresolved.add(question);
    if (state === 'redacted') questions.set(question, '（原验证来源受限或不可用，待复核）');
    else if (state === 'mismatch') questions.set(question, '（原验证依据原文失配，待复核）');
    else if (state === 'unlinked') questions.set(question, '（原验证来源已取消关联，待复核）');
    else if (state === 'missingFact') questions.set(question, '（原回填事实已移除，待复核）');
    else if (!questions.has(question)) questions.set(question, '');
  }
  for (const question of resolved) if (!unresolved.has(question)) questions.delete(question);
  lines.push(
    '## 待确认问题',
    '',
    ...(questions.size ? [...questions].map(([q, note]) => '- ' + prose(q) + note) : ['- 暂无待确认问题。']),
    '',
  );
  return lines.join('\n');
}
