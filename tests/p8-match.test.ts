import assert from 'node:assert/strict';
import test from 'node:test';
import { rankEvidence } from '../services/workspaces/evidence-match.ts';
import type { EvidenceDoc } from '../services/workspaces/evidence-types.ts';

function doc(id: string, body: string, changes: Partial<EvidenceDoc> = {}): EvidenceDoc {
  return {
    ref: { kind: 'raw', id },
    body,
    title: '备忘',
    label: '原始资料',
    date: '',
    version: '',
    fingerprint: id,
    attached: true,
    roots: [id],
    ...changes,
  };
}

const reportAsk = '常用的门店和品类筛选每个月都要重新勾一遍，能否把这些条件记住？';
const reportQuote = '门店划转后补算历史经营报表，按出表当期的归属清单取数。';
const stockAsk = '批次N671已经点收入库，屏上还显示没有可分配量，要查接口吗？';
const stockRule = '抽样检验合格后才能将数量划入可分配库存。';
const packageAsk = '青柚气泡水包装已评审，最新的第7稿能送印厂了吗？';
const packageChange = '第7版更正了背标配料表，送品控复核后再确认能否送印。';

test('按正文定位 UTF-16 原句，把改变决策的材料放在常用做法前', () => {
  const body = '📌 交接开场\r\n  ' + reportQuote + '\r\n绕开的工程话题。';
  const docs = [
    doc('habits', '每个月跑经营报表，按习惯勾本期门店和品类。'),
    doc('scope', body, { title: '轮值交接', version: '第二次记录' }),
    doc('title-only', '门店本周张贴了新的消防疏散路线。', { title: reportAsk }),
  ];
  const result = rankEvidence([reportAsk], docs);
  assert.equal(result?.guide?.topic, 'report-scope');
  assert.match(result?.guide?.hint ?? '', /历史报表.*门店/u);
  assert.deepEqual(
    result?.hits.map(({ index }) => index),
    [1, 0],
  );
  const first = result.hits[0];
  assert.equal(first.start, body.indexOf(reportQuote));
  assert.equal(body.slice(first.start, first.end), reportQuote);
  assert.deepEqual(rankEvidence(['月报每月改店铺筛选，能让助手复用吗？'], [{ ...docs[1], title: '无描述' }])?.hits, [
    { ...first, index: 0 },
  ]);
});

test('确认历史归属或当前归属后转入清单和合计对账', () => {
  for (const answer of ['采购同事说按那期当时负责的门店。', '按当前负责的门店回算。', '上个月的归属。']) {
    const result = rankEvidence([reportAsk, answer], [doc('scope', reportQuote)]);
    assert.equal(result?.guide?.resolved, true, answer);
    assert.equal(result.guide.hint, '');
    assert.match(result.guide.question, /清单和合计/u);
    assert.equal(result.guide.topic, 'report-scope');
  }
});

test('尚未确认归属或只有疑问时，继续给出可向采购核实的问题', () => {
  for (const answer of ['我还没问过。', '按当时负责的门店？', '是不是按原归属？', '如果按原归属呢？']) {
    const result = rankEvidence([reportAsk, answer], [doc('scope', reportQuote)]);
    assert.equal(result?.guide?.resolved, false, answer);
    assert.match(result.guide.question, /采购同事.*补做/u);
  }
});

test('已说过的调区例外可以手动回查，改问法保持安静', () => {
  const result = rankEvidence(['重算调区前的月报要恢复到原归属和门店名单。', reportAsk], [doc('scope', reportQuote)]);
  assert.equal(result?.guide?.hint, '');
  assert.equal(result?.hits.length, 1);
});

test('缺货问题找到检验门槛，通用流程不宣称该批被抽检', () => {
  const docs = [
    doc('timeline', '批次N671于08:20入库，9点的库存面板可分配为0。'),
    doc('rules', stockRule),
    doc('other-lot', '批次N672已经点收，抽检放行后才计入可分配库存。'),
  ];
  const result = rankEvidence([stockAsk], docs);
  assert.equal(result?.guide?.topic, 'stock-release');
  assert.match(result.guide.hint, /可能.*质检放行/u);
  assert.match(result.guide.question, /是否被抽检.*放行.*入账.*取数/u);
  assert.deepEqual(
    result.hits.map(({ index }) => index),
    [1, 0],
  );
});

