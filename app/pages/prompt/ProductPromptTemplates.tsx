import { useState } from 'react';
import type { PromptInput } from '../../api';
import { emptyInput } from './promptState';

const productTemplates = [
  {
    ...emptyInput('product'),
    name: '产品假设验证',
    scenario: '为待验证的价值假设或用户痛点制定可执行的验证方案。',
    body: `为下面这条产品假设制定一次验证方案。

产品与目标用户：{{产品与目标用户}}
待验证假设：{{待验证假设}}
已有材料与限制：{{已有材料与限制}}

1. 把假设改写成可证伪的陈述，写清用户、发生场景、预期行为和可观察信号。
2. 区分已观察事实、推断和待确认的问题。引用已有材料时给出原文短句和材料名称；材料缺失时明确标出。
3. 设计一个最小验证动作，说明验证对象、取样方式、要收集的证据，以及开始前要定下的支持、反驳和证据不足的判定条件。
4. 输出一张验证任务卡，写明验证问题、验证方式、判定条件、下一步和需要补齐的材料。`,
    inputRequirements: '提供目标用户与场景、一条待验证假设，以及手头已有材料和时间、样本等限制。没有资料时填写“暂无”。',
    outputRequirements: '可证伪假设、已有证据及缺口、最小验证任务、判定标准和后续动作。',
    tags: ['假设验证'],
  },
  {
    ...emptyInput('product'),
    name: '产品阶段评审',
    scenario: '根据当前构想版本、已确认的证据和阶段目标整理评审记录。',
    body: `根据评审时已保存的产品构想整理一份阶段评审记录。

产品构想、当前阶段与版本：{{产品构想阶段与版本}}
本阶段目标与交付物：{{阶段目标与交付物}}
已确认结论、证据与未决问题：{{证据与未决问题}}

1. 逐项对照阶段目标，写清完成情况及其证据。引用材料时保留原文短句与材料名称。
2. 分开列出已确认事实、仍待验证的假设、风险与缺少的决策信息。
3. 建议通过、有条件通过或继续验证，并说明理由、待满足条件及需要负责人确认的决策；证据不足时记录缺口。
4. 形成可留档的评审记录，包括阶段、构想版本、评审结论和下一步动作。仅记录输入中已有的负责人和期限。`,
    inputRequirements: '提供构想名称、保存版本与阶段、阶段目标、交付物，及可追溯的已有证据。',
    outputRequirements: '阶段评审结论、证据与风险、进入下一阶段的条件、后续行动。',
    tags: ['阶段评审'],
  },
];

export function ProductPromptTemplates({
  onUse,
  onClose,
}: {
  onUse: (input: PromptInput) => void;
  onClose: () => void;
}) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const selected = productTemplates[selectedIndex];

  return (
    <section className="panel prompt-template-picker" id="product-prompt-templates" aria-label="产品内置模板">
      <div className="prompt-tabs" role="group" aria-label="产品模板">
        {productTemplates.map((template, index) => (
          <button
            key={template.name}
            type="button"
            className={`prompt-tab ${index === selectedIndex ? 'active' : ''}`}
            aria-pressed={index === selectedIndex}
            onClick={() => setSelectedIndex(index)}
          >
            {template.name}
          </button>
        ))}
      </div>
      <h2>模板正文预览</h2>
      <p>{selected.scenario}</p>
      <pre className="prompt-body-view">{selected.body}</pre>
      <div className="prompt-actions">
        <button type="button" className="primary-button" onClick={() => onUse(selected)}>
          使用此模板
        </button>
        <button type="button" className="secondary-button" onClick={onClose}>
          关闭预览
        </button>
      </div>
    </section>
  );
}
