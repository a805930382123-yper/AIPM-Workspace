import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { assertFormalWriteAllowed } from '../automation/context.ts';
import { fingerprint } from '../memory/context.ts';
import { SerialQueue, StorageError } from '../storage/files.ts';
import { createSpaceModels, SpaceModelFailure, type SpaceModelDependencies } from '../workspaces/model.ts';
import type { SpaceSourceDependencies } from '../workspaces/sources.ts';
import type { WorkspaceStore } from '../workspaces/store.ts';
import { checkCustomer, createCollaborationContext } from './context.ts';
import { createLocalDraft, createModelTask, recommendCollaboration, renderModelDraft } from './content.ts';
import {
  isPending,
  readCollaboration,
  writeCollaboration,
  type CollaborationRecord,
  type StoredItem,
  type StoredRun,
} from './record.ts';
import type {
  CollaborationCancelRequest,
  CollaborationEditRequest,
  CollaborationExecuteRequest,
  CollaborationFileRequest,
  CollaborationPreview,
  CollaborationPreviewRequest,
  CollaborationRetryRequest,
  CollaborationRun,
  CollaborationView,
  DeliverableKind,
  ExportBundle,
  HandoffCancelRequest,
  HandoffExecuteRequest,
  HandoffPreviewRequest,
} from './types.ts';
import { buildHandoff, simulateHandoff } from './handoff.ts';
import { assertSafeMarkdown, conflict, forbidden, id, validMarkdown, validText } from './validation.ts';

type Context = ReturnType<typeof createCollaborationContext>;
type Snapshot = Awaited<ReturnType<Context['snapshot']>>;
type Options = SpaceSourceDependencies & SpaceModelDependencies & { simulate?: typeof simulateHandoff };
const now = () => new Date().toISOString();
const safeFailure = '未完成本项。请重新预览缺失成果后重试。';
const stopped = '输入、授权、额度或模型有变化，请重新核对。';

function requiredRun(record: CollaborationRecord, runId: string) {
  const run = record.runs.find(({ id }) => id === runId);
  if (!run) throw new StorageError('COLLABORATION_NOT_FOUND', '协作记录不存在。', 404);
  return run;
}

function operation(record: CollaborationRecord, operationId: string, request: unknown) {
  const digest = fingerprint(request);
  const existing = record.operations.find(({ id }) => id === operationId);
  if (existing && existing.digest !== digest) throw conflict('此操作 ID 已用于其他请求。');
  return { replay: !!existing, receipt: { id: operationId, digest } };
}

export class CollaborationStore {
  private readonly queue = new SerialQueue();
  private readonly executions = new Map<string, AbortController>();
  private readonly proofKey = randomBytes(32);
  private readonly context: Context;
  private readonly models: ReturnType<typeof createSpaceModels>;
  private readonly simulate: typeof simulateHandoff;

  constructor(
    private readonly root: string,
    private readonly spaces: WorkspaceStore,
    options: Options,
  ) {
    this.context = createCollaborationContext(root, spaces, options);
    this.models = createSpaceModels(options);
    this.simulate = options.simulate ?? simulateHandoff;
  }

  private key(spaceId: string, execution: string) {
    return `${spaceId}:${execution}`;
  }

  private proof(spaceId: string, nonce: string, details: unknown) {
    return `${nonce}.${createHmac('sha256', this.proofKey)
      .update(JSON.stringify([spaceId, nonce, details]))
      .digest('hex')}`;
  }

  private async record(id: string) {
    return readCollaboration(this.root, id);
  }

  async modelCalls(spaceId: string) {
    const activeBeforeRead = new Set(this.executions.keys());
    const { runs } = await this.record(spaceId);
    return runs.reduce(
      (total, run) =>
        total +
        (run.input.target.method === 'local'
          ? 0
          : run.items.reduce(
              (calls, item) =>
                calls +
                item.calls +
                Number(
                  isPending(item.status) &&
                    !item.charged &&
                    (activeBeforeRead.has(this.key(spaceId, run.execution)) ||
                      this.executions.has(this.key(spaceId, run.execution))),
                ),
              0,
            )),
      0,
    );
  }

