import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { assertRawNotMeeting } from '../meeting/source-policy.ts';
import type { ProductBlueprintStore } from '../product-blueprints/store.ts';
import type { Blueprint } from '../product-blueprints/types.ts';
import type { RawRecord, RawStore } from '../raw/store.ts';
import {
  JSON_SCAN_BUDGET,
  readJsonFile,
  readJsonRecord,
  scanJsonRecords,
  SerialQueue,
  StorageError,
  writeJsonAtomic,
} from '../storage/files.ts';
import { isRecord, isUuid } from '../storage/record-validators.ts';
import type { WorkspaceVisibility } from '../workspace/visibility.ts';
import { computeInsightStats, suggestInsightClusters } from './insights-logic.ts';
import {
  diskSha,
  instant,
  isRevision,
  jsonBytes,
  jsonSha,
  uuidList,
  validInsightOperation,
  validMemberRawHistory,
  validLink,
  type HiddenTarget,
  type InsightOperation,
} from './insights-operations.ts';
import type {
  InsightBlueprintLink,
  InsightFeedback,
  InsightInput,
  InsightLink,
  InsightLinkResult,
  InsightList,
  InsightMembers,
  InsightMerge,
  InsightPruneHidden,
  InsightSources,
  InsightSplit,
  InsightStartVerification,
  StoredWorkInsight,
  WorkInsight,
} from './insights-types.ts';
import { validStoredItem, type WorkItemStore } from './store.ts';
import { workItemAllRawIds, type WorkItem } from './types.ts';

type Source<T> = { status: 'visible'; value: T } | { status: 'confirmed_missing' | 'restricted_closed' | 'read_error' };
const unique = (ids: string[]) => [...new Set(ids)];
const notFound = () => new StorageError('WORK_INSIGHT_NOT_FOUND', '没有找到该主题。', 404);
const restricted = () => new StorageError('SOURCE_RESTRICTED', '来源受限或不可用。', 403);
const containsRestricted = () =>
  new StorageError('INSIGHT_CONTAINS_RESTRICTED_SOURCE', '请先清理主题中的不可用来源。', 409);
const opConflict = () => new StorageError('OPERATION_CONFLICT', '操作记录冲突，请刷新核对。', 409);
const invalid = (message: string): never => {
  throw new StorageError('INVALID_WORK_INSIGHT', message, 400);
};

export function validStoredInsight(value: unknown, id: string): value is StoredWorkInsight {
  return (
    isRecord(value) &&
    value.id === id &&
    isUuid(id) &&
    isRevision(value.revision) &&
    typeof value.title === 'string' &&
    !!value.title.trim() &&
    value.title.length <= 120 &&
    (value.note === undefined || (typeof value.note === 'string' && value.note.length <= 4000)) &&
    uuidList(value.workItemIds) &&
    uuidList(value.directRawIds) &&
    !!(value.workItemIds.length + value.directRawIds.length) &&
    validMemberRawHistory(value.memberRawHistory) &&
    value.workItemIds.every((member) => Object.hasOwn(value.memberRawHistory as object, member)) &&
    uuidList(value.directRawHistory) &&
    instant(value.createdAt) &&
    instant(value.updatedAt) &&
    (value.blueprintLinks === undefined ||
      (Array.isArray(value.blueprintLinks) && value.blueprintLinks.every(validLink))) &&
    Buffer.byteLength(jsonBytes(value)) <= JSON_SCAN_BUDGET.fileBytes
  );
}

function appendLinks(links: InsightBlueprintLink[]) {
  return [
    ...new Map(
      links.map((link) => [JSON.stringify([link.blueprintId, link.painId, link.verificationWorkItemId]), link]),
    ).values(),
  ];
}

function isPending(stage: InsightOperation['stage']) {
  return stage === 'prepared' || stage === 'committed_primary';
}

function workSource(item: WorkItem) {
  const { id, kind, title, status, customer, updatedAt, rawIds } = item;
  return { id, kind, title, status, customer, updatedAt, rawIds };
}

export class WorkInsightStore {
  private readonly queue = new SerialQueue();
  private readonly directory: string;

  constructor(
    private readonly root: string,
    private readonly raws: Pick<RawStore, 'get' | 'scanIds'>,
    private readonly workItems: WorkItemStore,
    private readonly blueprints: ProductBlueprintStore,
    private readonly visibility: Pick<WorkspaceVisibility, 'blueprint' | 'work'>,
  ) {
    this.directory = path.join(root, 'work-items', 'insights');
  }

