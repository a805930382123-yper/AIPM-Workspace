export type FeedbackAdvice = {
  route: 'guide' | 'clarify' | 'verify' | 'request';
  reason: string;
  reply: string;
  technical: string;
  title: string;
};

type Assessment =
  'missing' | 'reproducible' | 'check' | 'entry-error' | 'verified-entry' | 'check-entry' | 'request' | 'unclear';

const missingEvidence =
  /(?:缺(?:少|了)?|没(?:有|拿到|给|留|存)?|未(?:提供|给|留)|拿不到|找不到)(?:提供|到|这次|当时|可用|关键|对照|对应|脱敏|过|一份|任何|的|可分享的|完整的|相关|原始){0,4}(?:样[本例]|明细|截图|原问|原始提问|字段)|(?:样[本例]|明细|截图|原问|字段).{0,8}(?:没给|未提供|没留|没拿到|不全|拿不到|补不出)/u;
const failedRepeat =
  /(?:没(?:能|有)?|无法|未(?!来)|不(?:能|稳定|容易|一定|再)|难以|很难).{0,8}复现|复现(?:不了|不出|失败|不稳定)|只出现过一次|偶发/u;
const repeatQuestion = /(?:能否|能不能|可否|是否).{0,8}复现|复现.{0,6}(?:吗|[？?])\s*$/u;
const repeatable = /(?:已经?|能(?:够)?|可以|每次都|确认能)(?:稳定|再次|重试后)?复现|(?:稳定复现|复现成功)(?:了|过)?/u;
const uncertainty =
  /能否|能不能|可否|是否|[吗？?][”」』]?\s*$|要是|如果|假如|请(?:先|帮忙)?(?:核实|验证|确认|复现)|建议(?:先)?(?:验证|复现)|复现(?:的话|后再|才)/u;
const entryTopic =
  /入口|操作路径|查询路径|操作说明|使用说明|操作手册|指南|在哪(?:里|儿)?(?:查|看|找|点)|怎么(?:查|看|进去)|从哪.{0,3}(?:进|查|点|看)/u;
const entryQuestion =
  /在哪.{0,3}(?:查|看|找|进)|哪里(?:可以|能)?(?:查|看)|怎么(?:查|看|进)|(?:想|要|需要)(?:查|看)|从哪.{0,3}(?:进|查|点|看)/u;
const entryUnavailable = /打不开|点不开|进不去|不可用|不能用|无法(?:打开|访问)|失效|已下线/u;
const clauseBreak = /[。！；\r\n;!]+|(?<=[？?])|(?<!\p{Nd})[，,]|[，,](?!\p{Nd})|(?<!不)但(?:是)?|不过|然而|却/u;
const permission =
  /(?:申请|开通|变更|调整|缺少).{0,8}(?:权限|授权)|权限(?:申请|范围|配置|怎么开)|角色不对|敏感数据|(?:群里|公开).{0,8}(?:密码|密钥|令牌)/u;
const accessProblem =
  /(?:没(?:有)?|无)(?:查看|访问|数据|操作)?权限|权限(?:不够|不足|被拒)|访问受限|无权|越权|数据串了|看[到见]了?别的区域|没授权|泄露/u;
const error =
  /报错|白屏|闪退|超时|转圈|卡死|错误码|提示失败|加载失败|无法提交|提交不了|没有返回|入口.{0,8}(?:打不开|点不开|进不去|不可用|不能用|无法(?:打开|访问)|失效|已下线)|(?:打不开|点不开|进不去).{0,6}入口/u;
