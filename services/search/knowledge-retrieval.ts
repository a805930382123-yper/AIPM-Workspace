import { assertRawNotMeeting } from '../meeting/source-policy.ts';
import { retrieveKnowledgeContextDetailed, type RetrievedKnowledgeContext } from '../llm/knowledge-maintenance.ts';
import path from 'node:path';
import { hasEditedPdfBody, type RawRecord, type RawStore } from '../raw/store.ts';
import { isRecord, readStoredNote } from '../raw/notes.ts';
import { readJsonRecord } from '../storage/files.ts';
import { assertWikiSourcesAllowed, knowledgeRoots } from '../wiki/source-lineage.ts';
import type { WikiRecord, WikiStore } from '../wiki/store.ts';
import { chunkWikiPage } from './chunking.ts';
import { defaultKnowledgeScope, type KnowledgeScope, type UnifiedRetrievalHit } from './raw-index.ts';
import { chunkRaw } from './raw-chunking.ts';
import { buildFtsQuery, tokenizeForFts } from './tokenizer.ts';

export type KnowledgeScopeFilter = {
  preset?: 'all' | 'custom';
  scopeTypes?: KnowledgeScope['scopeType'][];
  entityRefs?: string[];
  categories?: string[];
  rawIds?: string[];
  wikiIds?: string[];
};
const scopeTypes = ['industry', 'company', 'customer_project', 'personal', 'unclassified'];
const filterKeys = ['scopeTypes', 'entityRefs', 'categories', 'rawIds', 'wikiIds'] as const;
export const defaultAnswerScope: KnowledgeScopeFilter = { preset: 'all' };
export const hasAnswerScope = (scope?: KnowledgeScopeFilter) =>
  !!scope && filterKeys.some((key) => scope[key] !== undefined);
export const normalizeScopeText = (text: string) => text.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');
const entityKey = (text: string) => normalizeScopeText(text).replace(/^(客户|项目|品牌|经销商)\s+/u, '$1');
const validWords = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length <= 100 &&
  value.every(
    (item: unknown) => typeof item === 'string' && !!item.trim() && item.length <= 160 && !/[\r\n]/u.test(item),
  );
export function validAnswerScope(value: unknown): value is KnowledgeScopeFilter {
  return (
    isRecord(value) &&
    Object.keys(value).every((key) => key === 'preset' || filterKeys.some((field) => field === key)) &&
    (value.preset === undefined || value.preset === 'all' || value.preset === 'custom') &&
    filterKeys.every((key) => {
      const field = value[key];
      return (
        field === undefined ||
        (validWords(field) &&
          field.every((item) =>
            key === 'rawIds' || key === 'wikiIds'
              ? /^[a-f0-9-]{36}$/iu.test(item)
              : key !== 'scopeTypes' || scopeTypes.includes(item),
          ))
      );
    })
  );
}
export function canonicalAnswerScope(scope: KnowledgeScopeFilter): KnowledgeScopeFilter {
  const result: KnowledgeScopeFilter = { preset: hasAnswerScope(scope) ? 'custom' : (scope.preset ?? 'all') };
  for (const key of filterKeys) {
    if (scope[key] === undefined) continue;
    const values = [...new Set(scope[key].map(key === 'entityRefs' ? entityKey : normalizeScopeText))].sort();
    Object.assign(result, { [key]: values });
  }
  return result;
}

