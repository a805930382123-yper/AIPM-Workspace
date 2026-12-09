import assert from 'node:assert/strict';
import { appendFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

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
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      const context = await browser.newContext({ viewport });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        const errors = [];
        const urls = [];
        const loadedScripts = [];
        const origin = 'http://127.0.0.1:' + port;
        await context.route('**/*', (route) =>
          new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
        );
        page.on('pageerror', (error) => errors.push(error.message));
        page.on('console', (message) => {
          if (message.type() === 'error') errors.push(message.text());
        });
        page.on('response', (response) => {
          if (response.request().resourceType() === 'script') loadedScripts.push(response);
          if (response.status() >= 400) errors.push(response.status() + ' ' + response.url());
          urls.push(new URL(response.url()).pathname + new URL(response.url()).search);
        });
        const summaryResponse = page.waitForResponse((r) => r.url() === origin + '/api/raw?summary=true');
        await page.goto(origin);
        const summary = await (await summaryResponse).json();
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
        assert.equal(urls.filter((u) => u === '/api/home/actions').length, 1);
        await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: /Raw/ }).click();
        const rawBody = await page.locator('.raw-body').innerText();
        assert.match(rawBody, /门店货架动销率同比提升/);
        assert.ok(urls.some((u) => /^\/api\/raw\/[a-f0-9-]{36}$/.test(u)));
        await page
          .getByRole('navigation', { name: '主导航' })
          .getByRole('button', { name: /Prompt/ })
          .click();
        await page.locator('.prompt-list-item').filter({ hasText: '快消分析 Prompt 2' }).first().click();
        await page.locator('.prompt-secondary summary').filter({ hasText: '场景、要求与相关 Wiki' }).click();
        await page.getByRole('button', { name: '打开 Wiki ›' }).click();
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
        assert.deepEqual(errors, []);
        console.log(
          JSON.stringify({
            edge: browser.version(),
            viewport,
            firstLoadJsBytes,
            homeActions: 1,
            tableCells: 180,
            scrollFrameP95ms: frameDeltas[28],
            errors,
          }),
        );
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
}