  private verifyRun(snapshot: Snapshot, run: StoredRun, forRetry = false) {
    if (run.customer && snapshot.customer && run.customer !== snapshot.customer) throw forbidden();
    const selection = this.context.select(snapshot, run.input, forRetry);
    if (selection.customer !== run.customer || selection.sourceDigest !== run.sourceDigest) throw forbidden();
    if (forRetry && selection.inputDigest !== run.inputDigest) throw conflict('原输入已变化，请新建协作。');
    return selection;
  }

  async get(spaceIdValue: string): Promise<CollaborationView> {
    const spaceId = id(spaceIdValue);
    const { record, activeExecutions } = await this.queue.run(async () => ({
      record: await this.record(spaceId),
      activeExecutions: new Set(this.executions.keys()),
    }));
    const snapshot = await this.context.snapshot(spaceId).catch((error: unknown) => {
      if (error instanceof StorageError && (error.status === 403 || error.status === 409)) return undefined;
      throw error;
    });
    const visibleItems = new Map<string, CollaborationRun>();
    const runs = record.runs.map((run): CollaborationRun => {
      const active =
        run.items.some(({ status }) => isPending(status)) && activeExecutions.has(this.key(spaceId, run.execution));
      const common = {
        id: run.id,
        execution: run.execution,
        revision: run.revision,
        createdAt: run.createdAt,
        method: run.input.target.method,
        kinds: run.input.kinds,
        perspectives: run.input.perspectives,
      };
      if (snapshot) {
        try {
          const selection = this.verifyRun(snapshot, run);
          const items = run.items.map(({ kind, status, result, error }) =>
            !active && isPending(status)
              ? { kind, status: 'interrupted' as const, error: '上次运行已中断，请重新预览缺失成果。' }
              : { kind, status, ...(result ? { result } : {}), ...(error ? { error } : {}) },
          );
          const projected = {
            ...common,
            items,
            stale: snapshot.stored.draft.revision !== run.draftRevision || selection.inputDigest !== run.inputDigest,
            resumable:
              !active &&
              selection.inputDigest === run.inputDigest &&
              items.some(({ status }) => status !== 'succeeded'),
          };
          visibleItems.set(run.id, projected);
          return projected;
        } catch (error) {
          if (!(error instanceof StorageError) || error.status !== 403) throw error;
        }
      }
      return {
        ...common,
        items: run.items.map(({ kind }) => ({ kind, status: 'blocked' })),
        stale: true,
        resumable: false,
        blocked: true,
      };
    });
    const view = snapshot?.view ?? (await this.spaces.get(spaceId));
    return {
      spaceRevision: view.revision,
      blocked: !snapshot,
      runs: runs.reverse(),
      ...(snapshot ? { contextRevision: fingerprint([snapshot.scopeVersion, view.calls, view.limit]) } : {}),
      hasLastNote: !!snapshot?.lastNote,
      recommendation: recommendCollaboration(snapshot?.lastNote ?? snapshot?.stored.draft.body ?? ''),
      handoffs: record.handoffs.map(({ id, runId, kind, target, status, resultRevision }) => ({
        id,
        runId,
        kind,
        target,
        status:
          visibleItems.get(runId)?.items.find((item) => item.kind === kind)?.result?.revision !== resultRevision
            ? 'blocked'
            : status === 'running' && !activeExecutions.has(this.key(spaceId, id))
              ? 'interrupted'
              : status,
      })),
    };
  }