// Follow the WK03 explicit entity patterns. Unknown or conflicting identifications are
// insufficient for a customer filter. Bound ASCII suffixes so 客户A cannot match 客户AB.
const suffixEntity =
  /(客户|项目|品牌|经销商)[ \t]*(?:[「『“"]([^」』”"\r\n]{1,60})[」』”"]|[:：][ \t]*([\p{L}\p{N}_-]{1,60})|([a-z][a-z0-9_-]{0,24}|[甲乙丙丁戊己庚辛壬癸]|[0-9]+)(?:号)?(?![a-z0-9_-])|([零〇一二两三四五六七八九十百千]+)(?=号|[^\p{L}\p{N}]|$))/giu;
const prefixEntity =
  /(?<![a-z0-9_-])([a-z][a-z0-9_-]{0,24}|[甲乙丙丁戊己庚辛壬癸]|[0-9]+)[ \t]*(客户|项目|品牌|经销商)/giu;
const orgSuffix =
  '(?:集团|公司|商贸|超市|零售|连锁|百货|便利|卖场|药房|电商|控股|实业|食品|饮料|乳业|日化|科技|贸易|代理)';
const chineseOrgAfterKind = new RegExp(`(客户|项目|品牌|经销商)[ \\t]*([\\p{Script=Han}]{1,14}${orgSuffix})`, 'gu');
const chineseWordAfterKind =
  /(客户|项目|品牌|经销商)[ \t]*([\p{Script=Han}]{2,12})(?=(?:[ \t]*\([^()\r\n]{1,16}\))?(?:[^\p{Script=Han}]|$))/gu;
const standaloneChineseOrg = new RegExp(`(?<![\\p{Script=Han}])([\\p{Script=Han}]{2,12}${orgSuffix})`, 'gu');
const genericEntityWords = new Set([
  '订货',
  '调研',
  '规则',
  '需求',
  '服务',
  '管理',
  '流程',
  '返利',
  '对比',
  '对照',
  '复盘',
  '列表',
  '库存',
  '采购',
  '审批',
  '体验',
  '项目',
  '分类',
  '名称',
  '身份',
  '范围',
  '资料',
  '信息',
  '记录',
  '分析',
  '方案',
  '策略',
  '手册',
  '说明',
  '介绍',
  '背景',
  '情况',
  '问题',
  '痛点',
  '机会',
  '数据',
  '指标',
  '体系',
  '模式',
  '合同',
  '协议',
  '政策',
  '价格',
  '费用',
  '账期',
  '结算',
  '核对',
  '盘点',
  '支持',
  '覆盖',
  '能力',
  '差异',
  '合作',
  '关系',
  '拜访',
  '维护',
  '开发',
  '拓展',
  '增长',
  '留存',
  '分层',
  '画像',
  '权益',
  '营销',
  '活动',
  '促销',
  '推广',
  '运营',
  '转型',
  '升级',
  '数字化',
  '系统',
  '平台',
  '工具',
  '应用',
  '场景',
  '实践',
  '案例',
  '样本',
  '测试',
  '独有',
  '专属',
  '内部',
  '重点',
  '核心',
  '普通',
  '一般',
  '通用',
  '主要',
  '全部',
  '所有',
  '单个',
  '多个',
  '不同',
  '其他',
  '既有',
  '历史',
  '当前',
  '新增',
  '已有',
  '目标',
  '相关',
  '对应',
  '指定',
  '未分类',
  '待分类',
  '经营',
  '首单',
  '起订',
  '入库',
  '同步',
  '报价',
  '渠道',
  '商品',
  '动销',
  '终端',
  '门店',
  '品牌',
  '客户',
  '经销商',
  '之间',
  '如何',
  '怎样',
  '哪些',
  '什么',
  '是否',
  '可以',
  '需要',
  '应该',
  '适合',
  '每周',
  '每月',
  '每日',
  '年度',
  '季度',
  '规范',
  '指南',
  '纪要',
  '详情',
  '摘要',
  '清单',
  '模板',
  '标准',
  '口径',
  '规则',
  '情况',
]);
const genericOrgNames = new Set([
  '本公司',
  '贵公司',
  '某公司',
  '该公司',
  '母公司',
  '子公司',
  '分公司',
  '总公司',
  '大公司',
  '小公司',
  '快消公司',
  '食品公司',
  '饮料公司',
  '品牌公司',
  '合作公司',
  '公司业务',
  '大集团',
  '某集团',
  '该集团',
  '大型超市',
  '连锁超市',
  '小型超市',
  '大型连锁',
  '连锁门店',
  '现代零售',
  '传统零售',
  '新零售',
  '快消零售',
  '综合电商',
  '兴趣电商',
  '即时零售',
]);
function isGenericChinesePhrase(word: string) {
  if (genericEntityWords.has(word)) return true;
  const parts = Array.from(segmenter.segment(word), ({ segment }) => segment).filter((s) => /\p{Script=Han}/u.test(s));
  return parts.length > 0 && parts.every((part) => genericEntityWords.has(part));
}
const clauseEndFollow = /^[ \t]*(?:[。；，、！？;!?]|$)/u;
const genericParticleWords = new Set([
  '的',
  '与',
  '和',
  '及',
  '或',
  '是',
  '在',
  '等',
  '都',
  '也',
  '就',
  '均',
  '须',
  '需',
  '仅',
  '只',
]);
const entityKindToken = /(客户|项目|品牌|经销商)/gu;
function analyzeEntities(text: string) {
  const normalized = text.normalize('NFKC');
  const found = new Set<string>();
  const claimedKinds: Array<[number, number]> = [];
  const claimedOrgSpans: Array<[number, number]> = [];
  const overlaps = (spans: Array<[number, number]>, start: number, end: number) =>
    spans.some(([s, e]) => start < e && end > s);
  for (const match of normalized.matchAll(suffixEntity)) {
    const [, kind, quoted, label, code, ordinal] = match;
    found.add(entityKey(kind + (quoted ?? label ?? code ?? ordinal)));
    const start = match.index ?? 0;
    claimedKinds.push([start, start + kind.length]);
    claimedOrgSpans.push([start, start + match[0].length]);
  }
  for (const match of normalized.matchAll(chineseOrgAfterKind)) {
    const [, kind, org] = match;
    const start = match.index ?? 0;
    if (overlaps(claimedKinds, start, start + kind.length) || genericOrgNames.has(org)) continue;
    found.add(entityKey(kind + org));
    claimedKinds.push([start, start + kind.length]);
    claimedOrgSpans.push([start, start + match[0].length]);
  }
  for (const match of normalized.matchAll(chineseWordAfterKind)) {
    const [, kind, word] = match;
    const start = match.index ?? 0;
    if (overlaps(claimedKinds, start, start + kind.length) || isGenericChinesePhrase(word)) continue;
    found.add(entityKey(kind + word));
    claimedKinds.push([start, start + kind.length]);
    claimedOrgSpans.push([start, start + match[0].length]);
  }
  for (const match of normalized.matchAll(prefixEntity)) {
    const [, code, kind] = match;
    const kindEnd = (match.index ?? 0) + match[0].length;
    const kindStart = kindEnd - kind.length;
    if (overlaps(claimedKinds, kindStart, kindEnd)) continue;
    found.add(entityKey(kind + code));
    claimedOrgSpans.push([match.index ?? 0, kindEnd]);
  }
  for (const match of normalized.matchAll(standaloneChineseOrg)) {
    const [, org] = match;
    const start = match.index ?? 0;
    if (overlaps(claimedOrgSpans, start, start + org.length) || genericOrgNames.has(org)) continue;
    found.add(entityKey(org));
  }
  let unresolved = false;
  for (const match of normalized.matchAll(entityKindToken)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (overlaps(claimedKinds, start, end)) continue;
    const after = normalized.slice(end);
    if (clauseEndFollow.test(after)) continue;
    const trimmedAfter = after.replace(/^[ \t]+/u, '');
    const firstWord = Array.from(segmenter.segment(trimmedAfter), ({ segment }) => segment)[0] ?? '';
    if (firstWord.length === 1 && genericParticleWords.has(firstWord)) continue;
    const hanRun = trimmedAfter.match(/^\p{Script=Han}+/u)?.[0] ?? '';
    if (hanRun) {
      const words = Array.from(segmenter.segment(hanRun), ({ segment }) => segment);
      const head = words.slice(
        0,
        words.findIndex((w) => w.length === 1 && genericParticleWords.has(w)) === -1
          ? words.length
          : words.findIndex((w) => w.length === 1 && genericParticleWords.has(w)),
      );
      if (head.length > 0 && head.every((word) => isGenericChinesePhrase(word))) continue;
    }
    unresolved = true;
    break;
  }
  return { found, unresolved };
}
function entityClues(text: string) {
  return analyzeEntities(text).found;
}
export function explicitCustomerClues(text: string) {
  const normalized = text.normalize('NFKC');
  const names = new Set<string>();
  const add = (kind: string, label: string) => {
    const name = normalizeScopeText(label);
    if (name && (kind === '客户' || kind === '经销商')) names.add(name);
  };
  for (const [, kind, quoted, label, code, ordinal] of normalized.matchAll(suffixEntity)) {
    add(kind, quoted ?? label ?? code ?? ordinal);
  }
  for (const [, kind, org] of normalized.matchAll(chineseOrgAfterKind)) {
    if (!genericOrgNames.has(org)) add(kind, org);
  }
  for (const [, code, kind] of normalized.matchAll(prefixEntity)) add(kind, code);
  return names;
}
function hasUnresolvedEntity(text: string) {
  return analyzeEntities(text).unresolved;
}
export const hasNamedAnswerEntity = (text: string) => entityClues(text).size > 0;
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
function mentions(text: string, key: string, boundaries: () => Set<number>) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/^(客户|项目|品牌|经销商)/u, '$1\\s*');
  if (/^[a-z0-9]/iu.test(key) || /[a-z0-9]$/iu.test(key))
    return new RegExp('(?<![a-z0-9_-])' + escaped + '(?![a-z0-9_-])', 'iu').test(text.normalize('NFKC'));
  for (const match of text.matchAll(new RegExp(escaped, 'giu'))) {
    const offsets = boundaries();
    if (offsets.has(match.index) && offsets.has(match.index + match[0].length)) return true;
  }
  return false;
}

