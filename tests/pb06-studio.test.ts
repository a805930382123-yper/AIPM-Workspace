import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { LlmProvider } from '../services/llm/provider.ts';
import { BlueprintStudioRuns, type StudioEvent } from '../services/product-blueprints/studio-runs.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import type { RawRecord } from '../services/raw/store.ts';
import type { WikiRecord } from '../services/wiki/store.ts';

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb06-studio-'));
  for (const key of Object.keys(process.env)) if (/^(FMCG_LLM_|EMBEDDING_)/.test(key)) delete process.env[key];
  process.env.FMCG_DATA_DIR = root;
  process.env.FMCG_LLM_CONFIG_FILE = path.join(root, 'absent.env');
  t.after(() => rm(root, { recursive: true, force: true }));
  const raw: RawRecord = {
    id: randomUUID(),
    title: '现场记录',
    sourceName: 'fixture',
    tags: [],
    sourceType: 'note',
    body: '现场逐字引文',
    bodySha256: 'a'.repeat(64),
    importedAt: new Date().toISOString(),
    status: 'unprocessed',
  };
  const raws = { get: async (id: string) => (id === raw.id ? raw : undefined), list: async () => [raw] };
  const pages = new Map<string, WikiRecord>();
  const wiki = { get: async (id: string) => pages.get(id), list: async () => [...pages.values()] };
  const work = {
    get: async () => {
      throw Error('未选择事项');
    },
    list: async () => [],
  };
  const store = new ProductBlueprintStore(root, raws, wiki, work);
  const { blueprint: b } = await store.create({ title: '补货提醒' });
  const requests: string[] = [];
  let lines: unknown[] = [];
  const server = createServer(async (req, res) => {
    let input = '';
    for await (const chunk of req) input += chunk;
    requests.push(input);
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    for (const item of lines) res.write(JSON.stringify(item) + '\n');
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const provider: LlmProvider = {
    name: 'loopback',
    model: 'fixture',
    complete: async () => {
      throw Error('unexpected nonstream');
    },
    async *stream(req) {
      const r = await fetch('http://127.0.0.1:' + (server.address() as AddressInfo).port, {
        method: 'POST',
        body: req.user,
        signal: req.signal,
      });
      yield await r.text();
    },
  };
  const runs = new BlueprintStudioRuns(
    root,
    async () => b,
    raws,
    wiki,
    work,
    async () => provider,
  );
  const base = {
    capability: 'synthesize_draft',
    baseRevision: b.revision,
    brief: '希望清楚了解补货异常的关键处理流程',
  };
  return {
    store,
    reopen: () =>
      new BlueprintStudioRuns(
        root,
        async () => b,
        raws,
        wiki,
        work,
        async () => undefined,
      ),
    b,
    raw,
    pages,
    requests,
    runs,
    base,
    setLines(rows: unknown[]) {
      lines = rows;
    },
    async generate(request: unknown) {
      const events: StudioEvent[] = [];
      for await (const e of runs.stream(b.id, request, new AbortController().signal)) events.push(e);
      const end = events.at(-1);
      assert.ok(end?.type === 'done');
      return runs.get(b.id, end.runId);
    },
  };
}
const question = { kind: 'question', data: { text: '需要谁确认补货？' } };
const fact = (rawId: string, quote: string) => ({
  kind: 'pain',
  data: { kind: 'fact', text: '补货有延迟', severity: 'medium', evidence: { rawId, quote } },
});
test('PB06 无 Raw 不保留伪事实；定向深化复用已存角色、痛点与约束', async (t) => {
  const f = await fixture(t);
  f.setLines([fact(f.raw.id, '未选择材料'), question]);
  const zero = await f.generate(f.base);
  assert.deepEqual(
    zero.items.map((i) => i.kind),
    ['question'],
  );
  const id = randomUUID();
  f.b.features.push({
    id,
    title: '提醒',
    description: '',
    priority: 'must',
    phase: 'mvp',
    valueIds: [],
    wontReason: '',
  });
  f.b.personas.push({
    id: randomUUID(),
    name: '店长',
    side: 'internal',
    relations: ['user'],
    profile: '收货负责人',
    frequency: '每天',
  });
  f.b.pains.push({ id: randomUUID(), text: '到货难核对', kind: 'question', severity: 'high' });
  f.b.context.constraints = '仅限单门店';
  f.setLines([{ kind: 'feature', data: { id, edgeCases: ['重复到货提醒去重'] } }]);
  const r = await f.generate({ ...f.base, brief: '', capability: 'refine_section', target: { kind: 'feature', id } });
  assert.equal(r.items[0].data.id, id);
  const { blueprint } = JSON.parse(f.requests[1]);
  assert.deepEqual(blueprint.personas, f.b.personas);
  assert.deepEqual(blueprint.pains, f.b.pains);
  assert.deepEqual(blueprint.context, f.b.context);
});
test('PB06 受限 Raw / 派生 Wiki 拒绝发往回环模型，历史轮次也重查来源', async (t) => {
  const f = await fixture(t);
  const pageId = randomUUID(),
    parentId = randomUUID();
  f.pages.set(pageId, {
    id: pageId,
    title: '受限派生页',
    body: '资料',
    sources: [],
    answerDerivations: [{ rawIds: [], wikiIds: [parentId] }],
  } as unknown as WikiRecord);
  f.pages.set(parentId, { id: parentId, sources: [f.raw.id] } as WikiRecord);
  f.setLines([question]);
  const old = await f.generate({ ...f.base, wikiIds: [pageId] });
  f.requests.length = 0;
  Object.assign(f.raw, {
    origin: {
      kind: 'meeting',
      meeting_id: randomUUID(),
      import_id: randomUUID(),
      original_sha256: 'a'.repeat(64),
      registered_confidentiality: 'Internal',
      processing_policy: 'meeting_local_only',
    },
  });
  for (const selection of [{ rawIds: [f.raw.id] }, { wikiIds: [pageId] }])
    await assert.rejects(f.generate({ ...f.base, ...selection }), { code: 'MEETING_SOURCE_RESTRICTED' });
  assert.equal(f.requests.length, 0);
  // Even after the Wiki no longer links the parent, the run keeps its original lineage.
  f.pages.set(pageId, {
    ...f.pages.get(pageId)!,
    title: '手工页面',
    body: '新版本',
    sources: [],
    answerDerivations: undefined,
  });
  await assert.rejects(f.runs.get(f.b.id, old.id), { code: 'MEETING_SOURCE_RESTRICTED' });
});
test('PB06 逐条核验证据，19 条有效草稿保留；复验、主动转推断及丢弃', async (t) => {
  const f = await fixture(t),
    req = { ...f.base, rawIds: [f.raw.id] };
  f.raw.body = '普通记录。'.repeat(24000) + '补货异常的关键处理流程：现场逐字引文';
  f.setLines([...Array.from({ length: 19 }, () => question), fact(f.raw.id, '错误引用')]);
  for (const action of ['infer', 'discard', 'correct']) {
    const r = await f.generate(req);
    assert.equal(r.items.filter((i) => i.status === 'ready').length, 19);
    assert.equal(r.items.length, 20);
    const item = r.items[19];
    assert.equal(item.status, 'evidence_pending');
    assert.deepEqual(item.data.evidence, { rawId: f.raw.id, quote: '错误引用' });
    const input = JSON.parse(f.requests.at(-1)!);
    assert.ok(Buffer.byteLength(input.raws[0].passages.join('')) <= 48 * 1024);
    assert.match(input.raws[0].passages.join(''), /现场逐字引文/);
    const resolved = await f.runs.resolve(f.b.id, r.id, item.id, { action, rawId: f.raw.id, quote: '现场逐字引文' });
    const fixed = resolved.items[19];
    assert.equal(fixed.status, action === 'discard' ? 'discarded' : 'ready');
    if (action !== 'discard') assert.equal(fixed.data.kind, action === 'infer' ? 'inference' : 'fact');
  }
});

test('PB06 Raw 编辑后只将失配引文转为待核，其余条目仍可采纳，原引文可纠正', async (t) => {
  const f = await fixture(t);
  const original = f.raw.body;
  f.setLines([fact(f.raw.id, original), question]);
  const run = await f.generate({ ...f.base, rawIds: [f.raw.id] });
  assert.equal(run.items[0].status, 'ready');
  f.raw.body = '店长已更正到货时间';
  const reopened = f.reopen();
  const current = await reopened.get(f.b.id, run.id);
  const [stale, ready] = current.items;
  assert.equal(stale.status, 'evidence_pending');
  assert.match(stale.reason ?? '', /逐字匹配/);
  assert.deepEqual(stale.data.evidence, { rawId: f.raw.id, quote: original });
  assert.equal(ready.status, 'ready');
  const eligible = async () => {
    const latest = await reopened.get(f.b.id, run.id);
    return { ...latest, items: latest.items.filter((item) => item.status === 'ready') };
  };
  await assert.rejects(f.store.adoptBatch(f.b.id, run.id, run.baseRevision, [stale.id], eligible), {
    code: 'INVALID_PRODUCT_BLUEPRINT',
  });
  const adopted = await f.store.adoptBatch(f.b.id, run.id, run.baseRevision, [ready.id], eligible);
  assert.equal(adopted.blueprint.revision, run.baseRevision + 1);
  const resolved = await reopened.resolve(f.b.id, run.id, stale.id, {
    action: 'correct',
    rawId: f.raw.id,
    quote: f.raw.body,
  });
  assert.equal(resolved.items[0].status, 'ready');
  assert.deepEqual((await f.reopen().get(f.b.id, run.id)).items[0].data.evidence, {
    rawId: f.raw.id,
    quote: f.raw.body,
  });
});

test('PB06 单条已流出即落盘，重开无模型可读；中止与无有效条目都不能成为 completed', async (t) => {
  const f = await fixture(t);
  f.setLines([question, question]);
  const aborter = new AbortController();
  const flow = f.runs.stream(f.b.id, f.base, aborter.signal);
  const start = (await flow.next()).value;
  assert.ok(start?.type === 'start');
  assert.equal((await flow.next()).value?.type, 'item');
  const open = await f.runs.get(f.b.id, start.runId);
  assert.equal(open.status, 'running');
  assert.equal(open.items.length, 1);
  assert.equal((await f.reopen().get(f.b.id, start.runId)).status, 'interrupted');
  aborter.abort();
  await assert.rejects(flow.next());
  assert.equal((await f.reopen().get(f.b.id, start.runId)).status, 'cancelled');
  f.setLines([{ kind: 'question', data: { text: { invalid: true } } }]);
  const bad = f.runs.stream(f.b.id, f.base, new AbortController().signal);
  const event = (await bad.next()).value;
  assert.ok(event?.type === 'start');
  await assert.rejects(bad.next(), /没有返回可用草稿/);
  const failed = await f.reopen().get(f.b.id, event.runId);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.items.length, 0);
});

