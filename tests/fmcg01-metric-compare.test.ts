import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import yaml from 'js-yaml';
import { ExtractionCheckpointStore } from '../services/llm/checkpoints.ts';
import { chunkText } from '../services/llm/chunk.ts';
import { runKnowledgePipeline, validateKnowledgeCheckpoint } from '../services/llm/knowledge-extraction.ts';
import {
  buildKnowledgePlanningInput,
  expandKnowledgePlan,
  projectKnowledgePlan,
} from '../services/llm/knowledge-planning.ts';
import { buildEvidenceLocatorCatalog } from '../services/llm/locators.ts';
import type { LlmProvider } from '../services/llm/provider.ts';
import { loadExtractionRules } from '../services/llm/rules.ts';
import { RawStore } from '../services/raw/store.ts';
import { RawStateStore } from '../services/raw/state.ts';
import { isExtractionDraft } from '../services/storage/record-validators.ts';
import { WikiCommitService } from '../services/wiki/commits.ts';
import { validateTemplateReferences } from '../services/wiki/draft-digest.ts';
import { DraftStore } from '../services/wiki/drafts.ts';
import {
  applyManualField,
  clearManualField,
  compareMetricSides,
  METRIC_FIELD_KEYS,
  parseMetricSide,
  restoreManualSide,
  type MetricSide,
} from '../services/wiki/metric-compare.ts';
import { renderPageBody } from '../services/wiki/render.ts';
import { WikiStore, type WikiInput, type WikiRecord } from '../services/wiki/store.ts';
import {
  aiTemplateSections,
  templateSections,
  validMergedTemplateFields,
  validTemplateFields,
} from '../services/wiki/template-fields.ts';
import { approveDraft } from './support/human-review.ts';
import { semanticReviewReply } from './support/semantic-review.ts';

const rawInput = { sourceType: 'report', sourceName: '离线合成', tags: [] } as const;
const wikiInput = {
  type: 'metric',
  category: 'metric',
  sources: [],
  tags: [],
  aliases: [],
  knowledge_status: 'verified',
  confidence: 'high',
  source_level: 'D',
  review_status: 'reviewed',
} satisfies Omit<WikiInput, 'title' | 'body'>;
const storeFormula = '动销率 = 售出商品的门店数 / 总铺货门店数';
const skuFormula = '动销率 = 售出 SKU 数 / 在架总 SKU 数';
const storeBody = '统计对象：门店\n' + storeFormula + '\n月度';
const skuBody = '统计对象：SKU\n' + skuFormula + '\n渠道：现代渠道 KA';
const origin = (kind: 'raw' | 'wiki', id: string) => ({ kind, id, title: id });
const sha = (value: string) => createHash('sha256').update(value).digest('hex');

async function tempRoot(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-fmcg01-test-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  return root;
}