  private async prepare(
    spaceId: string,
    request: CollaborationPreviewRequest | CollaborationRetryRequest,
    nonce: string,
  ) {
    const snapshot = await this.context.snapshot(spaceId);
    if (snapshot.view.revision !== request.spaceRevision) throw conflict();
    const record = await this.record(spaceId);
    if (
      record.runs.some(
        ({ execution, items }) =>
          items.some(({ status }) => isPending(status)) && this.executions.has(this.key(spaceId, execution)),
      )
    ) {
      throw conflict('当前空间已有一轮协作正在运行。');
    }
    const retry = 'runId' in request ? requiredRun(record, request.runId) : undefined;
    if ('runId' in request && retry?.revision !== request.revision) throw conflict();
    const input = 'input' in request ? request.input : retry!.input;
    const selection = retry ? this.verifyRun(snapshot, retry, true) : this.context.select(snapshot, input, true);
    const { context } = selection;
    if (
      !context.materials.length &&
      ![context.input, context.lastNote, context.draft, context.questions].some((text) => text?.trim())
    ) {
      throw new StorageError('COLLABORATION_EMPTY_INPUT', '请输入本轮问题或选用一项已有材料。', 400);
    }
    const kinds = retry
      ? retry.items.filter(({ status }) => status !== 'succeeded').map(({ kind }) => kind)
      : input.kinds;
    if (!kinds.length) throw conflict('所选成果已全部完成。');
    const method = input.target.method;
    const estimatedCalls = method === 'model' ? kinds.length : 0;
    const remainingCalls = snapshot.view.limit === null ? null : Math.max(0, snapshot.view.limit - snapshot.view.calls);

    const configured = input.target.method === 'model' ? input.target.model : undefined;
    const modelPreparation = async (kind: DeliverableKind) => {
      const task = createModelTask(kind, input.perspectives);
      return this.models.prepare(
        snapshot.view,
        { mode: task.mode, target: configured!, text: input.text, refs: input.refs, history: false },
        async () => {
          const refreshed = await this.context.snapshot(spaceId);
          if (refreshed.scopeVersion !== snapshot.scopeVersion) throw conflict();
          const { context, sourceDigest, customer } = this.context.select(refreshed, input, true);
          const selectedText = [
            context.lastNote === undefined ? '' : `【上一次本人记录】\n${context.lastNote}`,
            context.draft === undefined ? '' : `【已保存手稿】\n${context.draft}`,
            context.questions === undefined ? '' : `【已保存问题】\n${context.questions}`,
          ]
            .filter(Boolean)
            .join('\n\n');
          return {
            input: {
              task: kind,
              question: context.input,
              ...(selectedText ? { selectedText } : {}),
              sources: context.materials.map(({ title, excerpt }, index) => ({ number: index + 1, title, excerpt })),
            },
            sourceFingerprint: sourceDigest,
            lineage: { ...(customer ? { customer } : {}), sources: [] },
          };
        },
        task,
      );
    };
    const models = configured ? await Promise.all(kinds.map(modelPreparation)) : [];
    const payloads = models.map(({ preview }, index) => ({ kind: kinds[index], content: preview.content }));
    const proof = this.proof(spaceId, nonce, [
      request,
      snapshot.scopeVersion,
      selection.inputDigest,
      selection.sourceDigest,
      snapshot.view.calls,
      snapshot.view.limit,
      models.map(({ preview }) => preview.proof),
    ]);
    const preview: CollaborationPreview = {
      proof,
      method,
      kinds,
      perspectives: input.perspectives,
      context: selection.context,
      ...(models[0] ? { model: models[0].preview.model } : {}),
      payloads,
      estimatedCalls,
      remainingCalls,
      cost: method === 'model' ? '模型单价未知，费用按所选服务商结算。' : '本机整理，模型调用为 0 次。',
    };
    return { preview, models, modelPreparation, selection, input, kinds, snapshot, retry };
  }

  async preview(spaceId: string, request: CollaborationPreviewRequest | CollaborationRetryRequest) {
    return (await this.prepare(id(spaceId), request, randomUUID())).preview;
  }

