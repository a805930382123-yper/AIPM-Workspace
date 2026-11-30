import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { assertNoKnownSecret, LlmError, type LlmProvider } from '../llm/provider.ts';
import type { RawStore } from '../raw/store.ts';
import { listJsonRecords, readJsonRecord, StorageError, writeJsonAtomic } from '../storage/files.ts';
import { isUuid } from '../storage/record-validators.ts';
import { blueprintAiRequest, isRecord, loadAiRaw, projectBlueprintAiInput, validBlueprintAiInput } from './ai-input.ts';
import { blueprintAiPrompt, validBlueprintAiOutput } from './ai-output.ts';
import {
  blueprintAiCapabilities,
  type BlueprintAiItem,
  type BlueprintAiRun,
  type BlueprintAiRunComplete,
} from './ai-types.ts';
import type { Blueprint } from './types.ts';

const MAX_REQUEST_BYTES = 512 * 1024;
const MAX_RESPONSE_BYTES = 128 * 1024;
type StoredRun = Exclude<BlueprintAiRun, { status: 'unavailable' }>;
const isTime = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const outputError = () => new LlmError('BLUEPRINT_AI_OUTPUT_INVALID', '模型未返回结构和引用有效的草稿。');
const staleRaw = () =>
  new StorageError('BLUEPRINT_AI_SOURCE_CHANGED', '本轮 Raw 已修改，请根据当前资料生成新草稿。', 409);
const revisionConflict = (revision: number) =>
  new StorageError('REVISION_CONFLICT', '构想已有更新，请重新读取后生成草稿。', 409, { currentRevision: revision });

function validRun(value: unknown, blueprintId: string, runId: string): value is StoredRun {
  if (
    !isRecord(value) ||
    !isUuid(runId) ||
    value.id !== runId ||
    value.blueprintId !== blueprintId ||
    !Number.isSafeInteger(value.baseRevision) ||
    Number(value.baseRevision) < 1 ||
    !isTime(value.startedAt) ||
    !isRecord(value.provider) ||
    typeof value.provider.name !== 'string' ||
    typeof value.provider.model !== 'string' ||
    value.receipts !== undefined
  )
    return false;
  const capability = blueprintAiCapabilities.find((candidate) => candidate === value.capability);
  if (!capability || !validBlueprintAiInput(value.input, blueprintId, capability)) return false;
  if (value.status === 'running')
    return value.finishedAt === undefined && value.items === undefined && value.error === undefined;
  if (!isTime(value.finishedAt)) return false;
  if (value.status === 'completed') {
    return value.error === undefined && validBlueprintAiOutput({ items: value.items }, value.input, true);
  }
  return (
    value.status === 'failed' &&
    value.items === undefined &&
    isRecord(value.error) &&
    typeof value.error.code === 'string' &&
    typeof value.error.message === 'string'
  );
}

export class BlueprintAiRuns {
  private readonly active = new Map<string, string>();

  constructor(
    private readonly root: string,
    private readonly getBlueprint: (id: string) => Promise<Blueprint>,
    private readonly raws: Pick<RawStore, 'get'>,
    private readonly providerFactory: () => Promise<LlmProvider | undefined>,
  ) {}

  private directory(blueprintId: string) {
    return path.join(this.root, 'product-blueprints', 'ai-runs', blueprintId);
  }

  private async read(blueprintId: string, runId: string) {
    const run =
      isUuid(blueprintId) &&
      isUuid(runId) &&
      (await readJsonRecord(
        this.root,
        path.join(this.directory(blueprintId), runId + '.json'),
        (value): value is StoredRun => validRun(value, blueprintId, runId),
      ));
    if (!run) throw new StorageError('BLUEPRINT_AI_RUN_NOT_FOUND', '没有找到本轮草稿。', 404);
    return run;
  }