export async function storedScope(raws: Pick<RawStore, 'root'>, rawId: string) {
  return readJsonRecord(
    raws.root,
    path.join(raws.root, 'state', 'knowledge-scope', rawId + '.json'),
    (value): value is KnowledgeScope =>
      isRecord(value) &&
      scopeTypes.some((type) => type === value.scopeType) &&
      typeof value.confirmed === 'boolean' &&
      (value.entityRef === undefined || typeof value.entityRef === 'string'),
  );
}

export async function inspectAnswerScope(wiki: WikiStore, raws: RawStore, scope: KnowledgeScopeFilter) {
  const [rawRecords, pages] = await Promise.all([raws.list(), wiki.allRecords()]);
  const rawEntries = new Map<
    string,
    { raw: RawRecord; stored?: KnowledgeScope; metadata: string; entityText: string }
  >();
  const wikiEntries = new Map<string, { metadata: string; entityText: string; page: WikiRecord }>();
  const keys = new Set(scope.entityRefs ?? []);
  const metaOf = (page: WikiRecord) => [page.title, ...page.tags, ...page.aliases, page.category].join('\n');
  for (const raw of rawRecords) {
    try {
      assertRawNotMeeting(raw);
    } catch {
      continue;
    }
    const stored = await storedScope(raws, raw.id).catch(() => null);
    if (stored === null) continue;
    const metadata = [raw.title, raw.sourceName, ...raw.tags].join('\n');
    const entityText = metadata + '\n' + raw.body;
    entityClues(entityText).forEach((key) => keys.add(key));
    if (stored?.entityRef) keys.add(entityKey(stored.entityRef));
    rawEntries.set(raw.id, { raw, stored, metadata, entityText });
  }
  for (const page of pages) {
    try {
      await assertWikiSourcesAllowed(wiki, raws, page);
    } catch {
      continue;
    }
    const metadata = metaOf(page);
    const entityText = metadata + '\n' + page.body;
    entityClues(entityText).forEach((key) => keys.add(key));
    wikiEntries.set(page.id, { metadata, entityText, page });
  }
  const entities = (text: string) => {
    const normalized = text.normalize('NFKC');
    const found = entityClues(normalized);
    let offsets: Set<number> | undefined;
    for (const key of keys) {
      if (
        !found.has(key) &&
        mentions(
          normalized,
          key,
          () =>
            (offsets ??= new Set([
              ...Array.from(segmenter.segment(normalized), ({ index }) => index),
              normalized.length,
            ])),
        )
      )
        found.add(key);
    }
    return found;
  };
  const matches = (key: 'scopeTypes' | 'entityRefs' | 'categories' | 'rawIds' | 'wikiIds', value: string) =>
    scope[key] === undefined || (scope[key] as string[]).includes(value);
  const rawAllowed = new Map<string, { raw: RawRecord; scope: KnowledgeScope }>();
  const lineageAllowed = new Set<string>();
  for (const { raw, stored, metadata, entityText } of rawEntries.values()) {
    const identities = entities(entityText);
    const metadataEntities = entities(metadata);
    if (stored?.entityRef) identities.add(entityKey(stored.entityRef));
    const [entity] = identities;
    const identified =
      identities.size === 1 &&
      !hasUnresolvedEntity(entityText) &&
      ((stored?.confirmed && !!stored.entityRef) || metadataEntities.has(entity) || entityClues(raw.body).has(entity));
    const tagScopes = new Set(
      raw.tags.flatMap((tag) => {
        const value = normalizeScopeText(tag).replace(/^scope:\s*/u, '');
        return scopeTypes.filter((type): type is KnowledgeScope['scopeType'] => type === value);
      }),
    );
    const inferredType = identified ? 'customer_project' : tagScopes.size === 1 ? [...tagScopes][0] : 'unclassified';
    const effectiveType = stored && stored.scopeType !== 'unclassified' ? stored.scopeType : inferredType;
    const categories = [
      raw.sourceType,
      ...raw.tags,
      ...(identified ? [entity.startsWith('经销商') ? 'distributor' : 'customer'] : []),
    ];
    if (
      !matches('rawIds', raw.id) ||
      !matches('scopeTypes', effectiveType) ||
      (scope.entityRefs !== undefined && !(identified && matches('entityRefs', entity)))
    )
      continue;
    lineageAllowed.add(raw.id);
    if (
      scope.categories === undefined ||
      categories.some((category) => matches('categories', normalizeScopeText(category)))
    )
      rawAllowed.set(raw.id, {
        raw,
        scope: {
          ...defaultKnowledgeScope,
          ...stored,
          scopeType: effectiveType,
          ...(identified ? { entityRef: entity } : {}),
        },
      });
  }
  const wikiAllowed = new Map<string, Awaited<ReturnType<typeof answerWikiRoots>>>();
  for (const { page, metadata, entityText } of wikiEntries.values()) {
    if (!matches('wikiIds', page.id)) continue;
    let lineage: Awaited<ReturnType<typeof answerWikiRoots>>;
    try {
      lineage = await answerWikiRoots(wiki, raws, page);
    } catch {
      continue;
    }
    if (scope.rawIds !== undefined && (!lineage.rootRawIds.length || lineage.manualWikiIds.length)) continue;
    if (!lineage.rootRawIds.every((id) => lineageAllowed.has(id))) continue;
    // A category can be established by the Wiki itself even if its Raw tags are missing.
    if (!matches('categories', normalizeScopeText(page.category))) continue;
    if (scope.entityRefs !== undefined) {
      const ids = entities(entityText);
      if (hasUnresolvedEntity(entityText) || [...ids].some((key) => !matches('entityRefs', key))) continue;
      const manual = lineage.manualWikiIds.map((id) => wikiEntries.get(id));
      if (
        manual.some(
          (entry) =>
            !entry ||
            hasUnresolvedEntity(entry.entityText) ||
            ![...entities(entry.metadata)].some((key) => matches('entityRefs', key)) ||
            [...entities(entry.entityText)].some((key) => !matches('entityRefs', key)),
        )
      )
        continue;
      if (!lineage.rootRawIds.length && ![...entities(metadata)].some((key) => matches('entityRefs', key))) continue;
    }
    if (!lineage.rootRawIds.length && scope.scopeTypes !== undefined) {
      const inferred = entities(metadata).size
        ? 'customer_project'
        : page.category === 'company_business'
          ? 'company'
          : page.category === 'industry_basics'
            ? 'industry'
            : 'unclassified';
      if (!matches('scopeTypes', inferred)) continue;
    }
    wikiAllowed.set(page.id, lineage);
  }
  const wikiRoots = new Set([...wikiAllowed.values()].flatMap(({ rootRawIds }) => rootRawIds));
  const rawDirect =
    scope.wikiIds === undefined || scope.rawIds !== undefined
      ? rawAllowed
      : new Map<string, { raw: RawRecord; scope: KnowledgeScope }>();
  const allowedEntities = new Set(
    scope.entityRefs ?? [
      ...[...rawEntries.values()]
        .filter(({ raw }) => wikiRoots.has(raw.id))
        .flatMap(({ entityText }) => [...entities(entityText)]),
      ...[...rawDirect.values()].flatMap(({ scope }) => (scope.entityRef ? [scope.entityRef] : [])),
      ...[...wikiEntries.values()]
        .filter(({ page }) => wikiAllowed.has(page.id))
        .flatMap(({ metadata }) => [...entities(metadata)]),
    ],
  );
  // Reuse exact, distinctive clauses as privacy signals for pasted history that omitted
  // the customer's name. A clause also present in an allowed source is not a signal.
  const allowedText = [...rawEntries.values()]
    .filter(({ raw }) => rawDirect.has(raw.id) || wikiRoots.has(raw.id))
    .map(({ raw }) => normalizeScopeText(raw.body))
    .concat(
      [...wikiEntries.values()]
        .filter(({ page }) => wikiAllowed.has(page.id))
        .map(({ page }) => normalizeScopeText(page.body)),
    );
  const outsideRaws = [...rawEntries.values()].filter(({ raw, stored, entityText }) => {
    const rawEntities = entities(entityText);
    if (stored?.entityRef) rawEntities.add(entityKey(stored.entityRef));
    if ([...rawEntities].some((key) => !allowedEntities.has(key))) return true;
    return (
      hasAnswerScope(scope) &&
      !rawDirect.has(raw.id) &&
      !wikiRoots.has(raw.id) &&
      stored?.scopeType === 'customer_project'
    );
  });
  const outsideWikis = [...wikiEntries.values()].filter(
    ({ page, entityText }) =>
      !wikiAllowed.has(page.id) && [...entities(entityText)].some((key) => !allowedEntities.has(key)),
  );
  const excludedPassages = new Set<string>();
  const collectExcludedPassages = (sourceText: string) => {
    const segments = [
      ...sourceText.split(/[\r\n。；，、！？:：;!?]+/u),
      ...sourceText.split(/[\r\n。；，、！？:：;!?\s]+/u),
    ];
    for (const clause of segments.map(normalizeScopeText)) {
      if (clause.length >= 8 && clause.length <= 160 && !allowedText.some((body) => body.includes(clause)))
        excludedPassages.add(clause);
    }
  };
  if (hasAnswerScope(scope)) {
    for (const { raw } of outsideRaws) collectExcludedPassages(raw.body);
    for (const { page } of outsideWikis) collectExcludedPassages(page.body);
  }
  const allowedSearchCorpus = [
    ...allowedText,
    ...[...rawEntries.values()]
      .filter(({ raw }) => rawDirect.has(raw.id) || wikiRoots.has(raw.id))
      .map(({ metadata }) => normalizeScopeText(metadata)),
    ...[...wikiEntries.values()]
      .filter(({ page }) => wikiAllowed.has(page.id))
      .map(({ metadata }) => normalizeScopeText(metadata)),
    ...[...allowedEntities],
  ].join('\n');
  const isGroundedHistoryQuestion = (questionText: string) => {
    const clauses = questionText
      .normalize('NFKC')
      .split(/[\r\n。；！？;!?]+/u)
      .map((part) => part.trim())
      .filter(Boolean);
    if (!clauses.length) return true;
    const genericQuestionWord =
      /^(请问|帮我|帮忙|核对|查看|总结|说明|介绍|一下|这个|那个|这里|那里|以及|还有|或者|如果|因为|所以|但是|然后|怎么|为什么|多少|哪些|什么|是否|可以|需要|应该|适合|继续|请继续|展开|详细|再说|还有吗|然后呢|好的|谢谢|基于|根据|结合|针对|关于|对于|通过|使用|进行|提供|实现|支持|包含|存在|产生|导致|避免|确保|保持|保留|增加|减少|提高|降低|优化|改进|调整|更新|修改|删除|新增|创建|保存|导出|导入|恢复|重试|取消|确认|拒绝|拦截|过滤|限制|限定|排除|匹配|识别|解析|提取|生成|整理|维护|关联|引用|定位|跳转|回读|对比|比较|差异|步骤|流程|周期|规则|金额|价格|费用|比例|口径|分母|指标|数据|内容|正文|原文|资料|文档|页面|主题|目录|分类|范围|模式|会话|对话|历史|问题|回答|结论|建议|推断|补充|来源|外部|公开|联网|搜索|检索|失败|成功|完成|状态|进度|版本|时间|原因|缺口|风险|机会|痛点|亮点|特点|优势|劣势|挑战|趋势|现状|背景|目标|方向|方案|策略|计划|任务|事项|工作|业务|行业|快消|公司|企业|品牌|客户|项目|渠道|销售|零售|门店|终端|商品|产品|品类|供应链|履约|库存|订货|补货|盘点|返利|结算|审批|采购|经销商|数字化|自动化|ai|dms)$/iu;
    const genericSingleHan = new Set([
      '的',
      '了',
      '吗',
      '呢',
      '啊',
      '吧',
      '嘛',
      '么',
      '是',
      '在',
      '有',
      '和',
      '与',
      '及',
      '或',
      '为',
      '对',
      '从',
      '按',
      '将',
      '把',
      '被',
      '向',
      '给',
      '由',
      '等',
      '都',
      '也',
      '就',
      '均',
      '可',
      '应',
      '须',
      '需',
      '仅',
      '只',
      '不',
      '无',
      '中',
      '内',
      '上',
      '下',
      '前',
      '后',
      '请',
      '问',
      '看',
      '找',
      '查',
      '说',
      '讲',
      '写',
      '列',
      '做',
      '帮',
      '我',
      '你',
      '他',
      '它',
      '这',
      '那',
      '几',
      '多',
      '少',
      '何',
      '啥',
      '每',
      '各',
      '该',
      '此',
      '其',
      '些',
      '个',
      '条',
      '份',
      '篇',
      '页',
      '轮',
      '次',
      '项',
      '类',
      '种',
      '箱',
      '元',
      '万',
      '亿',
      '年',
      '月',
      '日',
      '周',
      '天',
      '号',
      '第',
      '好',
      '再',
      '新',
      '旧',
      '大',
      '小',
      '高',
      '低',
      '快',
      '慢',
      '最',
      '更',
      '很',
      '太',
      '能',
      '会',
      '要',
      '想',
      '到',
      '去',
      '来',
    ]);
    for (const clause of clauses) {
      if (hasUnresolvedEntity(clause) || [...entities(clause)].some((key) => !allowedEntities.has(key))) return false;
      const normalized = normalizeScopeText(clause);
      if (!normalized) continue;
      const segments = Array.from(segmenter.segment(normalized), ({ segment }) => segment.trim()).filter((tok) =>
        /[\p{Script=Han}a-z0-9]/iu.test(tok),
      );
      let pendingSingleHan = '';
      const flushSingleHan = () => {
        if (!pendingSingleHan) return true;
        const ok = allowedSearchCorpus.includes(pendingSingleHan);
        pendingSingleHan = '';
        return ok;
      };
      for (const tok of segments) {
        if (genericEntityWords.has(tok) || genericQuestionWord.test(tok)) {
          if (!flushSingleHan()) return false;
          continue;
        }
        if (/[a-z0-9]/iu.test(tok) || tok.length >= 2) {
          if (!flushSingleHan()) return false;
          if (!allowedSearchCorpus.includes(tok)) return false;
          continue;
        }
        if (genericSingleHan.has(tok)) {
          if (!flushSingleHan()) return false;
          continue;
        }
        pendingSingleHan += tok;
        if (!allowedSearchCorpus.includes(tok)) return false;
      }
      if (!flushSingleHan()) return false;
    }
    return true;
  };
  return {
    rawDirect,
    wikiAllowed,
    allowsRawRoot: (id: string) => rawDirect.has(id) || wikiRoots.has(id),
    entities: [...keys],
    hasExcludedEntity: (text: string) =>
      hasUnresolvedEntity(text) || [...entities(text)].some((key) => !allowedEntities.has(key)),
    hasExcludedPassage: (text: string) => {
      const normalized = normalizeScopeText(text);
      return [...excludedPassages].some((clause) => normalized.includes(clause));
    },
    isGroundedHistoryQuestion,
  };
}

