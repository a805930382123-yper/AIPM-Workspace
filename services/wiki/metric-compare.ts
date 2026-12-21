// FMCG01: deterministic, LLM-free side-by-side comparison of two metric "口径" sources.
// Shared by the Wiki workbench and tests: no network, no persistence, no arithmetic, no guessing.
// Every extracted value is a verbatim UTF-16 range of its source body (`body.slice(start, end) === quote`).
export const METRIC_FIELD_KEYS = ['subject', 'formula', 'numerator', 'denominator', 'period', 'channel'] as const;
export type MetricFieldKey = (typeof METRIC_FIELD_KEYS)[number];
export type MetricManualTarget = MetricFieldKey | 'evidence';
export const METRIC_FIELD_LABELS: Record<MetricFieldKey, string> = {
  subject: '统计对象',
  formula: '公式',
  numerator: '分子',
  denominator: '分母',
  period: '周期',
  channel: '渠道',
};
export const METRIC_EVIDENCE_LABEL = '逐字依据';
export const METRIC_MISSING_LABEL = '未说明';
export const METRIC_COMPARE_NOTICE =
  '仅并排展示双方来源口径与手工框选原文，不做自动计算或换算；存在分母差异或未说明项时，不推定两种口径可直接对比。';
export const DENOMINATOR_DIFFERS_WARNING = '分母口径存在差异，不可直接对比或换算';
export const RATIO_HINT_DIFFERS_WARNING = '分母未明示且两侧占比表述不同，不推定分母一致或可直接对比';
export const RATIO_HINT_TEXT = '原文仅写占比表述，未明示总分母名称，可手工框选';
export const SAME_SOURCE_NOTICE = '口径 A 与口径 B 当前指向同一份资料，请更换其中一侧以对比不同口径';
export const REVOKED_MESSAGE = '来源已受限或不可用，已停止展示';
export const RECHECKING_MESSAGE = '正在复核来源权限…';
export const EMPTY_METRIC_HINT = '未识别出口径字段，可在原文中手工框选后归位到对应维度';

export type MetricOrigin = { kind: 'raw' | 'wiki'; id: string; title: string };
export type MetricReadableRaw = { id: string; title: string; body: string };
export type MetricFieldValue = {
  value: string;
  origin: 'extracted' | 'manual';
  quote: string;
  start: number;
  end: number;
} | null;
export type MetricEvidenceItem = {
  id: string;
  quote: string;
  start: number;
  end: number;
  origin: MetricOrigin;
  rawOrigin?: { id: string; title: string; quote: string; start: number };
  rawCandidates?: Array<{ id: string; title: string }>;
};
export type MetricSide = {
  source: MetricOrigin;
  fields: Record<MetricFieldKey, MetricFieldValue>;
  evidences: MetricEvidenceItem[];
  ratioHint?: string;
  conflictNote?: string;
};
export type MetricParseContext = { raws?: MetricReadableRaw[] };
export type MetricDimensionState = 'different' | 'same_literal' | 'incomplete';
export type MetricDimension = { key: MetricFieldKey | 'evidence'; label: string; state: MetricDimensionState };
export type MetricComparison = {
  dimensions: MetricDimension[];
  denominatorDiffers: boolean;
  ratioHintDiffers: boolean;
  missingFields: number;
  notice: string;
};
export type MetricSpan = { start: number; end: number; text: string };

export class MetricManualSelectionError extends Error {
  readonly code = 'METRIC_MANUAL_SELECTION_INVALID';
  constructor(message: string) {
    super(message);
    this.name = 'MetricManualSelectionError';
  }
}

