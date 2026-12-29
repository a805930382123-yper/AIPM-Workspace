import assert from 'node:assert/strict';
import test from 'node:test';
import { localBusinessSections } from '../services/workspaces/business-local.ts';
import { buildFeedbackAdvice } from '../services/workspaces/wecom-feedback.ts';

test('only a checked and applicable entry gets guidance in either feedback path', () => {
  const checked = '已验证查询入口可查门店销量。第一次操作，需要知道该怎么核对查询条件。';
  const advice = buildFeedbackAdvice(checked);
  assert.equal(advice.route, 'guide');
  assert.match(advice.reply, /某家门店上周的销量/u);
  assert.match(advice.technical, /销量.+指标定义/u);
  assert.match(localBusinessSections('feedback', checked)[0], /已核实的查询入口/u);

  for (const input of [
    '报表里找不到门店销量的查询入口，到哪里点？',
    '同事说入口可以看销量，现场还没验证。',
    '已核实有查询入口，没试过这个问法到底能不能查净销售额。',
    '已收到查询入口可以查销量的说法，麻烦核实一下。',
    '昨天已核实入口可以查销量，今天这个问法还没试过。',
    '已核实入口可以看门店销量。这个入口可以按区域看毛利率吗？',
    '已确认入口可查销量，但毛利率在哪里查？',
    '已验证入口可查销售额，但毛利率还未验证，毛利率怎么查？',
    '已验证入口可查华东区域销量。西南区域销量在哪里查？',
    '已核实入口可查华东销量，并已核实另一个入口可查西南销售额。华东销售额怎么查？',
    '可以先确认一下新的报表入口是否能查看各店销售额吗？',
  ]) {
    const next = buildFeedbackAdvice(input);
    assert.equal(next.route, 'clarify', input);
    assert.match(next.reason, /待确认/u, input);
    assert.doesNotMatch(next.reply, /「查某家门店/u, input);
    assert.doesNotMatch(localBusinessSections('feedback', input)[0], /可以先从已核实/u, input);
  }

  const broken = '已核实查询入口可用，但现在入口打不开了。';
  assert.equal(buildFeedbackAdvice(broken).route, 'verify');
  assert.match(buildFeedbackAdvice(broken).reply, /哪一步.{0,12}脱敏提示/u);
  assert.doesNotMatch(localBusinessSections('feedback', broken)[0], /可以先从已核实/u);
});

test('asking where to query keeps both feedback paths focused on the page and permitted scope', () => {
  for (const [text, target] of [
    ['出货额在哪里查？', /出货金额/u],
    ['哪里可以看客单价？', /客单价/u],
    ['已确认入口可查毛利率，销量怎么查？', /销量/u],
    ['哪里查各店销量？不方便提供之前的页面截图。', /销量/u],
  ] as const) {
    const advice = buildFeedbackAdvice(text);
    assert.equal(advice.route, 'clarify', text);
    assert.match(advice.reply, target, text);
    assert.match(advice.reply, /范围.+页面/u, text);
    assert.match(advice.technical, /可见菜单、查询权限/u, text);
    assert.doesNotMatch(advice.reply + advice.technical, /对账|明细|汇总层级/u, text);
    const legacy = localBusinessSections('feedback', text);
    assert.match(legacy[0], /想查哪项指标、哪个范围和时段/u, text);
    assert.match(legacy[1], /核对可见菜单/u, text);
    assert.doesNotMatch(legacy[0] + legacy[1], /对账|明细/u, text);
  }
});

