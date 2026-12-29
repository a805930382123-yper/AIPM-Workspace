import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import express, { type ErrorRequestHandler } from 'express';
import { registerWeeklyPlanRoutes } from '../server/weekly-plans-api.ts';
import { registerWorkspaceRoutes } from '../server/workspaces-api.ts';
import { LlmAttemptLedger } from '../services/llm/provider-router.ts';
import { MeetingStore } from '../services/meeting/store.ts';
import { PlannerStore } from '../services/planner/store.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { PromptStore } from '../services/prompt/store.ts';
import { RawStore } from '../services/raw/store.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { WikiStore, type WikiInput } from '../services/wiki/store.ts';
import { WorkItemStore } from '../services/work-items/store.ts';
import { workspaceVisibility } from '../services/workspace/visibility.ts';
import { createSpaceContext } from '../services/workspaces/context.ts';
import { createWorkspaceEvidence } from '../services/workspaces/evidence.ts';
import type { EvidenceRequest, EvidenceResult } from '../services/workspaces/evidence-types.ts';
import { workspaceDirectory } from '../services/workspaces/record.ts';
import { WorkspaceStore } from '../services/workspaces/store.ts';
import type { SpaceCommand, SpaceRef, SpaceView } from '../services/workspaces/types.ts';

const question = '采购每月都要重选门店和品类，月报要不要记住这些筛选？';
const newQuestion = '每月重算采购月报时，门店筛选条件能复用吗？';
const finding = '这月换了负责区域，补跑上月的报表时，门店要换回去。';
const alternateFinding = '门店调区后重跑旧月报，必须按调区前的原归属，不能套现在的范围。';
const weak = '每个月都要把那批门店和品类重新勾一遍，再改月份。';

async function fixture(t: TestContext) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'aipm-p8-evidence-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'data');
  await mkdir(root);
  const raws = new RawStore(root);
  const wiki = new WikiStore(root, raws);
  const work = new WorkItemStore(root, raws);
  const blueprints = new ProductBlueprintStore(root, raws, wiki, work);
  const meetings = new MeetingStore(root);
  await Promise.all([raws.initialize(), wiki.initialize(), meetings.initialize()]);
  const visibility = workspaceVisibility({
    raws,
    wiki,
    work,
    blueprints,
    meetings,
    prompts: new PromptStore(root, wiki),
  });
  const weeklyPlans = new WeeklyPlanStore(root, blueprints, work, undefined, visibility);
  const deps = {
    raws,
    visibility,
    weeklyPlans,
    planner: new PlannerStore(root, weeklyPlans),
    news: { edition: async () => assert.fail('P8 must use only explicitly attached local news') },
  };
  const spaces = new WorkspaceStore(
    root,
    createSpaceContext({
      ...deps,
      llmAttempts: new LlmAttemptLedger(root),
      loadRouting: async () => assert.fail('P8 must not load model routing'),
    }),
  );
  const evidence = createWorkspaceEvidence(root, spaces, deps);
  const create = (idea = question) => spaces.create({ operationId: randomUUID(), idea });
  const command = (space: SpaceView, command: SpaceCommand) =>
    spaces.command(space.id, { revision: space.revision, operationId: randomUUID(), command });
  const request = (space: SpaceView) => ({
    revision: space.revision,
    turnId: [...space.messages].reverse().find(({ role }) => role === 'user')!.id,
  });
  const search = (space: SpaceView, step: 'manual' | 'hint' = 'manual') =>
    evidence(space.id, { ...request(space), step });
  const recheck = (space: SpaceView, proof: string, step: 'open' | 'follow' = 'open') =>
    evidence(space.id, { ...request(space), step, proof });
  const raw = (title: string, body: string) =>
    raws.create({ title, body, sourceName: '本机合成输入', sourceType: 'note', tags: [] });
  const wikiInput = (body: string, sources: string[]): WikiInput => ({
    title: '归档转述',
    type: 'concept',
    category: 'customer',
    sources,
    tags: [],
    aliases: [],
    knowledge_status: 'source_supported',
    confidence: 'medium',
    source_level: 'C',
    review_status: 'unreviewed',
    body,
  });
  const attach = (space: SpaceView, kind: SpaceRef['kind'] & Exclude<SpaceRef['kind'], 'news'>, id: string) =>
    command(space, { type: 'attach', ref: { kind, id } });
  const createMeeting = async (title: string, minutesUrl?: string, customer?: string) => {
    const catalog = await meetings.getCatalog();
    const { meeting } = await meetings.create({
      title,
      meeting_date: '2026-11-06',
      meeting_type: catalog.types[0].id,
      confidentiality: 'Public',
      requestId: randomUUID(),
      minutes_url: minutesUrl,
      customer,
    });
    return meeting;
  };
  return {
    root,
    raws,
    wiki,
    work,
    blueprints,
    meetings,
    spaces,
    weeklyPlans,
    deps,
    evidence,
    create,
    command,
    request,
    search,
    recheck,
    raw,
    wikiInput,
    attach,
    createMeeting,
  };
}

