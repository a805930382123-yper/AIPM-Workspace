import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { RecoveryRegistry } from '../services/storage/recovery.ts';
import { JSON_SCAN_BUDGET, StorageError } from '../services/storage/files.ts';
import { WorkspaceStore } from '../services/workspaces/store.ts';
import type { SpaceContext } from '../services/workspaces/types.ts';

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

test('P2 saves a one-line idea, preserving the exact input and replaying a lost result after restart', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-p2-store-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const context: SpaceContext = {
    resolve: async () => [],
    models: async () => assert.fail('manual store must not load model configuration'),
    prepare: async () => assert.fail('manual store must not prepare or send a model request'),
  };
  const store = new WorkspaceStore(root, context);
  assert.deepEqual(await store.list(), { items: [], warnings: [] });
  assert.deepEqual(await readdir(root), []);

  const command = { operationId: randomUUID(), idea: '  初步想法：安排两场访谈  ' };
  const space = await store.create(command);
  assert.equal(space.title, '初步想法：安排两场访谈');
  assert.equal(space.messages[0]?.role, 'user');
  assert.equal(space.messages[0]?.text, command.idea);
  assert.equal(space.calls, 0);
  const restarted = new WorkspaceStore(root, context);
  assert.deepEqual(await restarted.create(command), space);
  await assert.rejects(restarted.create({ ...command, idea: '另一件事' }), { status: 409 });
  assert.deepEqual(await restarted.get(space.id), space);
  assert.deepEqual(await restarted.list(), {
    items: [{ id: space.id, title: space.title, updatedAt: space.updatedAt }],
    warnings: [],
  });
});

test('P2 keeps concurrent hand edits, binds confirmations, and preserves adopted permissions through detach', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-p2-store-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ref = { kind: 'raw', id: randomUUID() } as const;
  const unused = { kind: 'wiki', id: randomUUID() } as const;
  const model = { endpoint: 'primary', tier: 'heavy', label: '仅合成端点', model: 'fake-heavy' } as const;
  const revoked = new Set<string>();
  let sends = 0;
  const running = gate();
  const release = gate();
  const context: SpaceContext = {
    resolve: async (refs) =>
      refs.map((ref) => ({
        ref,
        title: '敏感资料标题',
        excerpt: '敏感正文',
        sendable: !revoked.has(ref.id),
        unavailable: revoked.has(ref.id),
      })),
    models: async () => ({ options: [model] }),
    prepare: async (view, ask) => ({
      preview: { model, content: ask.text, cost: '未知', proof: view.revision },
      run: async () => {
        sends++;
        running.open();
        await release.promise;
        return {
          answer: { facts: [], summary: '独立候选摘要', inferences: [], questions: [], suggestion: '候选正文' },
          lineage: { sources: ask.refs.map((ref) => ({ ref, dependencies: [] })) },
        };
      },
    }),
  };
  const store = new WorkspaceStore(root, context);
  const open = { operationId: randomUUID(), ref };
  let view = await store.create(open);
  const resume = { ...open, operationId: randomUUID() };
  const reopened = await store.create(resume);
  assert.equal(reopened.id, view.id);
  assert.equal(reopened.revision, view.revision);
  assert.equal(reopened.updatedAt, view.updatedAt);
  const attachOperationId = randomUUID();
  view = await store.command(view.id, {
    operationId: attachOperationId,
    revision: view.revision,
    command: { type: 'attach', ref: unused },
  });
  await assert.rejects(store.create({ operationId: attachOperationId, ref }), { status: 409 });
  revoked.add(unused.id);
  assert.equal((await store.get(view.id)).blocked, true);
  view = await store.command(view.id, {
    operationId: randomUUID(),
    revision: view.revision,
    command: { type: 'detach', ref: unused },
  });
  assert.equal(view.blocked, undefined);

  const id = view.id;
  const ask = { mode: 'discuss', target: model, text: '围绕渠道做一轮讨论', refs: [ref], history: false };
  const target = { ...ask, target: { endpoint: model.endpoint, tier: model.tier } };
  const preview = await store.preview(id, { revision: view.revision, ask: target });
  const confirm = { revision: view.revision, ask: target, operationId: randomUUID(), proof: preview.proof };
  await assert.rejects(store.ask(id, { ...confirm, proof: 'old-proof' }, new AbortController().signal), {
    status: 409,
  });
  assert.equal(sends, 0);
  const pending = store.ask(id, confirm, new AbortController().signal);
  await running.promise;
  await assert.rejects(store.ask(id, confirm, new AbortController().signal), { status: 409 });
  const reserved = await store.get(id);
  const draft = { body: '# 手稿', questions: '何时复核？', cursor: 2 };
  await store.command(id, { operationId: randomUUID(), revision: reserved.revision, command: { type: 'save', draft } });
  release.open();
  view = await pending;
  assert.equal(view.draft.body, draft.body);
  assert.equal(view.draft.questions, draft.questions);
  assert.equal((await store.ask(id, confirm, new AbortController().signal)).revision, view.revision);
  assert.equal(sends, 1);
  const candidate = view.messages.at(-1);
  assert.equal(candidate?.role, 'assistant');
  assert.equal(candidate?.draftRevision, reserved.draft.revision);
  const beforeAdopt = await store.export(id, { revision: view.revision });
  assert.equal(beforeAdopt.title, '敏感资料标题');
  assert.match(beforeAdopt.markdown, /^# 敏感资料标题\n/u);
  assert.doesNotMatch(beforeAdopt.markdown, /候选正文/u);
  view = await store.command(id, {
    operationId: randomUUID(),
    revision: view.revision,
    command: { type: 'adopt', messageId: candidate?.id },
  });
  assert.equal(view.draft.body, '# 手稿\n\n候选正文');
  view = await store.command(id, {
    operationId: randomUUID(),
    revision: view.revision,
    command: { type: 'detach', ref },
  });
  assert.deepEqual(await new WorkspaceStore(root, context).create(resume), view);
  assert.match((await store.export(id, { revision: view.revision })).markdown, /何时复核|候选正文|敏感资料标题/u);
  revoked.add(ref.id);
  const protectedView = await store.get(id);
  assert.equal(protectedView.blocked, true);
  assert.equal(protectedView.draft.body, '');
  assert.deepEqual(protectedView.messages, []);
  assert.doesNotMatch(JSON.stringify(protectedView), /敏感资料标题|敏感正文|候选正文/u);
  await assert.rejects(store.export(id, { revision: protectedView.revision }), { status: 403 });
});