test('F1-01 aligns human metric fields with YAML and excludes them from AI plans and checkpoint recovery', async (t) => {
  const catalog = yaml.load(await readFile('rules/page-templates.yaml', 'utf8')) as {
    templates: { metric: { sections: unknown[] } };
  };
  assert.equal(templateSections('metric').length, 8);
  assert.deepEqual(templateSections('metric'), catalog.templates.metric.sections);
  assert.deepEqual(aiTemplateSections('metric'), []);
  const root = await tempRoot(t);
  const store = new ExtractionCheckpointStore(root);
  await store.initialize();
  const bundle = await loadExtractionRules('rules');
  const body = '渠道门店销售额达到20万元。';
  const raw = { id: randomUUID(), title: '渠道指标', ...rawInput, tags: [] };
  const chunks = chunkText(body, { maxChunkChars: 8000, overlap: 400, maxRawChars: 500000 });
  let checkpoint = await store.save({
    version: 1,
    jobId: randomUUID(),
    rawId: raw.id,
    rawSha256: sha(body),
    pipelineVersion: 'kb02-2',
    rulesVersion: bundle.rulesVersion,
    providerIdentity: 'local|fixture',
    chunks: chunks.map(({ index, start, end }) => ({ index, start, end })),
    completedChunks: [],
    attempts: 0,
    stage: 'extracting',
    updatedAt: new Date().toISOString(),
  });
  const provider: LlmProvider = {
    name: 'local',
    model: 'fixture',
    complete: async (request) => {
      const review = semanticReviewReply(request);
      if (review) return review;
      const input = JSON.parse(request.user.split('\n').at(-1)!);
      const payload = request.user.includes('请对下列全部已验证事实规划知识页')
        ? {
            version: 3,
            document: { title: raw.title, main_topic: '指标', source_level: 'D' },
            pages: [
              {
                title: raw.title,
                type: 'metric',
                category: 'metric',
                factUnitIds: input.factUnits.map(({ id }: { id: string }) => id),
                questionUnitIds: [],
                templateFields: {},
              },
            ],
          }
        : {
            version: 2,
            facts: input.map(({ id }: { id: string }) => ({ atomId: id, kind: 'fact' })),
            questions: [],
            sourceNotes: [],
          };
      return { text: JSON.stringify(payload), bytes: 1, finishReason: 'stop' };
    },
  };
  const args = { raw, body, bodySha256: sha(body), rulesDir: 'rules', provider };
  await runKnowledgePipeline({
    ...args,
    checkpoint,
    beforeCall: async (stage) =>
      (checkpoint = await store.save({ ...checkpoint, stage, attempts: checkpoint.attempts + 1 })),
    saveCheckpoint: async (value) => (checkpoint = await store.save(value)),
  });
  const plan = checkpoint.plan!;
  const input = buildKnowledgePlanningInput(
    body,
    checkpoint.completedChunks,
    new Map(chunks.map((chunk) => [chunk.index, buildEvidenceLocatorCatalog(body, chunk)])),
  );
  const wire = projectKnowledgePlan(plan, input);
  assert.deepEqual(wire.pages[0]!.templateFields, {});
  assert.deepEqual(expandKnowledgePlan(wire, input), plan.pages);
  assert.deepEqual(store.prepare(checkpoint).plan!.pages[0]!.templateFields, {});
  const noCalls = { ...provider, complete: async () => assert.fail('checkpoint recovery must not call a model') };
  await validateKnowledgeCheckpoint({ ...args, checkpoint, provider: noCalls });

  const badWire = structuredClone(wire);
  badWire.pages[0]!.templateFields = { definition: { text: body, factUnitIds: wire.pages[0]!.factUnitIds } };
  assert.throws(() => expandKnowledgePlan(badWire, input), { code: 'LLM_PLAN_FIELD_INVALID' });
  const bad = structuredClone(checkpoint);
  bad.plan!.pages[0]!.templateFields = { definition: { text: body, factIds: plan.pages[0]!.factIds } };
  assert.throws(() => projectKnowledgePlan(bad.plan!, input), { code: 'LLM_CHECKPOINT_CORRUPT' });
  assert.throws(() => store.prepare(bad), { code: 'LLM_CHECKPOINT_CORRUPT' });
  await assert.rejects(validateKnowledgeCheckpoint({ ...args, checkpoint: bad, provider: noCalls }), {
    code: 'LLM_CHECKPOINT_CORRUPT',
  });
});

