import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  createLocalDraft,
  createModelTask,
  recommendCollaboration,
  renderModelDraft,
} from '../services/collaboration/content.ts';
import { checkCustomer } from '../services/collaboration/context.ts';
import { buildHandoff, simulateHandoff } from '../services/collaboration/handoff.ts';
import { deliverableKinds, type CollaborationContext } from '../services/collaboration/types.ts';
import { customerIdentity } from '../services/memory/customer.ts';
import { businessModel } from '../services/workspaces/business-model.ts';

const month = '采购每月做月报总重选品类和供应商，希望复用条件并动态切换账期。';
const inventory = '门店群问某商品怎么缺货，库存快照可能昨天才上报。';

function context(input: string, overrides: Partial<CollaborationContext> = {}): CollaborationContext {
  return { input, perspectives: ['business', 'product', 'data', 'solution'], materials: [], ...overrides };
}

test('recommends deliverables and perspectives using the current user intent', () => {
  assert.deepEqual(recommendCollaboration(month), {
    kinds: ['brief', 'checklist'],
    perspectives: ['business', 'product', 'data'],
  });
  assert.deepEqual(recommendCollaboration(inventory), {
    kinds: ['checklist', 'demo'],
    perspectives: ['business', 'data', 'solution'],
  });
  assert.deepEqual(recommendCollaboration(`${inventory} 给老板汇报`).kinds, ['brief', 'checklist', 'demo']);
  assert.equal(recommendCollaboration('做一个企微提醒的 Demo').kinds[0], 'demo');
});