test('P2 counts failures and cancellation, drops a revoked in-flight result, and keeps the work usable', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-p2-model-gate-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = gate();
  const cancelStarted = gate();
  const release = gate();
  const model = { endpoint: 'backup', tier: 'light', label: '合成端点', model: 'fake-light' } as const;
  const ref = { kind: 'raw', id: randomUUID() } as const;
  let readable = true;
  let attempts = 0;
  const context: SpaceContext = {
    resolve: async (refs) =>
      refs.map((ref) => ({ ref, title: '客户资料', excerpt: '内部正文', sendable: readable, unavailable: !readable })),
    models: async () => ({ options: [model] }),
    prepare: async (view, ask) => ({
      preview: { proof: view.revision, model, content: '合成请求', cost: '未知' },
      run: async (signal) => {
        if (ask.text === '外送前取消') {
          throw new StorageError('SPACE_MODEL_CANCELLED_BEFORE_SEND', '发送前已取消。', 409);
        }
        attempts++;
        if (attempts === 1) {
          first.open();
          await release.promise;
          return {
            answer: { facts: [], inferences: [], questions: [], summary: '不应落盘', suggestion: '不应落盘' },
            lineage: { sources: ask.refs.map((ref) => ({ ref, dependencies: [] })) },
          };
        }
        if (attempts === 2) throw new StorageError('SPACE_MODEL_INVALID_REPLY', '合成无效回复。', 502);
        cancelStarted.open();
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
        throw new StorageError('SPACE_MODEL_CANCELLED', '已取消。', 409);
      },
    }),
  };
  const store = new WorkspaceStore(root, context);
  let view = await store.create({ operationId: randomUUID(), ref });
  const id = view.id;
  const ask = {
    mode: 'organize',
    text: '按用户要求整理',
    target: { endpoint: model.endpoint, tier: model.tier },
    refs: [ref],
    history: false,
  };
  const firstRequest = {
    revision: view.revision,
    ask,
    proof: (await store.preview(id, { revision: view.revision, ask })).proof,
    operationId: randomUUID(),
  };
  const pending = store.ask(id, firstRequest, new AbortController().signal);
  const blockedResult = assert.rejects(pending, { status: 403 });
  await first.promise;
  readable = false;
  release.open();
  await blockedResult;
  view = await store.get(id);
  assert.equal(view.blocked, true);
  assert.equal(view.calls, 1);
  assert.doesNotMatch(await readFile(path.join(root, 'state', 'workspaces', id + '.json'), 'utf8'), /不应落盘/u);
  const restarted = new WorkspaceStore(root, context);
  await assert.rejects(restarted.ask(id, firstRequest, new AbortController().signal), { status: 409 });
  view = await restarted.command(id, {
    revision: view.revision,
    operationId: randomUUID(),
    command: { type: 'detach', ref },
  });
  assert.equal(view.blocked, undefined);
  assert.deepEqual(view.messages, []);
  const withoutRefs = { ...ask, refs: [] };
  const preflight = { revision: view.revision, ask: { ...withoutRefs, text: '外送前取消' } };
  const unspent = {
    ...preflight,
    operationId: randomUUID(),
    proof: (await restarted.preview(id, preflight)).proof,
  };
  await assert.rejects(restarted.ask(id, unspent, new AbortController().signal), { status: 409 });
  view = await restarted.get(id);
  assert.equal(view.calls, 1);
  const invalidReplyRequest = {
    revision: view.revision,
    ask: withoutRefs,
    operationId: randomUUID(),
    proof: (await restarted.preview(id, { revision: view.revision, ask: withoutRefs })).proof,
  };
  await assert.rejects(restarted.ask(id, invalidReplyRequest, new AbortController().signal), { status: 502 });
  view = await restarted.get(id);
  assert.equal(view.calls, 2);
  view = await restarted.command(id, {
    revision: view.revision,
    operationId: randomUUID(),
    command: { type: 'limit', limit: 3 },
  });
  const cancelRequest = {
    revision: view.revision,
    ask: withoutRefs,
    operationId: randomUUID(),
    proof: (await restarted.preview(id, { revision: view.revision, ask: withoutRefs })).proof,
  };
  const abort = new AbortController();
  const cancelled = assert.rejects(restarted.ask(id, cancelRequest, abort.signal), { code: 'SPACE_MODEL_CANCELLED' });
  await cancelStarted.promise;
  abort.abort();
  await cancelled;
  view = await restarted.get(id);
  assert.equal(view.calls, 3);
  await assert.rejects(
    restarted.ask(
      id,
      { ...cancelRequest, revision: view.revision, operationId: randomUUID() },
      new AbortController().signal,
    ),
    { code: 'SPACE_CALL_LIMIT' },
  );
  assert.equal(attempts, 3);
  const draft = { body: '继续手写', questions: '', cursor: 2 };
  view = await restarted.command(id, {
    revision: view.revision,
    operationId: randomUUID(),
    command: { type: 'save', draft },
  });
  assert.match((await restarted.export(id, { revision: view.revision })).markdown, /继续手写/u);
});

