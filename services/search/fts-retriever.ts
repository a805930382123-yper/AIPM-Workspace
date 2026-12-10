import type { WikiRecord } from '../wiki/store.ts';
import type { WikiChunk } from './chunking.ts';
import type { WikiSearchIndexer } from './indexer.ts';
import { buildFtsQuery, buildStoreFactQuery } from './tokenizer.ts';

export type RetrievedChunkItem = Omit<WikiChunk, 'charCount'> & {
  pageTitle: string;
  score: number;
  hitSource?: 'both' | 'fts' | 'vector' | 'relation';
  ftsRank?: number;
  vectorRank?: number;
  vectorScore?: number;
  rrfScore?: number;
};
export type RankedWikiChunk = { chunk: RetrievedChunkItem; fileHash: string; exactName: boolean };
type Candidate = Omit<RetrievedChunkItem, 'score'> & {
  aliases: string;
  fileHash: string;
  bm25: number;
  titleTokens: string;
  metaTokens: string;
  bodyTokens: string;
};
type ModelWikiChunk = Pick<RetrievedChunkItem, 'chunkId' | 'startOffset' | 'endOffset' | 'rawText'> & { label: string };
export type ModelWikiPage = Pick<WikiRecord, 'id' | 'title' | 'type' | 'revision' | 'sources' | 'knowledge_status'> & {
  chunks: ModelWikiChunk[];
};
export type ModelWikiContext = (WikiRecord | ModelWikiPage)[];
export function modelWikiRecord(page: WikiRecord) {
  if (!Object.hasOwn(page, 'review_trigger_checkpoint')) return page;
  const wire = { ...page };
  delete wire.review_trigger_checkpoint;
  return wire;
}
export type RetrievalQuery = { title: string; content: string; tags: string[] };
export type SearchOptions = { includeSources?: boolean; pageIds?: string[]; excludeIds?: string[] };

const sectionLabels = { fact: '事实', inference: '推断', mixed: '混合', meta: '元信息' } as const;

export function queryPageNames(queries: RetrievalQuery[]) {
  return [
    ...new Set(
      queries
        .flatMap(({ title, tags }) => [title, ...tags])
        .map((text) => text.trim().toLowerCase())
        .filter((text) => text.length >= 2),
    ),
  ];
}

export function pageNameMatch(pageNames: string[], names: string[]) {
  return pageNames.some(
    (name) => name.length >= 2 && names.some((keyword) => name.includes(keyword) || keyword.includes(name)),
  );
}

