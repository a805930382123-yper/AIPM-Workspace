import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { LlmCompletion, LlmProvider } from '../services/llm/provider.ts';
import { BlueprintAiRuns } from '../services/product-blueprints/ai-runs.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import type { RawRecord } from '../services/raw/store.ts';

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb04-runs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const raws = new Map<string, RawRecord>();
  const rawStore = { get: async (id: string) => raws.get(id), list: async () => [...raws.values()] };
  const blueprints = new ProductBlueprintStore(
    root,
    rawStore,
    { get: async () => undefined, list: async () => [] },
    {
      get: async () => {
        throw Error('无工作事项');
      },
      list: async () => [],
    },
  );
  const { blueprint: created } = await blueprints.create({ title: '合成构想' });
  const { id } = created;
  const raw: RawRecord = {
    id: randomUUID(),
    title: '合成访问记录',
    body: '使用者每天手工清点。',
    sourceName: 'PB04',
    tags: [],
    sourceType: 'note',
    importedAt: new Date().toISOString(),
    status: 'unprocessed',
    bodySha256: 'a'.repeat(64),
  };
  raws.set(raw.id, raw);
  const { blueprint } = await blueprints.update(id, {
    baseRevision: created.revision,
    section: 'links',
    data: { rawIds: [raw.id], wikiIds: [], workItemIds: [] },
  });
  const request = { capability: 'extract_roles_pains', baseRevision: blueprint.revision, rawIds: [raw.id] };
  const runs = (providerFactory: () => Promise<LlmProvider | undefined>) =>
    new BlueprintAiRuns(root, (id) => blueprints.getForAi(id), rawStore, providerFactory);
  const item = {
    type: 'pain',
    references: [{ kind: 'raw', id: raw.id, quote: '每天手工清点' }],
    data: { text: '手工清点', kind: 'fact', severity: 'high' },
  };
  return { blueprints, raw, raws, id, runs, request, item };
}

test('PB04 stores one active round before sending and reopening it never issues a request', async (t) => {
  const f = await fixture(t);
  let sent!: () => void;
  let finish!: (result: LlmCompletion) => void;
  const entered = new Promise<void>((resolve) => {
    sent = resolve;
  });
  const completion = new Promise<LlmCompletion>((resolve) => {
    finish = resolve;
  });
  let calls = 0;
  const runs = f.runs(async () => ({
    name: 'fake',
    model: 'synthetic',
    async complete(request) {
      calls++;
      assert.equal(request.singleAttempt, true);
      sent();
      return completion;
    },
  }));
  const running = runs.start(f.id, f.request);
  try {
    await Promise.race([entered, running]);
    const [record] = await runs.list(f.id);
    assert.equal(record.status, 'running');
    assert.equal(record.input.raws?.[0].body, undefined);
    await assert.rejects(runs.start(f.id, f.request), { code: 'BLUEPRINT_AI_RUNNING' });

    const reopened = f.runs(async () => {
      throw Error('只读轮次不能查找模型');
    });
    const interrupted = await reopened.get(f.id, record.id);
    assert.equal(interrupted.status, 'interrupted');

    f.raws.delete(f.raw.id);
    assert.equal((await runs.get(f.id, record.id)).status, 'unavailable');
  } finally {
    finish({ text: JSON.stringify({ items: [f.item] }), finishReason: 'stop', bytes: 100 });
  }
  assert.equal((await running).status, 'unavailable');
  assert.equal(calls, 1);
});

test('PB04 preflight detects a saved revision change between projection and external send', async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const runs = f.runs(async () => {
    await f.blueprints.update(f.id, {
      section: 'context',
      baseRevision: f.request.baseRevision,
      data: { background: '期间人工改动', businessGoal: '', constraints: '' },
    });
    return {
      name: 'fake',
      model: 'synthetic',
      async complete() {
        calls++;
        throw Error('unexpected model request');
      },
    };
  });
  await assert.rejects(runs.start(f.id, f.request), { code: 'REVISION_CONFLICT' });
  assert.equal(calls, 0);
  const [failed] = await runs.list(f.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error.code, 'BLUEPRINT_AI_INPUT_CHANGED');
});

test('PB04 keeps historical excerpts when Raw stays readable and blocks adopting from edited evidence', async (t) => {
  const f = await fixture(t);
  const runs = f.runs(async () => ({
    name: 'fake',
    model: 'synthetic',
    async complete() {
      return { text: JSON.stringify({ items: [f.item] }), finishReason: 'stop', bytes: 100 };
    },
  }));
  const run = await runs.start(f.id, f.request);
  assert.equal(run.status, 'completed');
  assert.equal((await runs.requireCompleted(f.id, run.id)).items.length, 1);
  f.raws.set(f.raw.id, { ...f.raw, body: f.raw.body + '\n更新了使用情况。' });
  assert.equal((await runs.get(f.id, run.id)).status, 'completed');
  await assert.rejects(runs.requireCompleted(f.id, run.id), { code: 'BLUEPRINT_AI_SOURCE_CHANGED' });
});