function details(result: EvidenceResult) {
  assert.equal(result.kind, 'details', JSON.stringify(result));
  return result as Extract<EvidenceResult, { kind: 'details' }>;
}

function hint(result: EvidenceResult) {
  assert.equal(result.kind, 'hint', JSON.stringify(result));
  return result as Extract<EvidenceResult, { kind: 'hint' }>;
}

test('P8 HTTP validates local origin, production-equivalent session token, exact input and latest saved ordinary round', async (t) => {
  const f = await fixture(t);
  const raw = await f.raw('与查询词无关的标题', '前段。\n' + '无业务正文\n'.repeat(500) + finding + '\n后段。');
  const space = await f.attach(await f.create(), 'raw', raw.id);
  const app = express();
  const canWrite = registerWeeklyPlanRoutes(app, f.weeklyPlans);
  registerWorkspaceRoutes(app, f.spaces, canWrite, f.evidence);
  const errorResponse: ErrorRequestHandler = (error: { status?: number; code?: string }, _req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.status ?? 500).json({ error: error.code });
  };
  app.use(errorResponse);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.once('error', reject);
  });
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const { writeToken } = (await (await fetch(base + '/weekly-plans/session')).json()) as { writeToken: string };
  const endpoint = base + '/workspaces/' + space.id + '/evidence';
  const headers = { 'content-type': 'application/json', 'x-fmcg-weekly-plan-token': writeToken };
  const post = (value: unknown, extra: Record<string, string> = {}) =>
    fetch(endpoint, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(value) });
  const request: EvidenceRequest = { ...f.request(space), step: 'hint' };
  assert.equal((await post(request, { 'x-fmcg-weekly-plan-token': '' })).status, 403);
  assert.equal((await post(request, { origin: 'https://untrusted.invalid' })).status, 403);
  assert.equal((await post(request, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await post(request, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await post({ ...request, query: finding, refs: [raw.id], scope: 'customer' })).status, 400);
  assert.equal((await post({ ...request, step: 'follow' })).status, 400);
  assert.deepEqual(await (await post({ ...request, turnId: randomUUID() })).json(), { kind: 'changed' });
  const file = path.join(f.root, workspaceDirectory, space.id + '.json');
  const before = await readFile(file, 'utf8');
  const response = await post(request);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const result = hint((await response.json()) as EvidenceResult);
  assert.deepEqual(Object.keys(result).sort(), ['hint', 'key', 'kind', 'proof']);
  assert.doesNotMatch(JSON.stringify(result), /无关的标题|门店要换回去|topic/u);
  assert.deepEqual(await (await post({ ...request, step: 'open', proof: '0'.repeat(64) })).json(), { kind: 'changed' });
  const opened = details(
    (await (await post({ ...request, step: 'open', proof: result.proof })).json()) as EvidenceResult,
  );
  assert.equal(opened.items[0].quote, finding);
  assert.match(opened.items[0].before, /无业务正文\n$/u);
  assert.equal(opened.items[0].after.trim(), '后段。');
  assert.equal(opened.scope, 'current');
  assert.equal(before, await readFile(file, 'utf8'));
  assert.equal((await f.spaces.get(space.id)).calls, 0);
  const other = await f.attach(await f.create(), 'raw', raw.id);
  assert.deepEqual(await f.recheck(other, result.proof), { kind: 'changed' });
  const saved = await f.command(space, { type: 'note', text: newQuestion, localMode: 'fit' });
  assert.deepEqual(await f.recheck(space, result.proof), { kind: 'changed' });
  assert.equal(hint(await f.search(saved, 'hint')).key, result.key);
});

