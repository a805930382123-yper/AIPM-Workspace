import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { BlueprintAiAdoption } from '../services/product-blueprints/ai-adoption.ts';
import type {
  BlueprintAiInput,
  BlueprintAiItem,
  BlueprintAiRunComplete,
} from '../services/product-blueprints/ai-types.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import type { RawRecord, RawStore } from '../services/raw/store.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import type { WikiStore } from '../services/wiki/store.ts';
import type { WorkItemStore } from '../services/work-items/store.ts';

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb04-adoption-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const key of Object.keys(process.env))
    if (key.startsWith('FMCG_LLM_') || key.startsWith('EMBEDDING_')) delete process.env[key];
  process.env.FMCG_DATA_DIR = root;
  process.env.FMCG_LLM_CONFIG_FILE = path.join(root, 'missing-model-config.json');
  const raw = { id: randomUUID(), title: '合成资料', body: '本周核对手工记录。' } as RawRecord;
  const raws: Pick<RawStore, 'get' | 'list'> = {
    get: async (id) => (id === raw.id ? raw : undefined),
    list: async () => [raw],
  };
  const wiki: Pick<WikiStore, 'get' | 'list'> = { get: async () => undefined, list: async () => [] };
  const work: Pick<WorkItemStore, 'get' | 'list'> = {
    get: async () => {
      throw Error('没有工作事项');
    },
    list: async () => [],
  };
  const blueprints = new ProductBlueprintStore(root, raws, wiki, work);
  const plans = new WeeklyPlanStore(root, blueprints, work);
  const { blueprint } = await blueprints.create({ title: '合成构想', oneLiner: '人工一句话' });
  const id = blueprint.id;
  const runs = new Map<string, BlueprintAiRunComplete>();
  let readsUntilFailure = 0;
  const requireCompleted = async (_blueprintId: string, runId: string) => runs.get(runId)!;
  const readers = {
    get: async (blueprintId: string, runId: string) => {
      if (readsUntilFailure && --readsUntilFailure === 0) throw Error('模拟写入后读取响应失败');
      return requireCompleted(blueprintId, runId);
    },
    requireCompleted,
  };
  const adopt = new BlueprintAiAdoption(blueprints, plans, readers);
  async function seed(
    capability: BlueprintAiInput['capability'],
    items: BlueprintAiItem[],
    input: Partial<BlueprintAiInput> = {},
  ) {
    const current = await blueprints.getForAi(id);
    const at = new Date().toISOString();
    const run: BlueprintAiRunComplete = {
      id: randomUUID(),
      blueprintId: id,
      baseRevision: current.revision,
      capability,
      startedAt: at,
      finishedAt: at,
      provider: { name: 'offline-test', model: 'fixture' },
      status: 'completed',
      input: { capability, blueprint: { id, title: current.title }, ...input },
      items,
    };
    runs.set(run.id, run);
    return run;
  }
  return {
    root,
    id,
    raw,
    blueprints,
    plans,
    adopt,
    seed,
    readers,
    storeDependencies: { raws, wiki, work },
    failNextResponse: () => {
      readsUntilFailure = 2;
    },
  };
}

test('PB04 adopts independently in one run and replays a receipt after human edit and target removal', async (t) => {
  const f = await fixture(t);
  const linked = await f.blueprints.update(f.id, {
    section: 'links',
    baseRevision: 1,
    data: { rawIds: [f.raw.id], wikiIds: [], workItemIds: [] },
  });
  const persona: BlueprintAiItem = {
    id: randomUUID(),
    type: 'persona',
    references: [{ kind: 'raw', id: f.raw.id }],
    data: { name: '合成使用者', side: 'internal', relations: ['user'], profile: '门店', frequency: '每周' },
  };
  const pain: BlueprintAiItem = {
    id: randomUUID(),
    type: 'pain',
    references: [{ kind: 'raw', id: f.raw.id, quote: '手工记录' }],
    data: { text: '手工核对记录', kind: 'fact', severity: 'medium' },
  };
  const invalid = {
    ...pain,
    id: randomUUID(),
    references: [{ kind: 'raw' as const, id: f.raw.id, quote: '原文没有' }],
  };
  const run = await f.seed('extract_roles_pains', [persona, pain, invalid], { raws: [f.raw] });
  const body = { itemId: persona.id, baseRevision: linked.blueprint.revision };
  const [first, repeated] = await Promise.all([f.adopt.adopt(f.id, run.id, body), f.adopt.adopt(f.id, run.id, body)]);
  assert.deepEqual(first.receipt, repeated.receipt);
  assert.equal(first.detail.blueprint.personas.length, 1);
  const next = first.detail.blueprint.revision;
  await assert.rejects(f.adopt.adopt(f.id, run.id, { itemId: pain.id, baseRevision: body.baseRevision }), {
    code: 'REVISION_CONFLICT',
  });
  await assert.rejects(f.adopt.adopt(f.id, run.id, { itemId: invalid.id, baseRevision: next }), /逐字来自/);
  const second = await f.adopt.adopt(f.id, run.id, { itemId: pain.id, baseRevision: next });
  assert.deepEqual(second.detail.blueprint.pains[0].evidence, { rawId: f.raw.id, quote: '手工记录' });
  const saved = await f.blueprints.update(f.id, {
    section: 'personas',
    baseRevision: second.detail.blueprint.revision,
    data: [],
  });
  assert.deepEqual(saved.blueprint.personas, []);
  const replay = await f.adopt.adopt(f.id, run.id, body);
  assert.deepEqual(replay.receipt, first.receipt);
  assert.deepEqual(replay.detail.blueprint.personas, []);
  assert.deepEqual(replay.run.receipts, [first.receipt, second.receipt]);
});

