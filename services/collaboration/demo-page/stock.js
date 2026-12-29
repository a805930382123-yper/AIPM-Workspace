/* global document */

(() => {
  const sampleDate = '2026-12-18';
  const arrivalQuantities = { 'east:330': 18, 'east:500': 12, 'pine:330': 24, 'pine:500': 30 };
  const samples = {
    fresh: {
      status: '可能缺货 · 待人工核实',
      guidance: '快照在观察时点前 8 分钟。请核实货架实物与上架情况。',
      quantity: '0 件',
      snapshot: '09:52',
      reported: '09:54',
      record: '10:00 后仓盘点为 0 件，货架实物数量待门店回填。',
    },
    stale: {
      status: '数据待刷新',
      guidance: '快照已超过示例的 15 分钟有效期。请刷新库存，再与门店核对到货和上架。',
      quantity: '0 件（旧值）',
      snapshot: '08:40',
      reported: '08:44',
      record: '09:42 实收到货 {quantity} 件，晚于库存快照；上架情况待核实。',
    },
    missing: {
      status: '状态未知',
      guidance: '当前没有可用快照。请检查库存上报，并请门店核对实物。',
      quantity: '未取得',
      snapshot: '未取得',
      reported: '未取得',
      record: '本次缺少可匹配的盘点与到货记录。',
    },
  };

  const byId = (id) => document.getElementById(id);
  const form = byId('demo-form');
  const result = byId('stock-data');
  const message = byId('stock-message');
  const details = byId('stock-details');
  const noteField = byId('verification-note');
  const noteMessage = byId('note-message');
  const initialMessage = message.textContent;
  let activeSample = '';
  let note;

  function hideResult(text) {
    activeSample = '';
    message.className = 'muted';
    message.textContent = text;
    result.hidden = true;
    details.open = false;
    for (const field of [
      'stock-context',
      'available-quantity',
      'snapshot-time',
      'reported-time',
      'stock-guidance',
      'stock-record',
    ]) {
      byId(field).textContent = '';
    }
    noteField.value = '';
    noteMessage.textContent = '';
  }

  form.addEventListener('change', () => hideResult('条件已更新，请重新查询库存。'));
  byId('run-demo').addEventListener('click', () => {
    const { store, sku, observation } = form.elements;
    const selection = `${store.value}:${sku.value}`;
    activeSample = `${selection}:${observation.value}`;
    const sample = samples[observation.value];

    message.className = 'status-label';
    message.dataset.tone = 'warning';
    message.textContent = sample.status;
    byId('stock-context').textContent = `观察时点 ${sampleDate} 10:00（上海时间） · SKU QY-${sku.value}`;
    byId('available-quantity').textContent = sample.quantity;
    byId('snapshot-time').textContent = sample.snapshot;
    byId('reported-time').textContent = sample.reported;
    byId('stock-guidance').textContent = sample.guidance;
    byId('stock-record').textContent = sample.record.replace('{quantity}', arrivalQuantities[selection]);
    noteField.value = note?.sample === activeSample ? note.text : '';
    noteMessage.textContent = noteField.value ? '备注已留在本页。' : '';
    result.hidden = false;
  });

  noteField.addEventListener('input', () => (noteMessage.textContent = '备注有改动。'));
  byId('save-note').addEventListener('click', () => {
    const value = noteField.value.trim();
    if (value) {
      note = { sample: activeSample, text: value };
      noteMessage.textContent = '备注已留在本页。';
    } else if (note?.sample === activeSample) {
      note = undefined;
      noteMessage.textContent = '已移除本页备注。';
    } else {
      noteMessage.textContent = '填写核实内容后即可保留。';
    }
  });

  byId('restart').addEventListener('click', () => {
    form.reset();
    note = undefined;
    hideResult(initialMessage);
    document.querySelector('.story').open = false;
  });
})();
