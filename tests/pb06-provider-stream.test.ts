import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LlmAttemptLedger, loadRouterConfig, ProviderRouter } from '../services/llm/provider-router.ts';
import { startFakeProvider } from './support/fake-llm.ts';

test('stream retries upstream rate limiting before delivery, preserves split UTF-8 and supports cancellation', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pb06-stream-'));
  for (const key of Object.keys(process.env)) if (/^(FMCG_LLM_|EMBEDDING_)/.test(key)) delete process.env[key];
  process.env.FMCG_DATA_DIR = root;
  process.env.FMCG_LLM_CONFIG_FILE = path.join(root, 'absent.env');
  const main = await startFakeProvider(() => ({ kind: 'status', status: 429 }));
  let stopEarly = false,
    calls = 0;
  const backup = createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    assert.equal(JSON.parse(Buffer.concat(body).toString()).stream, true);
    calls++;
    res.setHeader('content-type', 'text/event-stream');
    const frame = Buffer.from('data: ' + JSON.stringify({ choices: [{ delta: { content: '门店' } }] }) + '\r\n\r\n');
    const split = frame.indexOf(Buffer.from('门')) + 1;
    res.write(frame.subarray(0, split));
    setImmediate(() => {
      res.write(frame.subarray(split));
      if (!stopEarly) res.end('data: [DONE]\n\n');
    });
  });
  backup.listen(0, '127.0.0.1');
  await once(backup, 'listening');
  t.after(async () => {
    backup.closeAllConnections();
    await Promise.all([main.close(), new Promise<void>((resolve) => backup.close(() => resolve()))]);
    await rm(root, { recursive: true, force: true });
  });
  const config = loadRouterConfig(
    { baseUrl: main.url, apiKey: 'local-main', model: 'mock', source: 'env' },
    {
      FMCG_LLM_BACKUP_ENABLED: 'true',
      FMCG_LLM_BACKUP_BASE_URL: 'http://127.0.0.1:' + (backup.address() as AddressInfo).port + '/v1',
      FMCG_LLM_BACKUP_API_KEY: 'local-backup',
      FMCG_LLM_BACKUP_MODEL: 'mock',
    },
    {},
  );
  assert.ok(config);
  const provider = new ProviderRouter(config, new LlmAttemptLedger(root));
  const request = { system: 'local test', user: 'sample', maxOutputBytes: 1024 };
  const received = [];
  for await (const chunk of provider.stream(request)) received.push(chunk);
  assert.deepEqual(received, ['门店']);
  stopEarly = true;
  const controller = new AbortController();
  const stream = provider.stream({ ...request, signal: controller.signal });
  assert.equal((await stream.next()).value, '门店');
  controller.abort();
  await assert.rejects(stream.next());
  assert.equal(main.requests.length, 2);
  assert.equal(calls, 2);
});
