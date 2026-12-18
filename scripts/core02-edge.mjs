import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = await mkdtemp(path.join(os.tmpdir(), 'core02-edge-'));
for (const key of Object.keys(process.env)) if (/^(FMCG_LLM_|EMBEDDING_)/.test(key)) delete process.env[key];
Object.assign(process.env, {
  FMCG_DATA_DIR: root,
  FMCG_LLM_CONFIG_FILE: path.join(root, 'absent.env'),
  FMCG_PORT: '0',
});
const { seedDataset, SCALES } = await import('./bench-opt-seed.mts');
await seedDataset(root, { ...SCALES[0], meetings: 2, raws: 4, wikis: 3 });
let streaming = 0;
const mock = createServer(async (req, res) => {
  const parts = [];
  for await (const part of req) parts.push(part);
  const input = JSON.parse(Buffer.concat(parts).toString());
  if (!input.stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] }));
    return;
  }
  const payload = JSON.parse(input.messages.at(-1).content),
    wiki = payload.wiki[0],
    chunk = wiki.chunks?.[0],
    body = chunk?.rawText ?? wiki.body,
    quote = body.trim().slice(0, 12);
  const start = (chunk?.startOffset ?? 0) + body.indexOf(quote);
  streaming++;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const row of [
    { citations: { id: 'c1', kind: 'wiki', recordId: wiki.id, quote, start, end: start + quote.length } },
    { sections: { kind: 'fact', text: '测试依据 ' + quote, citationIds: ['c1'] } },
  ]) {
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify(row) + '\n' } }] }) + '\n\n');
    await delay(150);
  }
  res.end('data: [DONE]\n\n');
});
mock.listen(0, '127.0.0.1');
await once(mock, 'listening');
const server = fork('server/index.ts', ['--production'], {
  silent: true,
  env: {
    ...process.env,
    FMCG_LLM_BASE_URL: 'http://127.0.0.1:' + mock.address().port + '/v1',
    FMCG_LLM_MODEL: 'offline',
    FMCG_LLM_API_KEY: 'core02-fixture',
  },
  execArgv: ['--import', 'tsx', '--import', new URL('./core02-edge-port.mjs', import.meta.url).href],
});
server.stdout.resume();
server.stderr.pipe(process.stderr);
const exit = once(server, 'exit');
let browser;
try {
  const [ready] = await Promise.race([
    once(server, 'message'),
    exit.then(() => {
      throw Error('server exited');
    }),
  ]);
  const origin = 'http://127.0.0.1:' + ready.port;
  const { chromium } = createRequire(import.meta.url)(
    path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'),
  );
  browser = await chromium.launch({ channel: 'msedge', proxy: { server: 'http://127.0.0.1:1', bypass: '127.0.0.1' } });
  for (const [idx, viewport] of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ].entries()) {
    const ctx = await browser.newContext({ viewport, serviceWorkers: 'block' });
    const externalRequests = [];
    const httpErrors = [];
    const pageErrors = [];
    const consoleErrors = [];
    await ctx.route('**/*', (route) => {
      const url = route.request().url();
      if (new URL(url).origin === origin) return route.continue();
      externalRequests.push(url);
      return route.abort();
    });
    const page = await ctx.newPage();
    page.on('response', (r) => {
      if (r.status() >= 400) httpErrors.push(r.status() + ' ' + new URL(r.url()).pathname);
    });
    page.on('pageerror', (e) => pageErrors.push(e.message));
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.setDefaultTimeout(12000);
    await page.addInitScript(() => {
      const original = globalThis.fetch.bind(globalThis);
      globalThis.fetch = async (...args) => {
        const r = await original(...args);
        if (r.headers.get('content-type')?.includes('x-ndjson') && r.url.endsWith('/api/knowledge/answers'))
          void r
            .clone()
            .text()
            .then((t) => (globalThis.observedAnswer = t));
        return r;
      };
    });
    const scripts = [];
    const recordScript = (r) => {
      if (r.request().resourceType() === 'script') scripts.push(r);
    };
    page.on('response', recordScript);
    await page.goto(origin);
    await page.locator('.home-pipeline-stages').waitFor();
    await page.waitForLoadState('networkidle');
    page.off('response', recordScript);
    const firstLoadJsBytes = (await Promise.all(scripts.map(async (r) => (await r.body()).length))).reduce(
      (total, size) => total + size,
      0,
    );
    const nav = page.getByRole('navigation', { name: '主导航' });
    await nav.waitFor();
    await page.waitForLoadState('networkidle');
    await page.keyboard.press('Control+k');
    await page.getByLabel('搜索工作区').fill('快消渠道主题 1');
    await page.getByRole('button', { name: 'Wiki · 快消渠道主题 1' }).click();
    await page.locator('.source-inspector pre').waitFor();
    await page.keyboard.press('Escape');
    await nav.getByRole('button', { name: /知识库/ }).click();
    await page.locator('#wiki-tab-ask').click();
    await page.locator('.wiki-question textarea').first().fill('快消渠道主题 1');
    const wire = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/api/knowledge/answers'),
    );
    await page.getByRole('button', { name: '提问', exact: true }).click();
    const response = await wire;
    assert.equal(response.status(), 200);
    await page.waitForFunction(() => !!globalThis.observedAnswer);
    const events = (await page.evaluate(() => globalThis.observedAnswer))
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s));
    assert.ok(
      events.some((e) => e.type === 'section'),
      JSON.stringify(events).slice(-2000),
    );
    assert.equal(events.at(-1).answer.status, 'completed');
    await page
      .locator('.wiki-question button')
      .filter({ hasText: /快消渠道主题.*v\d/ })
      .first()
      .click();
    await page.locator('.source-inspector mark').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.wiki-question textarea').first().inputValue(), '快消渠道主题 1');
    await nav.getByRole('button', { name: /会议/ }).click();
    await page
      .locator('.meeting-row')
      .filter({ hasText: '区域经营例会 ' + idx })
      .click();
    page.once('dialog', async (d) => {
      assert.match(d.message(), /M04/);
      await d.dismiss();
    });
    await page.getByRole('button', { name: '转为工作事项' }).click();
    page.once('dialog', async (d) => {
      assert.match(d.message(), /M04/);
      await d.accept();
    });
    const created = page.waitForResponse((r) => r.url().endsWith('/minute-work'));
    await page.getByRole('button', { name: '转为工作事项' }).click();
    const done = await created;
    assert.equal(done.status(), 200, await done.text());
    const { id } = await done.json();
    const work = await (await fetch(origin + '/api/work-items/' + id)).json();
    assert.equal(work.rawIds.length, 1);
    const raw = await (await fetch(origin + '/api/raw/' + work.rawIds[0])).json();
    assert.equal(raw.origin.processing_policy, 'meeting_local_only');
    const denied = await fetch(origin + '/api/raw/' + work.rawIds[0] + '?inspector=true');
    assert.equal(denied.status, 403);
    const summary = await (await fetch(origin + '/api/workspace/search-summary')).json();
    assert.deepEqual([...new Set(summary.map((row) => row.kind))].sort(), [
      'blueprint',
      'meeting',
      'prompt',
      'raw',
      'week',
      'wiki',
      'work',
    ]);
    assert.ok(!summary.some((row) => row.id === work.rawIds[0] || row.id === id));
    assert.equal((await fetch(origin + '/api/workspace/inspect-work/' + id)).status, 403);
    for (const errors of [pageErrors, consoleErrors, httpErrors, externalRequests]) assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        viewport,
        firstLoadJsBytes,
        edge: browser.version(),
        sections: events.filter((e) => e.type === 'section').length,
        drawer: true,
        m04: true,
        pageErrors,
        consoleErrors,
        httpErrors,
        externalRequests,
        realModelRequests: 0,
      }),
    );
    await ctx.close();
  }
  assert.equal(streaming, 2);
} finally {
  await browser?.close();
  server.kill();
  await exit;
  mock.closeAllConnections();
  mock.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
