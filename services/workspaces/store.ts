import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { assertFormalWriteAllowed } from '../automation/context.ts';
import { formatFeishuCopy } from '../feishu-copy.ts';
import { scanJsonRecords, SerialQueue, StorageError } from '../storage/files.ts';
import {
  draftBasisMessages,
  isWorkspaceRecord,
  readWorkspace,
  validWorkspaceLineage,
  workspaceDirectory,
  writeWorkspace,
  type Receipt,
  type WorkspaceRecord,
} from './record.ts';
import { buildModelRecap, buildRecap, recapTurns } from './recap.ts';
import {
  emptyQuestionText,
  type Ask,
  type RecapBasis,
  type SpaceContext,
  type SpaceLineage,
  type SpaceMessage,
  type SpaceRef,
  type SpaceSource,
  type SpaceSummary,
  type SpaceView,
} from './types.ts';
import {
  askInput,
  commandInput,
  createInput,
  exportInput,
  invalid,
  previewInput,
  refKey,
  spaceLimits,
  spaceUuid,
  titleText,
} from './validation.ts';

const fallbackTitle = '工作空间';
const protectedTitle = '参考来源受保护';
type Assistant = Extract<SpaceMessage, { role: 'assistant' }>;
type UserMessage = Extract<SpaceMessage, { role: 'user' }>;
type SourceCheck = { sources: Map<string, SpaceSource>; blocked: boolean; failure?: StorageError };

function conflict(message: string): never {
  throw new StorageError('SPACE_CONFLICT', message, 409);
}

function forbidden(): never {
  throw new StorageError('SPACE_SOURCE_FORBIDDEN', '部分参考来源已失效或受限，当前空间内容已保护。', 403);
}

function assertAccessible(checked: SourceCheck): void {
  if (checked.failure) throw checked.failure;
  if (checked.blocked) forbidden();
}