export async function answerWikiRoots(wiki: WikiStore, raws: RawStore, page: WikiRecord) {
  await assertWikiSourcesAllowed(wiki, raws, page);
  const pages = [page];
  const seen = new Set([page.id]);
  const rootBodySha256Map: Record<string, string> = {};
  const manual = new Set<string>();
  for (const source of pages) {
    const roots = knowledgeRoots(source);
    roots.manualWikiIds.forEach((id) => manual.add(id));
    for (const id of roots.rawIds) {
      const raw = await raws.get(id);
      assertRawNotMeeting(raw);
      // Legacy derivations record IDs without their content versions. After a Raw edit those IDs
      // cannot establish that the Wiki facts describe the current body.
      if (raw!.bodyEditedAt || hasEditedPdfBody(raw!))
        throw new Error('派生 Wiki 的原文版本无法核实，请使用当前原文。');
      rootBodySha256Map[id] = raw!.bodySha256;
    }
    for (const id of [...(source.answerDerivations ?? []), ...(source.inspectionDerivations ?? [])].flatMap(
      (d) => d.wikiIds,
    )) {
      if (seen.has(id)) continue;
      const current = await wiki.get(id);
      if (!current) throw new Error('派生 Wiki 的依据页已缺失。');
      seen.add(id);
      pages.push(current);
    }
  }
  return { rootRawIds: Object.keys(rootBodySha256Map), rootBodySha256Map, manualWikiIds: [...manual] };
}

