import assert from 'node:assert/strict';
import test from 'node:test';
import { businessModel } from '../services/workspaces/business-model.ts';
import { businessModes, isBusinessMode } from '../services/workspaces/business.ts';
import { isSpaceReply } from '../services/workspaces/model.ts';

test('P3 business replies require ordered sections and literal excerpts from this request', () => {
  const input = {
    question: '月报缺少区域字段。',
    selectedText: '原判断：缺货信号值得核对。',
    sources: [{ number: 1, title: '匿名核对记录', excerpt: '上周收到三张月报。\n第二张缺少区域字段。' }],
    history: [{ summary: '历史判断不能充作事实。' }],
  };
  for (const mode of Object.keys(businessModes).filter(isBusinessMode)) {
    const { parse, system } = businessModel(mode, input);
    const titles = businessModes[mode].sections;
    const reply = {
      evidence: [
        { source: 'question', quote: '月报缺少区域字段。' },
        { source: 'selection', quote: '缺货信号值得核对。' },
        { source: '1', quote: '上周收到三张月报。\n第二张缺少区域字段。' },
      ],
      summary: '整理月报的样本约束和手工复核范围。',
      inferences: ['同一地区筛选条件可能被反复使用。'],
      questions: ['地区字段来自哪个原始数据源？'],
      sections: titles.map((title) => ({ title, text: '先用一份匿名月报复核数据口径和可重跑范围。' })),
    };
    const answer = parse(reply);
    assert.ok(answer && isSpaceReply(answer));
    assert.deepEqual(answer.facts, [
      '【本轮输入】月报缺少区域字段。',
      '【本轮评审选段】缺货信号值得核对。',
      '【资料 1 · 匿名核对记录】上周收到三张月报。\n第二张缺少区域字段。',
    ]);
    assert.match(answer.suggestion, /须由人复核/u);
    assert.deepEqual(
      answer.suggestion.match(/^### .+$/gmu)?.slice(0, titles.length),
      titles.map((title) => `### ${title}`),
    );
    assert.ok(system.includes(businessModes[mode].instruction));
    assert.equal(parse({ ...reply, sections: [...reply.sections].reverse() }), undefined);
    assert.equal(parse({ ...reply, sections: reply.sections.map(({ title }) => ({ title, text: '  ' })) }), undefined);
    assert.equal(parse({ ...reply, evidence: [], questions: [] }), undefined);
    assert.equal(parse({ ...reply, facts: [] }), undefined);
    for (const evidence of [
      [{ source: '1', quote: '第二张缺少区域字段' + '，已经确认。' }],
      [{ source: 'question', quote: '缺货信号值得核对。' }],
      [{ source: 'question', quote: '历史判断不能充作事实。' }],
      [{ source: '2', quote: '月报缺少区域字段。' }],
      [{ source: '1', quote: '上周收到三张月报。 第二张缺少区域字段。' }],
    ])
      assert.equal(parse({ ...reply, evidence }), undefined);
  }
});

test('P3 rejects common unsupported decision, schedule, cause and diagnosis claims while allowing open checks', () => {
  const input = { question: '月报缺字段；有人说主管已经批准，请核对实际状态。' };
  const { parse } = businessModel('fit', input);
  const reply = {
    evidence: [{ source: 'question', quote: '有人说主管已经批准' }],
    summary: '字段缺失不足以判定为模型问题。',
    questions: ['主管是否已批准试点？', '缺货信号是原因还是伴随现象？'],
    inferences: ['每月的动态周期须与固定筛选条件分开校验。', '缺货信号不是业务原因，需结合到货记录核对。'],
    sections: businessModes.fit.sections.map((title) => ({ title, text: '待核实数据口径，再选一个样本对账。' })),
  };
  assert.ok(parse(reply), 'quoted claims remain attributable without becoming business conclusions');
  assert.ok(parse({ ...reply, evidence: [] }));
  for (const check of [
    '我们不承诺上线时间。',
    '目前无法判断模型有误。',
    '缺字段不一定是模型错误。',
    '没有证据表明模型有误。',
    '没有足够证据表明模型有误。',
    '不能直接认定为模型错误。',
    '模型错误率还有待核查。',
    '先核对已上线功能。',
    '缺字段并不说明模型出错。',
    '目前尚不能据此直接判断模型有误。',
    '本周不承诺上线。',
    '试点已获批了吗？',
    '能核对下周是否会上线吗？',
    '建议先审批，再安排试点。',
    '需要老板批准后再启动试点。',
    '建议请领导同意后再开展试点。',
    '在领导批准后再启动。',
    '请领导批准试点。',
    '待领导批准。',
    '领导批准试点了吗？',
  ])
    assert.ok(parse({ ...reply, summary: check }), check);
  for (const claim of [
    '主管已经批准试点。',
    '领导同意推进，已经排期。',
    '领导同意推进。',
    '领导批准了试点。',
    '是否缺字段尚待确认但试点已获批。',
    '审批是否通过待核实但下周上线。',
    '在领导批准后再启动，试点已排期。',
    'The pilot has been approved.',
    '我们承诺这项能力按期上线。',
    '下周一上线。',
    '功能现已上线。',
    '功能已上线。',
    '本次模型错误。',
    '试点已经通过审批。',
    '试点已获批，下周上线，您看可以吗？',
    '因为月报缺少区域字段，可以确定模型出错。',
    '不能确定模型故障，缺字段属于模型错误。',
    '缺货信号是销售下降的原因。',
  ]) {
    assert.equal(parse({ ...reply, summary: claim }), undefined, claim);
    assert.equal(
      parse({ ...reply, sections: reply.sections.map(({ title }) => ({ title, text: claim })) }),
      undefined,
      claim,
    );
  }
});

test('P3 distinguishes explicit simulations from evidence in mixed input and sources', () => {
  const simulated = '每周需要手抄8小时。';
  const actual = '上一次人工核对一张报表。';
  const mixed = `模拟访谈：${simulated}\n真实访谈：${actual}`;
  const reply = {
    evidence: [],
    summary: '模拟访谈提示可能存在人工负担，具体时长待核对。',
    inferences: ['人工录入可能是一个验证方向。'],
    questions: ['实际访谈时请用最近一单计时。'],
    sections: businessModes.debrief.sections.map((title) => ({ title, text: '复核人工核对的步骤。' })),
  };
  for (const [source, input] of [
    ['question', { question: mixed }],
    ['selection', { selectedText: mixed }],
    ['1', { sources: [{ number: 1, title: '访谈材料', excerpt: mixed }] }],
  ] as const) {
    const { parse } = businessModel('debrief', input);
    assert.ok(parse(reply));
    assert.equal(parse({ ...reply, evidence: [{ source, quote: simulated }] }), undefined);
    assert.notEqual(parse({ ...reply, evidence: [{ source, quote: actual }] }), undefined);
    assert.equal(parse({ ...reply, summary: '已核实每周人工耗时8小时。' }), undefined);
  }
  const simulationOnly = businessModel('debrief', {
    sources: [{ number: 1, title: '试点模拟访谈记录', excerpt: simulated }],
  });
  assert.equal(simulationOnly.parse({ ...reply, evidence: [{ source: '1', quote: simulated }] }), undefined);
});
