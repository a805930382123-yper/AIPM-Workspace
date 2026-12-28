import assert from 'node:assert/strict';
import test from 'node:test';
import { discussionGuide } from '../services/workspaces/discussion.ts';
import { buildModelRecap, buildRecap } from '../services/workspaces/recap.ts';
import type { SpaceMessage, SpaceReply, SpaceView } from '../services/workspaces/types.ts';

const at = '2026-12-28T01:00:00.000Z';
const source = { kind: 'raw', id: 'synthetic-receiving' } as const;

function note(id: string, text: string, fit = false): SpaceMessage {
  return { id, role: 'user', at, text, ...(fit ? { localMode: 'fit' } : {}) };
}

function response(id: string, answer: Partial<SpaceReply>, recapIds?: string[]): SpaceMessage {
  return {
    id,
    at,
    role: 'assistant',
    mode: recapIds ? 'organize' : 'discuss',
    model: { endpoint: 'primary', tier: 'light', model: 'test-model', label: '回环演练' },
    draftRevision: 'draft-1',
    refs: [],
    answer: { facts: [], inferences: [], questions: [], summary: '', suggestion: '', ...answer },
    ...(recapIds ? { recapIds } : {}),
  };
}

function view(messages: SpaceMessage[], questions = ''): SpaceView {
  return {
    id: 'test-space',
    title: 'P7 合成演练',
    updatedAt: at,
    revision: 'space-1',
    messages,
    sources: [],
    draft: { body: '', questions, cursor: 0, revision: 'draft-1' },
    calls: 0,
    limit: null,
  };
}