export async function retrieveAnswerEvidence(
  wiki: WikiStore,
  raws: RawStore,
  question: string,
  authorizeQuery: () => Promise<void> | void,
  signal?: AbortSignal,
  scope?: Awaited<ReturnType<typeof inspectAnswerScope>>,
): Promise<{
  wiki: RetrievedKnowledgeContext;
  hits: UnifiedRetrievalHit[];
  rawOnlyEmpty: boolean;
  rawUnavailable: boolean;
  roots: Map<string, Awaited<ReturnType<typeof answerWikiRoots>>>;
}> {
  const roots = new Map<string, Awaited<ReturnType<typeof answerWikiRoots>>>();
  const excluded: string[] = [];
  for (const page of scope ? [] : await wiki.allRecords()) {
    try {
      await answerWikiRoots(wiki, raws, page);
    } catch {
      excluded.push(page.id);
    }
  }
  const [retrieval, raw] = await Promise.all([
    retrieveKnowledgeContextDetailed(
      wiki,
      raws,
      [
        {
          title: question,
          content: question,
          tags: question.split(/[\s，。？?、；:：]+/u).filter((part) => part.length >= 2),
        },
      ],
      {
        includeSources: true,
        excludeIds: excluded,
        ...(scope ? { pageIds: [...scope.wikiAllowed.keys()] } : { authorizeQuery }),
        signal,
      },
    ),
    scope
      ? scopedRawHits(raws, question, scope, signal)
      : raws.searchIndex?.retrieve(question, authorizeQuery, signal).catch(() => undefined),
  ]);
  for (const page of retrieval.records) {
    try {
      const lineage = await answerWikiRoots(wiki, raws, page);
      if (!scope || (scope.wikiAllowed.has(page.id) && lineage.rootRawIds.every(scope.allowsRawRoot)))
        roots.set(page.id, lineage);
    } catch {
      // A source can change while the other search route is running.
    }
  }
  retrieval.records = retrieval.records.filter(({ id }) => roots.has(id));
  retrieval.chunks = retrieval.chunks.filter(({ pageId }) => roots.has(pageId));
  retrieval.context = retrieval.context.filter(({ id }) => roots.has(id));
  const wikiHits: UnifiedRetrievalHit[] = retrieval.records.flatMap((page) => {
    const chunks =
      retrieval.engine === 'legacy_scan'
        ? chunkWikiPage(page)
        : retrieval.chunks.filter(({ pageId }) => pageId === page.id);
    const { rootRawIds, rootBodySha256Map } = roots.get(page.id)!;
    return chunks.map((chunk) => ({
      sourceKind: 'wiki',
      recordId: page.id,
      chunkId: chunk.chunkId,
      rawText: chunk.rawText,
      startOffset: chunk.startOffset,
      endOffset: chunk.endOffset,
      rootRawIds,
      rootBodySha256Map,
      scope: defaultKnowledgeScope,
      hitSource: 'hitSource' in chunk ? (chunk.hitSource ?? 'fts') : 'fts',
      score: 'score' in chunk ? chunk.score : 0,
    }));
  });
  const hits = [raw?.hits ?? [], wikiHits.sort((a, b) => b.score - a.score)]
    .flatMap((lane) => lane.map((hit, rank) => ({ ...hit, score: 1 / (61 + rank) })))
    .sort((a, b) => b.score - a.score);
  return {
    wiki: retrieval,
    hits,
    rawOnlyEmpty: raw?.emptyOnly ?? false,
    rawUnavailable: !scope && !!raws.searchIndex && !raw,
    roots,
  };
}

