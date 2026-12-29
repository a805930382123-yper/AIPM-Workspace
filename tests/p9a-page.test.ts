import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';
import { renderDemoPage } from '../services/collaboration/demo-page.ts';
import type { DemoMode } from '../services/collaboration/demo-types.ts';

async function openPage(mode: DemoMode, steps = ['第一步', '第二步']) {
  const html = await renderDemoPage({ mode, steps });
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => {
    throw error;
  });
  const { window } = new JSDOM(html, { virtualConsole, runScripts: 'dangerously' });
  const { document } = window;
  document.addEventListener('submit', () => assert.fail('离线交互需要兼容仅允许脚本的沙箱，不依赖表单提交'));
  return {
    document,
    html,
    text: (id: string) => document.getElementById(id)!.textContent,
    click: (selector: string) => document.querySelector<HTMLElement>(selector)!.click(),
    select(name: string, value: string) {
      const select = document.querySelector<HTMLSelectElement>(`select[name="${name}"]`)!;
      select.value = value;
      select.dispatchEvent(new window.Event('change', { bubbles: true }));
    },
  };
}

test('P9a 月报从采购行计算两期金额，换月保留筛选，失效时清除旧结果', async () => {
  const page = await openPage('monthly');
  const run = () => page.click('#run-demo');
  run();
  assert.equal(page.text('current-total'), '7,080.00 元');
  assert.equal(page.text('comparison-total'), '6,320.00 元');
  assert.match(page.text('report-tables'), /供应商汇总.*青禾食品4,680.004,320.00/);
  assert.match(page.text('report-tables'), /RT-1101\/1饮料青禾食品-120.00/);

  page.select('category', 'beverage');
  page.select('supplier', 'qinghe');
  page.select('period', '2026-10');
  assert.equal(page.text('current-total'), '');
  run();
  assert.equal(page.text('current-period'), '本期 2026-10');
  assert.equal(page.text('comparison-period'), '比较期 2026-09');
  assert.equal(page.text('current-total'), '4,320.00 元');
  assert.equal(page.text('comparison-total'), '3,190.00 元');
  assert.doesNotMatch(page.text('report-tables'), /山屿商贸|零食/);

  page.select('period', '2026-12');
  run();
  assert.match(page.text('report-message'), /尚未关账.*改选已关账月份/);
  assert.equal(page.text('comparison-total'), '');
  assert.equal(page.text('report-tables'), '');

  page.select('period', '2026-11');
  run();
  assert.equal(page.text('current-total'), '4,680.00 元');
  page.select('organization', 'restricted');
  run();
  assert.match(page.text('report-message'), /组织未授权.*请选择/);
  assert.equal(page.text('current-total'), '');
  assert.equal(page.text('report-tables'), '');
  assert.equal(page.text('report-snapshot'), '');

  page.click('#restart');
  run();
  assert.equal(page.text('current-total'), '7,080.00 元');
  assert.match(page.text('story-steps'), /第一步第二步/);
});

test('P9a 区分新鲜零库存、快照过期与缺失，备注限定在当次样例', async () => {
  const page = await openPage('stock');
  const query = () => page.click('#run-demo');
  const note = page.document.querySelector<HTMLTextAreaElement>('#verification-note')!;
  query();
  assert.equal(page.text('available-quantity'), '0 件');
  assert.equal(page.text('snapshot-time'), '09:52');
  assert.equal(page.text('reported-time'), '09:54');
  assert.match(page.text('stock-message'), /可能缺货/);
  assert.match(page.text('stock-record'), /货架实物数量待门店回填/);
  note.value = '核实是否上架 <b>备注</b>';
  page.click('#save-note');
  assert.match(page.text('note-message'), /已留在本页/);

  page.select('observation', 'stale');
  assert.equal(page.text('available-quantity'), '');
  query();
  assert.equal(page.text('stock-message'), '数据待刷新');
  assert.equal(page.text('available-quantity'), '0 件（旧值）');
  assert.equal(page.text('snapshot-time'), '08:40');
  assert.match(page.text('stock-record'), /09:42 实收到货 18 件/);
  assert.equal(note.value, '');

  page.select('sku', '500');
  page.select('store', 'pine');
  query();
  assert.match(page.text('stock-context'), /SKU QY-500/);
  assert.match(page.text('stock-record'), /到货 30 件/);
  page.select('observation', 'missing');
  query();
  assert.equal(page.text('stock-message'), '状态未知');
  assert.equal(page.text('snapshot-time'), '未取得');
  assert.equal(page.text('reported-time'), '未取得');
  assert.equal(page.text('available-quantity'), '未取得');
  assert.doesNotMatch(page.text('stock-record'), /30 件/);

  page.select('store', 'east');
  page.select('sku', '330');
  page.select('observation', 'fresh');
  query();
  assert.equal(note.value, '核实是否上架 <b>备注</b>');
  page.click('#restart');
  query();
  assert.equal(note.value, '');
});

test('P9a 走查只呈现纯文本，固定 CSP 哈希匹配，文档生成确定', async () => {
  const hostile = '</li></style><style>body{display:none}</style><script>document.title="changed"</script>&amp;';
  const long = `核对结果：${'中文连续内容'.repeat(600)}\n保留下一行。`;
  const page = await openPage('walkthrough', [hostile, long]);
  assert.equal(page.html, await renderDemoPage({ mode: 'walkthrough', steps: [hostile, long] }));
  assert.equal(page.document.title, '故事线走查 · Demo');
  const steps = [...page.document.querySelectorAll<HTMLLIElement>('#story-steps > li')];
  assert.deepEqual(
    steps.map((step) => step.textContent),
    [hostile, long],
  );
  assert.equal(steps[0].hidden, false);
  assert.equal(steps[1].hidden, true);

  page.click('#next-step');
  assert.equal(page.text('walkthrough-progress'), '步骤 2 / 2');
  assert.equal(steps[0].hidden, true);
  page.click('#next-step');
  assert.equal(page.text('walkthrough-progress'), '核对结果');
  assert.equal(
    steps.every((step) => !step.hidden),
    true,
  );
  page.click('#previous-step');
  assert.equal(page.text('walkthrough-progress'), '步骤 2 / 2');
  page.click('#restart');
  assert.equal(page.text('walkthrough-progress'), '步骤 1 / 2');

  const csp = page.document.querySelector('meta[http-equiv="Content-Security-Policy"]')!.getAttribute('content');
  assert.match(csp!, /^default-src 'none'; .*; base-uri 'none'; form-action 'none'$/);
  for (const [name, selector] of [
    ['style-src', 'style'],
    ['script-src', 'script'],
  ]) {
    const resources = page.document.querySelectorAll(selector);
    assert.equal(resources.length, 1);
    const hash = createHash('sha256').update(resources[0].textContent!).digest('base64');
    assert.ok(csp?.includes(`${name} 'sha256-${hash}'`));
  }
  assert.equal(page.document.querySelectorAll('[src], [href], [style]').length, 0);
});
