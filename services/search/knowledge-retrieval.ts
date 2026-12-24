import { assertRawNotMeeting } from '../meeting/source-policy.ts';
import { retrieveKnowledgeContextDetailed, type RetrievedKnowledgeContext } from '../llm/knowledge-maintenance.ts';
import { hasEditedPdfBody, type RawStore } from '../raw/store.ts';
import { assertWikiSourcesAllowed, knowledgeRoots } from '../wiki/source-lineage.ts';
import type { WikiRecord, WikiStore } from '../wiki/store.ts';
import { chunkWikiPage } from './chunking.ts';
import { defaultKnowledgeScope, type UnifiedRetrievalHit } from './raw-index.ts';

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
): Promise<{
  wiki: RetrievedKnowledgeContext;
  hits: UnifiedRetrievalHit[];
  rawOnlyEmpty: boolean;
  rawUnavailable: boolean;
  roots: Map<string, Awaited<ReturnType<typeof answerWikiRoots>>>;
}> {
  const roots = new Map<string, Awaited<ReturnType<typeof answerWikiRoots>>>();
  const excluded: string[] = [];
  for (const page of await wiki.allRecords()) {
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
      { includeSources: true, excludeIds: excluded, authorizeQuery, signal },
    ),
    raws.searchIndex?.retrieve(question, authorizeQuery, signal).catch(() => undefined),
  ]);
  for (const page of retrieval.records) {
    try {
      roots.set(page.id, await answerWikiRoots(wiki, raws, page));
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
    rawUnavailable: !!raws.searchIndex && !raw,
    roots,
  };
}