test('P2 rewrite candidates keep their original span and reject adoption only when the draft content changes', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-p2-rewrite-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const model = { endpoint: 'primary', tier: 'light', label: '合成端点', model: 'fake-light' } as const;
  const sourceFingerprint = 'e'.repeat(64);
  const context: SpaceContext = {
    resolve: async () => [],
    models: async () => ({ options: [model] }),
    prepare: async (view) => ({
      preview: { model, content: '测试选段', cost: '未知', proof: view.revision },
      sourceFingerprint,
      run: async () => ({
        answer: { facts: [], inferences: [], questions: [], summary: '整理', suggestion: '新词' },
        lineage: { sources: [] },
      }),
    }),
  };
  let store = new WorkspaceStore(root, context);
  let view = await store.create({ operationId: randomUUID(), idea: '访谈初稿' });
  const id = view.id;
  const body = '前面有旧词，然后结束';
  const command = async (value: unknown) =>
    store.command(id, { revision: view.revision, operationId: randomUUID(), command: value });
  view = await command({ type: 'save', draft: { body, questions: '谁确认', cursor: 1 } });
  const ask = {
    mode: 'rewrite',
    text: '修改选段',
    target: { endpoint: model.endpoint, tier: model.tier },
    refs: [],
    history: false,
    selection: { start: 3, end: 5 },
  };
  const generate = async () => {
    const input = { revision: view.revision, ask };
    const preview = await store.preview(id, input);
    return store.ask(id, { ...input, proof: preview.proof, operationId: randomUUID() }, new AbortController().signal);
  };
  view = await generate();
  const first = view.messages.at(-1);
  assert.equal(first?.role, 'assistant');
  assert.deepEqual(first.selection, { start: 3, end: 5, original: '旧词' });
  const draftRevision = view.draft.revision;
  view = await command({ type: 'save', draft: { body, questions: '谁确认', cursor: 5 } });
  assert.equal(view.draft.revision, draftRevision);
  store = new WorkspaceStore(root, context);
  assert.equal((await store.get(id)).messages.at(-1)?.role, 'assistant');
  assert.match(
    await readFile(path.join(root, 'state', 'workspaces', id + '.json'), 'utf8'),
    new RegExp(sourceFingerprint),
  );

  view = await generate();
  const second = view.messages.at(-1);
  view = await command({ type: 'adopt', messageId: first.id });
  assert.equal(view.draft.body, '前面有新词，然后结束');
  assert.equal(view.draft.questions, '谁确认');
  await assert.rejects(command({ type: 'adopt', messageId: second?.id }), { status: 409 });
  await assert.rejects(command({ type: 'adopt', messageId: first.id }), { status: 409 });
  assert.deepEqual(await store.get(id), view);

  const file = path.join(root, 'state', 'workspaces', id + '.json');
  const oldRecord = JSON.parse(await readFile(file, 'utf8')) as { messages: Array<{ lineage?: unknown }> };
  for (const message of oldRecord.messages) delete message.lineage;
  const oldBytes = JSON.stringify(oldRecord);
  await writeFile(file, oldBytes);
  const guarded = await new WorkspaceStore(root, context).get(id);
  assert.equal(guarded.blocked, true);
  assert.equal(guarded.draft.body, '');
  assert.deepEqual(guarded.messages, []);
  await assert.rejects(store.export(id, { revision: guarded.revision }), { status: 403 });
  assert.equal(await readFile(file, 'utf8'), oldBytes);
});