test('仅批次收货和可配观测时可手查并提示下一条记录，保持安静', () => {
  const docs = [doc('timeline', '批次N671签收后仍显示可配为0。')];
  const result = rankEvidence([stockAsk], docs);
  assert.equal(result?.guide?.hint, '');
  assert.match(result?.guide?.question ?? '', /入账时间.*取数时间/u);
  assert.equal(result?.hits.length, 1);
  assert.equal(rankEvidence([stockAsk], [doc('received', '批次N671已收讫。')])?.guide?.hint, '');
});

test('质检得到答复以后核对流水时间，不必再问这批是否抽检', () => {
  for (const answer of ['这批免检。', '这是抽检批，十点一刻才放行。']) {
    const result = rankEvidence([stockAsk, answer], [doc('rules', stockRule)]);
    assert.equal(result?.guide?.resolved, true, answer);
    assert.equal(result.guide.hint, '');
    assert.match(result.guide.question, /入账流水.*取数时间/u);
  }
});

test('包装区分部分通过、待核新版和不同版本', () => {
  const docs = [
    doc('review', '同意第六版的正面排版，背标仍待复核。'),
    doc('update', packageChange),
    doc('other-version', '第八版更新背面营养表，需品控复审后才能付印。'),
  ];
  const result = rankEvidence([packageAsk], docs);
  assert.equal(result?.guide?.topic, 'package-approval');
  assert.match(result.guide.hint, /标签改动.*确认/u);
  assert.match(result.guide.question, /通过检查.*哪一版文件.*印厂/u);
  assert.deepEqual(
    result.hits.map(({ index }) => index),
    [1, 0],
  );
  const checked = rankEvidence([packageAsk, '我已经拿到第7版签字的放行单。'], docs);
  assert.equal(checked?.guide?.resolved, true);
  assert.match(checked.guide.question, /版本号.*文件名.*修改时间/u);
  assert.deepEqual(checked.hits[0], result.hits[0]);
});

test('只有包装初审通过时原话有用，主动提示须有更具体依据', () => {
  const result = rankEvidence([packageAsk], [doc('review', '正面视觉已经通过评审。')]);
  assert.equal(result?.guide?.hint, '');
  assert.match(result?.guide?.question ?? '', /通过了哪些内容.*哪一版文件可以送印/u);
});

test('模拟、否定和未证实的材料不会触发主动提示', () => {
  const operation = [
    '## 模拟盘点\n抽样检验合格后才能将数量划入可分配库存。',
    '无须抽检，普通批次签收后即可进入可分配库存。',
    '计划采用抽检合格后才将数量划入可分配库存的机制。',
    '质检放行后才能计入可分配库存？',
  ];
  for (const body of operation) {
    assert.ok(!rankEvidence([stockAsk], [doc('rule', body)])?.guide?.hint, body);
  }
  assert.ok(!rankEvidence([reportAsk], [doc('scope', '没有调区，补算历史报表时仍按原归属筛选门店。')])?.guide?.hint);
  assert.ok(
    !rankEvidence([packageAsk], [doc('update', '第七版没有修改背标，包装正面通过评审，无须再复核。')])?.guide?.hint,
  );
});

test('显式不同商品或批次即使步骤相同也不匹配', () => {
  for (const subject of ['商品：红枣燕麦饮，', '## 商品：红枣燕麦饮\n']) {
    assert.equal(
      rankEvidence(
        ['商品：清柚汽水。这个包装的第7版能不能送印？'],
        [doc('other', subject + '第7版修改背标，送品控复核后再确认是否允许送印。')],
      ),
      undefined,
    );
  }
  assert.equal(rankEvidence([stockAsk], [doc('other-lot', 'N672批次已经入库，可分配量仍然是零。')]), undefined);
  assert.equal(
    rankEvidence(
      ['商品：清柚汽水。这个包装的第7版能不能送印？'],
      [doc('unidentified', packageChange, { attached: false })],
    ),
    undefined,
  );
});

