import assert from 'node:assert/strict';
import test from 'node:test';
import { businessModes, isBusinessMode, localBusinessDraft } from '../services/workspaces/business.ts';

test('P3 keeps the eight shared mode IDs and renders their ordered sections offline', () => {
  const modes = ['prepare', 'debrief', 'feedback', 'fit', 'concept', 'demo', 'brief', 'review'] as const;
  assert.deepEqual(Object.keys(businessModes), modes);
  for (const mode of modes) {
    assert.equal(isBusinessMode(mode), true);
    const { label, sections, hint, instruction } = businessModes[mode];
    assert.ok(hint && instruction);
    const body = localBusinessDraft(mode, '');
    assert.ok(body.startsWith(`## ${label} · 本机建议（未验证）`));
    assert.match(body, /未调用模型/u);
    assert.match(body, /待补充/u);
    assert.deepEqual(
      [...body.matchAll(/^### (.+)$/gmu)].map((heading) => heading[1]),
      sections,
    );
  }
  for (const invalid of [undefined, null, 'discuss', 'rewrite', 'constructor', '__proto__', 'toString', ['prepare']]) {
    assert.equal(isBusinessMode(invalid), false);
  }
});

test('interview preparation follows the previous operation and adjusts role-specific questions', () => {
  const buyer = localBusinessDraft('prepare', '找采购聊临时补货，到货后有些货没入库。');
  const operator = localBusinessDraft('prepare', '去门店跟运营看促销执行，巡店发现价签没换。');
  const product = localBusinessDraft('prepare', '约自有品牌产品中心梳理样品打样和规格变更的评审。');
  assert.match(buyer, /最近一笔订单到货有变动/u);
  assert.match(buyer, /可用库存、在途量和交期/u);
  assert.match(operator, /如何核实现场、派整改和确认关闭/u);
  assert.match(operator, /没执行、还没上报和报表延迟/u);
  assert.match(product, /谁判通过，依据哪版标准/u);
  assert.match(product, /哪个版本/u);
  for (const draft of [buyer, operator, product]) {
    assert.match(draft, /过去多久发生过几次/u);
    assert.match(draft, /工具、判断、耗时或等待、交接/u);
  }
});

test('debrief keeps reported observations provisional and time claims grounded in the notes', () => {
  const draft = localBusinessDraft(
    'debrief',
    '模拟访谈，用于演练\n原话：我等仓库回消息才提交补货单。\n现场观察：合成样本的操作耗时为17分钟。',
  );
  assert.match(draft, /记录里标作原话的摘录（待核）\n\n> 我等仓库回消息才提交补货单。/u);
  assert.match(draft, /记录里的流程或影响摘录（待核）\n\n> 合成样本的操作耗时为17分钟。/u);
  assert.match(draft, /模拟片段独立标记/u);
  assert.match(draft, /产品判断待验证/u);
  assert.match(draft, /实际操作时间和等待他人反馈的时间分开/u);
  assert.doesNotMatch(localBusinessDraft('debrief', '同事经常把采购单手工复制到群里。'), /\d+\s*(分钟|小时|次)/u);
});

test('group feedback separates a reply, internal handoff and different diagnostic branches', () => {
  const missing = localBusinessDraft('feedback', '企微问数显示少算，明细和样本都没给，同事说能稳定复现。');
  const repeatable = localBusinessDraft('feedback', '同个渠道的日切差额每次都复现，已知原问和对账明细。');
  const guide = localBusinessDraft('feedback', '已经核实查询入口可以查门店销量。使用人想知道操作步骤。');
  const uncertain = localBusinessDraft('feedback', '同事说企微数字不对，目前还无法稳定复现。');
  assert.match(missing, /群回复草稿\n\n> 方便补这次的完整问法/u);
  assert.match(missing, /复现与技术交接[\s\S]+实际与预期结果/u);
  assert.match(missing, /本次建议：先补口径或样本/u);
  assert.match(repeatable, /群回复草稿\n\n> 收到你说能重复出现的情况/u);
  assert.match(repeatable, /本次建议：按记录声称能复现的条件/u);
  assert.match(guide, /群回复草稿\n\n> 可以先从已核实的查询入口查/u);
  assert.match(guide, /本次建议：先用现有入口和同样权限走一遍/u);
  assert.match(uncertain, /本次建议：先问清期待结果和对账出处/u);
  assert.doesNotMatch(missing, /模型错误|已经修复|保证上线/u);
});

test('feedback asks what to check when an entry is absent or its applicability is unverified', () => {
  const prompts = [
    '企微群反馈：现在没有现有入口，想问怎么查门店销量。',
    '使用人提问时找不到已有查询入口，想先知道从哪里查。',
    '有现有查询入口和操作说明，但尚未核实这个入口能否查门店销量。',
    '已核实有现有入口，尚未试过这个问法。',
    '还没有核实入口，想请人帮忙确认。',
  ];
  for (const prompt of prompts) {
    const draft = localBusinessDraft('feedback', prompt);
    assert.match(draft, /群回复草稿\n\n> 想查哪项指标、哪个范围和时段/u);
    assert.match(draft, /本次建议：先确认查询目标和可用路径/u);
    assert.doesNotMatch(draft, /可以先从.*入口查|本次建议：先用现有入口/u);
  }
});

test('report fit checks coverage, dynamic periods and preferences, unlike an attribution check', () => {
  const monthlyPrompts = [
    '想把每月给片区做的经营月报改成场景入口，重点看同比和降幅排序。',
    '采购同事说，每次做月报都要重新选门店和品类，能不能记住上次的选择？',
    '企微问数导出月报时总要重选门店、品类和月份，缺一个指标。',
    '每个月拉销售数据，店铺和商品分类每次重新勾选，希望记住。',
    '每个星期从企微导出一份经营明细，反复筛选区域和门店，想复用原来的条件。',
  ];
  const attribution = localBusinessDraft('fit', '某些店销量下降要做归因，企微看到缺货就认为断供。');
  for (const prompt of monthlyPrompts) {
    const monthly = localBusinessDraft('fit', prompt);
    assert.match(monthly, /拟评估任务：周期报表/u);
    assert.match(
      monthly,
      /经常用的表及指标，标记缺项[\s\S]+保存常用的门店、品类[\s\S]+月份和比较期按本次任务滚动[\s\S]+最后再看/u,
    );
    assert.match(monthly, /已关闭的一期做基线，再换一期复跑/u);
    assert.match(monthly, /总计与一行明细/u);
  }
  assert.match(attribution, /拆销量、成交价及商品结构/u);
  assert.match(attribution, /缺货信号单独列出/u);
  assert.match(attribution, /有货的门店|正常有货/u);
  assert.match(attribution, /原因须有额外证据/u);
  assert.doesNotMatch(attribution, /个人偏好。组织/u);
  const store = localBusinessDraft('fit', '每周巡店时要重新勾选要回访的门店，希望记住上次的名单。');
  assert.match(store, /拟评估任务：门店执行与异常回查/u);
  assert.doesNotMatch(store, /动态周期/u);
});

test('concept and demo mode supply alternatives, actionable verification and a simulation boundary', () => {
  const concept = localBusinessDraft('concept', '把商品规格变更和打样评审合在一个视图里。');
  assert.match(concept, /样品编号、版本、判定依据/u);
  assert.match(concept, /需要确认的条件放在执行前/u);
  assert.match(concept, /沿用现有入口/u);
  assert.match(concept, /本轮暂缓自动下发处理动作/u);
  assert.match(concept, /一次通过和一次退回/u);

  const demo = localBusinessDraft('demo', '用企微场景卡复用一组门店监控问法，允许改周期。');
  assert.match(demo, /值班人员接班/u);
  assert.match(demo, /场景卡适用的任务、当前参数和可编辑的问法/u);
  assert.match(demo, /场景卡和自由输入各跑一次/u);
  assert.match(demo, /实际接口和权限仅在接通实测后登记/u);
  assert.match(demo, /正常路径验收/u);
  assert.match(demo, /异常路径验收/u);
});

test('brief mode asks for a decision and review mode keeps the claim separate from alleged evidence', () => {
  const brief = localBusinessDraft('brief', '想给领导汇报几家门店的活动执行情况，先做小范围试点。');
  assert.match(brief, /建议先把门店执行与异常回查做成一个可对账的试点/u);
  assert.match(brief, /覆盖量、耗时和收益待取得样本后填写/u);
  assert.match(brief, /请决定是否/u);
  assert.doesNotMatch(brief, /已批准|已同意/u);

  const review = localBusinessDraft('review', '原判断：销量下降都是缺货导致的。\n依据：盘点表里当日出现库存为零。');
  assert.match(review, /记录里的原判断摘录\n\n> 销量下降都是缺货导致的。/u);
  assert.match(review, /记录里标作依据的摘录（待核）\n\n> 盘点表里当日出现库存为零。/u);
  assert.match(review, /缺货记录出现在销量下滑之后/u);
  assert.match(review, /同一批门店和商品、同一日切/u);
  assert.match(localBusinessDraft('review', '证据：\n结论：现在可以试点。'), /支持证据待补/u);
});

test('local suggestions quote text as data and mark a bounded excerpt', () => {
  const draft = localBusinessDraft(
    'review',
    `### 待核问题\r[引用](https://example.invalid)\n${'文'.repeat(250)}🙂后续原文`,
  );
  assert.match(draft, /本次提供的文字（开头摘录，未核实）/u);
  assert.match(draft, /\n> \\#\\#\\# 待核问题\n> \\\[引用\\\]/u);
  assert.doesNotMatch(draft, /后续原文/u);
  assert.equal((draft.match(/^### /gmu) ?? []).length, 3);
  const emojiAtBoundary = localBusinessDraft('fit', `${'文'.repeat(279)}🙂后续原文`);
  assert.match(emojiAtBoundary, /🙂\n\n###/u);
});
