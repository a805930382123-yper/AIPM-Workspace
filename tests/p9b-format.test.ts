import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalDraft, renderModelDraft } from '../services/collaboration/content.ts';
import type { CollaborationContext } from '../services/collaboration/types.ts';
import { formatFeishuCopy } from '../services/feishu-copy.ts';
import { businessModes, localBusinessDraft, type BusinessMode } from '../services/workspaces/business.ts';
import { businessModel } from '../services/workspaces/business-model.ts';
import { buildRecap } from '../services/workspaces/recap.ts';
import type { SpaceView } from '../services/workspaces/types.ts';

test('handwritten Markdown has the same structure in rich and plain text and wins over an outside title', () => {
  const copy = formatFeishuCopy({
    kind: 'draft',
    title: '另一个标题',
    body: [
      '# 访谈报告',
      '## 资料摘录',
      '本人手写的**待验证判断**\n这行也要保留。',
      '3. 第三步\n   - 对照原样',
      '## 输入与可核查依据',
      '> 手写引语',
      '| 岗位 | 观察 |\n| --- | :--- |\n| **采购** | 姓名\\|班次 |',
    ].join('\n\n'),
    questions: '1. 对照组是谁？\n2. 何时安排？',
  });
  assert.match(copy.html, /<h1>访谈报告<\/h1>[\s\S]*<strong>待验证判断<\/strong><br>这行/u);
  assert.match(copy.html, /<ol start="3">[\s\S]*<ul>[\s\S]*<blockquote>/u);
  assert.match(copy.html, /<table>[\s\S]*<td><strong>采购<\/strong><\/td><td>姓名\|班次<\/td>/u);
  assert.match(copy.text, /3\. 第三步\n {3}• 对照原样/u);
  assert.match(copy.text, /岗位\t观察\n采购\t姓名\|班次/u);
  assert.match(copy.text, /待确认问题\n\n1\. 对照组是谁？\n2\. 何时安排？/u);
  assert.doesNotMatch(copy.text + copy.html, /另一个标题/u);
});

test('no HTML, images, link targets or event attributes from the saved source become active', () => {
  const copy = formatFeishuCopy({
    kind: 'draft',
    title: '排查 <svg/onload=alert(1)>',
    body: '[查看](javascript:alert%281%29) ![样图](https://example.invalid/image)\n\n<script>排查脚本</script>\n<img src=x onerror=alert(1)>',
    questions: '\n ',
  });
  assert.match(copy.html, /&lt;svg\/onload=alert\(1\)&gt;[\s\S]*&lt;script&gt;排查脚本&lt;\/script&gt;/u);
  assert.match(copy.text, /查看 样图[\s\S]*<img src=x onerror=alert\(1\)>/u);
  assert.doesNotMatch(copy.html, /<(?:script|img|svg|a)\b|javascript:|https:\/\/example\.invalid|待确认问题/iu);
});

test('real P3 local and model templates drop their own excerpts and retain work and questions', () => {
  const input = '原话：访谈专用隐语 **A** <img>\n现场观察：现场专用隐语 \\B';
  const local = localBusinessDraft('debrief', input);
  const model = businessModel('brief', { question: '本轮隐语，试点准备。' }).parse({
    evidence: [{ source: 'question', quote: '本轮隐语' }],
    summary: '先选有代表性的试点对象。',
    inferences: [],
    questions: ['谁能核对预计范围？'],
    sections: [
      { title: '结论与依据', text: '优先讨论代表性。' },
      { title: '建议与风险', text: '可能遇到样本偏差。' },
      { title: '待决策项', text: '请核对试点范围。' },
    ],
  });
  assert.ok(model);
  const copy = formatFeishuCopy({
    kind: 'draft',
    title: '我的走查',
    body: `${local}\n\n本机建议使用草稿选段（第 2–3 行）和当前讨论输入。\n\n${model.suggestion
      .replace('### 输入摘录', '### **输入摘录**')
      .replace('【本轮输入】', '`【本轮输入】`')
      .replace('### 待确认', '> 手写议题仍待核。\n\n### 待确认')}`,
    questions: '',
  });
  assert.match(
    copy.text,
    /我的走查[\s\S]*产品判断待验证[\s\S]*可能遇到样本偏差[\s\S]*手写议题仍待核[\s\S]*谁能核对预计范围/u,
  );
  assert.doesNotMatch(copy.text + copy.html, /访谈专用隐语|现场专用隐语|本轮隐语|【本轮输入】|第 2–3 行/u);
});

