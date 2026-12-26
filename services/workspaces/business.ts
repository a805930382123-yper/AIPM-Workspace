import { inputQuote, localBusinessSections } from './business-local.ts';

export type BusinessMode = 'prepare' | 'debrief' | 'feedback' | 'fit' | 'concept' | 'demo' | 'brief' | 'review';

export const businessModes: Record<
  BusinessMode,
  { label: string; hint: string; sections: readonly string[]; instruction: string }
> = {
  prepare: {
    label: '访谈准备',
    hint: '围绕最近一次实际任务准备主问、追问和现场记录。',
    sections: ['岗位与任务假设', '主问与追问', '记录与复核'],
    instruction:
      '从输入识别要访谈的岗位和任务，没有信息时列为待确认。以最近一次真实操作开始，追问任务触发、操作频次和观察周期、节点、所用工具、判断依据和交接角色。给出自然问法、异常反例与记录要点。将岗位推测和模拟回答标为假设，不用想象的频率和时长。',
  },
  debrief: {
    label: '访谈复盘',
    hint: '从原话和操作过程提炼产品判断，列出回访缺口。',
    sections: ['原话与已知线索', '流程与影响', '产品判断与回访'],
    instruction:
      '分开员工原话、现场观察、工作流程、人工成本或影响、产品推断和回访问题。只有来源中提供了样本、频次或时长才报告相应数字，保留样本范围。区分操作耗时和等候交接，标出流程的断点及可对照的顺畅样本。模拟内容只能用来提出待验证假设。',
  },
  feedback: {
    label: '群反馈',
    hint: '给一版可编辑的群回复，再整理内部复现材料。',
    sections: ['群回复草稿', '复现与技术交接', '分流与回告'],
    instruction:
      '分开群回复草稿和内部复现记录。按材料分别考虑已有能力可指导、资料不足先澄清、已有复现或需技术核对，说明当前归类的依据和下一步。抓住原问、实际结果、预期结果、范围、一次可重现操作和独立对账依据，以样本区分筛选、口径、权限、数据、能力和表达问题。缺字段或样本不得确诊模型错误，不给上线时间或已经修复的承诺。',
  },
  fit: {
    label: '产品适配',
    hint: '核对任务、数据口径和能力，缩小到一个可对账的试点。',
    sections: ['任务与证据', '数据与口径', '能力缺口与最小试点'],
    instruction:
      '从现有任务、工作频率、决策及人工基线说明适配条件，将已有证据和推测分开。明确业务范围、统计单元、指标定义、数据快照及权限，给同口径对账、失败样本和最小试点。对周期性报表分别核查报表和指标覆盖、可复用固定筛选、随周期变化的参数和需要验证的个人偏好。对业务归因分开现象、贡献拆解和有证据的原因。缺货信号单列为待复核现象，业务原因须有独立证据。',
  },
  concept: {
    label: '产品构想',
    hint: '比较备选方案的成本与适用条件，找最小验证。',
    sections: ['问题与取舍', '备选方案', '最小验证'],
    instruction:
      '明确哪个角色在什么节点要做哪个决定、现在怎么办及证据来自哪里。提出有实质差别的备选路径，写清适用条件、人工成本、数据依赖和失败代价，说明本轮暂不采用的方案及原因。用一个常见任务和一个反例、人工基线及观察指标定义最小验证，未经试点不要宣称有效或获批。',
  },
  demo: {
    label: 'Demo 故事线',
    hint: '排出角色从触发到结果的操作，写成开发和验收可用的脚本。',
    sections: ['角色与触发', '操作路径与页面结果', '模拟边界与验收脚本'],
    instruction:
      '给开发可执行的故事线，写清角色、真实触发、输入、点击顺序、各页面显示和用户下一步。逐项区分模拟数据、待实接与材料明确记录的实接能力。提供可重跑的成功样本与缺数据或异常样本，写明预期输出、手算对账方法、可见失败反馈。不得将模拟演示写为生产能力或承诺交付。',
  },
  brief: {
    label: '向上汇报',
    hint: '把依据和风险整理成一页，明确需要上级决定的事。',
    sections: ['结论与依据', '建议与风险', '待决策项'],
    instruction:
      '写一页可改的汇报草稿，先说明目前能支持的结论、影响的人员及工作节点，并标明证据、适用范围和缺口。方案建议写清如何验证、成功与退出条件及主要风险。给需要决策者选择的范围或资源，注明谁待确认什么。不得把建议写成已同意、宣称收益或凭空加排期。',
  },
  review: {
    label: '深度评审',
    hint: '保留原判断，逐条检查支持证据、反例和验证动作。',
    sections: ['原判断与支持证据', '反例与数据条件', '待确认问题与验证'],
    instruction:
      '围绕显式输入的原判断或所选片段逐条评审，原判断保留为待核对摘录。区分支持证据、无法支持的推断和还缺的资料。提出可推翻结论的反例，说明在何种数据范围、口径、样本或权限下可以独立复核，并写明先查什么、结果怎样改变结论。不要替换用户的原判断、把共现解释为原因或用模拟替代证据。',
  },
};

export function isBusinessMode(value: unknown): value is BusinessMode {
  return typeof value === 'string' && Object.hasOwn(businessModes, value);
}

export function localBusinessDraft(mode: BusinessMode, text: string): string {
  const { label, sections } = businessModes[mode];
  const contents = localBusinessSections(mode, text);
  const input = Array.from(text.trim());
  const context = input.length
    ? [
        input.length > 280 ? '本次提供的文字（开头摘录，未核实）' : '本次提供的文字（未核实）',
        inputQuote(input.slice(0, 280).join('')),
      ].join('\n\n')
    : '待补充：写一句当前要解决的问题，或选用一条已有记录。以下问法可用于厘清任务。';

  return [
    `## ${label} · 本机建议（未验证）`,
    '依据本次提供的文字和本地业务规则生成，未调用模型。数据和判断待人工核实。',
    context,
    ...sections.map((section, index) => `### ${section}\n\n${contents[index]}`),
  ].join('\n\n');
}