function assertActive(signal: AbortSignal): void {
  if (signal.aborted) throw new StorageError('SPACE_MODEL_CANCELLED', '已取消本次发送，工作草稿已保留。', 409);
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function receipt(record: WorkspaceRecord, id: string, checksum: string): Receipt | undefined {
  const existing = record.operations.find((item) => item.id === id);
  if (existing && existing.digest !== checksum) conflict('此操作 ID 已用于其他请求。');
  return existing;
}

function checkRevision(record: WorkspaceRecord, revision: string): void {
  if (record.revision !== revision) conflict('工作空间已更新。请查看最新版本并保留本地输入。');
}

function unavailable(ref: SpaceRef): SpaceSource {
  return { ref, title: '', excerpt: '', sendable: false, unavailable: true, reason: '来源失效或受限' };
}

function userMessage(text: string, localMode?: UserMessage['localMode']): UserMessage {
  return { id: randomUUID(), at: new Date().toISOString(), role: 'user', text, ...(localMode ? { localMode } : {}) };
}

function callCount(record: WorkspaceRecord): number {
  return record.operations.filter((item) => item.kind === 'ask' && item.state !== 'rejected').length;
}

function adoptedRefs(record: WorkspaceRecord): SpaceRef[] {
  return draftBasisMessages(record).flatMap((message) => message.refs);
}

function linkedRefs(record: WorkspaceRecord): Map<string, SpaceRef> {
  const used = record.messages.flatMap((message) => (message.role === 'assistant' ? message.refs : []));
  return new Map([...record.refs, ...used].map((ref) => [refKey(ref), ref]));
}

function summary(record: WorkspaceRecord, checked: SourceCheck): SpaceSummary {
  const { id, updatedAt, title, entry } = record;
  if (checked.blocked) return { id, updatedAt, title: protectedTitle, blocked: true };
  const fromSource = entry ? checked.sources.get(refKey(entry))?.title : undefined;
  return { id, updatedAt, title: title || (fromSource && titleText(fromSource)) || fallbackTitle };
}

function project(record: WorkspaceRecord, checked: SourceCheck): SpaceView {
  const attached = new Set(record.refs.map(refKey));
  const { revision, messages, draft, limit } = record;
  return {
    ...summary(record, checked),
    revision,
    messages: checked.blocked
      ? []
      : messages.map((message) => {
          if (message.role === 'user' || !message.lineage) return message;
          const visible = { ...message };
          delete visible.lineage;
          return visible;
        }),
    sources: [...checked.sources.values()].filter((source) => attached.has(refKey(source.ref)) || source.unavailable),
    draft: checked.blocked ? { body: '', questions: '', cursor: 0, revision: draft.revision } : draft,
    limit,
    calls: callCount(record),
    ...(!checked.blocked && record.recappedTurnIds ? { recappedTurnIds: record.recappedTurnIds } : {}),
  };
}

function selectRecap(view: SpaceView, selectedIds: string[], messageId?: string) {
  const ids = new Set(selectedIds);
  const turns = recapTurns(view).filter(({ id }) => ids.has(id));
  if (turns.length !== ids.size) conflict('所选讨论已整理或不再可用，请重新查看整理范围。');
  const turnIds = turns.map(({ id }) => id);
  const replyIds = new Set(turns.flatMap(({ replyId }) => (replyId ? [replyId] : [])));
  const answers = view.messages.filter(
    (message): message is Assistant => message.role === 'assistant' && replyIds.has(message.id),
  );
  const texts = turns.map(({ text }) => text);
  const result = messageId
    ? view.messages.find((message): message is Assistant => message.role === 'assistant' && message.id === messageId)
    : undefined;
  if (
    messageId &&
    (!result?.recapIds || result.adopted || JSON.stringify(result.recapIds) !== JSON.stringify(turnIds))
  ) {
    conflict('模型提炼结果与当前所选讨论不一致，请重新查看预览。');
  }
  const recap = result ? buildModelRecap(view, result.id) : buildRecap(view, turnIds);
  const basis: RecapBasis = { material: recap.material, answers: result ? [...answers, result] : answers, texts };
  return { recap, basis, answers, result, turnIds };
}

function assertSendable(record: WorkspaceRecord, checked: SourceCheck, ask: Ask): SpaceSource[] {
  assertAccessible(checked);
  const attached = new Set(record.refs.map(refKey));
  return ask.refs.map((ref) => {
    const key = refKey(ref);
    const source = checked.sources.get(key);
    if (!attached.has(key) || !source?.sendable) {
      throw new StorageError('SPACE_SOURCE_FORBIDDEN', '本轮只能发送已关联且获准外送的参考来源。', 403);
    }
    return source;
  });
}

function safeContextError(error: unknown): StorageError {
  if (error instanceof StorageError && /^SPACE_[A-Z_]+$/u.test(error.code)) {
    return new StorageError(error.code, error.message, error.status);
  }
  return new StorageError('SPACE_MODEL_FAILED', '模型暂未完成本次请求，仍可手动编辑和导出。', 502);
}

export class WorkspaceStore {
  private readonly queue = new SerialQueue();

  constructor(
    private readonly root: string,
    private readonly context: SpaceContext,
    private readonly collaborationCalls?: (id: string) => Promise<number>,
  ) {}

  private async scan() {
    return scanJsonRecords<WorkspaceRecord>(
      path.join(this.root, workspaceDirectory),
      (value, file): value is WorkspaceRecord => isWorkspaceRecord(value, path.basename(file, '.json')),
      this.root,
    );
  }

  private async require(id: string): Promise<WorkspaceRecord> {
    const record = await readWorkspace(this.root, id);
    if (!record) throw new StorageError('SPACE_NOT_FOUND', '工作空间不存在。', 404);
    return record;
  }

  private async check(record: WorkspaceRecord): Promise<SourceCheck> {
    const refs = linkedRefs(record);
    const guards: SpaceLineage[] = [];
    const derived = new Set<string>();
    for (const message of record.messages) {
      if (message.role !== 'assistant') continue;
      // A historical answer without verified lineage cannot be reconstructed from the current source.
      if (!message.lineage) {
        return {
          blocked: true,
          sources: new Map([...refs].map(([key, ref]) => [key, unavailable(ref)])),
        };
      }
      guards.push(message.lineage);
      for (const ref of message.refs) derived.add(refKey(ref));
    }
    if (!refs.size && !guards.length) return { sources: new Map(), blocked: false };
    let failure: StorageError | undefined;
    let blocked = false;
    // Resolve detached lineage and customer-only turns too.
    const resolved = await this.context.resolve([...refs.values()], guards).catch((error: unknown): SpaceSource[] => {
      blocked = true;
      if (error instanceof StorageError && error.status === 403) failure = safeContextError(error);
      return [];
    });
    const indexed = new Map(resolved.map((source) => [refKey(source.ref), source]));
    const sources = new Map<string, SpaceSource>();
    for (const [key, ref] of refs) {
      const source = indexed.get(key);
      if (!source || source.unavailable || (derived.has(key) && !source.sendable)) {
        blocked = true;
        sources.set(key, unavailable(ref));
      } else {
        sources.set(key, { ...source, ref });
      }
    }
    return { sources, blocked, failure };
  }

  private async view(record: WorkspaceRecord): Promise<SpaceView> {
    const view = project(record, await this.check(record));
    view.calls += (await this.collaborationCalls?.(record.id).catch(() => 0)) ?? 0;
    return view;
  }

  async withCallBudget<T>(id: string, reserve: (state: Pick<SpaceView, 'revision' | 'calls' | 'limit'>) => Promise<T>) {
    return this.queue.run(async () => {
      const record = await this.require(spaceUuid(id));
      return reserve({
        revision: record.revision,
        calls: callCount(record) + ((await this.collaborationCalls?.(record.id)) ?? 0),
        limit: record.limit,
      });
    });
  }

  private async save(record: WorkspaceRecord): Promise<void> {
    record.revision = randomUUID();
    record.updatedAt = new Date().toISOString();
    await writeWorkspace(this.root, record);
  }

  async list(): Promise<{ items: SpaceSummary[]; warnings: string[] }> {
    const { records, issues } = await this.scan();
    const items: SpaceSummary[] = [];
    for (const { value } of records) items.push(summary(value, await this.check(value)));
    items.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id));
    return { items, warnings: issues.length ? ['部分工作空间不可读或超出扫描范围，可在存储恢复中检查。'] : [] };
  }

  async get(id: string): Promise<SpaceView> {
    return this.view(await this.require(spaceUuid(id)));
  }

  async models() {
    return this.context.models().catch(() => ({ options: [], warning: '模型配置暂时不可读，仍可手动写作和导出。' }));
  }

  async create(value: unknown): Promise<SpaceView> {
    assertFormalWriteAllowed();
    const { operationId, idea, ref } = createInput(value);
    const checksum = digest(['create', idea, ref]);
    const operation: Receipt = { kind: 'create', id: operationId, digest: checksum };
    return this.queue.run(async () => {
      // The first creation uses the operation ID as its stable file name; an unreadable record at that name must survive.
      const direct = await readWorkspace(this.root, operationId);
      if (direct) {
        if (!receipt(direct, operationId, checksum)) conflict('此操作 ID 已用于其他请求。');
        return this.view(direct);
      }
      const { records } = await this.scan();
      for (const { value: existing } of records) {
        if (existing.operations.some((item) => item.kind === 'create' && item.id === operationId)) {
          receipt(existing, operationId, checksum);
          return this.view(existing);
        }
      }
      if (ref) {
        const key = refKey(ref);
        let sources: SpaceSource[];
        try {
          sources = await this.context.resolve([ref]);
        } catch (error) {
          if (error instanceof StorageError && error.status === 403) throw error;
          forbidden();
        }
        if (!sources.some((source) => refKey(source.ref) === key && !source.unavailable)) forbidden();
        const matches = records
          .map(({ value: existing }) => existing)
          .filter((existing) => existing.refs.some((item) => refKey(item) === key));
        matches.sort(
          (left, right) =>
            Number(right.entry !== undefined && refKey(right.entry) === key) -
              Number(left.entry !== undefined && refKey(left.entry) === key) ||
            right.updatedAt.localeCompare(left.updatedAt) ||
            left.id.localeCompare(right.id),
        );
        if (matches.length) {
          const existing = await this.require(matches[0].id);
          if (receipt(existing, operationId, checksum)) return this.view(existing);
          existing.operations.push(operation);
          // Reopening records the receipt without moving the editor's content version.
          await writeWorkspace(this.root, existing);
          return this.view(existing);
        }
      }
      const record: WorkspaceRecord = {
        schemaVersion: 1,
        id: operationId,
        revision: randomUUID(),
        updatedAt: new Date().toISOString(),
        ...(idea !== undefined ? { title: titleText(idea) } : { entry: ref }),
        refs: ref ? [ref] : [],
        messages: idea !== undefined ? [userMessage(idea)] : [],
        draft: { body: '', questions: '', cursor: 0, revision: randomUUID() },
        limit: null,
        operations: [operation],
      };
      await writeWorkspace(this.root, record);
      return this.view(record);
    });
  }

  async command(idInput: string, value: unknown): Promise<SpaceView> {
    assertFormalWriteAllowed();
    const id = spaceUuid(idInput);
    const { revision, operationId, command } = commandInput(value);
    const checksum = digest(['command', revision, command]);
    return this.queue.run(async () => {
      const record = await this.require(id);
      if (receipt(record, operationId, checksum)) return this.view(record);
      checkRevision(record, revision);
      const checked = command.type !== 'detach' ? await this.check(record) : undefined;
      if (checked) assertAccessible(checked);
      switch (command.type) {
        case 'save': {
          const { body, questions, cursor } = command.draft;
          const nextRevision =
            body !== record.draft.body || questions !== record.draft.questions ? randomUUID() : record.draft.revision;
          record.draft = { body, questions, cursor, revision: nextRevision };
          break;
        }
        case 'rename':
          record.title = command.title;
          break;
        case 'note':
          record.messages.push(userMessage(command.text, command.localMode));
          break;
        case 'limit':
          record.limit = command.limit;
          break;
        case 'attach': {
          const key = refKey(command.ref);
          if (!record.refs.some((ref) => refKey(ref) === key)) record.refs.push(command.ref);
          if (linkedRefs(record).size > spaceLimits.refs) conflict('此空间已达到参考来源上限。');
          assertAccessible(await this.check(record));
          break;
        }
        case 'detach': {
          const key = refKey(command.ref);
          record.refs = record.refs.filter((ref) => refKey(ref) !== key);
          if (record.entry && refKey(record.entry) === key) delete record.entry;
          break;
        }
        case 'adopt': {
          const message = record.messages.find(
            (item): item is Assistant => item.role === 'assistant' && item.id === command.messageId,
          );
          if (!message || message.recapIds || !message.answer.suggestion.trim())
            invalid('请选择一条可采纳的草稿建议。');
          if (message.adopted) conflict('这条建议已采纳。');
          if (message.mode === 'review' && record.draft.revision !== message.draftRevision) {
            conflict('草稿已改变。这条评审针对旧稿，请核对最新草稿并重新评审。');
          }
          const { body, questions } = record.draft;
          const { selection, answer } = message;
          let nextBody: string;
          let cursor: number;
          if (selection) {
            if (
              record.draft.revision !== message.draftRevision ||
              body.slice(selection.start, selection.end) !== selection.original
            ) {
              conflict('草稿已改变。旧选段建议可对照，请重新选段改写。');
            }
            nextBody = body.slice(0, selection.start) + answer.suggestion + body.slice(selection.end);
            cursor = selection.start + answer.suggestion.length;
          } else {
            nextBody = body ? body + '\n\n' + answer.suggestion : answer.suggestion;
            cursor = nextBody.length;
          }
          if (nextBody.length > spaceLimits.body) conflict('采纳后的草稿会超过 60,000 字。');
          record.draft = { body: nextBody, questions, cursor, revision: randomUUID() };
          message.adopted = true;
          break;
        }
        case 'adoptRecap': {
          const view = { ...project(record, checked!), messages: record.messages };
          const { recap, basis, result, turnIds } = selectRecap(view, command.recapIds, command.messageId);
          if (!recap.body && !recap.questions) invalid(recap.warning || '所选讨论没有可追加的正文或待确认问题。');
          basis.texts.push(record.draft.body, record.draft.questions, recap.body, recap.questions);
          if (this.context.verifyRecap) await this.context.verifyRecap(view, basis);
          else if (basis.answers.some(({ refs }) => refs.length)) forbidden();
          const body = [record.draft.body, recap.body].filter(Boolean).join('\n\n');
          const questions = [record.draft.questions, recap.questions].filter(Boolean).join('\n\n');
          if (body.length > spaceLimits.body || questions.length > spaceLimits.questions) {
            conflict('整理后正文或待确认问题会超限，请缩小范围或先手动编辑草稿。');
          }
          record.draft = {
            body,
            questions,
            cursor: recap.body ? body.length : record.draft.cursor,
            revision: randomUUID(),
          };
          record.recappedTurnIds = [...(record.recappedTurnIds ?? []), ...turnIds];
          if (result) result.adopted = true;
          break;
        }
      }
      record.operations.push({ id: operationId, digest: checksum, kind: 'command' });
      await this.save(record);
      return this.view(record);
    });
  }

  private async prepare(record: WorkspaceRecord, ask: Ask, viewRevision = record.revision) {
    const checked = await this.check(record);
    assertAccessible(checked);
    const view = { ...project(record, checked), messages: record.messages, revision: viewRevision };
    let basis: RecapBasis | undefined;
    if (ask.recapIds) {
      const { recap, basis: selected, answers, turnIds } = selectRecap(view, ask.recapIds);
      if (!recap.material) invalid(recap.warning || '所选讨论没有可提炼的材料。');
      basis = selected;
      const refs = new Map(answers.flatMap((message) => message.refs.map((ref) => [refKey(ref), ref] as const)));
      ask = { ...ask, recapIds: turnIds, refs: [...refs.values()] };
    }
    const sources = assertSendable(record, checked, ask);
    const selection = ask.selection && {
      ...ask.selection,
      original: record.draft.body.slice(ask.selection.start, ask.selection.end),
    };
    if (selection) {
      if (selection.end > record.draft.body.length || !selection.original.trim()) invalid('草稿选区无效。');
      const selected = new Set(ask.refs.map(refKey));
      if (adoptedRefs(record).some((ref) => !selected.has(refKey(ref)))) {
        throw new StorageError(
          'SPACE_SOURCE_FORBIDDEN',
          '发送含已采纳内容的草稿选段时，请先关联并选择其获准外送的原参考来源。',
          403,
        );
      }
      const answers = draftBasisMessages(record, false);
      if (record.recappedTurnIds) {
        if (this.context.verifyRecap)
          await this.context.verifyRecap(view, { material: '', answers, texts: [selection.original] });
        else if (answers.some(({ refs }) => refs.length)) forbidden();
      }
    }
    const prepared = await this.context.prepare(view, ask, basis).catch((error: unknown) => {
      throw safeContextError(error);
    });
    return { ...prepared, sources, selection, effectiveAsk: ask, basis };
  }

  async preview(idInput: string, value: unknown) {
    const { revision, ask } = previewInput(value);
    const record = await this.require(spaceUuid(idInput));
    checkRevision(record, revision);
    return (await this.prepare(record, ask)).preview;
  }

  async ask(idInput: string, value: unknown, signal: AbortSignal): Promise<SpaceView> {
    assertFormalWriteAllowed();
    const id = spaceUuid(idInput);
    const { revision, ask, proof, operationId } = askInput(value);
    const checksum = digest(['ask', revision, ask, proof]);
    const reserved = await this.queue.run(async () => {
      const record = await this.require(id);
      const replay = receipt(record, operationId, checksum);
      if (replay?.kind === 'ask') {
        if (replay.state === 'complete') return { replay: await this.view(record) };
        if (replay.state === 'pending') conflict('本次确认已登记且尚无已保存的回复。可刷新核对结果。');
        conflict('本次确认已结束且未保存回复，请重新预览后发起新请求。');
      }
      assertActive(signal);
      checkRevision(record, revision);
      const calls = callCount(record) + ((await this.collaborationCalls?.(record.id)) ?? 0);
      if (record.limit !== null && calls >= record.limit) {
        throw new StorageError('SPACE_CALL_LIMIT', '已达到此工作空间的调用次数上限。', 409);
      }
      const { preview } = await this.prepare(record, ask);
      if (preview.proof !== proof) conflict('模型或发送内容已变化，请重新预览。');
      assertActive(signal);
      record.operations.push({ id: operationId, digest: checksum, kind: 'ask', state: 'pending' });
      await this.save(record);
      return { reservationRevision: record.revision, draftRevision: record.draft.revision };
    });
    if (reserved.replay) return reserved.replay;

    let attempted = false;
    try {
      const record = await this.require(id);
      checkRevision(record, reserved.reservationRevision);
      const prepared = await this.prepare(record, ask, revision);
      if (prepared.preview.proof !== proof) conflict('模型或发送内容已变化，请重新预览。');
      assertActive(signal);
      attempted = true;
      const beforeSend = ask.recapIds
        ? async () => {
            const latest = await this.require(id);
            if (latest.revision !== reserved.reservationRevision) {
              throw new StorageError('SPACE_PREVIEW_CHANGED', '讨论或草稿已有更新，请重新查看提炼范围。', 409);
            }
          }
        : undefined;
      const result = await prepared.run(signal, beforeSend).catch((error: unknown) => {
        if (
          error instanceof StorageError &&
          [
            'SPACE_PREVIEW_CHANGED',
            'SPACE_SOURCE_FORBIDDEN',
            'SPACE_SOURCE_CONFLICT',
            'SPACE_SOURCE_CHANGED',
            'SPACE_SOURCE_LIMIT',
            'SPACE_MODEL_CANCELLED_BEFORE_SEND',
          ].includes(error.code)
        )
          attempted = false;
        assertActive(signal);
        throw safeContextError(error);
      });
      const { answer, usage, lineage } = result;
      if (!validWorkspaceLineage(lineage, prepared.effectiveAsk.refs)) {
        throw new StorageError('SPACE_REPLY_LINEAGE_INVALID', '无法核对本次回复的范围和依据，未保存回复。', 502);
      }
      return await this.queue.run(async () => {
        const latest = await this.require(id);
        const operation = receipt(latest, operationId, checksum);
        if (operation?.kind !== 'ask' || operation.state !== 'pending') conflict('本次确认已失效。');
        if (ask.recapIds) checkRevision(latest, reserved.reservationRevision);
        const { selection, preview, sourceFingerprint } = prepared;
        if (ask.recapIds && !sourceFingerprint) conflict('无法核对本次提炼的输入，未保存答复。');
        const reply: Assistant = {
          id: randomUUID(),
          at: new Date().toISOString(),
          role: 'assistant',
          answer,
          model: preview.model,
          refs: prepared.effectiveAsk.refs,
          lineage,
          mode: ask.mode,
          draftRevision: reserved.draftRevision,
          ...(sourceFingerprint ? { sourceFingerprint } : {}),
          ...(prepared.effectiveAsk.recapIds ? { recapIds: prepared.effectiveAsk.recapIds } : {}),
          ...(ask.mode === 'rewrite' && selection ? { selection } : {}),
          ...(usage ? { usage } : {}),
        };
        latest.messages.push(userMessage(ask.text.trim() ? ask.text : emptyQuestionText), reply);
        const checked = await this.check(latest);
        const sources = assertSendable(latest, checked, prepared.effectiveAsk);
        if (digest(sources) !== digest(prepared.sources)) conflict('本轮参考来源已变化，未保存回复。');
        if (prepared.basis && this.context.verifyRecap) {
          await this.context.verifyRecap(
            { ...project(latest, checked), messages: latest.messages },
            {
              ...prepared.basis,
              answers: [...prepared.basis.answers, reply],
            },
          );
        }
        assertActive(signal);
        operation.state = 'complete';
        await this.save(latest);
        return this.view(latest);
      });
    } catch (error) {
      await this.queue.run(async () => {
        const latest = await this.require(id);
        const operation = receipt(latest, operationId, checksum);
        if (operation?.kind === 'ask' && operation.state === 'pending') {
          operation.state = attempted ? 'failed' : 'rejected';
          await this.save(latest);
        }
      });
      throw error;
    }
  }

  async feishuCopy(idInput: string, value: unknown) {
    const revision = exportInput(value);
    const id = spaceUuid(idInput);
    return this.queue.run(async () => {
      const record = await this.require(id);
      checkRevision(record, revision);
      assertAccessible(await this.check(record));
      const { body, questions } = record.draft;
      const title = record.title ?? '';
      const firstMessage = record.messages[0];
      // The record stores the generated title and a user rename in the same field.
      const fromIdea =
        firstMessage?.role === 'user' &&
        title === titleText(firstMessage.text) &&
        record.operations[0].digest === digest(['create', firstMessage.text, undefined]);
      return formatFeishuCopy({ kind: 'draft', title: fromIdea ? '' : title, body, questions });
    });
  }

  async export(idInput: string, value: unknown): Promise<{ markdown: string; title: string }> {
    const revision = exportInput(value);
    const id = spaceUuid(idInput);
    return this.queue.run(async () => {
      const record = await this.require(id);
      checkRevision(record, revision);
      const checked = await this.check(record);
      assertAccessible(checked);
      const allowedToList = new Set([...record.refs, ...adoptedRefs(record)].map(refKey));
      const sources = [...checked.sources.values()].filter((source) => allowedToList.has(refKey(source.ref)));
      const titles = sources.filter((source) => source.sendable).map((source) => `- ${markdownLabel(source.title)}`);
      const localOnly = sources.length - titles.length;
      const { body, questions } = record.draft;
      const entry = record.entry && checked.sources.get(refKey(record.entry));
      const title = record.title || (entry?.sendable ? titleText(entry.title) : '') || fallbackTitle;
      const lines = [
        `# ${markdownLabel(title)}`,
        '',
        '> 工作草稿',
        '',
        body || '待确认。',
        '',
        '## 未决问题',
        '',
        questions || '待确认。',
        '',
        '## 参考来源',
        '',
        ...(titles.length ? titles : ['无可列出的参考来源。']),
        ...(localOnly ? [`另有 ${localOnly} 条参考来源仅限本机查看。`] : []),
        '',
      ];
      return { markdown: lines.join('\n'), title };
    });
  }
}

function markdownLabel(value: string): string {
  return value.replace(/[\r\n]+/gu, ' ').replace(/[\\`*_{}[\]()#+!<>|]/gu, '\\$&');
}
