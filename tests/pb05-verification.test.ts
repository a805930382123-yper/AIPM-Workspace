import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import type {
  BlueprintVerificationConfirmation,
  BlueprintVerificationSource,
} from '../services/product-blueprints/types.ts';
import { RawStore } from '../services/raw/store.ts';
import { StorageError } from '../services/storage/files.ts';
import { WorkItemStore } from '../services/work-items/store.ts';

const quote = '店员周一手工检查货架。';
const conclusion = '每周手工检查货架耗时。';
const errorCode = (code: string) => (error: unknown) => error instanceof StorageError && error.code === code;
const invalid = errorCode('INVALID_PRODUCT_BLUEPRINT');
const conflict = errorCode('REVISION_CONFLICT');

function stores(root: string) {
  const raw = new RawStore(root);
  const work = new WorkItemStore(root, raw);
  const wiki = { get: async () => undefined, list: async () => [] };
  return { raw, work, blueprintStore: new ProductBlueprintStore(root, raw, wiki, work) };
}

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb05-verification-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('FMCG_LLM_') || key.startsWith('EMBEDDING_')) delete process.env[key];
  }
  process.env.FMCG_DATA_DIR = root;
  process.env.FMCG_LLM_CONFIG_FILE = path.join(root, 'missing-config.json');
  const { raw, work, blueprintStore } = stores(root);
  await raw.initialize();
  const rawId = (
    await raw.create({
      title: '合成访谈',
      sourceType: 'customer',
      sourceName: '合成数据',
      tags: [],
      body: quote,
    })
  ).id;
  const { blueprint } = await blueprintStore.create({ title: '货架试点' });
  const id = blueprint.id;
  const links = await blueprintStore.update(id, {
    baseRevision: blueprint.revision,
    section: 'links',
    data: { rawIds: [rawId], wikiIds: [], workItemIds: [] },
  });
  const questions = await blueprintStore.update(id, {
    baseRevision: links.blueprint.revision,
    section: 'pains',
    data: [
      { id: 'new:q', text: '是否需要手工对货架？', kind: 'question', severity: 'high' },
      { id: 'new:i', text: '推断', kind: 'inference', severity: 'medium' },
    ],
  });
  const values = await blueprintStore.update(id, {
    baseRevision: questions.blueprint.revision,
    section: 'values',
    data: [
      {
        id: 'new:v',
        personaIds: [],
        painIds: [questions.idMap['new:q']],
        advantage: '电子清单能缩短核对时间',
        confidence: 'assumed',
        validation: '比较两周试点记录',
      },
    ],
  });
  const source: BlueprintVerificationSource = { kind: 'value', id: values.idMap['new:v'] };
  const pain: BlueprintVerificationSource = { kind: 'pain', id: questions.idMap['new:q'] };
  return { root, work, raw, blueprintStore, id, source, pain, rawId, values, inferId: questions.idMap['new:i'] };
}

test('PB05 creates one item per saved assumption after concurrent clicks, interrupted linking and restart', async (t) => {
  const f = await fixture(t);
  const { blueprintStore, id, pain, rawId, source, values, work } = f;
  assert.equal(values.blueprint.verifications, undefined);
  const input = { source, baseRevision: values.blueprint.revision };
  await assert.rejects(blueprintStore.createVerification(id, { ...input, baseRevision: 1 }, work), conflict);
  await assert.rejects(
    blueprintStore.createVerification(id, { ...input, source: { ...pain, id: f.inferId } }, work),
    invalid,
  );
  await assert.rejects(
    blueprintStore.createVerification(id, { ...input, source: { ...pain, id: 'new:unsaved' } }, work),
    invalid,
  );
  assert.deepEqual(await work.list(), []);

  const interrupted: Pick<WorkItemStore, 'create'> = {
    create: async (...args) => {
      await work.create(...args);
      throw Error('interrupted after work item write');
    },
  };
  await assert.rejects(blueprintStore.createVerification(id, input, interrupted), /interrupted/);
  const [orphan] = await work.list();
  assert.equal((await blueprintStore.get(id)).blueprint.verifications, undefined);

  const restarted = stores(f.root);
  const [first, second] = await Promise.all([
    restarted.blueprintStore.createVerification(id, input, restarted.work),
    restarted.blueprintStore.createVerification(id, input, restarted.work),
  ]);
  assert.deepEqual(first, second);
  assert.equal(first.blueprint.verifications?.[0].workItemId, orphan.id);
  assert.deepEqual(first.blueprint.links.workItemIds, [orphan.id]);
  assert.equal((await work.list()).length, 1);
  const valueItem = await work.get(orphan.id);
  assert.equal(valueItem.kind, 'product_analysis');
  assert.match(valueItem.analysis?.goal ?? '', /电子清单能缩短核对时间[\s\S]*比较两周试点记录/);
  assert.deepEqual(valueItem.rawIds, [rawId]);

  const question = await restarted.blueprintStore.createVerification(
    id,
    { source: pain, baseRevision: first.blueprint.revision },
    restarted.work,
  );
  const painId = question.blueprint.verifications?.[1].workItemId;
  assert.ok(painId);
  assert.match((await work.get(painId)).analysis?.goal ?? '', /是否需要手工对货架/);
  assert.equal(question.blueprint.pains[0].kind, 'question');
});

