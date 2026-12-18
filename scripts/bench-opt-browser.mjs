import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function seedSmokeTable(root) {
  const row = (cells) => '| ' + cells.join(' | ') + ' |';
  const cells = Array.from({ length: 6 }, (_, i) => '列' + i);
  const rows = Array.from({ length: 30 }, (_, i) => row(cells.map((c) => c + ' 行' + i)));
  await appendFile(
    path.join(root, 'knowledge/wiki/22222222-0000-4000-8000-000000000003.md'),
    ['', '## 深度整理笔记', row(cells), row(cells.map(() => '---')), ...rows, ''].join('\n'),
  );
}

export async function smokeEdge(port) {
  const require = createRequire(import.meta.url);
  const { chromium } = require(
    process.env.OPT01_PLAYWRIGHT ||
      path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'),
  );
  // A native profile avoids the focus emulation Playwright applies to its own pages.
  const profile = await mkdtemp(path.join(os.tmpdir(), 'aipm-perf01-edge-'));
  const executable =
    process.env.OPT01_EDGE_EXECUTABLE ??
    (process.platform === 'win32'
      ? path.join(process.env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe')
      : process.platform === 'darwin'
        ? '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
        : 'microsoft-edge');
  const edge = spawn(
    executable,
    [
      '--user-data-dir=' + profile,
      '--remote-debugging-port=0',
      '--headless=new',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-background-timer-throttling',
      '--disable-component-update',
      '--disable-sync',
      '--proxy-server=http://127.0.0.1:1',
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true },
  );
  const exit = once(edge, 'exit');
  let browser;
  let browserSession;
  try {
    const debuggingPort = await Promise.race([
      (async () => {
        for (let i = 0; i < 100; i++) {
          const endpoint = await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
          const port = Number(endpoint.split('\n')[0]);
          if (port) return port;
          await delay(100);
        }
        throw new Error('Edge debugging port did not become ready');
      })(),
      exit.then(() => {
        throw new Error('Edge exited before it was ready');
      }),
    ]);
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + debuggingPort, { noDefaults: true });
    browserSession = await browser.newBrowserCDPSession();
    const [context] = browser.contexts();
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      const page = await context.newPage();
      let background;
      try {
        await page.setViewportSize(viewport);
        page.setDefaultTimeout(15000);
        const pageErrors = [];
        const consoleErrors = [];
        const httpErrors = [];
        const externalRequests = [];
        const responses = [];
        const requests = [];
        const loadedScripts = [];
        const origin = 'http://127.0.0.1:' + port;
        const routePath = (url) => new URL(url).pathname + new URL(url).search;
        await context.route('**/*', (route) => {
          const url = route.request().url();
          if (new URL(url).origin === origin) return route.continue();
          externalRequests.push(url);
          return route.abort();
        });
        page.on('pageerror', (error) => pageErrors.push(error.message));
        page.on('console', (message) => {
          if (message.type() === 'error') consoleErrors.push(message.text());
        });
        page.on('request', (request) => requests.push(routePath(request.url())));
        page.on('response', (response) => {
          if (response.request().resourceType() === 'script') loadedScripts.push(response);
          if (response.status() >= 400) httpErrors.push(response.status() + ' ' + routePath(response.url()));
          responses.push(routePath(response.url()));
        });
        const wikiPreview = '/api/wiki?summary=true&limit=4';
        const [summaryResponse, previewResponse] = await Promise.all([
          page.waitForResponse((r) => r.url() === origin + '/api/raw?summary=true'),
          page.waitForResponse((r) => r.url() === origin + wikiPreview),
          page.goto(origin),
        ]);
        const summary = await summaryResponse.json();
        assert.ok(
          summary.items.length > 0 &&
            summary.items.every((item) => Number.isInteger(item.bodyLength) && !('body' in item)),
        );
        await page.locator('.home-pipeline-stages').waitFor();
        await page.waitForLoadState('networkidle');
        const firstLoadJsBytes = (await Promise.all(loadedScripts.map(async (r) => (await r.body()).length))).reduce(
          (total, size) => total + size,
          0,
        );
        assert.equal(responses.filter((u) => u === '/api/home/today').length, 1);
        for (const events of [requests, responses]) {
          assert.equal(events.filter((u) => u === '/api/wiki').length, 0);
          assert.equal(events.filter((u) => u === wikiPreview).length, 1);
        }
        const previewBytes = await previewResponse.body();
        assert.ok(previewBytes.length <= 32_768);
        const preview = JSON.parse(previewBytes).items;
        assert.equal(preview.length, 4);
        assert.ok(preview.every((item) => !('body' in item)));
        await page.getByRole('tab', { name: '最近知识' }).click();
        const recent = page.locator('.recent-panel [role="tabpanel"]:visible .recent-row');
        await recent.nth(3).waitFor();
        assert.deepEqual(
          await recent.locator('b').allTextContents(),
          preview.map(({ title }) => title),
        );

        const candidateRoute = '/api/automation/candidates';
        const candidateCount = () => requests.filter((url) => url === candidateRoute).length;
        assert.ok(candidateCount() >= 1);
        background = await context.newPage();
        await background.bringToFront();
        await page.waitForFunction(() => globalThis.document.visibilityState === 'hidden', undefined, { polling: 50 });
        const beforeHidden = candidateCount();
        await background.waitForTimeout(9000);
        assert.equal(candidateCount(), beforeHidden);
        const resumed = page.waitForRequest((r) => r.url() === origin + candidateRoute);
        await page.bringToFront();
        await page.waitForFunction(() => globalThis.document.visibilityState === 'visible');
        await resumed;
        await page.waitForTimeout(500);
        assert.equal(candidateCount(), beforeHidden + 1);

        const [wikiList, wikiDetail] = await Promise.all([
          page.waitForResponse((r) => r.url() === origin + '/api/wiki?summary=true'),
          page.waitForResponse((r) => r.url() === origin + '/api/wiki/' + preview[0].id),
          recent.first().click(),
        ]);
        assert.ok((await wikiList.json()).items.every((item) => !('body' in item)));
        assert.ok((await wikiDetail.json()).body);
        await page.locator('.wiki-detail .formal-note-reader').waitFor();
        await page.bringToFront();
        await page.waitForFunction(() => globalThis.document.visibilityState === 'visible', undefined, { polling: 50 });
        await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: /Raw/ }).click();
        const rawBody = await page.locator('.raw-body').innerText();
        assert.match(rawBody, /门店货架动销率同比提升/);
        assert.ok(responses.some((u) => /^\/api\/raw\/[a-f0-9-]{36}$/.test(u)));
        await page
          .getByRole('navigation', { name: '主导航' })
          .getByRole('button', { name: /Prompt/ })
          .click();
        await page
          .locator('.prompt-list-item')
          .filter({ has: page.getByText('快消分析 Prompt 2', { exact: true }) })
          .click();
        await page.locator('.prompt-secondary summary').filter({ hasText: '场景、要求与相关 Wiki' }).click();
        await page.getByRole('button', { name: '打开 Wiki ›' }).click();
        await page.getByRole('dialog', { name: '来源预览' }).getByRole('button', { name: '直达所在页面' }).click();
        await page.locator('.wiki-detail h2').filter({ hasText: '快消渠道主题 2' }).waitFor();
        const table = page.locator('.formal-note-reader table');
        await table.waitFor();
        assert.equal(await table.locator('td').count(), 180);
        const frameDeltas = await table.evaluate(async (tableElement) => {
          const samples = [];
          let last = performance.now();
          for (let i = 0; i < 30; i++) {
            tableElement.rows[i].scrollIntoView({ block: 'center' });
            const next = await new Promise(globalThis.requestAnimationFrame);
            samples.push(next - last);
            last = next;
          }
          return samples.sort((a, b) => a - b);
        });
        for (const errors of [pageErrors, consoleErrors, httpErrors, externalRequests]) assert.deepEqual(errors, []);
        console.log(
          JSON.stringify({
            edge: browser.version(),
            viewport,
            firstLoadJsBytes,
            homeToday: 1,
            wikiPreviewBytes: previewBytes.length,
            hiddenMs: 9000,
            hiddenCandidateRequests: 0,
            resumeCandidateRequests: 1,
            tableCells: 180,
            scrollFrameP95ms: frameDeltas[28],
            pageErrors,
            consoleErrors,
            httpErrors,
            externalRequests,
            realModelRequests: 0,
          }),
        );
      } finally {
        await background?.close();
        await page.close();
        await context.unrouteAll({ behavior: 'wait' });
      }
    }
  } finally {
    try {
      await browserSession?.send('Browser.close').catch(() => undefined);
      await browser?.close();
      if (edge.exitCode === null && !browserSession) edge.kill();
      await exit;
    } finally {
      await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    }
  }
}