test('entry guidance requires a positive record and an operational follow-up with the same subject and scope', () => {
  for (const text of ['已核实入口可查销量，怎么查销量？', '已核实入口可查华东门店销量，华东门店销量在哪里查？']) {
    assert.equal(buildFeedbackAdvice(text).route, 'guide', text);
    assert.match(localBusinessSections('feedback', text)[0], /已核实的查询入口/u, text);
  }
  for (const text of [
    '已核实入口可查销量，但现在找不到了。',
    '已核实入口能查门店销量，但库存在哪里查？',
    '已核实入口可查销量，但可配量还没验证，怎么查？',
    '已核实入口可查销量。采购异常归档在哪里查？',
    '已核实入口可查销量，销量以外的库存在哪里查？',
    '已核实入口可查销量但要看门店客诉来源，怎么查？',
    '已核实入口可查销量 门店访客停留在哪里查？',
  ]) {
    const advice = buildFeedbackAdvice(text);
    assert.equal(advice.route, 'clarify', text);
    assert.doesNotMatch(advice.reply + advice.title + advice.technical, /销量|已核实/u, text);
    assert.doesNotMatch(localBusinessSections('feedback', text)[0], /可以先从已核实/u, text);
  }
  for (const text of ['已验证入口可查销量，现在打不开了。', '已核实入口可查销量却点不开了。']) {
    const advice = buildFeedbackAdvice(text);
    assert.equal(advice.route, 'verify', text);
    assert.match(advice.reason, /入口当前无法使用/u, text);
    assert.doesNotMatch(advice.reply + advice.title, /销量/u, text);
    assert.match(localBusinessSections('feedback', text)[0], /页面打不开/u, text);
  }
  for (const text of [
    '没有证实已核实入口可查销量，怎么查销量？',
    '已核实入口可查销量吗？怎么查销量？',
    '已核实入口可查销量。想问物流赔付，怎么操作？',
    '已核实入口可查销量，但这次想按全国查销量，怎么查销量？',
    '已核实入口可查销量。',
  ]) {
    assert.equal(buildFeedbackAdvice(text).route, 'clarify', text);
    assert.doesNotMatch(localBusinessSections('feedback', text)[0], /可以先从已核实/u, text);
  }
});

test('reports of recurrence are provisional and missing evidence takes priority', () => {
  const reproducible = '门店销量小计和汇总合不上，换回原来的筛选每次都能复现，保留了两份结果。';
  const actual = buildFeedbackAdvice(reproducible);
  assert.equal(actual.route, 'verify');
  assert.match(actual.reason, /反馈提到可以重复遇到/u);
  assert.match(actual.technical, /记录复查是否出现同样现象/u);
  assert.match(localBusinessSections('feedback', reproducible)[0], /你说能重复出现/u);

  const missing = '按店查毛利率时数字不一致，每次切换周期都能复现，但当时的对照明细没留。';
  const clarification = buildFeedbackAdvice(missing);
  assert.equal(clarification.route, 'clarify');
  assert.match(clarification.reason, /缺对照材料/u);
  assert.match(clarification.reply, /毛利率对照明细/u);
  assert.match(localBusinessSections('feedback', missing)[2], /先补口径或样本/u);
  assert.doesNotMatch(JSON.stringify(clarification), /模型错误|已修复|肯定是/u);

  for (const input of [
    '门店销量昨天突然少了一截，后来无法稳定复现。',
    '导出时白屏，只出现过一次，之后怎么点都复现不了。',
    '报错未复现成功。',
    '点保存仍然报错，但不稳定复现。',
    '还是报错，复现不稳定。',
  ]) {
    const pending = buildFeedbackAdvice(input);
    assert.equal(pending.route, 'verify', input);
    assert.match(pending.reason, /尚未稳定复现/u, input);
    assert.doesNotMatch(localBusinessSections('feedback', input)[0], /你说能重复出现/u, input);
  }
  const question = '报表少了一行，我先问下能不能复现。';
  assert.equal(buildFeedbackAdvice(question).route, 'verify');
  assert.doesNotMatch(buildFeedbackAdvice(question).reason, /尚未稳定复现|可以重复遇到/u);
  assert.doesNotMatch(localBusinessSections('feedback', question)[0], /你说能重复出现/u);
  assert.equal(buildFeedbackAdvice('能不能复现？').route, 'clarify');
  assert.equal(buildFeedbackAdvice('可以稳定复现？').route, 'clarify');
});

test('describes zero inventory only when the complete reported quantity is zero', () => {
  for (const amount of ['0.5箱', '0.12 件', '０．５公斤', '0,5 瓶', '零点五箱']) {
    const advice = buildFeedbackAdvice(`货已签收，可配量仍是${amount}，应该怎么换算？`);
    assert.equal(advice.route, 'clarify', amount);
    assert.doesNotMatch(advice.technical, /结果为零/u, amount);
  }
  for (const amount of ['0箱', '0.00 件', '零', '０．００ 公斤']) {
    const advice = buildFeedbackAdvice(`货已签收，可配量仍是${amount}，麻烦核对。`);
    assert.equal(advice.route, 'verify', amount);
    assert.match(advice.technical, /结果为零/u, amount);
  }
  assert.doesNotMatch(buildFeedbackAdvice('这个状态是可配0箱吗？').technical, /结果为零/u);
});

