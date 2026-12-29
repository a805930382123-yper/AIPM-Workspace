import { tokenizeForFts } from '../search/tokenizer.ts';
import type { EvidenceDoc, EvidenceGuide, EvidenceMatch } from './evidence-types.ts';

type Topic = 'report-scope' | 'stock-release' | 'package-approval';
type Quote = EvidenceMatch['hits'][number];
type Segment = {
  start: number;
  end: number;
  text: string;
  subjectLine: string;
  simulated: boolean;
  paragraph: { provisional: boolean };
};
type Subject = { ids: Set<string>; names: Set<string>; versions: Set<string> };
type Candidate = Quote & { score: number; strength: number; direct: boolean; text: string };

const norm = (text: string) => text.normalize('NFKC').toLowerCase().trim();
const period =
  /月报|周报|旬报|季报|日报|每(?:个)?[月周季]|月月|按[月周季]|上[个一]?[月周季]|前期|历史|当期|同期|原期|报表周期/u;
const report = /报表|[月周旬季日]报|报数|营收汇总|经营汇总|经营分析表|销售汇总|业绩汇总|销售明细|取数|出数/u;
const stores = /门店|店铺|片区|辖区|管区|区域|网点|货区|归属|组织范围|筛选条件/u;
const recurringFilter = /重选|重新[选勾配]|再[选勾配]|重复[选勾配]|筛选|勾选|选店|预设|常用|默认范围|记住|复用/u;
const rerun =
  /补(?:跑|算|做|拉|报|提|生成|出|取|产出|打)|回(?:算|跑|补|查|溯|放)|重(?:跑|算|做|新生成|拉|取)|复(?:跑|算|盘)/u;
const historicalRun = (text: string) =>
  rerun.test(text) || /历史(?:报表|月报|周期)|前期.{0,8}(?:报表|汇总)/u.test(text);
const territoryChange =
  /调区|调片|调辖|改划|改派|改由|划转|换区|换了.{0,7}(?:片区|区域|辖区)|调走|划归|划到|迁到|(?:管辖|负责|归属|隶属|责任|分区|大区|片区|辖区|区域|门店).{0,6}(?:变更|调整|变动|异动|迁移|移交|重新划分|重划|交接)|(?:调整|变更|变动|重划|重分|切换|更换).{0,6}(?:片区|辖区|区域|归属|门店)/u;
const earlierScope =
  /(?:按|以|用|沿用|保留|切回|换回|取回|还原|重建|锁定|回到).{0,12}(?:历史|过去|原来|原先|原有|原属|最初|原归属|当时|那时|当期|报表周期|出表时|发生时|旧|(?:调整|变更|异动|划转|调区|改划|换区)前|之前|上[个一]?[月周季])|(?:门店|归属|范围|片区|名单|清单).{0,9}(?:换回|改回|切回|移出|恢复|不一样)|(?:历史|原|旧)(?:快照|名单|清单|口径|归属)/u;
const currentScope =
  /(?:按|以|用|沿用).{0,10}(?:现在|当前|本期|现有|现归|最新|现任|目前|今天).{0,14}(?:区域|片区|组织|门店|店|负责|名单|清单|范围|归属|口径)/u;

const receipt = /收货|签收|实收|到货|卸货|到仓|到库|到店|收讫|入库|送到|点收|货到了/u;
const availability =
  /可配|可售|可卖|可用量|可用库存|可调拨|可调配|可分配|可发|可出库|可下单|缺货|断货|售罄|库存.*(?:为零|归零|没涨|没变|不可用)/u;
const inspection = /质检|品控|抽(?:样)?检|验货|检验|验质|抽查|检疫|待检|质控|抽样检查/u;
const gate =
  /才能|才得以|才会|才计入|方可|才可|只在|通过后|合格后|放行后|审核后|解冻后|放行前|待检|待验|冻结|锁定|暂缓|后再|放行才|未放行.{0,12}(?:仍|先|不得|不计)|(?:等|等待|须经|待|要经|需经|必须).{0,14}(?:合格|通过|放行|转可用|解除|解冻|解锁|释放)|(?:检验|质检|验质|抽检|品控).{0,8}后.{0,12}(?:转|才|计入|进入|纳入)/u;

