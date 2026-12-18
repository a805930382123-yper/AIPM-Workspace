import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import express, { type ErrorRequestHandler } from 'express';
import yaml from 'js-yaml';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { registerBlueprintSnapshotRoutes } from '../server/blueprint-snapshots-api.ts';
import { registerProductBlueprintRoutes } from '../server/product-blueprints-api.ts';
import { applyProposal } from '../services/product-blueprints/design.ts';
import { exportBlueprint } from '../services/product-blueprints/export.ts';
import { exportPrd } from '../services/product-blueprints/prd.ts';
import { BlueprintSnapshotStore } from '../services/product-blueprints/snapshots.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import type {
  Blueprint,
  BlueprintDetail,
  BlueprintVerificationDecisionInput,
} from '../services/product-blueprints/types.ts';
import { RawStore } from '../services/raw/store.ts';
import { StorageError } from '../services/storage/files.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { WikiStore } from '../services/wiki/store.ts';
import { WorkItemStore } from '../services/work-items/store.ts';

const question = '门店缺货是否源于缺少补货建议';
const facts = '试点直营高客流门店需要每天提醒 FACT_SENTINEL';
const quote = '库存低于安全水平时发送通知 QUOTE_SENTINEL。';
const scope = '仅适用于华东高客流直营门店 SCOPE_SENTINEL';
const rationale = '先试点提醒 RATIONALE_SENTINEL';
const token = { 'x-fmcg-weekly-plan-token': 'pb07-token' };
const invalid = { code: 'INVALID_PRODUCT_BLUEPRINT', status: 400 };
const unavailable = { code: 'BLUEPRINT_SNAPSHOT_SOURCE_UNAVAILABLE', status: 409 };
const pending = (prd: string) => prd.split('## 待确认问题')[1];
const evidence = (prd: string) => prd.split('## 使用者与证据')[1].split('## 整体业务逻辑')[0];

function stores(root: string) {
  const raws = new RawStore(root);
  const work = new WorkItemStore(root, raws);
  const wiki = new WikiStore(root, raws);
  const blueprints = new ProductBlueprintStore(root, raws, wiki, work);
  const snapshots = new BlueprintSnapshotStore(root, blueprints, raws, wiki, work);
  return { raws, work, blueprints, snapshots };
}