test('PB05 confirms an excerpt of saved conclusions once, with the original hypothesis and current Raw evidence', async (t) => {
  const { blueprintStore, id, work, source, pain, raw, rawId, values, root } = await fixture(t);
  const linked = await blueprintStore.createVerification(id, { source, baseRevision: values.blueprint.revision }, work);
  const entry = linked.blueprint.verifications![0];
  const input: BlueprintVerificationConfirmation = {
    source,
    baseRevision: linked.blueprint.revision,
    workItemId: entry.workItemId,
    workItemRevision: 1,
    rawId,
    quote,
    text: conclusion,
    severity: 'low',
  };
  await assert.rejects(blueprintStore.confirmVerification(id, input, work), invalid);
  const saved = await work.update(entry.workItemId, {
    baseRevision: 1,
    analysis: { confirmedConclusions: `试点结论：${conclusion} 后续仍需跟踪。`, openQuestions: '未核实猜测' },
  });
  await assert.rejects(blueprintStore.confirmVerification(id, input, work), conflict);
  input.workItemRevision = saved.revision;
  const restricted = await raw.createMeetingRegistration({
    id: randomUUID(),
    title: '合成受限来源',
    sourceName: '合成数据',
    tags: [],
    body: quote,
    importedAt: new Date().toISOString(),
    origin: {
      kind: 'meeting',
      meeting_id: randomUUID(),
      import_id: randomUUID(),
      original_sha256: 'a'.repeat(64),
      registered_confidentiality: 'Restricted',
      processing_policy: 'meeting_local_only',
    },
  });
  const anotherRaw = await raw.create({
    title: '相同句子但未关联的 Raw',
    sourceType: 'customer',
    sourceName: '合成数据',
    tags: [],
    body: quote,
  });
  for (const override of [
    { source: pain },
    { workItemId: randomUUID() },
    { rawId: anotherRaw.id },
    { rawId: restricted.record.id },
    { quote: '店员每周一检查货架。' },
    { quote: '' },
    { text: '未核实猜测' },
    { text: '' },
    { severity: 'critical' },
  ]) {
    await assert.rejects(blueprintStore.confirmVerification(id, { ...input, ...override }, work), invalid);
  }
  const changed = await blueprintStore.update(id, {
    baseRevision: linked.blueprint.revision,
    section: 'context',
    data: { background: '人工更新', businessGoal: '', constraints: '' },
  });
  await assert.rejects(blueprintStore.confirmVerification(id, input, work), conflict);
  input.baseRevision = changed.blueprint.revision;
  assert.equal(changed.blueprint.pains.filter((p) => p.kind === 'fact').length, 0);
  const [confirmed, retry] = await Promise.all([
    blueprintStore.confirmVerification(id, input, work),
    blueprintStore.confirmVerification(id, input, work),
  ]);
  assert.deepEqual(confirmed, retry);
  assert.deepEqual(confirmed.blueprint.values, values.blueprint.values);
  const facts = confirmed.blueprint.pains.filter((p) => p.kind === 'fact');
  assert.equal(facts.length, 1);
  assert.equal(facts[0].text, conclusion);
  assert.equal(facts[0].severity, 'low');
  assert.deepEqual(facts[0].evidence, { rawId, quote });
  assert.deepEqual(confirmed.blueprint.verifications, [
    {
      source,
      workItemId: entry.workItemId,
      result: {
        painId: facts[0].id,
        workItemRevision: saved.revision,
        blueprintRevision: confirmed.blueprint.revision,
      },
    },
  ]);
  const restarted = stores(root);
  assert.deepEqual(await restarted.blueprintStore.get(id), confirmed);
  assert.deepEqual(await restarted.blueprintStore.confirmVerification(id, input, restarted.work), confirmed);
  await assert.rejects(
    blueprintStore.confirmVerification(id, { ...input, severity: 'high' }, work),
    errorCode('VERIFICATION_ALREADY_CONFIRMED'),
  );
  await raw.delete(rawId);
  const hidden = await blueprintStore.get(id);
  assert.equal(hidden.blueprint.pains.find((p) => p.id === facts[0].id)?.evidence?.quote, undefined);
  await assert.rejects(blueprintStore.confirmVerification(id, input, work), invalid);
});