test('F1-01 preserves legacy metric preview/commit and validates human evidence through patch, digest and storage', async (t) => {
  const root = await tempRoot(t);
  const raws = new RawStore(root),
    rawStates = new RawStateStore(root),
    drafts = new DraftStore(root);
  await Promise.all([raws.initialize(), rawStates.initialize(), drafts.initialize()]);
  const wiki = new WikiStore(root, raws);
  await wiki.initialize();
  const commits = new WikiCommitService({ root, rawStore: raws, rawStates, drafts, wikiStore: wiki });
  await commits.initialize();
  const raw = await raws.create({ ...rawInput, tags: [], title: '门店指标来源', body: storeFormula });
  const evidence = { id: 'e1', rawId: raw.id, quote: raw.body, start: 0, end: raw.body.length, chunkIndex: 0 };
  const schema = (await loadExtractionRules('rules')).fmcg;
  const rules = {
    types: schema.types.map(({ id }) => id),
    categories: schema.categories.map(({ id }) => id),
    knowledge_status: schema.enums.knowledge_status!,
    confidence: schema.enums.confidence!,
    source_level: schema.enums.source_level!,
    review_status: schema.enums.review_status!,
  };
  const draft = await drafts.create({
    raw,
    body: raw.body,
    rules,
    jobId: randomUUID(),
    outcome: {
      pages: [
        {
          title: '动销率核对',
          type: 'metric',
          category: 'metric',
          one_line_definition: '门店动销口径',
          source_facts: [{ text: evidence.quote, evidenceIds: ['e1'] }],
          source_evidence: [{ ...evidence, occurrences: 1 }],
          ai_organized: [],
          ai_inferences: [],
          related_pages: [],
          open_questions: [],
          provenance: [],
        },
      ],
      document: { source_level: 'D', title: raw.title, main_topic: '动销率', summary: raw.body },
      provider: { name: 'local', model: 'fixture' },
      rulesVersion: 'offline-fmcg01',
      callCount: 0,
      chunkCount: 1,
      chunkCoverage: [{ index: 0, start: 0, end: raw.body.length }],
      usage: { promptTokens: 0, completionTokens: 0 },
      warnings: [],
    },
  });
  const page = draft.pages[0]!;
  const ctx = { sourceTitle: raw.title, rawId: raw.id, createdTitles: new Set([page.title]) };
  const legacy = renderPageBody(page, ctx);
  assert.equal(renderPageBody({ ...page, templateFields: {} }, ctx), legacy);
  assert.equal(drafts.view(draft).pages[0]!.renderedBody, legacy);
  for (const { label } of templateSections('metric')) assert(!legacy.includes('## ' + label + '\n'));
  const approved = await approveDraft(drafts, draft.id, raw.body);
  const result = await commits.confirm({
    draftId: draft.id,
    baseRevision: approved.revision,
    selectedPageIds: [page.pageId],
    idempotencyKey: randomUUID(),
    operationId: randomUUID(),
    now: new Date().toISOString(),
  });
  assert.equal(result.manifest.status, 'completed');
  const oldWiki = (await wiki.get(result.manifest.snapshot.pageRecords[0]!.id))!;
  assert.equal(oldWiki.body.trimEnd(), legacy.trimEnd());
  const updated = await wiki.update(oldWiki.id, oldWiki.revision, { ...oldWiki, body: oldWiki.body + '\n人工补记' });
  assert.equal((await wiki.get(updated.id))?.body.trimEnd(), updated.body.trimEnd());

  const field = { evidenceIds: ['e1'], humanText: '人工核看' };
  const fields = { definition: field };
  const aiFields = { definition: { ...field, aiContent: { text: raw.body, factIds: ['f1'], evidenceIds: ['e1'] } } };
  assert(validTemplateFields(fields, 'metric'));
  assert(!validTemplateFields(aiFields, 'metric'));
  assert(validTemplateFields(aiFields, 'concept'), 'fixture is valid AI content for an authorized type');
  const group = {
    version: 1,
    pageId: page.pageId,
    pageType: 'metric',
    rawId: raw.id,
    title: page.title,
    fields,
    evidence: [evidence],
    facts: [{ id: 'f1', text: evidence.quote, evidenceIds: ['e1'] }],
  };
  assert(validMergedTemplateFields([group]));
  assert(!validMergedTemplateFields([{ ...group, fields: aiFields }]));
  assert(validMergedTemplateFields([{ ...group, pageType: 'concept', fields: aiFields }]));
  validateTemplateReferences({ ...page, templateFields: fields }, raw.id);
  assert.throws(() => validateTemplateReferences({ ...page, templateFields: aiFields }, raw.id), {
    code: 'INVALID_TEMPLATE_FIELDS',
  });
  assert.throws(
    () =>
      validateTemplateReferences(
        { ...page, mergedTemplateFields: [{ ...group, version: 1, fields: aiFields }] },
        raw.id,
      ),
    { code: 'MERGED_FIELDS_INVALID' },
  );
  assert(isExtractionDraft({ ...draft, pages: [{ ...page, templateFields: fields }] }));
  assert(!isExtractionDraft({ ...draft, pages: [{ ...page, templateFields: aiFields }] }));

  const nextRaw = await raws.create({ ...rawInput, tags: [], title: '门店指标另一来源', body: raw.body });
  const next = await drafts.create({
    raw: nextRaw,
    body: nextRaw.body,
    rules,
    jobId: randomUUID(),
    outcome: {
      pages: [
        { ...page, title: '另一动销率核对', source_evidence: [{ ...evidence, rawId: nextRaw.id, occurrences: 1 }] },
      ],
      document: { source_level: 'D', title: nextRaw.title, main_topic: '动销率', summary: nextRaw.body },
      provider: { name: 'local', model: 'fixture' },
      rulesVersion: 'offline-fmcg01',
      callCount: 0,
      chunkCount: 1,
      chunkCoverage: [{ index: 0, start: 0, end: nextRaw.body.length }],
      usage: { promptTokens: 0, completionTokens: 0 },
      warnings: [],
    },
  });
  const nextPage = next.pages[0]!;
  const patch = (revision: number, change: { type?: string; templateFields?: typeof fields }) =>
    drafts.patch(
      next.id,
      { baseRevision: revision, pages: [{ pageId: nextPage.pageId, ...change }] },
      { body: nextRaw.body, rules },
    );
  await assert.rejects(patch(next.revision, { templateFields: aiFields }), { code: 'INVALID_TEMPLATE_FIELDS' });
  const human = await patch(next.revision, { templateFields: fields });
  const preview = drafts.view(human).pages[0]!.renderedBody;
  for (const { label } of templateSections('metric')) assert(preview.includes('## ' + label + '\n'));
  assert(preview.includes('来源摘录（用户归位）：' + evidence.quote));
  assert(preview.includes('人工说明（待核对）：人工核看'));
  await assert.rejects(patch(human.revision, { type: 'concept' }), { code: 'TEMPLATE_TYPE_CHANGE_UNSUPPORTED' });
  assert.equal((await drafts.get(next.id))!.revision, human.revision);
});