async function setup(t: TestContext, workOnlyRaw = false, kind: 'pain' | 'value' = 'pain') {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb07-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'data');
  const { raws, work, blueprints, snapshots } = stores(root);
  await raws.initialize();
  const note = (title: string, body: string) =>
    raws.create({
      title,
      sourceType: 'note',
      sourceName: 'PB07',
      tags: [],
      body,
    });
  const a = await note('样本 RAW_A_SENTINEL', quote);
  const b = workOnlyRaw ? await note('样本 RAW_B_SENTINEL', '额外样本 B_BODY_SENTINEL') : undefined;
  const created = await blueprints.create({ title: '门店补货试点' });
  const id = created.blueprint.id;
  let detail: BlueprintDetail = created;
  const save = async (section: string, data: unknown) => {
    detail = await blueprints.update(id, { section, data, baseRevision: detail.blueprint.revision });
    return detail;
  };
  const seeded = await save('document', {
    links: { rawIds: [a.id], wikiIds: [], workItemIds: [] },
    seed: { researchQuestions: [question, question] },
    pains: [{ id: 'new:p', kind: 'question', severity: 'high', text: question }],
    values: [
      {
        id: 'new:v',
        advantage: '及时发现缺货',
        validation: '比较两周门店缺货率',
        confidence: 'assumed',
        personaIds: [],
        painIds: [],
      },
    ],
  });
  const source = { kind, id: kind === 'pain' ? seeded.blueprint.pains[0].id : seeded.blueprint.values[0].id };
  detail = await blueprints.createVerification(id, { source, baseRevision: seeded.blueprint.revision }, work);
  const workItemId = detail.blueprint.verifications![0].workItemId;
  let item = await work.update(workItemId, {
    baseRevision: 1,
    analysis: { confirmedConclusions: facts },
    rawIds: b ? [a.id, b.id] : [a.id],
  });
  const workUpdate = async (data: object) => {
    item = await work.update(workItemId, { ...data, baseRevision: item.revision });
  };
  const confirm = async () => {
    detail = await blueprints.confirmVerification(
      id,
      {
        source,
        workItemId,
        rawId: a.id,
        quote,
        text: facts,
        severity: 'high',
        baseRevision: detail.blueprint.revision,
        workItemRevision: item.revision,
      },
      work,
    );
    return detail;
  };
  const input = (overrides: Partial<BlueprintVerificationDecisionInput> = {}): BlueprintVerificationDecisionInput => ({
    source,
    workItemId,
    baseRevision: detail.blueprint.revision,
    verdict: 'partial',
    action: 'adopt',
    rationale,
    scope,
    ...overrides,
  });
  const decide = async (overrides?: Partial<BlueprintVerificationDecisionInput>) => {
    detail = await blueprints.recordVerificationDecision(id, input(overrides));
    return detail.blueprint.verifications![0].decision!;
  };
  const restrict = async (rawId: string) => {
    const file = path.join(root, 'knowledge', 'raw', 'notes', rawId + '.md');
    const original = await readFile(file, 'utf8');
    const origin = {
      kind: 'meeting',
      meeting_id: randomUUID(),
      import_id: randomUUID(),
      original_sha256: 'a'.repeat(64),
      registered_confidentiality: 'Restricted',
      processing_policy: 'meeting_local_only',
    };
    await writeFile(file, original.replace('---\n', '---\n' + yaml.dump({ origin })));
    return () => writeFile(file, original);
  };
  const refresh = async () => (detail = await blueprints.get(id));
  return {
    temp,
    root,
    a,
    b,
    raws,
    blueprints,
    snapshots,
    work,
    workUpdate,
    id,
    source,
    save,
    confirm,
    input,
    decide,
    restrict,
    refresh,
    workItemId,
    detail: () => detail,
    file: path.join(root, 'product-blueprints', id + '.json'),
  };
}

