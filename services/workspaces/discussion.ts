type DiscussionGuide = { advice: string; question: string; next?: 'concept' | 'demo' | 'review' };

const report =
  /[日周月季年]报|(?:例行|定期|周期|经营)报表|(?:每[日周月季年]|定期).{0,12}(?:拉|取|导出|汇总).{0,8}(?:数据|明细|指标)/u;
const fixedScope = /固定.{0,8}(?:筛选|门店|品类|条件)|(?:门店|品类|条件|筛选).{0,10}固定/u;
const changesPeriod = /(?:只|主要)(?:用|要)?(?:换|改|调整).{0,6}(?:日期|月份|周期|时间)/u;
const reselection = /重选|重新(?:选|勾选)|(?:反复|重复)(?:选|勾选)/u;
const attribution =
  /归因|贡献拆解|导致.{0,8}(?:跌|降|下滑|掉量)|(?:跌|降|下滑|掉量).{0,8}(?:原因|因为|导致|归咎|是不是|为什么)|为什么.{0,12}(?:跌|降|下滑|掉量)/u;
const inventory = /缺货|断货|收货|签收|入库|上架|可售|在途/u;
const packaging = /包装|样品|打样|标签.{0,8}版本|版本.{0,8}标签/u;
const newScope =
  /(?:换|切到|另一个|不同).{0,5}(?:话题|客户|合作方|经销商|项目)|(?:客户|合作方|经销商)\s*(?:[：:=“"「『]|[甲乙丙丁戊己庚辛壬癸]|[a-z0-9]|[\p{Script=Han}]{1,12}(?:公司|集团|超市|连锁))|(?:[甲乙丙丁戊己庚辛壬癸]|[a-z0-9][a-z0-9_-]*)\s*(?:客户|经销商)/iu;
const simulation = /^(?:[#\s]*(?:模拟|假设)(?:场景|案例|访谈|问答|记录|样本|数据)|以下(?:仅|只是|为).{0,5}演练)/u;
const continuation =
  /^(?:对[，,]|那|好[，,])?\s*(?:我想|想|先|可以)?(?:试一[下遍次]|试试|跑(?:一下|个)?\s*demo|做(?:一下|个)?\s*demo|怎么(?:核对|验证|试)|接下来怎么做)(?:吗|吧|呢)?[？?。！!\s]*$/iu;

function topic(text: string) {
  if (report.test(text)) return 'report';
  if (attribution.test(text)) return 'attribution';
  if (packaging.test(text)) return 'packaging';
  if (inventory.test(text)) return 'inventory';
}

export function discussionGuide(text: string, earlier: readonly string[] = []): DiscussionGuide {
  const current = text.trim();
  let work = topic(current);
  let fixed = fixedScope.test(current) || changesPeriod.test(current);
  const reselects = reselection.test(current);
  const reportDetail =
    fixed || /(?:财务|结算|关账).{0,8}(?:周期|月份|账期)|账期.{0,8}(?:确认|结算|关账)/u.test(current);
  if (!work && !newScope.test(current) && (continuation.test(current) || reportDetail)) {
    // Only bridge a short follow-up. An intervening unrelated topic ends the thread.
    for (const candidate of earlier.slice(-3).reverse()) {
      if (newScope.test(candidate) || simulation.test(candidate)) break;
      const prior = topic(candidate);
      if (prior) {
        if (!reportDetail || prior === 'report') {
          work = prior;
          fixed ||= fixedScope.test(candidate) || changesPeriod.test(candidate);
        }
        break;
      }
      if (!fixedScope.test(candidate) && !changesPeriod.test(candidate)) break;
      fixed = true;
    }
  }

  const wantsDemo =
    /(?:想|先|试|做|跑|看|搭).{0,6}(?:demo|演示)|试一(?:下|遍|次)|试试|^(?:demo|演示)[？?。！!\s]*$/iu.test(current);
  if (work === 'report') {
    if (wantsDemo) {
      return {
        advice: '从现有报表跑一个小演示。换一期，对照原报的一项总计和一行明细，顺手试一次临时改筛选。',
        question: '哪一个关账月份有现成的报表和明细，可以作为对照？',
        next: 'demo',
      };
    }
    if (fixed) {
      return {
        advice: '先把固定范围存成可改的报表模板。每次打开先核对月份，补跑旧月份时也能改筛选。',
        question: '拿同一份模板补跑上月时，门店或品类会按当时范围选吗？',
      };
    }
    if (reselects) {
      return {
        advice: '先试保存常用筛选，打开报表时显示实际范围。补跑旧月份时，允许换回当时的范围。',
        question: '现有报表能保存这组筛选，并在下次打开时修改吗？',
      };
    }
    return {
      advice: '先用最近两期报表找出重复选择的条件，试一个可改的模板。补跑旧报表时再核对当时的范围。',
      question: '每次重做报表，最想省掉的是哪一步？',
    };
  }
  if (work === 'attribution') {
    return {
      advice: '先比同店同品的可比时段，再核对异常与销量变化谁在前。活动结束也可能引起同样的变化。',
      question: '有没有同期没有这个异常、销量却也发生变化的门店？',
      next: wantsDemo ? 'demo' : 'review',
    };
  }
  if (work === 'packaging') {
    return {
      advice: '让样品、评审记录和放行标准都指向同一版。外观通过时，标签或质检材料可能还没过。',
      question: '最近一次通过记录里，有标明当时审核的样品或文件版本吗？',
      next: wantsDemo ? 'demo' : /上线|量产|放行|印刷/u.test(current) ? 'review' : undefined,
    };
  }
  if (work === 'inventory') {
    const times = current.match(/\b\d{1,2}[:：]\d{2}\b|\d{1,2}\s*[点时]/gu);
    return {
      advice: '用同一门店、同一商品对齐收货和可售库存的时间。签收后还可能未入可售库存，或数量已被锁定。',
      question:
        times && times.length >= 2
          ? '从收货到缺货提示之间，可售数量在哪条记录上有变化？'
          : '收货记录和缺货提示各是什么时间？',
      next: wantsDemo ? 'demo' : undefined,
    };
  }
  if (wantsDemo) {
    return {
      advice: '取一份脱敏样例，让现有流程和演示各跑一次。样例里留一个输入不全的情况，看看能否说清缺什么。',
      question: '哪一件做过的任务有现成的输入和预期结果？',
      next: 'demo',
    };
  }
  const repeatsFilters =
    reselects &&
    /每个?(?:天|日|周|星期|月|季|年)|按[日周月季年]|定期|例行/u.test(current) &&
    /门店|品类|范围|筛选|条件|渠道|地区/u.test(current);
  if (repeatsFilters || (fixedScope.test(current) && changesPeriod.test(current))) {
    return {
      advice: '先试保存常用筛选，把每期要改的日期单独留给这次操作。补跑旧数据时还能调整筛选。',
      question: '现有入口能保存这组筛选，并在下次打开时修改吗？',
    };
  }
  const next = /评审|复核结论|判断依据/u.test(current)
    ? 'review'
    : /产品构想|新方案|设计|改造|做个功能/u.test(current)
      ? 'concept'
      : undefined;
  return {
    advice: '先看一例实际任务，找到第一次和预期不一样的地方。也查一下前一环节交过来的信息有没有缺项。',
    question: '最近一次，你是拿什么结果判断这一步做对了的？',
    next,
  };
}