function assertRanges(side: MetricSide, body: string) {
  for (const item of [...Object.values(side.fields), ...side.evidences]) {
    if (item) assert.equal(body.slice(item.start, item.end), item.quote);
  }
  for (const { origin: from } of side.evidences) assert.deepEqual(from, side.source);
}

test('F1-03 independently compares explicit store and SKU formulas across Raw and Wiki', () => {
  for (const [leftKind, rightKind] of [
    ['raw', 'raw'],
    ['wiki', 'wiki'],
    ['wiki', 'raw'],
  ] as const) {
    const a = leftKind === 'wiki' ? '## 来源事实\n' + storeBody : storeBody;
    const b = rightKind === 'wiki' ? '## 计算方式\n' + skuBody : skuBody;
    const left = parseMetricSide(origin(leftKind, 'A'), a);
    const right = parseMetricSide(origin(rightKind, 'B'), b);
    assert.deepEqual(
      METRIC_FIELD_KEYS.map((key) => left.fields[key]?.value ?? null),
      ['门店', storeFormula, '售出商品的门店数', '总铺货门店数', '月度', null],
    );
    assert.deepEqual(
      METRIC_FIELD_KEYS.map((key) => right.fields[key]?.value ?? null),
      ['SKU', skuFormula, '售出 SKU 数', '在架总 SKU 数', null, '现代渠道 KA'],
    );
    const compared = compareMetricSides(left, right);
    assert.equal(compared.denominatorDiffers, true);
    assert.equal(compared.ratioHintDiffers, false);
    assert.equal(compared.dimensions.length, 7);
    assert.equal(compared.missingFields, 2);
    assert.match(compared.notice, /不推定两种口径可直接对比/u);
    assert.equal(left.evidences.find(({ quote }) => quote === storeFormula)?.start, a.indexOf(storeFormula));
    assert.equal(right.evidences.find(({ quote }) => quote === skuFormula)?.start, b.indexOf(skuFormula));
    assertRanges(left, a);
    assertRanges(right, b);
  }
});

test('F1-03 preserves pure ratio wording and rejects date, URL and incompatible formula candidates', () => {
  const a = '按售出商品的门店占比计算';
  const b = '按售出 SKU 占比计算';
  const x = parseMetricSide(origin('raw', 'A'), a + '\n发布日期：2026/12/18、12/18\n网址：https://example.com/a/b');
  const y = parseMetricSide(origin('raw', 'B'), b);
  assert.equal(x.fields.formula?.value, a);
  assert.equal(y.fields.formula?.value, b);
  for (const side of [x, y]) {
    assert.equal(side.fields.numerator, null);
    assert.equal(side.fields.denominator, null);
    assert(side.ratioHint);
  }
  const comparison = compareMetricSides(x, y);
  assert.equal(comparison.denominatorDiffers, false);
  assert.equal(comparison.ratioHintDiffers, true);
  assert.equal(comparison.dimensions.find(({ key }) => key === 'denominator')?.state, 'incomplete');
  for (const [wording, denominator] of [
    ['分母：全部门店', '全部门店'],
    ['以铺货门店为分母', '铺货门店'],
    ['占铺货商品的比例', '铺货商品'],
    ['已售商品 ÷ 全部商品', '全部商品'],
    ['已售商品 除以 全部商品', '全部商品'],
  ])
    assert.equal(parseMetricSide(origin('raw', 'A'), wording!).fields.denominator?.value, denominator);
  const conflict = parseMetricSide(origin('wiki', 'A'), '## 定义\n' + storeFormula + '\n## 计算方式\n' + skuFormula);
  for (const key of ['formula', 'numerator', 'denominator'] as const) assert.equal(conflict.fields[key], null);
  assert.match(conflict.conflictNote ?? '', /手工框选/u);
});