async function serve(t: TestContext, f: Awaited<ReturnType<typeof setup>>) {
  const app = express();
  app.use(express.json());
  const authorized = (req: express.Request) =>
    req.get('x-fmcg-weekly-plan-token') === token['x-fmcg-weekly-plan-token'];
  registerProductBlueprintRoutes(app, f.blueprints, {} as never, {} as never, authorized, f.work);
  registerBlueprintSnapshotRoutes(app, f.snapshots, authorized);
  const handler: ErrorRequestHandler = (error, _req, res, next) => {
    if (!(error instanceof StorageError)) return next(error);
    res.status(error.status).json({ error: { code: error.code, details: error.details } });
  };
  app.use(handler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/product-blueprints';
  return { base, url: base + '/' + f.id };
}

test('PB07 quotes rank matching sentences only and skip unavailable Raw', async (t) => {
  const f = await setup(t);
  await f.workUpdate({ analysis: { confirmedConclusions: '苹果季节不同' } });
  assert.deepEqual(await f.blueprints.verificationQuotes(f.id, f.workItemId), { items: [] });
  await f.workUpdate({ analysis: { confirmedConclusions: '库存低于安全水平' } });
  assert.deepEqual(await f.blueprints.verificationQuotes(f.id, f.workItemId), { items: [{ rawId: f.a.id, quote }] });
  await f.restrict(f.a.id);
  assert.deepEqual(await f.blueprints.verificationQuotes(f.id, f.workItemId), { items: [] });
});

test('PB07 manual decisions are normalized, revisioned, idempotent and guarded by HTTP permissions', async (t) => {
  const f = await setup(t, false, 'value');
  const plan = new WeeklyPlanStore(f.root, f.blueprints, f.work);
  const week = '2026-W51';
  const before = await plan.get(week);
  await assert.rejects(f.decide(), invalid);
  const initial = await f.decide({ verdict: 'insufficient', scope: ' ', action: 'defer', rationale: ' 样本不足 ' });
  assert.equal(initial.rationale, '样本不足');
  assert.equal(initial.scope, undefined);
  await f.confirm();
  assert.deepEqual(f.detail().blueprint.verifications![0].decision, initial);
  await f.decide({ verdict: 'insufficient', action: 'defer', rationale: '引文有效，样本仍不足' });
  const { url } = await serve(t, f);
  const route = url + '/verifications/decision';
  const input = f.input();
  const post = (payload: typeof input, headers: Record<string, string>) =>
    fetch(route, { method: 'POST', body: JSON.stringify(payload), headers });
  const headers = { ...token, 'content-type': 'application/json' };
  for (const [extra, status] of [
    [{ origin: 'https://outside.example' }, 403],
    [{ 'x-fmcg-weekly-plan-token': 'invalid' }, 403],
    [{ 'content-type': 'text/plain' }, 415],
  ] as const) {
    const response = await post(input, { ...headers, ...extra });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    await response.text();
  }
  const [first, second] = await Promise.all([post(input, headers), post(input, headers)]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const firstDetail = (await first.json()) as BlueprintDetail;
  assert.deepEqual(await second.json(), firstDetail);
  const next = firstDetail.blueprint.verifications![0].decision!;
  assert.equal(next.blueprintRevision, input.baseRevision + 1);
  assert.equal(next.decisionId, initial.decisionId);
  assert.equal(next.verdict, 'partial');
  assert.equal(next.scope, scope);
  assert.equal(firstDetail.blueprint.decisions?.length, 1);
  const bytes = await readFile(f.file);
  for (const baseRevision of [input.baseRevision, next.blueprintRevision]) {
    const reply = await post({ ...input, baseRevision }, headers);
    assert.equal(reply.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await reply.json(), firstDetail);
  }
  assert.deepEqual(await readFile(f.file), bytes);
  const conflict = await post({ ...input, rationale: '另一个理由' }, headers);
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), {
    error: { code: 'REVISION_CONFLICT', details: { currentRevision: next.blueprintRevision } },
  });
  await f.refresh();
  for (const [verdict, action] of [
    ['supported', 'adopt'],
    ['refuted', 'drop'],
  ] as const) {
    const decision = await f.decide({ verdict, action });
    const row = f.detail().blueprint.decisions![0];
    assert.equal(row.id, initial.decisionId);
    assert.deepEqual(
      { verdict, action, scope, rationale },
      {
        verdict: row.verdict,
        action: row.action,
        scope: row.scope,
        rationale: row.rationale,
      },
    );
    assert.equal(decision.blueprintRevision, f.detail().blueprint.revision);
  }
  assert.equal(f.detail().blueprint.values[0].confidence, 'assumed');
  assert.equal(f.detail().blueprint.pains[0].kind, 'question');
  assert.deepEqual(await plan.get(week), before);
});

