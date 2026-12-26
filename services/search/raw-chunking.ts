import assert from 'node:assert/strict';
import { hasEditedPdfBody, type RawRecord, type RawStore } from '../raw/store.ts';
import type { MediaEvidenceSource } from '../raw/media-context.ts';
import { safeOffset } from './chunking.ts';

export type RawChunk = {
  chunkId: string;
  rawText: string;
  startOffset: number;
  endOffset: number;
  pageNumber?: number;
  media?: MediaEvidenceSource;
};

export async function chunkRaw(raw: RawRecord, store: RawStore) {
  const chunks: RawChunk[] = [];
  const unlocatedPages: number[] = [];
  const mediaContent = raw.webImages?.length ? await store.buildMediaInput(raw) : undefined;
  const append = (source: string, from: number, to: number, locator: Pick<RawChunk, 'pageNumber' | 'media'> = {}) => {
    assert(Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && to <= source.length && from <= to);
    assert(safeOffset(source, from) === from && safeOffset(source, to) === to);
    let covered = from;
    for (let start = from; covered < to;) {
      const cap = safeOffset(source, Math.min(to, start + 1200));
      let end = cap;
      if (cap < to) {
        for (const match of source.slice(start, cap).matchAll(/\r\n|[\r\n。！？；.!?;]/gu)) {
          const boundary = start + match.index + match[0].length;
          if (boundary > Math.max(covered, start + 600)) end = boundary;
        }
      }
      const rawText = source.slice(start, end);
      const chunk = {
        chunkId: `${raw.id}#${locator.media?.mediaId ?? 'body'}:${start}`,
        rawText,
        startOffset: start,
        endOffset: end,
        ...locator,
      };
      assert(end > covered && source.slice(chunk.startOffset, chunk.endOffset) === chunk.rawText);
      if (
        (mediaContent && !locator.media
          ? rawText.replace(/【来源图片 [1-9]\d*(?: · [^】\r\n]*)?】/gu, '')
          : rawText
        ).trim()
      )
        chunks.push(chunk);
      covered = end;
      if (end < to) start = safeOffset(source, end - 100);
    }
  };
  if (raw.pdf && !hasEditedPdfBody(raw)) {
    const pages = new Map(raw.pdf.pages.map((page) => [page.page, page]));
    for (let page = 1; page <= raw.pdf.pageCount; page++) {
      const range = pages.get(page);
      if (
        !raw.pdf.hasTextLayer ||
        range?.textStart == null ||
        range.textEnd == null ||
        !raw.body.slice(range.textStart, range.textEnd).trim()
      ) {
        unlocatedPages.push(page);
      } else {
        append(raw.body, range.textStart, range.textEnd, { pageNumber: page });
      }
    }
  } else if (raw.assetFormat !== 'pdf' || hasEditedPdfBody(raw)) {
    if (!mediaContent) append(raw.body, 0, raw.body.length);
    else
      for (const { start, end, sourceStart, media } of mediaContent.spans)
        if (!media && sourceStart !== undefined) append(raw.body, sourceStart, sourceStart + end - start);
  }
  if (mediaContent) {
    for (const { start, end, media } of mediaContent.spans)
      if (media) append(mediaContent.body.slice(start, end), 0, end - start, { media });
  }
  return { chunks, unlocatedPages };
}