test('P3 local excerpts remain excluded when the saved template headings or excerpt labels are styled', () => {
  for (const mode of Object.keys(businessModes) as BusinessMode[]) {
    const original = localBusinessDraft(
      mode,
      '访谈专用隐语\n原话：受访者专用隐语\n现场观察：观察专用隐语\n原判断：判断专用隐语\n现有证据：证据专用隐语',
    );
    const body = original.replace(/^(#{2,3}) (.+)$/gmu, '$1 **$2**').replace(/^(本次提供的文字[^\n]+)$/gmu, '_$1_');
    const copy = formatFeishuCopy({ kind: 'draft', title: '', body, questions: '' });
    assert.doesNotMatch(copy.text + copy.html, /专用隐语/u, mode);
    assert.match(copy.html, /<h2><strong>.*本机建议（未验证）<\/strong><\/h2>/u, mode);
  }
});

test('local collaboration drops provenance and rewrites copied task wording inside generated decisions and table cells', () => {
  const context: CollaborationContext = {
    input: '渠道回执机密代号 `A`\\C **值** | <样式> &amp; 「内嵌」\n第二行敏感问法 "B"',
    lastNote: '隐私前次记录',
    draft: '隐私手稿',
    questions: '隐私历史问题',
    materials: [
      {
        ref: { kind: 'raw', id: 'fictional-material-17' },
        title: '隐私来源标题',
        excerpt: '客户：合成客户甲\n内文标识',
      },
    ],
    perspectives: ['product'],
  };
  for (const kind of ['brief', 'checklist'] as const) {
    const result = createLocalDraft(kind, context);
    assert.match(result.markdown, /渠道回执机密代号/u);
    const copy = formatFeishuCopy({ kind, ...result, method: 'local' });
    assert.match(copy.text, /本机规则整理[\s\S]*待确认/u);
    assert.doesNotMatch(
      copy.text + copy.html,
      /回执机密|敏感问法|本轮任务摘录|输入与可核查依据|隐私|fictional-material|合成客户甲|内文标识/u,
    );
    if (kind === 'checklist') {
      assert.match(copy.text, /核对项\t待确认口径或条件\t验证样例\t预期与失败处理\n口径\t将本轮任务拆为/u);
      assert.equal([...copy.html.matchAll(/<th>/gu)].length, 4);
    } else assert.match(copy.text, /建议安排一次企微试点，与现行操作做现场对照/u);
  }
});

test('saved edits before or inside generated brief and checklist excerpts keep manual content and formatting', () => {
  const marker = '渠道回执样本机密甲';
  for (const kind of ['brief', 'checklist'] as const) {
    const result = createLocalDraft(kind, {
      input: marker,
      materials: [],
      perspectives: ['product'],
    });
    const withInsertedContent =
      kind === 'brief'
        ? result.markdown.replace('## 一句话建议\n\n', '## 一句话建议\n\n请保留**新增建议**。\n\n')
        : result.markdown.replace('\n| 口径 |', '\n| 区域 | 请保留**新增口径** | 样例甲 | 待确认 |\n| 口径 |');
    const format = (markdown: string) =>
      markdown
        .replaceAll(marker, `**${marker}**`)
        .replace('## 输入与可核查依据', '## _输入与可核查依据_')
        .replace('本轮任务摘录', '`本轮任务摘录`')
        .replace('| 口径 |', '| **口径** |')
        .replace('建议安排一次企微试点，', '_建议安排一次企微试点_，')
        .replace('与现行操作做现场对照', '**与现行操作做现场对照**');
    for (const markdown of [format(result.markdown), withInsertedContent, format(withInsertedContent)]) {
      const copy = formatFeishuCopy({ ...result, markdown, kind, method: 'local' });
      assert.doesNotMatch(copy.text + copy.html, /渠道回执样本机密甲|本轮任务摘录|输入与可核查依据/u);
      if (kind === 'brief') assert.match(copy.text, /建议安排一次企微试点，与现行操作做现场对照/u);
      else assert.match(copy.text, /口径\t将本轮任务拆为明确输入/u);
      if (markdown.includes('新增')) assert.match(copy.html, /<strong>新增(?:建议|口径)<\/strong>/u);
      if (markdown.includes('_建议安排')) {
        assert.match(copy.html, /<em>建议安排一次企微试点<\/em>，<strong>与现行操作做现场对照<\/strong>/u);
      }
    }
  }
});

test('generated wording is recognized across list, quote, heading and table edits', () => {
  const input = '渠道回执待排除标记';
  const context: CollaborationContext = { input, materials: [], perspectives: ['product'] };
  const report = createLocalDraft('brief', context);
  for (const prefix of ['- ', '> ', '建议一：', '> **建议一：** ']) {
    const markdown = report.markdown.replace('建议安排一次企微试点，', `${prefix}建议安排一次企微试点，`);
    const copy = formatFeishuCopy({ ...report, markdown, kind: 'brief', method: 'local' });
    for (const version of [copy.text, copy.html]) {
      assert.doesNotMatch(version, /渠道回执待排除标记/u, prefix);
      assert.match(version, /建议安排一次企微试点，与现行操作做现场对照/u, prefix);
    }
    if (prefix.startsWith('-')) assert.match(copy.html, /<li><p>建议安排/u);
    if (prefix.startsWith('>')) assert.match(copy.html, /<blockquote><p>(?:<strong>建议一：<\/strong> )?建议安排/u);
    if (prefix.includes('建议一')) assert.match(copy.text, /建议一： ?建议安排/u);
  }

  const checklist = createLocalDraft('checklist', context);
  const markdown = checklist.markdown
    .replace('## 核对表\n\n', '### **核对表**\n\n请逐条**复核**\n')
    .replace('| 口径 |', '| **统计口径** |')
    .replace('\n\n## 联调与回退', '\n表后**手写补充**\n\n## 联调与回退');
  const copy = formatFeishuCopy({ ...checklist, markdown, kind: 'checklist', method: 'local' });
  assert.doesNotMatch(copy.text + copy.html, /渠道回执待排除标记/u);
  assert.match(
    copy.text,
    /请逐条复核\n\n核对项\t待确认口径或条件\t验证样例\t预期与失败处理\n统计口径\t将本轮任务拆为/u,
  );
  assert.match(copy.html, /<p>请逐条<strong>复核<\/strong><\/p><table>[\s\S]*<td><strong>统计口径<\/strong><\/td>/u);
  assert.match(copy.html, /<\/table><p>表后<strong>手写补充<\/strong><\/p>/u);
  assert.equal([...copy.html.matchAll(/<th>/gu)].length, 4);

  const handwritten = formatFeishuCopy({
    kind: 'brief',
    method: 'local',
    title: '',
    markdown: '## 一句话建议\n\n> 建议安排一次企微试点，针对「北区」与现行操作做现场对照，再决定是否开发。',
  });
  assert.match(handwritten.text + handwritten.html, /针对「北区」/u);
});

test('removing explicit template quotes preserves neighboring unmarked Markdown lines', () => {
  const result = createLocalDraft('brief', {
    input: '独立引用保密标记',
    materials: [],
    perspectives: ['business'],
  });
  const markdown = result.markdown
    .replace('本轮任务摘录\n\n> 独立引用保密标记', '本轮任务摘录\n\n> 独立引用保密标记\n手写**任务续行**')
    .replace('提供的文字待核实）\n\n> 独立引用保密标记', '提供的文字待核实）\n\n> 独立引用保密标记\n手写**依据续行**');
  const copy = formatFeishuCopy({ ...result, markdown, kind: 'brief', method: 'local' });
  assert.match(copy.text, /手写任务续行[\s\S]*手写依据续行/u);
  assert.match(copy.html, /<p>手写<strong>任务续行<\/strong><\/p>[\s\S]*<p>手写<strong>依据续行<\/strong><\/p>/u);
  assert.doesNotMatch(copy.text + copy.html, /独立引用保密标记/u);

  const p3 = localBusinessDraft('debrief', '原话：访谈待排除标记').replaceAll(
    '> 访谈待排除标记',
    '> 访谈待排除标记\n手写访谈续行',
  );
  const p6 = '### 讨论小结\n\n#### 资料摘录\n\n> 【资料 1】小结待排除标记\n手写小结续行';
  const draft = formatFeishuCopy({ kind: 'draft', title: '', body: `${p3}\n\n${p6}`, questions: '' });
  assert.match(draft.text, /手写访谈续行[\s\S]*手写小结续行/u);
  assert.match(draft.html, /<p>手写访谈续行<\/p>[\s\S]*<p>手写小结续行<\/p>/u);
  assert.doesNotMatch(draft.text + draft.html, /待排除标记/u);
});

test('local collaboration keeps a scoped procurement conclusion and removes auto-filled additional task wording', () => {
  const result = createLocalDraft('brief', {
    input: '采购月报要对齐动态账期。另需处理附加请求暗号',
    materials: [],
    perspectives: ['business'],
  });
  assert.match(result.markdown, /附加请求暗号/u);
  const markdown = result.markdown.replace(
    '## 待确认的补充范围\n\n',
    '## 待确认的补充范围\n\n- 仅测试**北区**。请补充操作者、期望产出和可回查样例。\n',
  );
  const { text, html } = formatFeishuCopy({ ...result, markdown, kind: 'brief', method: 'local' });
  assert.match(text, /采购月报[\s\S]*仅测试北区。请补充操作者[\s\S]*待验证的判断/u);
  assert.match(html, /仅测试<strong>北区<\/strong>。请补充操作者/u);
  assert.doesNotMatch(text + html, /附加请求暗号/u);
  const manual = formatFeishuCopy({
    title: '老板汇报',
    markdown:
      '## 待确认的补充范围\n\n- 仅测试北区。请补充操作者、期望产出和可回查样例。\n- 另需华东线复核。请补充操作者、期望产出和可回查样例。',
    kind: 'brief',
    method: 'local',
  });
  assert.match(manual.text, /仅测试北区。请补充操作者[\s\S]*另需华东线复核。请补充操作者/u);
});

test('model collaboration excludes selected material and verbatim evidence, keeping judgments and simulated samples', () => {
  const result = renderModelDraft(
    'brief',
    {
      input: '特定访谈',
      perspectives: ['business'],
      materials: [{ ref: { kind: 'raw', id: 'mock-only' }, title: '无关材料甲', excerpt: '原文未选入汇报' }],
    },
    {
      summary: '业务整理：先核对预期。',
      facts: ['【资料 1】秘密原句\n客户：合成客户乙'],
      inferences: ['可能出现偏差。'],
      questions: ['由谁确认？'],
      suggestion:
        '### 一句话建议\n\n建议抽样。\n\n### 当前依据与缺口\n\n人工核实样本。\n\n### 试点范围与风险\n\n模拟样例用于复验。\n\n### 请决策\n\n待选样本。\n\n### 输入摘录\n\n秘密原句\n\n### 待确认\n\n由谁确认？',
    },
  );
  const copy = formatFeishuCopy({ ...result, kind: 'brief', method: 'model' });
  assert.match(copy.text, /模拟样例用于复验[\s\S]*业务整理：先核对预期[\s\S]*可能出现偏差[\s\S]*由谁确认/u);
  assert.doesNotMatch(copy.text + copy.html, /秘密|合成客户乙|无关材料甲|mock-only/u);
});

test('real P6 recap removes independently listed facts but keeps simulation markers and unresolved questions', () => {
  const ref = { kind: 'raw', id: 'synthetic-stock' } as const;
  const at = '2026-12-29T00:00:00Z';
  const view: SpaceView = {
    id: 'synthetic',
    title: '合成空间',
    revision: 'rev',
    updatedAt: at,
    draft: { body: '', questions: '', cursor: 0, revision: 'draft-rev' },
    calls: 0,
    limit: null,
    sources: [{ ref, title: '单列的样本来源', excerpt: '单列的样本原句', sendable: true }],
    messages: [
      { role: 'user', id: 'turn', at, text: '目标：核对缺货。\n模拟记录：样品晚到。' },
      {
        role: 'assistant',
        id: 'reply',
        at,
        mode: 'fit',
        refs: [ref],
        draftRevision: 'draft-rev',
        model: { endpoint: 'primary', tier: 'light', label: '本地测试', model: '合成' },
        answer: {
          facts: ['【资料 1 · 单列的样本来源】单列的样本原句'],
          summary: '样本待复核。',
          inferences: ['可能晚报。'],
          questions: ['还需核对哪个时间？'],
          suggestion: '先找可对账样本。',
        },
      },
    ],
  };
  const recap = buildRecap(view, ['turn']);
  assert.match(recap.body, /单列的样本原句/u);
  const body = recap.body.replace('### 资料摘录', '### `资料摘录`');
  const copy = formatFeishuCopy({ kind: 'draft', title: '', body, questions: recap.questions });
  assert.match(copy.text, /模拟记录：样品晚到[\s\S]*可能晚报[\s\S]*还需核对哪个时间/u);
  assert.doesNotMatch(copy.text + copy.html, /单列的样本/u);
});

test('only headings, blank items and removed extracts cannot produce an empty success', () => {
  for (const body of ['', '## 标题\n\n---\n\n-', '## 讨论小结\n\n### 资料摘录\n\n> 【资料 1】仅为摘录']) {
    assert.throws(() => formatFeishuCopy({ kind: 'draft', title: '个人标题', body, questions: '\u200B' }), {
      code: 'FEISHU_COPY_EMPTY',
      status: 400,
    });
  }
  const pending = formatFeishuCopy({ kind: 'draft', title: '采购月报', body: '', questions: '- 谁负责账期？' });
  assert.equal(pending.text, '采购月报\n\n待确认问题\n\n• 谁负责账期？');
  const noEmptyItem = formatFeishuCopy({ kind: 'draft', title: '', body: '', questions: '- \n- 谁负责账期？\n-' });
  assert.equal(noEmptyItem.text, '待确认问题\n\n• 谁负责账期？');
});