test('PB07 blocks tampering of both managed decisions and backfilled facts', async (t) => {
  const f = await setup(t);
  await f.confirm();
  const d = await f.decide();
  const { blueprint } = f.detail();
  const managed = blueprint.decisions![0];
  const fake = { id: 'new:fake', title: '伪造决策', rationale };
  const { url } = await serve(t, f);
  const put = (section: string, data: unknown) =>
    fetch(url, {
      method: 'PUT',
      headers: { ...token, 'content-type': 'application/json' },
      body: JSON.stringify({ section, data, baseRevision: blueprint.revision }),
    });
  const bytes = await readFile(f.file);
  for (const decisions of [
    [],
    [{ ...managed, title: '改标题' }],
    [{ ...managed, rationale: '改理由' }],
    [{ ...managed, scope: '改范围' }],
    [{ ...managed, verdict: 'refuted' }],
    [{ ...managed, action: 'drop' }],
    [{ ...managed, verificationSource: { ...f.source, kind: 'value' } }],
    [{ id: managed.id, title: managed.title, rationale: managed.rationale }],
    ...Object.entries({ verdict: 'partial', scope, action: 'adopt', verificationSource: f.source }).map(([k, v]) => [
      managed,
      { ...fake, [k]: v },
    ]),
  ]) {
    const response = await put('document', { decisions });
    assert.equal(response.status, 400);
    assert.equal(((await response.json()) as { error: { code: string } }).error.code, invalid.code);
  }
  for (const data of [
    { ...fake, action: 'adopt' },
    { id: d.decisionId, rationale: 'Studio 覆盖' },
  ])
    assert.throws(
      () => applyProposal(structuredClone(blueprint), { id: randomUUID(), kind: 'decision', data }),
      invalid,
    );
  const fact = blueprint.pains[1];
  for (const patch of [
    { kind: 'inference' },
    { text: '不同事实' },
    { evidence: { ...fact.evidence, quote: '库存' } },
  ]) {
    const pains = [blueprint.pains[0], { ...fact, ...patch }];
    for (const [section, data] of [
      ['pains', pains],
      ['users', { ...blueprint, pains }],
      ['document', { pains }],
    ] as const) {
      const response = await put(section, data);
      assert.equal(response.status, 400);
      await response.text();
    }
  }
  assert.deepEqual(await readFile(f.file), bytes);
  await f.save('pains', [blueprint.pains[0]]);
  assert.match(pending(exportPrd(f.detail())), /原回填事实已移除/);
  await assert.rejects(f.decide(), invalid);
  assert.equal((await f.decide({ verdict: 'insufficient' })).decisionId, d.decisionId);
});

test('PB07 four versions distinguish valid, mismatched, unlinked and restricted evidence', async (t) => {
  const f = await setup(t);
  const { url, base } = await serve(t, f);
  const read = async (suffix: string) => {
    const response = await fetch(url + suffix);
    assert.equal(response.status, 200);
    return response.text();
  };
  const prd = () => read('/export?format=prd');
  assert.ok(evidence(await prd()).includes(question));
  assert.ok(pending(await prd()).includes(question));
  await f.confirm();
  assert.ok(pending(await prd()).includes(question));
  await f.decide();
  const version2 = await prd();
  assert.equal(evidence(version2).split(facts).length - 1, 1);
  for (const text of [quote, '部分支持', scope, '采纳', rationale]) assert.ok(evidence(version2).includes(text));
  assert.ok(!pending(version2).includes(question));
  assert.match(pending(version2), /暂无待确认问题/);
  const fact = f.detail().blueprint.pains[1];
  await f.save(
    'values',
    f.detail().blueprint.values.map((v) => ({ ...v, painIds: [fact.id] })),
  );
  const { id: snapshot } = await f.snapshots.create(f.id, {
    baseRevision: f.detail().blueprint.revision,
    review: '初次评审',
  });
  const snapshotFile = path.join(f.root, 'product-blueprints', 'snapshots', f.id, snapshot + '.json');
  const snapshotBytes = await readFile(snapshotFile);
  const preserved = await f.snapshots.get(f.id, snapshot);
  assert.equal(preserved.available, true);
  assert.match(preserved.markdown, /验证结论与产品决策/);
  assert.ok((await read('/export')).replaceAll('\\_', '_').includes(facts));
  const archive = path.join(f.temp, 'pb07.json');
  const restored = path.join(f.temp, 'restored');
  await exportWorkspace(f.root, archive);
  await restoreWorkspace(archive, restored);
  for (const file of [f.file, snapshotFile]) {
    assert.deepEqual(await readFile(path.join(restored, path.relative(f.root, file))), await readFile(file));
  }
  assert.deepEqual(await stores(restored).blueprints.get(f.id), await f.blueprints.get(f.id));
  await f.raws.updateBody(
    f.a.id,
    {
      body: '更新后的正文不包含原引文。',
      expectedBodySha256: f.a.bodySha256,
      expectedBodyRevision: 0,
    },
    async () => {},
  );
  assert.match(evidence(await prd()), /原文失配，待复核/);
  assert.match(pending(await prd()), /原验证依据原文失配/);
  await assert.rejects(f.decide(), invalid);
  assert.equal((await f.decide({ verdict: 'insufficient' })).verdict, 'insufficient');
  const links = f.detail().blueprint.links;
  await f.save('links', { ...links, rawIds: [] });
  assert.match(pending(await prd()), /原验证来源已取消关联/);
  assert.ok(!evidence(await prd()).includes(quote));
  assert.deepEqual(await readFile(snapshotFile), snapshotBytes);
  await f.save('links', links);
  await f.restrict(f.a.id);
  assert.match(pending(await prd()), /原验证来源受限或不可用/);
  const snapshotDetail = await f.snapshots.get(f.id, snapshot);
  assert.equal(snapshotDetail.available, false);
  assert.deepEqual(await readFile(snapshotFile), snapshotBytes);
  for (const output of [
    await prd(),
    await read(''),
    await read('/export'),
    await read('/snapshots/' + snapshot),
    await (await fetch(base)).text(),
    JSON.stringify(await f.blueprints.weeklySummaries()),
    JSON.stringify(await f.blueprints.listPendingVerifications()),
  ]) {
    assert.doesNotMatch(output.replaceAll('\\_', '_'), /(?:RAW_A|QUOTE|FACT|SCOPE|RATIONALE)_SENTINEL/);
  }
  await assert.rejects(
    f.snapshots.create(f.id, { baseRevision: f.detail().blueprint.revision, review: '新评审' }),
    unavailable,
  );
});