  private file(id: string) {
    return path.join(this.directory, id + '.json');
  }
  private opFile(id: string) {
    return path.join(this.directory, '.ops', id + '.json');
  }
  private pendingFile(id: string) {
    return path.join(this.directory, '.ops', 'pending', id + '.json');
  }

  private stagingFile(id: string) {
    return path.join(this.directory, '.staging', id + '.json');
  }

  private run<T>(action: () => Promise<T>): Promise<T> {
    return this.queue.run(() =>
      this.blueprints.queue.run(() =>
        this.workItems.queue.run(async () => {
          await this.reconcile();
          return action();
        }),
      ),
    );
  }

  initialize() {
    return this.run(async () => undefined);
  }

  private read(id: string) {
    return isUuid(id)
      ? readJsonRecord(this.root, this.file(id), (value): value is StoredWorkInsight => validStoredInsight(value, id))
      : Promise.resolve(undefined);
  }

  private save(insight: StoredWorkInsight) {
    this.validate(insight);
    return writeJsonAtomic(this.file(insight.id), insight);
  }

  private validate(insight: StoredWorkInsight) {
    if (Buffer.byteLength(jsonBytes(insight)) > JSON_SCAN_BUDGET.fileBytes)
      throw new StorageError('WORK_INSIGHT_TOO_LARGE', '主题超过 2 MiB。', 413);
    if (!validStoredInsight(insight, insight.id)) invalid('主题内容或来源格式无效。');
  }

  private async current(id: string, revision?: number) {
    const insight = await this.read(id);
    if (!insight) throw notFound();
    if (revision !== undefined && insight.revision !== revision)
      throw new StorageError('REVISION_CONFLICT', '主题已更新，请刷新后重试。', 409);
    return insight;
  }

  private async source<T>(read: () => Promise<T | undefined>): Promise<Source<T>> {
    try {
      const value = await read();
      return value === undefined ? { status: 'confirmed_missing' } : { status: 'visible', value };
    } catch (error) {
      return error instanceof StorageError && error.status === 404
        ? { status: 'confirmed_missing' }
        : { status: 'read_error' };
    }
  }

  private async raw(id: string): Promise<Source<RawRecord>> {
    const result = await this.source(() => this.raws.get(id));
    if (result.status === 'visible') {
      try {
        assertRawNotMeeting(result.value);
      } catch {
        return { status: 'restricted_closed' };
      }
    }
    return result;
  }

  private async work(
    id: string,
    history: string[],
    raw: (id: string) => Promise<Source<RawRecord>>,
  ): Promise<Source<WorkItem>> {
    const result = await this.source(() => this.workItems.getStored(id));
    const current = result.status === 'visible' ? workItemAllRawIds(result.value) : [];
    const sources = new Map(
      await Promise.all(unique([...current, ...history]).map(async (rawId) => [rawId, await raw(rawId)] as const)),
    );
    const statuses = [...sources.values()].map(({ status }) => status);
    if (result.status === 'read_error' || statuses.includes('read_error')) return { status: 'read_error' };
    if (statuses.includes('restricted_closed') || current.some((rawId) => sources.get(rawId)?.status !== 'visible'))
      return { status: 'restricted_closed' };
    return result;
  }

