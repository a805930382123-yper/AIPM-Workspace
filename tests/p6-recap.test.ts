import assert from 'node:assert/strict';
import test from 'node:test';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { memoryCustomerClues } from '../services/memory/customer.ts';
import { buildModelRecap, buildRecap, recapTurns } from '../services/workspaces/recap.ts';
import {
  emptyQuestionText,
  spaceLimits,
  type SpaceMessage,
  type SpaceReply,
  type SpaceView,
} from '../services/workspaces/types.ts';

const at = '2026-12-28T01:00:00.000Z';
const source = { kind: 'raw', id: 'synthetic-stock-sheet' } as const;
type Assistant = Extract<SpaceMessage, { role: 'assistant' }>;
type Note = Extract<SpaceMessage, { role: 'user' }>;

function note(id: string, text: string, localMode?: Note['localMode']): Note {
  return { id, role: 'user', at, text, ...(localMode ? { localMode } : {}) };
}

function answer(id: string, content: Partial<SpaceReply> = {}, options: Partial<Assistant> = {}): Assistant {
  return {
    id,
    role: 'assistant',
    at,
    mode: 'discuss',
    model: { endpoint: 'primary', tier: 'light', label: '回环测试', model: '合成回复' },
    refs: [],
    draftRevision: 'draft-1',
    answer: {
      facts: [],
      summary: '按月核对当前工作范围。',
      inferences: [],
      questions: [],
      suggestion: '先找一条可回查明细。',
      ...content,
    },
    ...options,
  };
}

function view(messages: SpaceMessage[], body = '', questions = ''): SpaceView {
  return {
    id: 'space-1',
    title: '本机测试空间',
    revision: 'view-1',
    updatedAt: at,
    messages,
    sources: [{ ref: source, sendable: true, title: '未选来源标题', excerpt: '未选来源中的整条敏感材料' }],
    draft: { body, questions, cursor: 0, revision: 'draft-1' },
    calls: 0,
    limit: null,
  };
}

test('purchase reporting combines saved notes and structured answers without reopening an answered consultation', () => {
  const alreadyAsked = '1. 补跑历史月时如何选比较期?';
  const space = view(
    [
      note('report', '目标：采购月报要复用门店、供应商与品类筛选。月份和比较期随本轮任务变化。', 'fit'),
      note('scope', '如果先在一个采购岗位试用，要区分哪些固定条件和变化条件？\n待确认：由谁负责权限复查？'),
      answer('scope-answer', {
        summary: '试用一个采购岗位，区分固定筛选、动态账期和个人偏好。',
        inferences: ['常用供应商筛选可能可复用。'],
        questions: ['补跑历史月时如何选比较期？', '缺失的指标能否从关账月的一行明细核对？'],
        suggestion: '若先试用，如何选择固定条件？\n先找最近两期关账月的一张表。',
      }),
      note('handoff', '下一步：请财务提供一行可核对的关账明细。'),
      note('excluded', '被排除的会议原文。'),
    ],
    '## 人工刷新后的汇报\n\n手写内容禁止覆盖。',
    alreadyAsked,
  );

  const result = buildRecap(space, ['handoff', 'scope', 'report']);
  assert.deepEqual(result.turnIds, ['report', 'scope', 'handoff']);
  assert.match(result.body, /讨论小结[\s\S]*目前了解到的情况[\s\S]*采购月报要复用门店/u);
  assert.match(result.body, /你打算做的事[\s\S]*请财务提供一行/u);
  assert.match(result.body, /可能的解释[\s\S]*常用供应商筛选可能可复用/u);
  assert.match(result.body, /本机建议[\s\S]*最近两期报表[\s\S]*可改的模板[\s\S]*补跑旧报表/u);
  assert.match(result.questions, /由谁负责权限复查/u);
  assert.match(result.questions, /缺失的指标能否/u);
  assert.doesNotMatch(result.questions, /区分哪些固定条件|若先试用|补跑历史月/u);
  assert.doesNotMatch(result.body + result.material, /被排除的会议原文|人工刷新后的汇报|手写内容禁止覆盖|未选来源/u);
  assert.match(result.material, /如果先在一个采购岗位试用/u);
  assert.equal(space.draft.questions, alreadyAsked);
});

