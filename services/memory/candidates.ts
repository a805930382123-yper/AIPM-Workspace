import type { MemoryCandidate } from './types.ts';

const rules = [
  { id: 'conclusion-first', text: '先给结论，再列依据。', evidence: /先.{0,8}(?:给|说|写|列|看|讲)?结论/u },
  {
    id: 'separate-questions',
    text: '把待确认问题单独列出。',
    evidence: /(?:单独|分开|另列).{0,8}(?:待确认|待核实)|(?:待确认|待核实).{0,10}(?:单独|分开|另列)/u,
  },
  {
    id: 'comparison-table',
    text: '比较方案时优先用表格列出差异。',
    evidence: /(?:表格|对照表).{0,12}(?:对比|比较|差异)|(?:对比|比较|差异).{0,12}(?:表格|对照表)/u,
  },
  {
    id: 'source-and-date',
    text: '核对事实时标明来源和日期。',
    evidence: /(?:来源|出处).{0,8}(?:日期|时间)|(?:日期|时间).{0,8}(?:来源|出处)/u,
  },
  {
    id: 'metric-definition',
    text: '比较指标前先核对口径。',
    evidence: /先.{0,8}(?:核对|确认|检查|对齐|统一).{0,8}口径/u,
  },
];

export const candidateIds = new Set(rules.map(({ id }) => id));

export function memoryCandidates(notes: string[]): MemoryCandidate[] {
  const habits = notes
    .flatMap((note) => note.split(/[。！？；;\r\n]/u))
    .map((sentence) => sentence.normalize('NFKC'))
    .filter((sentence) =>
      /(?:我(?:更|个人)?(?:习惯|倾向|偏好|喜欢|通常|一般|总是)|我的习惯|今后都|以后都|请始终)/u.test(sentence),
    )
    .filter((sentence) => !/(?:不|别|无需|除非|仅限|仅在)/u.test(sentence));
  return rules.flatMap(({ id, text, evidence }) =>
    habits.some((sentence) => evidence.test(sentence))
      ? [{ id, text, reason: '你在此工作中明确写过相近的表达或核对习惯。' }]
      : [],
  );
}