async function scopedRawHits(
  raws: RawStore,
  question: string,
  access: Awaited<ReturnType<typeof inspectAnswerScope>>,
  signal?: AbortSignal,
) {
  const groups = buildFtsQuery([question.slice(0, 3000)], [], true).queryGroups.filter(
    ({ coverageWeight }) => coverageWeight > 0,
  );
  const threshold = Math.max(1, Math.min(4, groups.reduce((sum, group) => sum + group.coverageWeight, 0) * 0.35));
  const hits: UnifiedRetrievalHit[] = [];
  let hasBody = false;
  for (const { raw, scope } of access.rawDirect.values()) {
    signal?.throwIfAborted();
    const { chunks } = await chunkRaw(raw, raws);
    const note = await readStoredNote(raws.root, raw.id).catch(() => undefined);
    const noteFacts =
      note && !note.stale && note.bodySha256 === raw.bodySha256
        ? note.parts
            .flatMap((part) => (part.status === 'completed' ? part.content.facts : []))
            .filter((fact) => fact.source === 'raw' && raw.body.slice(fact.start, fact.end) === fact.quote)
        : [];
    if (chunks.length) hasBody = true;
    for (const chunk of chunks) {
      if (access.hasExcludedEntity(chunk.rawText)) continue;
      const noteTerms = noteFacts
        .filter(
          (fact) =>
            fact.source === 'raw' &&
            !chunk.media &&
            chunk.startOffset <= fact.start &&
            fact.end <= chunk.endOffset &&
            !access.hasExcludedEntity(fact.text),
        )
        .map(({ text }) => text);
      const tokens = new Set(tokenizeForFts([chunk.rawText, ...noteTerms].join(' ')));
      const weight = groups.reduce(
        (sum, group) => sum + (group.terms.some((term) => tokens.has(term)) ? group.coverageWeight : 0),
        0,
      );
      const exact = raw.title.length >= 2 && question.includes(raw.title);
      if (weight < threshold && !exact) continue;
      hits.push({
        ...chunk,
        recordId: raw.id,
        sourceKind: chunk.media ? 'raw_media' : 'raw',
        rootRawIds: [raw.id],
        rootBodySha256Map: { [raw.id]: raw.bodySha256 },
        ...(chunk.media ? { mediaId: chunk.media.mediaId, textSha256: chunk.media.textSha256 } : {}),
        scope,
        hitSource: 'fts',
        score: weight + Number(exact) * 4,
      });
    }
  }
  return { hits: hits.sort((a, b) => b.score - a.score).slice(0, 16), emptyOnly: !!access.rawDirect.size && !hasBody };
}