const anomalySignals = [
  error,
  accessProblem,
  /失败|(?:进|打开|访问)不去|保存后.{0,12}(?:筛选|条件).{0,8}(?:没了|丢了|不生效|被清空)/u,
  /没出数|少算|多算|少了(?:一|几|\d+)(?:行|条|项)|数字.{0,6}(?:不对|不一致)|结果.{0,8}(?:不对|对不上|为空)|对不上|合不上|有差(?:额|异|距)|不一致|有出入|明显(?:偏高|偏低)|口径.{0,6}(?:疑问|有差别|不同|不一样)|(?:比|对照).{0,18}(?:高[了出]|低[了于]|少[了算]|多[了算])/u,
  /(?:库存|可配).{0,6}突然变|(?:有货|已(?:经)?签收|已(?:经)?到货).{0,14}(?:可配|库存).{0,6}没变/u,
];
const request =
  /^\s*能(?:记住|保存|复用)|想(?:要)?(?:新增|增加|加上|支持|保存|复用|保留|记住)|希望.{0,8}(?:新增|增加|加上|支持|保存|复用|保留|记住|能配|能按|能加|能看)|(?:想|希望|能否|能不能|可否).{0,10}(?:记住|复用|默认|保存|新增|增加|加上|补一列|出一个|加一列)|建议.{0,6}(?:新增|增加|支持|保存|复用)|(?:能否|能不能|可否)(?:加|做|出|支持)|(?:想|希望|能不能).{0,8}(?:区分|拆开).{0,6}(?:库存|可配|在途)|新(?:能力|功能|需求)/u;
const changeQuestion =
  /^(?:请问)?(?:能|可以).{0,12}(?:新增|增加|加(?:上|按|个|一列|一项|一个)|补一列|(?:保存|记住|复用).{0,12}(?:筛选|条件)|(?:筛选|条件).{0,8}(?:保存|记住|复用)).*(?:吗[？?]?|[？?])$/u;

const metrics = [
  [/销售净额|净销售额/u, '净销售额', '核对实收、折扣和退货归属。'],
  [/毛利率/u, '毛利率', '核对收入分母和成本来源，再复算毛利率。'],
  [/净出货额/u, '净出货额', '按实际出库明细核算，检查退回冲减、折扣、含税和统计日期。'],
  [/出货金额|(?<!净)出货额|出库金额/u, '出货金额', '逐单核对实际出库日期、仓店范围、促销归属和退货处理。'],
  [/客单价/u, '客单价', '核对成交额和有效订单数，检查退款、拆单和重复计数。'],
  [/(?<!净)销售额|销额/u, '销售额', '核对含税、折扣、退货及其归属周期。'],
  [/销量|销售量/u, '销量', '核对销售单位换算以及退货的计入周期。'],
  [/订单量|订单数/u, '订单数', '核对有效订单状态和订单去重。'],
] as const;
type Metric = (typeof metrics)[number];
type Decision = { assessment: Assessment; entryMetric?: Metric; generalScope?: boolean; requestText?: string };

function decideEntry(clauses: string[]): Decision {
  const [first, ...followups] = clauses;
  const record =
    /^(?:已(?:经)?(?:核实|确认|验证|实测)|经(?:过)?(?:核实|确认|验证)|实测)(?:过)?(?:查询)?入口(?:确实)?(?:可(?:以)?|能(?:够)?)(?:查询|查看|查|看)([\p{L}\p{N}]{1,32})$/u.exec(
      first,
    );
  const target = record?.[1];
  if (target) {
    const subjectMetrics = metrics.filter(([signal]) => signal.test(target));
    const metric = subjectMetrics.length === 1 ? subjectMetrics[0] : undefined;
    const alias = metric?.[0].exec(target)?.[0];
    if (metric && alias && target.endsWith(alias) && !/[但却又或也想需能可看查问和与并未没不]/u.test(target)) {
      const generalScope = target === alias || target === `门店${alias}`;
      const operationQuestions = followups.filter((part) => part !== '第一次操作');
      const applicable =
        operationQuestions.length > 0 &&
        operationQuestions.every((part) => {
          const question = part.replace(/[？?]$/u, '');
          if (
            /^(?:(?:使用人|同事)?想知道操作步骤|(?:需要知道|想知道)?(?:该|应该)?怎么核对查询条件|(?:请问)?(?:怎么|如何)(?:操作|查询|查|使用)(?:这个入口)?)$/u.test(
              question,
            )
          ) {
            return true;
          }
          return (
            question === `怎么查${target}` ||
            question === `如何查${target}` ||
            question === `${target}在哪里查` ||
            question === `${target}怎么查`
          );
        });
      if (applicable) return { assessment: 'verified-entry', entryMetric: metric, generalScope };
    }
  }

  const questions = target ? followups : clauses;
  const current = questions
    .filter((part) => entryQuestion.test(part) && !/(?:核实|确认|验证|实测).{0,12}入口/u.test(part))
    .at(-1);
  const question = current?.replace(/(?:吗)?[？?]?$/u, '') ?? '';
  const askedObject =
    /^(?:请问)?(?:怎么|如何|在哪(?:里|儿)?|哪里)(?:可以|能)?(?:查询|查看|查|看)(.+)$/u.exec(question)?.[1] ??
    /^(.+?)(?:怎么|如何|在哪(?:里|儿)?|哪里)(?:查询|查看|查|看)$/u.exec(question)?.[1];
  const currentMetrics =
    askedObject && !/[但却或又和与并未没不]/u.test(askedObject)
      ? metrics.filter(([signal]) => {
          const match = signal.exec(askedObject);
          return match && match.index + match[0].length === askedObject.length;
        })
      : [];
  return { assessment: 'check-entry', entryMetric: currentMetrics.length === 1 ? currentMetrics[0] : undefined };
}