test('PB04 validates source projections and concept target revisions, and keeps challenges separate from values', async (t) => {
  const f = await fixture(t);
  const created = await f.blueprints.update(f.id, {
    section: 'values',
    baseRevision: 1,
    data: [
      {
        id: 'new:value',
        personaIds: [],
        painIds: [],
        advantage: '减少录入',
        confidence: 'verified',
        validation: '现场核对',
      },
    ],
  });
  const [value] = created.blueprint.values;
  const reference = { kind: 'value' as const, id: value.id };
  const challenge: BlueprintAiItem = {
    id: randomUUID(),
    type: 'value_challenge',
    references: [reference],
    data: { valueId: value.id, challenge: '会否增加复核', validation: '对照两组' },
  };
  const feature: BlueprintAiItem = {
    id: randomUUID(),
    type: 'feature',
    references: [reference],
    data: {
      title: '合成特性',
      description: '功能定义',
      valueIds: [value.id],
      priority: 'should',
      phase: 'mvp',
      wontReason: '',
    },
  };
  const valueProjection = {
    id: value.id,
    advantage: value.advantage,
    confidence: value.confidence,
    validation: value.validation,
  };
  const challengeRun = await f.seed('challenge_value', [challenge], { values: [valueProjection] });
  const secondFeature = { ...feature, id: randomUUID() };
  const featureRun = await f.seed('derive_features', [feature, secondFeature], { values: [valueProjection] });
  const challenged = (
    await f.adopt.adopt(f.id, challengeRun.id, { itemId: challenge.id, baseRevision: created.blueprint.revision })
  ).detail.blueprint;
  assert.deepEqual(challenged.values, [value]);
  assert.match(challenged.vision.risks[0].text, /待验证.*会否增加复核\n验证建议：对照两组/);
  const featured = (await f.adopt.adopt(f.id, featureRun.id, { itemId: feature.id, baseRevision: challenged.revision }))
    .detail.blueprint;
  assert.deepEqual(featured.features[0].valueIds, [value.id]);
  const edited = (
    await f.blueprints.update(f.id, {
      section: 'values',
      baseRevision: featured.revision,
      data: [{ ...value, confidence: 'assumed' }],
    })
  ).blueprint;
  await assert.rejects(
    f.adopt.adopt(f.id, featureRun.id, { itemId: secondFeature.id, baseRevision: edited.revision }),
    { code: 'BLUEPRINT_AI_STALE_INPUT' },
  );
  assert.deepEqual((await f.blueprints.getForAi(f.id)).features, featured.features);

  const concept: BlueprintAiItem = {
    id: randomUUID(),
    type: 'blueprint',
    references: [{ kind: 'blueprint', id: f.id }],
    data: {
      oneLiner: '草稿一句话',
      background: '背景草稿',
      businessGoal: '目标草稿',
      constraints: '边界草稿',
      northStar: '北极星',
      targetScope: '适用',
      outOfScope: '不适用',
    },
  };
  const conceptInput = {
    id: f.id,
    title: edited.title,
    oneLiner: edited.oneLiner,
    ...edited.context,
    northStar: edited.vision.northStar,
    targetScope: '',
    outOfScope: '',
  };
  const old = await f.seed('draft_blueprint', [concept], { blueprint: conceptInput });
  const manual = (
    await f.blueprints.update(f.id, {
      section: 'context',
      baseRevision: edited.revision,
      data: { ...edited.context, background: '人工更新' },
    })
  ).blueprint;
  await assert.rejects(f.adopt.adopt(f.id, old.id, { itemId: concept.id, baseRevision: manual.revision }), {
    code: 'BLUEPRINT_AI_STALE_INPUT',
  });
  const fresh = await f.seed('draft_blueprint', [concept], { blueprint: { ...conceptInput, ...manual.context } });
  const adopted = (await f.adopt.adopt(f.id, fresh.id, { itemId: concept.id, baseRevision: manual.revision })).detail
    .blueprint;
  assert.equal(adopted.oneLiner, concept.data.oneLiner);
  assert.equal(adopted.vision.northStar, concept.data.northStar);
  assert.deepEqual(adopted.vision.risks, challenged.vision.risks);
  const noChange = await f.seed('draft_blueprint', [{ ...concept, id: randomUUID() }], {
    blueprint: { id: f.id, title: adopted.title, ...concept.data },
  });
  await assert.rejects(
    f.adopt.adopt(f.id, noChange.id, { itemId: noChange.items[0].id, baseRevision: adopted.revision }),
    { code: 'BLUEPRINT_AI_NO_CHANGE' },
  );
});

