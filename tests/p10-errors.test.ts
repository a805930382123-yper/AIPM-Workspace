import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { readCollaboration } from '../services/collaboration/record.ts';
import { CollaborationStore } from '../services/collaboration/store.ts';
import type { CollaborationInput } from '../services/collaboration/types.ts';
import { LlmAttemptLedger, resolveRouterConfig } from '../services/llm/provider-router.ts';
import { StorageError } from '../services/storage/files.ts';
import { createSpaceContext } from '../services/workspaces/context.ts';
import type { SpaceSourceDependencies } from '../services/workspaces/sources.ts';
import { WorkspaceStore } from '../services/workspaces/store.ts';
import type { Ask } from '../services/workspaces/types.ts';

test('P10 workspace and collaboration retain safe model failure reasons and preserve attempt accounting', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'aipm-p10-errors-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const apiKey = 'synthetic-p10-credential';
  const upstreamMessage = 'synthetic-p10-upstream-message';
  const wireError = { error: { message: `${upstreamMessage} ${apiKey}，扣费说明和余额` } };
  const cases = [
    [401, 'SPACE_MODEL_AUTH_FAILED', /API Key.*访问权限/u],
    [403, 'SPACE_MODEL_AUTH_FAILED', /API Key.*访问权限/u],
    [429, 'SPACE_MODEL_RATE_LIMITED', /限制调用.*稍后重试/u],
    ['timeout', 'SPACE_MODEL_TIMEOUT', /响应超时.*重试/u],
    ['network', 'SPACE_MODEL_NETWORK_ERROR', /连接模型服务失败.*网络/u],
    ['wire-format', 'SPACE_MODEL_INVALID_REPLY', /答复.*无效/u],
    ['missing-answer', 'SPACE_MODEL_INVALID_REPLY', /答复.*无效/u],
    ['answer-format', 'SPACE_MODEL_INVALID_REPLY', /答复.*无效/u],
    [503, 'SPACE_MODEL_UNAVAILABLE', /模型调用失败/u],
  ] as const;
  let outcome: (typeof cases)[number][0] = 401;
  let sends = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'http://127.0.0.1:9/selected/v1/chat/completions');
    assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${apiKey}`);
    sends++;
    if (typeof outcome === 'number') return Response.json(wireError, { status: outcome });
    if (outcome === 'network') throw new TypeError(upstreamMessage);
    if (outcome === 'wire-format') return new Response(`${upstreamMessage} ${apiKey}`);
    if (outcome === 'missing-answer') return Response.json({ choices: [] });
    if (outcome === 'timeout') {
      await setTimeout(5_000, undefined, { signal: init.signal ?? undefined });
      assert.fail('expected synthetic abort from configured timeout');
    }
    return Response.json({ choices: [{ message: { content: JSON.stringify({ summary: upstreamMessage }) } }] });
  });

  const unused = async () => assert.fail('this fixture selects no sources');
  const sources: SpaceSourceDependencies = {
    visibility: { raw: unused, wiki: unused, work: unused, blueprint: unused, meeting: unused },
    news: { edition: unused },
    planner: { getLocal: unused },
    weeklyPlans: { readSnapshot: unused },
  };
  const ledger = new LlmAttemptLedger(root);
  const deps = {
    ...sources,
    llmAttempts: ledger,
    loadRouting: async () =>
      resolveRouterConfig(
        { baseUrl: 'http://127.0.0.1:9/selected/v1', model: 'synthetic-p10-model', apiKey, source: 'env' },
        {
          FMCG_LLM_TIMEOUT_MS: outcome === 'timeout' ? '50' : '5000',
          FMCG_LLM_BACKUP_ENABLED: 'true',
          FMCG_LLM_BACKUP_BASE_URL: 'http://127.0.0.1:9/unused/v1',
          FMCG_LLM_BACKUP_API_KEY: 'synthetic-p10-backup',
          FMCG_LLM_BACKUP_MODEL: 'synthetic-p10-backup-model',
        },
        {},
      ),
  };
  const make = () => {
    const spaces = new WorkspaceStore(root, createSpaceContext(deps), (id): Promise<number> => collab.modelCalls(id));
    const collab = new CollaborationStore(root, spaces, deps);
    return { spaces, collab };
  };
  const { spaces, collab } = make();
  const target = { endpoint: 'primary', tier: 'light' } as const;
  const ask: Ask = { mode: 'discuss', target, refs: [], text: '怎样核对月报？', history: false };
  const input: CollaborationInput = {
    text: '核对月报筛选和取数时间。',
    useDraft: false,
    useQuestions: false,
    useLastNote: false,
    kinds: ['brief'],
    perspectives: ['business'],
    refs: [],
    target: { method: 'model', model: target },
  };
  const confidential = /synthetic-p10-(?:credential|upstream-message)|扣费|余额/u;

  for (const [response, code, guidance] of cases) {
    await t.test(String(response), async () => {
      outcome = response;
      const previous = sends;
      const initial = await spaces.create({ operationId: randomUUID(), idea: '合成月报核对' });
      const preview = await spaces.preview(initial.id, { revision: initial.revision, ask });
      assert.equal(sends, previous);
      const confirmation = { revision: initial.revision, ask, proof: preview.proof, operationId: randomUUID() };
      let errorMessage = '';
      await assert.rejects(spaces.ask(initial.id, confirmation, new AbortController().signal), (error) => {
        assert.ok(error instanceof StorageError);
        assert.equal(error.code, code);
        assert.equal(error.status, 502);
        assert.equal(error.details, undefined);
        assert.match(error.message, guidance);
        assert.doesNotMatch(error.message, confidential);
        errorMessage = error.message;
        return true;
      });
      const latest = await spaces.get(initial.id);
      assert.equal(latest.calls, 1);
      assert.deepEqual(latest.messages, initial.messages);
      assert.deepEqual(latest.draft, initial.draft);
      await assert.rejects(spaces.ask(initial.id, confirmation, new AbortController().signal), { status: 409 });

      const request = { spaceRevision: latest.revision, input };
      const approved = await collab.preview(initial.id, request);
      assert.equal(sends, previous + 1);
      const operationId = randomUUID();
      await collab.execute(initial.id, { ...request, operationId, proof: approved.proof });
      for (let attempt = 0; attempt < 150; attempt++) {
        const run = (await collab.get(initial.id)).runs[0];
        if (run.items[0].status === 'failed') break;
        await setTimeout(20);
      }
      const refreshed = (await make().collab.get(initial.id)).runs[0];
      assert.equal(refreshed.resumable, true);
      assert.deepEqual(refreshed.items, [{ kind: 'brief', status: 'failed', error: errorMessage }]);
      const saved = await readCollaboration(root, initial.id);
      assert.equal(saved.runs[0].items[0].calls, 1);
      assert.equal(saved.runs[0].items[0].charged, false);
      assert.doesNotMatch(JSON.stringify(saved), confidential);
      assert.equal((await spaces.get(initial.id)).calls, 2);
      assert.equal(sends, previous + 2);
    });
  }
  const attempts = await ledger.read();
  assert.equal(attempts.endpoints.primary.attempts, cases.length * 2);
  assert.equal(attempts.endpoints.backup.attempts, 0);
  assert.equal(attempts.switches.length, 0);
});
