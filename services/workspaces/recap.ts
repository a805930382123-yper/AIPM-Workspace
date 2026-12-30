import { inputQuote, localBusinessSections } from './business-local.ts';
import { businessModes, isBusinessMode } from './business.ts';
import { discussionGuide } from './discussion.ts';
import {
  emptyQuestionText,
  spaceLimits,
  type Recap,
  type RecapTurn,
  type SpaceMessage,
  type SpaceView,
} from './types.ts';

type Assistant = Extract<SpaceMessage, { role: 'assistant' }>;
type User = Extract<SpaceMessage, { role: 'user' }>;
type Round = { user: User; reply?: Assistant };

const maxModelMaterial = 30_000;
const noSelection = '请选择尚未整理的已存讨论。';
const noNewContent = '所选讨论没有可新增的正文或待确认问题。';
const noModelMaterial = '所选讨论的模型材料超过 30,000 字。减少所选轮次后可再提炼，本机整理仍可使用。';
const noModelResult = '这份模型提炼已无法采纳。请重新核对待整理轮次。';
const qualifiedNotes = '限制和修正';
const modelNotes = '目前的情况（请核对）';
const replyBoilerplate =
  /^(?:以下是(?:根据.{0,25}整理的)?(?:小结|整理结果|建议)|总结如下|建议如下|(?:小结|说明|建议|整理结果|具体建议|下一步|结论|原因|说明和建议|待确认问题))[。．：:!！\s]*$/u;

function pendingRounds(view: SpaceView): Round[] {
  if (view.blocked) return [];
  const processed = new Set(view.recappedTurnIds);
  return view.messages.flatMap((user, index, messages): Round[] => {
    if (user.role !== 'user' || processed.has(user.id)) return [];
    const reply = messages[index + 1];
    if (reply?.role !== 'assistant') return [{ user }];
    if (reply.adopted || reply.selection || reply.recapIds || reply.mode === 'rewrite' || reply.mode === 'review') {
      return [];
    }
    return [{ user, reply }];
  });
}

export function recapTurns(view: SpaceView): RecapTurn[] {
  return pendingRounds(view).map(({ user, reply }) => ({
    id: user.id,
    at: user.at,
    text: user.text === emptyQuestionText ? '' : user.text,
    ...(reply ? { replyId: reply.id } : {}),
  }));
}

function itemText(line: string) {
  return line
    .trim()
    .replace(/^(?:>[ \t]*)+/u, '')
    .replace(/^#{1,6}[ \t]+/u, '')
    .replace(/^(?:[-+*][ \t]+|\d+(?:[.)][ \t]+|、[ \t]*))(?:\[[ xX]\][ \t]+)?/u, '')
    .trim();
}