  private async visible(
    run: StoredRun,
    blueprint: Blueprint,
    rawAllowed: (id: string) => Promise<boolean>,
  ): Promise<StoredRun | Extract<BlueprintAiRun, { status: 'unavailable' }>> {
    const { input } = run;
    const unavailable = (sources: { id: string }[] | undefined, current: { id: string }[]) =>
      sources?.some(({ id }) => !current.some((row) => row.id === id));
    if (
      unavailable(input.values, blueprint.values) ||
      unavailable(input.features, blueprint.features) ||
      unavailable(input.milestones, blueprint.milestones) ||
      (input.raws &&
        !(await Promise.all(input.raws.map(({ id }) => blueprint.links.rawIds.includes(id) && rawAllowed(id)))).every(
          Boolean,
        ))
    ) {
      const { id, blueprintId, baseRevision, capability, startedAt, finishedAt, provider } = run;
      return {
        id,
        blueprintId,
        baseRevision,
        capability,
        startedAt,
        finishedAt,
        provider,
        status: 'unavailable',
        error: { code: 'BLUEPRINT_AI_SOURCE_UNAVAILABLE', message: '本轮来源已不可用，草稿已隐藏。' },
      };
    }
    return run;
  }

  private rawAllowed(id: string): Promise<boolean> {
    return loadAiRaw(this.raws, id).then(
      () => true,
      () => false,
    );
  }

  private async publicRun(
    run: StoredRun,
    blueprint: Blueprint,
    rawAllowed: (id: string) => Promise<boolean>,
  ): Promise<BlueprintAiRun> {
    const visible = await this.visible(run, blueprint, rawAllowed);
    if (visible.status === 'unavailable') return visible;
    const { input } = visible;
    const displayInput = input.raws ? { ...input, raws: input.raws.map(({ id, title }) => ({ id, title })) } : input;
    if (visible.status === 'running' && this.active.get(blueprint.id) !== visible.id) {
      return {
        ...visible,
        input: displayInput,
        status: 'interrupted',
        error: { code: 'BLUEPRINT_AI_INTERRUPTED', message: '本轮草稿生成已中断。可以主动发起新一轮。' },
      };
    }
    return { ...visible, input: displayInput };
  }