function hasZeroAllocatable(clauses: string[]): boolean {
  return clauses.some((part) => {
    if (!reportsIssue(part) || /[吗么][？?]?\s*$|^\s*(?:能否|是否|能不能)/u.test(part)) return false;
    const quantity =
      /可配(?:数量?|量)?\s*(?:(?:还|仍|一直)(?:是|为)?|显示为?|为|是)?\s*[:：]?\s*(零(?!点|件)|\d+(?:[.,]\d+)*)/u.exec(
        part.normalize('NFKC'),
      )?.[1];
    return quantity !== undefined && /^(?:零|0+(?:[.,]0+)?)$/u.test(quantity);
  });
}

function reportsIssue(part: string): boolean {
  return !/^(?:如果|假如|要是)|(?:没有|没再|未见|没见|并无|无|并未|没有发生|没有出现)(?:任何|再|实际|看到)?(?:报错|错误|差异|失败|权限问题|泄露|少算|多算)|(?:报错|数字不对)了?吗[？?]?$/u.test(
    part.trim(),
  );
}

function assessClauses(clauses: string[], zeroAllocatable: boolean, cannotRepeat: boolean): Decision {
  const discussingEntry = clauses.some((part) => entryTopic.test(part) || entryQuestion.test(part));
  if (discussingEntry && clauses.some((part) => reportsIssue(part) && entryUnavailable.test(part))) {
    return { assessment: 'entry-error' };
  }
  const hasIssue =
    zeroAllocatable || clauses.some((part) => reportsIssue(part) && anomalySignals.some((signal) => signal.test(part)));
  if (
    (!discussingEntry || hasIssue || cannotRepeat) &&
    clauses.some(
      (part) =>
        missingEvidence.test(part) &&
        !/(?:不缺|不是.{0,5}(?:缺|没)|没有缺|不需要).{0,10}(?:样[本例]|明细|截图|字段)/u.test(part),
    )
  ) {
    return { assessment: 'missing' };
  }
  if (!cannotRepeat && clauses.some((part) => repeatable.test(part) && !uncertainty.test(part))) {
    return { assessment: 'reproducible' };
  }
  if (cannotRepeat || hasIssue) return { assessment: 'check' };
  const requestText = clauses
    .filter(
      (part) =>
        (request.test(part) || changeQuestion.test(part)) &&
        !/(?:并非|不是|不想|不用|不必|无需|不需要|没打算|先不|暂不|不要|(?<!能)不能|不可以).{0,8}(?:新增|增加|新功能|新需求|加|支持|保存|复用|记住)|不(?:增加|新增|加|保存|复用)/u.test(
          part,
        ),
    )
    .join('，');
  if (requestText) return { assessment: 'request', requestText };
  return discussingEntry ? decideEntry(clauses) : { assessment: 'unclear' };
}

