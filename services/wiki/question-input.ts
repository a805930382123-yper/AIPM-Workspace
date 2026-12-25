import { createHash } from 'node:crypto';
import type { WikiRecord } from './store.ts';
import { validMediaEvidenceSource, type MediaEvidenceSource } from '../raw/media-context.ts';
export type AnswerSectionKind = 'fact' | 'inference' | 'advice' | 'insufficient' | 'conflict' | 'model_supplement';
export type AnswerSection<Kind extends AnswerSectionKind = Exclude<AnswerSectionKind, 'model_supplement'>> = {
  id: string;
  kind: Kind;
  text: string;
  citationIds: string[];
  externalCitationIds?: string[];
};
export type AnswerCitation = {
  id: string;
  kind: 'wiki' | 'raw';
  recordId: string;
  title: string;
  revision?: number;
  bodySha256: string;
  start: number;
  end: number;
  quote: string;
  rawIds: string[];
  manualWikiIds: string[];
  media?: MediaEvidenceSource;
  pageNumber?: number;
};
export type QuestionPreview = {
  title: string;
  conclusion: string;
  inferences: string;
  tags: string[];
  targetWikiId?: string;
  selectedSectionIds: string[];
  selectedText: string;
  citationIds: string[];
};
export type QuestionDraftInput = {
  kind: 'question_answer';
  resultId: string;
  resultRevision: number;
  question: string;
  answerDigest: string;
  preview: QuestionPreview;
  wikiSnapshots: WikiRecord[];
  rawSnapshots: Array<{ id: string; bodySha256: string }>;
  citations: AnswerCitation[];
  sections: AnswerSection<AnswerSectionKind>[];
};
export type AnswerDerivation = {
  answerId: string;
  answerRevision: number;
  wikiIds: string[];
  rawIds: string[];
  manualWikiIds: string[];
  containsInference: boolean;
};
export const questionHash = (value: unknown) =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('hex');
const obj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v),
  strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string'),
  uuid = (v: unknown) => typeof v === 'string' && /^[a-f0-9-]{36}$/i.test(v);
export function validQuestionInput(v: unknown): v is QuestionDraftInput {
  return (
    obj(v) &&
    v.kind === 'question_answer' &&
    uuid(v.resultId) &&
    Number.isSafeInteger(v.resultRevision) &&
    v.resultRevision > 0 &&
    typeof v.question === 'string' &&
    typeof v.answerDigest === 'string' &&
    obj(v.preview) &&
    typeof v.preview.title === 'string' &&
    typeof v.preview.conclusion === 'string' &&
    typeof v.preview.inferences === 'string' &&
    strings(v.preview.tags) &&
    strings(v.preview.selectedSectionIds) &&
    strings(v.preview.citationIds) &&
    typeof v.preview.selectedText === 'string' &&
    Array.isArray(v.wikiSnapshots) &&
    v.wikiSnapshots.length <= 8 &&
    v.wikiSnapshots.every(
      (p: unknown) =>
        obj(p) && uuid(p.id) && Number.isSafeInteger(p.revision) && typeof p.body === 'string' && strings(p.sources),
    ) &&
    Array.isArray(v.rawSnapshots) &&
    v.rawSnapshots.every((r: unknown) => obj(r) && uuid(r.id) && typeof r.bodySha256 === 'string') &&
    Array.isArray(v.citations) &&
    v.citations.every(
      (c: unknown) =>
        obj(c) &&
        typeof c.id === 'string' &&
        ['wiki', 'raw'].includes(c.kind) &&
        uuid(c.recordId) &&
        typeof c.quote === 'string' &&
        Number.isSafeInteger(c.start) &&
        Number.isSafeInteger(c.end) &&
        c.start >= 0 &&
        c.end > c.start &&
        c.quote.length === c.end - c.start &&
        (c.media === undefined || (c.kind === 'raw' && validMediaEvidenceSource(c.media))) &&
        (c.pageNumber === undefined ||
          (c.kind === 'raw' && !c.media && Number.isSafeInteger(c.pageNumber) && c.pageNumber > 0)) &&
        strings(c.rawIds) &&
        strings(c.manualWikiIds),
    ) &&
    Array.isArray(v.sections) &&
    v.sections.every(
      (s: unknown) =>
        obj(s) &&
        typeof s.id === 'string' &&
        ['fact', 'inference', 'advice', 'insufficient', 'conflict', 'model_supplement'].includes(s.kind) &&
        typeof s.text === 'string' &&
        strings(s.citationIds) &&
        (s.externalCitationIds === undefined || strings(s.externalCitationIds)),
    )
  );
}