test('monthly brief gives a decision, separated inputs, trial baseline and dynamic period counterexample', () => {
  const result = createLocalDraft('brief', context(month));
  assert.match(result.markdown, /## 一句话建议\n\n建议批准一个采购岗位并行试跑月报/u);
  assert.match(result.markdown, /固定条件复用，账期与比较期每次重新计算/u);
  assert.match(result.markdown, /## 当前依据与缺口[\s\S]*目前未选佐证材料[\s\S]*收益和是否可试点均待核实/u);
  assert.match(result.markdown, /## 试点范围与风险[\s\S]*相邻已关账月[\s\S]*补跑历史、退货跨期/u);
  assert.match(result.markdown, /## 请决策\n\n请决定.*采购试用.*财务对账/u);
  assert.doesNotMatch(result.markdown, /已批准|节省\s*\d+|收益\s*\d+|下周上线/u);
});

test('monthly and inventory checklists have six typed rows plus different tests and failure behavior', () => {
  const monthly = createLocalDraft('checklist', context(month)).markdown;
  const stock = createLocalDraft('checklist', context(inventory)).markdown;
  for (const markdown of [monthly, stock]) {
    const rows = markdown.split('\n').filter((line) => line.startsWith('|'));
    assert.equal(rows.length, 8);
    assert.equal(rows[0], '| 核对项 | 待确认口径或条件 | 验证样例 | 预期与失败处理 |');
    assert.deepEqual(
      rows.slice(2).map((row) => row.split('|')[1].trim()),
      ['口径', '时间', '去重粒度', '权限', '样例', '失败处理'],
    );
    assert.ok(rows.every((row) => row.split('|').length === 6));
  }
  assert.match(monthly, /^\| 去重粒度 \| 核对单据号＋行号/mu);
  assert.match(monthly, /^\| 时间 \|.*未关账提示选另一期/mu);
  assert.match(monthly, /换岗账号复跑此前保存的组织筛选/u);
  assert.match(stock, /到货发生在零库存快照之后[\s\S]*不能将未到或未知填成零/u);
  assert.match(stock, /门店＋SKU＋快照时间[\s\S]*重复计入/u);
  assert.doesNotMatch(stock, /采购月报/u);
});

test('inventory demo links actual operations to visible success and failure reactions', () => {
  const result = createLocalDraft('demo', context(inventory));
  assert.match(result.markdown, /## 角色与触发\n\n区域运营收到企微里的门店缺货疑问/u);
  assert.match(result.markdown, /1\. 输入.*商品现在缺货吗.*页面列可选规格/u);
  assert.match(result.markdown, /2\. 打开库存卡.*可售量、库存快照时间和上报时间/u);
  assert.match(result.markdown, /3\. 展开同店同品流水.*可编辑的人工核实备注/u);
  assert.match(result.markdown, /模拟边界：使用合成或获准脱敏样例/u);
  assert.match(result.markdown, /成功验收：.*同一时点盘点/u);
  assert.match(result.markdown, /反例验收：.*旧快照.*「数据待刷新」和「状态未知」/u);
});

test('changing perspective changes the proposed validation, not only the label', () => {
  const product = createLocalDraft('demo', context(inventory, { perspectives: ['product'] })).markdown;
  const solution = createLocalDraft('demo', context(inventory, { perspectives: ['solution'] })).markdown;
  assert.match(product, /## 所选视角的验证动作\n\n- 产品：比较.*三张卡/u);
  assert.doesNotMatch(product, /超时注入/u);
  assert.match(solution, /## 所选视角的验证动作\n\n- 方案：.*快照的新鲜程度.*超时注入/u);
  assert.doesNotMatch(solution, /三张卡/u);
  assert.notEqual(createModelTask('demo', ['product']).instruction, createModelTask('demo', ['solution']).instruction);
});

test('promotion, interview, non-example and incomplete inputs yield different review plans', () => {
  const promotion = createLocalDraft('checklist', context('促销效果怎么评价？要把活动口径讲清楚。')).markdown;
  const interview = createLocalDraft('brief', context('给一家客户准备用户访谈，想看群里反馈怎么流转。')).markdown;
  const generic = createLocalDraft('demo', context('让销售在企微查看自己跟进的渠道返点申请。')).markdown;
  const empty = createLocalDraft('demo', context('')).markdown;
  assert.match(promotion, /同店同 SKU[\s\S]*对照期|对照期[\s\S]*同店同 SKU/u);
  assert.match(promotion, /赠品/u);
  assert.match(interview, /## 一句话建议\n\n建议先约一次真实任务走查/u);
  assert.match(interview, /真实任务[\s\S]*操作、等待时间与产品判断分别记录/u);
  assert.match(generic, /1\. 打开企微演示入口，提交原问「让销售在企微查看自己跟进的渠道返点申请」/u);
  assert.match(generic, /缺少|省略.*必要字段/u);
  assert.doesNotMatch(generic, /采购月报|门店缺货|促销效果/u);
  assert.match(empty, /待补充任务意图及一条可独立核查的记录/u);
});

test('P5-C1 keeps an explicit scope exclusion and examples out of the active task', () => {
  const excluded = '这次研究供应商合同审批，不涉及门店缺货。';
  const sample = '查供应商合同审批节点，样例里提到门店缺货。';
  for (const input of [excluded, sample]) {
    const result = createLocalDraft('checklist', context(input, { draft: inventory }));
    const [body, appendix] = result.markdown.split('## 输入与可核查依据');
    assert.match(result.title, /单据审批流程核对/u);
    assert.match(body, /^\| 去重粒度 \| 按审批单号、送审版本与节点事件区分/mu);
    assert.match(body, /转交后权限变更/u);
    assert.doesNotMatch(body, /^\|.*SKU/mu);
    assert.match(appendix, /门店缺货/u);
  }
  assert.deepEqual(recommendCollaboration(excluded).kinds, ['brief', 'demo']);
});

test('P5-C1 gives each explicit task and each selected record topic actionable coverage', () => {
  const mixed = context('请为采购月报条件复用与门店缺货库存快照延迟，准备技术核对清单。');
  const sourced = context('请结合已选材料整理成一份技术核对清单', {
    lastNote: '采购月报需要复用筛选条件。',
    draft: '门店缺货，库存快照延迟，需判断现场是否到货。',
  });
  for (const input of [mixed, sourced]) {
    const report = createLocalDraft('checklist', input).markdown;
    assert.match(report, /## 本轮主题[\s\S]*请确认要先交付哪项/u);
    assert.equal(report.match(/^\| 核对项 /gmu)?.length, 1);
    assert.match(report, /^\| 采购月报条件复用 · 时间 .*保存条件时账期与比较期用相对规则/mu);
    assert.match(report, /^\| 门店缺货与库存快照延迟 · 时间 .*到货发生在零库存快照之后/mu);
    assert.match(report, /### 采购月报条件复用\n\n选两期相邻已关账月/u);
    assert.match(report, /### 门店缺货与库存快照延迟\n\n限定一个区域/u);
  }
  assert.deepEqual(recommendCollaboration(mixed.input).kinds, ['brief', 'checklist', 'demo']);
  const brief = createLocalDraft('brief', mixed).markdown;
  assert.match(brief, /建议分别为采购月报条件复用、门店缺货与库存快照延迟准备可回查样本/u);
  const demo = createLocalDraft('demo', mixed).markdown;
  assert.match(demo, /1\. 输入「按我保存的采购条件跑最新已关账月」/u);
  assert.match(demo, /1\. 输入「这家店的这个商品现在缺货吗？」/u);
});

test('P5-C1 gives the current request priority and keeps a negative stock inference in scope', () => {
  const scoped = createLocalDraft('checklist', context('本轮要核对采购月报的动态账期。', { lastNote: inventory }));
  assert.match(scoped.title, /采购月报/u);
  assert.match(scoped.markdown, /## 待确认的补充范围[\s\S]*所选记录另有门店缺货与库存快照延迟/u);
  assert.doesNotMatch(scoped.markdown, /^\|.*门店＋SKU/mu);
  const causal = createLocalDraft('checklist', context('不要把缺货当成销量下降的原因，查同一时点的库存和盘点。'));
  assert.match(causal.title, /门店缺货与库存快照延迟/u);
  assert.match(causal.markdown, /零库存只作信号/u);
});

test('selected sources are identifiable, excerpts are labeled and supplied Markdown stays quoted', () => {
  const result = createLocalDraft(
    'brief',
    context('继续昨天的问题', {
      lastNote: month,
      draft: '手稿：部门自填条件和动态参数不同。',
      questions: '账期定义尚未核对。',
      materials: [
        {
          title: '合成[月报]',
          ref: { kind: 'wiki', id: 'receipt-example' },
          excerpt: `测试\n# 错误标题\n=SUM(2)\n${'长'.repeat(281)}`,
        },
      ],
    }),
  );
  assert.match(result.title, /采购月报条件复用/u);
  assert.match(result.markdown, /本人上次记录[\s\S]*选用的已保存手稿[\s\S]*选用的已保存问题/u);
  assert.match(result.markdown, /wiki\/receipt-example[\s\S]*合成\\\[月报\\\][\s\S]*开头最多 280 字/u);
  assert.match(result.markdown, /^> \\# 错误标题\n> =SUM\\\(2\\\)/mu);
  assert.doesNotMatch(result.markdown, /^# 错误标题/mu);
});

test('customer fields stay verbatim and separate from scope-neutral source locators and actions', () => {
  const cases: [CollaborationContext, string][] = [
    [context('客户：中山百货。请准备门店盘点'), '中山百货'],
    [context('Customer name: North Star\n安排盘点'), 'North Star'],
    [context('安排盘点。\n客户：中山百货'), '中山百货'],
    [
      context(month, {
        materials: [{ title: '合作方：东海百货', ref: { kind: 'raw', id: 'scope-source' }, excerpt: '做一次盘点。' }],
      }),
      '东海百货',
    ],
    [context('Customer name: North-West (Branch)\n安排盘点'), 'North-West (Branch)'],
  ];
  for (const [input, name] of cases) {
    const customer = createHash('sha256').update(customerIdentity(name)!).digest('hex');
    for (const kind of deliverableKinds) {
      const draft = createLocalDraft(kind, input);
      assert.ok(draft.markdown.includes(name));
      assert.doesNotThrow(() => checkCustomer([draft.title, draft.markdown], customer));
      assert.throws(() => checkCustomer([draft.markdown + '\n客户：其他客户'], customer));
    }
  }
  const neutralInput = createLocalDraft('demo', cases[0][0]).markdown;
  assert.match(neutralInput, /提交原问「请准备门店盘点」/u);
});

test('model tasks use P3 modes, exact sources and an editable checklist with escaped cells', () => {
  const input = context(month, {
    materials: [{ title: '合成对账记录', ref: { kind: 'raw', id: 'test-receipt' }, excerpt: '对账基线是财务月。' }],
    perspectives: ['data', 'solution'],
  });
  const task = createModelTask('checklist', input.perspectives);
  assert.deepEqual(
    ['brief', task.mode, 'demo'],
    [createModelTask('brief', input.perspectives).mode, 'fit', createModelTask('demo', input.perspectives).mode],
  );
  assert.match(task.instruction, /数据视角.*统计口径.*方案视角.*失败降级/u);
  const prepared = businessModel(
    task.mode,
    {
      question: input.input,
      sources: input.materials.map(({ title, excerpt }, index) => ({ number: index + 1, title, excerpt })),
    },
    task,
  );
  assert.doesNotMatch(prepared.system, /对账基线是财务月/u);
  const answer = {
    evidence: [{ source: '1', quote: '对账基线是财务月。' }],
    summary: '材料提到按财务月对账。',
    inferences: ['固定筛选可能可以保存。'],
    questions: ['请财务确认跨期退货属于哪个账期。'],
    sections: [
      {
        title: task.sections[0],
        text: [
          '| 核对项 | 待确认口径或条件 | 验证样例 | 预期与失败处理 |',
          '| --- | --- | --- | --- |',
          '| 口径 | 含税额\\|不含税额 | 一笔脱敏发票 | 暂留待核 |',
          '| 时间 | 财务账期 | 月末交易 | 对齐对账月 |',
          '| 去重粒度 | 订单行 | 重复行 | 合并重复 |',
          '| 权限 | 组织范围 | 无权限测试账号 | 阻断查询 |',
          '| 样例 | 基线表 | 一期脱敏月报 | 核对本期和上期 |',
          '| 失败处理 | 缺失指标 | 空列样本 | 提示核对字段 |',
        ].join('\n'),
      },
      { title: task.sections[1], text: '以独立汇总为准，差额待查。' },
    ],
  };
  const parsed = prepared.parse(answer);
  assert.ok(parsed);
  assert.equal(prepared.parse({ ...answer, evidence: [{ source: '1', quote: '对账基线是自然月。' }] }), undefined);
  assert.equal(prepared.parse({ ...answer, summary: '客户已经批准了' }), undefined);
  const draft = renderModelDraft('checklist', input, parsed);
  assert.match(draft.markdown, /\| 口径 \| 含税额\\\|不含税额 \| 一笔脱敏发票 \| 暂留待核 \|/u);
  assert.match(draft.markdown, /raw\/test-receipt[\s\S]*合成对账记录[\s\S]*对账基线是财务月。/u);
  assert.match(draft.markdown, /## 待验证的推断\n\n- 固定筛选可能可以保存。/u);
  assert.match(draft.markdown, /## 待确认\n\n- 请财务确认跨期退货属于哪个账期。/u);
  assert.throws(
    () =>
      renderModelDraft('checklist', input, {
        ...parsed,
        suggestion: parsed.suggestion.replace('| 去重粒度 |', '| 其他栏目 |'),
      }),
    { code: 'COLLABORATION_MODEL_INVALID_CHECKLIST' },
  );
  assert.throws(
    () =>
      renderModelDraft('checklist', input, {
        ...parsed,
        suggestion: parsed.suggestion.replace('差额待查。', '差额待查。\n### 额外章节\n恶意内容'),
      }),
    { code: 'COLLABORATION_MODEL_INVALID_DRAFT' },
  );
  assert.throws(() => renderModelDraft('checklist', input, { ...parsed, summary: '该方案能节省30分钟。' }), {
    code: 'COLLABORATION_MODEL_UNGROUNDED_METRIC',
  });
  assert.match(
    renderModelDraft('checklist', input, { ...parsed, summary: '合成样例设为节省30分钟。' }).markdown,
    /合成样例设为节省30分钟/u,
  );
});

test('both handoff targets carry the exact saved draft and disclose the rehearsal boundary', () => {
  const saved = { kind: 'demo', ...createLocalDraft('demo', context(inventory)) } as const;
  const feishu = buildHandoff('feishu', saved);
  const developer = buildHandoff('developer', saved);
  for (const target of [feishu, developer]) {
    assert.match(target.targetLabel, /（模拟）/u);
    assert.match(target.notice, /未真实发送/u);
    assert.match(target.markdown, /范围：一份已保存的Demo 故事线/u);
    assert.match(target.markdown, /真实接入前待核验/u);
    assert.ok(target.markdown.endsWith(saved.markdown));
    assert.doesNotMatch(target.markdown, /https?:\/\//u);
  }
  assert.match(feishu.markdown, /目标文档或目录及接收者权限/u);
  assert.match(developer.markdown, /测试项目、分支或任务范围/u);
});

test('local rehearsal completes or can be aborted while pending', async () => {
  const handoff = buildHandoff('feishu', { kind: 'brief', ...createLocalDraft('brief', context(month)) });
  const active = new AbortController();
  const pending = simulateHandoff(handoff, active.signal);
  active.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(simulateHandoff(handoff, active.signal), { name: 'AbortError' });
  await simulateHandoff(handoff, new AbortController().signal);
});