function key(text: string) {
  const literal = /^(`{3,})text\r?\n([\s\S]*?)\r?\n\1$/u.exec(text);
  if (literal) text = literal[2];
  return itemText(text)
    .replace(/\\([\\`*_{}[\]()<>#+\-.!|~&])/gu, '$1')
    .replace(/\*\*([^*]+)\*\*|`([^`]+)`/gu, '$1$2')
    .replace(/[。.!?！？；;]+$/u, '')
    .trimEnd();
}

function parts(text: string, skipQuotes = false) {
  const pieces: string[] = [];
  let fence = '';
  let literal = '';
  for (const line of text.replace(/\0/gu, '').split(/\r\n?|\n/u)) {
    if (skipQuotes && /^\s*>/u.test(line)) continue;
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fence) {
      literal += `\n${line}`;
      if (marker?.startsWith(fence) && line.trim() === marker) {
        pieces.push(literal);
        fence = '';
      }
    } else if (marker) {
      fence = marker;
      literal = line;
    } else {
      const value = itemText(line);
      // Keep quotations, code, links and data rows together so their punctuation stays literal.
      if (/[`|“”‘’「」『』]|\]\(|https?:\/\//iu.test(value)) pieces.push(value);
      else pieces.push(...value.split(/(?<=[。！？；?])(?=[^。！？；?*_~)"'])/u).map((part) => part.trim()));
    }
  }
  if (fence) pieces.push(literal);
  return pieces;
}

const questionLabel = /^(?:待确认(?:问题)?|问题|待核实|疑问)\s*[：:]\s*/u;
const constraints =
  /(?:原先|原来以为|更正|修正|纠正|改口|实际是|应改为|先不|暂不|不再|不是|并非|并未|并不|不能|不等于|不代表|尚[未无]|还[没未]|无法|没有|没能|未(?:获|能|有|确认|验证|核实|提供|明确|批准)|无(?:法|证据)|不确定|待(?:验证|证实)|可能|假设|模拟(?!器)|如果|假如|\b(?:not|unverified|could|if)\b)/iu;
const asks =
  /^(?:请问|想问|想知道|为什么|怎么|怎样|如何|哪[个些里几种项]|什么|谁|何时|能否|能不能|是否|是不是|what\b|which\b|who\b|when\b|where\b|why\b|how\b|whether\b)/iu;
const thin =
  /^(?:[\p{P}\p{S}\s]*|是|好(?:的)?|收到|明白(?:了)?|谢谢|先这样|继续(?:吧)?|如上|同上|是的|对(?:的)?|嗯+|ok(?:ay)?|thanks|yes|no|(?:(?:请|麻烦)\s*)?(?:帮我)?(?:继续)?整理(?:一下)?(?:成(?:草稿|手稿))?(?:吧)?)[。.!！?？\s]*$/iu;
const planning =
  /^(?:先|再|最后|请|建议|应当|核对|复核|确认|核实|验证|测试|检查|对照|比较|保留|补[充齐]|收集|记录|选择|选取|拆分|列出|对账|准备|建立|把|以|用|按|拿|将|拟)/u;
const pendingSuffix = /(?:有待|仍待|待)(?:核对|确认|核实)[。.]?$/u;
const genericPending =
  /^(?:(?:[尚仍还]?需(?:要)?(?:再|进一步)?|请|待)(?:核实|确认|核对)(?:一下)?|(?:请|需|待)(?:补充资料|进一步核实))[。.!！?？\s]*$/u;

function isQuestion(text: string) {
  return questionLabel.test(text) || /[?？][”’」』）)]*$/u.test(text) || asks.test(text) || pendingSuffix.test(text);
}

function questionText(text: string) {
  return itemText(text).replace(questionLabel, '');
}

const unverified =
  /(?:仍待|尚待|待核|未定|待确认|不清楚|待定|(?:还|尚|仍)?(?:需|有待)(?:要|再|进一步)?(?:核实|确认|核对))/u;
const insufficient =
  /(?:无法|不能|无从|尚难)(?:直接|据此)?(?:判断|确认|确定|核实|回答)|(?:没有|缺少|缺乏|尚无)(?:足够|充分|可靠|明确|可用)?(?:资料|信息|材料|证据|样本|依据|数据)|(?:资料|信息|材料|证据|依据|数据)(?:仍然|仍|尚)?(?:不足|不全|不详)|不确定|未见结论/u;
const conjecture = /可能|也许|推测|假设|虚构|模拟(?!器)|例如|比如|示例|预计|大概|看起来/u;
const directive =
  /^(?:先|再|最后|请|建议|应当|试着|可以(?:先|再|试着))|(?:可由|拟由|建议|可以考虑|应由|计划(?:于|在|先|完成|安排))/u;
const asksForAdvice = /(?:怎么|怎样|如何|有何建议|有什么建议|哪些(?:做法|方案|步骤)|区分哪|分开哪|拆分哪)/u;
const fillerWords =
  /什么是|什么样|为什么|为何|是否|是不是|已经|能不能|能否|如何|怎么|怎样|哪些|第一步|进一步|希望|请问|助手|目前|有关|问题|情况|相关|内容|事情|值得|通常|非常|十分|重要|必要|关键|确实|建议|可以|需要|如上|如此|的|和|很/gu;
const topicRuns =
  /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{2fa1f}\u{30000}-\u{323af}]+|[a-z0-9][a-z0-9_-]+/gu;

