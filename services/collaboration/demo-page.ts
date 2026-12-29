import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { DemoScript } from './demo-types.ts';

const headings = {
  monthly: ['采购月报', '按已保存的采购条件复用筛选，核对本期与比较期的采购额。'],
  stock: ['门店缺货核对', '选定门店与商品规格，对照可售库存、快照和门店记录。'],
  walkthrough: ['故事线走查', '按保存的步骤核对操作与页面反馈，实际业务结果待人工验证。'],
};

async function asset(name: string) {
  // The HTML parser normalizes source line endings before checking inline hashes.
  return (await readFile(new URL(`./demo-page/${name}`, import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
}

function hash(source: string) {
  return `'sha256-${createHash('sha256').update(source).digest('base64')}'`;
}

export async function renderDemoPage({ mode, steps }: DemoScript): Promise<string> {
  const [title, description] = headings[mode];
  const [css, js, controls] = await Promise.all([
    asset('style.css'),
    asset(`${mode}.js`),
    mode === 'walkthrough' ? Promise.resolve('') : asset(`${mode}.html`),
  ]);
  const policy = `default-src 'none'; script-src ${hash(js)}; style-src ${hash(css)}; base-uri 'none'; form-action 'none'`;
  const stepList = `<ol id="story-steps">${steps
    .map(
      (step) => `<li dir="auto">${step.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</li>`,
    )
    .join('')}</ol>`;
  const stage =
    mode === 'walkthrough'
      ? `<section class="walkthrough" aria-label="走查步骤">
          <p id="walkthrough-progress" class="status-label" aria-live="polite"></p>
          <div class="actions">
            <button type="button" id="previous-step" class="secondary" disabled>上一步</button>
            <button type="button" id="next-step">下一步</button>
          </div>
          <p id="walkthrough-check" class="muted" hidden>请逐项核对原稿中的操作和页面反馈，记录仍需实现或确认的地方。</p>
          ${stepList}
        </section>`
      : `${controls}
        <details class="story">
          <summary>查看故事线步骤</summary>
          ${stepList}
        </details>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="${policy}">
  <title>${title} · Demo</title>
  <style>${css}</style>
</head>
<body>
  <main>
    <header class="masthead">
      <p class="mode-label">${mode === 'walkthrough' ? '流程走查' : '虚构数据'} · 离线运行</p>
      <div class="title-row">
        <h1>${title}</h1>
        <button type="button" id="restart" class="secondary">重新开始</button>
      </div>
      <p class="description">${description}</p>
    </header>
    ${stage}
    <noscript><p>请启用浏览器脚本以使用交互。</p></noscript>
  </main>
  <script>${js}</script>
</body>
</html>
`;
}