for (const phase of ['pending', 'fact', 'decided', 'history'] as const) {
  test('PB07 work-only restricted lineage across outlets and disk round-trip: ' + phase, async (t) => {
    const f = await setup(t, true);
    if (phase === 'fact' || phase === 'decided') await f.confirm();
    if (phase === 'decided') await f.decide();
    if (phase === 'history') {
      await f.decide({ verdict: 'insufficient' });
      await f.workUpdate({ rawIds: [f.a.id] });
    }
    const blueprint = f.detail().blueprint;
    const historical = blueprint.verifications![0].decision;
    if (historical) assert.deepEqual(historical.sourceRawIds, [f.a.id, f.b!.id]);
    const { id } = await f.snapshots.create(f.id, { baseRevision: blueprint.revision, review: '工作来源仍可读' });
    const rawSnapshot = path.join(f.root, 'product-blueprints', 'snapshots', f.id, id + '.json');
    const snapshotBytes = await readFile(rawSnapshot);
    const restoreSource = await f.restrict(f.b!.id);
    const projected = await f.refresh();
    assert.deepEqual(Object.keys(projected), ['blueprint', 'checks', 'sources']);
    assert.equal(projected.blueprint.verifications![0].sourceRestricted, true);
    const result = projected.blueprint.verifications![0].result;
    if (result) {
      const fact = projected.blueprint.pains.find((p) => p.id === result.painId)!;
      assert.deepEqual(
        { text: fact.text, evidence: fact.evidence, redacted: fact.evidenceRedacted },
        { text: '', evidence: { rawId: f.a.id }, redacted: true },
      );
      assert.ok(projected.checks.some((check) => check.code === 'C6' && check.id === fact.id));
    }
    if (historical)
      for (const row of [projected.blueprint.decisions![0], projected.blueprint.verifications![0].decision!]) {
        assert.equal(row.redacted, true);
        assert.equal(row.rationale, '');
        assert.equal(Object.hasOwn(row, 'scope'), false);
      }
    const { base, url } = await serve(t, f);
    for (const endpoint of [base, url, url + '/export', url + '/export?format=prd', url + '/snapshots/' + id]) {
      const response = await fetch(endpoint);
      assert.equal(response.status, 200);
      assert.doesNotMatch(
        (await response.text()).replaceAll('\\_', '_'),
        /(?:RAW_B|B_BODY|QUOTE|FACT|SCOPE|RATIONALE)_SENTINEL/,
      );
    }
    assert.doesNotMatch(JSON.stringify(await f.blueprints.weeklySummaries()), /SENTINEL/);
    assert.deepEqual(await f.blueprints.listPendingVerifications(), []);
    assert.equal((await f.snapshots.get(f.id, id)).available, false);
    assert.deepEqual(await readFile(rawSnapshot), snapshotBytes);
    await assert.rejects(
      f.snapshots.create(f.id, { baseRevision: blueprint.revision, review: '不可保存' }),
      unavailable,
    );
    if (historical)
      await assert.rejects(
        f.decide({
          baseRevision: historical.blueprintRevision - 1,
          verdict: historical.verdict,
          scope,
          rationale,
          action: 'adopt',
        }),
        invalid,
      );
    await assert.rejects(f.decide({ verdict: 'insufficient', rationale: '新理由' }), invalid);

    await f.save('document', { ...projected.blueprint, oneLiner: '保留未脱敏的磁盘记录' });
    const stored = JSON.parse(await readFile(f.file, 'utf8')) as Blueprint;
    assert.deepEqual(stored.pains, blueprint.pains);
    assert.deepEqual(stored.verifications, blueprint.verifications);
    assert.deepEqual(stored.decisions, blueprint.decisions);
    await restoreSource();
    if (result || historical)
      await assert.rejects(f.save('document', { ...f.detail().blueprint }), {
        message: '依据状态已变化，请重新读取。',
      });
  });
}