test('P8 rechecks original versions and resumes a confirmed report answer at reconciliation', async (t) => {
  const f = await fixture(t);
  const raw = await f.raw('对接笔记', finding);
  const space = await f.attach(await f.create(), 'raw', raw.id);
  const first = hint(await f.search(space, 'hint'));
  const followed = details(await f.recheck(space, first.proof, 'follow'));
  assert.match(followed.guide?.question ?? '', /调区.*负责的门店/u);
  const note = await f.command(space, { type: 'note', text: '采购同事已确认，补跑时按调区前的历史门店范围。' });
  const resumed = details(await f.evidence(note.id, { ...f.request(note), step: 'resume', key: followed.key }));
  assert.equal(resumed.guide?.resolved, true);
  assert.match(resumed.guide?.question ?? '', /门店清单.*合计/u);
  assert.deepEqual(await f.search(note, 'hint'), { kind: 'empty' });
  await f.raws.updateBody(
    raw.id,
    {
      body: finding + '\n追加了材料版本控制。',
      expectedBodySha256: raw.bodySha256,
      expectedBodyRevision: raw.bodyRevision ?? 0,
    },
    async () => {},
  );
  assert.deepEqual(await f.recheck(note, resumed.proof), { kind: 'changed' });
  assert.equal(details(await f.search(note)).items[0].version, '正文修订 1');
  const detached = await f.command(note, { type: 'detach', ref: { kind: 'raw', id: raw.id } });
  assert.deepEqual(await f.recheck(detached, resumed.proof), { kind: 'changed' });
  assert.deepEqual(await f.evidence(detached.id, { ...f.request(detached), step: 'resume', key: followed.key }), {
    kind: 'empty',
  });
});

test('P8 only extends from a single confirmed customer, checks full Raw/Wiki lineage and deduplicates it', async (t) => {
  const f = await fixture(t);
  const wanted = await f.raw('归档同名材料', '客户：Alpha\n' + finding);
  await f.raw('客户：Alpha', alternateFinding);
  const different = await f.raw('归档同名材料', '客户：Alpha East\n' + alternateFinding);
  await f.raw('归档同名材料', '客户：Alpha\n' + '长段背景\n'.repeat(500) + '客户：Alpha East\n' + alternateFinding);
  const sameWiki = await f.wiki.create(f.wikiInput('客户：Alpha\n' + alternateFinding, [wanted.id]));
  const derivedElsewhere = await f.wiki.create(f.wikiInput('客户：Alpha\n' + alternateFinding, [different.id]));
  const withoutCustomer = await f.create();
  assert.deepEqual(await f.search(withoutCustomer), { kind: 'empty' });
  const unscoped = await f.raw('原始底稿', finding);
  const unscopedWiki = await f.wiki.create(f.wikiInput(alternateFinding, [unscoped.id]));
  const onlyWiki = await f.attach(withoutCustomer, 'wiki', unscopedWiki.id);
  assert.deepEqual(await f.search(onlyWiki, 'hint'), { kind: 'empty' });
  assert.equal(details(await f.search(onlyWiki)).items[0].ref.id, unscopedWiki.id);
  let space = await f.create('客户：Alpha\n' + question);
  const initial = details(await f.search(space));
  assert.equal(initial.scope, 'customer');
  assert.equal(initial.items.length, 1);
  assert.deepEqual(initial.items[0].ref, { kind: 'raw', id: wanted.id });
  space = await f.attach(space, 'wiki', sameWiki.id);
  assert.equal(hint(await f.search(space, 'hint')).key, initial.key);
  space = await f.attach(space, 'wiki', derivedElsewhere.id);
  const current = details(await f.search(space));
  assert.equal(current.items.length, 1);
  assert.ok(!current.items.some(({ ref }) => [different.id, derivedElsewhere.id].includes(ref.id)));
  await f.raws.delete(wanted.id);
  assert.deepEqual(await f.recheck(space, current.proof), { kind: 'changed' });
  assert.notEqual((await f.search(space)).kind, 'details');
});