test('PB06 采纳后移除显式关联，原始来源仍保护正式构想、旧 AI 入口和后续导出', async (t) => {
  const f = await fixture(t);
  f.setLines([{ kind: 'positioning', data: { oneLiner: '有材料支撑的范围' } }]);
  const r = await f.generate({ ...f.base, rawIds: [f.raw.id] });
  const detail = await f.store.adoptBatch(f.b.id, r.id, r.baseRevision, [r.items[0].id], async () => r);
  assert.equal(detail.blueprint.oneLiner, '有材料支撑的范围');
  await f.store.update(f.b.id, {
    baseRevision: detail.blueprint.revision,
    section: 'links',
    data: { rawIds: [], wikiIds: [], workItemIds: [] },
  });
  Object.assign(f.raw, { origin: { kind: 'meeting', processing_policy: 'meeting_local_only' } });
  await assert.rejects(f.store.getForAi(f.b.id), { code: 'MEETING_SOURCE_RESTRICTED' });
  await assert.rejects(f.store.get(f.b.id), { code: 'MEETING_SOURCE_RESTRICTED' });
  assert.equal((await f.store.list()).items.length, 0);
});
test('PB06 基于旧轮次的定位提案不能用当前版本覆盖已保存的人工编辑', async (t) => {
  const f = await fixture(t);
  f.setLines([{ kind: 'positioning', data: { oneLiner: '陈旧生成结果' } }]);
  const r = await f.generate(f.base);
  const revised = await f.store.update(f.b.id, {
    baseRevision: f.b.revision,
    section: 'meta',
    data: { title: '门店补货', status: 'exploring', oneLiner: '人工更新的范围' },
  });
  await assert.rejects(
    f.store.adoptBatch(f.b.id, r.id, revised.blueprint.revision, [r.items[0].id], async () => r),
    { code: 'REVISION_CONFLICT' },
  );
  assert.equal((await f.store.getForAi(f.b.id)).oneLiner, '人工更新的范围');
});
