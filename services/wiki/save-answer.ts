import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { assertFormalWriteAllowed } from '../automation/context.ts';
import type { ScopedKnowledgeAnswer } from '../llm/knowledge-answers.ts';
import { isRawId, isRecord } from '../raw/notes.ts';
import { normalizeScopeText } from '../search/knowledge-retrieval.ts';
import { questionHash, type AnswerDerivation, type AnswerSection, type AnswerSectionKind } from './question-input.ts';
import { WikiError, type WikiStore } from './store.ts';

export type SaveAnswerKnowledgeInput = {
  selectedSectionIds?: string[];
  targetWikiId?: string;
  title?: string;
  category?: string;
  tags?: string[];
  key?: string;
  resultRevision: number;
  previewDigest?: string;
  confirmationToken?: string;
};
export type SaveAnswerKnowledgePreview = {
  action: 'create' | 'update' | 'noop';
  reason: string;
  answerId: string;
  resultRevision: number;
  key: string;
  previewDigest: string;
  targetWikiId: string | null;
  targetRevision: number | null;
  title: string;
  category: string;
  tags: string[];
  internalFacts: AnswerSection<AnswerSectionKind>[];
  inferencesAndSupplements: AnswerSection<AnswerSectionKind>[];
  sources: string[];
  answerDerivation: AnswerDerivation;
  knowledge_status: 'ai_organized' | 'inferred';
  markdown: string;
};
export type SaveAnswerKnowledgeResult = Pick<
  SaveAnswerKnowledgePreview,
  'action' | 'reason' | 'key' | 'previewDigest'
> & {
  wikiId: string | null;
  wikiRevision: number | null;
  reused: boolean;
};
export type KnowledgeSaveRecord = {
  key: string;
  inputDigest: string;
  previewDigest: string;
  plannedRevision: number | null;
  pending?: { wikiId: string; revision: number; operationId: string; action: 'create' | 'update'; reason: string };
  result?: SaveAnswerKnowledgeResult;
};
const bounded = (value: unknown, max: number): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= max && !/[\r\n\u0000]/u.test(value);
const digestPattern = /^[0-9a-f]{64}$/u;
export function validateKnowledgeSave(input: unknown) {
  if (
    !isRecord(input) ||
    Object.keys(input).some(
      (key) =>
        ![
          'selectedSectionIds',
          'targetWikiId',
          'title',
          'category',
          'tags',
          'key',
          'resultRevision',
          'previewDigest',
          'confirmationToken',
        ].includes(key),
    ) ||
    typeof input.resultRevision !== 'number' ||
    !Number.isSafeInteger(input.resultRevision) ||
    input.resultRevision < 1 ||
    (input.targetWikiId !== undefined && !isRawId(input.targetWikiId)) ||
    (input.title !== undefined && !bounded(input.title, 300)) ||
    (input.category !== undefined && !bounded(input.category, 100)) ||
    (input.key !== undefined && !bounded(input.key, 160)) ||
    (input.tags !== undefined &&
      (!Array.isArray(input.tags) || input.tags.length > 20 || input.tags.some((tag) => !bounded(tag, 100)))) ||
    (input.selectedSectionIds !== undefined &&
      (!Array.isArray(input.selectedSectionIds) ||
        input.selectedSectionIds.length > 32 ||
        input.selectedSectionIds.some((id) => !bounded(id, 160)))) ||
    [input.previewDigest, input.confirmationToken].some(
      (digest) => digest !== undefined && (typeof digest !== 'string' || !digestPattern.test(digest)),
    ) ||
    (input.previewDigest !== undefined &&
      input.confirmationToken !== undefined &&
      input.previewDigest !== input.confirmationToken)
  )
    throw new WikiError('INVALID_KNOWLEDGE_SAVE', '保存的回答版本、选段或目标无效。', 400);
  const fields = input as SaveAnswerKnowledgeInput;
  const normalized = {
    resultRevision: fields.resultRevision,
    selectedSectionIds: fields.selectedSectionIds && [...new Set(fields.selectedSectionIds)].sort(),
    targetWikiId: fields.targetWikiId,
    title: fields.title?.trim(),
    category: fields.category?.trim(),
    tags: fields.tags && [...new Set(fields.tags.map((tag) => tag.trim()))].sort(),
  };
  const inputDigest = questionHash(normalized);
  return {
    ...normalized,
    inputDigest,
    key: fields.key ?? inputDigest,
    suppliedDigest: fields.previewDigest ?? fields.confirmationToken,
  };
}
type SaveRequest = ReturnType<typeof validateKnowledgeSave>;
const unique = (items: string[]) => [...new Set(items)].sort();
const normalizeLine = (line: string) =>
  normalizeScopeText(line)
    .replace(/^\s*(?:[-*+>]+|\d+[.)])\s*/u, '')
    .replace(/&lt;|&gt;|&amp;|[\p{P}\p{S}\s]+/gu, '');