  private async inspect(insight: StoredWorkInsight, filterLinks = true) {
    const reads = new Map<string, Promise<Source<RawRecord>>>();
    const raw = (id: string) => {
      let read = reads.get(id);
      if (!read) reads.set(id, (read = this.raw(id)));
      return read;
    };
    const [members, direct, historic] = await Promise.all([
      Promise.all(insight.workItemIds.map((id) => this.work(id, insight.memberRawHistory[id], raw))),
      Promise.all(insight.directRawIds.map(raw)),
      Promise.all(unique([...insight.directRawHistory, ...Object.values(insight.memberRawHistory).flat()]).map(raw)),
    ]);
    const states = [...members, ...direct, ...historic].map(({ status }) => status);
    const readError = states.includes('read_error');
    const restrictedClosed = readError || states.includes('restricted_closed');
    const workItems = members.flatMap((source) => (source.status === 'visible' ? [source.value] : []));
    const directRaws = direct.flatMap((source) => (source.status === 'visible' ? [source.value] : []));
    const rawIds = new Set<string>();
    for (const [id, read] of reads) if ((await read).status === 'visible') rawIds.add(id);
    const stats = computeInsightStats(workItems, directRaws, rawIds);
    const { indirectRawIds, uniqueRawCount, uniqueWorkItemCount } = stats;
    const visibleCount = workItems.length + directRaws.length;
    const blueprintLinks: WorkInsight['blueprintLinks'] = [];
    if (filterLinks) {
      for (const { blueprintId, painId, verificationWorkItemId, linkedAt } of insight.blueprintLinks ?? []) {
        const b = await this.visibility.blueprint(blueprintId);
        if (b.status !== 'visible') continue;
        if (verificationWorkItemId && (await this.visibility.work(verificationWorkItemId)).status !== 'visible')
          continue;
        blueprintLinks.push({ blueprintId, painId, verificationWorkItemId, linkedAt, title: b.value.title });
      }
    }
    const { id, revision, createdAt, updatedAt } = insight;
    const view: WorkInsight = {
      id,
      revision,
      createdAt,
      updatedAt,
      blueprintLinks,
      restrictedClosed,
      indirectRawIds,
      uniqueRawCount,
      uniqueWorkItemCount,
      removedMemberCount: insight.workItemIds.length + insight.directRawIds.length - visibleCount,
      workItemIds: workItems.map((item) => item.id),
      directRawIds: stats.directRawIds,
      ...(restrictedClosed
        ? { title: '来源受限的主题（待清理）', titleRedacted: true, noteRedacted: true }
        : { title: insight.title, note: insight.note }),
    };
    return { view, readError, visibleCount, workItems, stats };
  }

  private async view(insight: StoredWorkInsight) {
    const { view, visibleCount } = await this.inspect(insight);
    if (!visibleCount) throw view.restrictedClosed ? restricted() : notFound();
    return view;
  }

  private async clean(insight: StoredWorkInsight) {
    const result = await this.inspect(insight, false);
    if (result.view.restrictedClosed) throw containsRestricted();
    return result;
  }

  private async selection({ workItemIds, directRawIds }: InsightMembers) {
    const [work, direct] = await Promise.all([
      Promise.all(workItemIds.map((id) => this.work(id, [], (rawId) => this.raw(rawId)))),
      Promise.all(directRawIds.map((id) => this.raw(id))),
    ]);
    const values = <T>(sources: Source<T>[]): T[] =>
      sources.map((source) => {
        if (source.status === 'confirmed_missing') throw new StorageError('SOURCE_MISSING', '所选来源已不存在。', 404);
        if (source.status !== 'visible') throw restricted();
        return source.value;
      });
    return { work: values(work), direct: values(direct) };
  }

  private async refresh(insight: StoredWorkInsight, work?: WorkItem[]) {
    const items = work ?? (await this.selection(insight)).work;
    const memberRawHistory = { ...insight.memberRawHistory };
    for (const item of items)
      memberRawHistory[item.id] = unique([...(memberRawHistory[item.id] ?? []), ...workItemAllRawIds(item)]);
    return {
      ...insight,
      memberRawHistory,
      directRawHistory: unique([...insight.directRawHistory, ...insight.directRawIds]),
    };
  }

  private async catalog() {
    const scan = await scanJsonRecords(
      this.directory,
      (value, file): value is StoredWorkInsight => validStoredInsight(value, path.basename(file, '.json')),
      this.root,
    );
    const insights: WorkInsight[] = [];
    const targets: HiddenTarget[] = [];
    let readErrorCount = scan.issues.length;
    for (const { value } of scan.records) {
      const { view, readError, visibleCount } = await this.inspect(value);
      if (visibleCount) insights.push(view);
      if (readError) readErrorCount++;
      else if (!visibleCount) targets.push({ id: value.id, expectedRevision: value.revision });
    }
    targets.sort((a, b) => a.id.localeCompare(b.id));
    insights.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
    return { insights, targets, readErrorCount };
  }

  list(): Promise<InsightList> {
    return this.run(async () => {
      const { insights, targets, readErrorCount } = await this.catalog();
      return { insights, hiddenCount: targets.length, hiddenBatchToken: jsonSha(targets), readErrorCount };
    });
  }

  get(id: string) {
    return this.run(async () => this.view(await this.current(id)));
  }

