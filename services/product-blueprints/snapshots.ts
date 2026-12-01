import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { assertRawNotMeeting } from '../meeting/source-policy.ts';
import type { RawStore } from '../raw/store.ts';
import { JSON_SCAN_BUDGET, listJsonRecords, readJsonRecord, StorageError, writeJsonAtomic } from '../storage/files.ts';
import { isUuid } from '../storage/record-validators.ts';
import { assertWikiSourcesAllowed } from '../wiki/source-lineage.ts';
import type { WikiStore } from '../wiki/store.ts';
import { isRecord } from './ai-input.ts';
import { exportBlueprint } from './export.ts';
import {
  blueprintStageLabels,
  MAX_BLUEPRINT_REVIEW_LENGTH,
  type BlueprintSnapshot,
  type BlueprintSnapshotSummary,
} from './snapshot-types.ts';
import type { ProductBlueprintStore } from './store.ts';
import type { BlueprintDetail, SourceDisplay } from './types.ts';

type SnapshotSources = Record<keyof BlueprintDetail['sources'], string[]>;
type StoredSnapshot = BlueprintSnapshotSummary & {
  blueprintId: string;
  review: string;
  markdown: string;
  sources: SnapshotSources;
  wikiRawIds: string[];
};

const sourceKinds = ['raw', 'wiki', 'workItems'] as const;
const ids = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 200);
const summary = ({ id, stage, blueprintRevision, createdAt }: StoredSnapshot): BlueprintSnapshotSummary => ({
  id,
  stage,
  blueprintRevision,
  createdAt,
});
const availableIds = (sources: SourceDisplay[]) =>
  sources.filter((source) => source.available).map((source) => source.id);

function validSnapshot(value: unknown, blueprintId: string, id: string): value is StoredSnapshot {
  return (
    isRecord(value) &&
    isUuid(id) &&
    value.id === id &&
    value.blueprintId === blueprintId &&
    Number.isSafeInteger(value.blueprintRevision) &&
    Number(value.blueprintRevision) > 0 &&
    typeof value.stage === 'string' &&
    Object.hasOwn(blueprintStageLabels, value.stage) &&
    typeof value.createdAt === 'string' &&
    Number.isFinite(Date.parse(value.createdAt)) &&
    typeof value.review === 'string' &&
    !!value.review.trim() &&
    value.review.length <= MAX_BLUEPRINT_REVIEW_LENGTH &&
    typeof value.markdown === 'string' &&
    isRecord(value.sources) &&
    ids(value.sources.raw) &&
    ids(value.sources.wiki) &&
    ids(value.sources.workItems) &&
    ids(value.wikiRawIds)
  );
}

export class BlueprintSnapshotStore {
  constructor(
    private readonly root: string,
    private readonly blueprints: Pick<ProductBlueprintStore, 'get'>,
    private readonly raws: Pick<RawStore, 'get'>,
    private readonly wiki: Pick<WikiStore, 'get'>,
  ) {}

  private dir(blueprintId: string) {
    return path.join(this.root, 'product-blueprints', 'snapshots', blueprintId);
  }

  async list(blueprintId: string) {
    await this.blueprints.get(blueprintId);
    const records = await listJsonRecords(
      this.dir(blueprintId),
      (value, file): value is StoredSnapshot => validSnapshot(value, blueprintId, path.basename(file, '.json')),
      this.root,
    );
    return records
      .map(({ value }) => summary(value))
      .sort(
        (a, b) =>
          b.createdAt.localeCompare(a.createdAt) ||
          b.blueprintRevision - a.blueprintRevision ||
          a.id.localeCompare(b.id),
      );
  }