const whitespace = /\s/u;
function span(body: string, start: number, end: number): MetricSpan {
  let a = start,
    b = end;
  while (a < b && whitespace.test(body[a]!)) a++;
  while (b > a && whitespace.test(body[b - 1]!)) b--;
  return { start: a, end: b, text: body.slice(a, b) };
}
/** Splits a verbatim range on sentence enders, keeping exact UTF-16 offsets and dropping empty pieces. */
export function splitMetricSentences(body: string, range?: Omit<MetricSpan, 'text'>): MetricSpan[] {
  const from0 = range?.start ?? 0,
    to0 = range?.end ?? body.length;
  const out: MetricSpan[] = [];
  let from = from0;
  const push = (to: number) => {
    const piece = span(body, from, to);
    if (piece.text) out.push(piece);
  };
  for (let i = from0; i < to0; i++)
    if (/[。！？；;\n]/u.test(body[i]!)) {
      push(i);
      from = i + 1;
    }
  push(to0);
  return out;
}
const clauses = (body: string, piece: MetricSpan): MetricSpan[] => {
  const out: MetricSpan[] = [];
  let from = piece.start;
  const push = (to: number) => {
    const part = span(body, from, to);
    if (part.text) out.push(part);
  };
  for (let i = piece.start; i < piece.end; i++)
    if (/[，,]/u.test(body[i]!)) {
      push(i);
      from = i + 1;
    }
  push(piece.end);
  return out;
};
const stripTrailingPunctuation = (body: string, piece: MetricSpan): MetricSpan => {
  let b = piece.end;
  while (b > piece.start && /[。；;，,、]/u.test(body[b - 1]!)) b--;
  return span(body, piece.start, b);
};
/** Comparison form only; values and quotes always keep the original wording. */
export function normalizeMetricText(value: string): string {
  return value.normalize('NFKC').replace(/\s+/gu, '');
}

// Keep UTF-16 positions while excluding dates and URLs, using a marker distinct from the multiplication sign.
const MASKED_TEXT = '\u0000';
const masked = (text: string) =>
  text
    .replace(/https?:\/\/[^\s，,。；;）)]+/gu, (m) => MASKED_TEXT.repeat(m.length))
    .replace(/\d{4}[./-]\d{1,2}[./-]\d{1,2}/gu, (m) => MASKED_TEXT.repeat(m.length))
    .replace(/(?<!\d)\d{1,2}\/\d{1,2}(?!\d)/gu, (m) => MASKED_TEXT.repeat(m.length));

type Candidate = { value: MetricSpan; quote: MetricSpan; signature: string };
type RawHint = { id: string; start: number; end: number };
type Unit = { kind: 'clause' | 'quote'; span: MetricSpan; rawHint?: RawHint; calculationSection?: boolean };

const LABEL_PATTERNS: Array<{ field: MetricFieldKey; pattern: RegExp }> = [
  { field: 'subject', pattern: /^(?:统计对象|指标对象|衡量对象)\s*(?:[：:]|是为|为|是)\s*(.+)$/du },
  { field: 'period', pattern: /^(?:统计周期|时间周期|统计频率|数据周期|周期)\s*(?:[：:]|为|是)\s*(.+)$/du },
  { field: 'channel', pattern: /^(?:适用渠道|统计渠道|渠道口径|渠道)\s*(?:[：:]|为|是)\s*(.+)$/du },
  { field: 'formula', pattern: /^(?:计算公式|计算方式|计算口径|计算方法|公式|口径|算法)\s*(?:[：:]|为|是)\s*(.+)$/du },
  { field: 'denominator', pattern: /^分母\s*(?:[：:]|为|是)\s*(.+)$/du },
  { field: 'numerator', pattern: /^分子\s*(?:[：:]|为|是)\s*(.+)$/du },
];
const METADATA_PREFIX =
  /^(?:日期|发布日期|记录日期|统计日期|时间|链接|网址|URL|来源|数据来源|备注|作者|适用范围|范围|单位)\s*[：:]/iu;