test('purchase recap shows useful action once, keeps distinct checks and separates plans from suggestions', () => {
  const observation = '采购每月都要重选门店和品类。';
  const action = '先验证现有月报能不能直接覆盖采购口径。';
  const next = '可以先演示一次改月份，再用原报的总计和一行明细核对。';
  const result = buildRecap(
    view([
      note('purchase', observation),
      response('reply', {
        summary: `以下是整理结果。${observation}${action}${next}`,
        suggestion: `建议如下：\n${action}\n补跑旧月时按当时负责的门店重新核对范围。`,
        inferences: ['可能只需要复用固定筛选。'],
        questions: ['门店权限变化后由谁核对范围？'],
      }),
      note('demo', '想用一个小 Demo 试一下。'),
      note('excluded', '别的项目决定继续使用旧包装。', true),
    ]),
    ['purchase', 'demo'],
  );

  assert.match(result.body, /### 目前了解到的情况\n\n- 采购每月都要重选门店和品类。/u);
  assert.match(result.body, /### 可能的解释\n\n- 可能只需要复用固定筛选。/u);
  assert.match(result.body, /### 你打算做的事\n\n- 想用一个小 Demo 试一下。/u);
  assert.match(result.body, /### 建议怎么做[\s\S]*原报的总计和一行明细核对/u);
  assert.match(result.body, /补跑旧月时按当时负责的门店重新核对范围/u);
  for (const phrase of [observation, action, next]) assert.equal(result.body.split(phrase).length, 2);
  assert.doesNotMatch(result.body, /以下是整理结果|建议如下|答复里的判断|包装|本机工具建议/u);
  assert.equal(result.questions, '- 门店权限变化后由谁核对范围？');
  assert.match(result.material, /以下是整理结果/u);
  assert.doesNotMatch(result.material, /别的项目/u);
});

test('brief saved local advice is specific to each selected non-simulation turn', () => {
  const stock = '门店 10:00 刚收货，11:00 仍报缺货。';
  const packaging = '自有品牌包装收到 B 版稿，待比对通过记录。';
  const theatre = '剧团的灯光提示晚了半拍，想试一个小 Demo。';
  const notes = [
    note('unselected', '采购每月重选门店，采购月报固定筛选。', true),
    note('stock', stock, true),
    note('packaging', packaging, true),
    note('theatre', theatre, true),
    note('mixed', '模拟场景：\n采购月报希望复用门店。\n实际记录：后台切换到了演出排练。', true),
  ];
  const result = buildRecap(view(notes), ['stock', 'packaging', 'theatre', 'mixed']);
  const material = JSON.parse(result.material);
  for (const [index, text] of [stock, packaging, theatre, '实际记录：后台切换到了演出排练。'].entries()) {
    const { advice, question } = discussionGuide(text);
    assert.deepEqual(material[index].localTool, [{ section: '本机建议', advice: [advice] }]);
    assert.ok(result.body.includes(advice));
    assert.ok(!result.body.includes(question));
  }
  assert.match(result.body, /同一门店、同一商品对齐收货和可售库存/u);
  assert.match(result.body, /样品、评审记录和放行标准都指向同一版/u);
  assert.match(result.body, /现有流程和演示各跑一次/u);
  assert.match(result.body, /模拟内容 · 采购月报希望复用门店/u);
  assert.doesNotMatch(result.body, /本机工具建议|拟评估任务|数据与口径|试一个可改的模板/u);
  assert.equal(result.questions, '');
});

test('local and model recaps close only a matched choice explicitly resolved in later selected notes', () => {
  const asked = '上月应该按自然月还是财务结算月算？';
  const distinct = '配送费按自然月还是财务结算月算？';
  const initial = [
    note('report', '采购每月都要重选门店和品类。'),
    response('report-reply', { questions: [asked, distinct] }),
  ];
  const answer = '账期已确认，按财务结算月算。';
  const manual = `- ${asked}\n- 由谁核对？`;
  const space = view([...initial, note('confirmed', answer)], manual);
  assert.equal(buildRecap(space, ['report', 'confirmed']).questions, `- ${distinct}`);
  assert.equal(space.draft.questions, manual);

  for (const followUp of [
    '账期可能按财务结算月算。',
    '模拟记录：\n账期已确认，按财务结算月算。',
    '建议按财务结算月算。',
    '仅差旅费已确认，按财务结算月算。',
    `> ${answer}`,
  ]) {
    const unresolved = buildRecap(view([...initial, note('later', followUp)]), ['report', 'later']);
    assert.equal(unresolved.questions, `- ${asked}\n- ${distinct}`, followUp);
  }
  const confirmed = view([...initial, note('confirmed', answer)]);
  assert.equal(buildRecap(confirmed, ['report', 'confirmed']).questions, `- ${distinct}`);
  assert.equal(buildRecap(confirmed, ['report']).questions, `- ${asked}\n- ${distinct}`);
  const revoked = view([...confirmed.messages, note('revoked', '更正：账期尚未确认。')]);
  assert.equal(buildRecap(revoked, ['report', 'confirmed', 'revoked']).questions, `- ${asked}\n- ${distinct}`);
  const model = view([
    ...confirmed.messages,
    note('internal', '模型整理的占位符'),
    response('model', { questions: [asked, distinct] }, ['report', 'confirmed']),
  ]);
  assert.equal(buildModelRecap(model, 'model').questions, `- ${distinct}`);
});

test('a fixed and changing scope answer needs both parts and the same named conditions', () => {
  const scopeQuestion = '哪些条件每次不变，哪些要重新选？';
  const initial = [
    note('report', '采购每月都要重选门店和品类。'),
    response('reply', { questions: [scopeQuestion, '月报按谁的权限运行？'] }),
  ];
  const preview = (text: string) => buildRecap(view([...initial, note('later', text)]), ['report', 'later']);
  assert.equal(preview('门店和品类固定，每月只换月份，现有月报能查。').questions, '- 月报按谁的权限运行？');
  for (const followUp of [
    '门店和品类固定。',
    '标签和包材固定，每批只换二维码。',
    '门店和品类可能固定，每月只换月份。',
    '门店和品类固定，每月只换月份还没确认。',
    '模拟记录：\n门店和品类固定，每月只换月份。',
  ]) {
    assert.match(preview(followUp).questions, /哪些条件每次不变/u, followUp);
  }
});

test('the five-turn saved discussion closes the confirmed accounting choice in both recaps', () => {
  const question = '上月应该按自然月还是财务结算月算？';
  const answer = '账期已确认，按财务结算月算。';
  const manual = '- 由谁核对门店权限？';
  const messages = [
    note('initial', '示例 · 采购月报每月都要重选门店和品类'),
    note('report', '采购想让助手记住上一次的筛选，省得每次重做月报都从头选起。'),
    note('question', question),
    note('filters', '门店和品类固定，每月只换月份，现有月报能查。', true),
    note('answer', `${answer}想用一个小 Demo 试一下。`, true),
  ];
  const ids = messages.map(({ id }) => id);
  const space = view(messages, manual);
  const result = buildRecap(space, ids);
  assert.equal(result.questions, '');
  assert.ok(result.body.includes(answer));
  assert.ok(result.material.includes(question));
  assert.deepEqual(space.messages, messages);
  assert.equal(space.draft.questions, manual);
  assert.equal(buildRecap(space, ids.slice(0, -1)).questions, `- ${question}`);

  const model = (discussion: SpaceMessage[], selection: string[], echoed = question) =>
    buildModelRecap(
      view([
        ...discussion,
        note('internal', '模型整理的占位符'),
        response('model', { questions: [echoed] }, selection),
      ]),
      'model',
    );
  assert.equal(model(messages, ids).questions, '');
  assert.equal(model(messages, ids.slice(0, -1)).questions, `- ${question}`);
  const paraphrase = '上月是用自然月，还是用财务结算月？';
  assert.equal(model(messages, ids, paraphrase).questions, `- ${paraphrase}`);

  for (const discussion of [
    [note('question', `待确认：${question}`), note('answer', answer)],
    [note('question', question), note('answer', `模拟场景：\n${answer}`)],
    [note('question', question), note('answer', '配送费已确认，按财务结算月算。')],
    [note('answer', answer), note('question', question)],
    [note('first', question), note('answer', answer), note('question', question)],
  ]) {
    const chosen = discussion.map(({ id }) => id);
    const input = JSON.stringify(discussion);
    assert.equal(buildRecap(view(discussion), chosen).questions, `- ${question}`, input);
    assert.equal(model(discussion, chosen).questions, `- ${question}`, input);
  }

  for (const title of ['模拟情景：', '以下仅为模拟情景：']) {
    const discussion = [note('question', question), note('answer', `${title}\n${answer}`)];
    const local = buildRecap(view(discussion), ['question', 'answer']);
    assert.equal(local.questions, `- ${question}`, title);
    assert.match(local.body, /### 限制和修正[\s\S]*模拟内容 · 账期已确认，按财务结算月算。/u, title);
    assert.equal(local.body.split(answer).length, 2, title);
    assert.equal(model(discussion, ['question', 'answer']).questions, `- ${question}`, title);
  }
});

test('the five-round purchase recap closes the directly answered owner question', () => {
  const question = '谁负责核对月份？';
  const manual = '- 谁签字验收？';
  const messages = [
    note('report', '采购每月都要重选门店和品类。', true),
    note('fixed', '先不做自动推送；门店和品类固定，只换月份。', true),
    note('who', question, true),
    note('owner', '小林负责核对月份。', true),
    note('demo', '希望试一个小 Demo。', true),
  ];
  const space = view(messages, manual);
  const result = buildRecap(space, ['report', 'fixed', 'who', 'owner', 'demo']);
  assert.match(result.body, /小林负责核对月份。/u);
  assert.equal(result.questions, '');
  assert.equal(space.draft.questions, manual);
  assert.equal(buildRecap(space, ['report', 'fixed', 'who', 'demo']).questions, `- ${question}`);
  assert.equal(buildRecap(view([messages[3], messages[2]]), ['owner', 'who']).questions, `- ${question}`);
});

test('a later assignment only closes an owner question with direct evidence of the same work', () => {
  const question = '谁负责核对月份？';
  const distinct = '谁负责核对门店？';
  const initial = [note('who', `${question}${distinct}`)];
  const preview = (text: string) => buildRecap(view([...initial, note('owner', text)]), ['who', 'owner']);
  assert.equal(preview('核对月份由小林负责。').questions, `- ${distinct}`);
  for (const text of [
    '建议小林负责核对月份。',
    '我打算让小林负责核对月份。',
    '小林或小陈负责核对月份。',
    '小林负责核对月份还没确认。',
    '小林负责核对月份的权限。',
    '小陈说小林负责核对月份。',
    '「小林负责核对月份。」',
    '> 小林负责核对月份。',
    '模拟记录：\n小林负责核对月份。',
  ]) {
    assert.equal(preview(text).questions, `- ${question}\n- ${distinct}`, text);
  }
  const confirmed = [...initial, note('owner', '小林负责核对月份。')];
  for (const text of ['更正：小林不再负责核对月份。', '核对月份的负责人仍待确认。', '核对月份不再由小林负责。']) {
    const result = buildRecap(view([...confirmed, note('reopened', text)]), ['who', 'owner', 'reopened']);
    assert.match(result.questions, /谁负责核对月份？/u, text);
  }
  const ai = [
    note('discuss', '先把排期的交接流程说清楚。'),
    response('discuss-reply', { questions: [question] }),
    note('owner', '小林负责核对月份。'),
    note('internal', '模型整理的占位符'),
    response('model', { questions: [question, distinct] }, ['discuss', 'owner']),
  ];
  assert.equal(buildRecap(view(ai), ['discuss', 'owner']).questions, '');
  assert.equal(buildModelRecap(view(ai), 'model').questions, `- ${distinct}`);
});

test('model recap keeps excerpts, uncertainty, simulation and disagreement visible without boilerplate', () => {
  const prior = response('prior', { facts: ['【资料 1 · 收货记录】9:00 签收 3 箱'] });
  assert.ok(prior.role === 'assistant');
  prior.mode = 'fit';
  prior.refs = [source];
  const result = buildModelRecap(
    view([
      note('stock', '模拟记录：\n到货后库存会马上变为 8。\n实际记录：还不知道可售数量。'),
      prior,
      note('internal', '模型整理的占位符'),
      response(
        'model',
        {
          facts: ['9:00 签收 3 箱', '【资料 2】把货已经上架'],
          summary: '以下是整理结果。到货后库存会马上变为 8。签收不能证明货已经能卖。先查商品的可售更新时间。',
          inferences: ['可能只完成了签收，还未转可售。'],
          suggestion: '建议如下：\n先查商品的可售更新时间。\n再核对是否为锁定库存。',
          questions: ['收货完成与库存更新之间隔了多久？'],
        },
        ['stock'],
      ),
    ]),
    'model',
  );
  assert.match(result.body, /限制和修正\n\n- 模拟内容 · 到货后库存会马上变为 8。/u);
  assert.match(result.body, /资料摘录\n\n> 【资料 1 · 收货记录】9:00 签收 3 箱/u);
  assert.match(result.body, /目前的情况（请核对）\n\n- 签收不能证明货已经能卖。/u);
  assert.match(result.body, /可能的解释\n\n- 可能只完成了签收，还未转可售。/u);
  assert.match(result.body, /建议怎么做\n\n- 先查商品的可售更新时间。\n- 再核对是否为锁定库存。/u);
  assert.doesNotMatch(result.body, /以下是整理结果|建议如下|把货已经上架/u);
  assert.equal(result.body.split('先查商品的可售更新时间。').length, 2);
  assert.equal(result.questions, '- 收货完成与库存更新之间隔了多久？');
});