test('客户占位词不构成具体对象，也不卡住已获准手查的原话', () => {
  const ask = '客户：青滩商贸。' + reportAsk;
  const body = '客户：待确认\n' + reportQuote;
  const result = rankEvidence([ask], [doc('linked', body)]);
  assert.equal(result?.hits.length, 1);
  assert.equal(body.slice(result.hits[0].start, result.hits[0].end), reportQuote);
  assert.equal(rankEvidence([ask], [doc('different', '客户：南浦商超\n' + reportQuote)]), undefined);
});

test('同源原文、转述、副本以及重叠来源最多显示一份', () => {
  const docs = [
    doc('derived', '片区调整后补跑历史月报，门店清单要按调整前归属拉取。', {
      ref: { id: 'derived', kind: 'wiki' },
      roots: ['scope', 'reviewed'],
    }),
    doc('scope', reportQuote, { attached: false }),
    doc('z-copy', reportQuote, { attached: false }),
    doc('other', '每月做采购月报都要重新选门店和品类。', { attached: false }),
    doc('older', '划转门店后重跑历史月报，沿用划转前的门店名单。', { attached: false, roots: ['scope'] }),
    doc('notes', '每月需要重新筛选经营报表里的门店和品类。', { roots: ['other'] }),
  ];
  const result = rankEvidence([reportAsk], docs);
  assert.equal(result?.hits.length, 2);
  assert.ok([1, 4].includes(result.hits[0].index));
  assert.equal(result.hits[1].index, 5);
  assert.equal(rankEvidence([reportAsk], [docs[0], docs[1]])?.hits[0].index, 1);
});

test('换题优先用新一轮，行业词和标题相似不能凭空给出线索', () => {
  assert.equal(rankEvidence([reportAsk, '现在要给上周车票申请报销。'], [doc('scope', reportQuote)]), undefined);
  assert.equal(
    rankEvidence([reportAsk], [doc('confusing', '门店完成更换照明灯和货架。', { title: '月报筛选和门店管理' })]),
    undefined,
  );
  assert.equal(rankEvidence([reportAsk], [doc('notes', '采购本月开会，产品组跟踪业务。')]), undefined);
});

test('域外业务可按正文手查，完全无命中则无建议', () => {
  const line = '财务说发票抬头填错要先发起红冲，再让商家重开。';
  const docs = [doc('accounting', '会议同步。' + line), doc('tax', '增值税发票纸质存档。')];
  const result = rankEvidence(['日常报销时发票的抬头填错了，可以重开吗？'], docs);
  assert.equal(result?.guide, undefined);
  assert.deepEqual(result?.hits, [{ index: 0, start: 5, end: 5 + line.length }]);
});

test('同段后句沿用前文的批次或商品，独立的流程规则仍可用', () => {
  const ask = 'A17 批次已经收到货，报表却还说缺货，怎么回事？';
  const rule = '还在等质检放行，放行后才会计入可配数量。';
  for (const separator of ['，', '。', '。\n']) {
    assert.equal(rankEvidence([ask], [doc('another', 'B18 已收货' + separator + rule)]), undefined);
  }
  const productAsk = '商品：南湾绿茶。今天收到了货，但是一直没有可配量。';
  assert.equal(rankEvidence([productAsk], [doc('another', '商品为红豆豆乳。\n' + rule)]), undefined);
  const same = rankEvidence([ask], [doc('same', 'A17 已收货。\n' + rule)]);
  assert.ok(same?.guide?.hint);
  for (const body of [
    'B18 已收货。\n\n抽样检验合格后才能将数量划入可分配库存。',
    'B18 已收货。凡需要抽检的批次，放行后才计入可配库存。',
    'B18 已收货。\n如果被抽检，放行后才计入可配库存。',
  ]) {
    assert.match(rankEvidence([ask], [doc('rules', body)])?.guide?.hint ?? '', /可能.*质检放行/u);
  }
});