function analyzeFeedback(text: string) {
  const clauses = text
    .split(clauseBreak)
    .map((part) => part.trim())
    .filter(Boolean);
  const cannotRepeat = clauses.some((part) => failedRepeat.test(part) && !repeatQuestion.test(part.trim()));
  const zeroAllocatable = hasZeroAllocatable(clauses);
  return { clauses, zeroAllocatable, cannotRepeat, ...assessClauses(clauses, zeroAllocatable, cannotRepeat) };
}

export function assessFeedback(text: string): Assessment {
  return analyzeFeedback(text).assessment;
}

type Topic = {
  title: string;
  phenomenon: string;
  question: string;
  actualExpected: string;
  recheck: string;
};

const permissions: Topic = {
  title: '核对访问权限',
  phenomenon: '反馈涉及能否访问页面或看到授权范围内的数据。',
  question: '麻烦说下卡在哪一步，发脱敏提示就行。账号和凭据请别发群里。',
  actualExpected: '确认当前角色看到的内容、卡住的操作，以及按授权范围应该可见的数据。',
  recheck:
    '用获准的同角色测试环境重走该步骤，对照角色配置和数据范围。记录可见、不可见的边界；检查授权变更前后的测试结果。',
};
const errors: Topic = {
  title: '核对操作报错',
  phenomenon: '操作时出现报错或页面卡住，发生条件待确认。',
  question: '方便说下点到哪一步时卡住，以及当时出现的脱敏提示吗？',
  actualExpected: '确认卡住的步骤、页面实际提示或状态，以及这一步预期返回的页面或结果。',
  recheck: '在测试环境固定客户端版本和角色，按最短步骤重试。再用一组可用的脱敏输入作对照，记录发生时间和首次失败处。',
};
const inventory: Topic = {
  title: '核对库存与可配量',
  phenomenon: '需对照实物库存、可配量和签收入库状态。',
  question: '方便给一个脱敏商品的可配量例子吗？同时说下你取数时看到的库存状态。',
  actualExpected: '确认看到的是实物库存、可配量还是在途量，并补上预期哪些库存状态应当计入。',
  recheck: '在同一商品、仓店和库存快照下，对齐签收或入库状态。分别对照占用、锁定和在途明细，逐项核算可配量。',
};
const filters: Topic = {
  title: '核对报表筛选复用',
  phenomenon: '报表再次使用时，哪些筛选可以沿用、哪些要随周期变化待确认。',
  question: '每次都要重选哪些条件？哪些条件应该跟着报表周期变？',
  actualExpected: '记录当前预填及实际生效的条件，确认希望保留的固定范围和需要每期更新的比较周期。',
  recheck: '用同一角色跑相邻两期，分别对照手选条件和当前保存结果。核对门店、品类、月份、比较期和一行报表明细。',
};
const purchase: Topic = {
  title: '核对到货金额',
  phenomenon: '反馈涉及采购单金额和实际到货金额的差异。',
  question: '方便给一行脱敏的采购单和对应的收货记录吗？保留收货日期和金额口径就行。',
  actualExpected: '记录报表的到货金额及相对应的采购单行，确认按订单日期还是实际收货日期归期。',
  recheck: '用采购单行关联收货明细，按日期筛选实际到货。用实收数量和单价复算金额，核对部分到货、退货和含税口径。',
};
const general: Topic = {
  title: '核对群反馈',
  phenomenon: '待确认具体操作以及看到的结果。',
  question: '方便说下当时怎么操作、希望看到什么结果吗？',
  actualExpected: '补一例实际操作的结果和当时预期看到的结果。',
  recheck: '固定角色、版本和输入重走最短操作路径，再换一份可用的脱敏样例，记录在哪一步出现差异。',
};
const newCapability: Topic = {
  title: '评估新增功能需求',
  phenomenon: '反馈提出新增功能，需要确认使用场景和期望产出。',
  question: '方便举一个日常会用到的例子，说下希望得到什么结果吗？',
  actualExpected: '记录当前做法，以及希望系统新增的动作和产出。',
  recheck: '按日常用例核对现有功能能覆盖的步骤，记录还需新增的能力与适用范围。',
};
const grouping: Topic = {
  title: '评估报表分组需求',
  phenomenon: '反馈希望按业务维度拆分报表结果。',
  question: '分组后主要想比较哪些指标？方便举一个日常会用到的例子吗？',
  actualExpected: '记录现在的汇总层级和希望新增的分组层级、展示及合计方式。',
  recheck: '选一份脱敏报表，手工按预期分组，核对分组结果与原合计，并检查门店和角色权限。',
};

