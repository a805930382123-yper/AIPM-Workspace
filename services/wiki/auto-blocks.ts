import path from 'node:path';
import { isNoteHash, isRawId, isRecord, isTimestamp, noteHash } from '../raw/notes.ts';
import { readJsonRecord } from '../storage/files.ts';

export const autoBlockDirectory = 'state/wiki-auto-blocks';
export const wikiAutoWrite = Symbol('wiki-auto-write');
export const blockIdPattern = /^[a-f0-9]{24}$/u;
export type AutoBlock = {
  blockId: string;
  sectionKey: string;
  scopeKey: string;
  lastGeneratedSha256: string;
  rawIds: string[];
  updatedAt: string;
};
export type AutoBlockLedger = { wikiId: string; blocks: AutoBlock[] };

export function isAutoBlockLedger(value: unknown, id: string): value is AutoBlockLedger {
  if (!isRawId(id) || !isRecord(value) || value.wikiId !== id || !Array.isArray(value.blocks)) return false;
  const seen = new Set();
  return value.blocks.every((block: unknown) => {
    if (
      !isRecord(block) ||
      typeof block.blockId !== 'string' ||
      !blockIdPattern.test(block.blockId) ||
      seen.has(block.blockId) ||
      typeof block.sectionKey !== 'string' ||
      !block.sectionKey ||
      typeof block.scopeKey !== 'string' ||
      !block.scopeKey ||
      !isNoteHash(block.lastGeneratedSha256) ||
      !Array.isArray(block.rawIds) ||
      !block.rawIds.length ||
      !block.rawIds.every(isRawId) ||
      !isTimestamp(block.updatedAt)
    )
      return false;
    seen.add(block.blockId);
    return true;
  });
}

export const autoBlockPath = (root: string, wikiId: string) => path.join(root, autoBlockDirectory, wikiId + '.json');
export const readAutoBlocks = (root: string, wikiId: string) =>
  readJsonRecord(root, autoBlockPath(root, wikiId), (value): value is AutoBlockLedger =>
    isAutoBlockLedger(value, wikiId),
  );
export const blockIdFor = (wikiId: string, sectionKey: string, scopeKey: string) =>
  noteHash(JSON.stringify([wikiId, sectionKey, scopeKey])).slice(0, 24);
export function parseAutoBlocks(body: string) {
  const blocks = new Map<string, { start: number; end: number; content: string }>();
  let open: { id: string; start: number } | undefined;
  for (const match of body.matchAll(/^.*aipm:auto-block.*$/gmu)) {
    const line = match[0];
    const start = match.index;
    const opening = /^<!-- aipm:auto-block id="([a-f0-9]{24})" -->$/u.exec(line);
    if (opening && !open && !blocks.has(opening[1])) {
      open = { id: opening[1], start: start + line.length };
    } else if (line === '<!-- /aipm:auto-block -->' && open) {
      blocks.set(open.id, { start: open.start, end: start, content: body.slice(open.start, start) });
      open = undefined;
    } else return undefined;
  }
  return open ? undefined : blocks;
}