  async execute(spaceIdValue: string, value: CollaborationExecuteRequest) {
    assertFormalWriteAllowed();
    const spaceId = id(spaceIdValue);
    const { operationId, proof, ...request } = value;
    const execution = await this.queue.run(() =>
      this.spaces.withCallBudget(spaceId, async (budget) => {
        const record = await this.record(spaceId);
        const { replay, receipt } = operation(record, operationId, ['execute', value]);
        await this.context.snapshot(spaceId);
        if (replay) return undefined;
        const proofDigest = fingerprint(proof);
        if (record.operations.some(({ proof }) => proof === proofDigest)) throw conflict('此预览已确认，请刷新结果。');
        const prepared = await this.prepare(spaceId, request, proof.split('.')[0]);
        const { preview, input, selection, snapshot, retry, kinds } = prepared;
        if (
          preview.proof !== proof ||
          budget.revision !== snapshot.view.revision ||
          budget.calls !== snapshot.view.calls
        )
          throw conflict();
        if (
          preview.estimatedCalls > 0 &&
          preview.remainingCalls !== null &&
          preview.estimatedCalls > preview.remainingCalls
        ) {
          throw conflict('剩余调用次数不足，请减少成果或选择本机整理。');
        }
        const run = retry ?? {
          id: operationId,
          createdAt: now(),
          draftRevision: snapshot.stored.draft.revision,
          input,
          inputDigest: selection.inputDigest,
          sourceDigest: selection.sourceDigest,
          customer: selection.customer,
          items: kinds.map((kind): StoredItem => ({ kind, status: 'queued', calls: 0, charged: false })),
          revision: randomUUID(),
          execution: operationId,
        };
        run.revision = randomUUID();
        run.execution = operationId;
        for (const item of run.items)
          if (item.status !== 'succeeded') {
            item.status = 'queued';
            item.charged = false;
            delete item.error;
          }
        if (retry) record.runs[record.runs.findIndex(({ id }) => id === retry.id)] = run;
        else record.runs.push(run);
        record.operations.push({ ...receipt, proof: proofDigest });
        const key = this.key(spaceId, operationId);
        const controller = new AbortController();
        this.executions.set(key, controller);
        await writeCollaboration(this.root, record).catch((error: unknown) => {
          this.executions.delete(key);
          throw error;
        });
        return { runId: run.id, prepared, controller, key };
      }),
    );
    if (execution)
      void this.run(spaceId, execution.runId, operationId, execution.prepared, execution.controller.signal)
        .catch(() => undefined)
        .finally(() =>
          this.queue.run(async () => {
            this.executions.delete(execution.key);
          }),
        );
    return this.get(spaceId);
  }

  private async run(
    spaceId: string,
    runId: string,
    execution: string,
    prepared: Awaited<ReturnType<CollaborationStore['prepare']>>,
    signal: AbortSignal,
  ) {
    const { kinds, models, modelPreparation, selection, snapshot } = prepared;
    for (const [index, kind] of kinds.entries()) {
      if (signal.aborted) return;
      const update = (change: (item: StoredItem, run: StoredRun) => Promise<void>) =>
        this.queue.run(async () => {
          const record = await this.record(spaceId);
          const run = requiredRun(record, runId);
          const item = run.items.find((item) => item.kind === kind)!;
          if (signal.aborted || run.execution !== execution || !isPending(item.status)) throw conflict();
          await change(item, run);
          run.revision = randomUUID();
          await writeCollaboration(this.root, record);
        });
      const verify = async (run: StoredRun) => {
        const current = await this.context.snapshot(spaceId);
        if (current.scopeVersion !== snapshot.scopeVersion) throw conflict();
        this.verifyRun(current, run, true);
      };
      try {
        await update(async (item, run) => {
          await verify(run);
          item.status = 'running';
        });
        const model = models[index];
        const reply = model
          ? await model.run(signal, () =>
              update((item, run) =>
                this.spaces.withCallBudget(spaceId, async ({ revision, calls, limit }) => {
                  if (revision !== snapshot.view.revision || (limit !== null && calls > limit)) throw conflict();
                  await verify(run);
                  item.calls++;
                  item.charged = true;
                }),
              ),
            )
          : undefined;
        const result = reply
          ? renderModelDraft(kind, selection.context, reply.answer)
          : createLocalDraft(kind, selection.context);
        try {
          if (reply)
            checkCustomer(
              [reply.answer.summary, ...reply.answer.facts, ...reply.answer.inferences, ...reply.answer.questions],
              selection.customer,
            );
          checkCustomer([result.title, result.markdown], selection.customer);
        } catch {
          throw new StorageError('COLLABORATION_OUTPUT_SCOPE', '本项输出范围无法核实，未保存。', 502);
        }
        if (!validText(result.title, 120) || !result.title.trim() || !validMarkdown(result.markdown)) {
          if (reply) throw new SpaceModelFailure('invalidReply');
          throw new Error(safeFailure);
        }
        assertSafeMarkdown(result.markdown);
        await update(async (item, run) => {
          await verify(run);
          if (model && (await modelPreparation(kind)).preview.proof !== model.preview.proof) throw conflict();
          item.result = { ...result, edited: false, revision: randomUUID(), updatedAt: now() };
          item.status = 'succeeded';
          item.charged = false;
        });
      } catch (error) {
        if (signal.aborted) return;
        const changed =
          error instanceof StorageError &&
          (error.status === 403 ||
            ['COLLABORATION_CONFLICT', 'SPACE_PREVIEW_CHANGED', 'SPACE_REPLY_SOURCE_CHANGED'].includes(error.code));
        const reason =
          error instanceof SpaceModelFailure ||
          (error instanceof StorageError &&
            [
              'COLLABORATION_MARKDOWN_EMBED',
              'COLLABORATION_OUTPUT_SCOPE',
              'COLLABORATION_MODEL_INVALID_CHECKLIST',
              'COLLABORATION_MODEL_INVALID_DRAFT',
              'COLLABORATION_MODEL_UNGROUNDED_METRIC',
            ].includes(error.code))
            ? error.message
            : safeFailure;
        await update(async (item, run) => {
          item.status = 'failed';
          item.charged = false;
          item.error = changed ? stopped : reason;
          if (changed)
            for (const queued of run.items.filter(({ status }) => status === 'queued')) {
              queued.status = 'failed';
              queued.error = stopped;
            }
        });
        if (changed) return;
      }
    }
  }

