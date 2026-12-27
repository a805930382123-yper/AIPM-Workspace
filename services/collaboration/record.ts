import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import {
  JSON_SCAN_BUDGET,
  readJsonRecord,
  reportStorageIssue,
  StorageError,
  writeFileAtomic,
} from '../storage/files.ts';
import { isRecord } from '../storage/record-validators.ts';
import type { CollaborationInput, Deliverable, HandoffReceipt } from './types.ts';
import {
  exact,
  isCollaborationInput,
  isDigest,
  isHandoffTarget,
  isId,
  isKind,
  validMarkdown,
  validMoment,
  validText,
} from './validation.ts';

export const collaborationDirectory = 'state/collaboration';
export const isPending = (status: Deliverable['status']) => status === 'queued' || status === 'running';
export type StoredItem = Deliverable & { calls: number; charged: boolean };
export type StoredRun = {
  id: string;
  revision: string;
  execution: string;
  createdAt: string;
  draftRevision: string;
  input: CollaborationInput;
  inputDigest: string;
  sourceDigest: string;
  customer: string | null;
  items: StoredItem[];
};
type StoredHandoff = HandoffReceipt & { resultRevision: string };
export type CollaborationRecord = {
  schemaVersion: 1;
  id: string;
  runs: StoredRun[];
  handoffs: StoredHandoff[];
  operations: { id: string; digest: string; proof?: string }[];
};

const statuses = ['queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted'];
function isStoredItem(value: unknown): value is StoredItem {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => !['kind', 'status', 'calls', 'charged', 'result', 'error'].includes(key))
  )
    return false;
  const { kind, status, calls, charged, result, error } = value;
  return (
    isKind(kind) &&
    typeof status === 'string' &&
    statuses.includes(status) &&
    typeof calls === 'number' &&
    Number.isSafeInteger(calls) &&
    calls >= 0 &&
    typeof charged === 'boolean' &&
    (!charged || (calls > 0 && status === 'running')) &&
    (error === undefined || validText(error, 512)) &&
    (status === 'succeeded'
      ? exact(result, ['title', 'markdown', 'revision', 'updatedAt', 'edited']) &&
        validText(result.title, 120) &&
        !!result.title.trim() &&
        validMarkdown(result.markdown) &&
        isId(result.revision) &&
        validMoment(result.updatedAt) &&
        typeof result.edited === 'boolean'
      : result === undefined)
  );
}

function isStoredRun(value: unknown): value is StoredRun {
  if (
    !exact(value, [
      'id',
      'revision',
      'execution',
      'createdAt',
      'draftRevision',
      'input',
      'inputDigest',
      'sourceDigest',
      'customer',
      'items',
    ])
  )
    return false;
  const { id, revision, execution, createdAt, draftRevision, input, inputDigest, sourceDigest, customer, items } =
    value;
  return (
    isId(id) &&
    isId(revision) &&
    isId(execution) &&
    validMoment(createdAt) &&
    isId(draftRevision) &&
    isCollaborationInput(input) &&
    isDigest(inputDigest) &&
    isDigest(sourceDigest) &&
    (customer === null || isDigest(customer)) &&
    Array.isArray(items) &&
    items.length === input.kinds.length &&
    items.every(isStoredItem) &&
    items.every(
      ({ kind, calls, status }, index) =>
        kind === input.kinds[index] &&
        (input.target.method === 'model' ? status !== 'succeeded' || calls > 0 : calls === 0),
    )
  );
}

const unique = (values: string[]) => new Set(values).size === values.length;
export function isCollaborationRecord(value: unknown, id: string): value is CollaborationRecord {
  if (
    !exact(value, ['schemaVersion', 'id', 'runs', 'handoffs', 'operations']) ||
    value.schemaVersion !== 1 ||
    value.id !== id ||
    !isId(id)
  )
    return false;
  const { runs, handoffs, operations } = value;
  if (
    !Array.isArray(runs) ||
    !runs.every(isStoredRun) ||
    !unique(runs.map((run) => run.id)) ||
    !Array.isArray(operations) ||
    !operations.every(
      (entry: unknown) =>
        isRecord(entry) &&
        Object.keys(entry).every((key) => ['id', 'digest', 'proof'].includes(key)) &&
        isId(entry.id) &&
        isDigest(entry.digest) &&
        (entry.proof === undefined || isDigest(entry.proof)),
    ) ||
    !unique(operations.map(({ id }) => id)) ||
    !unique(operations.flatMap(({ proof }) => (proof ? [proof] : []))) ||
    !Array.isArray(handoffs) ||
    !unique(handoffs.map((entry) => entry?.id))
  )
    return false;
  const operationSet = new Set(operations.map(({ id }) => id));
  return (
    runs.every((run) => operationSet.has(run.id) && operationSet.has(run.execution)) &&
    handoffs.every(
      (entry: unknown) =>
        exact(entry, ['id', 'runId', 'kind', 'target', 'status', 'resultRevision']) &&
        isId(entry.id) &&
        operationSet.has(entry.id) &&
        isId(entry.runId) &&
        isId(entry.resultRevision) &&
        isKind(entry.kind) &&
        runs.some(({ id, items }) => id === entry.runId && items.some(({ kind }) => kind === entry.kind)) &&
        isHandoffTarget(entry.target) &&
        ['running', 'simulated', 'failed', 'cancelled', 'interrupted'].some((status) => status === entry.status),
    )
  );
}

export async function readCollaboration(root: string, id: string): Promise<CollaborationRecord> {
  const directory = path.join(root, collaborationDirectory);
  const filename = id + '.json';
  const file = path.join(directory, filename);
  const corrupt = (target: string, reason: 'read' | 'shape' | 'directory'): never => {
    reportStorageIssue(root, target, reason);
    throw new StorageError('STORAGE_CORRUPT', '协作记录不可读或超限，原文件已保留。', 500, {
      category: 'recovery',
      nextAction: 'inspect_or_restore',
    });
  };
  const names: string[] = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    return corrupt(directory, 'directory');
  });
  const alias = names.find((name) => name !== filename && name.toLowerCase() === filename);
  if (alias) corrupt(path.join(directory, alias), 'shape');
  if (names.includes(filename)) {
    const info = await lstat(file).catch(() => corrupt(file, 'read'));
    if (!info.isFile() || info.size > JSON_SCAN_BUDGET.fileBytes) corrupt(file, 'read');
    const stored = await readJsonRecord(root, file, (value): value is CollaborationRecord =>
      isCollaborationRecord(value, id),
    );
    if (!stored) return corrupt(file, 'read');
    return stored;
  }
  return { schemaVersion: 1, id, runs: [], handoffs: [], operations: [] };
}

export async function writeCollaboration(root: string, record: CollaborationRecord) {
  const text = JSON.stringify(record) + '\n';
  if (Buffer.byteLength(text) > JSON_SCAN_BUDGET.fileBytes) {
    throw new StorageError('COLLABORATION_CAPACITY', '协作记录已达到本机存储容量上限，请保留编辑内容。', 409);
  }
  await writeFileAtomic(path.join(root, collaborationDirectory, record.id + '.json'), text);
}