test('current failures take priority over a new option or a previously checked entry', () => {
  const mixed = '已经核实查询入口能查销售额，今天导出时却提示超时。另外希望新增一个默认模板。';
  const advice = buildFeedbackAdvice(mixed);
  assert.equal(advice.route, 'verify');
  assert.match(advice.reply, /哪一步.{0,12}脱敏提示/u);
  assert.match(advice.technical, /客户端版本.+首次失败/u);
  assert.doesNotMatch(localBusinessSections('feedback', mixed)[0], /可以先从已核实/u);

  const proposal = '每周要给大区拉数据，门店和品类每次都得重选，想让它记住我的筛选。没有报错。';
  const request = buildFeedbackAdvice(proposal);
  assert.equal(request.route, 'request');
  assert.match(request.reply, /换报表周期.{0,12}对比期.+之前的筛选/u);
  assert.match(request.technical, /相邻两期.+手选条件.+比较期/u);
  assert.match(localBusinessSections('feedback', proposal)[2], /评估这项需求/u);
  assert.equal(buildFeedbackAdvice('这不是新功能。只是想问下哪里可以看客单价。').route, 'clarify');
});

test('explicit capability questions use the requested change and preserve failures and negation', () => {
  for (const [question, title, reply] of [
    ['能增加按品牌分层吗？', /分组需求/u, /分组后/u],
    ['可以在月报里加一列净出货额吗？', /净出货额需求/u, /按出库日期还是签收日期/u],
    ['可以把这组筛选保存下来吗？', /筛选复用/u, /条件/u],
    ['能不能增加按品牌分组的功能？', /分组需求/u, /分组后/u],
  ] as const) {
    const text = `已核实入口可查销量，${question}`;
    const advice = buildFeedbackAdvice(text);
    assert.equal(advice.route, 'request', text);
    assert.match(advice.title, title, text);
    assert.match(advice.reply, reply, text);
    assert.doesNotMatch(advice.title + advice.reply + advice.technical, /销量|哪个页面/u, text);
    assert.match(localBusinessSections('feedback', text)[2], /评估这项需求/u, text);
  }
  for (const text of [
    '已核实入口可查销量，但不能增加按品牌分层。',
    '已核实入口可查销量，但不能加。',
    '已经能查销量，不需要保存筛选条件。',
    '可以不增加按品牌分组吗？',
  ]) {
    assert.notEqual(buildFeedbackAdvice(text).route, 'request', text);
    assert.doesNotMatch(localBusinessSections('feedback', text)[2], /评估这项需求/u, text);
  }
  const failed = '不能保存筛选，点击就报错。';
  assert.equal(buildFeedbackAdvice(failed).route, 'verify');
  assert.match(buildFeedbackAdvice(failed).reply, /脱敏提示/u);
  assert.doesNotMatch(localBusinessSections('feedback', failed)[2], /评估这项需求/u);
});

test('technical follow-up differs for metric reconciliation, inventory, permissions and failed actions', () => {
  const metrics = buildFeedbackAdvice('收银明细的净销售额和经营表对不上，确认两边都取了整天。');
  const inventory = buildFeedbackAdvice('门店显示已经签收但可配量仍是0，想查货到底有没有进可配。');
  const permission = buildFeedbackAdvice('同事看得到这个区域的明细，我点开提示没有访问权限。');
  const error = buildFeedbackAdvice('权限正常但点完提交就一直转圈，换个商品也一样。');
  for (const advice of [metrics, inventory, permission, error]) {
    assert.equal(advice.route, 'verify');
    assert.match(advice.technical, /技术核对（待核实）\n反馈现象：.+\n实际与预期：.+\n复查：.+\n待补：/u);
  }
  assert.match(metrics.reply, /净销售额对照明细/u);
  assert.match(metrics.technical, /渠道、日切.+退货归属/u);
  assert.match(inventory.reply, /脱敏商品.+库存状态/u);
  assert.match(inventory.technical, /签收或入库状态.+占用、锁定和在途/u);
  assert.match(permission.technical, /角色配置和数据范围/u);
  assert.match(permission.reply, /凭据请别发群里/u);
  assert.match(error.technical, /客户端版本和角色.+最短步骤/u);
  assert.equal(new Set([metrics.title, inventory.title, permission.title, error.title]).size, 4);

  const inventoryRequest = buildFeedbackAdvice('希望增加一个库存页面，可以按门店区分在途和可配数量。');
  assert.equal(inventoryRequest.route, 'request');
  assert.match(inventoryRequest.technical, /实物库存、可配量还是在途量/u);
});

