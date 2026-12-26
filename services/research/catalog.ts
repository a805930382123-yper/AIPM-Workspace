import { normalizedTitle, normalizedUrl } from '../news/normalize.ts';
import { evaluateResearchValue } from '../news/research-value.ts';
import { shanghaiDate, type NewsService } from '../news/service.ts';
import type { NewsItem, NewsSectionName } from '../news/types.ts';
import { isSpaceRef } from '../workspaces/context.ts';
import { refKey } from '../workspaces/validation.ts';
import { fingerprint } from './record.ts';
import {
  researchThemes,
  type ResearchCitation,
  type ResearchEvent,
  type ResearchIssue,
  type ResearchTheme,
} from './types.ts';
import { isDate } from './validation.ts';

const day = 86_400_000;
const sectionNames: NewsSectionName[] = ['fmcg', 'ai'];
export const windowDates = (date: string) =>
  Array.from({ length: 7 }, (_, index) =>
    new Date(Date.parse(`${date}T00:00:00Z`) - index * day).toISOString().slice(0, 10),
  ).filter(isDate);

export const signals: Array<{
  theme: ResearchTheme;
  label: string;
  match: RegExp;
  action: string;
  work?: RegExp;
  general?: boolean;
}> = [
  {
    theme: 'analytics',
    label: '智能问数',
    match: /问数|自然语言查数|chatbi|text.?to.?sql|nl2sql|data agents?/iu,
    work: /问数|自然语言查数|chatbi|text.?to.?sql|nl2sql|data agents?/iu,
    action: '从已有问题抽取业务口径明确的样例，核对生成查询、最终数值和无法回答时的提示。',
  },
  {
    theme: 'analytics',
    label: '指标口径',
    match: /指标口径|语义层|指标平台|数据分析助手|semantic layer|analytics copilot/iu,
    work: /指标口径|语义层|指标平台|semantic layer/iu,
    action: '选择一个同名多口径指标，让业务人员核对定义、筛选条件与来源表，记录每次改写。',
  },
  {
    theme: 'fmcg',
    label: '库存与补货',
    match: /缺货|补货|库存|货架|stockout|replenish|inventor(?:y|ies)|shelf availability/iu,
    work: /缺货|补货|stockout|replenish/iu,
    action: '在同店同 SKU 对照补货前后的缺货率与库存天数，单列促销和节假日。',
  },
  {
    theme: 'fmcg',
    label: '库存优化',
    match:
      /库存(?:优化|周转|预警|分配|积压)|优化库存|安全库存|inventory (?:optim[iz]ation|turnover|allocation)|optim[iz]e inventory/iu,
    work: /库存(?:优化|周转|预警|分配|积压)|优化库存|安全库存|inventory (?:optim[iz]ation|turnover|allocation)|optim[iz]e inventory/iu,
    action: '按门店和 SKU 对照库存周转天数、积压和缺货率，记录促销与调拨对结果的影响。',
  },
  {
    theme: 'fmcg',
    label: '零售运营',
    match: /零售|快消|门店|商超|促销|选品|经销|动销|导购|\b(?:retail|fmcg|cpg|grocery|merchandising)\b/iu,
    action: '先选一个渠道与品类，比较试点前后的动销、人工工时和异常率。',
    general: true,
  },
  {
    theme: 'fmcg',
    label: '零售需求预测',
    match: /销量预测|需求预测|门店预测|demand forecast|sales forecast/iu,
    work: /销量预测|需求预测|门店预测|demand forecast|sales forecast/iu,
    action: '按渠道和 SKU 拆开回测，使用同期基线核对预测误差及断货损失。',
  },
  {
    theme: 'methods',
    label: '交期变更',
    match: /交期(?:变更|调整|延期)|交付(?:时间变更|延期)|延期交付|lead.time change|delivery reschedul/iu,
    work: /交期(?:变更|调整|延期)|交付(?:时间变更|延期)|延期交付|lead.time change|delivery reschedul/iu,
    action: '抽一笔变更单，核对旧承诺日、新承诺日、双方确认和逾期升级是否在同一处留痕。',
  },
  {
    theme: 'methods',
    label: '打样和样品确认',
    match: /打样|样品确认|包材样板|product sampl|sample approval/iu,
    work: /打样|样品确认|包材样板|product sampl|sample approval/iu,
    action: '对一项打样任务记录规格版本、寄收样时间和确认人，核对复样是否沿用已签样版本。',
  },
  {
    theme: 'interaction',
    label: '门店与品类筛选复用',
    match:
      /(?:保存|复用|沿用|筛选)[^。！？；\n]{0,12}门店(?:[、与和及]|以及)品类|(?:sav(?:e|ed)|reuse)\b[^.!?\n]{0,30}store and (?:product )?categor(?:y|ies)/iu,
    work: /门店(?:[、与和及]|以及)品类|store and (?:product )?categor(?:y|ies)/iu,
    action: '保存一组门店与品类筛选，重新打开月报，核对两项条件是否都保留并记录人工复选次数。',
  },
  {
    theme: 'interaction',
    label: '门店异动时的权限复核',
    match:
      /(?:重(?:新)?分配|调整|调拨|调区|异动|迁移|换区)[^。！？；\n]{0,8}门店[^。！？；\n]{0,24}(?:权限|可见(?:范围|数据))|门店(?:调整|调拨|调区|异动|迁移)[^。！？；\n]{0,24}(?:权限|可见(?:范围|数据))/iu,
    work: /(?:跨区|跨区域|调拨|异动|换区)[^。！？；\n]{0,10}门店|门店(?:调整|调拨|异动|换区)/iu,
    action: '选一间跨区异动门店，用原区域和新区域角色重开同一月报，对照实际可见的门店与品类。',
  },
  {
    theme: 'interaction',
    label: '保存与复用筛选条件',
    match: /保存(?:并复用)?筛选|复用筛选|筛选(?:预设|模板|记忆)|saved filters?|filter presets?/iu,
    work: /保存(?:并复用)?筛选|复用筛选|筛选(?:预设|模板|记忆)|saved filters?|filter presets?/iu,
    action: '保存一组筛选条件后重开报告，核对默认时段、团队共享范围和筛选项失效时的反馈。',
  },
  {
    theme: 'methods',
    label: '滚动账期',
    match: /滚动账期|滚动结算|账期顺延|账期[^。！？；\n]{0,6}滚动|rolling payment terms/iu,
    work: /滚动账期|滚动结算|账期顺延|rolling payment terms/iu,
    action: '用两期订单复算应付日期，核对起算日、顺延条件、账龄和逾期提示。',
  },
  {
    theme: 'interaction',
    label: '人机交接',
    match:
      /交互|人机|确认流程|审批|界面|可解释|human.in.the.loop|user experienc|interfac[e]|\bux\b|interaction|human handoff/iu,
    work: /人工接管|人机交接|handoff|human.in.the.loop/iu,
    action: '记录用户何时看到依据、何时确认和怎样撤回，用同一流程测试错误输入。',
  },
  {
    theme: 'interaction',
    label: '助手工作流',
    match: /工作流|智能体|助手|副驾|工作空间|agentic workflow|tool use|tool call|copilot|workflows?/iu,
    work: /工具调用|工具授权|tool permissions?|tool call/iu,
    action: '选一个真实任务，逐步记录首次成功率、人工接管次数、权限提示和可撤销结果。',
  },
  {
    theme: 'methods',
    label: '评测与实验',
    match: /评测|评估|基准|实验设计|a\/b|evaluation|benchmark|experiment design/iu,
    work: /评测集|回归评测|实验设计|a\/b|benchmark dataset/iu,
    action: '固定数据集、比较基线和评分口径，将失败样例按触发条件单独复测。',
  },
  {
    theme: 'methods',
    label: '访谈与岗位流程',
    match: /用户研究|用户访谈|岗位|操作手册|调研|交付流程|user research|interviews?|playbook/iu,
    work: /用户访谈|访谈提纲|user interviews?/iu,
    action: '请同岗位的两位使用者独立复演，记录任务频率、异常分支和需要人工确认的步骤。',
  },
];