// Fixed adjacent pairs keep the browser preview and server recomputation independent
// of the runtime's language dictionary. Split on fillers before collecting pairs.
function answerLine(line: string) {
  const fragments = new Set<string>();
  const plain = line
    .replace(/[A-Z]+/gu, (ascii) => ascii.toLowerCase())
    .replace(fillerWords, ' ')
    .replace(/选[择取中]?/gu, ' 选择 ');
  for (const [run] of plain.matchAll(topicRuns)) {
    if (/^[a-z0-9]/u.test(run)) fragments.add(run);
    else {
      const characters = Array.from(run);
      for (let index = 1; index < characters.length; index++) fragments.add(characters[index - 1] + characters[index]);
    }
  }
  return { line, fragments };
}

type AnswerLine = ReturnType<typeof answerLine>;

function ownerQuestionScope(text: string) {
  return (
    /^(?:由?谁|哪(?:个|支|位|家)[\p{L}]{1,8})\s*(?:来)?负责\s*(\S+)$/u.exec(text)?.[1] ??
    /^(\S+?)\s*(?:由?谁|由?哪(?:个|支|位|家)[\p{L}]{1,8})\s*(?:来)?负责$/u.exec(text)?.[1]
  );
}

// A specific owner or quantity requires a direct answer. Other inquiries are
// left to the relevance check without treating a partial match as confirmation.
function directAnswer(text: string, statements: readonly { line: string }[]): boolean | undefined {
  const owner = ownerQuestionScope(text);
  if (owner) {
    return statements.some(({ line }) => {
      if (constraints.test(line) || unverified.test(line) || /(?:建议|可由|拟由|应由|应当|暂由|通常)/u.test(line))
        return false;
      const active = /^([^，,：:]+?)\s*(?:会|来)?负责\s*(.*)$/u.exec(line);
      const passive = /^(.*?)\s*由\s*([^，,：:]+?)(?:来)?负责$/u.exec(line);
      return active?.[2] === owner || passive?.[1] === owner;
    });
  }

  const amount = /^(.{2,}?)(?:几|多少)([\p{L}]{1,8})$/u.exec(text);
  if (amount) {
    const [, scope, unit] = amount;
    return statements.some(({ line }) => {
      if (!line.startsWith(scope) || constraints.test(line) || unverified.test(line)) return false;
      return /^(?:约|至少|最多)?\s*(?:\d+|[零一二两三四五六七八九十百千]+)\s*(?:个)?$/u.test(
        line.endsWith(unit) ? line.slice(scope.length, -unit.length) : '',
      );
    });
  }

  return undefined;
}

function confirmsChoice(question: string, latestFirst: readonly string[]) {
  const choice =
    /^(.+?)(?:应该|应当|要)?\s*(?:按|用|选|采用)([^，,。；;]+?)还是(?:按|用|选|采用)?([^，,。；;]+)$/u.exec(question);
  if (!choice) return false;
  const scope = choice[1].trim();
  const options = [choice[2], choice[3]].map((text) => text.replace(/(?:计算|来算|算)$/u, '').trim());
  for (const statement of latestFirst) {
    const update =
      /^(?:(?:更正|修正)[，,：:]\s*)?([^，,。；;]+?)(已(?:经)?确认|(?:仍|尚|还)?(?:未确认|没确认|待确认))(?=$|[，,：:])(?:[，,：:]\s*(?:按|用|选|采用)([^，,。；;]+))?$/u.exec(
        statement,
      );
    if (!update) continue;
    const subject = update[1].trim();
    // A standalone month in a calculation question can be clarified as the accounting period.
    const monthBoundary = /^(?:(?:上|本|当|下)(?:个完整)?月|月份)$/u.test(scope) && subject === '账期';
    if (scope !== subject && !monthBoundary) continue;
    const option = update[3]?.replace(/(?:计算|来算|算)$/u, '').trim();
    return /^已/u.test(update[2]) && option !== undefined && options.includes(option);
  }
  return false;
}