  async list(blueprintId: string): Promise<BlueprintAiRun[]> {
    const blueprint = await this.getBlueprint(blueprintId);
    const records = await listJsonRecords(
      this.directory(blueprintId),
      (value, file): value is StoredRun => validRun(value, blueprintId, path.basename(file, '.json')),
      this.root,
    );
    const allowedForList = new Map<string, Promise<boolean>>();
    const rawAllowed = (id: string) => {
      const check = allowedForList.get(id) ?? this.rawAllowed(id);
      allowedForList.set(id, check);
      return check;
    };
    const runs = [];
    for (const { value } of records) runs.push(await this.publicRun(value, blueprint, rawAllowed));
    return runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || a.id.localeCompare(b.id));
  }

  async get(blueprintId: string, runId: string): Promise<BlueprintAiRun> {
    const blueprint = await this.getBlueprint(blueprintId);
    return this.publicRun(await this.read(blueprintId, runId), blueprint, (id) => this.rawAllowed(id));
  }

  async requireCompleted(blueprintId: string, runId: string): Promise<BlueprintAiRunComplete> {
    const blueprint = await this.getBlueprint(blueprintId);
    const run = await this.read(blueprintId, runId);
    const raws = new Map<string, Awaited<ReturnType<typeof loadAiRaw>>>();
    const visible = await this.visible(run, blueprint, async (id) => {
      const raw = await loadAiRaw(this.raws, id).catch(() => undefined);
      if (!raw) return false;
      raws.set(id, raw);
      return true;
    });
    if (visible.status === 'unavailable') throw new StorageError(visible.error.code, visible.error.message, 409);
    if (visible.status !== 'completed')
      throw new StorageError('BLUEPRINT_AI_RUN_NOT_COMPLETED', '本轮没有可采纳的草稿。', 409);
    if (
      visible.input.raws?.some((raw) => {
        const current = raws.get(raw.id);
        return current?.body !== raw.body || current?.title !== raw.title;
      })
    )
      throw staleRaw();
    return visible;
  }

  async start(blueprintId: string, value: unknown): Promise<BlueprintAiRun> {
    const request = blueprintAiRequest(value);
    if (this.active.has(blueprintId))
      throw new StorageError('BLUEPRINT_AI_RUNNING', '该构想已有一轮草稿正在生成。', 409);
    const id = randomUUID();
    this.active.set(blueprintId, id);
    try {
      const blueprint = await this.getBlueprint(blueprintId);
      if (blueprint.revision !== request.baseRevision) throw revisionConflict(blueprint.revision);
      const input = await projectBlueprintAiInput(blueprint, request, this.raws);
      const user = JSON.stringify(input);
      if (Buffer.byteLength(user, 'utf8') > MAX_REQUEST_BYTES)
        throw new StorageError('BLUEPRINT_AI_INPUT_TOO_LARGE', '本轮输入过大，请减少选择。', 413);
      const provider = await this.providerFactory();
      if (!provider) throw new StorageError('LLM_NOT_CONFIGURED', '请先在设置中配置模型。', 400);
      try {
        assertNoKnownSecret([input, provider.name, provider.model], provider.secrets);
      } catch (error) {
        if (!(error instanceof LlmError)) throw error;
        throw new StorageError('BLUEPRINT_AI_INPUT_CONTAINS_SECRET', '本轮输入包含服务端凭证，已停止发送。', 400);
      }

      const running = {
        id,
        blueprintId,
        baseRevision: blueprint.revision,
        capability: request.capability,
        startedAt: new Date().toISOString(),
        status: 'running' as const,
        provider: { name: provider.name, model: provider.model },
        input,
      };
      const file = path.join(this.directory(blueprintId), id + '.json');
      await writeJsonAtomic(file, running);
      let items: BlueprintAiItem[] | undefined;
      let failure = { code: 'BLUEPRINT_AI_FAILED', message: '本轮生成失败，没有可采纳的草稿。' };
      let preflightError: unknown;
      try {
        const latest = await this.getBlueprint(blueprintId);
        if (latest.revision !== request.baseRevision) throw revisionConflict(latest.revision);
        for (const source of input.raws ?? []) {
          const current = await loadAiRaw(this.raws, source.id);
          if (current.title !== source.title || current.body !== source.body) throw staleRaw();
        }
      } catch (error) {
        preflightError = error;
        failure = { code: 'BLUEPRINT_AI_INPUT_CHANGED', message: '本轮输入已变动，草稿未发送。' };
      }

      if (!preflightError) {
        try {
          const result = await provider.complete({
            system: blueprintAiPrompt(request.capability),
            user,
            purpose: 'knowledge',
            singleAttempt: true,
            timeoutMs: 120_000,
            maxOutputBytes: MAX_RESPONSE_BYTES,
          });
          if (
            (result.finishReason !== null && result.finishReason !== 'stop') ||
            Buffer.byteLength(result.text, 'utf8') > MAX_RESPONSE_BYTES
          )
            throw outputError();
          let parsed: unknown;
          try {
            parsed = JSON.parse(result.text);
          } catch {
            throw outputError();
          }
          assertNoKnownSecret(parsed, provider.secrets);
          if (!validBlueprintAiOutput(parsed, input)) throw outputError();
          items = parsed.items.map((item) => ({ ...item, id: randomUUID() }));
        } catch (error) {
          if (error instanceof LlmError && /^[A-Z][A-Z_0-9]{0,79}$/.test(error.code)) {
            failure = {
              code: error.code,
              message: error.code === 'BLUEPRINT_AI_OUTPUT_INVALID' ? error.message : failure.message,
            };
          }
        }
      }
      const finishedAt = new Date().toISOString();
      const finished: StoredRun = items
        ? { ...running, status: 'completed', finishedAt, items }
        : { ...running, status: 'failed', finishedAt, error: failure };
      await writeJsonAtomic(file, finished);
      if (preflightError) throw preflightError;
      return this.publicRun(finished, await this.getBlueprint(blueprintId), (id) => this.rawAllowed(id));
    } finally {
      this.active.delete(blueprintId);
    }
  }
}
