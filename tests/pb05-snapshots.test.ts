import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express, { type ErrorRequestHandler } from 'express';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { registerBlueprintSnapshotRoutes } from '../server/blueprint-snapshots-api.ts';
import type { BlueprintSnapshot, BlueprintSnapshotSummary } from '../services/product-blueprints/snapshot-types.ts';
import { BlueprintSnapshotStore } from '../services/product-blueprints/snapshots.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { RawStore } from '../services/raw/store.ts';
import { StorageError } from '../services/storage/files.ts';
import { WikiStore, type WikiInput } from '../services/wiki/store.ts';
import { WorkItemStore } from '../services/work-items/store.ts';

function stores(root: string) {
  const raws = new RawStore(root);
  const wiki = new WikiStore(root, raws);
  const blueprints = new ProductBlueprintStore(root, raws, wiki, new WorkItemStore(root, raws));
  return { raws, wiki, blueprints, snapshots: new BlueprintSnapshotStore(root, blueprints, raws, wiki) };
}

test('PB05 review snapshots preserve saved revisions through HTTP and new and legacy backups, and hide restricted content', async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb05-snapshots-'));
  t.after(() => rm(temp, { force: true, recursive: true }));
  const data = path.join(temp, 'data');
  const { raws, wiki, blueprints, snapshots } = stores(data);
  await raws.initialize();
  const app = express();
  app.use(express.json());
  registerBlueprintSnapshotRoutes(app, snapshots, (req) => req.get('x-fmcg-weekly-plan-token') === 'test-token');
  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (!(error instanceof StorageError)) return next(error);
    res.status(error.status).json({ error: { code: error.code } });
  };
  app.use(errors);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  let { blueprint } = await blueprints.create({ title: '合成构想', oneLiner: '试点初版' });
  const { id } = blueprint;
  const route = `${base}/api/product-blueprints/${id}/snapshots`;
  const request = async <T>(url: string, status: number, init?: RequestInit): Promise<T> => {
    const response = await fetch(url, init);
    const body: unknown = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return body as T;
  };
  const post = (review: string, baseRevision = blueprint.revision, token = 'test-token'): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-FMCG-Weekly-Plan-Token': token },
    body: JSON.stringify({ baseRevision, review }),
  });
  assert.deepEqual(await request(route, 200), { items: [] });
  const oldArchive = path.join(temp, 'pre-pb05.json');
  await exportWorkspace(data, oldArchive);

  const update = async (section: string, value: unknown) => {
    const detail = await blueprints.update(id, { section, baseRevision: blueprint.revision, data: value });
    blueprint = detail.blueprint;
  };
  const quote = '门店每周检查缺货记录。';
  const raw = await raws.create({
    title: '访谈合成标题',
    sourceType: 'note',
    sourceName: 'PB05',
    body: quote,
    tags: [],
  });
  await update('links', { rawIds: [raw.id], wikiIds: [], workItemIds: [] });
  await update('users', {
    personas: [],
    scenarios: [],
    alternatives: [],
    pains: [{ id: 'new:fact', kind: 'fact', severity: 'high', text: '检查的频率', evidence: { rawId: raw.id, quote } }],
  });
  const updateStage = (title: string, status: string) =>
    update('meta', { title, status, oneLiner: blueprint.oneLiner });
  await updateStage('初版合成构想', 'defining');
  const firstRevision = blueprint.revision;
  const review = '保留历史评审意见。';
  assert.deepEqual(await request(route, 403, post(review, firstRevision, 'wrong')), {
    error: { code: 'WEEKLY_PLAN_TOKEN_INVALID' },
  });
  assert.deepEqual(await request(route, 403, { headers: { Origin: 'https://outside.example' } }), {
    error: { code: 'BLUEPRINT_SNAPSHOT_ORIGIN_FORBIDDEN' },
  });
  assert.deepEqual(await request(route, 400, post('  ')), { error: { code: 'INVALID_BLUEPRINT_SNAPSHOT' } });
  assert.deepEqual(await request(route, 409, post(review, firstRevision - 1)), {
    error: { code: 'REVISION_CONFLICT' },
  });
  assert.deepEqual(await request(route, 200), { items: [] });
  const first = await request<BlueprintSnapshotSummary>(route, 201, post(review));
  assert.equal(first.blueprintRevision, firstRevision);
  assert.equal(first.stage, 'defining');
  assert.ok(Number.isFinite(Date.parse(first.createdAt)));
  assert.deepEqual((await blueprints.get(id)).blueprint, blueprint);

  await updateStage('新版合成构想', 'planning');
  const second = await request<BlueprintSnapshotSummary>(route, 201, post('新版评审'));
  assert.deepEqual(await request(route, 200), { items: [second, first] });
  const historicalRoute = `${route}/${first.id}`;
  const historical = await request<BlueprintSnapshot>(historicalRoute, 200);
  assert.ok(historical.available);
  assert.equal(historical.review, review);
  assert.ok(historical.markdown.includes('初版合成构想'));
  assert.ok(historical.markdown.includes(quote));
  assert.ok(!historical.markdown.includes('新版合成构想'));
  assert.deepEqual(await request(`${route}/${randomUUID()}`, 404), { error: { code: 'BLUEPRINT_SNAPSHOT_NOT_FOUND' } });
  const rawRelative = path.join('knowledge', 'raw', 'notes', `${raw.id}.md`);
  const rawBytes = await readFile(path.join(data, rawRelative));
  const snapshotRelative = path.join('product-blueprints', 'snapshots', id, `${first.id}.json`);
  const snapshotBytes = await readFile(path.join(data, snapshotRelative));
  const newArchive = path.join(temp, 'post-pb05.json');
  await exportWorkspace(data, newArchive);
  const oldRoot = path.join(temp, 'restored-old');
  const newRoot = path.join(temp, 'restored-new');
  await restoreWorkspace(oldArchive, oldRoot);
  await restoreWorkspace(newArchive, newRoot);
  const old = stores(oldRoot);
  assert.deepEqual(await old.snapshots.list(id), []);
  assert.equal((await old.blueprints.get(id)).blueprint.title, '合成构想');
  assert.equal((await old.snapshots.create(id, { baseRevision: 1, review: '兼容旧构想' })).blueprintRevision, 1);
  const restored = stores(newRoot);
  assert.deepEqual(await readFile(path.join(newRoot, snapshotRelative)), snapshotBytes);
  assert.deepEqual(await restored.snapshots.list(id), [second, first]);
  assert.deepEqual(await restored.snapshots.get(id, first.id), historical);
  assert.deepEqual(await readFile(path.join(newRoot, rawRelative)), rawBytes);

  const restricted = rawBytes
    .toString('utf8')
    .replace(
      /^---\r?\n/,
      `---\norigin:\n  kind: meeting\n  meeting_id: ${randomUUID()}\n  import_id: ${randomUUID()}\n  original_sha256: ${'a'.repeat(64)}\n  registered_confidentiality: Restricted\n  processing_policy: meeting_local_only\n`,
    );
  await writeFile(path.join(data, rawRelative), restricted);
  assert.deepEqual(await request(historicalRoute, 200), { ...first, available: false });
  assert.deepEqual(await request(route, 200), { items: [second, first] });
  assert.deepEqual(await request(route, 409, post('受限记录不产生新快照')), {
    error: { code: 'BLUEPRINT_SNAPSHOT_SOURCE_UNAVAILABLE' },
  });
  assert.deepEqual(await readFile(path.join(data, snapshotRelative)), snapshotBytes);
  await writeFile(path.join(data, rawRelative), rawBytes);
  await update('users', { personas: [], scenarios: [], pains: [], alternatives: [] });
  await update('links', { rawIds: [], wikiIds: [], workItemIds: [] });
  assert.deepEqual(await request(historicalRoute, 200), { ...first, available: false });

  const wikiInput = {
    title: '引用访谈的合成 Wiki',
    type: 'concept',
    category: 'industry_basics',
    sources: [raw.id],
    tags: [],
    aliases: [],
    knowledge_status: 'needs_verification',
    confidence: 'low',
    source_level: 'D',
    review_status: 'unreviewed',
    body: quote,
  } satisfies WikiInput;
  const page = await wiki.create(wikiInput);
  await update('links', { rawIds: [], wikiIds: [page.id], workItemIds: [] });
  const wikiReview = await request<BlueprintSnapshotSummary>(route, 201, post('评审引用了原 Wiki 的来源。'));
  const wikiRoute = `${route}/${wikiReview.id}`;
  await wiki.update(page.id, page.revision, {
    ...wikiInput,
    sources: [],
    body: '修改后的独立来源。',
  });
  assert.ok((await request<BlueprintSnapshot>(wikiRoute, 200)).available);
  await writeFile(path.join(data, rawRelative), restricted);
  assert.equal((await blueprints.get(id)).sources.wiki[0].available, true);
  assert.deepEqual(await request(wikiRoute, 200), { ...wikiReview, available: false });
});