test('条件、转述提问和多句猜测不构成已经发生的新线索', () => {
  const cases = [
    ['A17 已收到货，缺货状态还在。', '如果 A17 今天送到，就要等质检放行才会计入可配库存。'],
    [reportAsk, '我猜是换了区域，补跑上月报表时，门店要换回去。'],
    [reportAsk, '有人问补做历史月报是否要换回调区前的门店，尚未确认。'],
    [reportAsk, '有人问了一句。补算调区前的历史报表，要用原门店清单。还没有核实。'],
    [packageAsk, '拟修改包装背面标签，新版还需复核。这只是个人猜测。'],
    [packageAsk, '第7稿给背标增补了标识，已送品控复核。\n以上仍只是推测。'],
  ];
  for (const [ask, body] of cases) {
    const result = rankEvidence([ask], [doc('statement', body)]);
    assert.ok(!result?.guide?.hint, body);
    if (result?.guide) assert.equal(result.guide.resolved, false, body);
  }
  const factual = rankEvidence([reportAsk], [doc('mixed', '我猜有几家店改了负责人。\n\n' + reportQuote)]);
  assert.match(factual?.guide?.hint ?? '', /历史报表.*门店/u);
});

test('猜的历史范围仍应核实，已排除质检时保留对账动作', () => {
  const answer = '我猜应该按当时负责的门店，但没有找采购核实。';
  const guessed = rankEvidence([reportAsk, answer], [doc('scope', reportQuote)]);
  assert.equal(guessed?.guide?.resolved, false);
  assert.match(guessed.guide.question, /采购同事.*还是现在/u);
  const noQualityDelay = rankEvidence([stockAsk, '同事说缺货和可配，但跟质检没有关系。'], [doc('rules', stockRule)]);
  assert.equal(noQualityDelay?.guide?.resolved, true);
  assert.equal(noQualityDelay.guide.hint, '');
  assert.match(noQualityDelay.guide.question, /入账流水.*取数时间/u);
});

test('跨过其他工作后未指明对象的简短回答不能继承之前的问题', () => {
  const docs = [doc('scope', reportQuote)];
  assert.equal(rankEvidence([reportAsk, '现在要给上周车票申请报销。', '我还没问过。'], docs), undefined);
  assert.equal(rankEvidence([reportAsk, '先开新话题，我还没问财务。'], docs), undefined);
  assert.equal(rankEvidence([reportAsk, '报销凭证我也还没查到。'], docs), undefined);
  assert.equal(rankEvidence([reportAsk, '我还没查到报销凭证。'], docs), undefined);
  const result = rankEvidence(['调区后补跑月报按当时的门店清单。', '报销凭证我也还没查到。', reportAsk], docs);
  assert.match(result?.guide?.hint ?? '', /历史报表.*门店/u);
});

test('经营汇总和补做旧报表的自然表达能命中同一原话', () => {
  const body = '片区调整后补跑历史月报，门店清单要按调整前归属拉取。';
  for (const ask of ['每月做经营汇总都得重新勾门店，能保存常用筛选吗？', '今天要补做上月报表，有什么要留意？']) {
    const result = rankEvidence([ask], [doc('scope', body)]);
    assert.equal(result?.guide?.topic, 'report-scope');
    assert.match(result.guide.hint, /历史报表.*门店/u);
    assert.equal(body.slice(result.hits[0].start, result.hits[0].end), body);
  }
});