test('P8 validates confirmed scope metadata and a renamed source keeps its reminder key', async (t) => {
  const f = await fixture(t);
  const raw = await f.raw('单据抬头', alternateFinding);
  const scopeDirectory = path.join(f.root, 'state', 'knowledge-scope');
  const scopeFile = path.join(scopeDirectory, raw.id + '.json');
  await mkdir(scopeDirectory, { recursive: true });
  const setScope = (confirmed: boolean, entityRef: string) =>
    writeFile(scopeFile, JSON.stringify({ scopeType: 'customer_project', confirmed, entityRef }));
  const space = await f.create('客户：Alpha\n' + question);
  await setScope(false, '客户：Alpha');
  assert.deepEqual(await f.search(space), { kind: 'empty' });
  await setScope(true, '项目：Alpha');
  assert.deepEqual(await f.search(space), { kind: 'empty' });
  await setScope(true, '客户：Alpha');
  const original = hint(await f.search(space, 'hint'));
  const rawFilename = path.join(f.root, 'knowledge', 'raw', 'notes', raw.id + '.md');
  const serialized = await readFile(rawFilename, 'utf8');
  await writeFile(rawFilename, serialized.replace('title: 单据抬头', 'title: 修改了案卷名'));
  const renamed = details(await f.search(space));
  assert.equal(renamed.items[0].title, '修改了案卷名');
  assert.equal(renamed.key, original.key);
  assert.deepEqual(await f.recheck(space, original.proof), { kind: 'changed' });
  await setScope(true, '客户：Alpha East');
  assert.deepEqual(await f.recheck(space, renamed.proof), { kind: 'changed' });
  assert.deepEqual(await f.search(space), { kind: 'empty' });
});

test('P8 shared placeholder names cannot establish customer scope, and attached records remain available', async (t) => {
  const f = await fixture(t);
  const placeholders = [
    '待确认',
    '未知',
    '无',
    '未填写',
    '不详',
    '某客户',
    '待定',
    'TBD',
    'unknown',
    '待核实',
    '暂无',
    '匿名',
    '未提供',
    '某公司',
    'Not provided',
    'Customer X',
    'XXX',
    '脱敏',
    'N/A',
    '***',
  ];
  for (const name of placeholders) {
    const label = `客户：${name}\n`;
    await f.raw('交接记录', label + alternateFinding);
    const space = await f.create(label + question);
    assert.deepEqual(await f.search(space), { kind: 'empty' }, name);
    assert.deepEqual(await f.search(space, 'hint'), { kind: 'empty' }, name);
  }
  const plain = await f.raw('已关联记录', finding);
  const local = await f.attach(await f.create('客户：待确认\n' + question), 'raw', plain.id);
  assert.equal(details(await f.search(local)).items[0].ref.id, plain.id);
  for (const name of ['Alpha', '待定湖百货']) {
    const label = `客户：${name}\n`;
    const raw = await f.raw('已知客户交接记录', label + alternateFinding);
    const space = await f.create(label + question);
    const result = details(await f.search(space));
    assert.equal(result.scope, 'customer');
    assert.deepEqual(
      result.items.map(({ ref }) => ref.id),
      [raw.id],
    );
    assert.ok(hint(await f.search(space, 'hint')));
  }
});

test('P8 cloud links keep customer scope and reject stale access without loading the link', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => assert.fail('P8 must not read the cloud link'));
  const f = await fixture(t);
  const history = await f.raw('未关联同客户记录', '客户：Alpha\n' + alternateFinding);
  const url = 'https://example.invalid/minutes';
  const meeting = await f.createMeeting('归档链接', url, 'Alpha');
  let space = await f.attach(await f.create('客户：Alpha\n' + question), 'meeting', meeting.meeting_id);
  const opened = details(await f.search(space));
  assert.equal(opened.items[0].ref.id, history.id);
  const conflict = await f.meetings.update(meeting.meeting_id, { baseRevision: meeting.revision, customer: 'Beta' });
  assert.deepEqual(await f.recheck(space, opened.proof), { kind: 'changed' });
  assert.deepEqual(await f.search(space), { kind: 'link' });
  assert.deepEqual(await f.search(space, 'hint'), { kind: 'empty' });
  const current = await f.raw('已关联的记录', alternateFinding);
  space = await f.attach(space, 'raw', current.id);
  const local = details(await f.search(space));
  assert.deepEqual(
    local.items.map(({ ref }) => ref.id),
    [current.id],
  );
  await f.meetings.update(meeting.meeting_id, { baseRevision: conflict.revision, customer: 'Beta East' });
  assert.deepEqual(await f.recheck(space, local.proof), { kind: 'changed' });
  for (const customer of ['待确认', null]) {
    const changed = await f.createMeeting('待核对的归档链接', url, customer ?? undefined);
    const workspace = await f.attach(await f.create('客户：Alpha\n' + question), 'meeting', changed.meeting_id);
    assert.deepEqual(await f.search(workspace), { kind: 'link' });
    assert.deepEqual(await f.search(workspace, 'hint'), { kind: 'empty' });
  }
});