test('F1-03 slash-delimited channel, subject and metadata leave pure ratios incomplete', () => {
  for (const kind of ['raw', 'wiki'] as const) {
    const heading = kind === 'wiki' ? '## 计算方式\n' : '';
    const a = heading + '按售出商品的门店占比计算\n渠道：KA/便利店\n统计对象：门店/SKU\n周期：月度/季度';
    const b =
      heading +
      [
        '按售出 SKU 占比计算',
        '渠道：KA/商超',
        '门店/SKU',
        'KA / 便利店',
        '适用范围：线下/线上',
        '数据来源：系统A/系统B',
        '备注：订货数 / 铺货总数',
        '作者：团队甲/团队乙',
        '日期：2026/12/18',
        '链接：https://example.com/a/b',
      ].join('\n');
    const left = parseMetricSide(origin(kind, 'A'), a);
    const right = parseMetricSide(origin(kind, 'B'), b);
    for (const item of [left, right]) {
      assert.equal(item.fields.denominator, null);
      assert.equal(item.fields.numerator, null);
    }
    assert.equal(left.fields.subject?.value, '门店/SKU');
    assert.equal(left.fields.period?.value, '月度/季度');
    assert.equal(left.fields.channel?.value, 'KA/便利店');
    assert.equal(right.fields.channel?.value, 'KA/商超');
    const comparison = compareMetricSides(left, right);
    assert.equal(comparison.denominatorDiffers, false);
    assert.equal(comparison.ratioHintDiffers, true);
    assert.equal(comparison.dimensions.find(({ key }) => key === 'denominator')?.state, 'incomplete');
    assertRanges(left, a);
    assertRanges(right, b);
  }
});

test('F1-03 ignores backtick and tilde fences in Raw and Wiki and preserves offsets after them', () => {
  const ticks = String.fromCharCode(96).repeat(3);
  const body = [
    '📦原文',
    ticks + 'md',
    '分母：代码段误入',
    ticks,
    '~~~md',
    '分母：代码段误入',
    '~~~',
    '渠道：门店',
  ].join('\r\n');
  for (const kind of ['raw', 'wiki'] as const) {
    const document = kind === 'wiki' ? '## 计算方式\r\n' + body : body;
    const parsed = parseMetricSide(origin(kind, 'A'), document);
    assert.equal(parsed.fields.denominator, null);
    assert.equal(parsed.fields.channel?.value, '门店');
    assert.equal(parsed.fields.channel?.start, document.indexOf('渠道'));
    assertRanges(parsed, document);
  }
});

test('F1-03 preserves explicit formula text and exact operand spans with a trailing 100% multiplier', () => {
  for (const kind of ['raw', 'wiki'] as const) {
    const heading = kind === 'wiki' ? '## 计算方式\n' : '';
    for (const operator of ['×', '*', 'x']) {
      for (const lead of ['动销率 = ', '动销率＝', '公式：', '计算方式：']) {
        const formula = '售出门店 / 总门店 ' + operator + ' 100%';
        const body = heading + '📦原文\n' + lead + formula;
        const parsed = parseMetricSide(origin(kind, 'A'), body);
        const expectedFormula = lead.startsWith('动销率') ? lead + formula : formula;
        assert.equal(parsed.fields.formula?.value, expectedFormula);
        assert.equal(parsed.fields.numerator?.value, '售出门店');
        assert.equal(parsed.fields.denominator?.value, '总门店');
        assert.equal(parsed.fields.denominator?.start, body.indexOf('总门店'));
        assertRanges(parsed, body);
      }
    }
  }
});

test('F1-03 reports conflicting equals and metric-colon formulas as incomplete in Raw and Wiki', () => {
  const first = '动销率 = 售出门店 / 总门店 × 100%';
  const second = '动销率：售出 SKU / 总 SKU × 100%';
  for (const kind of ['raw', 'wiki'] as const) {
    const prefix = (kind === 'wiki' ? '## 计算方式\r\n' : '') + '📦原文\r\n';
    const body = prefix + first + '\r\n' + second;
    const mixed = parseMetricSide(origin(kind, 'A'), body);
    const single = parseMetricSide(origin(kind, 'B'), prefix + first);
    const comparison = compareMetricSides(mixed, single);
    for (const key of ['formula', 'numerator', 'denominator'] as const) {
      assert.equal(mixed.fields[key], null);
      assert(single.fields[key], key);
      assert.equal(comparison.dimensions.find((dimension) => dimension.key === key)?.state, 'incomplete');
    }
    assert.match(mixed.conflictNote ?? '', /公式.*分子.*分母/u);
    for (const formula of [first, second]) assert(mixed.evidences.some((entry) => entry.quote === formula));
    assertRanges(mixed, body);

    const colonBody = prefix + second;
    const colon = parseMetricSide(origin(kind, 'B'), colonBody);
    assert.equal(colon.fields.formula?.value, second);
    assert.equal(colon.fields.numerator?.value, '售出 SKU');
    assert.equal(colon.fields.numerator?.start, colonBody.indexOf('售出 SKU'));
    assert.equal(colon.fields.denominator?.value, '总 SKU');
    assertRanges(colon, colonBody);
  }
});