  async cancel(spaceIdValue: string, value: CollaborationCancelRequest) {
    assertFormalWriteAllowed();
    const spaceId = id(spaceIdValue);
    await this.queue.run(async () => {
      await this.spaces.get(spaceId);
      const record = await this.record(spaceId);
      const run = requiredRun(record, value.runId);
      if (run.execution !== value.execution) throw conflict('此协作已开始新一轮执行，请刷新后核对。');
      const { replay, receipt } = operation(record, value.operationId, ['cancel', value]);
      if (replay) return;
      this.executions.get(this.key(spaceId, run.execution))?.abort();
      for (const item of run.items.filter(({ status }) => isPending(status))) {
        item.status = 'cancelled';
        item.charged = false;
      }
      run.revision = randomUUID();
      record.operations.push(receipt);
      await writeCollaboration(this.root, record);
    });
    return this.get(spaceId);
  }

  private saved(run: StoredRun, kind: DeliverableKind, revision: string) {
    const item = run.items.find((item) => item.kind === kind);
    if (!item?.result || item.result.revision !== revision) throw conflict('保存版本已变化，请查看最新结果。');
    return { kind, result: item.result };
  }

  async edit(spaceIdValue: string, value: CollaborationEditRequest) {
    assertFormalWriteAllowed();
    const spaceId = id(spaceIdValue);
    await this.queue.run(async () => {
      const record = await this.record(spaceId);
      const run = requiredRun(record, value.runId);
      this.verifyRun(await this.context.snapshot(spaceId), run);
      const { replay, receipt } = operation(record, value.operationId, ['edit', value]);
      if (replay) return;
      assertSafeMarkdown(value.markdown);
      checkCustomer([value.markdown], run.customer);
      const { result } = this.saved(run, value.kind, value.revision);
      result.markdown = value.markdown;
      result.revision = randomUUID();
      result.updatedAt = now();
      result.edited = true;
      run.revision = randomUUID();
      record.operations.push(receipt);
      await writeCollaboration(this.root, record);
    });
    return this.get(spaceId);
  }

  async bundle(spaceIdValue: string, value: CollaborationFileRequest): Promise<ExportBundle> {
    const spaceId = id(spaceIdValue);
    const run = requiredRun(await this.record(spaceId), value.runId);
    const { context } = this.verifyRun(await this.context.snapshot(spaceId), run);
    return {
      title: '深度协作成果',
      method: run.input.target.method,
      perspectives: run.input.perspectives,
      inputBoundary: [
        '本轮提供的输入',
        run.input.useLastNote && '明确选用的上一次本人记录',
        run.input.useDraft && '确认时的已保存手稿',
        run.input.useQuestions && '确认时的已保存问题',
        context.materials.length > 0 && '下列明确选用且获准使用的资料',
      ]
        .filter(Boolean)
        .join('、'),
      materials: context.materials.map(({ title }) => ({ title })),
      items: value.items.map(({ kind, revision }) => {
        const { result } = this.saved(run, kind, revision);
        assertSafeMarkdown(result.markdown);
        return { kind, ...result, status: 'succeeded' };
      }),
    };
  }