const knownAi = /\b(?:ai|llm|gpt|copilot|machine learning)\b|智能|人工智能|模型|算法|自动化|问数|预测/iu;
const repost =
  /(?:^|[。！？；\n])\s*(?:来源\s*[:：]|转发|综合报道|source\s*:)|转载|转自|编译自|源自同一|原载于|据[^。！？\n]{0,35}(?:官网消息|官方消息|官网|消息|公告|通稿|新闻稿|报道)|(?:\b(?:repost(?:ed)?|syndicated|according to)\b|press release|courtesy of|republished|originally published)/iu;
const unqualified = /扫码[领取购买]|立即下单|注册领券|广告推广|限时抢购|诚邀报名|buy now|register (?:now|for)/iu;
const signalFreeExcerpt = /^(?:点击查看|详情见原文|查看详情|暂无摘要|read more|learn more)\s*[。.!！]?$/iu;

const headlineText = (title: string) =>
  title.replace(
    /^(?:(?:独家|快讯|观察|深度报道|报道|转载|编译|breaking|exclusive)[：:｜|\s]+|[【[][^】\]]{1,12}[】\]])/iu,
    '',
  );

const titleKey = (title: string) =>
  normalizedTitle(
    headlineText(title)
      .replace(/(?:正式上线|发布|推出|试点|上新|上线)/gu, '')
      .replace(/\b(?:launch(?:es|ed)?|release(?:s|d)?|unveil(?:s|ed)?)\b/giu, 'launch'),
  );