export function buildFeedbackAdvice(text: string): FeedbackAdvice {
  const { clauses, zeroAllocatable, cannotRepeat, assessment, entryMetric, generalScope, requestText } =
    analyzeFeedback(text);
  const topicText = requestText ?? text;
  const issueClauses = clauses.filter(reportsIssue);
  const metric =
    assessment === 'check-entry' || assessment === 'verified-entry' || assessment === 'entry-error'
      ? entryMetric
      : metrics.find(([signal]) => signal.test(topicText));
  let topic = general;
  if (issueClauses.some((part) => accessProblem.test(part))) {
    topic = permissions;
  } else if (assessment === 'entry-error' || issueClauses.some((part) => error.test(part))) {
    topic = errors;
  } else if (/到货金额|收货金额|采购单.{0,8}(?:金额|对账)/u.test(topicText)) {
    topic = purchase;
  } else if (issueClauses.some((part) => permission.test(part))) {
    topic = permissions;
  } else if (zeroAllocatable || (!metric && /可配|实存|库存|到货|在途|签收/u.test(topicText))) {
    topic = inventory;
  } else if (
    /筛选.{0,8}(?:保存|记住|复用|丢)|(?:保存|记住|复用|默认).{0,10}(?:筛选|条件)|重选|重新(?:勾选|选)|每次.{0,8}(?:勾选|筛选)/u.test(
      topicText,
    )
  ) {
    topic = filters;
  } else if (requestText && /按.{1,12}(?:分组|分层)/u.test(requestText)) {
    topic = grouping;
  } else if (metric || /取数|口径|对[账帐]|日切|汇总|对不上|数据差异/u.test(topicText)) {
    const subject = metric?.[1] ?? '指标';
    const check = metric?.[2] ?? '核对空值、去重和显示单位。';
    topic = {
      title: requestText ? `评估${subject}需求` : `核对${subject}口径`,
      phenomenon:
        assessment === 'request'
          ? `反馈提出要使用${subject}，统计方式待确认。`
          : assessment === 'verified-entry' || assessment === 'check-entry'
            ? `需要按业务范围和周期查询${subject}。`
            : `反馈需要对照页面与业务资料中的${subject}结果。`,
      question: `方便给一行可分享的${subject}对照明细，带上时间和门店范围吗？`,
      actualExpected: `记下页面显示的${subject}和用于对账的预期结果，确认两边各自的指标定义。`,
      recheck: `先统一门店、渠道、日切和汇总层级，从一行明细对到总计。${check}`,
    };
  } else if (requestText) {
    topic = newCapability;
  }

  let route: FeedbackAdvice['route'] = 'clarify';
  let reason = '反馈里还缺操作背景或预期结果，先确认要解决的问题。';
  let reply = `收到。${topic.question}`;
  let next = topic.question;
  let phenomenon = topic.phenomenon;
  if (topic === inventory && zeroAllocatable) {
    phenomenon = '反馈里可配结果为零，待核对当时的实物库存和签收入库状态。';
  }
  switch (assessment) {
    case 'missing':
      reason = '还缺对照材料，先补样本，再判断差异出在哪一步。';
      if (topic === general || topic === filters) {
        next = '方便补一份脱敏的实际结果，说明预期看到什么吗？';
        reply = next;
      }
      break;
    case 'reproducible':
      route = 'verify';
      reason = '反馈提到可以重复遇到，需在同样条件下复查。';
      next = '补发生条件和一份脱敏结果，记录复查是否出现同样现象。';
      break;
    case 'check':
      route = 'verify';
      reason = cannotRepeat ? '反馈尚未稳定复现，先记下发生条件。' : '反馈描述了异常，需复查原因和影响范围。';
      next = cannotRepeat
        ? '目前尚未稳定复现。补首次发生的时间和脱敏记录，按原条件重试并记录结果。'
        : '补首次出现差异的步骤，以及该步骤的一份脱敏结果。';
      break;
    case 'entry-error':
      route = 'verify';
      reason = '反馈提到入口当前无法使用，先核对发生条件。';
      next = '补发现异常的页面、角色、发生时间和脱敏提示，按原路径核对是否仍可打开。';
      break;
    case 'verified-entry':
      route = 'guide';
      reason = '反馈里有本次查询路径可用的核实记录，可以先给操作建议。';
      reply =
        generalScope && metric
          ? `在查询入口可以先按「查某家门店上周的${metric[1]}」试一下。换成实际门店和周期，查完核对显示的范围。`
          : '从查询入口开始，沿用已核实的对象、范围和周期，查询后核对页面显示的筛选条件。';
      next = '补入口说明和核实范围，确认这次仍适用。';
      break;
    case 'check-entry':
      reason = '入口位置或这次能否使用还待确认。';
      topic = {
        title: metric ? `确认${metric[1]}查询入口` : '确认查询入口',
        phenomenon: metric ? `需要确认${metric[1]}的查询位置和适用范围。` : '需要确认当前查询要走哪个入口。',
        question: metric
          ? `想看哪个范围、哪个时段的${metric[1]}？如果已经试过某个页面，方便说下是哪个页面吗？`
          : '想查哪项指标、哪个范围和时段？如果已经试过某个页面，方便说下是哪个页面吗？',
        actualExpected: '记录已尝试的页面、查询目标和业务范围，确认这次需要找到的入口。',
        recheck: '按相同角色核对可见菜单、查询权限和入口支持的指标、范围及周期。',
      };
      reply = topic.question;
      phenomenon = topic.phenomenon;
      next = '补要完成的任务和已尝试的页面。核实同角色能否从入口完成这次操作。';
      break;
    case 'request':
      route = 'request';
      reason = '反馈在提议新增做法，先确认实际使用场景和现有能力。';
      reply = `收到这个需求，先了解一下使用场景。${topic.question}`;
      next = '补一个日常案例、使用频率和需要保留的步骤，供后续评估。';
      if (
        topic === filters &&
        clauses.some((part) => /门店|品类|品牌|供应商|渠道/u.test(part) && /重选|筛选|记住/u.test(part))
      ) {
        reply = '收到。换报表周期时，对比期需要一起往后推吗？门店权限有变化时，希望怎么处理之前的筛选？';
        phenomenon = '反复选择报表筛选条件，希望沿用选好的范围并更新报表周期。';
      } else if (metric?.[1] === '净出货额' || metric?.[1] === '出货金额') {
        reply = `收到。${metric[1]}希望按出库日期还是签收日期统计？退回的货需要计入哪个周期？`;
        next = '补一例已有的出库和退货明细，以及希望在月报看到的统计周期。';
      }
      break;
  }

  const sample =
    /(?:^|[\r\n])\s*[【[(（]?(?:虚构(?:示例|样例|反馈)|模拟(?:示例|样例|反馈)|演练(?:示例|样例))(?:[】\])）]|[：:]|\s|$)/u.test(
      text,
    )
      ? '【虚构示例】'
      : '';
  return {
    route,
    reason: sample + reason,
    reply: sample + reply,
    technical: [
      `${sample}技术核对（待核实）`,
      `反馈现象：${phenomenon}`,
      `实际与预期：${topic.actualExpected}`,
      `复查：${topic.recheck}`,
      `待补：${next}`,
    ].join('\n'),
    title: sample + topic.title,
  };
}