export function rankWikiChunks(
  index: WikiSearchIndexer,
  queries: RetrievalQuery[],
  options: SearchOptions,
): RankedWikiChunk[] {
  if (index.isDirty) throw new Error('Wiki search index is dirty');
  if (options.pageIds?.length === 0) return [];
  const keywords = queries.flatMap(({ title, tags }) => [title, ...tags]);
  const queryText = keywords.join(' ').toLowerCase();
  const namesInQuery = index
    .read((db) =>
      db
        .prepare<[string, string], { title: string; aliases_json: string }>(
          'SELECT title,aliases_json FROM pages WHERE instr(?,lower(title)) OR EXISTS (SELECT 1 FROM json_each(aliases_json) WHERE instr(?,lower(value)))',
        )
        .all(queryText, queryText),
    )
    .flatMap((row) => [row.title, ...(JSON.parse(row.aliases_json) as string[])])
    .map((s) => s.toLowerCase())
    .filter((s) => s.length >= 2 && queryText.includes(s));
  const { match, queryGroups } = buildFtsQuery([...keywords, ...queries.map(({ content }) => content)], namesInQuery);
  if (!match) return [];
  // For a longer standalone question, broad topic overlap alone is weak evidence.
  // Count characters so segmentation into single Han characters does not give a
  // fragmented word multiple votes. Briefs and document-based searches can use
  // individual concepts from the supplied document or explicitly selected pages.
  const standalone =
    !options.pageIds && queries.length === 1 && (!queries[0].content || queries[0].content === queries[0].title);
  const storeFacts = standalone ? buildStoreFactQuery(queries[0].title) : undefined;
  const informative = queryGroups.filter(({ coverageWeight }) => coverageWeight > 0);
  const frequencies = index.read((db) =>
    db
      .prepare<[string], { term: string; doc: number }>(
        'SELECT term,doc FROM chunks_vocab WHERE term IN (SELECT value FROM json_each(?))',
      )
      .all(JSON.stringify(informative.flatMap((g) => g.terms.flatMap((t) => t.split(' '))))),
  );
  const freq = new Map(frequencies.map((r) => [r.term, r.doc]));
  const n = index.read((db) => (db.prepare('SELECT count(*) AS n FROM chunks').get() as { n: number }).n);
  for (const g of informative) {
    const df = Math.max(...g.terms.map((t) => Math.min(...t.split(' ').map((w) => freq.get(w) ?? 0))));
    g.coverageWeight = 1 + Math.log1p((n - df + 0.5) / (df + 0.5));
  }
  // Rare terms that actually occur in the corpus discriminate the subject of a long question.
  const anchors = informative
    .filter((g) => g.terms.some((t) => t.length >= 2 && t.split(' ').every((w) => freq.has(w))))
    .sort((a, b) => b.coverageWeight - a.coverageWeight)
    .slice(0, 2);
  const minimumCoverage =
    standalone && informative.length >= 6 ? informative.reduce((s, g) => s + g.coverageWeight, 0) * 0.48 : 0;
  // Apply the same scope and BM25 limit before joining the wide, vector-bearing chunk rows.
  const fetchMatches = (expression: string) =>
    index.read((db) =>
      db
        .prepare<unknown[], Candidate>(
          `
    WITH top_fts AS MATERIALIZED (
      SELECT f.rowid, f.chunk_id, f.page_id, bm25(chunks_fts, 0, 0, 6.0, 3.0, 1.0) AS bm25
      FROM chunks_fts AS f
      WHERE chunks_fts MATCH ?
        AND (? OR f.page_id NOT IN (SELECT page_id FROM pages WHERE wiki_type='source'))
        AND (? IS NULL OR f.page_id IN (SELECT value FROM json_each(?)))
        AND f.page_id NOT IN (SELECT value FROM json_each(?))
      ORDER BY bm25 ASC, f.chunk_id ASC LIMIT 30
    )
    SELECT c.chunk_id AS chunkId, c.page_id AS pageId, c.chunk_index AS chunkIndex,
      c.heading_path AS headingPath, c.section_kind AS sectionKind, c.raw_text AS rawText,
      c.start_offset AS startOffset, c.end_offset AS endOffset, c.raw_hash AS rawHash,
      p.title AS pageTitle, p.aliases_json AS aliases, p.file_hash AS fileHash,
      f.title_tokens AS titleTokens, f.meta_tokens AS metaTokens, f.body_tokens AS bodyTokens,
      t.bm25
    FROM top_fts AS t JOIN chunks_fts AS f ON f.rowid = t.rowid
    JOIN chunks AS c ON c.chunk_id = t.chunk_id AND c.page_id = t.page_id
    JOIN pages AS p ON p.page_id = c.page_id
    ORDER BY t.bm25 ASC, t.chunk_id ASC
  `,
        )
        .all(
          expression,
          Number(options.includeSources ?? false),
          options.pageIds ? 1 : null,
          JSON.stringify(options.pageIds ?? []),
          JSON.stringify(options.excludeIds ?? []),
        ),
    );

  const strict = match.replaceAll(') OR (', ') AND (');
  const durationIntent = /(?:多久|多长时间)/u.test(queryText) && /(?:送|到货|配送|履约)/u.test(queryText);
  const predicate = /(?:是否|能否)(?:必须|需要)?([^，。？? ]+)/u.exec(queries[0]?.title ?? '')?.[1];
  const exact = !storeFacts && strict !== match ? fetchMatches(strict) : [];
  const expression = storeFacts?.match ?? (durationIntent ? '(' + match + ') OR ("配送" OR "履约" OR "分钟")' : match);
  const search = exact.length >= 8 ? exact : fetchMatches(expression);
  const names = queryPageNames(queries);
  return search
    .flatMap(({ bm25, aliases, titleTokens, metaTokens, bodyTokens, fileHash, ...chunk }) => {
      const fields = [titleTokens, metaTokens, bodyTokens].map((field) => ` ${field} `);
      const covered = queryGroups.filter(({ terms }) =>
        terms.some((term) => fields.some((field) => field.includes(' ' + term + ' '))),
      );
      const pageAliases = JSON.parse(aliases) as string[];
      const pageNames = [chunk.pageTitle, ...pageAliases].map((title) => title.toLowerCase().trim());
      const exactName = pageNameMatch(pageNames, names);
      const normalized = -bm25 / (1 - bm25);
      const durationEvidence =
        durationIntent &&
        /(?:配送|履约|送达|到货)/u.test(chunk.rawText) &&
        /[0-9一二三四五六七八九十半]+\s*(?:分钟|小时)/u.test(chunk.rawText);
      if (standalone && predicate && !chunk.rawText.includes(predicate)) return [];
      if (storeFacts) {
        if (!storeFacts.hasEvidence(chunk.rawText, titleTokens, pageAliases)) return [];
      } else {
        if (!covered.length || (covered.length === 1 && covered[0].generic && normalized < 0.35)) return [];
        if (
          minimumCoverage > 0 &&
          !durationEvidence &&
          !/[啥谁哪]|(?:先.*再)/u.test(queries[0].title) &&
          !pageNames.includes(queries[0].title.toLowerCase().trim()) &&
          ((anchors.length > 0 && !anchors.some((g) => covered.includes(g))) ||
            covered.reduce((sum, group) => sum + group.coverageWeight, 0) < minimumCoverage)
        )
          return [];
      }
      const weighted = covered.reduce(
        (s, g) => s + (fields.some((f) => f.includes(' ' + g.terms[0] + ' ')) ? 1 : 0.72),
        0,
      );
      const hasUnit =
        /多久|多长时间|几小时|几分钟/u.test(queryText) &&
        /[0-9一两三四五六七八九十半]+\s*(?:小时|分钟|天)/u.test(chunk.rawText);
      const score =
        normalized +
        (weighted / queryGroups.length) * 0.45 +
        (exactName ? 0.3 : 0) +
        (durationEvidence ? 1.0 : hasUnit ? 0.25 : 0);
      return [{ chunk: { ...chunk, score }, fileHash, exactName }];
    })
    .sort((a, b) => b.chunk.score - a.chunk.score || a.chunk.chunkId.localeCompare(b.chunk.chunkId));
}

