/* global document */

(() => {
  const suppliers = { qinghe: '青禾食品', shanyu: '山屿商贸' };
  const categories = { beverage: '饮料', snack: '零食' };
  const periods = ['2026-11', '2026-10', '2026-09'];
  const snapshots = {
    '2026-11': '2026-12-05 09:00',
    '2026-10': '2026-11-05 09:00',
    '2026-09': '2026-10-05 09:00',
  };
  const purchases = [
    ['2026-11', 'east', 'beverage', 'qinghe', 'PR-1101/1', 4800],
    ['2026-11', 'east', 'beverage', 'qinghe', 'RT-1101/1', -120],
    ['2026-11', 'east', 'snack', 'shanyu', 'PR-1102/1', 2400],
    ['2026-11', 'south', 'beverage', 'shanyu', 'PR-1103/1', 1500],
    ['2026-11', 'south', 'snack', 'qinghe', 'PR-1104/1', 2260],
    ['2026-10', 'east', 'beverage', 'qinghe', 'PR-1001/1', 4320],
    ['2026-10', 'east', 'snack', 'shanyu', 'PR-1002/1', 2000],
    ['2026-10', 'south', 'beverage', 'shanyu', 'PR-1003/1', 1250],
    ['2026-10', 'south', 'snack', 'qinghe', 'PR-1004/1', 2010],
    ['2026-09', 'east', 'beverage', 'qinghe', 'PR-0901/1', 3190],
    ['2026-09', 'east', 'snack', 'shanyu', 'PR-0902/1', 1480],
    ['2026-09', 'south', 'beverage', 'shanyu', 'PR-0903/1', 1170],
    ['2026-09', 'south', 'snack', 'qinghe', 'PR-0904/1', 1850],
  ].map(([period, organization, category, supplier, line, amount]) => ({
    period,
    organization,
    category,
    supplier,
    line,
    amount,
  }));

  const byId = (id) => document.getElementById(id);
  const form = byId('demo-form');
  const message = byId('report-message');
  const report = byId('report-data');
  const tables = byId('report-tables');
  const fields = ['current-period', 'comparison-period', 'current-total', 'comparison-total', 'report-snapshot'];
  const initialMessage = message.textContent;
  const money = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  function hideReport(text, warning = false) {
    report.hidden = true;
    byId('report-details').open = false;
    tables.replaceChildren();
    for (const field of fields) byId(field).textContent = '';
    message.className = warning ? 'status-label' : 'muted';
    message.dataset.tone = warning ? 'warning' : '';
    message.textContent = text;
  }

  function appendTable(title, headings, rows) {
    const section = document.createElement('section');
    const heading = document.createElement('h3');
    heading.textContent = title;
    section.append(heading);
    if (rows.length) {
      const table = document.createElement('table');
      const header = table.createTHead().insertRow();
      table.setAttribute('aria-label', title);
      for (const name of headings) {
        const cell = document.createElement('th');
        cell.scope = 'col';
        cell.textContent = name;
        header.append(cell);
      }
      const body = table.createTBody();
      for (const row of rows) {
        const line = body.insertRow();
        for (const text of row) line.insertCell().textContent = text;
      }
      section.append(table);
    } else {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = '没有匹配的采购行。';
      section.append(empty);
    }
    tables.append(section);
  }

  form.addEventListener('change', () => hideReport('条件已更新，请重新运行月报。'));
  byId('run-demo').addEventListener('click', () => {
    const { organization, category, supplier, period } = form.elements;
    const current = period.value;
    const comparison = periods[periods.indexOf(current) + 1];

    if (organization.value === 'restricted') {
      hideReport('该组织未授权。请选择华东采购组或华南采购组后再运行。', true);
      return;
    }
    if (current === '2026-12') {
      hideReport('本期尚未关账。请改选已关账月份后再运行。', true);
      return;
    }

    const rowsFor = (month) =>
      purchases.filter(
        (row) =>
          row.period === month &&
          row.organization === organization.value &&
          (category.value === 'all' || row.category === category.value) &&
          (supplier.value === 'all' || row.supplier === supplier.value),
      );
    const [currentRows, comparisonRows] = [rowsFor(current), rowsFor(comparison)];
    const total = (rows) => money.format(rows.reduce((sum, row) => sum + row.amount, 0));
    const amounts = [
      `本期 ${current}`,
      `比较期 ${comparison}`,
      `${total(currentRows)} 元`,
      `${total(comparisonRows)} 元`,
      `冻结快照（上海时间） 本期 ${snapshots[current]} · 比较期 ${snapshots[comparison]}`,
    ];
    fields.forEach((field, index) => (byId(field).textContent = amounts[index]));
    tables.replaceChildren();
    const matchedSuppliers = new Set([...currentRows, ...comparisonRows].map((row) => row.supplier));
    appendTable(
      '供应商汇总',
      ['供应商', `${current} / 元`, `${comparison} / 元`],
      [...matchedSuppliers].map((id) => [
        suppliers[id],
        total(currentRows.filter((row) => row.supplier === id)),
        total(comparisonRows.filter((row) => row.supplier === id)),
      ]),
    );
    for (const [month, rows] of [
      [current, currentRows],
      [comparison, comparisonRows],
    ]) {
      appendTable(
        `${month} 采购行`,
        ['单据/行', '品类', '供应商', '净额 / 元'],
        rows.map((row) => [row.line, categories[row.category], suppliers[row.supplier], money.format(row.amount)]),
      );
    }
    message.className = 'muted';
    message.textContent = '已按当前筛选生成示例月报。';
    report.hidden = false;
  });

  byId('restart').addEventListener('click', () => {
    form.reset();
    hideReport(initialMessage);
    document.querySelector('.story').open = false;
  });
})();