const lines = (text: string) => text.split(/\r?\n/u).filter((line) => !/^\s*(?:#|<!--)/u.test(line));
const hasContent = (text: string) => lines(text).some((line) => /[\p{L}\p{N}]/u.test(normalizeLine(line)));
const markedText = (section: AnswerSection<AnswerSectionKind>) =>
  '- ' +
  section.text.trim().replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replaceAll('\n', '\n  ');
const blockKey = (answerId: string, key: string) => questionHash([answerId, key]).slice(0, 32);
const blockStart = (key: string) => '<!-- aipm-answer-save:start:' + key + ' -->';

export async function planKnowledgeSave(answer: ScopedKnowledgeAnswer, input: SaveRequest, wiki: WikiStore) {
  if (answer.revision !== input.resultRevision)
    throw new WikiError('REVISION_CONFLICT', '回答版本已变化，请重新预览。', 409);
  if (answer.status === 'failed' || answer.status === 'running')
    throw new WikiError('ANSWER_NOT_SAVABLE', '回答尚未完成。', 409);
  const chosen = input.selectedSectionIds ? new Set(input.selectedSectionIds) : undefined;
  if (chosen && [...chosen].some((id) => !answer.sections.some((section) => section.id === id)))
    throw new WikiError('INVALID_KNOWLEDGE_SAVE', '所选回答段落不存在。', 400);
  const sections = answer.sections.filter(
    (section) => (!chosen || chosen.has(section.id)) && section.kind !== 'insufficient' && hasContent(section.text),
  );
  const citations = new Map(answer.citations.map((citation) => [citation.id, citation]));
  const internalFacts = sections.filter(
    (section) =>
      section.kind === 'fact' &&
      section.citationIds.length &&
      section.citationIds.every((id) => citations.has(id)) &&
      !section.externalCitationIds?.length,
  );
  const inferencesAndSupplements = sections.filter((section) => !internalFacts.includes(section));
  const references = [...new Set(sections.flatMap((section) => section.citationIds))].flatMap(
    (id) => citations.get(id) ?? [],
  );
  const sources = unique(references.flatMap((citation) => citation.rawIds));
  const answerDerivation: AnswerDerivation = {
    answerId: answer.id,
    answerRevision: answer.revision,
    wikiIds: unique(references.filter(({ kind }) => kind === 'wiki').map(({ recordId }) => recordId)),
    rawIds: sources,
    manualWikiIds: unique(references.flatMap((citation) => citation.manualWikiIds)),
    containsInference: !!inferencesAndSupplements.length,
  };
  const externalIds = new Set(sections.flatMap((section) => section.externalCitationIds ?? []));
  const external = (answer.externalCitations ?? []).filter(({ id }) => externalIds.has(id));
  const modelOrExternal = inferencesAndSupplements.filter(
    ({ kind, externalCitationIds }) => kind === 'model_supplement' || !!externalCitationIds?.length,
  );
  const inferences = inferencesAndSupplements.filter((section) => !modelOrExternal.includes(section));
  const groups = [
    internalFacts.length ? '## 内部事实\n\n' + internalFacts.map(markedText).join('\n') : '',
    inferences.length ? '## 推断与建议\n\n' + inferences.map(markedText).join('\n') : '',
    modelOrExternal.length
      ? '## 模型补充与外部参考（非内部来源）\n\n' +
        [
          ...modelOrExternal.map(markedText),
          ...external.map(({ url }) => '- <' + new URL(url).href.replace(/[<>]/gu, encodeURIComponent) + '>'),
        ].join('\n')
      : '',
  ].filter(Boolean);
  const title = input.title ?? (answer.question.replace(/\s+/gu, ' ').slice(0, 300).trim() || '问答知识整理');
  const page = input.targetWikiId ? await wiki.get(input.targetWikiId) : undefined;
  if (input.targetWikiId && !page) throw new WikiError('REVISION_CONFLICT', '目标 Wiki 已不存在，请重新预览。', 409);
  if (page) await wiki.assertRecordSourcesAllowed(page);
  const matches = page
    ? [page]
    : (await wiki.allVisibleRecords()).filter((candidate) =>
        [candidate.title, ...candidate.aliases].some((name) => normalizeScopeText(name) === normalizeScopeText(title)),
      );
  if (matches.length > 1) throw new WikiError('WIKI_TARGET_AMBIGUOUS', '多个 Wiki 匹配该标题，请选择目标页。', 409);
  const target = matches[0];
  const category = target?.category ?? input.category ?? 'other';
  if (!(await wiki.schema()).categories.some(({ id }) => id === category))
    throw new WikiError('INVALID_CATEGORY', 'Wiki 分类无效。', 400);
  const existingLines = new Set(lines(target?.body ?? '').map(normalizeLine));
  const hasLines = sections.every(({ text }) =>
    lines(text)
      .map(normalizeLine)
      .filter(Boolean)
      .every((line) => existingLines.has(line)),
  );
  const isCovered =
    !!target &&
    hasLines &&
    sources.every((id) => target.sources.includes(id)) &&
    external.every(({ url }) => target.body.includes(url));
  const action = !sections.length || isCovered ? 'noop' : target ? 'update' : 'create';
  const reason = !sections.length
    ? '所选回答没有可沉淀的实质内容。'
    : isCovered
      ? '所选回答内容与来源已覆盖在现有主题页中，无新增知识。'
      : target
        ? '保留原文，在独立问答整理块中补充所选知识。'
        : '以所选回答内容建立新知识页。';
  const block = blockKey(answer.id, input.key);
  const plan: Omit<SaveAnswerKnowledgePreview, 'previewDigest'> = {
    action,
    reason,
    answerId: answer.id,
    resultRevision: answer.revision,
    key: input.key,
    targetWikiId: target?.id ?? null,
    targetRevision: target?.revision ?? null,
    title: target?.title ?? title,
    category,
    tags: unique([...(target?.tags ?? []), ...(input.tags ?? [])]),
    internalFacts,
    inferencesAndSupplements,
    sources,
    answerDerivation,
    knowledge_status: internalFacts.length && !inferencesAndSupplements.length ? 'ai_organized' : 'inferred',
    markdown: groups.length
      ? [blockStart(block), ...groups, '<!-- aipm-answer-save:end:' + block + ' -->'].join('\n\n')
      : '',
  };
  return { target, preview: { ...plan, previewDigest: questionHash([input.inputDigest, plan]) } };
}

export async function applyKnowledgeSave(
  wiki: WikiStore,
  answer: ScopedKnowledgeAnswer,
  saved: KnowledgeSaveRecord,
  recordAnswer: () => Promise<unknown>,
  makePlan: () => ReturnType<typeof planKnowledgeSave>,
): Promise<SaveAnswerKnowledgeResult> {
  const pending = saved.pending;
  const priorPage = pending && (await wiki.get(pending.wikiId));
  const applied = priorPage?.body.includes(blockStart(blockKey(answer.id, saved.key)));
  let page = priorPage;
  let operation = pending;
  const base = { key: saved.key, previewDigest: saved.previewDigest };
  if (!applied) {
    const { target, preview } = await makePlan();
    if (preview.previewDigest !== saved.previewDigest)
      throw new WikiError('REVISION_CONFLICT', '目标 Wiki 或保存内容已变化，请重新预览。', 409, {
        currentRevision: preview.targetRevision,
        expectedRevision: saved.plannedRevision,
      });
    if (preview.action === 'noop')
      return {
        ...base,
        action: 'noop',
        reason: preview.reason,
        wikiId: target?.id ?? null,
        wikiRevision: target?.revision ?? null,
        reused: false,
      };
    assertFormalWriteAllowed();
    const sources = unique([...(target?.sources ?? []), ...preview.sources]);
    if (target?.type === 'source' && sources.length !== 1)
      throw new WikiError('SOURCE_REQUIRES_ONE_RAW', '来源摘要必须关联且只关联一条 Raw。');
    const now = new Date().toISOString();
    operation ??= {
      wikiId: target?.id ?? randomUUID(),
      revision: (target?.revision ?? 0) + 1,
      operationId: randomUUID(),
      action: preview.action,
      reason: preview.reason,
    };
    page = {
      ...(target ??
        ({
          type: 'synthesis',
          domain: 'fmcg',
          created: now,
          confidence: 'low',
          source_level: 'D',
          aliases: [],
        } as const)),
      id: operation.wikiId,
      title: preview.title,
      updated: now,
      category: preview.category,
      tags: preview.tags,
      sources,
      knowledge_status: preview.knowledge_status,
      review_status: 'unreviewed',
      revision: operation.revision,
      body: [target?.body, preview.markdown].filter(Boolean).join('\n\n'),
      answerDerivations: [...(target?.answerDerivations ?? []), preview.answerDerivation],
    };
    saved.pending = operation;
    await recordAnswer();
    // The caller owns the Wiki lock. The public create/update methods take that same
    // non-reentrant lock. These commit primitives enforce the formal-write guard.
    await wiki.writePageLocked(page);
  } else if (page) {
    await wiki.assertRecordSourcesAllowed(page);
    // Reconcile the derived index and log if an earlier confirm stopped after the Markdown write.
    await wiki.searchIndex?.syncPage(path.join(wiki.root, 'knowledge', 'wiki', page.id + '.md'));
  }
  if (!page || !operation) throw new WikiError('KNOWLEDGE_SAVE_INCOMPLETE', '无法核对已写入的知识页。', 409);
  await wiki.appendLogLocked([
    {
      operationId: operation.operationId,
      action: operation.action,
      id: page.id,
      title: page.title,
      type: page.type,
      revision: operation.revision,
      isDemo: page.isDemo,
    },
  ]);
  await wiki.rebuildIndexLocked();
  return {
    ...base,
    action: operation.action,
    reason: operation.reason,
    wikiId: page.id,
    wikiRevision: operation.revision,
    reused: !!applied,
  };
}