test('an inconclusive answer keeps the original question independently of new follow-ups', () => {
  const prompt = '哪个团队负责审批？';
  const approvals = (summary: string, questions: string[] = []) =>
    buildRecap(view([note('approval', prompt), answer('reply', { summary, questions, suggestion: '先收集资料。' })]), [
      'approval',
    ]).questions;

  assert.match(approvals('需要进一步核实。'), /哪个团队负责审批/u);
  assert.match(approvals('根据现有资料，无法判断。', ['待确认：需要进一步核实。']), /哪个团队负责审批/u);
  assert.match(approvals('暂不清楚。'), /哪个团队负责审批/u);
  assert.match(approvals('目前没有足够信息判断负责人。'), /哪个团队负责审批/u);
  const staggered = approvals('需要进一步核实。', ['预计何时上线？']);
  assert.match(staggered, /哪个团队负责审批[\s\S]*预计何时上线/u);
  assert.equal(approvals('采购组负责审批。审批时长暂不清楚。'), '');
  const concrete = approvals('无法判断。', ['本周谁能提供最新的审批权限表？']);
  assert.match(concrete, /哪个团队负责审批[\s\S]*谁能提供最新的审批权限表/u);
  assert.match(approvals('采购团队负责审批资料归档。'), /哪个团队负责审批/u);
  assert.match(approvals('建议采购团队负责审批。'), /哪个团队负责审批/u);
});

test('partially answered turns keep only unresolved questions regardless of reply order', () => {
  for (const summary of [
    '采购团队负责审批。时长仍待核实。',
    '时长仍待核实。采购团队负责审批。',
    '采购团队负责审批，但时长仍待核实。',
  ]) {
    const space = view([
      note('approval-timing', '哪个团队负责审批？审批需要几天？'),
      answer('approval-info', { summary, questions: ['审批需要几天?', '审批需要几天？'] }),
    ]);
    const questions = buildRecap(space, ['approval-timing']).questions;
    assert.doesNotMatch(questions, /哪个团队负责审批/u);
    assert.equal(questions, '- 审批需要几天？');
  }

  const confirmed = view([
    note('approval-timing', '哪个团队负责审批?审批需要几天?'),
    answer('approval-info', { summary: '审批由采购团队负责。审批需要三天。' }),
  ]);
  assert.equal(buildRecap(confirmed, ['approval-timing']).questions, '');

  const handoff = view([
    note('reception', '现场接待由哪位同事负责？'),
    answer('staffing', { summary: '行政值班同事负责现场接待。' }),
  ]);
  assert.equal(buildRecap(handoff, ['reception']).questions, '');
});

test('a substantive explanation or status answer stays in the recap without reopening the original question', () => {
  for (const [prompt, summary] of [
    ['什么是库存周转率？', '库存周转率是一定时期内销售成本与平均库存的比率。'],
    ['为什么上月缺货？', '上月缺货是因为供应商延迟发货。'],
    ['是否已经完成盘点？', '盘点已于周五完成。'],
    ['是否已经完成盘点？', '盘点尚未完成。'],
    ['是否已经完成盘点？', '盘点未完成。'],
    ['展览的开放时间是什么？', '展览的开放时间为上午九点到下午六点。'],
  ]) {
    const result = buildRecap(view([note('prompt', prompt), answer('reply', { summary })]), ['prompt']);
    assert.equal(result.questions, '', `${prompt} ${summary}`);
    assert.ok(result.body.includes(summary));
  }
});