test('继续讨论时未问过就具体核对一家旧门店，确认后仍用同一依据对账', () => {
  const sources = [doc('scope', '片区调整后补做上月报表，门店按区域变更前的归属取数。')];
  const first = rankEvidence(['每月经营汇总都重新勾门店，常用筛选能保存吗？'], sources);
  const unanswered = rankEvidence(['每月经营汇总都重新勾门店，常用筛选能保存吗？', '我还没问过。'], sources);
  assert.equal(first?.guide?.topic, 'report-scope');
  assert.equal(unanswered?.guide?.topic, first.guide.topic);
  assert.deepEqual(unanswered.hits[0], first.hits[0]);
  assert.equal(unanswered.guide.resolved, false);
  assert.match(unanswered.guide.question, /一家.{0,4}调走的店.*补做.*还算在.*名下/u);
  const answered = rankEvidence(['每月经营汇总都重新勾门店，常用筛选能保存吗？', '采购按调整前归属来算。'], sources);
  assert.equal(answered?.guide?.resolved, true);
  assert.equal(answered.guide.hint, '');
  assert.deepEqual(answered.hits[0], first.hits[0]);
  assert.match(answered.guide.question, /清单和合计/u);
});

test('猜测、传闻及明确否定不会成为三类业务的新线索', () => {
  const cases = [
    [reportAsk, '或许调区后补跑历史月报，门店应该换回以前的清单。'],
    [reportAsk, '调区后补跑历史月报，并不是要用当时的门店清单。'],
    [reportAsk, '听说区域调整后补做上月报表要按旧的门店清单，群里还没人核对。'],
    [stockAsk, '可能是抽检放行后才能计入可配库存。'],
    [stockAsk, '并不是质检放行后才计入可配库存。'],
    [stockAsk, '抽样检验合格后才能计入可配库存。这个说法并不成立。'],
    [packageAsk, '或许第7版修改背标配料表，送品控复核后再确认能否送印。'],
    [packageAsk, '并不是第7版更正了背标配料表后再送品控复核。'],
  ];
  for (const [ask, body] of cases) {
    const result = rankEvidence([ask], [doc('unreliable', body)]);
    assert.ok(!result?.guide?.hint, body);
  }
  assert.match(
    rankEvidence([stockAsk], [doc('rule', '并不是签收就可配，只有质检放行后才计入可配库存。')])?.guide?.hint ?? '',
    /可能.*质检放行/u,
  );
  assert.match(
    rankEvidence([stockAsk], [doc('rule', '仓库流程规定只有抽检合格后才会计入可配库存。')])?.guide?.hint ?? '',
    /可能.*质检放行/u,
  );
});

test('历史范围前后的否定不作已确认，肯定采用原归属的对照仍有提示', () => {
  const ask = '每月做经营汇总都得重新勾门店，能保存常用筛选吗？';
  const prefix = '片区调整后补跑历史月报，';
  for (const text of [
    '不按调整前归属拉取门店清单',
    '不使用调整前归属拉取门店清单',
    '不以调整前归属作为门店清单',
    '不需要使用历史归属拉取门店清单',
    '不再沿用历史归属的门店清单',
    '不应使用调整前归属拉取门店清单',
    '不能直接套用调整前归属的门店清单',
    '不可使用调整前归属拉取门店清单',
    '不允许按调整前归属拉取门店清单',
    '没有按调整前归属拉取门店清单',
    '没有用调整前的门店清单',
    '无需按调整前归属拉取门店清单',
    '禁止按调整前归属拉取门店清单',
    '别按调整前归属拉取门店清单',
    '原归属的门店清单不再使用',
    '调整前的门店清单不再使用',
    '按调整前归属拉取门店清单的做法不再采用',
    '可能按调整前归属拉取门店清单',
    '希望以后能按调整前归属拉取门店清单',
  ]) {
    const result = rankEvidence([ask], [doc('record', prefix + text + '。')]);
    assert.ok(!result?.guide?.hint, text);
    const answer = rankEvidence([ask, text + '。'], [doc('scope', reportQuote)]);
    assert.ok(!answer?.guide?.resolved, text);
  }
  for (const text of [
    '按调整前归属拉取门店清单',
    '不是按现在的门店，而是按原归属取门店清单',
    '不是按现在的门店而是按原归属取门店清单',
  ]) {
    assert.match(rankEvidence([ask], [doc('scope', prefix + text + '。')])?.guide?.hint ?? '', /历史报表.*门店/u);
  }
});
