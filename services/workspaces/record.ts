import { open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { JSON_SCAN_BUDGET, reportStorageIssue, StorageError, writeFileAtomic } from '../storage/files.ts';
import { isRecord, isUuid } from '../storage/record-validators.ts';
import { isBusinessMode } from './business.ts';
import { isSpaceLineage, isSpaceRef, isSpaceReply } from './context.ts';
import { emptyQuestionText, type SpaceLineage, type SpaceMessage, type SpaceRef, type SpaceView } from './types.ts';
import {
  isDraftInput,
  isMode,
  isRecapIds,
  isRefList,
  isSpan,
  isTarget,
  messageText,
  refKey,
  spaceLimits,
  validLimit,
  within,
} from './validation.ts';

export const workspaceDirectory = 'state/workspaces';
export type Receipt =
  | { id: string; digest: string; kind: 'create' | 'command' }
  | {
      id: string;
      digest: string;
      kind: 'ask';
      state: 'pending' | 'complete' | 'failed' | 'rejected';
    };
export type WorkspaceRecord = {
  schemaVersion: 1;
  id: string;
  revision: string;
  updatedAt: string;
  title?: string;
  entry?: SpaceRef;
  refs: SpaceRef[];
  messages: SpaceMessage[];
  recappedTurnIds?: string[];
  draft: SpaceView['draft'];
  limit: number | null;
  operations: Receipt[];
};

export function draftBasisMessages(record: WorkspaceRecord, includeSingleAdoptions = true) {
  const recapped = new Set(record.recappedTurnIds);
  return record.messages.filter(
    (message, index): message is Extract<SpaceMessage, { role: 'assistant' }> =>
      message.role === 'assistant' &&
      ((!!message.adopted && (includeSingleAdoptions || !!message.recapIds)) ||
        recapped.has(record.messages[index - 1]?.id)),
  );
}

const isLocalUuid = (value: unknown): value is string => isUuid(value) && value.toLowerCase() === value;
const isDigest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);

function isDateTime(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== 24) return false;
  const millis = Date.parse(value);
  return Number.isFinite(millis) && new Date(millis).toISOString() === value;
}

function isUsage(value: unknown): boolean {
  return (
    isRecord(value) &&
    Object.entries(value).every(
      ([key, amount]) =>
        ['totalTokens', 'promptTokens', 'completionTokens'].includes(key) &&
        typeof amount === 'number' &&
        Number.isSafeInteger(amount) &&
        amount >= 0,
    )
  );
}

export function validWorkspaceLineage(value: unknown, refs: SpaceRef[]): value is SpaceLineage {
  return (
    isSpaceLineage(value) &&
    value.sources.length === refs.length &&
    value.sources.every(({ ref }, position) => refKey(ref) === refKey(refs[position]))
  );
}

function isMessage(value: unknown): value is SpaceMessage {
  if (!isRecord(value) || !isLocalUuid(value.id) || !isDateTime(value.at)) return false;
  if (value.role === 'user') {
    return (
      messageText(value.text) &&
      Object.keys(value).every((key) => ['id', 'at', 'role', 'text', 'localMode'].includes(key)) &&
      (value.localMode === undefined || isBusinessMode(value.localMode))
    );
  }
  const { answer, model, mode, draftRevision, refs, sourceFingerprint, lineage, selection, adopted, usage, recapIds } =
    value;
  if (
    value.role !== 'assistant' ||
    Object.keys(value).some(
      (key) =>
        ![
          'id',
          'at',
          'role',
          'answer',
          'model',
          'mode',
          'draftRevision',
          'refs',
          'sourceFingerprint',
          'lineage',
          'selection',
          'adopted',
          'usage',
          'recapIds',
        ].includes(key),
    ) ||
    !isSpaceReply(answer) ||
    !isRecord(model) ||
    Object.keys(model).length !== 4 ||
    !within(model.label, 512) ||
    !within(model.model, 512) ||
    !model.model ||
    !isTarget(model) ||
    !isMode(mode) ||
    !isLocalUuid(draftRevision) ||
    !isRefList(refs) ||
    (sourceFingerprint !== undefined && !isDigest(sourceFingerprint)) ||
    (lineage !== undefined && !validWorkspaceLineage(lineage, refs)) ||
    (recapIds !== undefined && (mode !== 'organize' || !isRecapIds(recapIds) || !sourceFingerprint || !lineage)) ||
    (adopted !== undefined && adopted !== true) ||
    (usage !== undefined && !isUsage(usage))
  )
    return false;
  if (mode !== 'rewrite') return selection === undefined;
  if (!isRecord(selection) || Object.keys(selection).length !== 3) return false;
  const { original } = selection;
  return typeof original === 'string' && isSpan(selection) && original.length === selection.end - selection.start;
}

function isReceipt(value: unknown): value is Receipt {
  if (!isRecord(value) || !isLocalUuid(value.id) || !isDigest(value.digest)) return false;
  if (value.kind === 'create' || value.kind === 'command') return Object.keys(value).length === 3;
  return (
    value.kind === 'ask' &&
    Object.keys(value).length === 4 &&
    typeof value.state === 'string' &&
    ['pending', 'complete', 'failed', 'rejected'].includes(value.state)
  );
}