test('unrelated, uncertain, echoed and simulated passages do not answer an ordinary question', () => {
  for (const [prompt, summary, suggestion] of [
    ['是否已经完成盘点？', '无法确认盘点是否完成。', '建议安排明天完成盘点。'],
    ['是否已经完成盘点？', '目前未接到回复。', '建议盘点安排在周五完成。'],
    ['什么是库存周转率？', '库存周转率很重要。', '请关注。'],
    ['什么是库存周转率？', '什么是库存周转率？', '先查资料。'],
    ['什么是库存周转率？', '会议室已经换到三楼，下午两点发邀请。', '先发日程。'],
    ['为什么上月缺货？', '下面是虚构案例。上月缺货是因为供应商延迟发货。实际记录：只收到询价。', '先收集资料。'],
    ['为什么上月缺货？', '可能因为供应商延迟发货，现有信息不足。', '先收集资料。'],
    [
      '采购希望助手能记住上次的选择，第一步怎么做？',
      '采购部门更换办公地点。网站主题颜色可以自由选择。',
      '拿两个月的人工报表核对金额。',
    ],
  ]) {
    const result = buildRecap(view([note('prompt', prompt), answer('reply', { summary, suggestion })]), ['prompt']);
    assert.equal(result.questions, `- ${prompt}`, `${prompt} ${summary}`);
  }
});

test('a purchase reporting consultation keeps actionable validation and only the new open period question', () => {
  const result = buildRecap(
    view([
      note('plan', '采购希望助手能记住上次的选择，第一步怎么做？'),
      answer('steps', {
        summary: '重复操作集中在选门店和品类。先验证现有月报能不能直接覆盖采购口径。',
        suggestion: '把门店和品类存成常用条件，打开时重新计算上个完整月。拿两个月的人工月报比对金额和操作耗时。',
        questions: ['上月按自然月还是财务结算月计算？'],
      }),
    ]),
    ['plan'],
  );
  assert.equal(result.questions, '- 上月按自然月还是财务结算月计算？');
  assert.match(result.body, /建议怎么做[\s\S]*存成常用条件[\s\S]*两个月的人工月报比对金额和操作耗时/u);
});

