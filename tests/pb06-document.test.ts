import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { exportBlueprint } from '../services/product-blueprints/export.ts';
import { exportPrd } from '../services/product-blueprints/prd.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import type { BlueprintProposal } from '../services/product-blueprints/types.ts';

test('single-document save and selective adoption retain references, revision and backup compatibility', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb06-document-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'data');
  for (const key of Object.keys(process.env)) if (/^(FMCG_LLM_|EMBEDDING_)/.test(key)) delete process.env[key];
  process.env.FMCG_DATA_DIR = root;
  process.env.FMCG_LLM_CONFIG_FILE = path.join(dir, 'absent');
  const rawId = randomUUID();
  let restricted = false;
  const make = (where: string) =>
    new ProductBlueprintStore(
      where,
      {
        get: async (id: string) =>
          id === rawId
            ? ({
                id,
                title: '访谈',
                body: '原始访谈',
                ...(restricted ? { origin: { kind: 'meeting', processing_policy: 'meeting_local_only' } } : {}),
              } as never)
            : undefined,
        list: async () => [],
      },
      { get: async () => undefined, list: async () => [] } as never,
      {} as never,
    );
  const store = make(root);
  const detail = await store.create({ title: '门店补货' });
  const id = detail.blueprint.id;
  const filename = path.join(root, 'product-blueprints', id + '.json');
  const original = await readFile(filename);
  const oldExport = exportBlueprint(detail);
  const archive = path.join(dir, 'v1.json');
  await exportWorkspace(root, archive);
  const restored = path.join(dir, 'restored');
  await restoreWorkspace(archive, restored);
  assert.deepEqual(await readFile(path.join(restored, 'product-blueprints', id + '.json')), original);
  assert.equal(exportBlueprint(await make(restored).get(id)), oldExport);
  const saved = await store.update(id, {
    baseRevision: 1,
    section: 'document',
    data: {
      ...detail.blueprint,
      seed: { brief: '仓管员要及时发现缺货门店' },
      personas: [{ id: 'new:p', name: '仓管员', side: 'internal', relations: ['user'], profile: '', frequency: '' }],
      scenarios: [{ id: 'new:s', personaId: 'new:p', when: '缺货', task: '生成补货单', outcome: '完成订货' }],
    },
  });
  assert.equal(saved.blueprint.scenarios[0].personaId, saved.blueprint.personas[0].id);
  const runId = randomUUID();
  const module: BlueprintProposal = { id: randomUUID(), kind: 'module', data: { id: 'new:m', name: '补货' } };
  const feature: BlueprintProposal = {
    id: randomUUID(),
    kind: 'feature',
    data: {
      id: 'new:f',
      moduleId: 'new:m',
      title: '复核库存',
      description: '核对缺口',
      priority: 'must',
      phase: 'mvp',
      valueIds: [],
      wontReason: '',
      businessRules: ['缺口大于零'],
      edgeCases: ['盘点尚未结束'],
    },
  };
  const flow: BlueprintProposal = {
    id: randomUUID(),
    kind: 'flow',
    data: {
      id: 'new:g',
      name: '补货流程',
      nodes: [
        { id: 'n', label: '核对库存', featureIds: ['new:f'] },
        { id: 'b', label: '生成订单' },
      ],
      edges: [{ from: 'n', to: 'b' }],
    },
  };
  const items = async () => ({
    items: [feature, module, flow, pain],
    baseRevision: saved.blueprint.revision,
    sources: { rawIds: [rawId], wikiIds: [], workItemIds: [] },
  });
  const pain: BlueprintProposal = {
    id: randomUUID(),
    kind: 'pain',
    data: { id: 'new:pain', text: '哪家门店需要补货？', kind: 'question', severity: 'medium' },
  };
  const revision = saved.blueprint.revision;
  const before = await readFile(filename);
  await assert.rejects(store.adoptBatch(id, runId, revision, [feature.id], items));
  assert.deepEqual(await readFile(filename), before);
  const first = await store.adoptBatch(id, runId, revision, [module.id], items);
  await assert.rejects(store.adoptBatch(id, runId, revision, [feature.id, flow.id], items), {
    code: 'REVISION_CONFLICT',
  });
  const result = await store.adoptBatch(id, runId, first.blueprint.revision, [flow.id, feature.id, pain.id], items);
  assert.equal(result.blueprint.features[0].moduleId, result.blueprint.modules![0].id);
  assert.equal(
    result.blueprint.businessLogic?.coreFlows?.[0].nodes[0].featureIds?.[0],
    result.blueprint.features[0].id,
  );
  const bytes = await readFile(filename);
  const replay = await store.adoptBatch(id, runId, revision, [feature.id, module.id, flow.id], items);
  assert.equal(replay.blueprint.revision, result.blueprint.revision);
  assert.deepEqual(await readFile(filename), bytes);
  assert.deepEqual((await store.get(id)).blueprint, result.blueprint);
  const prd = exportPrd(result);
  assert.match(prd, /```mermaid\nflowchart TD/);
  assert.match(prd, /n0 --> n1/);
  assert.match(prd, /盘点尚未结束/);
  const changed = await store.update(id, {
    section: 'document',
    baseRevision: result.blueprint.revision,
    data: { oneLiner: '人工调整后不能套用旧草稿', links: { rawIds: [], wikiIds: [], workItemIds: [] } },
  });
  const late = { id: randomUUID(), kind: 'question' as const, data: { text: '旧问题' } };
  await assert.rejects(
    store.adoptBatch(id, runId, changed.blueprint.revision, [late.id], async () => ({
      ...(await items()),
      items: [late],
    })),
    { code: 'REVISION_CONFLICT' },
  );
  restricted = true;
  const beforeVerification = await readFile(filename);
  const createWork = t.mock.fn(async () => {
    throw new Error('不应创建派生事项');
  });
  await assert.rejects(
    store.createVerification(
      id,
      {
        source: { kind: 'pain', id: changed.blueprint.pains[0].id },
        baseRevision: changed.blueprint.revision,
      },
      { create: createWork },
    ),
    { code: 'MEETING_SOURCE_RESTRICTED' },
  );
  assert.equal(createWork.mock.callCount(), 0);
  assert.deepEqual(await readFile(filename), beforeVerification);
  await assert.rejects(store.getForAi(id), { code: 'MEETING_SOURCE_RESTRICTED' });
  await assert.rejects(store.get(id), { code: 'MEETING_SOURCE_RESTRICTED' });
  assert.equal((await store.list()).items.length, 0);
  assert.equal((await store.weeklySummaries()).blueprints.length, 0);
});