function answersQuestion(question: string, statements: readonly AnswerLine[], steps: readonly AnswerLine[]) {
  const text = key(question).replace(/^请问\s*/u, '');
  const factual = statements.filter(
    ({ line }) => !directive.test(line) && !/(?:是否|能否|能不能|还是不是)/u.test(line),
  );
  const direct = directAnswer(text, factual);
  if (direct !== undefined) return direct;

  const { fragments: query } = answerLine(text);
  if (!query.size) return false;
  const advice = asksForAdvice.test(text) && !/(?:已经|当时|曾经)/u.test(text);
  const records = (advice ? [...statements, ...steps] : factual).filter(
    ({ line }) => !thin.test(line) && line !== text,
  );
  const overlap = (left: Set<string>, right: Set<string>) => {
    const [smaller, larger] = left.size <= right.size ? [left, right] : [right, left];
    let shared = 0;
    for (const fragment of smaller) if (larger.has(fragment)) shared++;
    return shared;
  };
  const hasSubstance = ({ line, fragments }: AnswerLine) => {
    const newFragments = fragments.size - overlap(query, fragments);
    // A definite negative is substantive when it addresses the same event.
    return newFragments >= 2 || /已(?:于|经)|尚未|仍未|还未|还没|并未|并非|没有|未(?:完成|结束|开始)/u.test(line);
  };

  if (records.some((record) => overlap(query, record.fragments) >= Math.min(query.size, 2) && hasSubstance(record))) {
    return true;
  }
  if (!advice) return false;
  // Consultations can establish their subject in the summary and give the actual
  // steps elsewhere. Require a concrete step connected to that subject.
  const relevant = records.filter(({ fragments }) => overlap(query, fragments) > 0);
  const context = new Set(relevant.flatMap(({ fragments }) => [...fragments]));
  if (overlap(query, context) < 2) return false;
  return records.some((record) => {
    if (!planning.test(record.line) || !hasSubstance(record)) return false;
    const elsewhere = new Set(
      relevant
        .filter((other) => other !== record)
        .flatMap(({ fragments }) => [...fragments].filter((fragment) => !query.has(fragment))),
    );
    return overlap(elsewhere, record.fragments) >= 2;
  });
}

const simulatedTitle =
  /^(?:模拟|虚构|假设|演练)(?:内容|记录|示例|样例|案例|场景|情景|资料|访谈|数据|片段)?\s*(?:[：:]|[。.]?$)/u;
const simulatedIntro =
  /^(?:(?:(?:以下|下文|下面|接下来|此处)(?:的)?(?:内容|文字|记录|描述|示例|案例|材料)?|(?:本|这|该)(?:个|一)?(?:段|例|内容|记录|案例|场景|情景|部分))\s*)?(?:均|都)?(?:仅(?:供|作|用于|为)|只(?:供|作|用于|是)|纯属|属于|是|为)\s*(?:一(?:个|段|份|则)\s*)?(?:模拟|虚构|假设|演练)(?:的|性)?(?:内容|记录|示例|样例|案例|场景|情景|资料|访谈|数据|片段)?\s*(?=[：:，,。.!！]|$)/u;
const fictionalCaseTitle =
  /^(?:补充(?:一下)?(?:这个|这一|该|本)?\s*)?虚构(?:(?!案例)[\p{L}\p{N} ])*案例\s*(?:[：:]|[。.]?$)/u;
const actualTitle =
  /^(?:(?:以下|下文|接下来)(?:是|为)?)?(?:真实|实际)(?:内容|记录|资料|观察|访谈|数据)\s*(?:[：:]|[。.]?$)/u;

function noteParts(original: string, skipQuotes = false) {
  let simulated = false;
  return parts(original, skipQuotes)
    .filter((text) => !thin.test(text))
    .flatMap((text) => {
      const actual = actualTitle.test(text);
      const example = simulatedTitle.test(text);
      if (actual) simulated = false;
      const marker = example || simulatedIntro.test(text) || fictionalCaseTitle.test(text);
      if (marker) simulated = true;
      if ((example || actual) && !/[:：].*\S/u.test(text)) return [];
      return [{ text, simulated, marker }];
    });
}