test('P2 backup restores old roots without migration and new workspaces with current permission checks', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-p2-backup-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = path.join(root, 'original');
  const older = path.join(root, 'old.json');
  const current = path.join(root, 'current.json');
  const restoredOld = path.join(root, 'restored-old');
  const restored = path.join(root, 'restored');
  await mkdir(data);
  const ref = { kind: 'meeting', id: randomUUID() } as const;
  let readable = true;
  const context: SpaceContext = {
    resolve: async (refs) =>
      refs.map((ref) => ({
        ref,
        title: '仅本机会议题名',
        excerpt: '本机记录',
        sendable: false,
        unavailable: !readable,
      })),
    models: async () => assert.fail('backup cannot read model settings'),
    prepare: async () => assert.fail('backup cannot call model'),
  };
  await exportWorkspace(data, older);
  await restoreWorkspace(older, restoredOld);
  assert.deepEqual(await new WorkspaceStore(restoredOld, context).list(), { items: [], warnings: [] });
  await assert.rejects(access(path.join(restoredOld, 'state', 'workspaces')), { code: 'ENOENT' });

  const store = new WorkspaceStore(data, context);
  const operationId = randomUUID();
  const view = await store.create({ operationId, ref });
  assert.equal(view.title, '仅本机会议题名');
  const exported = await store.export(view.id, { revision: view.revision });
  assert.equal(exported.title, '工作空间');
  assert.match(exported.markdown, /^# 工作空间\n/u);
  assert.match(exported.markdown, /另有 1 条参考来源仅限本机查看/u);
  assert.doesNotMatch(JSON.stringify(exported), /仅本机会议题名|本机记录/u);
  const relative = path.join('state', 'workspaces');
  await writeFile(path.join(data, relative, `.${view.id}.tmp`), 'partial file');
  await exportWorkspace(data, current);
  await restoreWorkspace(current, restored);
  assert.deepEqual(await readdir(path.join(restored, relative)), [view.id + '.json']);
  const revived = new WorkspaceStore(restored, context);
  assert.deepEqual(await revived.create({ operationId, ref }), view);
  readable = false;
  const restricted = await revived.get(view.id);
  assert.equal(restricted.blocked, true);
  assert.doesNotMatch(JSON.stringify(restricted), /仅本机会议题名|本机记录/u);
  await assert.rejects(revived.export(view.id, { revision: restricted.revision }), { status: 403 });
});

test('P2 reports corrupt and oversized files without changing their bytes or hiding healthy workspaces', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-p2-recovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const context: SpaceContext = {
    resolve: async () => [],
    models: async () => assert.fail('recovery cannot load model settings'),
    prepare: async () => assert.fail('recovery cannot prepare a model request'),
  };
  const store = new WorkspaceStore(root, context);
  const good = await store.create({ operationId: randomUUID(), idea: '健康记录' });
  const corrupt = randomUUID();
  const huge = randomUUID();
  const directory = path.join(root, 'state', 'workspaces');
  const damaged = path.join(directory, corrupt + '.json');
  const overflow = path.join(directory, huge + '.json');
  await writeFile(damaged, '{broken');
  await writeFile(overflow, Buffer.alloc(JSON_SCAN_BUDGET.fileBytes + 1, 'x'));
  const list = await store.list();
  assert.deepEqual(list.items, [{ id: good.id, title: good.title, updatedAt: good.updatedAt }]);
  assert.ok(list.warnings.length);
  await assert.rejects(store.get(huge), { status: 500 });
  await assert.rejects(store.create({ operationId: corrupt, idea: '不应该覆盖' }), { status: 500 });
  assert.equal(await readFile(damaged, 'utf8'), '{broken');
  assert.equal((await readFile(overflow)).length, JSON_SCAN_BUDGET.fileBytes + 1);
  const scan = await new RecoveryRegistry(root).scan();
  const issues = scan.items.filter((issue) => issue.kind === 'workspaces').map(({ reason }) => reason);
  assert.ok(issues.includes('parse'));
  assert.ok(issues.includes('read'));
});
