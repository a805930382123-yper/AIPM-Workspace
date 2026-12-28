import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discussionGuide } from '../services/workspaces/discussion.ts';

test('P7 advances from a recurring report question to its fixed scope and a small comparison', () => {
  const first = '做采购月报，要直接上长期记忆吗？';
  const second = '门店和品类固定，每月只换月份';
  const initial = discussionGuide(first);
  assert.match(initial.advice, /可改的模板/u);
  assert.equal(initial.next, undefined);

  const fixed = discussionGuide(second, [first]);
  assert.match(fixed.advice, /固定范围.{0,10}模板/u);
  assert.match(fixed.question, /上月.{0,12}当时范围/u);
  assert.equal(fixed.next, undefined);

  for (const text of ['想试一下', '现有月报已经能查，想试一下/跑 Demo']) {
    const demo = discussionGuide(text, [first, second]);
    assert.equal(demo.next, 'demo');
    assert.match(demo.advice, /总计和一行明细/u);
    assert.match(demo.question, /关账月份/u);
  }
  const settled = discussionGuide('账期已确认，按财务结算月算。想用一个小 Demo 试一下。', [
    first,
    `${second}，现有月报能查。`,
  ]);
  assert.equal(settled.next, 'demo');
  assert.match(settled.question, /关账月份/u);
  assert.match(discussionGuide('采购月报每次都要重选门店').question, /保存这组筛选/u);
});

test('P7 offers a concise verification for stock, packaging, attribution and unfamiliar work', () => {
  const examples = [
    ['门店刚收货却报缺货，先查什么？', /签收后.{0,12}可售库存/u, /各是什么时间/u, undefined],
    ['9点签收，11点还报缺货。', /同一门店、同一商品/u, /哪条记录上有变化/u, undefined],
    ['自有品牌包装版本没对上，能直接印刷吗？', /同一版.{0,24}质检/u, /审核的样品或文件版本/u, 'review'],
    ['销量下滑是不是因为缺货？', /谁在前.{0,12}活动结束/u, /同期没有这个异常/u, 'review'],
    ['培训师排班互相冲突，想设计个新方案。', /一例实际任务/u, /最近一次/u, 'concept'],
  ] as const;
  for (const [text, advice, question, next] of examples) {
    const guide = discussionGuide(text);
    assert.match(guide.advice, advice);
    assert.match(guide.question, question);
    assert.equal(guide.next, next);
    assert.equal(guide.question.match(/？/gu)?.length, 1);
    assert.ok(guide.advice.length <= 100);
    assert.ok(!JSON.stringify(guide).includes(text));
  }
});

test('P7 gives a next step for recurring filters in isolated turns without assuming a stock or report workflow', () => {
  for (const text of [
    '采购每月都要重选门店和品类。',
    '先不做自动推送；门店和品类固定，只换月份。',
    '例行核对时反复勾选渠道和范围。',
  ]) {
    const guide = discussionGuide(text);
    assert.match(guide.advice, /保存常用筛选/u);
    assert.match(guide.question, /现有入口能保存这组筛选/u);
    assert.doesNotMatch(JSON.stringify(guide), /报表|库存|可售|在途/u);
    assert.equal(guide.next, undefined);
  }

  const report = discussionGuide('采购每月导出月报时都要重复选择门店和品类。');
  assert.match(report.question, /现有报表能保存这组筛选/u);
  assert.doesNotMatch(JSON.stringify(report), /最想省掉|库存|可售|在途/u);

  for (const text of ['谁负责核对月份？', '小林负责核对月份。', '采购同事要排培训。', '希望试一个小 Demo。']) {
    assert.doesNotMatch(JSON.stringify(discussionGuide(text)), /报表|库存|可售|在途/u);
  }

  const otherTopic = '换个话题，门店固定，只改日期，怎么安排演员排练？';
  const standalone = discussionGuide(otherTopic);
  assert.deepEqual(discussionGuide(otherTopic, ['采购每月导出月报时都要重复选择门店和品类。']), standalone);
  assert.doesNotMatch(JSON.stringify(standalone), /报表|库存|可售|在途/u);
});

test('P7 local continuation respects topic changes and customer or simulation boundaries', () => {
  const report = '月报筛选想用长期记忆，私有编号 S-009173。';
  for (const text of ['那供应商培训怎么排？', '换个话题，门店怎么处理样品包装版本？']) {
    assert.deepEqual(discussionGuide(text, [report]), discussionGuide(text));
  }
  for (const history of [
    ['客户甲问采购月报', '客户乙想把门店固定'],
    ['模拟场景：采购月报怎么做？'],
    [report, '刚开始接手翻译工作，怎么安排校对？'],
  ]) {
    assert.deepEqual(discussionGuide('想试一下', history), discussionGuide('想试一下'));
  }
  assert.doesNotMatch(JSON.stringify(discussionGuide('想试一下', [report])), /S-009173/u);
  assert.match(discussionGuide('模拟场景：门店刚收货却报缺货').advice, /还可能/u);
});