  sources(): Promise<InsightSources> {
    return this.run(async () => {
      const workItems: InsightSources['workItems'] = [];
      const raws: InsightSources['raws'] = [];
      const blueprints: InsightSources['blueprints'] = [];
      const workScan = await this.workItems.scanForReminders();
      for (const { id } of workScan.items.sort(
        (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
      )) {
        const result = await this.work(id, [], (rawId) => this.raw(rawId));
        if (result.status === 'visible') workItems.push(workSource(result.value));
      }
      for (const id of await this.raws.scanIds()) {
        const result = await this.raw(id);
        if (result.status === 'visible') raws.push({ id, title: result.value.title });
      }
      for (const id of await this.blueprints.searchIds()) {
        const result = await this.visibility.blueprint(id);
        if (result.status === 'visible') {
          const { title, status, revision } = result.value;
          blueprints.push({ id, title, status, revision });
        }
      }
      blueprints.sort(
        (a, b) => Number(a.status === 'archived') - Number(b.status === 'archived') || a.title.localeCompare(b.title),
      );
      return { workItems, raws, blueprints };
    });
  }

  feedback(id: string): Promise<InsightFeedback> {
    return this.run(async () => {
      const result = await this.visibility.work(id);
      if (result.status === 'missing') throw new StorageError('WORK_ITEM_NOT_FOUND', '没有找到该事项。', 404);
      if (result.status !== 'visible') throw restricted();
      const {
        id: itemId,
        kind,
        title,
        status,
        customer,
        updatedAt,
        history,
        feedback,
        analysis,
        rawIds,
      } = result.value;
      const raws: InsightFeedback['raws'] = [];
      for (const rawId of rawIds) {
        const raw = await this.raw(rawId);
        if (raw.status !== 'visible') throw restricted();
        raws.push({ id: rawId, title: raw.value.title });
      }
      return { id: itemId, kind, title, status, customer, updatedAt, history, feedback, analysis, raws };
    });
  }

  suggest(members: InsightMembers) {
    return this.run(async () => {
      const { work, direct } = await this.selection(members);
      const raws = new Map(direct.map((raw) => [raw.id, raw]));
      for (const id of unique(work.flatMap((item) => item.rawIds))) {
        const result = await this.raw(id);
        if (result.status !== 'visible') throw restricted();
        raws.set(id, result.value);
      }
      return suggestInsightClusters(work, direct, raws);
    });
  }

  create(input: InsightInput) {
    return this.run(async () => {
      const now = new Date().toISOString();
      const value = await this.refresh({
        title: input.title,
        note: input.note,
        workItemIds: input.workItemIds,
        directRawIds: input.directRawIds,
        id: randomUUID(),
        revision: 1,
        createdAt: now,
        updatedAt: now,
        memberRawHistory: {},
        directRawHistory: [],
      });
      await this.save(value);
      return this.view(value);
    });
  }

  update(id: string, revision: number, input: InsightInput) {
    return this.run(async () => {
      const old = await this.current(id, revision);
      await this.clean(old);
      const next = await this.refresh({
        ...old,
        title: input.title,
        note: input.note,
        workItemIds: input.workItemIds,
        directRawIds: input.directRawIds,
        revision: revision + 1,
        updatedAt: new Date().toISOString(),
      });
      await this.save(next);
      return this.view(next);
    });
  }

  delete(id: string, revision: number) {
    return this.run(async () => {
      await this.current(id, revision);
      await rm(this.file(id));
      return { deleted: true };
    });
  }

  pruneUnavailable(id: string, revision: number, title?: string) {
    return this.run(async () => {
      const old = await this.current(id, revision);
      const { view, workItems, visibleCount } = await this.inspect(old);
      if (!visibleCount) throw new StorageError('INSIGHT_EMPTY_AFTER_PRUNE', '清理后没有可保留的来源。', 409);
      if (view.restrictedClosed && (!title || title.trim() === old.title || title === view.title))
        invalid('请填写一个全新的主题标题。');
      const next = await this.refresh(
        {
          ...old,
          revision: revision + 1,
          updatedAt: new Date().toISOString(),
          title: view.restrictedClosed ? title! : old.title,
          note: view.restrictedClosed ? undefined : old.note,
          workItemIds: view.workItemIds,
          directRawIds: view.directRawIds,
          memberRawHistory: {},
          directRawHistory: [],
          blueprintLinks: view.blueprintLinks.map(({ blueprintId, painId, verificationWorkItemId, linkedAt }) => ({
            blueprintId,
            painId,
            verificationWorkItemId,
            linkedAt,
          })),
        },
        workItems,
      );
      await this.save(next);
      return this.view(next);
    });
  }

  private async replay(kind: InsightOperation['kind'], operationId: string, payload: unknown) {
    const requestDigest = jsonSha([kind, payload]);
    const existing = await this.readTerminal(operationId);
    if (existing && (existing.requestDigest !== requestDigest || !['applied', 'aborted'].includes(existing.stage)))
      throw opConflict();
    return { requestDigest, applied: existing?.stage === 'applied' ? existing : undefined };
  }

  private readTerminal(operationId: string) {
    return readJsonRecord(
      this.root,
      this.opFile(operationId),
      (value): value is InsightOperation => validInsightOperation(value, operationId) && !isPending(value.stage),
    );
  }

  private async mark(op: InsightOperation, stage: InsightOperation['stage']) {
    const pending = this.pendingFile(op.operationId);
    if (isPending(stage)) {
      await writeJsonAtomic(pending, { ...op, stage });
    } else {
      // A crash after the receipt is written leaves a harmless pending file.
      await writeJsonAtomic(this.opFile(op.operationId), { ...op, stage });
      await rm(pending, { force: true });
    }
  }

  private async reconcile() {
    const { records, issues, partial } = await scanJsonRecords(
      path.join(this.directory, '.ops', 'pending'),
      (value, file): value is InsightOperation =>
        validInsightOperation(value, path.basename(file, '.json')) && isPending(value.stage),
      this.root,
    );
    if (partial || issues.length)
      throw new StorageError('INSIGHT_OPERATIONS_UNAVAILABLE', '主题操作日志不可读取。', 500);
    for (const { value, file } of records) {
      if (await this.readTerminal(value.operationId)) await rm(file, { force: true });
      else await this.finish(value);
    }
  }

  private splitOriginal(
    old: StoredWorkInsight,
    created: StoredWorkInsight,
    op: Extract<InsightOperation, { kind: 'split' }>,
  ) {
    return {
      ...old,
      revision: old.revision + 1,
      updatedAt: op.updatedAt,
      workItemIds: op.keepWorkItemIds,
      directRawIds: op.keepRawIds,
      memberRawHistory: created.memberRawHistory,
      directRawHistory: created.directRawHistory,
    };
  }

  private linkedInsight(
    old: StoredWorkInsight,
    op: Extract<InsightOperation, { kind: 'link-blueprint' | 'start-verification' }>,
  ) {
    return {
      ...old,
      revision: old.revision + 1,
      updatedAt: op.updatedAt,
      memberRawHistory: op.memberRawHistory,
      directRawHistory: op.directRawHistory,
      blueprintLinks: appendLinks([...(old.blueprintLinks ?? []), op.link]),
    };
  }

  private verificationItem(
    id: string,
    question: string,
    at: string,
    rawIds: string[],
    guardRawIds: string[],
  ): WorkItem {
    return {
      id,
      revision: 1,
      createdAt: at,
      updatedAt: at,
      title: ('验证待验证痛点：' + question).slice(0, 200),
      status: 'triage',
      rawIds,
      guardRawIds,
      history: [],
      screenshots: [],
      kind: 'product_analysis',
      analysis: { goal: '待验证痛点：' + question },
    };
  }

  private async removeTargets(op: Extract<InsightOperation, { kind: 'merge' | 'prune-hidden' }>) {
    const targets =
      op.kind === 'merge'
        ? Object.entries(op.sourceBeforeRevisions).map(([id, expectedRevision]) => ({ id, expectedRevision }))
        : op.targets;
    for (const { id, expectedRevision } of targets) {
      const value = await this.read(id);
      if (!value) continue;
      if (value.revision !== expectedRevision) return false;
      if (op.kind === 'prune-hidden') {
        const { visibleCount, readError } = await this.inspect(value, false);
        if (visibleCount || readError) return false;
      }
      await rm(this.file(id));
    }
    return true;
  }

  private async finish(op: InsightOperation): Promise<InsightOperation['stage']> {
    let result: InsightOperation['stage'] = 'conflict';
    if (op.kind === 'prune-hidden') {
      if (await this.removeTargets(op)) result = 'applied';
    } else if (op.kind === 'merge') {
      if ((await diskSha(this.file(op.targetId))) === op.expectedTargetSha256) {
        if (await this.removeTargets(op)) result = 'applied';
      } else if (op.stage === 'prepared' && (await this.read(op.targetId))?.revision === op.targetBeforeRevision) {
        result = 'aborted';
      }
    } else if (op.kind === 'split') {
      const primary = await diskSha(this.file(op.newInsightId));
      if (!primary && op.stage === 'prepared') result = 'aborted';
      else if (primary === op.expectedNewSha256) {
        const after = await diskSha(this.file(op.originalId));
        if (after === op.expectedOriginalSha256) result = 'applied';
        else {
          const old = await this.read(op.originalId);
          const created = await this.read(op.newInsightId);
          if (old?.revision === op.originalBeforeRevision && created) {
            const next = this.splitOriginal(old, created, op);
            if (jsonSha(next) === op.expectedOriginalSha256) {
              await this.save(next);
              result = 'applied';
            }
          }
        }
      }
    } else {
      const { blueprintId, painId, verificationWorkItemId } = op.link;
      const blueprintFile = path.join(this.root, 'product-blueprints', blueprintId + '.json');
      const exactPrimary = (await diskSha(blueprintFile)) === op.expectedBlueprintSha256;
      const blueprint = op.kind === 'start-verification' ? await readJsonFile<Blueprint>(blueprintFile) : undefined;
      const pain = blueprint?.pains.find((entry) => entry.id === painId);
      const verification = blueprint?.verifications?.find(
        (entry) =>
          entry.source.kind === 'pain' && entry.source.id === painId && entry.workItemId === verificationWorkItemId,
      );
      if (!exactPrimary && !(pain && verification)) {
        if (op.kind === 'start-verification') await rm(this.stagingFile(op.operationId), { force: true });
        if (op.stage === 'prepared') result = 'aborted';
      } else if (
        op.kind !== 'start-verification' ||
        (await this.publishVerification(op, verificationWorkItemId!, pain))
      ) {
        const current = await diskSha(this.file(op.insightId));
        if (current === op.expectedInsightSha256) result = 'applied';
        else {
          const old = await this.read(op.insightId);
          if (old?.revision === op.insightBeforeRevision) {
            const next = this.linkedInsight(old, op);
            if (
              jsonSha(next) === op.expectedInsightSha256 &&
              !(await this.inspect(next, false)).view.restrictedClosed
            ) {
              await this.save(next);
              result = 'applied';
            }
          }
        }
      }
    }
    await this.mark(op, result);
    return result;
  }

  private async publishVerification(
    op: Extract<InsightOperation, { kind: 'link-blueprint' | 'start-verification' }>,
    id: string,
    pain: Blueprint['pains'][number] | undefined,
  ) {
    const file = path.join(this.root, 'work-items', id + '.json');
    const current = await diskSha(file);
    if (current !== op.expectedWorkItemSha256) {
      if (current) return false;
      const staging = this.stagingFile(op.operationId);
      const stagedHash = await diskSha(staging);
      if (stagedHash && stagedHash !== op.expectedWorkItemSha256) return false;
      const value = stagedHash
        ? await readJsonFile<WorkItem>(staging)
        : pain && this.verificationItem(id, pain.text, op.updatedAt, op.businessRawIds, pain.sourceRawIds ?? []);
      if (!value || jsonSha(value) !== op.expectedWorkItemSha256 || !validStoredItem(value, id)) return false;
      await writeJsonAtomic(file, value);
    }
    await rm(this.stagingFile(op.operationId), { force: true });
    return true;
  }

  private async commit(op: InsightOperation, primary?: () => Promise<void>, staged?: WorkItem) {
    if (Buffer.byteLength(jsonBytes(op)) > JSON_SCAN_BUDGET.fileBytes)
      throw new StorageError('INSIGHT_OPERATION_TOO_LARGE', '操作记录超过 2 MiB。', 413);
    // Only a fresh operation or a retry of an aborted operation can reach commit.
    await rm(this.opFile(op.operationId), { force: true });
    await this.mark(op, 'prepared');
    if (staged) await writeJsonAtomic(this.stagingFile(op.operationId), staged);
    if (primary) await primary();
    await this.mark(op, 'committed_primary');
    if ((await this.finish({ ...op, stage: 'committed_primary' })) !== 'applied') throw opConflict();
  }

  merge(input: InsightMerge) {
    return this.run(async () => {
      const { operationId, targetId, sourceIds, baseRevisions, title, note } = input;
      const { applied, requestDigest } = await this.replay('merge', operationId, input);
      if (applied) return this.view(await this.current(targetId));
      const ids = [targetId, ...sourceIds];
      const records = await Promise.all(ids.map((id) => this.current(id, baseRevisions[id])));
      const verified = await Promise.all(records.map((record) => this.clean(record)));
      const updatedAt = new Date().toISOString();
      const memberRawHistory: StoredWorkInsight['memberRawHistory'] = {};
      for (const record of records)
        for (const [id, rawIds] of Object.entries(record.memberRawHistory))
          memberRawHistory[id] = unique([...(memberRawHistory[id] ?? []), ...rawIds]);
      const value = await this.refresh({
        ...records[0],
        revision: records[0].revision + 1,
        updatedAt,
        title,
        note,
        memberRawHistory,
        workItemIds: unique(verified.flatMap(({ view }) => view.workItemIds)),
        directRawIds: unique(verified.flatMap(({ view }) => view.directRawIds)),
        directRawHistory: unique(records.flatMap((record) => record.directRawHistory)),
        blueprintLinks: appendLinks(records.flatMap((record) => record.blueprintLinks ?? [])),
      });
      this.validate(value);
      await this.commit(
        {
          kind: 'merge',
          operationId,
          requestDigest,
          stage: 'prepared',
          updatedAt,
          targetId,
          targetBeforeRevision: baseRevisions[targetId],
          expectedTargetSha256: jsonSha(value),
          sourceBeforeRevisions: Object.fromEntries(sourceIds.map((id) => [id, baseRevisions[id]])),
        },
        () => this.save(value),
      );
      return this.view(value);
    });
  }

  split(id: string, input: InsightSplit) {
    return this.run(async () => {
      const { operationId, baseRevision, newTitle, newNote, moveWorkItemIds, moveRawIds } = input;
      const { applied, requestDigest } = await this.replay('split', operationId, [id, input]);
      if (applied?.kind === 'split')
        return {
          original: await this.view(await this.current(id)),
          created: await this.view(await this.current(applied.newInsightId)),
        };
      const old = await this.current(id, baseRevision);
      const { view } = await this.clean(old);
      const moved = moveWorkItemIds.length + moveRawIds.length;
      if (
        !moved ||
        moved >= view.workItemIds.length + view.directRawIds.length ||
        moveWorkItemIds.some((member) => !view.workItemIds.includes(member)) ||
        moveRawIds.some((raw) => !view.directRawIds.includes(raw))
      )
        invalid('请选择要移入新主题的部分直接来源。');
      const updatedAt = new Date().toISOString();
      const history = await this.refresh({ ...old, workItemIds: view.workItemIds, directRawIds: view.directRawIds });
      const created: StoredWorkInsight = {
        id: randomUUID(),
        revision: 1,
        createdAt: updatedAt,
        updatedAt,
        title: newTitle,
        note: newNote,
        workItemIds: moveWorkItemIds,
        directRawIds: moveRawIds,
        memberRawHistory: history.memberRawHistory,
        directRawHistory: history.directRawHistory,
        blueprintLinks: [],
      };
      const op: Extract<InsightOperation, { kind: 'split' }> = {
        kind: 'split',
        operationId,
        requestDigest,
        stage: 'prepared',
        updatedAt,
        originalId: id,
        newInsightId: created.id,
        originalBeforeRevision: old.revision,
        expectedNewSha256: jsonSha(created),
        expectedOriginalSha256: '',
        keepWorkItemIds: view.workItemIds.filter((member) => !moveWorkItemIds.includes(member)),
        keepRawIds: view.directRawIds.filter((raw) => !moveRawIds.includes(raw)),
      };
      const original = this.splitOriginal(old, created, op);
      this.validate(original);
      this.validate(created);
      op.expectedOriginalSha256 = jsonSha(original);
      await this.commit(op, () => this.save(created));
      return { original: await this.view(original), created: await this.view(created) };
    });
  }

  pruneHidden(input: InsightPruneHidden) {
    return this.run(async () => {
      const { operationId, hiddenBatchToken, expectedCount } = input;
      const { applied, requestDigest } = await this.replay('prune-hidden', operationId, input);
      if (applied?.kind === 'prune-hidden') return { deletedCount: applied.targets.length };
      const { targets } = await this.catalog();
      if (targets.length !== expectedCount || jsonSha(targets) !== hiddenBatchToken)
        throw new StorageError('HIDDEN_SET_CHANGED', '已隐藏主题发生变化，请刷新后重试。', 409);
      await this.commit({
        kind: 'prune-hidden',
        operationId,
        requestDigest,
        stage: 'prepared',
        updatedAt: new Date().toISOString(),
        targets,
        hiddenBatchToken,
      });
      return { deletedCount: targets.length };
    });
  }

  private async linkResult(link: InsightBlueprintLink): Promise<InsightLinkResult> {
    const result = await this.visibility.blueprint(link.blueprintId);
    if (result.status !== 'visible') throw restricted();
    const { id, revision, title } = result.value;
    if (link.verificationWorkItemId && (await this.visibility.work(link.verificationWorkItemId)).status !== 'visible')
      throw restricted();
    return {
      blueprint: { id, revision, title },
      painId: link.painId,
      verificationWorkItemId: link.verificationWorkItemId,
    };
  }

  linkBlueprint(id: string, input: InsightLink) {
    return this.link(id, input);
  }

  startVerification(id: string, input: InsightStartVerification) {
    return this.link(id, input, input);
  }

  private link(id: string, input: InsightLink, request?: InsightStartVerification) {
    return this.run(async () => {
      const kind = request ? 'start-verification' : 'link-blueprint';
      const { operationId, insightBaseRevision, blueprintId, blueprintBaseRevision } = input;
      const { applied, requestDigest } = await this.replay(kind, operationId, [id, input]);
      if (applied?.kind === kind) return this.linkResult(applied.link);
      const old = await this.current(id, insightBaseRevision);
      const { stats, view, visibleCount, workItems } = await this.clean(old);
      if (!visibleCount) throw notFound();
      const target = await this.visibility.blueprint(blueprintId);
      if (target.status === 'missing') throw new StorageError('PRODUCT_BLUEPRINT_NOT_FOUND', '没有找到该构想。', 404);
      if (target.status !== 'visible') throw restricted();
      const updatedAt = new Date().toISOString();
      const link: InsightBlueprintLink = { blueprintId, linkedAt: updatedAt };
      const businessRawIds = stats.uniqueRawIds;
      const { memberRawHistory, directRawHistory } = await this.refresh(old, workItems);
      const guardRawIds = unique([...businessRawIds, ...Object.values(memberRawHistory).flat(), ...directRawHistory]);
      for (const rawId of guardRawIds) if ((await this.raw(rawId)).status !== 'visible') throw restricted();

      let staged: WorkItem | undefined;
      let verification:
        { pain: Blueprint['pains'][number]; entry: NonNullable<Blueprint['verifications']>[number] } | undefined;
      if (request) {
        const painId = randomUUID();
        const workItemId = randomUUID();
        link.painId = painId;
        link.verificationWorkItemId = workItemId;
        verification = {
          pain: {
            id: painId,
            text: request.questionText,
            severity: request.severity,
            kind: 'question',
            sourceRawIds: guardRawIds,
          },
          entry: { source: { kind: 'pain', id: painId }, workItemId, sourceRawIds: guardRawIds },
        };
        staged = this.verificationItem(workItemId, request.questionText, updatedAt, businessRawIds, guardRawIds);
        if (!validStoredItem(staged, workItemId) || Buffer.byteLength(jsonBytes(staged)) > JSON_SCAN_BUDGET.fileBytes)
          invalid('验证事项的数据结构或容量无效。');
      }
      const prepared = await this.blueprints.prepareInsightLink(
        blueprintId,
        blueprintBaseRevision,
        updatedAt,
        businessRawIds,
        view.workItemIds,
        verification,
      );
      const op: Extract<InsightOperation, { kind: 'link-blueprint' | 'start-verification' }> = {
        kind,
        operationId,
        requestDigest,
        stage: 'prepared',
        updatedAt,
        insightId: id,
        insightBeforeRevision: old.revision,
        link,
        businessRawIds,
        memberRawHistory,
        directRawHistory,
        expectedBlueprintSha256: jsonSha(prepared.blueprint),
        expectedInsightSha256: '',
        expectedWorkItemSha256: staged && jsonSha(staged),
      };
      const next = this.linkedInsight(old, op);
      this.validate(next);
      op.expectedInsightSha256 = jsonSha(next);
      await this.commit(
        op,
        async () => {
          if ((await this.visibility.blueprint(blueprintId)).status !== 'visible') throw restricted();
          for (const itemId of view.workItemIds)
            if ((await this.visibility.work(itemId)).status !== 'visible') throw restricted();
          for (const rawId of guardRawIds) if ((await this.raw(rawId)).status !== 'visible') throw restricted();
          await prepared.commit();
        },
        staged,
      );
      return this.linkResult(link);
    });
  }
}