const packaging = /包装|外盒|箱贴|背标|瓶贴|包材|瓶身|袋身|盒身|成分表|配料表|营养表|营养成分|标签|条码/u;
const artwork = /正面|版式|版面|排版|外观|正标|打样|视觉|样张|结构稿/u;
const labelContent =
  /背面|背标|侧标|营养(?:成分)?表|标签|成分表|配料(?:表|清单)|净含量|过敏原|条形码|条码|标识|用料表/u;
const packageDecision =
  /放行|送印|付印|下印|印厂|印刷|评审|送审|审版|定稿|审签|签样|审校|质检|核签|审批|批准|通过|同意|复核/u;
const packageChange = /修改|更新|换版|变更|调整|修订|改了?|替换|增补|删掉|更正|重新做|改过|增列|补录/u;
const pendingReview =
  /待[复再]?[核审批验]|还(?:需|要|没|未)|送(?:给)?(?:质检|品控|法务|审核|审校)|先.{0,12}(?:复核|校对|核对|审校)|(?:等|等候|须|需|交).{0,12}(?:查验|质检|复核|品控|审核|复审|校对)|未(?:获|完成|正式)?(?:通过|核对|核准|放行)|不(?:能|得|宜)(?:直接)?(?:送印|付印|交付|视为|当作)/u;
const versionPattern =
  /(?:第\s*)?(\d+(?:\.\d+)*|[一二三四五六七八九十]+)\s*(?:版|稿)|\bv(?:er(?:sion)?)?\.?\s*(\d+(?:\.\d+)*)\b/gu;
