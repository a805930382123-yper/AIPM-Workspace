import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const brief = '为门店店长设计缺货登记与复核工具，帮助交接班时检查未解决的缺货问题。';
const rows = [
  [
    'positioning',
    {
      oneLiner: '门店缺货跟进',
      background: '交班时需复核缺货登记',
      businessGoal: '明确复核责任',
      constraints: '仅限门店',
    },
  ],
  [
    'persona',
    { id: 'new:p', name: '店长', side: 'internal', relations: ['user'], profile: '交班负责人', frequency: '每日' },
  ],
  ['scenario', { id: 'new:s', personaId: 'new:p', when: '交班时', task: '核对缺货登记', outcome: '明确待跟进记录' }],
  [
    'pain',
    {
      id: 'new:pain',
      text: '交接时可能遗漏缺货记录',
      kind: 'inference',
      severity: 'medium',
      personaId: 'new:p',
      scenarioId: 'new:s',
    },
  ],
  ['module', { id: 'new:m', name: '交班复核' }],
  [
    'feature',
    {
      id: 'new:f',
      moduleId: 'new:m',
      title: '缺货复核',
      valueIds: [],
      description: '检查登记记录',
      priority: 'must',
      phase: 'mvp',
      wontReason: '',
      userStory: '店长核对未完成事项',
      trigger: '换班',
      interactionFlow: ['选择记录', '复核'],
      businessRules: ['复核时保留原始登记'],
      edgeCases: ['无记录时展示空列表'],
    },
  ],
  [
    'flow',
    {
      id: 'new:g',
      name: '门店交班',
      nodes: [
        { id: 'a', label: '登记缺货', featureIds: ['new:f'], painIds: ['new:pain'] },
        { id: 'b', label: '交班复核' },
      ],
      edges: [{ from: 'a', to: 'b' }],
    },
  ],
  ['boundary', { id: 'new:b', name: '系统边界', description: '采购审批在系统外完成' }],
  ['question', { text: '交班复核由谁负责？' }],
];
const temp = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb06-edge-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(FMCG_LLM_|EMBEDDING_)/.test(key)));
const calls = [];
const mock = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const request = JSON.parse(Buffer.concat(chunks).toString());
  const input = JSON.parse(request.messages.find((m) => m.role === 'user').content);
  const proposals = input.target
    ? [['feature', { id: input.target.id, acceptanceCriteria: ['交班清单可逐条复核'] }]]
    : rows;
  calls.push({ capability: input.capability, stream: request.stream });
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const [kind, data] of proposals) {
    res.write(
      'data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify({ kind, data }) + '\n' } }] }) + '\n\n',
    );
    await delay(50);
  }
  res.end('data: [DONE]\n\n');
});
mock.listen(0, '127.0.0.1');
await once(mock, 'listening');
const child = fork('server/index.ts', ['--production'], {
  env: {
    ...env,
    FMCG_HOST: '127.0.0.1',
    FMCG_PORT: '0',
    FMCG_DATA_DIR: temp,
    FMCG_LLM_CONFIG_FILE: path.join(temp, 'absent.env'),
    FMCG_LLM_BASE_URL: 'http://127.0.0.1:' + mock.address().port + '/v1',
    FMCG_LLM_MODEL: 'pb06-mock',
    FMCG_LLM_API_KEY: 'test-only-loopback',
  },
  silent: true,
  execArgv: ['--import', 'tsx', '--import', new URL('./bench-opt-probe.mjs', import.meta.url).href],
});
child.stdout.resume();
child.stderr.pipe(process.stderr);
const exit = once(child, 'exit');
let browser;
try {
  const [ready] = await Promise.race([
    once(child, 'message'),
    exit.then(([code]) => {
      throw Error('server exit ' + code);
    }),
  ]);
  const origin = 'http://127.0.0.1:' + ready.port;
  const { chromium } = createRequire(import.meta.url)(
    process.env.PB06_PLAYWRIGHT ||
      path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'),
  );
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    await page.goto(origin);
    await page
      .getByRole('navigation', { name: '主导航' })
      .getByRole('button', { name: /产品构想/ })
      .click();
    await page.getByLabel('想法或调研需求').fill(brief);
    const start = performance.now();
    await page.getByRole('button', { name: '生成构想草稿' }).click();
    await page.getByRole('heading', { name: /草稿差异/ }).waitFor();
    const firstItemMs = Math.round(performance.now() - start);
    await page.getByText('生成完成，可核对并采纳').waitFor();
    const completeMs = Math.round(performance.now() - start);
    const groups = await page.getByRole('button', { name: '勾选本区' }).all();
    assert.equal(groups.length, rows.length);
    for (const group of groups) await group.click();
    const adopted = page.waitForResponse((r) => r.url().endsWith('/adopt-batch'));
    await page.getByRole('button', { name: /采纳所选草稿/ }).click();
    const response = await adopted;
    const payload = await response.json();
    assert.equal(response.status(), 200, JSON.stringify(payload));
    assert.equal(payload.detail.blueprint.pains.filter((p) => p.kind === 'fact').length, 0);
    await page.getByRole('button', { name: '登记缺货' }).click();
    assert.equal(await page.locator('.pb-linked').count(), 2);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '导出 PRD' }).click();
    const prd = await readFile(await (await download).path(), 'utf8');
    assert.match(prd, /flowchart TD/);
    assert.match(prd, /缺货复核/);
    const exportMs = Math.round(performance.now() - start);
    await page
      .locator('#canvas-section-0 label')
      .filter({ hasText: '业务目标' })
      .locator('textarea')
      .fill('交班时逐条复核');
    const save = page.waitForResponse(
      (r) => r.request().method() === 'PUT' && r.url().includes('/api/product-blueprints/'),
    );
    await page.keyboard.press('Control+s');
    assert.equal((await save).status(), 200);
    await page.reload();
    await page.getByText('已恢复上次草稿').waitFor();
    assert.equal(
      await page.locator('#canvas-section-0 label').filter({ hasText: '业务目标' }).locator('textarea').inputValue(),
      '交班时逐条复核',
    );
    await page.getByLabel('深化目标').selectOption({ label: '缺货复核' });
    await page.getByRole('button', { name: '深化选中部分' }).click();
    await page.getByText('生成完成，可核对并采纳').waitFor();
    await page.getByRole('button', { name: '勾选本区' }).click();
    const refined = page.waitForResponse((r) => r.url().endsWith('/adopt-batch'));
    await page.getByRole('button', { name: /采纳所选草稿/ }).click();
    const updated = await (await refined).json();
    assert.deepEqual(updated.detail.blueprint.features[0].acceptanceCriteria, ['交班清单可逐条复核']);
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        viewport,
        edge: browser.version(),
        firstItemMs,
        completeMs,
        exportMs,
        checkedGroups: groups.length,
        facts: 0,
        errors,
      }),
    );
    await context.close();
  }
  assert.deepEqual(
    calls.filter((call) => call.stream).map((call) => call.capability),
    ['synthesize_draft', 'refine_section', 'synthesize_draft', 'refine_section'],
  );
  console.log(JSON.stringify({ mockCalls: calls }));
} finally {
  await browser?.close();
  child.kill();
  await exit;
  mock.closeAllConnections();
  mock.close();
  await rm(temp, { recursive: true, force: true });
}