function eventIdentity(title: string) {
  const text = headlineText(title).normalize('NFKC');
  const subject = text.match(
    /^([^，。！？：:;；]{2,38}?)(?:\s+(?:has\s+)?(?:launch(?:es|ed)?|release(?:s|d)?|unveil(?:s|ed)?)(?=\s)|(?:已|宣布|正式|率先)?(?:发布|推出|上线|试点|上新))/iu,
  )?.[1];
  const actor = subject
    ? normalizedTitle(subject.replace(/(?:集团|公司|企业|\s+(?:corporation|corp\.?|inc\.?|ltd\.?))$/iu, ''))
    : '';
  const models =
    text.match(
      /\b[a-z][a-z0-9]{0,19}(?:[ -](?:v(?:ersion)?[ .-]?)?)?\d+(?:[.-]\d+)*(?:\s+(?:pro|max|ultra|plus))?\b|第[一二三四五六七八九十\d]+代/giu,
    ) ?? [];
  const names = text.match(/[“「『《][^”」』》\n]{2,40}[”」』》]/gu) ?? [];
  return {
    actor,
    models: [...new Set(models.map((model) => model.toLowerCase().replace(/\s|(?<=[a-z])-(?=\d)/gu, '')))].sort(),
    names: [...new Set(names.map(normalizedTitle))].sort(),
  };
}

function features(text: string): Set<string> {
  const normalized = text.normalize('NFKC').toLowerCase();
  const words = normalized.match(/[a-z0-9]+|\p{Script=Han}+/gu) ?? [];
  return new Set(
    words.flatMap((word) =>
      /\p{Script=Han}/u.test(word)
        ? Array.from({ length: Math.max(0, word.length - 1) }, (_, index) => word.slice(index, index + 2))
        : word.length > 2
          ? [word]
          : [],
    ),
  );
}

function similarity(left: Set<string>, right: Set<string>) {
  const common = [...left].filter((term) => right.has(term)).length;
  return common / (left.size + right.size - common || 1);
}

function publisherDomain(url: URL): string {
  const parts = url.hostname.replace(/^www\d*\./u, '').split('.');
  return parts
    .slice(-(/^(?:com|co|org|net|gov|ac)$/u.test(parts.at(-2) ?? '') && parts.at(-1)?.length === 2 ? 3 : 2))
    .join('.');
}