const PERCENT_MULTIPLIER = /[×*x]\s*100\s*[%％]\s*$/iu;
const CALCULATION_OPERAND = /^(?:已售|售出|有效|总|全部|所有)|(?:数|量|额|率|收入|成本|利润|时长|时间)$/u;
const DENOMINATOR_NAMED = /以\s*(.+?)\s*为分母/du;
const NUMERATOR_NAMED = /以\s*(.+?)\s*为分子/du;
const PROPORTION_OF = /占\s*(.+?)\s*的(?:比例|比值|百分比)(?=$|[，,。；;）)\s])/du;
const BARE_PERIOD =
  /^(?:按|每)?(?:日|周|月|季度|季|年|自然月|自然周|自然季|自然年|月度|周度|季度|年度|日度)(?:统计|计算|口径|数据|更新|滚动)?$/u;
const RATIO_HINT_CUE = /占比/u;
const PLACEHOLDERS = new Set(['待确认。', '暂无', '- 暂无', '待确认', '- 待确认：本条尚未找到原文支持的陈述。']);
const SKIPPED_LINE = /^\s*(?:>|<!--|\|)/u;
const DRAFT_MARKER_LINE = /^\s*-\s*(?:AI整理|AI草稿经人工修改|人工说明|分析建议|来源摘录（AI归位|支持事实|证据\s)/u;
const WHITELIST_SECTIONS = ['来源事实', '定义', '计算方式', '适用范围', '数据来源'];
const QUOTE_SECTIONS = [...WHITELIST_SECTIONS, '业务含义', '如何解读'];
const QUOTE_HEADINGS = ['来源摘录（用户归位）', '来源摘录（人工归位）'];
const EXCLUDED_SUBHEADINGS = ['AI整理', 'AI草稿', '人工说明', '分析建议', 'AI推断'];
const EVIDENCE_HINT = /^-?\s*证据\s*\S+\s*·\s*Raw\s+([0-9a-f-]{36})\s*\[\s*(\d+)\s*,\s*(\d+)\s*\)/iu;
const FACT_LINE = /^-\s*(.+?)（证据\s*[^（）]*）\s*$/du;
const PLACED_LINE = /^-\s*来源摘录[（(](?:用户|人工)归位[）)][：:]\s*(.+?)（证据\s*[^（）]*）\s*$/du;
const headingTitle = (line: string) => line.replace(/^#{1,6}\s*/u, '').replace(/\s+/gu, '');

function* unfencedLines(body: string) {
  let offset = 0;
  let fence: string | undefined;
  for (const [index, raw] of body.split('\n').entries()) {
    const start = offset;
    offset += raw.length + 1;
    const content = raw.replace(/\r$/u, '');
    const marker = /^ {0,3}([\x60]{3,}|~{3,})(.*)$/u.exec(content);
    if (fence) {
      if (marker && marker[1]![0] === fence[0] && marker[1]!.length >= fence.length && !marker[2]!.trim())
        fence = undefined;
    } else if (marker) {
      fence = marker[1];
      yield { index, start, content: null };
    } else yield { index, start, content };
  }
}

function rawUnits(body: string): Unit[] {
  const units: Unit[] = [];
  for (const { start, content } of unfencedLines(body))
    if (content) units.push({ kind: 'clause', span: span(body, start, start + content.length) });
  return units;
}
/** Positive whitelist over the Markdown heading tree (to level 4): only source-backed passages feed the parser. */
function wikiUnits(body: string): Unit[] {
  const units: Unit[] = [];
  const sourceUnits: Unit[] = [];
  const headings: string[] = [];
  let sawHeading = false;
  let inFrontmatter = body.split('\n', 1)[0]?.trimEnd() === '---';
  let pendingHint: RawHint | undefined;
  for (const { index, start, content } of unfencedLines(body)) {
    if (inFrontmatter) {
      if (content === '---' && index > 0) inFrontmatter = false;
      continue;
    }
    if (content === null) {
      pendingHint = undefined;
      continue;
    }
    const heading = /^ {0,3}(#{1,6})[ \t]+(.*)$/u.exec(content);
    if (heading) {
      if (!sawHeading) units.length = 0;
      sawHeading = true;
      const level = heading[1]!.length;
      headings.length = level;
      headings[level - 1] = headingTitle(heading[2]!.replace(/[ \t]+#+[ \t]*$/u, ''));
      pendingHint = undefined;
      continue;
    }
    const section = headings[1];
    const appendix = section === '本次来源整理' || section?.startsWith('合并前字段组：');
    const quoteHeading =
      headings.length === 4 &&
      QUOTE_HEADINGS.includes(headings[3]!) &&
      (appendix ? QUOTE_SECTIONS.includes(headings[2]!) : !headings[2] && QUOTE_SECTIONS.includes(section!));
    if (headings.some((h) => EXCLUDED_SUBHEADINGS.some((prefix) => h.startsWith(prefix)))) continue;
    const inlineSource = headings.length === 2 && QUOTE_SECTIONS.includes(section!);
    const calculationSubheading = headings[2] === '计算方式';
    const allowedCalculationSubheading =
      calculationSubheading && (section === undefined || WHITELIST_SECTIONS.includes(section));
    const calculationSection =
      section === '计算方式' || allowedCalculationSubheading || (quoteHeading && appendix && calculationSubheading);
    const plain =
      !sawHeading ||
      (headings.length === 2 && WHITELIST_SECTIONS.includes(section!)) ||
      (headings.length === 3 && allowedCalculationSubheading);
    if (!quoteHeading && !inlineSource && !plain) continue;
    const hint = quoteHeading ? EVIDENCE_HINT.exec(content) : null;
    if (hint) {
      pendingHint = { id: hint[1]!, start: Number(hint[2]), end: Number(hint[3]) };
      continue;
    }
    if (SKIPPED_LINE.test(content) || DRAFT_MARKER_LINE.test(content)) continue;
    let piece = span(body, start, start + content.length);
    if (!piece.text || PLACEHOLDERS.has(piece.text)) continue;
    if (quoteHeading) {
      sourceUnits.push({
        kind: 'quote',
        span: piece,
        calculationSection,
        ...(pendingHint ? { rawHint: pendingHint } : {}),
      });
      pendingHint = undefined;
      continue;
    }
    const sourced = inlineSource ? (section === '来源事实' ? FACT_LINE : PLACED_LINE).exec(piece.text) : null;
    if (sourced) {
      const [from, to] = sourced.indices![1]!;
      piece = span(body, piece.start + from, piece.start + to);
      sourceUnits.push({ kind: 'quote', span: piece, calculationSection });
    } else if (plain) {
      if (/^-\s+/u.test(piece.text)) piece = span(body, piece.start + 1, piece.end);
      if (piece.text) units.push({ kind: 'clause', span: piece, calculationSection });
    }
  }
  return [...sourceUnits, ...units];
}

function stripLead(body: string, piece: MetricSpan): MetricSpan {
  const inner = body.slice(piece.start, piece.end);
  const cut = Math.max(
    inner.lastIndexOf('='),
    inner.lastIndexOf('＝'),
    inner.lastIndexOf('：'),
    inner.lastIndexOf(':'),
  );
  let start = cut >= 0 ? piece.start + cut + 1 : piece.start;
  for (let changed = true; changed;) {
    changed = false;
    const lead = /^\s*(?:按|以|用|将|由|即|则|等于)/u.exec(body.slice(start, piece.end));
    if (lead && lead[0].length < piece.end - start) {
      start += lead[0].length;
      changed = true;
    }
  }
  return span(body, start, piece.end);
}
function stripTail(body: string, piece: MetricSpan): MetricSpan {
  let end = piece.end;
  for (let changed = true; changed;) {
    changed = false;
    const text = body.slice(piece.start, end);
    const tail =
      PERCENT_MULTIPLIER.exec(text) ??
      /(?:来|以)?(?:计算|统计|衡量|评估|得出|得到|求出|即可|[。；;，,、])$/u.exec(text);
    if (tail) {
      end -= tail[0].length;
      changed = true;
    }
  }
  const closers = /[）)]$/u.exec(body.slice(piece.start, end));
  if (closers) {
    const inner = body.slice(piece.start, end - 1);
    const opens = (inner.match(/[（(]/gu) ?? []).length,
      closesAll = (inner.match(/[）)]/gu) ?? []).length;
    if (opens <= closesAll) end -= 1;
  }
  return span(body, piece.start, end);
}
/** Value span of capture group 1 inside a clause; the group must be non-empty. */
function named(body: string, piece: MetricSpan, pattern: RegExp): MetricSpan | null {
  const match = pattern.exec(body.slice(piece.start, piece.end));
  if (!match || !match[1] || !match.indices) return null;
  const [from, to] = match.indices[1]!;
  const value = stripTrailingPunctuation(body, span(body, piece.start + from, piece.start + to));
  return value.text ? value : null;
}

function resolve(candidates: Candidate[]): { picked: Candidate | null; conflict: boolean } {
  const distinct = new Map<string, Candidate>();
  for (const candidate of candidates)
    if (!distinct.has(candidate.signature)) distinct.set(candidate.signature, candidate);
  return { picked: distinct.size === 1 ? [...distinct.values()][0]! : null, conflict: distinct.size > 1 };
}

const evidenceId = (origin: MetricOrigin, piece: { start: number; end: number }) =>
  `${origin.kind}:${origin.id}:${piece.start}:${piece.end}`;
const sameOrigin = (a: MetricOrigin, b: MetricOrigin) => a.kind === b.kind && a.id === b.id;
const sameRange = (a: { start: number; end: number }, b: { start: number; end: number }) =>
  a.start === b.start && a.end === b.end;
/** Dedupes by { origin, start, end } so repeated wording at different positions keeps its own exact start. */
function mergeEvidence(items: MetricEvidenceItem[], item: MetricEvidenceItem): MetricEvidenceItem[] {
  return items.some((e) => sameOrigin(e.origin, item.origin) && e.start === item.start && e.end === item.end)
    ? items
    : [...items, item].sort((a, b) => a.start - b.start || a.end - b.end);
}

/** Wiki quotes resolve to a Raw only through an explicit verified hint or a single unique occurrence; never guessed. */
function bindRawOrigin(
  item: MetricEvidenceItem,
  piece: MetricSpan,
  source: MetricOrigin,
  context: MetricParseContext,
  rawHint?: RawHint,
) {
  const raws = context.raws ?? [];
  if (rawHint) {
    const { id, start, end } = rawHint;
    const raw = raws.find((candidate) => candidate.id.toLowerCase() === id.toLowerCase());
    if (
      raw &&
      Number.isSafeInteger(start) &&
      Number.isSafeInteger(end) &&
      end <= raw.body.length &&
      raw.body.slice(start, end) === piece.text
    ) {
      item.rawOrigin = { id: raw.id, title: raw.title, quote: piece.text, start };
      return item;
    }
  }
  if (source.kind !== 'wiki') return item;
  const hits: Array<{ raw: MetricReadableRaw; start: number }> = [];
  let repeated = false;
  for (const raw of raws) {
    const first = raw.body.indexOf(piece.text);
    if (first < 0) continue;
    if (raw.body.indexOf(piece.text, first + 1) >= 0) repeated = true;
    hits.push({ raw, start: first });
  }
  // Cross-Raw or repeated ambiguity stays unbound: the Wiki remains the exact origin and Raw hits become read-only entries.
  if (hits.length === 1 && !repeated)
    item.rawOrigin = { id: hits[0]!.raw.id, title: hits[0]!.raw.title, quote: piece.text, start: hits[0]!.start };
  else if (hits.length) item.rawCandidates = hits.map(({ raw }) => ({ id: raw.id, title: raw.title }));
  return item;
}

export function parseMetricSide(source: MetricOrigin, body: string, context: MetricParseContext = {}): MetricSide {
  const candidates: Record<MetricFieldKey, Candidate[]> = {
    subject: [],
    formula: [],
    numerator: [],
    denominator: [],
    period: [],
    channel: [],
  };
  const evidenceSpans = new Map<string, MetricSpan>();
  const quoteSpans: Array<{ span: MetricSpan; rawHint?: RawHint }> = [];
  const conflictSpans = new Map<string, MetricSpan>();
  let ratioCue = false;
  const add = (
    field: MetricFieldKey,
    value: MetricSpan,
    quote: MetricSpan,
    signature = normalizeMetricText(value.text),
  ) => candidates[field].push({ value, quote, signature });
  for (const unit of source.kind === 'wiki' ? wikiUnits(body) : rawUnits(body)) {
    if (unit.kind === 'quote') quoteSpans.push({ span: unit.span, rawHint: unit.rawHint });
    for (const sentence of splitMetricSentences(body, unit.span))
      for (const clause of clauses(body, sentence)) {
        let labelledField: MetricFieldKey | undefined;
        for (const { field, pattern } of LABEL_PATTERNS) {
          const value = named(body, clause, pattern);
          if (!value) continue;
          add(field, value, clause);
          labelledField = field;
          break;
        }
        const labelledFormula = labelledField === 'formula';
        const maskedText = masked(clause.text);
        const explicitCalculation = /[＝=÷]|除以/u.test(maskedText) || PERCENT_MULTIPLIER.test(maskedText);
        if (!labelledFormula && (labelledField || (!explicitCalculation && METADATA_PREFIX.test(clause.text))))
          continue;
        if (RATIO_HINT_CUE.test(clause.text)) ratioCue = true;
        if (BARE_PERIOD.test(clause.text)) add('period', clause, clause);
        const hasFormulaContext = labelledFormula || explicitCalculation;
        const operators = hasFormulaContext || unit.calculationSection ? [...maskedText.matchAll(/[／/÷]|除以/gu)] : [];
        const operator = operators.length === 1 && !maskedText.includes(MASKED_TEXT) ? operators[0] : undefined;
        const left = operator && stripLead(body, span(body, clause.start, clause.start + operator.index));
        const right =
          operator && stripTail(body, span(body, clause.start + operator.index + operator[0].length, clause.end));
        // Under a calculation heading, bare slash operands need quantity wording to distinguish them from enumerations.
        if (
          left?.text &&
          right?.text &&
          (hasFormulaContext || (CALCULATION_OPERAND.test(left.text) && CALCULATION_OPERAND.test(right.text)))
        ) {
          if (!labelledFormula)
            add('formula', clause, clause, `${normalizeMetricText(left.text)} / ${normalizeMetricText(right.text)}`);
          add('numerator', left, left);
          add('denominator', right, right);
        } else if (!labelledFormula && RATIO_HINT_CUE.test(clause.text)) add('formula', clause, clause);
        const asDenominator = named(body, clause, DENOMINATOR_NAMED);
        if (asDenominator) add('denominator', asDenominator, clause);
        const asNumerator = named(body, clause, NUMERATOR_NAMED);
        if (asNumerator) add('numerator', asNumerator, clause);
        const proportion = named(body, clause, PROPORTION_OF);
        if (proportion) add('denominator', proportion, clause);
      }
  }
  const fields = {} as Record<MetricFieldKey, MetricFieldValue>;
  const conflicts: string[] = [];
  for (const key of METRIC_FIELD_KEYS) {
    const { picked, conflict } = resolve(candidates[key]);
    const field: MetricFieldValue = picked
      ? {
          value: picked.value.text,
          origin: 'extracted',
          quote: picked.quote.text,
          start: picked.quote.start,
          end: picked.quote.end,
        }
      : null;
    fields[key] = field;
    if (conflict) {
      conflicts.push(METRIC_FIELD_LABELS[key]);
      for (const candidate of candidates[key]) conflictSpans.set(evidenceId(source, candidate.quote), candidate.quote);
    }
  }
  const formula = fields.formula;
  for (const key of METRIC_FIELD_KEYS) {
    const field = fields[key];
    // Numerator and denominator inside the formula clause stay reachable through their own precise ranges, not as duplicates.
    if (!field || (formula && key !== 'formula' && field.start >= formula.start && field.end <= formula.end)) continue;
    evidenceSpans.set(evidenceId(source, field), { start: field.start, end: field.end, text: field.quote });
  }
  for (const [key, piece] of conflictSpans) {
    // Sub-spans (numerator / denominator) of a conflicted formula clause stay reachable only through that clause.
    if (
      ![...conflictSpans.values()].some(
        (other) => other !== piece && piece.start >= other.start && piece.end <= other.end,
      )
    )
      evidenceSpans.set(key, piece);
  }
  const evidences: MetricEvidenceItem[] = [];
  for (const [key, piece] of evidenceSpans) {
    evidences.push(
      bindRawOrigin(
        { id: key, quote: piece.text, start: piece.start, end: piece.end, origin: source },
        piece,
        source,
        context,
      ),
    );
  }
  for (const { span: piece, rawHint } of quoteSpans) {
    const key = evidenceId(source, piece);
    const item = bindRawOrigin(
      { id: key, quote: piece.text, start: piece.start, end: piece.end, origin: source },
      piece,
      source,
      context,
      rawHint,
    );
    const index = evidences.findIndex((evidence) => evidence.id === key);
    if (index < 0) evidences.push(item);
    else if (rawHint && item.rawOrigin) evidences[index] = item;
  }
  evidences.sort((a, b) => a.start - b.start || a.end - b.end);
  return {
    source,
    fields,
    evidences,
    ...(fields.denominator === null && !candidates.denominator.length && ratioCue
      ? { ratioHint: RATIO_HINT_TEXT }
      : {}),
    ...(conflicts.length
      ? { conflictNote: `原文出现多个不同的${conflicts.join('、')}表述，无法唯一判定，请手工框选。` }
      : {}),
  };
}

/** Two warning tiers plus the fixed disclaimer; never computes or converts anything. */
export function compareMetricSides(left: MetricSide, right: MetricSide): MetricComparison {
  const state = (key: MetricFieldKey): MetricDimensionState => {
    const a = left.fields[key],
      b = right.fields[key];
    if (!a || !b) return 'incomplete';
    return normalizeMetricText(a.value) === normalizeMetricText(b.value) ? 'same_literal' : 'different';
  };
  const quotes = (side: MetricSide) =>
    JSON.stringify(side.evidences.map((item) => [item.quote, item.rawOrigin?.start ?? null]));
  const evidenceState: MetricDimensionState =
    !left.evidences.length || !right.evidences.length
      ? 'incomplete'
      : quotes(left) === quotes(right)
        ? 'same_literal'
        : 'different';
  const denominatorDiffers = !!(
    left.fields.denominator &&
    right.fields.denominator &&
    normalizeMetricText(left.fields.denominator.value) !== normalizeMetricText(right.fields.denominator.value)
  );
  const ratioHintDiffers = !!(
    (!left.fields.denominator || !right.fields.denominator) &&
    left.fields.formula &&
    right.fields.formula &&
    normalizeMetricText(left.fields.formula.value) !== normalizeMetricText(right.fields.formula.value)
  );
  return {
    dimensions: [
      ...METRIC_FIELD_KEYS.map((key) => ({ key, label: METRIC_FIELD_LABELS[key], state: state(key) })),
      { key: 'evidence', label: METRIC_EVIDENCE_LABEL, state: evidenceState },
    ],
    denominatorDiffers,
    ratioHintDiffers,
    missingFields: METRIC_FIELD_KEYS.filter((key) => state(key) === 'incomplete').length,
    notice: METRIC_COMPARE_NOTICE,
  };
}

/**
 * Manual framing contract: bounded UTF-16 integers, verbatim `slice`, whitespace trimming only.
 * There is deliberately no `includes()` / `indexOf()` fallback: anything that is not an exact range is rejected.
 */
export function applyManualField(
  side: MetricSide,
  target: MetricManualTarget,
  start: number,
  end: number,
  sourceBody: string,
  context: MetricParseContext = {},
): MetricSide {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end > sourceBody.length ||
    start >= end
  )
    throw new MetricManualSelectionError('选区必须是原文内有界的整数区间。');
  const raw = sourceBody.slice(start, end);
  const trimmedStart = start + (raw.length - raw.trimStart().length);
  const trimmedEnd = end - (raw.length - raw.trimEnd().length);
  const trimmed = sourceBody.slice(trimmedStart, trimmedEnd);
  if (!trimmed.length || trimmed !== raw.trim() || sourceBody.slice(trimmedStart, trimmedEnd) !== trimmed)
    throw new MetricManualSelectionError('选区为空或与原文不一致，已拒绝归位。');
  const piece = { start: trimmedStart, end: trimmedEnd, text: trimmed };
  const item = bindRawOrigin(
    { id: evidenceId(side.source, piece), quote: trimmed, start: trimmedStart, end: trimmedEnd, origin: side.source },
    piece,
    side.source,
    context,
  );
  if (target === 'evidence') return { ...side, evidences: mergeEvidence(side.evidences, item) };
  const field: MetricFieldValue = {
    value: trimmed,
    origin: 'manual',
    quote: trimmed,
    start: trimmedStart,
    end: trimmedEnd,
  };
  return { ...side, fields: { ...side.fields, [target]: field }, evidences: mergeEvidence(side.evidences, item) };
}

/** A single field returns to `未说明`; its quote leaves the evidence list unless another field still cites it. */
export function clearManualField(side: MetricSide, target: MetricManualTarget, range?: MetricSpan): MetricSide {
  if (target === 'evidence')
    return {
      ...side,
      evidences: range ? side.evidences.filter((item) => !sameRange(item, range)) : side.evidences,
    };
  const cleared = side.fields[target];
  if (!cleared) return side;
  const stillCited = METRIC_FIELD_KEYS.some(
    (key) => key !== target && !!side.fields[key] && sameRange(side.fields[key]!, cleared),
  );
  return {
    ...side,
    fields: { ...side.fields, [target]: null },
    evidences: stillCited ? side.evidences : side.evidences.filter((item) => !sameRange(item, cleared)),
  };
}

/** After a permission re-check, manual items survive only when the fresh body still slices to the same quote. */
export function restoreManualSide(
  fresh: MetricSide,
  freshBody: string,
  suspended: { body: string; auto: MetricSide; current: MetricSide } | null,
  context: MetricParseContext,
): MetricSide {
  if (!suspended || !sameOrigin(suspended.current.source, fresh.source)) return fresh;
  let restored = fresh;
  for (const key of METRIC_FIELD_KEYS) {
    const manual = suspended.current.fields[key];
    if (manual?.origin === 'manual' && freshBody.slice(manual.start, manual.end) === manual.quote)
      restored = applyManualField(restored, key, manual.start, manual.end, freshBody, context);
    else if (!manual && suspended.auto.fields[key] && suspended.body === freshBody)
      restored = clearManualField(restored, key);
  }
  for (const item of suspended.current.evidences)
    if (
      !suspended.auto.evidences.some((auto) => sameRange(auto, item)) &&
      freshBody.slice(item.start, item.end) === item.quote
    )
      restored = applyManualField(restored, 'evidence', item.start, item.end, freshBody, context);
  return restored;
}

export const metricSideIsBlank = (side: MetricSide) => METRIC_FIELD_KEYS.every((key) => !side.fields[key]);