export function addModelChunk(context: ModelWikiContext, page: WikiRecord, item: RetrievedChunkItem) {
  const chunk: ModelWikiChunk = {
    chunkId: item.chunkId,
    startOffset: item.startOffset,
    endOffset: item.endOffset,
    label: `[Wiki页: ${page.title} | 章节: ${item.headingPath} | 属性: ${sectionLabels[item.sectionKind]} | 块ID: ${item.chunkId}]`,
    rawText: item.rawText,
  };
  return context.some((p) => p.id === page.id)
    ? context.map((p) =>
        p.id === page.id && 'chunks' in p
          ? { ...p, chunks: [...p.chunks, chunk].sort((a, b) => a.startOffset - b.startOffset) }
          : p,
      )
    : [
        ...context,
        {
          id: page.id,
          title: page.title,
          type: page.type,
          revision: page.revision,
          sources: page.sources,
          knowledge_status: page.knowledge_status,
          chunks: [chunk],
        },
      ];
}

export const WIKI_CHUNK_INSTRUCTIONS =
  'Wiki的chunks为原始正文片段。rawText未改写，startOffset/endOffset为完整Wiki正文UTF-16位置；引用使用正文绝对位置并完整落在一段已提供的rawText内。';

export function quoteInWikiContext(context: ModelWikiContext, id: string, start: number, end: number, quote: string) {
  const page = context.find((p) => p.id === id);
  return (
    !!page &&
    (!('chunks' in page) ||
      page.chunks.some(
        (chunk) =>
          start >= chunk.startOffset &&
          end <= chunk.endOffset &&
          chunk.rawText.slice(start - chunk.startOffset, end - chunk.startOffset) === quote,
      ))
  );
}

export function completeWikiBodyInContext(context: ModelWikiContext, page: WikiRecord) {
  const wire = context.find((item) => item.id === page.id);
  if (!wire) return false;
  if (!('chunks' in wire)) return true;
  let covered = 0;
  for (const chunk of wire.chunks) {
    if (chunk.startOffset > covered) return false;
    covered = Math.max(covered, chunk.endOffset);
  }
  return covered === page.body.length;
}