  private async prepareHandoff(spaceId: string, request: HandoffPreviewRequest, nonce: string) {
    const run = requiredRun(await this.record(spaceId), request.runId);
    this.verifyRun(await this.context.snapshot(spaceId), run);
    const { kind, result } = this.saved(run, request.kind, request.revision);
    assertSafeMarkdown(result.markdown);
    const content = buildHandoff(request.target, { kind, title: result.title, markdown: result.markdown });
    return { ...content, proof: this.proof(spaceId, nonce, ['handoff', request, run.sourceDigest, content]) };
  }

  async previewHandoff(spaceId: string, request: HandoffPreviewRequest) {
    return this.prepareHandoff(id(spaceId), request, randomUUID());
  }

  async executeHandoff(spaceIdValue: string, value: HandoffExecuteRequest) {
    assertFormalWriteAllowed();
    const spaceId = id(spaceIdValue);
    const { proof, operationId, ...request } = value;
    const key = this.key(spaceId, operationId);
    const begun = await this.queue.run(async () => {
      const record = await this.record(spaceId);
      const { replay, receipt } = operation(record, operationId, ['handoff', value]);
      const preview = await this.prepareHandoff(spaceId, request, proof.split('.')[0]);
      if (replay) return undefined;
      const proofDigest = fingerprint(proof);
      if (preview.proof !== proof || record.operations.some(({ proof }) => proof === proofDigest)) throw conflict();
      const { runId, kind, target, revision } = request;
      record.handoffs.push({ id: operationId, runId, kind, target, resultRevision: revision, status: 'running' });
      record.operations.push({ ...receipt, proof: proofDigest });
      const controller = new AbortController();
      this.executions.set(key, controller);
      await writeCollaboration(this.root, record).catch((error: unknown) => {
        this.executions.delete(key);
        throw error;
      });
      return controller;
    });
    if (begun)
      void (async () => {
        const status = await (async () => {
          const { proof: refreshed, ...content } = await this.prepareHandoff(spaceId, request, proof.split('.')[0]);
          if (refreshed !== proof || begun.signal.aborted) throw conflict();
          await this.simulate(content, begun.signal);
          if ((await this.prepareHandoff(spaceId, request, proof.split('.')[0])).proof !== proof) throw conflict();
          return 'simulated' as const;
        })().catch(() => 'failed' as const);
        await this.queue.run(async () => {
          if (begun.signal.aborted) return;
          const record = await this.record(spaceId);
          const handoff = record.handoffs.find(({ id }) => id === operationId);
          if (handoff?.status !== 'running') return;
          handoff.status = status;
          await writeCollaboration(this.root, record);
        });
      })()
        .catch(() => undefined)
        .finally(() =>
          this.queue.run(async () => {
            this.executions.delete(key);
          }),
        );
    return this.get(spaceId);
  }

  async cancelHandoff(spaceIdValue: string, value: HandoffCancelRequest) {
    assertFormalWriteAllowed();
    const spaceId = id(spaceIdValue);
    await this.queue.run(async () => {
      await this.spaces.get(spaceId);
      const record = await this.record(spaceId);
      const { replay, receipt } = operation(record, value.operationId, ['cancelHandoff', value]);
      if (replay) return;
      const handoff = record.handoffs.find(({ id }) => id === value.id);
      if (!handoff) throw new StorageError('COLLABORATION_NOT_FOUND', '交接演练不存在。', 404);
      if (handoff.status === 'running') {
        this.executions.get(this.key(spaceId, value.id))?.abort();
        handoff.status = 'cancelled';
      }
      record.operations.push(receipt);
      await writeCollaboration(this.root, record);
    });
    return this.get(spaceId);
  }
}