export function isWorkspaceRecord(value: unknown, id: string): value is WorkspaceRecord {
  if (!isRecord(value)) return false;
  const {
    schemaVersion,
    revision,
    updatedAt,
    title,
    entry,
    refs,
    messages,
    draft,
    limit,
    operations,
    recappedTurnIds,
  } = value;
  return (
    Object.keys(value).every((key) =>
      [
        'schemaVersion',
        'id',
        'revision',
        'updatedAt',
        'title',
        'entry',
        'refs',
        'messages',
        'recappedTurnIds',
        'draft',
        'limit',
        'operations',
      ].includes(key),
    ) &&
    schemaVersion === 1 &&
    isLocalUuid(value.id) &&
    value.id === id &&
    isLocalUuid(revision) &&
    isDateTime(updatedAt) &&
    (title === undefined || (within(title, spaceLimits.title) && !!title.trim())) &&
    isRefList(refs) &&
    (entry === undefined || (isSpaceRef(entry) && refs.some((ref) => refKey(ref) === refKey(entry)))) &&
    Array.isArray(messages) &&
    messages.every(isMessage) &&
    new Set(messages.map((message) => message.id)).size === messages.length &&
    messages.every((message, position) => message.role === 'user' || messages[position - 1]?.role === 'user') &&
    validRecapRecords(messages, recappedTurnIds) &&
    isRecord(draft) &&
    Object.keys(draft).length === 4 &&
    isLocalUuid(draft.revision) &&
    isDraftInput(draft) &&
    validLimit(limit) &&
    Array.isArray(operations) &&
    operations.length > 0 &&
    operations.every(isReceipt) &&
    operations[0].kind === 'create' &&
    new Set(operations.map((operation) => operation.id)).size === operations.length &&
    operations.filter((operation) => operation.kind === 'ask' && operation.state === 'complete').length ===
      messages.filter((message) => message.role === 'assistant').length
  );
}

function validRecapRecords(messages: SpaceMessage[], recappedTurnIds: unknown) {
  if (recappedTurnIds !== undefined && !isRecapIds(recappedTurnIds)) return false;
  const processed = new Set(recappedTurnIds);
  const turns = new Map<string, { index: number; refs: SpaceRef[] }>();
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'user') continue;
    const reply = messages[index + 1];
    if (reply?.role === 'assistant' && reply.recapIds) {
      if (message.text !== emptyQuestionText || message.localMode) return false;
      let previous = -1;
      const refs = new Set<string>();
      for (const id of reply.recapIds) {
        const turn = turns.get(id);
        if (!turn || turn.index <= previous || (reply.adopted && !processed.has(id))) return false;
        previous = turn.index;
        for (const ref of turn.refs) refs.add(refKey(ref));
      }
      const expectedRefs = [...refs];
      if (reply.refs.length !== refs.size || reply.refs.some((ref, index) => refKey(ref) !== expectedRefs[index]))
        return false;
    } else {
      if (reply?.role === 'assistant' && message.localMode) return false;
      if (reply?.role !== 'assistant' || (reply.mode !== 'rewrite' && reply.mode !== 'review'))
        turns.set(message.id, { index, refs: reply?.role === 'assistant' ? reply.refs : [] });
    }
  }
  return [...processed].every((id) => turns.has(id));
}

function storageIssue(root: string, file: string, reason: 'read' | 'parse' | 'shape' | 'directory'): never {
  reportStorageIssue(root, file, reason);
  throw new StorageError('STORAGE_CORRUPT', '工作空间文件损坏、不可读或超限，原文件已保留。', 500, {
    category: 'recovery',
    nextAction: 'inspect_or_restore',
  });
}

export async function readWorkspace(root: string, id: string): Promise<WorkspaceRecord | undefined> {
  const directory = path.join(root, workspaceDirectory);
  const filename = id + '.json';
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [] as string[];
    storageIssue(root, directory, 'directory');
  });
  const alias = names.find((name) => name !== filename && name.toLowerCase() === filename);
  if (alias) storageIssue(root, path.join(directory, alias), 'shape');
  if (!names.includes(filename)) return undefined;
  const file = path.join(directory, filename);
  let value: unknown;
  const handle = await open(file, 'r').catch(() => storageIssue(root, file, 'read'));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > JSON_SCAN_BUDGET.fileBytes) storageIssue(root, file, 'read');
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== bytes.length || (await handle.stat()).size !== bytes.length) storageIssue(root, file, 'read');
    value = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    if (error instanceof StorageError) throw error;
    storageIssue(root, file, error instanceof SyntaxError ? 'parse' : 'read');
  } finally {
    await handle.close().catch(() => undefined);
  }
  if (!isWorkspaceRecord(value, id)) storageIssue(root, file, 'shape');
  return value;
}

export async function writeWorkspace(root: string, record: WorkspaceRecord): Promise<void> {
  const text = JSON.stringify(record, null, 2) + '\n';
  if (Buffer.byteLength(text) > JSON_SCAN_BUDGET.fileBytes) {
    throw new StorageError('SPACE_STORAGE_CAPACITY', '此空间已达到 2 MiB 容量上限，原文件未更改。', 409);
  }
  await writeFileAtomic(path.join(root, workspaceDirectory, record.id + '.json'), text).catch(() => {
    throw new StorageError('SPACE_SAVE_FAILED', '工作空间保存失败，请保留输入后重试。', 500);
  });
}