test('F1-03 extracts standalone percentage formulas in Raw and Wiki without an equals sign', () => {
  for (const kind of ['raw', 'wiki'] as const) {
    const prefix = (kind === 'wiki' ? '## 计算方式\r\n' : '') + '📦原文\r\n';
    for (const multiplier of ['× 100%', '* 100%', 'x 100%', '×100%']) {
      const formula = '售出门店数 / 总门店数 ' + multiplier;
      for (const lead of ['', '门店口径：']) {
        const body = prefix + lead + formula;
        const parsed = parseMetricSide(origin(kind, 'A'), body);
        assert.equal(parsed.fields.formula?.value, lead + formula);
        assert.equal(parsed.fields.formula?.start, prefix.length);
        assert.equal(parsed.fields.numerator?.value, '售出门店数');
        assert.equal(parsed.fields.numerator?.start, body.indexOf('售出门店数'));
        assert.equal(parsed.fields.denominator?.value, '总门店数');
        assert.equal(parsed.fields.denominator?.start, body.indexOf('总门店数'));
        assertRanges(parsed, body);
      }
    }
  }
});

test('F1-03 recognizes bare division in Wiki calculation headings without admitting excluded paragraphs', () => {
  const formula = '售出门店数 / 总门店数';
  for (const heading of ['## 计算方式', '### 计算方式', '## 定义\n### 计算方式']) {
    const body = heading + '\n' + formula;
    const parsed = parseMetricSide(origin('wiki', 'A'), body);
    assert.equal(parsed.fields.formula?.value, formula);
    assert.equal(parsed.fields.numerator?.value, '售出门店数');
    assert.equal(parsed.fields.denominator?.value, '总门店数');
    assertRanges(parsed, body);
  }
  for (const heading of ['## 常见误区\n### 计算方式', '## 计算方式\n### 人工说明', '## 本次来源整理\n### 计算方式']) {
    const unapproved = parseMetricSide(origin('wiki', 'B'), heading + '\n' + formula + ' ×100%');
    assert.equal(unapproved.fields.denominator, null);
  }
});

test('F1-03 only consumes allowed Wiki sections and source excerpts, including real rendered template shapes', () => {
  const rawId = randomUUID();
  const quote = '分母：总铺货门店数';
  const body = [
    '分母：正文前言误入',
    '# 口径核对',
    '## 定义',
    '统计对象：门店',
    '> 分母：引用误入',
    '待确认。',
    '- AI整理（待核对）：分母：整理误入',
    '- AI草稿经人工修改（待核对）：分母：修改误入',
    '- 人工说明（待核对）：分母：人工误入',
    '- 分析建议：分母：建议误入',
    '### AI整理',
    '#### 来源摘录（人工归位）',
    '分母：被排除祖先误入',
    '## 计算方式',
    '#### 人工说明',
    '分母：说明误入',
    '##### 补充',
    '分母：说明子段误入',
    '## 适用范围',
    '周期：月度',
    '## 如何解读',
    '分母：普通解读误入',
    '- 来源摘录（用户归位）：渠道：现代渠道（证据 e2）',
    '## 数据来源',
    '~~~md',
    '## 来源事实',
    '分母：代码段误入',
    '~~~',
    '## 本次来源整理',
    '### 计算方式',
    '#### 来源摘录（人工归位）',
    '- 证据 e1 · Raw ' + rawId + ' [2, ' + (2 + quote.length) + ')',
    quote,
    ...['常见误区', '相关指标', 'AI 整理', 'AI 推断', '待确认问题', '关联', '来源', '来源证据'].flatMap((heading) => [
      '## ' + heading,
      '分母：' + heading + '误入',
    ]),
  ].join('\r\n');
  const result = parseMetricSide(origin('wiki', 'A'), body, {
    raws: [
      { id: rawId, title: '原始材料', body: '📦' + quote },
      { id: 'other', title: '同句材料', body: quote },
    ],
  });
  assert.equal(result.fields.denominator?.value, '总铺货门店数');
  assert.equal(result.fields.period?.value, '月度');
  assert.equal(result.fields.subject?.value, '门店');
  assert.equal(result.fields.channel?.value, '现代渠道');
  assert.equal(result.conflictNote, undefined);
  assert.equal(result.evidences.find((item) => item.quote === quote)?.rawOrigin?.start, 2);
  assertRanges(result, body);
  const rendered =
    '## 来源事实\n- ' +
    storeFormula +
    '（证据 e1）\n## 计算方式\n- 来源摘录（用户归位）：' +
    storeFormula +
    '（证据 e1）';
  const parsed = parseMetricSide(origin('wiki', 'A'), rendered);
  assert.equal(parsed.fields.denominator?.value, '总铺货门店数');
  assert.equal(parsed.evidences.filter((item) => item.quote === storeFormula).length, 2);
  assertRanges(parsed, rendered);
  assert.equal(parseMetricSide(origin('wiki', 'A'), skuBody).fields.denominator?.value, '在架总 SKU 数');
});