test('PB04 recovers a lost adoption response across ISO weeks, manual edits and backup restore', async (t) => {
  const f = await fixture(t);
  const weeks = ['2026-W49', '2026-W50'];
  const items: BlueprintAiItem[] = weeks.map((week) => ({
    id: randomUUID(),
    type: 'weekly_task',
    references: [{ kind: 'blueprint', id: f.id }],
    data: { week, title: '草稿任务', deliverable: '可核对产物', estimatedDays: 1.5 },
  }));
  const initial = await f.blueprints.getForAi(f.id);
  const blueprintInput = { id: f.id, title: initial.title, oneLiner: initial.oneLiner };
  const run = await f.seed('draft_weekly_tasks', items, { weeks, blueprint: blueprintInput });
  const firstBody = { itemId: items[0].id, baseRevision: 1 };
  f.failNextResponse();
  await assert.rejects(f.adopt.adopt(f.id, run.id, firstBody), /模拟写入后读取响应失败/);
  const before = await f.plans.get(weeks[0]);
  assert.equal(before.tasks.length, 1);
  const task = before.tasks[0];
  await f.plans.execute(weeks[0], {
    operationId: randomUUID(),
    baseRevision: before.revision,
    command: {
      type: 'update_task',
      ownerWeek: task.ownerWeek,
      taskId: task.id,
      status: 'doing',
      title: '人工修订任务',
      expectedOutput: task.expectedOutput,
      actualOutput: '',
      estimateDays: task.estimateDays,
      links: task.links,
    },
  });
  const blueprint = (
    await f.blueprints.update(f.id, {
      section: 'meta',
      baseRevision: 1,
      data: { title: '合成构想', oneLiner: '手工修订', status: 'exploring' },
    })
  ).blueprint;
  const first = await f.adopt.adopt(f.id, run.id, firstBody);
  assert.equal(first.receipt.id, task.id);
  assert.equal(first.receipt.at, task.createdAt);
  await assert.rejects(f.adopt.adopt(f.id, run.id, { itemId: items[1].id, baseRevision: blueprint.revision }), {
    code: 'BLUEPRINT_AI_STALE_INPUT',
  });
  const restoredInput = (
    await f.blueprints.update(f.id, {
      section: 'meta',
      baseRevision: blueprint.revision,
      data: { title: initial.title, oneLiner: initial.oneLiner, status: 'planning' },
    })
  ).blueprint;
  const secondBody = { itemId: items[1].id, baseRevision: restoredInput.revision };
  const second = await f.adopt.adopt(f.id, run.id, secondBody);
  assert.equal(second.receipt.week, weeks[1]);
  const archiveRoot = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb04-adoption-backup-'));
  t.after(() => rm(archiveRoot, { recursive: true, force: true }));
  const archive = path.join(archiveRoot, 'backup.json');
  const restored = path.join(archiveRoot, 'restored');
  await exportWorkspace(f.root, archive);
  await restoreWorkspace(archive, restored);
  const { raws, wiki, work } = f.storeDependencies;
  const b = new ProductBlueprintStore(restored, raws, wiki, work);
  const w = new WeeklyPlanStore(restored, b, work);
  const adopt = new BlueprintAiAdoption(b, w, f.readers);
  for (const [index, week] of weeks.entries()) {
    const file = path.join('weekly-plans', week + '.json');
    assert.deepEqual(await readFile(path.join(restored, file)), await readFile(path.join(f.root, file)));
    const { tasks } = await w.get(week);
    assert.equal(tasks.length, 1);
    assert.deepEqual(tasks[0].aiSource, { blueprintId: f.id, runId: run.id, itemId: items[index].id });
  }
  assert.equal((await w.get(weeks[0])).tasks[0].title, '人工修订任务');
  assert.deepEqual((await adopt.adopt(f.id, run.id, firstBody)).run.receipts, [first.receipt, second.receipt]);
});
