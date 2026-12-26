import { stat } from 'node:fs/promises';
import path from 'node:path';
import { isIsoDate } from '../automation/ledger.ts';
import {
  JSON_SCAN_BUDGET,
  readJsonRecord,
  reportStorageIssue,
  StorageError,
  writeFileAtomic,
} from '../storage/files.ts';
import { isSpaceRef } from '../workspaces/context.ts';
import type { SpaceRef } from '../workspaces/types.ts';
import { candidateIds } from './candidates.ts';
import { memoryLimits, type MemoryPreference } from './types.ts';
import { fields, isDigest, isMemoryText, localId } from './validation.ts';

export const memoryDirectory = 'state/memory';
export const memoryFilename = 'library.json';
export const initialMemoryRevision = '00000000-0000-4000-8000-000000000000';
export const experienceLimit = 100;

type Preference = MemoryPreference & { candidateId?: string };
export type StoredExperience = {
  id: string;
  text: string;
  scope: { kind: 'customer' | 'product'; key: string };
  originId: string;
  ref: SpaceRef;
  fingerprint: string;
  confirmedAt: string;
  paused: boolean;
};
export type MemoryRecord = {
  schemaVersion: 1;
  revision: string;
  paused: boolean;
  preferences: Preference[];
  experiences: StoredExperience[];
  dismissed: string[];
  products: { spaceId: string; label: string }[];
  operations: { id: string; digest: string }[];
};

function isPreference(value: unknown): value is Preference {
  // Older libraries stay readable; the view applies the current personal-text policy before returning entries.
  if (fields(value, ['id', 'text', 'paused', 'origin']) && value.origin === 'explicit') {
    return localId(value.id) && isMemoryText(value.text, memoryLimits.preference) && typeof value.paused === 'boolean';
  }
  return (
    fields(value, ['id', 'text', 'paused', 'origin', 'candidateId']) &&
    value.origin === 'accepted' &&
    localId(value.id) &&
    isMemoryText(value.text, memoryLimits.preference) &&
    typeof value.paused === 'boolean' &&
    typeof value.candidateId === 'string' &&
    candidateIds.has(value.candidateId)
  );
}

function isExperience(value: unknown): value is StoredExperience {
  return (
    fields(value, ['id', 'text', 'scope', 'originId', 'ref', 'fingerprint', 'confirmedAt', 'paused']) &&
    localId(value.id) &&
    isMemoryText(value.text, memoryLimits.experience) &&
    fields(value.scope, ['kind', 'key']) &&
    (value.scope.kind === 'customer' || value.scope.kind === 'product') &&
    isDigest(value.scope.key) &&
    localId(value.originId) &&
    isSpaceRef(value.ref) &&
    isDigest(value.fingerprint) &&
    isIsoDate(value.confirmedAt) &&
    typeof value.paused === 'boolean'
  );
}

export function isMemoryRecord(value: unknown): value is MemoryRecord {
  if (
    !fields(value, [
      'schemaVersion',
      'revision',
      'paused',
      'preferences',
      'experiences',
      'dismissed',
      'products',
      'operations',
    ]) ||
    value.schemaVersion !== 1 ||
    !localId(value.revision) ||
    value.revision === initialMemoryRevision ||
    typeof value.paused !== 'boolean'
  )
    return false;
  const { preferences, experiences, dismissed, products, operations } = value;
  return (
    Array.isArray(preferences) &&
    preferences.every(isPreference) &&
    new Set(preferences.map(({ id }) => id)).size === preferences.length &&
    Array.isArray(experiences) &&
    experiences.length <= experienceLimit &&
    experiences.every(isExperience) &&
    new Set(experiences.map(({ id }) => id)).size === experiences.length &&
    Array.isArray(dismissed) &&
    dismissed.every((id) => typeof id === 'string' && candidateIds.has(id)) &&
    new Set(dismissed).size === dismissed.length &&
    Array.isArray(products) &&
    products.every(
      (entry: unknown) =>
        fields(entry, ['spaceId', 'label']) &&
        localId(entry.spaceId) &&
        isMemoryText(entry.label, memoryLimits.product),
    ) &&
    new Set(products.map(({ spaceId }) => spaceId)).size === products.length &&
    Array.isArray(operations) &&
    operations.length > 0 &&
    operations.every(
      (entry: unknown) => fields(entry, ['id', 'digest']) && localId(entry.id) && isDigest(entry.digest),
    ) &&
    new Set(operations.map(({ id }) => id)).size === operations.length
  );
}

export async function readMemory(root: string): Promise<MemoryRecord> {
  const file = path.join(root, memoryDirectory, memoryFilename);
  const info = await stat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    reportStorageIssue(root, file, 'read');
    throw new StorageError('STORAGE_READ_FAILED', '本机记忆不可读，原文件已保留。');
  });
  if (info && (!info.isFile() || info.size > JSON_SCAN_BUDGET.fileBytes)) {
    reportStorageIssue(root, file, 'read');
    throw new StorageError('STORAGE_CORRUPT', '本机记忆文件异常或超限，原文件已保留。');
  }
  return (
    (info ? await readJsonRecord(root, file, isMemoryRecord) : undefined) ?? {
      schemaVersion: 1,
      revision: initialMemoryRevision,
      paused: false,
      preferences: [],
      experiences: [],
      dismissed: [],
      products: [],
      operations: [],
    }
  );
}

export async function writeMemory(root: string, record: MemoryRecord) {
  const text = JSON.stringify(record, null, 2) + '\n';
  if (Buffer.byteLength(text) > JSON_SCAN_BUDGET.fileBytes)
    throw new StorageError('MEMORY_CAPACITY', '记忆记录已达到本机存储容量上限。', 409);
  await writeFileAtomic(path.join(root, memoryDirectory, memoryFilename), text);
}