test('F1-03 uses exact UTF-16 manual slices, keeps ambiguous citations on Wiki and leaves disk bytes intact', async (t) => {
  const root = await tempRoot(t);
  const quote = '📦重复引文';
  const body = '📌\n  ' + quote + ' \r\n隔开\n' + quote;
  const rawFile = path.join(root, 'raw.md'),
    wikiFile = path.join(root, 'wiki.md');
  await Promise.all([writeFile(rawFile, quote), writeFile(wikiFile, body)]);
  const before = await Promise.all([readFile(rawFile), readFile(wikiFile)]);
  const raws = [
    { id: 'raw-a', title: '材料甲', body: await readFile(rawFile, 'utf8') },
    { id: 'raw-b', title: '材料乙', body: quote },
  ];
  const wiki = parseMetricSide(origin('wiki', 'A'), await readFile(wikiFile, 'utf8'), { raws });
  for (const [start, end] of [
    [-1, 3],
    [2.5, 8],
    [0, Infinity],
    [8, 8],
    [0, body.length + 1],
    [3, 5],
  ])
    assert.throws(() => applyManualField(wiki, 'subject', start!, end!, body), {
      code: 'METRIC_MANUAL_SELECTION_INVALID',
    });
  const first = body.indexOf(quote),
    second = body.lastIndexOf(quote);
  let selected = applyManualField(wiki, 'subject', first - 2, first + quote.length + 2, body, { raws });
  selected = applyManualField(selected, 'evidence', second, body.length, body, { raws });
  selected = applyManualField(selected, 'evidence', second, body.length, body, { raws });
  assert.deepEqual(selected.fields.subject, {
    value: quote,
    quote,
    origin: 'manual',
    start: first,
    end: first + quote.length,
  });
  assert.deepEqual(
    selected.evidences.map(({ start }) => start),
    [first, second],
  );
  for (const item of selected.evidences) {
    assert.equal(item.rawOrigin, undefined);
    assert.deepEqual(
      item.rawCandidates,
      raws.map(({ id, title }) => ({ id, title })),
    );
  }
  const repeatedRaw = applyManualField(wiki, 'evidence', second, body.length, body, { raws: [{ ...raws[0]!, body }] });
  assert.equal(repeatedRaw.evidences[0]?.rawOrigin, undefined);
  assert.deepEqual(repeatedRaw.evidences[0]?.rawCandidates, [{ id: 'raw-a', title: '材料甲' }]);
  const restored = restoreManualSide(wiki, body, { body, auto: wiki, current: selected }, { raws: [raws[1]!] });
  assert(restored.evidences.every(({ rawOrigin }) => rawOrigin?.id === 'raw-b' && rawOrigin.start === 0));
  assertRanges(selected, body);
  assert.equal(clearManualField(selected, 'subject').fields.subject, null);
  assert.deepEqual(await Promise.all([readFile(rawFile), readFile(wikiFile)]), before);
});

