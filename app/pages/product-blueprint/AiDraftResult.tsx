import type {
  BlueprintAiConcept,
  BlueprintAiInput,
  BlueprintAiItem,
  BlueprintAiReceipt,
  BlueprintAiReference,
} from '../../../services/product-blueprints/ai-types';

const conceptFields: [keyof BlueprintAiConcept, string][] = [
  ['oneLiner', '一句话定义'],
  ['background', '业务背景'],
  ['businessGoal', '业务目标'],
  ['constraints', '限制与约束'],
  ['northStar', '北极星'],
  ['targetScope', '目标用户范围'],
  ['outOfScope', '不做范围'],
];
const destinations: Record<BlueprintAiItem['type'], string> = {
  persona: '使用者 · 角色',
  pain: '使用者 · 痛点',
  value_challenge: '构想 · 风险（待验证）',
  feature: '功能',
  blueprint: '背景与构想',
  weekly_task: '个人周计划',
};
const kinds = { fact: '事实', inference: '推断', question: '待验证' };
const severity = { high: '高', medium: '中', low: '低' };
const relations = { decision_maker: '决策者', user: '使用者', affected: '受影响者', payer: '付费方' };
const priority = { must: '必须', should: '应该', could: '可以', wont: '不做' };
const phase = { mvp: 'MVP', v1: 'V1', later: '后续' };

function referenceLabel({ kind, id }: BlueprintAiReference, input: BlueprintAiInput) {
  switch (kind) {
    case 'raw':
      return 'Raw · ' + (input.raws?.find((source) => source.id === id)?.title || id);
    case 'blueprint':
      return '构想 · ' + input.blueprint.title;
    case 'value':
      return '价值 · ' + (input.values?.find((value) => value.id === id)?.advantage || id);
    case 'feature':
      return '功能 · ' + (input.features?.find((feature) => feature.id === id)?.title || id);
    case 'milestone':
      return '里程碑 · ' + (input.milestones?.find((milestone) => milestone.id === id)?.title || id);
  }
}

function itemContent(item: BlueprintAiItem, input: BlueprintAiInput): [string, [string, string][]] {
  switch (item.type) {
    case 'persona': {
      const { name, side, relations: roles, profile, frequency } = item.data;
      return [
        '角色 · ' + name,
        [
          ['归属', side === 'internal' ? '内部' : '外部'],
          ['与产品的关系', roles.map((role) => relations[role]).join('、')],
          ['画像', profile],
          ['频次', frequency],
        ],
      ];
    }
    case 'pain': {
      const { text, kind, severity: impact } = item.data;
      return [
        '痛点 · ' + kinds[kind],
        [
          ['内容', text],
          ['严重程度', severity[impact]],
        ],
      ];
    }
    case 'value_challenge':
      return [
        '价值质疑',
        [
          ['目标', referenceLabel({ kind: 'value', id: item.data.valueId }, input)],
          ['质疑', item.data.challenge],
          ['验证建议', item.data.validation],
        ],
      ];
    case 'feature': {
      const { title, description, valueIds, priority: importance, phase: stage, wontReason } = item.data;
      return [
        '功能 · ' + title,
        [
          ['描述', description],
          ['来源价值', valueIds.map((id) => referenceLabel({ kind: 'value', id }, input)).join('、')],
          ['优先级', priority[importance]],
          ['阶段', phase[stage]],
          ['不做理由', wontReason],
        ],
      ];
    }
    case 'blueprint':
      return ['构想草稿', []];
    case 'weekly_task': {
      const { title, deliverable, estimatedDays, milestoneId } = item.data;
      return [
        '周任务 · ' + title,
        [
          ['交付物', deliverable],
          ['预估投入', estimatedDays + ' 天'],
          ['里程碑', milestoneId ? referenceLabel({ kind: 'milestone', id: milestoneId }, input) : ''],
        ],
      ];
    }
  }
}

export function AiDraftResult({
  item,
  input,
  receipt,
  disabled,
  dirty,
  onAdopt,
  onIgnore,
  onOpenRaw,
  onOpenTarget,
}: {
  item: BlueprintAiItem;
  input: BlueprintAiInput;
  receipt?: BlueprintAiReceipt;
  disabled: boolean;
  dirty: boolean;
  onAdopt: () => void;
  onIgnore: () => void;
  onOpenRaw: (id: string) => void;
  onOpenTarget: (receipt: BlueprintAiReceipt) => void;
}) {
  const [title, fields] = itemContent(item, input);
  const changes =
    item.type === 'blueprint'
      ? conceptFields.flatMap(([field, label]) => {
          const before = input.blueprint[field] ?? '';
          const after = item.data[field];
          return before === after ? [] : [{ label, before, after }];
        })
      : null;
  return (
    <article className="pb-card pb-ai-result">
      <h4>{title}</h4>
      {!receipt && (
        <>
          <p>
            采纳目标 · {destinations[item.type]}
            {item.type === 'weekly_task' && ' · ' + item.data.week}
          </p>
          {fields.length > 0 && (
            <dl className="pb-ai-fields">
              {fields
                .filter(([, value]) => value)
                .map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
            </dl>
          )}
          {changes &&
            (changes.length ? (
              <div className="pb-ai-changes">
                {changes.map(({ label, before, after }) => (
                  <div key={label}>
                    <strong>{label}</strong>
                    <dl className="pb-ai-fields">
                      <div>
                        <dt>生成时原值</dt>
                        <dd>{before || '（空白）'}</dd>
                      </div>
                      <div>
                        <dt>采纳后的值</dt>
                        <dd>{after || '（空白）'}</dd>
                      </div>
                    </dl>
                  </div>
                ))}
              </div>
            ) : (
              <p>这份草稿与生成时的构想字段一致。</p>
            ))}
          {item.type === 'value_challenge' && <p>采纳后可在风险区查看待验证内容。原价值的确认级别仍由你决定。</p>}
          <strong>来源</strong>
          <ul className="pb-ai-sources">
            {item.references.map((source, index) => (
              <li key={index}>
                {referenceLabel(source, input)}
                {source.kind === 'raw' && (
                  <button
                    type="button"
                    className="text-button"
                    disabled={disabled}
                    onClick={() => onOpenRaw(source.id)}
                  >
                    打开原文
                  </button>
                )}
                {source.quote && <blockquote>{source.quote}</blockquote>}
              </li>
            ))}
          </ul>
        </>
      )}
      {receipt ? (
        <div className="pb-ai-adopted">
          <strong>已采纳</strong>
          <button type="button" disabled={disabled || dirty} onClick={() => onOpenTarget(receipt)}>
            查看采纳位置
          </button>
        </div>
      ) : (
        <>
          <button type="button" disabled={disabled || dirty || changes?.length === 0} onClick={onAdopt}>
            采纳此条
          </button>
          <button type="button" disabled={disabled} onClick={onIgnore}>
            本次忽略
          </button>
        </>
      )}
    </article>
  );
}