  async get(blueprintId: string, id: string): Promise<BlueprintSnapshot> {
    const { sources } = await this.blueprints.get(blueprintId);
    const snapshot = isUuid(id)
      ? await readJsonRecord(
          this.root,
          path.join(this.dir(blueprintId), id + '.json'),
          (value): value is StoredSnapshot => validSnapshot(value, blueprintId, id),
        )
      : undefined;
    if (!snapshot) throw new StorageError('BLUEPRINT_SNAPSHOT_NOT_FOUND', '没有找到阶段评审快照。', 404);

    const meta = summary(snapshot);
    for (const kind of sourceKinds) {
      const allowed = new Set(availableIds(sources[kind]));
      if (snapshot.sources[kind].some((sourceId) => !allowed.has(sourceId))) return { ...meta, available: false };
    }
    // Keep checking the original Wiki lineage if its current sources are edited later.
    for (const rawId of snapshot.wikiRawIds) {
      const allowed = await this.raws
        .get(rawId)
        .then((raw) => {
          if (!raw) return false;
          assertRawNotMeeting(raw);
          return true;
        })
        .catch(() => false);
      if (!allowed) return { ...meta, available: false };
    }
    return { ...meta, available: true, review: snapshot.review, markdown: snapshot.markdown };
  }

  async create(blueprintId: string, value: unknown): Promise<BlueprintSnapshotSummary> {
    if (!isRecord(value) || !Number.isSafeInteger(value.baseRevision) || Number(value.baseRevision) < 1)
      throw new StorageError('INVALID_BLUEPRINT_SNAPSHOT', '请提供构想的已保存修订。', 400);
    if (typeof value.review !== 'string' || !value.review.trim() || value.review.length > MAX_BLUEPRINT_REVIEW_LENGTH)
      throw new StorageError(
        'INVALID_BLUEPRINT_SNAPSHOT',
        `请填写阶段评审意见，最多 ${MAX_BLUEPRINT_REVIEW_LENGTH} 字。`,
        400,
      );

    const detail = await this.blueprints.get(blueprintId);
    const { blueprint, sources, checks } = detail;
    if (value.baseRevision !== blueprint.revision)
      throw new StorageError('REVISION_CONFLICT', '构想已有更新，请重新读取后保存评审快照。', 409, {
        currentRevision: blueprint.revision,
      });
    const unavailable = () =>
      new StorageError(
        'BLUEPRINT_SNAPSHOT_SOURCE_UNAVAILABLE',
        '构想含有不可用的来源或失效引文，请核对后保存评审快照。',
        409,
      );
    if (
      sourceKinds.some((kind) => sources[kind].some((source) => !source.available)) ||
      checks.some(({ code }) => code === 'C6')
    )
      throw unavailable();

    const wikiRawIds = new Set<string>();
    const wikiRaws = {
      get: async (id: string) => {
        wikiRawIds.add(id);
        return this.raws.get(id);
      },
    };
    const seenWiki = new Set<string>();
    for (const { id } of sources.wiki) {
      const page = await this.wiki.get(id);
      if (!page) throw unavailable();
      await assertWikiSourcesAllowed(this.wiki, wikiRaws, page, seenWiki).catch(() => {
        throw unavailable();
      });
    }

    const snapshot: StoredSnapshot = {
      id: randomUUID(),
      blueprintId,
      blueprintRevision: blueprint.revision,
      stage: blueprint.status,
      createdAt: new Date().toISOString(),
      review: value.review.trim(),
      markdown: exportBlueprint(detail),
      sources: {
        raw: availableIds(sources.raw),
        wiki: availableIds(sources.wiki),
        workItems: availableIds(sources.workItems),
      },
      wikiRawIds: [...wikiRawIds],
    };
    if (Buffer.byteLength(`${JSON.stringify(snapshot, null, 2)}\n`) > JSON_SCAN_BUDGET.fileBytes)
      throw new StorageError('BLUEPRINT_SNAPSHOT_TOO_LARGE', '评审快照超过 2 MiB。', 413);
    await writeJsonAtomic(path.join(this.dir(blueprintId), snapshot.id + '.json'), snapshot);
    return summary(snapshot);
  }
}
