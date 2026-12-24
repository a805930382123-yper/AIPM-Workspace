import type { WikiRecord } from '../wiki/store.ts';
import type { WikiChunk } from './chunking.ts';
import type { WikiSearchIndexer } from './indexer.ts';
import { buildFtsQuery, buildStoreFactQuery, tokenizeForFts } from './tokenizer.ts';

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
        .prepare<[string, string, string], { title: string; aliases_json: string }>(
          'SELECT title,aliases_json FROM pages WHERE page_id NOT IN (SELECT value FROM json_each(?)) AND (instr(?,lower(title)) OR EXISTS (SELECT 1 FROM json_each(aliases_json) WHERE instr(?,lower(value))))',
        )
        .all(JSON.stringify(options.excludeIds ?? []), queryText, queryText),
    )
    .flatMap((row) => [row.title, ...(JSON.parse(row.aliases_json) as string[])])
    .map((s) => s.toLowerCase())
    .filter((s) => s.length >= 2 && queryText.includes(s));
  // Pasted documents and scoped searches may use individual concepts independently.
  const standalone =
    !options.pageIds && queries.length === 1 && (!queries[0].content || queries[0].content === queries[0].title);
  const storeFacts = standalone ? buildStoreFactQuery(queries[0].title) : undefined;
  const lexicalCoverage = standalone && !storeFacts;
  const { match, queryGroups } = buildFtsQuery(
    [...keywords, ...queries.map(({ content }) => content)],
    namesInQuery,
    lexicalCoverage,
  );
  if (!match) return [];
  const informative = queryGroups.filter(
    ({ coverageWeight, span }) => coverageWeight > 0 && (!lexicalCoverage || span),
  );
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
    const idf = 1 + Math.log1p((n - df + 0.5) / (df + 0.5));
    g.coverageWeight = g.span
      ? Math.min(g.span.length, 6) * (g.span.fragment ? Math.min(idf, df ? 1 : 0.5) * 0.25 : idf)
      : idf;
  }
  // Allocate each original character at most one vote, taking the strongest
  // group covering that position. A contiguous bigram keeps its full weight.
  const spanWeight = (groups: typeof informative) => {
    const positions = new Map<number, number>();
    for (const { span, coverageWeight } of groups) {
      if (!span) continue;
      const unit = coverageWeight / span.length;
      for (let i = span.start; i < span.start + span.length; i++)
        positions.set(i, Math.max(positions.get(i) ?? 0, unit));
    }
    return [...positions.values()].reduce((sum, weight) => sum + weight, 0);
  };
  const minimumCoverage = lexicalCoverage ? spanWeight(informative) * 0.42 : 0;
  const attributes = informative.filter(({ span }) => span && !span.name && span.length >= 2);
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
  const question = queries[0]?.title.normalize('NFKC') ?? '';
  const quotedTerms = lexicalCoverage
    ? [...question.matchAll(/"([^"\n]+)"/gu)].map(([, term]) => tokenizeForFts(term).join(' ')).filter(Boolean)
    : [];
  // Keep identifier suffixes (such as the number in a hyphenated code) out of quantities.
  const quantity =
    /(?:(?<![a-z0-9_.])(?<![a-z0-9][/-])[0-9]+(?:\.[0-9]+)?|[零一二两三四五六七八九十百千万]+)\s*(?:小时|分钟|厘米|毫米|毫升|公斤|天|周|月|年|日|秒|米|升|次|克|件|箱|盒|瓶|元|块|人|名|家|个|度|°c|%)/gu;
  const quantities = lexicalCoverage ? (question.toLowerCase().match(quantity) ?? []) : [];
  const constraints: string[] = lexicalCoverage
    ? (question.match(
        /不超过|不少于|不需要|不允许|未达到|不得|禁止|不能|无需|不必|不用|不可|不准|不予|无须|免于|未满|不满|低于|高于|大于|小于|至少|至多|超过|不足|仅当|除非/gu,
      ) ?? [])
    : [];
  let conditionEnd = 0;
  const title = queries[0]?.title.toLowerCase() ?? '';
  if (lexicalCoverage) {
    for (const { 0: clause, 1: tail, index: start } of title.matchAll(
      /(?:如果|假如|要是|一旦|若(?!干))([^,，。！？!?;；\n]+)/gu,
    )) {
      let end = tail.length;
      if (!/[,，]/u.test(title[start + clause.length] ?? '')) {
        // Without a comma, a named subject or an explicit transition can mark the consequent.
        const transition = tail.search(/那么|是否|是不是|需不需要|该不该|要不要/u);
        if (transition > 0) end = transition;
        for (const name of namesInQuery) {
          const subject = tail.indexOf(name);
          if (subject > 0) end = Math.min(end, subject);
        }
      }
      constraints.push(tail.slice(0, end).normalize('NFKC'));
      conditionEnd = start + clause.length - tail.length + end;
    }
  }
  const consequentTerms = conditionEnd
    ? attributes.flatMap(({ span, terms }) =>
        span && span.start >= conditionEnd && span.start < title.length ? terms : [],
      )
    : [];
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
      if (
        (constraints.length || quantities.length) &&
        !chunk.rawText
          .normalize('NFKC')
          .toLowerCase()
          .split(/[。！？!?;；\n]/u)
          .some((sentence) => {
            const normalizedSentence = sentence.replace(/\s+/gu, '');
            const values = (sentence.match(quantity) ?? []).map((value) => value.replace(/\s+/gu, ''));
            if (
              !constraints.every((constraint) => normalizedSentence.includes(constraint.replace(/\s+/gu, ''))) ||
              !quantities.every((value) => values.includes(value.replace(/\s+/gu, '')))
            )
              return false;
            if (!consequentTerms.length) return true;
            const tokens = ' ' + tokenizeForFts(sentence).join(' ') + ' ';
            return consequentTerms.some((term) => tokens.includes(' ' + term + ' '));
          })
      )
        return [];
      if (storeFacts) {
        if (!storeFacts.hasEvidence(chunk.rawText, titleTokens, pageAliases)) return [];
      } else {
        if (!covered.length || (covered.length === 1 && covered[0].generic && normalized < 0.35)) return [];
        if (lexicalCoverage && !durationEvidence) {
          const matched = informative.filter((g) => covered.includes(g));
          const quotedEvidence =
            quotedTerms.length > 0 && quotedTerms.every((term) => fields.some((f) => f.includes(' ' + term + ' ')));
          if (!quotedEvidence && spanWeight(matched) < minimumCoverage) return [];
          if (attributes.length && !attributes.some((g) => covered.includes(g))) return [];
        }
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
