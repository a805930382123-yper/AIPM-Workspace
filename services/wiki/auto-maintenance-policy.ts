import path from 'node:path';
import { assertFormalWriteAllowed } from '../automation/context.ts';
import { isOffset, isRecord, isTimestamp } from '../raw/notes.ts';
import { readJsonRecord, StorageError, writeJsonAtomic } from '../storage/files.ts';
import type { WikiStore } from './store.ts';

export const autoPolicyDirectory = 'state/wiki-auto-policy';
export const autoWikiModes = {
  auto_wiki: '索引新资料、生成来源笔记，并自动维护合规的 Wiki 主题页。',
  note_only: '索引新资料并生成来源笔记。',
  local_only: '新资料仅在本机归档和索引。',
} as const;
export type AutoWikiMode = keyof typeof autoWikiModes;
const disclosureSummary =
  '全自动维护会向已配置的模型发送合规新资料的来源笔记及相关 Wiki 上下文。可能新建、融合或补充 Wiki 来源。人工修改的内容受保护，可在最近维护中撤回符合条件的一次写入。';
export type AutoWikiPolicy = {
  policyVersion: 1;
  mode: AutoWikiMode;
  acknowledgedAt: string | null;
  disclosureSummary: string;
  updatedAt: string;
  revision: number;
};
export const isAutoWikiMode = (value: unknown): value is AutoWikiMode =>
  typeof value === 'string' && Object.hasOwn(autoWikiModes, value);
export const isAutoWikiPolicy = (value: unknown): value is AutoWikiPolicy =>
  isRecord(value) &&
  value.policyVersion === 1 &&
  isAutoWikiMode(value.mode) &&
  (value.acknowledgedAt === null || isTimestamp(value.acknowledgedAt)) &&
  value.disclosureSummary === disclosureSummary &&
  isTimestamp(value.updatedAt) &&
  isOffset(value.revision) &&
  value.revision > 0 &&
  (value.mode !== 'auto_wiki' || value.acknowledgedAt !== null);

export class AutoWikiPolicyStore {
  constructor(private readonly wiki: WikiStore) {}

  private get file() {
    return path.join(this.wiki.root, autoPolicyDirectory, 'policy.json');
  }

  async read(): Promise<AutoWikiPolicy> {
    return (
      (await readJsonRecord(this.wiki.root, this.file, isAutoWikiPolicy)) ?? {
        policyVersion: 1,
        mode: 'note_only',
        acknowledgedAt: null,
        disclosureSummary,
        updatedAt: '1970-01-01T00:00:00.000Z',
        revision: 0,
      }
    );
  }

  async view() {
    const policy = await this.read();
    return { policy, firstEnableRequired: policy.acknowledgedAt === null, modes: autoWikiModes };
  }

  async update(revision: number, mode: AutoWikiMode, acknowledge: boolean) {
    assertFormalWriteAllowed();
    return this.wiki.withLock(async () => {
      const current = await this.read();
      if (revision !== current.revision)
        throw new StorageError('REVISION_CONFLICT', '设置已变化，请刷新后重试。', 409, {
          currentRevision: current.revision,
        });
      if (mode === 'auto_wiki' && !current.acknowledgedAt && !acknowledge)
        throw new StorageError('AUTO_WIKI_ACK_REQUIRED', '请先确认首次启用说明。', 400);
      if (mode === current.mode && current.revision) return this.view();
      const now = new Date().toISOString();
      await writeJsonAtomic(this.file, {
        ...current,
        mode,
        acknowledgedAt: mode === 'auto_wiki' ? (current.acknowledgedAt ?? now) : current.acknowledgedAt,
        updatedAt: now,
        revision: current.revision + 1,
      } satisfies AutoWikiPolicy);
      return this.view();
    });
  }
}