const digits = '零一二三四五六七八九';
const simulation =
  /假设|模拟|演练|虚构|(?:假|教学|培训|演示|示例|样例|测试)(?:记录|案例|数据|场景|用例|夹具|材料|批次|报表|清单)|(?:培训|演示|测试|示例|样例)(?:专用|说明)|仅供(?:演示|培训|测试)|(?:^|[\s#【（])(?:示例|样例|演示|培训)(?:[\s】）:：]|$)/u;
const planOrUnverified =
  /假定|也许|或许|兴许|可能\s*(?:是|会|要|得|需|只是|按|以|(?:使|沿|采|套)?用)|希望.{0,6}(?:能|可以)\s*(?:按|以|(?:使|沿|采|套)?用)|说不定|不排除|我猜|猜是|猜着|猜测|猜想|推测|估计|怀疑|只是假说|据说|听说|传闻|网传|有人说|有待核实|未经证实|尚无定论|(?:上述|以上|这|该).{0,5}(?:说法|推断|结论).{0,5}(?:不成立|不属实)|(?:尚未|暂未|还未|没(?:有)?).{0,8}(?:核实|确认|证实)|(?:待|需)确认是否|(?:有人|有同事|业务方|对方)(?:在|曾|来|先)?(?:问|咨询)|(?:如果|假如|假若|假使|倘若|万一)(?!\s*(?:被抽检|需抽检|货物被抽检|遇到抽检))|建议.{0,12}(?:设想|尝试|模拟|假设|评估)|拟(?:议|定|修改|更新|调整|变更|更正|替换)|计划(?:先|采用|按|在|把|改|上线|实现)/u;
const deniedClaim = /(?:并非|绝非|并未|并没有|(?<!而)不是|不代表|不意味着)([^，,。；;\r\n]+)/gu;
const negatedScopeAction =
  /(?:不(?:再|允许|需要?|应当?|能|可|要|得|许|宜|必)?|无[需须]|禁止|别|没(?:有)?|未曾?)(?:\s|再|继续|直接|仍然)*(?:按(?:照)?|以|把|将|参照|(?:使|沿|采|套|取)?用|拉取|保留|切回|换回|还原)/u;
const historicalScopeObject =
  /(?:历史|旧|原(?:先|来|有|本)|原(?=归属|门店|范围|名单|清单|口径|快照)|当时|当期|(?:调整|变更|异动|划转|调区|改划|换区)前|上[个一]?[月周季]).{0,12}(?:归属|门店|店铺|网点|组织|范围|名单|清单|口径|快照)/u;
const queryAlternatives =
  /(?:是否|能否|能不能|可否|是不是|有没有|可不可以)|(?:还|抑或)是(?:按|用|现在|上月)|[？?吗呢]$/u;
const questionEnd = /[？?]|[吗呢][。！!]?$/u;
const notAnswered =
  /还没|尚未|还未|没问|没查|没找到|暂未|暂时只有|不确定|不知道|不清楚|待确认|得问|等答复|等回复|只找到|仅有/u;
const noScopeChange =
  /未(?:曾)?(?:调区|划转|换区|换片|分区|调整归属)|无(?:调区|片区|区域|归属)(?:调整|变动|变更)?|(?:没有|并未|并无|没|不曾).{0,5}(?:调区|换区|换了|划转|改划|范围变)|(?:门店|范围|归属|片区).{0,6}(?:不变|没变|未变)|(?:前后|与当前|与现在).{0,6}(?:一致|照旧)|(?:无须|无需|不用|不必|没有必要).{0,10}(?:换|切|还原|调整)|(?:与|和).{0,8}(?:调区|划转|区域变动).{0,5}无关/u;
const noInspection =
  /(?:未被|没有|并未|无须|无需|不用|不需要|免)(?:做|等|经过|再|被)?(?:质检|抽检|检验|抽样)|免检|(?:无需|不用|不待|不等|无须|并不需要|不必).{0,10}(?:放行|解冻|解锁)|(?:不受|不影响|不由).{0,9}(?:质检|抽检|品控)|(?:与|和|跟).{0,8}(?:质检|抽检|品控).{0,5}(?:无关|没(?:有)?关系|不相关)/u;
const topicShift =
  /新(?:问题|话题)|另(?:一个|个)(?:问题|话题|事项)|换(?:个|一个)(?:问题|话题|事项|方向)|先(?:说|聊)(?:点|个)?别的|改聊/u;
const shortUnknown =
  /^(?:目前|暂时|现在)?(?:我(?:们)?|这边)?(?:也)?(?:还|仍|尚|暂)?(?:(?:没(?:有)?|未)(?:问(?:过|到)?|查(?:过|到)?|找到|确认|核实)|不确定|不知道|不清楚|待确认|等(?:答复|消息|回复))(?:采购|仓库|运营|业务|负责人|这件事|结果)?(?:呢|呀|了)?[。！？!?]?$/u;
const generalRule =
  /^(?:通用|一般|现行|标准)(?:业务)?(?:流程|规则|规定)|^按(?:照)?(?:现行|通用|标准).{0,10}(?:流程|规则|规定)|^(?:对于|凡|所有|每个)?(?:受|被|需要|需|须)(?:抽(?:样)?检|质检|检验)的(?:批次|货品|商品|货物)|^凡.{0,18}(?:批次|货品|商品|货物)|^如果\s*被抽检[,，]/u;
const noPackageChange =
  /(?:未|没有|并未|没|不曾).{0,5}(?:修改|更新|变更|调整|改动|改过|改了|改背标)|(?:无需|不用|不需要|无须|无需再|不必).{0,10}(?:复审|复核|重审|送检|校对)|(?:标签|背面|背标|成分表).{0,8}(?:未变|没变|不变|无变化|不变更)|(?:不涉及|并非).{0,8}(?:标签|背面|背标|成分表)/u;

const guides: Record<Topic, Omit<EvidenceGuide, 'resolved'> & { verify: string; next: string }> = {
  'report-scope': {
    hint: '补跑历史报表时，调区可能改变应计入的门店。',
    impact: '直接用现在的筛选，可能漏算或多算门店。先弄清该算哪些店，再决定要保存哪些条件。',
    question: '请采购同事拿一份旧报表核对。调区后补做那期报表，按当时负责的门店，还是现在的门店？',
    verify: '请业务同事拿一份上期报表核对。下次做报表时，门店、品类和月份里哪些条件要改？',
    next: '拿调区前的报表按确认过的范围重跑一次。门店清单和合计能对上吗？',
  },
  'stock-release': {
    hint: '已收货的货品可能还在等质检放行。',
    impact: '如果这批货需要抽检，签收后可能还没有可配库存。先对时间，再决定要不要查报表同步。',
    question: '请仓库查一下这批货是否被抽检。比一比放行、可配入账和报表取数的时间，最先在哪一步对不上？',
    verify: '请仓库核对这批货的收货和可配入账时间，再请报表负责人确认实际取数时间。',
    next: '找同一家店、同一件商品的放行记录、可配入账流水和报表取数时间。最先在哪一步对不上？',
  },
  'package-approval': {
    hint: '新版的标签改动可能需要单独确认。',
    impact: '通过评审的可能只是其中一部分。要发给印厂，先确认新版改动是否也通过了检查。',
    question: '请项目负责人核对这次改动有没有通过检查，哪一版文件可以发给印厂？',
    verify: '请项目负责人找一份放行记录，核对当时通过了哪些内容、哪一版文件可以送印。',
    next: '把放行记录和准备发给印厂的文件放在一起。版本号、文件名和修改时间都对得上吗？',
  },
};

function getSubject(text: string): Subject {
  const ids = new Set(
    [...text.matchAll(/\b(?!v\d)[a-z][a-z-]{0,9}\d[a-z0-9-]*\b|(?:批次|批号|单号|货号|sku)\s*[:#]?\s*(\d{3,})/gu)]
      .map((match) => match[1] ?? match[0])
      .filter((id) => !/^(?:b2[bc]|c2c|iso\d+)$/u.test(id)),
  );
  const names = new Set(
    [
      ...text.matchAll(
        /(?:商品|品名|单品|项目|品牌|客户|门店|报表)(?:编号|名(?:称)?)?\s*(?:[:：]|为|叫|是)\s*([^\s，。！？,!?、；;：:()]{2,18})|[《「“]([^》」”\r\n]{2,18})[》」”]/gu,
      ),
    ]
      .map((match) =>
        (match[1] ?? match[2])
          .replace(/[。！？]/gu, '')
          .replace(/^(?:这款|这家|这个)|(?:的包装|的标签|的报表|的门店)$/gu, ''),
      )
      .filter((name) => !/^(?:这|该|上一|需要|什么|多大|待核|已|未|假设|按|同一)/u.test(name))
      .filter((name) => !/^(?:待确认|待定|待补|暂无|不详|未知|不明|匿名|占位|unknown|n\/a)$/u.test(name)),
  );
  const versions = new Set(
    [...text.matchAll(versionPattern)].map((match) => {
      const value = match[1] ?? match[2];
      if (!value.includes('十')) return digits.includes(value) ? String(digits.indexOf(value)) : value;
      const [tens, ones] = value.split('十');
      return String((tens ? digits.indexOf(tens) : 1) * 10 + (ones ? digits.indexOf(ones) : 0));
    }),
  );
  return { ids, names, versions };
}

function subjectsAgree(query: Subject, source: Subject) {
  return [query.ids, query.names].every((keys, index) => {
    const values = index ? source.names : source.ids;
    return !keys.size || !values.size || [...values].every((value) => keys.has(value));
  });
}

function deniesClue(topic: Topic, text: string) {
  if (
    topic === 'report-scope' &&
    negatedScopeAction.test(text) &&
    text
      .split(/[,，。；;：:\r\n]|而(?:是|要|应)/u)
      .some((clause) => negatedScopeAction.test(clause) && historicalScopeObject.test(clause))
  )
    return true;
  for (const [, denied] of text.matchAll(deniedClaim)) {
    const [claim] = denied.split(/而(?:是|要|应)/u, 1);
    switch (topic) {
      case 'report-scope':
        if (earlierScope.test(claim) || territoryChange.test(claim) || historicalRun(claim)) return true;
        break;
      case 'stock-release':
        if (inspection.test(claim)) return true;
        break;
      case 'package-approval':
        if ((labelContent.test(claim) && packageChange.test(claim)) || /复核|重审|送检|校对/u.test(claim)) return true;
        break;
    }
  }
  return false;
}

function findTopic(text: string): Topic | undefined {
  const matches: Topic[] = [];
  if (
    period.test(text) &&
    ((stores.test(text) && (report.test(text) || recurringFilter.test(text) || historicalRun(text))) ||
      (report.test(text) && rerun.test(text)))
  )
    matches.push('report-scope');
  if (availability.test(text) && (receipt.test(text) || inspection.test(text))) matches.push('stock-release');
  if (
    packageDecision.test(text) &&
    (packaging.test(text) ||
      artwork.test(text) ||
      /(?:印厂|印刷|付印|送印).{0,8}(?:版|稿)|(?:版|稿).{0,8}(?:印厂|印刷|付印|送印)/u.test(text))
  )
    matches.push('package-approval');
  return matches.length === 1 ? matches[0] : undefined;
}

function hasAnswer(topic: Topic, text: string) {
  if (planOrUnverified.test(text)) return false;
  return (text.match(/[^。！？!?；;\r\n]+[。！？!?；;]*/gu) ?? []).some((clause) => {
    if (
      simulation.test(clause) ||
      notAnswered.test(clause) ||
      questionEnd.test(clause) ||
      queryAlternatives.test(clause) ||
      /^\s*(?:如果|若|假如|假使|万一|打算|考虑|先确认|需要确认|请核对|请确认)/u.test(clause)
    )
      return false;
    switch (topic) {
      case 'report-scope':
        return (
          !noScopeChange.test(clause) &&
          !deniesClue(topic, clause) &&
          ((earlierScope.test(clause) && /门店|区域|范围|片区|清单|名单|归属|快照|口径|组织/u.test(clause)) ||
            currentScope.test(clause) ||
            /^\s*(?:就)?(?:上(?:个)?月|当时|当期|之前|历史|旧|原|现在|当前|本期).{0,7}(?:门店|片区|区域|范围|归属|口径|清单|名单|负责|管的)(?:来算|计算|算|为准|就行|吧)?[。！!]?$/u.test(
              clause,
            ))
        );
      case 'stock-release':
        return (
          noInspection.test(clause) ||
          /(?:已|才|刚|终于|几点.{0,5}|[点分:]\s*)(?:经质检|经品控|通过质检|获批)?放行|(?:该|本|这)(?:一)?批.{0,12}(?:仍在|当时在|等着|等待|确实|进入待检|正在).{0,8}(?:抽检|质检|放行)|(?:抽检|质检)通过了/u.test(
            clause,
          )
        );
      case 'package-approval':
        return (
          !deniesClue(topic, clause) &&
          /(?:找到|拿到|已核对|已经有|有签字的).{0,16}(?:放行单|送印单|印刷放行|送印许可)|(?:已|已经|正式|明确|签字).{0,6}(?:批准|获准|允许|同意|确认|放行).{0,8}(?:付印|送印|印刷)|(?:印刷|送印).{0,8}(?:已正式|已|已经)放行/u.test(
            clause,
          )
        );
    }
  });
}

function evidenceStrength(topic: Topic, text: string) {
  const qualified = !questionEnd.test(text) && !planOrUnverified.test(text) && !deniesClue(topic, text);
  switch (topic) {
    case 'report-scope': {
      const concernsReport =
        report.test(text) || historicalRun(text) || (period.test(text) && recurringFilter.test(text));
      if (!stores.test(text) || !concernsReport) return 0;
      if (
        qualified &&
        !queryAlternatives.test(text) &&
        historicalRun(text) &&
        territoryChange.test(text) &&
        earlierScope.test(text) &&
        !noScopeChange.test(text)
      )
        return 3;
      return period.test(text) || recurringFilter.test(text) ? 1 : 0;
    }
    case 'stock-release':
      if (
        availability.test(text) &&
        inspection.test(text) &&
        gate.test(text) &&
        !noInspection.test(text) &&
        !queryAlternatives.test(text) &&
        qualified
      )
        return 3;
      return (receipt.test(text) && /已|完成|实收|\d{1,2}[点:]|批次|入库流水/u.test(text)) ||
        (availability.test(text) && (receipt.test(text) || inspection.test(text)))
        ? 1
        : 0;
    case 'package-approval': {
      const approvedPart = artwork.test(text) && /同意|通过|审批通过|获准|批准|已确认|评审签字/u.test(text);
      const scoped =
        packaging.test(text) || artwork.test(text) || (labelContent.test(text) && /印刷|送印|付印/u.test(text));
      if (!scoped || !packageDecision.test(text)) return 0;
      if (qualified && labelContent.test(text) && pendingReview.test(text) && !noPackageChange.test(text)) {
        if (packageChange.test(text) && (getSubject(text).versions.size || /新版|新稿|新文件/u.test(text))) return 4;
        if (approvedPart && !/未(?:被|获)?(?:通过|审批|确认)|(?:不同意|否决).{0,7}(?:正面|排版)/u.test(text)) return 3;
      }
      return 1;
    }
  }
}

function segments(body: string, trackSubject: boolean) {
  const result: Segment[] = [];
  let simulatedAt = 0;
  let subjectLine = '';
  let incidentSubject = '';
  let paragraph = { provisional: false };
  let offset = 0;
  for (const line of body.split(/(?<=\n)/u)) {
    const title = line.match(/^\s*(#{1,6})\s+(.+?)\s*$/u);
    if (!line.trim() || title) {
      paragraph = { provisional: false };
      incidentSubject = '';
    }
    const heading =
      title?.[2] ??
      line.match(
        /^\s*(?:[-*]\s*)?((?:商品|品名|项目|品牌|客户|门店|报表|批次|批号|sku)(?:编号|名(?:称)?)?\s*[:：][^。！？!?;；\r\n]+)/iu,
      )?.[1];
    if (heading) {
      subjectLine = norm(heading);
      paragraph.provisional ||= planOrUnverified.test(subjectLine);
    }
    const explicitScenario =
      simulation.test(line) && (line.length <= 48 || /^\s*[^，。,.]{0,14}(?:[:：]|$)/u.test(line));
    if (title) {
      const level = title[1].length;
      if (simulatedAt >= level) simulatedAt = 0;
      if (!simulatedAt && simulation.test(title[2])) simulatedAt = level;
    } else if (!simulatedAt && explicitScenario) {
      simulatedAt = 1;
    }
    for (const match of line.matchAll(/[^。！？!?；;\r\n]+[。！？!?；;]*/gu)) {
      const chunks = match[0].length <= 300 ? [match[0]] : (match[0].match(/[^，,]{1,240}[，,]?|[，,]/gu) ?? []);
      let start = offset + match.index;
      for (const chunk of chunks) {
        const text = norm(chunk);
        const end = start + chunk.length;
        if (text && !title) {
          paragraph.provisional ||= planOrUnverified.test(text);
          let scope = subjectLine;
          if (trackSubject) {
            const { ids, names } = getSubject(text);
            if (ids.size || names.size) incidentSubject = text;
            // A subjectless incident sentence still describes the last named item in its paragraph.
            if (!generalRule.test(text) && incidentSubject && incidentSubject !== text) {
              scope = scope ? scope + '\n' + incidentSubject : incidentSubject;
            }
          }
          result.push({
            start: start + chunk.length - chunk.trimStart().length,
            end: start + chunk.trimEnd().length,
            text,
            subjectLine: scope,
            simulated: Boolean(simulatedAt) || simulation.test(text),
            paragraph,
          });
        }
        start = end;
      }
    }
    offset += line.length;
  }
  return result;
}

const genericWords = new Set(
  '业务 客户 商品 产品 项目 问题 目前 现在 之前 最近 已经 开始 完成 优化 进行 使用 通过 影响 方案 解释 行动 情况 资料 对照 验证 条件 核对 确认 查看 记录 反馈 具体 相关 想问 发现 还是 这个 那个 有关 什么 为什么 一般 今年 明年 文件 大家 我们 如何 哪里 有无 麻烦 需要 帮忙 分析 支持 哪个 处理 后续 变更 是否 可以 提供 小结 工作 会议 主题 结果 内容 材料 current last with which why please about'.split(
    ' ',
  ),
);
const words = (text: string) =>
  [...new Set(tokenizeForFts(text))].filter(
    (word) => word.length > 1 && !genericWords.has(word) && !/^\d+$/u.test(word),
  );

export function rankEvidence(turns: readonly string[], docs: readonly EvidenceDoc[]): EvidenceMatch | undefined {
  const latest = norm(turns.at(-1) ?? '');
  if (!latest) return;
  const previous = turns.slice(0, -1).map(norm).reverse();
  let earlier = '';
  let priorTopic: Topic | undefined;
  for (const turn of previous) {
    priorTopic = findTopic(turn);
    if (priorTopic) {
      earlier = turn;
      break;
    }
    if (topicShift.test(turn) || turn.length > 48 || !shortUnknown.test(turn)) break;
  }
  const latestTopic = findTopic(latest);
  const continued = Boolean(
    priorTopic &&
    subjectsAgree(getSubject(latest), getSubject(earlier)) &&
    !topicShift.test(latest) &&
    !/换成|另一(?:个|款|家|份)/u.test(latest) &&
    (hasAnswer(priorTopic, latest) ||
      (latest.length <= 48 &&
        (shortUnknown.test(latest) || (priorTopic === 'report-scope' && earlierScope.test(latest))))),
  );
  const topic = latestTopic ?? (continued ? priorTopic : undefined);
  const query = continued && topic === priorTopic ? earlier + '\n' + latest : latest;
  const querySubject = getSubject(query);
  const hasNamedObject = Boolean(querySubject.ids.size || querySubject.names.size);
  const terms = words(query).map((word) => ({
    word,
    exact: /[a-z0-9]/u.test(word)
      ? new RegExp('(?<![a-z0-9])' + word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&') + '(?![a-z0-9])', 'u')
      : undefined,
  }));
  const relevantTurns = [latest];
  for (const turn of topicShift.test(latest) ? [] : previous) {
    const earlierTopic = findTopic(turn);
    if ((earlierTopic && earlierTopic !== topic) || !subjectsAgree(querySubject, getSubject(turn))) break;
    if (earlierTopic === topic || (topic && hasAnswer(topic, turn))) relevantTurns.push(turn);
    else if (!shortUnknown.test(turn)) break;
    if (topicShift.test(turn)) break;
  }
  const resolved = Boolean(topic && relevantTurns.some((turn) => hasAnswer(topic, turn)));
  const known = topic && relevantTurns.some((turn) => evidenceStrength(topic, turn) >= 3);
  const candidates: Candidate[] = [];
  for (const [index, doc] of docs.entries()) {
    const sourceSegments = segments(doc.body, hasNamedObject);
    for (const [position, segment] of sourceSegments.entries()) {
      const windows = [segment];
      const next = sourceSegments[position + 1];
      if (
        topic &&
        next &&
        !segment.simulated &&
        !next.simulated &&
        next.end - segment.start <= 300 &&
        /^[ \t]*$/u.test(doc.body.slice(segment.end, next.start)) &&
        !queryAlternatives.test(segment.text) &&
        !queryAlternatives.test(next.text)
      ) {
        windows.push({ ...segment, end: next.end, text: norm(doc.body.slice(segment.start, next.end)) });
      }
      for (const window of windows) {
        const { text, start, end, simulated } = window;
        if (text.length < 6 || simulated) continue;
        const sourceSubject = getSubject(window.subjectLine ? window.subjectLine + '\n' + text : text);
        if (!subjectsAgree(querySubject, sourceSubject)) continue;
        const direct =
          [...querySubject.ids].some((id) => sourceSubject.ids.has(id)) ||
          [...querySubject.names].some((name) => sourceSubject.names.has(name) || text.includes(name));
        const matchingVersion = [...querySubject.versions].some((version) => sourceSubject.versions.has(version));
        const olderVersion = [...sourceSubject.versions].every((version) =>
          [...querySubject.versions].some((current) => Number(version) < Number(current)),
        );
        let strength = topic ? evidenceStrength(topic, text) : 0;
        if (strength >= 3 && window.paragraph.provisional) strength = 1;
        if (
          topic === 'package-approval' &&
          querySubject.versions.size &&
          sourceSubject.versions.size &&
          !matchingVersion &&
          (!olderVersion || strength === 4)
        )
          continue;
        const genericRule =
          /才|方可|必[须需]|规则|流程|以.{0,10}为准|应当|均需|有(?:抽检|质检)的|被(?:抽检|质检)的/u.test(text);
        const specificRecord = /本次|该批|这批|该商品|该物料|本单|那批|当班|当天|昨天|昨晚|当日/u.test(text);
        if (topic === 'package-approval' && !doc.attached && hasNamedObject && !direct) continue;
        if (strength >= 3 && hasNamedObject && !direct && !matchingVersion && (!genericRule || specificRecord))
          strength = 1;
        if (window !== segment && strength < 3) continue;
        const matching = terms
          .filter(({ word, exact }) => (exact ? exact.test(text) : text.includes(word)))
          .map(({ word }) => word);
        const weight = matching.reduce((sum, word) => sum + Math.min(5, word.length), 0);
        const lexical =
          (direct && matching.some((word) => !sourceSubject.ids.has(word))) || (matching.length >= 2 && weight >= 5);
        if (!strength && !lexical) continue;
        if (strength === 1 && topic === 'stock-release' && hasNamedObject && specificRecord && !direct) continue;
        candidates.push({ index, start, end, strength, score: weight, direct: direct || matchingVersion, text });
      }
    }
  }
  const compare = (a: Candidate, b: Candidate) => {
    const left = docs[a.index];
    const right = docs[b.index];
    const core = a.strength >= 3 && b.strength >= 3;
    return (
      Number(b.strength >= 3) - Number(a.strength >= 3) ||
      Number(b.direct) - Number(a.direct) ||
      Number(right.attached) - Number(left.attached) ||
      b.strength - a.strength ||
      (core ? 0 : b.score - a.score) ||
      Number(left.ref.kind === 'wiki') - Number(right.ref.kind === 'wiki') ||
      a.end - a.start - (b.end - b.start) ||
      left.ref.id.localeCompare(right.ref.id) ||
      a.start - b.start
    );
  };
  // A linked Wiki summary should not displace an equally relevant original already in scope.
  const originals = new Map<string, number>();
  const textRoots = new Map<string, Set<string>>();
  for (const candidate of candidates) {
    const doc = docs[candidate.index];
    const plain = candidate.text.replace(/[\p{P}\p{S}\s]/gu, '');
    const sharedRoots = textRoots.get(plain) ?? new Set<string>();
    doc.roots.forEach((root) => sharedRoots.add(root));
    textRoots.set(plain, sharedRoots);
    if (doc.ref.kind === 'wiki') continue;
    for (const root of doc.roots) {
      originals.set(root, Math.max(originals.get(root) ?? -1, candidate.strength));
    }
  }
  const ranked = candidates
    .filter(({ index, strength }) => {
      const doc = docs[index];
      return doc.ref.kind !== 'wiki' || !doc.roots.some((root) => (originals.get(root) ?? -1) >= strength);
    })
    .sort(compare);
  const hits: Quote[] = [];
  const usedDocs = new Set<number>();
  const usedRoots = new Set<string>();
  const usedText = new Set<string>();
  for (const { index, start, end, text } of ranked) {
    const plain = text.replace(/[\p{P}\p{S}\s]/gu, '');
    const roots = textRoots.get(plain)!;
    if (usedDocs.has(index) || usedText.has(plain) || [...roots].some((root) => usedRoots.has(root))) continue;
    usedDocs.add(index);
    usedText.add(plain);
    roots.forEach((root) => usedRoots.add(root));
    hits.push({ index, start, end });
    if (hits.length === 3) break;
  }
  if (!hits.length) return;
  const first = ranked[0];
  if (!topic || !first.strength) return { hits };
  const copy = guides[topic];
  const fresh = first.strength >= 3 && !resolved && !known && !simulation.test(query);
  let hint = fresh ? copy.hint : '';
  if (hint && topic === 'package-approval' && first.strength === 3) hint = '包装初审通过的可能只是部分内容。';
  const unasked = topic === 'report-scope' && shortUnknown.test(latest) && /(?:没(?:有)?|未)问/u.test(latest);
  const question = resolved
    ? copy.next
    : first.strength < 3
      ? copy.verify
      : unasked
        ? '找一家刚调走的店问采购同事。今天补做之前的报表，这家店还算在你名下吗？'
        : copy.question;
  const impact = resolved
    ? '已有业务答复，可以用实际记录核实，再据此确定下一步。'
    : first.strength >= 3
      ? copy.impact
      : '目前的原话只能核对其中一个环节，还需要补齐对应记录。';
  return { hits, guide: { topic, hint, impact, question, resolved } };
}