test('PB07 snapshots retain unlinked verification lineage and hide both older incomplete formats after restore', async (t) => {
  const f = await setup(t, true);
  await f.confirm();
  const current = f.detail().blueprint;
  assert.equal(current.verifications![0].decision, undefined);
  await f.save('links', { ...current.links, workItemIds: [] });
  assert.deepEqual(f.detail().sources.workItems, []);
  assert.equal(f.detail().blueprint.verifications![0].workItemId, f.workItemId);
  const input = { baseRevision: f.detail().blueprint.revision, review: '取消关联后的评审' };
  const snapshot = await f.snapshots.create(f.id, input);
  const snapshotDir = path.join('product-blueprints', 'snapshots', f.id);
  const snapshotFile = (root: string, id: string) => path.join(root, snapshotDir, id + '.json');
  const stored = JSON.parse(await readFile(snapshotFile(f.root, snapshot.id), 'utf8'));
  assert.deepEqual(stored.sources.workItems, []);
  const legacy = { ...stored };
  delete legacy.verificationWorkItemIds;
  delete legacy.workRawIds;
  const incomplete = [legacy, { ...legacy, workRawIds: [] }].map((row) => ({ ...row, id: randomUUID() }));
  for (const row of incomplete) await writeFile(snapshotFile(f.root, row.id), JSON.stringify(row) + '\n');

  const archive = path.join(f.temp, 'snapshot-formats.json');
  const restored = path.join(f.temp, 'restored-snapshot-formats');
  await exportWorkspace(f.root, archive);
  await restoreWorkspace(archive, restored);
  const copies = stores(restored);
  const ids = [snapshot.id, ...incomplete.map((row) => row.id)];
  const bytes = await Promise.all(ids.map((id) => readFile(snapshotFile(f.root, id))));
  for (const [index, id] of ids.entries()) {
    assert.deepEqual(await readFile(snapshotFile(restored, id)), bytes[index]);
    const before = await copies.snapshots.get(f.id, id);
    assert.equal(before.available, true);
    assert.match(before.markdown.replaceAll('\\_', '_'), /FACT_SENTINEL.*\n.*QUOTE_SENTINEL/);
  }

  const { url } = await serve(t, f);
  await f.restrict(f.b!.id);
  const bFile = path.join('knowledge', 'raw', 'notes', f.b!.id + '.md');
  await writeFile(path.join(restored, bFile), await readFile(path.join(f.root, bFile)));
  for (const [index, id] of ids.entries()) {
    const response = await fetch(url + '/snapshots/' + id, { headers: token });
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.doesNotMatch(body.replaceAll('\\_', '_'), /(?:FACT|QUOTE)_SENTINEL/);
    assert.equal(JSON.parse(body).available, false);
    assert.equal((await copies.snapshots.get(f.id, id)).available, false);
    for (const root of [f.root, restored]) assert.deepEqual(await readFile(snapshotFile(root, id)), bytes[index]);
  }
  const denied = await fetch(url + '/snapshots', {
    method: 'POST',
    headers: { ...token, 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  assert.equal(denied.status, 409);
  assert.equal((await denied.json()).error.code, unavailable.code);
  assert.deepEqual(stored.verificationWorkItemIds, [f.workItemId]);
  assert.deepEqual(stored.workRawIds, [f.a.id, f.b!.id]);
});

test('PB07 new snapshots check current verification sources and use saved lineage after work deletion', async (t) => {
  const f = await setup(t, true);
  await f.confirm();
  const current = f.detail().blueprint;
  await f.save('links', { ...current.links, workItemIds: [] });
  const snapshot = await f.snapshots.create(f.id, { baseRevision: f.detail().blueprint.revision, review: '评审' });
  const extra = await f.raws.create({
    title: '随后加入工作事项的资料',
    body: '独立来源',
    sourceName: 'PB07',
    sourceType: 'note',
    tags: [],
  });
  await f.workUpdate({ rawIds: [f.a.id, extra.id] });
  const restore = await f.restrict(extra.id);
  assert.equal((await f.snapshots.get(f.id, snapshot.id)).available, false);
  await restore();
  await f.work.delete(f.workItemId, (await f.work.get(f.workItemId)).revision, () => false);
  assert.equal((await f.snapshots.get(f.id, snapshot.id)).available, true);
  await f.restrict(f.b!.id);
  assert.equal((await f.snapshots.get(f.id, snapshot.id)).available, false);
});

test('PB07 regular decisions leave legacy Markdown unchanged and old snapshots without workRawIds remain readable', async (t) => {
  const f = await setup(t);
  const before = exportBlueprint(f.detail());
  await f.save('document', { decisions: [{ id: 'new:manual', title: '人工决策', rationale: '现有取舍' }] });
  assert.equal(exportBlueprint(f.detail()), before);
  const snap = await f.snapshots.create(f.id, { baseRevision: f.detail().blueprint.revision, review: '旧结构' });
  const file = path.join(f.root, 'product-blueprints', 'snapshots', f.id, snap.id + '.json');
  const snapshot = JSON.parse(await readFile(file, 'utf8'));
  delete snapshot.workRawIds;
  delete snapshot.verificationWorkItemIds;
  await writeFile(file, JSON.stringify(snapshot));
  const archive = path.join(f.temp, 'legacy.json');
  const restored = path.join(f.temp, 'restored');
  await exportWorkspace(f.root, archive);
  await restoreWorkspace(archive, restored);
  const old = stores(restored);
  const legacy = await old.snapshots.get(f.id, snap.id);
  assert.equal(legacy.available, true);
  assert.equal(legacy.markdown, before);
  await old.blueprints.update(f.id, {
    section: 'document',
    baseRevision: f.detail().blueprint.revision,
    data: { decisions: f.detail().blueprint.decisions },
  });
});
