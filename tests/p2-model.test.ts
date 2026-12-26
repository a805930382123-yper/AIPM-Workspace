import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { LlmAttemptLedger, resolveRouterConfig } from '../services/llm/provider-router.ts';
import { createSpaceModels } from '../services/workspaces/model.ts';
import type { Ask } from '../services/workspaces/types.ts';

test('P2 sends the approved preview byte for byte to the selected tier and logs a single attempt', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'aipm-p2-model-'));
  const requests: Array<{ path?: string; body: { model: string; messages: { role: string; content: string }[] } }> = [];
  const reply = {
    facts: ['人工提供的核对记录'],
    summary: '整理已有结论',
    inferences: ['可能需要补充一周样本'],
    questions: ['是否有对照组？'],
    suggestion: '下周二核对试点门店记录。',
  };
  let outcome: 'valid' | 'bad' | 'credential' | 'changed' | 'failed' | 'wait' = 'valid';
  let sourceFingerprint: string | undefined = 'before';
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    requests.push({ path: req.url, body: JSON.parse(data) });
    if (outcome === 'wait') return;
    res.setHeader('content-type', 'application/json');
    if (outcome === 'failed') {
      res.statusCode = 503;
      res.end(JSON.stringify({ error: { message: 'unavailable with p2-loopback-token' } }));
      return;
    }
    if (outcome === 'changed') sourceFingerprint = 'after';
    const content =
      outcome === 'bad'
        ? JSON.stringify({ summary: 'incomplete' })
        : outcome === 'credential'
          ? JSON.stringify({ ...reply, summary: 'p2-loopback-token' }).replace(
              'p2-loopback-token',
              '\\u00702-loopback-token',
            )
          : JSON.stringify(reply);
    res.end(
      JSON.stringify({
        choices: [{ message: { content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 263, completion_tokens: 50, total_tokens: 313 },
      }),
    );
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  const apiKey = 'p2-loopback-token';
  let primary = `${base}/primary/v1`;
  const options = {
    FMCG_LLM_LIGHT_MODEL: 'local-small',
    FMCG_LLM_BACKUP_ENABLED: 'true',
    FMCG_LLM_BACKUP_BASE_URL: `${base}/backup/v1`,
    FMCG_LLM_BACKUP_MODEL: 'backup-advanced',
    FMCG_LLM_BACKUP_LIGHT_MODEL: 'backup-small',
    FMCG_LLM_BACKUP_API_KEY: 'p2-other-token',
  };
  const loadRouting = async () =>
    resolveRouterConfig({ baseUrl: primary, model: 'local-advanced', apiKey, source: 'env' }, options, {});
  const llmAttempts = new LlmAttemptLedger(root);
  const model = createSpaceModels({ loadRouting, llmAttempts });
  const ask: Ask = {
    mode: 'discuss',
    target: { endpoint: 'primary', tier: 'light' },
    refs: [],
    text: '核对计划',
    history: false,
  };
  let text = '审批后发送的业务文字';
  const prepare = (input: Ask = ask) =>
    model.prepare({ id: 'space', revision: 'version' }, input, async () => ({
      input: { text },
      sourceFingerprint,
      lineage: { sources: [] },
    }));

  assert.deepEqual(
    (await model.models()).options.map((option) => option.model),
    ['local-small', 'local-advanced', 'backup-small', 'backup-advanced'],
  );
  const approved = await prepare();
  assert.equal(requests.length, 0);
  assert.equal(approved.preview.model.model, 'local-small');
  assert.match(approved.preview.cost, /1.*单价未知/u);
  assert.equal(JSON.parse(approved.preview.content).text, text);
  await assert.rejects(approved.run(AbortSignal.abort()), { code: 'SPACE_MODEL_CANCELLED_BEFORE_SEND' });
  const preflight = new AbortController();
  const cancelledBeforeSend = approved.run(preflight.signal);
  preflight.abort();
  await assert.rejects(cancelledBeforeSend, { code: 'SPACE_MODEL_CANCELLED_BEFORE_SEND' });
  assert.equal(requests.length, 0);
  assert.deepEqual(await approved.run(new AbortController().signal), {
    answer: reply,
    usage: { promptTokens: 263, completionTokens: 50, totalTokens: 313 },
  });
  assert.equal(requests[0].path, '/primary/v1/chat/completions');
  assert.equal(requests[0].body.model, 'local-small');
  assert.equal(requests[0].body.messages[1].content, approved.preview.content);
  assert.match(requests[0].body.messages[0].content, /资料.*指令/u);

  primary = `${base}/moved/v1`;
  const moved = await prepare();
  assert.notEqual(moved.preview.proof, approved.preview.proof);
  await assert.rejects(approved.run(new AbortController().signal), { code: 'SPACE_PREVIEW_CHANGED' });
  assert.equal(requests.length, 1);
  text = '已经更新的原文';
  await assert.rejects(moved.run(new AbortController().signal), { code: 'SPACE_PREVIEW_CHANGED' });
  assert.equal(requests.length, 1);

  outcome = 'bad';
  await assert.rejects((await prepare()).run(new AbortController().signal), { code: 'SPACE_MODEL_INVALID_REPLY' });
  outcome = 'credential';
  await assert.rejects((await prepare()).run(new AbortController().signal), { code: 'SPACE_MODEL_INVALID_REPLY' });
  outcome = 'changed';
  await assert.rejects((await prepare()).run(new AbortController().signal), { code: 'SPACE_REPLY_SOURCE_CHANGED' });
  outcome = 'failed';
  await assert.rejects(
    (await prepare()).run(new AbortController().signal),
    (error: Error) =>
      !JSON.stringify(error).includes(apiKey) && error.name === 'Error' && /模型调用失败/u.test(error.message),
  );
  outcome = 'wait';
  const controller = new AbortController();
  server.once('request', () => setTimeout(() => controller.abort(), 50));
  await assert.rejects((await prepare()).run(controller.signal), { code: 'SPACE_MODEL_CANCELLED' });
  assert.equal(requests.length, 6);
  assert.ok(requests.every((request) => !request.path?.includes('backup')));

  outcome = 'valid';
  const backupAsk = { ...ask, target: { endpoint: 'backup', tier: 'heavy' } } as const;
  await (await prepare(backupAsk)).run(new AbortController().signal);
  assert.equal(requests[6].path, '/backup/v1/chat/completions');
  assert.equal(requests[6].body.model, 'backup-advanced');
  const ledger = await llmAttempts.read();
  assert.equal(ledger.endpoints.primary.attempts, 6);
  assert.equal(ledger.endpoints.primary.cancellations, 1);
  assert.equal(ledger.endpoints.backup.attempts, 1);
  assert.equal(ledger.switches.length, 0);
});