test('PB05 backup restores a result and an old blueprint without verification data', async (t) => {
  const { blueprintStore, id, work, pain, rawId, values, root } = await fixture(t);
  const archive = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb05-verification-backup-'));
  t.after(() => rm(archive, { recursive: true, force: true }));
  await exportWorkspace(root, path.join(archive, 'legacy.json'));
  const linked = await blueprintStore.createVerification(
    id,
    { source: pain, baseRevision: values.blueprint.revision },
    work,
  );
  const { workItemId } = linked.blueprint.verifications![0];
  const item = await work.update(workItemId, { baseRevision: 1, analysis: { confirmedConclusions: conclusion } });
  const confirmed = await blueprintStore.confirmVerification(
    id,
    {
      source: pain,
      baseRevision: linked.blueprint.revision,
      workItemId,
      workItemRevision: item.revision,
      rawId,
      quote,
      text: conclusion,
      severity: 'high',
    },
    work,
  );
  assert.equal(confirmed.blueprint.pains[0].kind, 'question');
  assert.equal(confirmed.blueprint.pains.find((p) => p.kind === 'fact')?.severity, 'high');
  await exportWorkspace(root, path.join(archive, 'new.json'));

  const restored = path.join(archive, 'restored-new');
  await restoreWorkspace(path.join(archive, 'new.json'), restored);
  const loaded = stores(restored);
  assert.deepEqual(await loaded.blueprintStore.get(id), confirmed);
  assert.deepEqual(await loaded.work.get(workItemId), item);

  const legacy = path.join(archive, 'restored-legacy');
  await restoreWorkspace(path.join(archive, 'legacy.json'), legacy);
  const legacyStore = stores(legacy);
  assert.equal((await legacyStore.blueprintStore.get(id)).blueprint.verifications, undefined);
  const updated = await legacyStore.blueprintStore.update(id, {
    baseRevision: values.blueprint.revision,
    section: 'meta',
    data: { title: '旧构想仍可编辑', oneLiner: '', status: 'exploring' },
  });
  assert.equal(updated.blueprint.title, '旧构想仍可编辑');
});

test('PB05 refuses to create a fact for a removed assumption even with the current version', async (t) => {
  const { blueprintStore, id, work, source, rawId, values } = await fixture(t);
  const linked = await blueprintStore.createVerification(id, { source, baseRevision: values.blueprint.revision }, work);
  const { workItemId } = linked.blueprint.verifications![0];
  const item = await work.update(workItemId, { baseRevision: 1, analysis: { confirmedConclusions: conclusion } });
  const removed = await blueprintStore.update(id, {
    baseRevision: linked.blueprint.revision,
    section: 'values',
    data: [],
  });
  const input: BlueprintVerificationConfirmation = {
    source,
    baseRevision: linked.blueprint.revision,
    workItemId,
    workItemRevision: item.revision,
    rawId,
    quote,
    text: conclusion,
    severity: 'low',
  };
  await assert.rejects(blueprintStore.confirmVerification(id, input, work), conflict);
  await assert.rejects(
    blueprintStore.confirmVerification(id, { ...input, baseRevision: removed.blueprint.revision }, work),
    invalid,
  );
  assert.deepEqual(await blueprintStore.get(id), {
    blueprint: removed.blueprint,
    checks: removed.checks,
    sources: removed.sources,
  });
});