test('P8 unconfirmed attached metadata blocks expansion and placeholder roots cannot scope Wiki evidence', async (t) => {
  const f = await fixture(t);
  const history = await f.raw('其他交接文件', '客户：Alpha\n' + alternateFinding);
  const placeholder = await f.raw(
    '本空间文件',
    alternateFinding + '\n' + '普通交接记录\n'.repeat(500) + '客户：待确认\n',
  );
  await f.wiki.create(f.wikiInput('客户：Alpha\n' + alternateFinding, [placeholder.id]));
  const scoped = await f.create('客户：Alpha\n' + question);
  assert.deepEqual(
    details(await f.search(scoped)).items.map(({ ref }) => ref.id),
    [history.id],
  );
  const current = await f.attach(scoped, 'raw', placeholder.id);
  assert.deepEqual(
    details(await f.search(current)).items.map(({ ref }) => ref.id),
    [placeholder.id],
  );
  const scopeDirectory = path.join(f.root, 'state', 'knowledge-scope');
  await mkdir(scopeDirectory, { recursive: true });
  await writeFile(
    path.join(scopeDirectory, history.id + '.json'),
    JSON.stringify({
      scopeType: 'customer_project',
      confirmed: true,
      entityRef: '客户：待定',
    }),
  );
  const fresh = await f.create('客户：Alpha\n' + question);
  assert.deepEqual(await f.search(fresh), { kind: 'empty' });
  const marked = await f.raw('未经确认的原始记录', '客户：待确认\n' + alternateFinding);
  const conflictingWiki = await f.wiki.create(f.wikiInput('客户：Alpha\n' + alternateFinding, [marked.id]));
  await assert.rejects(f.attach(fresh, 'wiki', conflictingWiki.id), { code: 'SPACE_SOURCE_CONFLICT' });
});

test('P8 uses authorized current meeting copy, discards old/deleted versions and distinguishes local links and read failures', async (t) => {
  const f = await fixture(t);
  let meeting = await f.createMeeting('本机整理记录', 'https://example.invalid/minutes', 'Alpha');
  const id = meeting.meeting_id;
  let space = await f.attach(await f.create(), 'meeting', id);
  assert.deepEqual(await f.search(space, 'hint'), { kind: 'empty' });
  assert.deepEqual(await f.search(space), { kind: 'link' });
  meeting = await f.meetings.updatePolicy(id, { baseRevision: meeting.revision, storage_mode: 'local_archive' });
  const old = await f.meetings.importMinutes(id, {
    baseRevision: meeting.revision,
    requestId: randomUUID(),
    text: finding,
  });
  const proof = hint(await f.search(space, 'hint')).proof;
  const newer = await f.meetings.importMinutes(id, {
    baseRevision: old.meeting.revision,
    requestId: randomUUID(),
    text: '这次只核对来访时间。',
    confirmReimport: true,
  });
  assert.deepEqual(await f.recheck(space, proof), { kind: 'changed' });
  assert.deepEqual(await f.search(space), { kind: 'empty' });
  meeting = await f.meetings.updateEditableMinutes(id, newer.imported.import_id, {
    baseRevision: newer.meeting.revision,
    editable_minutes: alternateFinding,
  });
  const opened = details(await f.search(space));
  assert.equal(opened.items[0].quote, alternateFinding);
  assert.equal(opened.items[0].version, '版本 2');
  assert.match(opened.items[0].label, /工作副本.*已编辑/u);
  assert.doesNotMatch(JSON.stringify(opened), /门店要换回去/u);
  const otherSpace = await f.create('客户：Alpha\n' + question);
  const historical = details(await f.search(otherSpace));
  assert.equal(historical.scope, 'customer');
  assert.equal(historical.items[0].ref.id, id);
  const notSame = await f.create('客户：Alpha East\n' + question);
  assert.deepEqual(await f.search(notSame), { kind: 'empty' });
  meeting = await f.meetings.clearMinutes(id, { baseRevision: meeting.revision, confirm: true });
  meeting = await f.meetings.updatePolicy(id, {
    baseRevision: meeting.revision,
    confidentiality: 'Restricted',
    confirm_restricted_metadata_clear: true,
  });
  assert.equal(meeting.confidentiality, 'Restricted');
  assert.deepEqual(await f.recheck(space, opened.proof, 'follow'), { kind: 'changed' });
  assert.deepEqual(await f.recheck(otherSpace, historical.proof), { kind: 'changed' });
  assert.deepEqual(await f.search(space), { kind: 'empty' });
  const damaged = await f.raw('受损合成输入', finding);
  space = await f.attach(await f.create(), 'raw', damaged.id);
  await writeFile(path.join(f.root, 'knowledge', 'raw', 'notes', damaged.id + '.md'), '损坏文件。');
  assert.deepEqual(await f.search(space), { kind: 'failed' });
  assert.deepEqual(await f.search(space, 'hint'), { kind: 'empty' });
});