test('F1-02 authoritative HTTP visibility denies meetings, malformed origins and recursive Wiki derivations', async (t) => {
  const root = await tempRoot(t);
  const raws = new RawStore(root),
    wiki = new WikiStore(root, raws);
  await Promise.all([raws.initialize(), wiki.initialize()]);
  const meetingOrigin = {
    kind: 'meeting',
    meeting_id: randomUUID(),
    import_id: randomUUID(),
    original_sha256: 'a'.repeat(64),
    registered_confidentiality: 'Restricted',
    processing_policy: 'meeting_local_only',
  } as const;
  const plain = await raws.create({ ...rawInput, tags: [], title: '可见材料', body: storeBody });
  const malformed = await raws.create({ ...rawInput, tags: [], title: '哨兵 非法来源', body: '哨兵 原文' });
  const revoked = await raws.create({ ...rawInput, tags: [], title: '哨兵 撤权材料', body: '哨兵 撤权原文' });
  const missing = await raws.create({ ...rawInput, tags: [], title: '哨兵 缺失材料', body: '哨兵 缺失原文' });
  const { record: meeting } = await raws.createMeetingRegistration({
    id: randomUUID(),
    title: '哨兵 会议',
    body: '哨兵 会议正文',
    importedAt: '2026-12-18T00:00:00Z',
    sourceName: '离线合成',
    tags: [],
    origin: meetingOrigin,
  });
  const rawFiles = await readdir(path.join(root, 'knowledge', 'raw'), { recursive: true });
  const rawPath = (id: string) =>
    path.join(
      root,
      'knowledge',
      'raw',
      rawFiles.find((file) => file.includes(id))!,
    );
  const changeOrigin = async (id: string, value: unknown) => {
    const file = rawPath(id);
    await writeFile(file, (await readFile(file, 'utf8')).replace(/^---\r?\n/u, '---\n' + yaml.dump({ origin: value })));
  };
  await changeOrigin(malformed.id, { kind: 'meeting' });
  const good = await wiki.create({ ...wikiInput, title: '可见指标', body: storeBody, sources: [plain.id] });
  const savePage = async (title: string, patch: Partial<WikiRecord>) => {
    const page = {
      ...good,
      title: '哨兵 ' + title,
      body: '哨兵 ' + title + ' 正文',
      sources: [],
      id: randomUUID(),
      ...patch,
    };
    await writeFile(path.join(root, 'knowledge', 'wiki', page.id + '.md'), wiki.pageContent(page));
    return page;
  };
  const basis = await savePage('依据 Wiki', { sources: [revoked.id] });
  const answer = await savePage('问答派生', {
    answerDerivations: [
      {
        answerId: randomUUID(),
        answerRevision: 1,
        wikiIds: [basis.id],
        rawIds: [],
        manualWikiIds: [],
        containsInference: false,
      },
    ],
  });
  const inspection = await savePage('巡检二级派生', {
    inspectionDerivations: [
      {
        inspectionId: randomUUID(),
        findingIds: [randomUUID()],
        wikiIds: [answer.id],
        rawIds: [],
        manualWikiIds: [],
      },
    ],
  });
  const pdf = await savePage('PDF 派生', {
    pdfDerivations: [
      {
        rawId: meeting.id,
        assetId: randomUUID(),
        assetSha256: sha('pdf'),
        basisDigest: sha('basis'),
        startPage: 1,
        endPage: 1,
        pageCount: 1,
        evidence: [],
      },
    ],
  });
  const bad = await savePage('非法来源 Wiki', { sources: [malformed.id] });
  const absent = await savePage('缺失来源 Wiki', { sources: [missing.id] });
  await rm(rawPath(missing.id));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(FMCG_LLM_|EMBEDDING_)/u.test(key)));
  const child = fork('server/index.ts', [], {
    silent: true,
    windowsHide: true,
    env: { ...env, FMCG_DATA_DIR: root, FMCG_PORT: '0', FMCG_LLM_CONFIG_FILE: path.join(root, 'absent.env') },
    execArgv: ['--import', 'tsx', '--import', new URL('../scripts/core02-edge-port.mjs', import.meta.url).href],
  });
  child.stdout?.resume();
  child.stderr?.resume();
  const exit = once(child, 'exit');
  try {
    const [ready] = await Promise.race([
      once(child, 'message'),
      exit.then(() => assert.fail('server exited during startup')),
    ]);
    const base = 'http://127.0.0.1:' + (ready as { port: number }).port + '/api';
    const get = async (route: string, status: number, allowSentinel = false) => {
      const response = await fetch(base + route);
      assert.equal(response.status, status, route);
      assert.equal(response.headers.get('cache-control'), 'no-store', route);
      const text = await response.text();
      if (!allowSentinel) assert.doesNotMatch(text, /哨兵/u, route);
      return text;
    };
    await get('/wiki/' + inspection.id, 200, true);
    await changeOrigin(revoked.id, meetingOrigin);
    const rawCatalog = await get('/workspace/search-summary', 200);
    const wikiCatalog = await get('/wiki?summary=true', 200);
    assert(rawCatalog.includes(plain.id));
    assert(wikiCatalog.includes(good.id));
    for (const item of [meeting, malformed, revoked]) {
      assert(!rawCatalog.includes(item.id));
      await get('/raw/' + item.id + '?inspector=true', 403);
    }
    for (const page of [basis, answer, inspection, pdf, bad, absent]) {
      assert(!wikiCatalog.includes(page.id));
      await get('/wiki/' + page.id, page === absent ? 409 : 403);
    }
  } finally {
    child.kill();
    await exit;
  }
});