function safeUrl(value: string) {
  const url = URL.parse(value);
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return undefined;
  if (/^(?:localhost(?:\.|$)|127\.|0\.|10\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|\[)/iu.test(url.hostname))
    return undefined;
  return url;
}

export type Evidence = {
  citation: Omit<ResearchCitation, 'independent'>;
  sourceId: string;
  domain: string;
  urlKey: string;
  titleKey: string;
  titleFeatures: Set<string>;
  identity: ReturnType<typeof eventIdentity>;
  excerptFeatures: Set<string>;
  excerptKey: string;
  publishedDay: string | undefined;
  publishedMonth: string | undefined;
  qualified: boolean;
  themes: ResearchTheme[];
  fingerprint: string;
  derivative: boolean;
};

function toEvidence(item: NewsItem, date: string, section: NewsSectionName): Evidence | undefined {
  const ref = { kind: 'news', id: item.id, date, section } as const;
  const url = safeUrl(item.url);
  const title = item.title.trim(),
    excerpt = item.excerpt.trim(),
    sourceName = item.sourceName.trim();
  if (!isSpaceRef(ref) || !url || !title || !sourceName || !excerpt) return undefined;
  const text = `${title}\n${excerpt}`;
  const key = titleKey(title);
  if (key.length < 3) return undefined;
  const publishedAt = item.publishedAt?.trim() || null;
  const exactDay = publishedAt && isDate(publishedAt);
  const moment = publishedAt && /\d{4}.*\d{2}:\d{2}/u.test(publishedAt) ? Date.parse(publishedAt) : NaN;
  const publishedDay = exactDay ? publishedAt : Number.isFinite(moment) ? shanghaiDate(new Date(moment)) : undefined;
  const publishedMonth = publishedAt && /^\d{4}-(?:0[1-9]|1[0-2])$/u.test(publishedAt) ? publishedAt : undefined;
  const themes = (Object.keys(researchThemes) as ResearchTheme[]).filter(
    (theme) =>
      (theme !== 'fmcg' || knownAi.test(text)) &&
      signals.some((signal) => signal.theme === theme && signal.match.test(text)),
  );
  const analysis = item.analysis;
  return {
    citation: {
      ref,
      title,
      sourceName,
      publishedAt,
      url: url.href,
      excerpt,
      evidenceKind: item.evidenceKind,
      ...(analysis &&
      typeof analysis.fact === 'string' &&
      typeof analysis.whyItMatters === 'string' &&
      typeof analysis.possibleImpact === 'string'
        ? { analysis }
        : {}),
    },
    sourceId: item.sourceId,
    domain: publisherDomain(url),
    urlKey: normalizedUrl(url.href),
    titleKey: key,
    titleFeatures: features(title),
    identity: eventIdentity(title),
    excerptFeatures: features(excerpt),
    excerptKey: normalizedTitle(excerpt),
    publishedDay,
    publishedMonth,
    qualified:
      normalizedTitle(excerpt).length >= 8 &&
      !signalFreeExcerpt.test(excerpt) &&
      !unqualified.test(title) &&
      (themes.length > 0 || (section === 'fmcg' && evaluateResearchValue(item).eligible)),
    themes: unqualified.test(title) ? [] : themes,
    fingerprint: fingerprint([
      item.sourceId,
      item.sourceName,
      item.title,
      item.url,
      item.publishedAt,
      item.author,
      item.excerpt,
      item.evidenceKind,
      item.research?.dataPeriod,
      item.research?.pdfUrl,
      item.research?.pageRange,
    ]),
    derivative: repost.test(text),
  };
}

type Catalogue = { evidence: Map<string, Evidence>; issues: ResearchIssue[] };
export type NewsReader = Pick<NewsService, 'edition'>;

export async function catalogue(news: NewsReader, dates: string[]): Promise<Catalogue> {
  const evidence = new Map<string, Evidence>();
  const issues: ResearchIssue[] = [];
  const results = await Promise.allSettled(dates.map((date) => news.edition(date)));
  for (const [index, result] of results.entries()) {
    const date = dates[index];
    if (result.status === 'rejected') {
      issues.push({ date, status: 'failed' });
      continue;
    }
    const edition = result.value;
    if (!edition) continue;
    for (const section of sectionNames) {
      const part = edition.sections[section];
      const legacy = section === 'fmcg' ? edition.legacyFmcg : undefined;
      for (const involved of [part, legacy]) {
        if (!involved) continue;
        if (involved.status === 'failed' || involved.status === 'interrupted')
          issues.push({ date, section, status: involved.status });
        for (const source of involved.sources) {
          if (!source || typeof source.name !== 'string') {
            issues.push({ date, section, status: 'partial' });
            continue;
          }
          const outcome = source.diagnosis?.outcome;
          if (outcome === 'partial' || outcome === 'failed' || source.status === 'failed' || source.error)
            issues.push({
              date,
              section,
              sourceName: source.name,
              status: outcome === 'partial' ? 'partial' : 'failed',
            });
        }
      }
      const referenceableLegacy = legacy?.status === 'ready' || legacy?.status === 'source_only';
      for (const item of [
        ...(part?.items ?? []),
        ...(section === 'ai' ? (part?.sourceItems ?? []) : []),
        ...(referenceableLegacy ? legacy.items : []),
      ]) {
        const entry = toEvidence(item, date, section);
        if (entry) {
          const key = refKey(entry.citation.ref);
          if (!evidence.has(key)) evidence.set(key, entry);
        }
      }
    }
  }
  return { evidence, issues };
}

function sameEvent(left: Evidence, right: Evidence): boolean {
  if (left.urlKey === right.urlKey) return true;
  const a = left.publishedDay ?? left.citation.ref.date;
  const b = right.publishedDay ?? right.citation.ref.date;
  if (Math.abs(Date.parse(a) - Date.parse(b)) > 3 * day) return false;
  const { actor: actorA, models: modelsA, names: namesA } = left.identity;
  const { actor: actorB, models: modelsB, names: namesB } = right.identity;
  if (actorA && actorB && actorA !== actorB) return false;
  const sameModel = modelsA.some((model) => modelsB.includes(model));
  const sameName = namesA.some((name) => namesB.includes(name));
  if ((modelsA.length && modelsB.length && !sameModel) || (namesA.length && namesB.length && !sameName)) return false;
  if (left.titleKey === right.titleKey) return true;
  if (
    !(actorA && actorA === actorB) &&
    !sameModel &&
    !sameName &&
    similarity(left.excerptFeatures, right.excerptFeatures) < 0.6
  )
    return false;
  const smaller = left.titleKey.length < right.titleKey.length ? left.titleKey : right.titleKey;
  const larger = left.titleKey.length < right.titleKey.length ? right.titleKey : left.titleKey;
  return (
    (smaller.length >= 10 && larger.includes(smaller)) || similarity(left.titleFeatures, right.titleFeatures) >= 0.62
  );
}

export type GroupedEvent = ResearchEvent & { evidence: Evidence[]; signatures: string[] };

export function buildEvent(id: string, rows: Evidence[]): GroupedEvent {
  const first = rows[0];
  const independent: Evidence[] = [];
  const citations = rows.map((entry) => {
    const unique =
      !entry.derivative &&
      !independent.some(
        (prior) =>
          prior.sourceId === entry.sourceId ||
          prior.domain === entry.domain ||
          normalizedTitle(prior.citation.sourceName) === normalizedTitle(entry.citation.sourceName) ||
          prior.excerptKey === entry.excerptKey ||
          (entry.excerptFeatures.size >= 7 && similarity(prior.excerptFeatures, entry.excerptFeatures) >= 0.85),
      );
    if (unique) independent.push(entry);
    return { ...entry.citation, independent: unique };
  });
  return {
    id,
    title: first.citation.title,
    date: rows
      .map((entry) => entry.citation.ref.date)
      .sort()
      .at(-1)!,
    themes: [...new Set(rows.flatMap((entry) => entry.themes))],
    citations,
    independentSources: independent.length,
    evidence: rows,
    signatures: [
      ...new Set(
        rows.flatMap((entry) => [`t${fingerprint([entry.titleKey, entry.identity])}`, `u${fingerprint(entry.urlKey)}`]),
      ),
    ],
  };
}

export function groupEvents(catalog: Catalogue): GroupedEvent[] {
  const groups: Evidence[][] = [];
  const exactLinks = new Set<string>();
  for (const entry of catalog.evidence.values()) {
    if (exactLinks.has(entry.urlKey)) continue;
    exactLinks.add(entry.urlKey);
    const group = groups.find((items) => sameEvent(entry, items[0]));
    if (group) group.push(entry);
    else groups.push([entry]);
  }
  return groups.flatMap((rows) => {
    if (!rows.some((entry) => entry.qualified)) return [];
    rows.sort(
      (a, b) =>
        Number(a.derivative) - Number(b.derivative) ||
        a.citation.ref.date.localeCompare(b.citation.ref.date) ||
        Number(!a.publishedDay) - Number(!b.publishedDay) ||
        Number(a.citation.evidenceKind === 'source_summary') - Number(b.citation.evidenceKind === 'source_summary') ||
        b.citation.excerpt.length - a.citation.excerpt.length ||
        a.citation.title.localeCompare(b.citation.title) ||
        a.urlKey.localeCompare(b.urlKey),
    );
    const first = rows[0];
    return [
      buildEvent(
        fingerprint([first.titleKey, first.identity, first.publishedDay ?? first.citation.ref.date]).slice(0, 32),
        rows,
      ),
    ];
  });
}

const weights: Record<ResearchTheme, number> = { analytics: 20, fmcg: 20, interaction: 15, methods: 15 };

export function rankEvents(events: GroupedEvent[], followed: ResearchTheme[], workText?: string): GroupedEvent[] {
  return events
    .map((event) => {
      const publicText = event.citations.map(({ title, excerpt }) => `${title}\n${excerpt}`).join('\n');
      const match = workText
        ? signals.find((signal) => signal.work?.test(workText) && signal.work.test(publicText))
        : undefined;
      const workMatch = match
        ? { reason: `这项工作和公开报道都涉及${match.label}。`, takeaway: match.action }
        : undefined;
      const score = event.themes.reduce((sum, theme) => sum + weights[theme], workMatch ? 30 : 0);
      return {
        event: workMatch ? { ...event, workMatch } : event,
        score,
        followedCount: event.themes.filter((theme) => followed.includes(theme)).length,
      };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.followedCount - a.followedCount ||
        b.event.date.localeCompare(a.event.date) ||
        a.event.id.localeCompare(b.event.id),
    )
    .map(({ event }) => event);
}