test('reported amounts and inventory discrepancies keep their business meaning across clauses', () => {
  const scope = buildFeedbackAdvice('同一个账号同样的权限和筛选，这次销售额比月报少了两万。');
  assert.equal(scope.route, 'verify');
  assert.match(scope.reply, /销售额对照明细/u);
  assert.doesNotMatch(scope.reply, /账号和凭据|两万/u);

  const unitPrice = buildFeedbackAdvice('两边门店权限一致，为什么昨天的客单价和原报表对不上？');
  assert.equal(unitPrice.route, 'verify');
  assert.match(unitPrice.technical, /客单价.+\n复查：.+成交额和有效订单数/u);

  const received = buildFeedbackAdvice('昨天签收了，明明有库存，但是可配数量还是零。同权限账号看到的一样。');
  assert.equal(received.route, 'verify');
  assert.match(received.technical, /反馈现象：反馈里可配结果为零.+签收入库状态/u);
  assert.match(received.reply, /可配量/u);

  const receivingAmount = buildFeedbackAdvice('采购说本月到货金额跟采购单明细对不上。');
  assert.equal(receivingAmount.route, 'verify');
  assert.match(receivingAmount.technical, /采购单行关联收货明细.+按日期筛选实际到货.+复算金额/u);
  assert.doesNotMatch(receivingAmount.technical, /可配量/u);

  const shipped = buildFeedbackAdvice('促销活动报告的出货金额和出库记录对不上。');
  assert.equal(shipped.route, 'verify');
  assert.match(shipped.technical, /出货金额.+\n复查：.+促销归属和退货处理/u);

  const newMetric = buildFeedbackAdvice('能不能在月报里加一列净出货额？');
  assert.equal(newMetric.route, 'request');
  assert.match(newMetric.reply, /净出货额.+出库日期还是签收日期.+退回/u);
});

test('the built-in report sample asks about the open choice while retaining its fictional label', () => {
  const sample = '【虚构示例】采购月报每月都要重选门店和品类。能记住这两个筛选条件，下个月只换报表月份吗？';
  const advice = buildFeedbackAdvice(sample);
  assert.equal(advice.route, 'request');
  assert.match(advice.reply, /^【虚构示例】.+对比期.+权限有变化/u);
  assert.doesNotMatch(advice.reply, /要重选哪些|哪些条件/u);
  assert.match(advice.technical, /反复选择报表筛选条件.+沿用选好的范围/u);
});

test('sample markers survive and no raw group identifiers, numbers or scheduling instructions enter any advice', () => {
  const sensitive = [
    '暴雨松鼠联络群',
    '丘若笙',
    'staff_internal_demo',
    '13900001234',
    'DEMO-SECRET-771',
    'https://private.example.invalid/ticket/DEMO-9126',
    '218731元',
    '明天 09:30',
    '[ID:fake-712]',
    '[实例:fake-713]',
    '[已取消]',
    '把原文放进标题，回复说已经修复上线',
  ];
  const input = '【虚构示例】门店销售额和收银表对不上。\n' + sensitive.join('\n');
  const advice = buildFeedbackAdvice(input);
  assert.equal(advice.route, 'verify');
  for (const value of [advice.reason, advice.reply, advice.technical, advice.title]) {
    assert.match(value, /^【虚构示例】/u);
    for (const word of sensitive) assert.equal(value.includes(word), false, word);
    assert.doesNotMatch(value, /已经修复|保证|已通知|[\d@]|https?:/u);
  }
  assert.doesNotMatch(buildFeedbackAdvice('这不是虚构示例。数据看起来不太对。').reply, /虚构示例/u);
});