test('natural-language simulation stays in scope until an explicit return to actual records', () => {
  const simulated = '供应商已经承诺当天送达。';
  const space = view([
    note(
      'exercise',
      `以下内容仅供模拟，不代表真实情况。${simulated}模拟订单需要催货吗？接下来是实际记录。剧团实际只确认周五排练。`,
      'fit',
    ),
    note('model-placeholder', '模型提炼占位'),
    answer('model-output', { summary: simulated }, { recapIds: ['exercise'], mode: 'organize' }),
  ]);
  const local = buildRecap(space, ['exercise']);
  assert.match(local.body, /目前了解到的情况\n\n- 剧团实际只确认周五排练。/u);
  assert.match(local.body, /限制和修正[\s\S]*仅供模拟[\s\S]*模拟内容 · 供应商已经承诺当天送达/u);
  assert.doesNotMatch(local.body, /拟评估任务：订货与到货交接/u);
  assert.equal(local.questions, '');
  const [round] = JSON.parse(local.material);
  assert.deepEqual(round.simulatedPassages, ['以下内容仅供模拟，不代表真实情况。', simulated, '模拟订单需要催货吗？']);
  const model = buildModelRecap(space, 'model-output');
  assert.match(model.body, /所选讨论含模拟材料/u);
  assert.match(model.body, /限制和修正[\s\S]*模拟内容 · 供应商已经承诺当天送达/u);
  assert.doesNotMatch(model.body, /### 目前的情况（请核对）/u);
});

test('a fictional example stays separate from actual sourcing and an ordinary simulator reference', () => {
  const fictional = '供应商已经承诺当天送达。';
  const space = view([
    note('example', `下面是虚构案例。${fictional}实际记录：只收到询价。`, 'fit'),
    note('tool', '需要优化模拟器。库存本月下降。'),
    note('internal', '模型草稿占位'),
    answer('result', { summary: fictional }, { recapIds: ['example', 'tool'], mode: 'organize' }),
  ]);
  const local = buildRecap(space, ['example', 'tool']);
  assert.match(local.body, /目前了解到的情况\n\n- 实际记录：只收到询价。\n- 需要优化模拟器。\n- 库存本月下降。/u);
  assert.match(local.body, /限制和修正[\s\S]*模拟内容 · 供应商已经承诺当天送达/u);
  const [exercise, regular] = JSON.parse(local.material);
  assert.deepEqual(exercise.simulatedPassages, ['下面是虚构案例。', fictional]);
  assert.ok(exercise.localTool.length);
  assert.doesNotMatch(JSON.stringify(exercise.localTool), /订货与到货交接|承诺当天送达/u);
  assert.equal(regular.simulatedPassages, undefined);
  const model = buildModelRecap(space, 'result');
  assert.match(model.body, /限制和修正[\s\S]*模拟内容 · 供应商已经承诺当天送达/u);
  assert.doesNotMatch(model.body, /### 目前的情况（请核对）/u);
});

test('a fictional business case and its explicitly marked follow-up stay out of actual records', () => {
  const firstFact = '采购员每月给同一批门店做品类月报。';
  const secondFact = '门店归属在月初可能调整。';
  const first = `虚构采购案例。${firstFact}现有报表能查到需要的数，但每次都要重选门店、品类和月份。有人建议让助手长期记住偏好。第一版先解决什么？请用短句说明理由，再问我一个最影响设计的问题。`;
  const second = `补充这个虚构案例。${secondFact}采购补跑历史月报必须按当月归属，未关账月份只能看预览。请把刚才的方案改成三步能演示的流程，给一个能查出选错门店或月份的验收例子。`;
  const actual = '实际记录：培训资料已归档。';
  const regular = '模拟器已完成校准。虚构采购案例入选年度培训案例。今天开会。虚构案例已经加入培训讲义。';
  const turnIds = ['first', 'follow-up', 'regular'];
  const space = view([
    note('first', first),
    note('follow-up', second + actual),
    note('regular', regular),
    note('model-input', '模型草稿占位'),
    answer('model-result', { summary: firstFact + secondFact }, { recapIds: turnIds, mode: 'organize' }),
  ]);
  const local = buildRecap(space, turnIds);
  assert.match(
    local.body,
    /目前了解到的情况\n\n- 实际记录：培训资料已归档。\n- 模拟器已完成校准。\n- 虚构采购案例入选年度培训案例。\n- 今天开会。\n- 虚构案例已经加入培训讲义。\n\n###/u,
  );
  assert.match(local.body, /限制和修正[\s\S]*虚构采购案例[\s\S]*模拟内容 · 采购员每月[\s\S]*模拟内容 · 门店归属/u);
  assert.equal(local.questions, '');
  const [initial, followUp, ordinary] = JSON.parse(local.material);
  assert.equal(initial.userText, first);
  assert.equal(followUp.userText, second + actual);
  assert.equal(initial.simulatedPassages.join(''), first);
  assert.equal(followUp.simulatedPassages.join(''), second);
  assert.equal(ordinary.userText, regular);
  assert.equal(ordinary.simulatedPassages, undefined);

  const model = buildModelRecap(space, 'model-result');
  assert.match(model.body, /所选讨论含模拟材料/u);
  assert.match(model.body, /限制和修正[\s\S]*模拟内容 · 采购员每月[\s\S]*模拟内容 · 门店归属/u);
  assert.doesNotMatch(model.body, /### 目前的情况（请核对）/u);
});

test('customer fields preserve the original identity in writable Markdown without interpreting other syntax', () => {
  for (const customer of ['ACME-01', '海洋(华东)', 'C_02', '甲', 'Team _East_']) {
    const original = `客户：${customer}。复核月报。\n<em>原文字面</em> ![参考](https://example.invalid/source)`;
    const space = view([note('customer', original)]);
    const recap = buildRecap(space, ['customer']);
    assert.ok(recap.body.includes(`客户：${customer}。`));
    assert.deepEqual(memoryCustomerClues(recap.body), memoryCustomerClues(original));
    assert.doesNotMatch(JSON.stringify(fromMarkdown(recap.body)), /"type":"(?:emphasis|html|image|link)"/u);
    const reopened = buildRecap({ ...space, draft: { ...space.draft, body: recap.body } }, ['customer']);
    assert.equal(reopened.body, '');
  }
  const ambiguous = '客户：甲、乙。复核月报。';
  const recap = buildRecap(view([note('customers', ambiguous)]), ['customers']);
  assert.equal(memoryCustomerClues(recap.body).uncertain, true);
});

test('stock recap keeps the latest correction, a simulated block, and a verifiable source excerpt apart', () => {
  const space = view([
    note(
      'stock',
      '目标：分析销量下降的归因，查门店缺货。没有证据证明缺货是根因。\n模拟记录：\n供应商已承诺当天送达。\n实际记录：库存快照可能昨天才上报。',
      'fit',
    ),
    note('correction', '更正：把零库存改为库存状态未知。库存快照时点还没确认。'),
    note('follow-up', '是否还有缺货持续时间和实际收货明细？'),
    note('basis-prompt', emptyQuestionText),
    answer(
      'basis-reply',
      {
        facts: ['【资料 1 · 盘点样本】4 月 1 日仅一店上报', '【资料 2】没有选的材料', '供应商已经履约'],
        summary: '库存快照缺项仍要复核。',
        questions: ['可售量和日切口径是否一致？'],
      },
      { mode: 'fit', refs: [source] },
    ),
  ]);
  const recap = buildRecap(
    space,
    recapTurns(space).map(({ id }) => id),
  );
  assert.match(
    recap.body,
    /限制和修正[\s\S]*没有证据证明缺货是根因[\s\S]*模拟内容 · 供应商已承诺当天送达[\s\S]*更正：把零库存改为库存状态未知/u,
  );
  assert.match(recap.body, /资料摘录[\s\S]*【资料 1 · 盘点样本】4 月 1 日仅一店上报/u);
  assert.match(recap.body, /同店同品的可比时段[\s\S]*异常与销量变化谁在前/u);
  assert.match(recap.questions, /缺货持续时间和实际收货明细[\s\S]*可售量和日切口径/u);
  assert.doesNotMatch(recap.body + recap.material, /没有选的材料|供应商已经履约|本轮未补充问题/u);
});

test('non-example work retains literal Markdown, distinct product specifications and undecided questions', () => {
  const space = view([
    note(
      'show',
      '目标：给剧团排练做换班交接。\n记录道具编码 A 01。\n记录道具编码 A01。\n备品规格 3.5%。\n![参考](https://example.invalid/supply)\n<em>保留尖括号</em>\n```txt\nwhat if X?\n```',
    ),
    note('question', '明天谁能带上 `A 01`？\n明天谁能带上 A01？\n明天谁能带上 `A 01`?'),
  ]);
  const recap = buildRecap(space, ['show', 'question']);
  const ast = JSON.stringify(fromMarkdown(recap.body));
  assert.match(ast, /"type":"text","value":"!\[参考\]\(https:\/\/example.invalid\/supply\)"/u);
  assert.match(ast, /<em>保留尖括号<\/em>/u);
  assert.match(ast, /3\.5%/u);
  assert.doesNotMatch(ast, /"type":"(?:image|html|code)"/u);
  assert.doesNotMatch(recap.body + recap.questions, /采购|库存|报表/u);
  assert.match(recap.body, /记录道具编码 A 01[\s\S]*记录道具编码 A01/u);
  assert.equal(recap.questions.split('\n').length, 2);
  assert.doesNotMatch(recap.questions, /what if X/u);
});

test('only pending turns can be included, with unavailable or duplicate IDs rejected as one selection', () => {
  const space = view([
    note('standalone', '请登记决定。'),
    note('paired', '为何推迟？'),
    answer('paired-answer'),
    note('review', '旧稿审查'),
    answer('review-answer', {}, { mode: 'review' }),
    note('rewrite', '改写旧稿'),
    answer('rewrite-answer', {}, { mode: 'rewrite' }),
    note('adopted', '已采纳的答复'),
    answer('adopted-answer', {}, { adopted: true }),
    note('processed', '此前已整理'),
    note('internal', '正式模型提炼的本机占位'),
    answer('model-recap', {}, { recapIds: ['paired'] }),
  ]);
  space.recappedTurnIds = ['processed'];
  assert.deepEqual(recapTurns(space), [
    { id: 'standalone', at, text: '请登记决定。' },
    { id: 'paired', at, text: '为何推迟？', replyId: 'paired-answer' },
  ]);
  for (const ids of [['standalone', 'processed'], ['standalone', 'standalone'], []]) {
    const recap = buildRecap(space, ids);
    assert.equal(recap.body + recap.questions + recap.material, '');
    assert.ok(recap.warning);
  }
  assert.deepEqual(recapTurns({ ...space, blocked: true }), []);
});

test('questions-only notes can be added, a reopened draft suppresses duplicates, acknowledgements add nothing', () => {
  const space = view([note('q', '问题：同一班谁交接？'), note('empty', '好的。谢谢！')], '手改的内容');
  const recap = buildRecap(space, ['q', 'empty']);
  assert.equal(recap.body, '');
  assert.match(recap.questions, /同一班谁交接/u);
  assert.match(recap.warning ?? '', /只有新增待确认问题/u);
  assert.doesNotMatch(recap.material, /好的|谢谢|手改的内容/u);
  const repeat = buildRecap({ ...space, draft: { ...space.draft, questions: '- [x] **同一班谁交接?**' } }, [
    'q',
    'empty',
  ]);
  assert.equal(repeat.body + repeat.questions + repeat.material, '');
  assert.match(repeat.warning ?? '', /没有可新增/u);
});

test('model draft uses its own structured result instead of relisting the old discussion', () => {
  const fact = '只示范 4 月 1 日的库存';
  const space = view([
    note('old-statement', '一条旧的本人陈述。'),
    answer(
      'older-result',
      { facts: [`【资料 1】${fact}`], questions: ['老问题还要确认？'] },
      { mode: 'fit', refs: [source] },
    ),
    note('old-question', '旧问是否还处于评估？'),
    note('internal', '模型提炼占位'),
    answer(
      'generated',
      {
        summary: '试点仅查看本期库存快照。报价范围保持未决。',
        facts: [fact, '杜撰的新证据'],
        inferences: ['样本可能受周末上报延迟影响。'],
        questions: ['试点覆盖哪一个仓库？'],
        suggestion: '### 核对动作\n先核对当日入库记录。',
      },
      { recapIds: ['old-statement', 'old-question'], mode: 'organize' },
    ),
  ]);
  const recap = buildModelRecap(space, 'generated');
  assert.deepEqual(recap.turnIds, ['old-statement', 'old-question']);
  assert.match(
    recap.body,
    /讨论小结（模型整理）[\s\S]*【资料 1】只示范 4 月 1 日的库存[\s\S]*目前的情况（请核对）[\s\S]*报价范围保持未决[\s\S]*可能的解释[\s\S]*样本可能受周末上报延迟影响[\s\S]*先核对当日入库记录/u,
  );
  assert.match(recap.questions, /试点覆盖哪一个仓库/u);
  assert.doesNotMatch(
    recap.body + recap.questions,
    /一条旧的本人陈述|老问题还要确认|旧问是否还处于评估|杜撰的新证据|模型提炼占位/u,
  );
  assert.equal(recap.material, '');
  assert.equal(buildModelRecap({ ...space, recappedTurnIds: ['old-question'] }, 'generated').body, '');
});

test('the model payload ceiling still permits local work while existing body and question ceilings prevent unsafe append', () => {
  const notes = Array.from({ length: 9 }, (_, index) => note(`round-${index}`, `轨迹 ${index} ${'样'.repeat(3_700)}`));
  const oversized = buildRecap(
    view(notes),
    notes.map(({ id }) => id),
  );
  assert.ok(oversized.body.length > 30_000);
  assert.equal(oversized.material, '');
  assert.match(oversized.warning ?? '', /模型材料超过/u);

  const fullBody = buildRecap(view([note('new', '新增文字。')], '手'.repeat(spaceLimits.body - 1)), ['new']);
  const fullQuestions = buildRecap(
    view([note('new', '疑问：怎么修改？')], '', '原'.repeat(spaceLimits.questions - 1)),
    ['new'],
  );
  for (const capped of [fullBody, fullQuestions]) assert.equal(capped.body + capped.questions + capped.material, '');
  assert.match(fullBody.warning ?? '', /正文将超过 60000 字/u);
  assert.match(fullQuestions.warning ?? '', /待确认问题将超过 4000 字/u);
});