test('P8 uses attached work and blueprint bodies while excluding apparent same-source customer conflicts', async (t) => {
  const f = await fixture(t);
  const work = await f.work.create({ title: '接手日志', feedback: finding });
  const { blueprint } = await f.blueprints.create({ title: '初稿思路', oneLiner: alternateFinding });
  let space = await f.attach(await f.create(), 'work', work.id);
  space = await f.attach(space, 'blueprint', blueprint.id);
  const current = details(await f.search(space));
  assert.deepEqual(current.items.map(({ ref }) => ref.kind).sort(), ['blueprint', 'work']);
  const other = await f.raw('后续存档', '背景记录\n'.repeat(500) + '客户：Beta\n' + finding);
  const safeTitle = '已关联事项';
  const different = await f.work.create(
    { title: safeTitle, feedback: '客户：Alpha\n' + finding },
    { id: randomUUID(), rawIds: [other.id] },
  );
  const scoped = await f.attach(await f.create('客户：Alpha\n' + question), 'work', different.id);
  assert.deepEqual(await f.search(scoped), { kind: 'empty' });
});

test('P8 leaves a weak hit available manually and does not use unrelated saved tools or the draft as search terms', async (t) => {
  const f = await fixture(t);
  const raw = await f.raw('周一交接', weak);
  let space = await f.attach(await f.create(), 'raw', raw.id);
  assert.deepEqual(await f.search(space, 'hint'), { kind: 'empty' });
  const tentative = details(await f.search(space));
  assert.ok(tentative.guide?.question);
  assert.equal(tentative.guide?.hint, '');
  const saved = await f.command(space, { type: 'note', text: '配置休假时间。', localMode: 'review' });
  assert.deepEqual(await f.search(saved), { kind: 'changed' });
  const preserved = details(
    await f.evidence(saved.id, { ...f.request(space), revision: saved.revision, step: 'manual' }),
  );
  assert.equal(preserved.key, tentative.key);
  space = await f.attach(await f.create('试着整理会议室管理。'), 'raw', raw.id);
  const draft = await f.command(space, { type: 'save', draft: { body: question, questions: '', cursor: 0 } });
  assert.deepEqual(await f.search(draft), { kind: 'empty' });
});

test(
  'P8 slow history reads do not enter the ordinary-write queue and a late result is discarded',
  { timeout: 8_000 },
  async (t) => {
    const f = await fixture(t);
    await f.raw('本机候选', '客户：Alpha\n' + finding);
    const space = await f.create('客户：Alpha\n' + question);
    let started!: () => void;
    const waitUntilStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let unblock!: () => void;
    const waitUntilUnblocked = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const evidence = createWorkspaceEvidence(f.root, f.spaces, {
      ...f.deps,
      raws: {
        root: f.root,
        scanIds: async () => {
          started();
          await waitUntilUnblocked;
          return f.raws.scanIds();
        },
      },
    });
    const ongoing = evidence(space.id, { ...f.request(space), step: 'hint' });
    try {
      await Promise.race([waitUntilStarted, ongoing.then(() => assert.fail('historical scan should be waiting'))]);
      const saved = await f.command(space, { type: 'note', text: '继续讨论。' });
      assert.notEqual(saved.revision, space.revision);
    } finally {
      unblock();
    }
    assert.deepEqual(await ongoing, { kind: 'changed' });
  },
);