// An explicit customer field is parsed again during adoption. Keep its spelling verbatim
// in a literal Markdown block so neither escaping nor inline syntax changes the identifier.
const scopeField =
  /(?:客户|合作方|合作伙伴|经销商)[ \t]*(?:(?:名称|名|编号|名单|列表)[ \t]*(?:[:=：＝]|(?=\S))|[:=：＝]|["'“”‘’「」『』])|\b(?:customers?|clients?|partners?|distributors?)(?:[ \t]+(?:names?|ids?))?[ \t]*[:=：＝]/iu;

function scopeLiteral(text: string) {
  if (!scopeField.test(text)) return undefined;
  const fence = '`'.repeat(Math.max(2, ...Array.from(text.matchAll(/`+/gu), ([run]) => run.length)) + 1);
  return `\n${fence}text\n${text}\n${fence}\n`;
}

function listItem(text: string) {
  return scopeLiteral(text) ?? `- ${inputQuote(text).slice(2).replace(/\n> /gu, '\n  ')}`;
}

function quotedItem(text: string) {
  return scopeLiteral(text) ?? inputQuote(text);
}

function evidence(reply: Assistant) {
  if (!isBusinessMode(reply.mode)) return [];
  return reply.answer.facts.filter((fact) => {
    const match = /^【资料 ([1-9]\d*)(?: · [^】]+)?】\s*(\S[\s\S]*)$/u.exec(fact);
    return match && Number(match[1]) <= reply.refs.length;
  });
}

function replySteps(suggestion: string, keepAll = false) {
  return suggestion.split(/^#{1,6}[^\S\n]+([^\n]+)[\t ]*$/gmu).flatMap((block, index, blocks) => {
    if (index % 2 !== 0 || /(?:摘录|证据|原话)$/u.test(blocks[index - 1]?.trim() ?? '')) return [];
    return parts(block, true).filter(
      (text) => !thin.test(text) && (keepAll || planning.test(text) || isQuestion(text)),
    );
  });
}

function emptyRecap(turnIds: string[], warning: string): Recap {
  return { turnIds, body: '', questions: '', material: '', warning };
}

function assemble(view: SpaceView, turnIds: readonly string[], model?: Assistant): Recap {
  const selected = new Set(turnIds);
  const rounds = pendingRounds(view).filter(({ user }) => selected.has(user.id));
  const ids = rounds.map(({ user }) => user.id);
  if (!rounds.length || ids.length !== turnIds.length) return emptyRecap(ids, model ? noModelResult : noSelection);

  const alreadyWritten = new Set(parts(view.draft.body).map(key));
  const alreadyAsked = new Set(parts(view.draft.questions).map((question) => key(questionText(question))));
  const questions: string[] = [];
  const groups = {
    目前了解到的情况: [],
    [qualifiedNotes]: [],
    资料摘录: [],
    '答复里的判断（请核对）': [],
    [modelNotes]: [],
    可能的解释: [],
    你打算做的事: [],
    建议怎么做: [],
    本机建议: [],
  } satisfies Record<string, string[]>;
  const localSteps = new Map<string, string[]>();

  function add(target: string[], text: string) {
    const fingerprint = key(text);
    if (!fingerprint || thin.test(text) || alreadyWritten.has(fingerprint)) return;
    alreadyWritten.add(fingerprint);
    target.push(text);
  }

  function ask(text: string) {
    const clean = questionText(text);
    const fingerprint = key(clean);
    if (!fingerprint || thin.test(clean) || alreadyAsked.has(fingerprint)) return;
    alreadyAsked.add(fingerprint);
    questions.push(clean);
  }

  const notesByRound = rounds.map(({ user }) => noteParts(user.text === emptyQuestionText ? '' : user.text));
  const userText = new Set(
    notesByRound.flatMap((notes) => notes.filter(({ simulated }) => !simulated).map(({ text }) => key(text))),
  );
  const simulatedTexts = new Set(
    notesByRound.flatMap((notes) =>
      notes.filter(({ simulated }) => simulated).map(({ text }) => key(text.replace(simulatedTitle, ''))),
    ),
  );

  const laterNotes = rounds.map(({ user }) =>
    noteParts(user.text, true)
      .filter(({ simulated }) => !simulated)
      .map(({ text }) => ({ line: key(text), question: isQuestion(text) })),
  );

  function confirmedOwnerLater(query: string, round: number) {
    query = query.replace(/^请问\s*/u, '');
    const scope = ownerQuestionScope(query);
    if (!scope) return false;
    for (const note of laterNotes
      .slice(round + 1)
      .flat()
      .reverse()) {
      const line = note.line.replace(/^(?:更正|修正|纠正)[，,：:]\s*/u, '');
      if (/[“”‘’「」『』"'`]|^(?:据|听说|转述)|(?:说|提到|写着)[^，,：:]*负责/u.test(line)) continue;
      const withdrawn = /^[^，,：:]+?(?:不再|并不|不会|不|还没|尚未)(?:来)?负责\s*(\S+)$/u.exec(line)?.[1];
      const replaced = /^(\S+?)(?:不再|尚未|暂未)由[^，,：:]+负责$/u.exec(line)?.[1];
      const open = /^(\S+?)(?:的)?负责人(?:尚未确定|还没定|(?:仍|尚)?待确认|没有定)$/u.exec(line)?.[1];
      if (withdrawn === scope || replaced === scope || open === scope) return false;
      if (
        !note.question &&
        usableAnswer(line) &&
        !directive.test(line) &&
        !/(?:提议|打算|准备|计划|拟|想(?:请|让|由)|应该|能否|可以|邀(?:请|约)|暂时|先让|候选)|(?:或|还是)[^，,：:]*负责/u.test(
          line,
        ) &&
        directAnswer(query, [{ line }])
      ) {
        return true;
      }
    }
    return false;
  }

  function confirmedLater(question: string, round: number) {
    const query = key(questionText(question));
    if (confirmedOwnerLater(query, round)) return true;
    const following = laterNotes
      .slice(round + 1)
      .flat()
      .filter(({ question }) => !question)
      .map(({ line }) => line)
      .reverse();
    if (confirmsChoice(query, following)) return true;
    if (
      !/^哪些(?:筛选)?条件(?:每次)?(?:不变|固定)[，,]\s*哪些(?:条件)?(?:每次)?(?:要|需要)?(?:重新选|调整|变化)$/u.test(
        query,
      )
    ) {
      return false;
    }
    const context = laterNotes[round]
      .filter(({ question }) => !question)
      .map(({ line }) => line)
      .join('\n');
    for (const line of following) {
      const conditions =
        /^([^，,。；;]+?)(?:固定|保持不变)[，,]\s*(?:每.{1,4}?)?只(?:需(?:要)?)?(?:换|改|调整)([^，,。；;]+)/u.exec(
          line,
        );
      if (constraints.test(line) || unverified.test(line) || conjecture.test(line)) {
        if (/固定|不变|调整|重新选/u.test(line)) return false;
        continue;
      }
      if (
        conditions &&
        conditions[1].split(/和|与|、|及/u).every((part) => part.trim() && context.includes(part.trim()))
      ) {
        return true;
      }
    }
    return false;
  }

  function addReply(target: string[], text: string, simulated = false) {
    if (replyBoilerplate.test(text) || (!model && userText.has(key(text)) && !simulated)) return;
    if (simulated || simulatedTexts.has(key(text))) add(groups[qualifiedNotes], `模拟内容 · ${text}`);
    else if (!isQuestion(text)) add(target, text);
  }

  function usableAnswer(text: string) {
    return (
      !simulatedTexts.has(key(text)) &&
      !isQuestion(text) &&
      !replyBoilerplate.test(text) &&
      !unverified.test(text) &&
      !insufficient.test(text) &&
      !conjecture.test(text)
    );
  }

  const materials = model
    ? []
    : rounds.map(({ user, reply }, index) => {
        const original = user.text === emptyQuestionText ? '' : user.text;
        const notes = notesByRound[index];
        const toolScope: string[] = [];
        const summaryNotes = reply ? noteParts(reply.answer.summary, true) : [];
        const statements = summaryNotes
          .flatMap(({ text, simulated }) => (simulated ? [] : text.split(/[，,]\s*(?:但是|但|而且|而|不过|至于)\s*/u)))
          .filter(usableAnswer)
          .map((text) => answerLine(key(text)));
        const steps = reply
          ? replySteps(reply.answer.suggestion, reply.mode === 'discuss' || isBusinessMode(reply.mode))
          : [];
        const simulatedSteps = new Set(
          reply
            ? noteParts(reply.answer.suggestion)
                .filter(({ simulated }) => simulated)
                .map(({ text }) => key(text))
            : [],
        );
        const usableSteps = steps
          .filter((text) => usableAnswer(text) && !simulatedSteps.has(key(text)))
          .map((text) => answerLine(key(text)));
        for (const { text, simulated, marker } of notes) {
          if (!simulated) toolScope.push(text);
          if (isQuestion(text) && !simulated) {
            if (
              questionLabel.test(text) ||
              pendingSuffix.test(text) ||
              (!answersQuestion(text, statements, usableSteps) && !confirmedLater(text, index))
            )
              ask(text);
          } else if (simulated || constraints.test(text)) {
            add(groups[qualifiedNotes], simulated && !marker ? `模拟内容 · ${text}` : text);
          } else if (
            /^(?:下一步|后续|先做|拟于|拟做|准备去|请先|要先|需要先|我(?:打算|计划|准备)|(?:我)?想(?:用|先|试|做|跑|拿))/u.test(
              text,
            )
          ) {
            add(groups.你打算做的事, text);
          } else add(groups.目前了解到的情况, text);
        }

        const localTool: { section: string; advice: string[] }[] = [];
        if (user.localMode === 'fit' && toolScope.length) {
          const { advice } = discussionGuide(toolScope.join('\n'));
          localTool.push({ section: '本机建议', advice: [advice] });
          add(groups.本机建议, advice);
        } else if (user.localMode && user.localMode !== 'review' && toolScope.length) {
          const { sections } = businessModes[user.localMode];
          localBusinessSections(user.localMode, toolScope.join('\n')).forEach((section, index) => {
            const title = sections[index];
            const advice = parts(section, true).filter((text) => text && !/^记录里(?:标作|的流程)/u.test(text));
            localTool.push({ section: title, advice });
            const list = localSteps.get(title) ?? [];
            for (const text of advice) add(list, text);
            localSteps.set(title, list);
          });
        }

        let replyMaterial;
        if (reply) {
          const { summary, inferences, questions: pending } = reply.answer;
          const excerpts = evidence(reply);
          for (const excerpt of excerpts) add(groups.资料摘录, excerpt);
          for (const text of pending)
            if (!genericPending.test(questionText(text)) && !confirmedLater(text, index)) ask(text);
          addSummary(summaryNotes, steps, groups['答复里的判断（请核对）']);
          for (const text of steps) addReply(groups.建议怎么做, text, simulatedSteps.has(key(text)));
          for (const text of inferences) addReply(groups.可能的解释, text);
          replyMaterial = { task: reply.mode, excerpts, summary, inferences, questions: pending, steps };
        }
        const simulatedPassages = notes.filter(({ simulated }) => simulated).map(({ text }) => text);
        return {
          ...(notes.length ? { userText: original } : {}),
          ...(simulatedPassages.length ? { simulatedPassages } : {}),
          ...(localTool.length ? { localTool } : {}),
          ...(replyMaterial ? { earlierReply: replyMaterial } : {}),
        };
      });

  if (model) {
    const { facts, summary, inferences, suggestion, questions: pending } = model.answer;
    const selectedExcerpts = new Set(facts.map((fact) => fact.trim()));
    for (const { reply } of rounds) {
      if (!reply) continue;
      for (const excerpt of evidence(reply)) {
        const quoted = excerpt.replace(/^【[^】]+】\s*/u, '').trim();
        if (selectedExcerpts.has(excerpt.trim()) || selectedExcerpts.has(quoted)) {
          add(groups.资料摘录, excerpt);
        }
      }
    }
    const simulatedSteps = new Set(
      noteParts(suggestion, true)
        .filter(({ simulated }) => simulated)
        .map(({ text }) => key(text)),
    );
    const steps = replySteps(suggestion, true);
    addSummary(noteParts(summary, true), steps, groups[modelNotes]);
    for (const text of steps) addReply(groups.建议怎么做, text, simulatedSteps.has(key(text)));
    for (const text of inferences) addReply(groups.可能的解释, text);
    for (const text of pending) {
      if (genericPending.test(questionText(text))) continue;
      const fingerprint = key(questionText(text));
      const userQuestions = laterNotes.map((notes) =>
        notes.filter(({ line, question }) => question && key(questionText(line)) === fingerprint),
      );
      if (
        userQuestions.some((notes) => notes.some(({ line }) => questionLabel.test(line) || pendingSuffix.test(line)))
      ) {
        ask(text);
        continue;
      }
      const originalRound = rounds
        .map(
          ({ reply }, index) =>
            userQuestions[index].length > 0 ||
            reply?.answer.questions.some((question) => key(questionText(question)) === fingerprint),
        )
        .lastIndexOf(true);
      if (originalRound < 0 || !confirmedLater(text, originalRound)) ask(text);
    }
  }

  function addSummary(notes: ReturnType<typeof noteParts>, steps: readonly string[], target: string[]) {
    const laterSteps = new Set(steps.map(key));
    for (const { text, simulated } of notes) {
      if (simulated || !laterSteps.has(key(text))) {
        addReply(directive.test(text) ? groups.建议怎么做 : target, text, simulated);
      }
    }
  }

  const sections = Object.entries(groups).flatMap(([heading, entries]) =>
    entries.length ? [`### ${heading}`, entries.map(heading === '资料摘录' ? quotedItem : listItem).join('\n')] : [],
  );
  const tools = [...localSteps].flatMap(([heading, entries]) =>
    entries.length ? [`#### ${heading}`, entries.map(listItem).join('\n')] : [],
  );
  if (tools.length) sections.push('### 本机工具建议', ...tools);
  const heading = model ? '讨论小结（模型整理）' : '讨论小结';
  const simulationNotice =
    model && simulatedTexts.size ? ['所选讨论含模拟材料。采用模型整理前，请逐项核对哪些内容来自实际记录。'] : [];
  const body = sections.length ? [`## ${heading}`, ...simulationNotice, ...sections].join('\n\n') : '';
  const pending = questions.map(listItem).join('\n');
  if (!body && !pending) return emptyRecap(ids, noNewContent);

  const fields = [
    [view.draft.body, body, spaceLimits.body, '正文'],
    [view.draft.questions, pending, spaceLimits.questions, '待确认问题'],
  ] as const;
  const over = fields.flatMap(([existing, addition, limit, label]) => {
    const merged = [existing, addition].filter(Boolean).join('\n\n');
    return merged.length > limit ? [`${label}将超过 ${limit} 字`] : [];
  });
  if (over.length) return emptyRecap(ids, `追加后${over.join('，')}。请减少所选轮次或调整现有草稿。`);

  const material = model ? '' : JSON.stringify(materials.filter((round) => Object.keys(round).length));
  const canSend = material.length <= maxModelMaterial;
  const warning = [!body && '这次只有新增待确认问题。', !canSend && noModelMaterial].filter(Boolean).join(' ');
  return { turnIds: ids, body, questions: pending, material: canSend ? material : '', ...(warning ? { warning } : {}) };
}

export function buildRecap(view: SpaceView, turnIds: readonly string[]): Recap {
  return assemble(view, turnIds);
}

export function buildModelRecap(view: SpaceView, messageId: string): Recap {
  const reply = view.messages.find((message) => message.id === messageId);
  if (reply?.role !== 'assistant' || reply.adopted || !reply.recapIds?.length) return emptyRecap([], noModelResult);
  return assemble(view, reply.recapIds, reply);
}
