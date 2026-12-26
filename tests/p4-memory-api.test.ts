import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import express, { type ErrorRequestHandler } from 'express';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { registerMemoryRoutes } from '../server/memory-api.ts';
import { registerWeeklyPlanRoutes } from '../server/weekly-plans-api.ts';
import { registerWorkspaceRoutes } from '../server/workspaces-api.ts';
import { LlmAttemptLedger } from '../services/llm/provider-router.ts';
import { MeetingStore } from '../services/meeting/store.ts';
import { memoryDirectory, memoryFilename } from '../services/memory/record.ts';
import { MemoryStore } from '../services/memory/store.ts';
import type { MemoryCommand, MemoryView } from '../services/memory/types.ts';
import { NewsService } from '../services/news/service.ts';
import { PlannerStore } from '../services/planner/store.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { PromptStore } from '../services/prompt/store.ts';
import { RawStore } from '../services/raw/store.ts';
import { researchFile, type ResearchRecord } from '../services/research/record.ts';
import { JSON_SCAN_BUDGET } from '../services/storage/files.ts';
import { RecoveryRegistry } from '../services/storage/recovery.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { WikiStore } from '../services/wiki/store.ts';
import { WorkItemStore } from '../services/work-items/store.ts';
import { workspaceVisibility } from '../services/workspace/visibility.ts';
import { createSpaceContext } from '../services/workspaces/context.ts';
import { WorkspaceStore } from '../services/workspaces/store.ts';
import type { SpaceCommand, SpaceRef, SpaceView } from '../services/workspaces/types.ts';

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-p4-memory-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const raws = new RawStore(root);
  await raws.initialize();
  const wiki = new WikiStore(root, raws);
  const work = new WorkItemStore(root, raws);
  const meetings = new MeetingStore(root);
  await meetings.initialize();
  const blueprints = new ProductBlueprintStore(root, raws, wiki, work);
  const visibility = workspaceVisibility({
    raws,
    wiki,
    work,
    blueprints,
    meetings,
    prompts: new PromptStore(root, wiki),
  });
  const weeklyPlans = new WeeklyPlanStore(root, blueprints, work, undefined, visibility);
  const sourceDeps = {
    visibility,
    weeklyPlans,
    planner: new PlannerStore(root, weeklyPlans),
    news: new NewsService({
      root,
      clock: () => new Date('2026-12-25T16:00:00.000Z'),
      aiEnabled: false,
      readSources: async () => assert.fail('memory must not fetch news sources'),
      providerFactory: async () => assert.fail('memory must not obtain a model'),
    }),
  };
  const spaces = new WorkspaceStore(
    root,
    createSpaceContext({
      ...sourceDeps,
      llmAttempts: new LlmAttemptLedger(root),
      loadRouting: async () => assert.fail('memory must not read model routing'),
    }),
  );
  const memory = new MemoryStore(root, spaces, sourceDeps);
  const app = express();
  const canWrite = registerWeeklyPlanRoutes(app, weeklyPlans);
  registerWorkspaceRoutes(app, spaces, canWrite);
  registerMemoryRoutes(app, memory, canWrite);
  const sendError: ErrorRequestHandler = (
    error: { status?: number; code?: string; message?: string },
    _req,
    res,
    next,
  ) => {
    if (res.headersSent) return next(error);
    res.status(error.status ?? 500).json({ error: { code: error.code, message: error.message } });
  };
  app.use(sendError);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.once('error', reject);
  });
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const { writeToken } = (await (await fetch(base + '/weekly-plans/session')).json()) as { writeToken: string };
  const headers = { 'content-type': 'application/json', 'x-fmcg-weekly-plan-token': writeToken };
  const endpoint = base + '/memory';
  const post = (body: unknown, extra = {}) =>
    fetch(endpoint + '/commands', {
      method: 'POST',
      headers: { ...headers, origin: new URL(base).origin, ...extra },
      body: JSON.stringify(body),
    });
  const get = async (spaceId?: string) => {
    const response = await fetch(spaceId ? endpoint + '?spaceId=' + spaceId : endpoint);
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return (await response.json()) as MemoryView;
  };
  const command = async (view: MemoryView, command: MemoryCommand, spaceId?: string) => {
    const response = await post({ revision: view.revision, operationId: randomUUID(), spaceId, command });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()) as MemoryView;
  };
  const create = (value: { idea: string } | { ref: SpaceRef }) =>
    spaces.create({ operationId: randomUUID(), ...value });
  const spaceCommand = (space: SpaceView, command: SpaceCommand) =>
    spaces.command(space.id, { revision: space.revision, operationId: randomUUID(), command });
  const createRaw = (title: string, body = '合成底层资料。') =>
    raws.create({ title, body, sourceName: '合成原文', sourceType: 'report', tags: [] });
  return {
    root,
    memory,
    raws,
    work,
    wiki,
    meetings,
    spaces,
    endpoint,
    post,
    get,
    command,
    create,
    spaceCommand,
    createRaw,
    sourceDeps,
  };
}

test('P4 memory HTTP checks origin, token, exact inputs, revisions and replay without writing on read', async (t) => {
  const f = await fixture(t);
  const file = path.join(f.root, 'state', 'memory', 'library.json');
  const empty = await f.get();
  assert.deepEqual(empty.preferences, []);
  await assert.rejects(stat(file), { code: 'ENOENT' });
  const foreign = await fetch(f.endpoint, { headers: { origin: 'https://foreign.invalid' } });
  assert.equal(foreign.status, 403);
  assert.equal(foreign.headers.get('cache-control'), 'no-store');
  assert.equal((await fetch(f.endpoint + '?scope=customer')).status, 400);
  assert.equal((await fetch(f.endpoint + '?spaceId=wrong')).status, 400);
  assert.equal((await fetch(f.endpoint + '?spaceId=' + randomUUID())).status, 404);
  assert.equal((await fetch(f.endpoint + '?spaceId=' + randomUUID() + '&spaceId=' + randomUUID())).status, 400);
  const payload = {
    revision: empty.revision,
    operationId: randomUUID(),
    command: { type: 'add-preference', text: '我偏好中文分点。' },
  };
  assert.equal((await f.post(payload, { origin: 'https://foreign.invalid' })).status, 403);
  assert.equal((await f.post(payload, { 'x-fmcg-weekly-plan-token': 'foreign' })).status, 403);
  assert.equal((await f.post(payload, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await f.post({ ...payload, operationId: 'invalid' })).status, 400);
  assert.equal((await f.post({ ...payload, command: { ...payload.command, clientName: 'fake' } })).status, 400);
  assert.equal(
    (await f.post({ ...payload, command: { ...payload.command, text: '客户甲的净价对照见底表' } })).status,
    400,
  );
  await assert.rejects(stat(file), { code: 'ENOENT' });

  const copies = await Promise.all([f.post(payload), f.post(payload)]);
  assert.deepEqual(
    copies.map(({ status }) => status),
    [200, 200],
  );
  const first = (await copies[0].json()) as MemoryView;
  assert.deepEqual(await copies[1].json(), first);
  assert.notEqual(first.revision, empty.revision);
  assert.equal(first.preferences.length, 1);
  assert.equal((await f.post({ ...payload, command: { ...payload.command, text: '我偏好逐条列依据。' } })).status, 409);

  const edits = ['逐条列出依据。', '汇报用短句。'].map((text) =>
    f.post({
      revision: first.revision,
      operationId: randomUUID(),
      command: { type: 'edit-preference', id: first.preferences[0].id, text },
    }),
  );
  assert.deepEqual((await Promise.all(edits)).map(({ status }) => status).sort(), [200, 409]);
  const latest = await f.get();
  const saved = await readFile(file);
  assert.deepEqual(await (await f.post(payload)).json(), latest);
  assert.deepEqual(await readFile(file), saved);
  const reconstructed = new MemoryStore(f.root, f.spaces, f.sourceDeps);
  assert.deepEqual(await reconstructed.get(), latest);
});

test('P4 preference candidates use own positive habits and honor pause, acceptance, dismissal and delete across spaces', async (t) => {
  const f = await fixture(t);
  const origin = await f.create({ idea: '我习惯向上汇报先说结论，再列证据和待确认问题。' });
  const negative = await f.create({ idea: '我不喜欢先给结论，我不习惯比较时用表格。' });
  const another = await f.create({ idea: '我偏好先给结论，比较方案时用表格对比。' });
  const bare = await f.get();
  assert.equal(bare.space, undefined);
  assert.deepEqual((await f.get(negative.id)).space?.candidates, []);
  const original = await f.get(origin.id);
  assert.deepEqual(
    original.space?.candidates.map(({ id }) => id),
    ['conclusion-first'],
  );
  assert.doesNotMatch(JSON.stringify(original), /向上汇报/u);
  const consent = await f.command(original, { type: 'accept-candidate', id: 'conclusion-first' }, origin.id);
  assert.equal(consent.preferences[0].origin, 'accepted');
  assert.deepEqual(consent.space?.candidates, []);
  const cross = await f.get(another.id);
  assert.deepEqual(cross.preferences, consent.preferences);
  assert.deepEqual(
    cross.space?.candidates.map(({ id }) => id),
    ['comparison-table'],
  );
  const muted = await f.command(cross, { type: 'set-paused', paused: true });
  assert.deepEqual((await f.get(another.id)).space?.candidates, []);
  assert.equal(
    (
      await f.post({
        revision: muted.revision,
        operationId: randomUUID(),
        spaceId: another.id,
        command: { type: 'accept-candidate', id: 'comparison-table' },
      })
    ).status,
    403,
  );
  const single = await f.command(muted, { type: 'pause-preference', id: consent.preferences[0].id, paused: true });
  const resumed = await f.command(single, { type: 'set-paused', paused: false });
  assert.equal(resumed.preferences[0].paused, true);
  const rejected = await f.command(resumed, { type: 'reject-candidate', id: 'comparison-table' }, another.id);
  assert.deepEqual(rejected.space?.candidates, []);
  await f.command(rejected, { type: 'delete-preference', id: consent.preferences[0].id });
  const reopened = new MemoryStore(f.root, f.spaces, f.sourceDeps);
  assert.deepEqual((await reopened.get(another.id)).space?.candidates, []);
  assert.deepEqual((await reopened.get(origin.id)).space?.candidates, []);
  assert.deepEqual((await reopened.get()).preferences, []);
});

test('P4 customer evidence can be manually attached in another same-scope workspace and is protected on revocation', async (t) => {
  const f = await fixture(t);
  const originalRaw = await f.createRaw('客户甲 专用甲标题', '客户甲 合成私有 968。');
  const originalRef = { kind: 'raw', id: originalRaw.id } as const;
  const original = await f.create({ ref: originalRef });
  const sibling = await f.create({ ref: { kind: 'raw', id: (await f.createRaw('客户甲 另一项工作')).id } });
  const other = await f.create({ ref: { kind: 'raw', id: (await f.createRaw('客户乙 当前工作')).id } });
  const fresh = await f.get(original.id);
  assert.equal(fresh.space?.scope?.kind, 'customer');
  assert.equal(fresh.space?.canSetProduct, false);
  const op = (spaceId: string, command: MemoryCommand) =>
    f.post({
      revision: fresh.revision,
      operationId: randomUUID(),
      spaceId,
      command,
    });
  assert.equal((await op(original.id, { type: 'set-product-scope', product: '样例产品' })).status, 403);
  assert.equal((await op(other.id, { type: 'add-experience', ref: originalRef, text: '伪造作用域' })).status, 403);
  assert.equal(
    (await op(original.id, { type: 'add-experience', ref: originalRef, text: '客户乙 净价口径' })).status,
    403,
  );

  const accepted = await f.command(
    fresh,
    { type: 'add-experience', ref: originalRef, text: '核对专属数据 968。' },
    original.id,
  );
  const item = accepted.space?.experiences[0];
  assert.equal(item?.status, 'active');
  assert.deepEqual(item.source.ref, originalRef);
  assert.deepEqual((await f.get()).preferences, []);
  assert.deepEqual((await f.get(other.id)).space?.experiences, []);
  assert.deepEqual((await f.get(sibling.id)).space?.experiences, [item]);
  assert.equal(
    sibling.sources.some(({ ref }) => ref.id === originalRef.id),
    false,
  );
  const linked = await f.spaceCommand(sibling, { type: 'attach', ref: item.source.ref });
  assert.equal(
    linked.sources.some(({ ref }) => ref.id === originalRef.id),
    true,
  );
  const exported = await f.spaces.export(linked.id, { revision: linked.revision });
  assert.doesNotMatch(exported.markdown, /核对专属数据/u);
  assert.deepEqual(linked.messages, sibling.messages);
  await f.spaceCommand(linked, { type: 'detach', ref: item.source.ref });

  const paused = await f.command(accepted, { type: 'pause-experience', id: item.id, paused: true }, sibling.id);
  assert.equal(paused.space?.experiences[0].status, 'paused');
  assert.doesNotMatch(JSON.stringify(paused.space?.experiences), /"ref"/u);
  const resumed = await f.command(paused, { type: 'pause-experience', id: item.id, paused: false }, sibling.id);
  const globalPause = await f.command(resumed, { type: 'set-paused', paused: true }, sibling.id);
  assert.equal(globalPause.space?.experiences[0].status, 'paused');
  assert.doesNotMatch(JSON.stringify(globalPause.space?.experiences), /"ref"/u);
  await f.command(globalPause, { type: 'set-paused', paused: false });
  await f.raws.delete(originalRaw.id);
  const after = await f.get(sibling.id);
  assert.deepEqual(after.space?.experiences, [{ id: item.id, status: 'unavailable' }]);
  assert.doesNotMatch(JSON.stringify(after), /专用甲标题|专属数据|合成私有 968/u);
  assert.deepEqual((await f.get(original.id)).space?.experiences, [{ id: item.id, status: 'unavailable' }]);
  assert.equal(
    (
      await f.post({
        revision: after.revision,
        operationId: randomUUID(),
        spaceId: other.id,
        command: { type: 'delete-experience', id: item.id },
      })
    ).status,
    403,
  );
  const deleted = await f.command(after, { type: 'delete-experience', id: item.id }, original.id);
  assert.deepEqual(deleted.space?.experiences, []);
});

test('P4 blocks explicit customer fields from personal settings and all unscoped experience entry points', async (t) => {
  const f = await fixture(t);
  const anotherCustomer = await f.create({ idea: '客户乙 复盘' });
  const neutral = await f.create({ idea: '与客户沟通前先看数据' });
  const valid = await f.command(await f.get(), { type: 'add-preference', text: '与客户沟通前先看数据' });
  const inputs = [
    '客户名称：华东商超，底价26元',
    '合作方：蓝鲸，底价 26 元',
    '客户名：甲，底价 26 元',
    '客户名 甲，底价 26 元',
    '客户名称 : 华东商超，底价26元',
    'Customer name: ACME, floor price 26',
  ];
  const send = (command: MemoryCommand, spaceId?: string, revision = valid.revision) =>
    f.post({ revision, spaceId, operationId: randomUUID(), command });
  for (const text of inputs) {
    assert.equal((await send({ type: 'add-preference', text })).status, 400);
    assert.equal((await send({ type: 'edit-preference', id: valid.preferences[0].id, text })).status, 400);
    assert.equal(
      (await f.get(anotherCustomer.id)).preferences.some((item) => item.text === text),
      false,
    );
  }
  assert.equal((await send({ type: 'set-product-scope', product: '客户名称 华东商超' }, neutral.id)).status, 400);

  const ref = { kind: 'raw', id: (await f.createRaw('中性依据')).id } as const;
  const linked = await f.spaceCommand(neutral, { type: 'attach', ref });
  const scope = await f.command(valid, { type: 'set-product-scope', product: '样例产品' }, linked.id);
  for (const text of inputs) {
    assert.equal((await send({ type: 'add-experience', ref, text }, linked.id, scope.revision)).status, 403);
  }
  const confirmed = await f.command(scope, { type: 'add-experience', ref, text: '先查来源日期。' }, linked.id);
  assert.equal(
    (
      await send(
        {
          type: 'edit-experience',
          id: confirmed.space!.experiences[0].id,
          text: inputs[1],
        },
        linked.id,
        confirmed.revision,
      )
    ).status,
    403,
  );

  const file = path.join(f.root, memoryDirectory, memoryFilename);
  const oldRecord = JSON.parse(await readFile(file, 'utf8')) as {
    preferences: Array<{ id: string; text: string; paused: boolean; origin: 'explicit' }>;
  };
  oldRecord.preferences.push({ id: randomUUID(), text: inputs[0], paused: false, origin: 'explicit' });
  const original = JSON.stringify(oldRecord);
  await writeFile(file, original);
  assert.deepEqual((await f.get()).preferences, valid.preferences);
  assert.deepEqual((await f.get(anotherCustomer.id)).preferences, valid.preferences);
  assert.equal(await readFile(file, 'utf8'), original);
});

test('P4 uses the approved full workspace source and lineage to identify long-body customer scope', async (t) => {
  const f = await fixture(t);
  const prefix = '产品信息。'.repeat(350);
  const createWiki = async (body: string, sources: string[]) =>
    f.wiki.create({
      title: '业务说明',
      type: 'concept',
      category: 'company_business',
      sources,
      tags: [],
      knowledge_status: 'source_supported',
      confidence: 'medium',
      source_level: 'B',
      review_status: 'unreviewed',
      aliases: [],
      body,
    });
  const document = await f.createRaw('报价表', prefix + '客户甲 的净价仅26元');
  const linkedWiki = await createWiki('通用说明表面无范围。', [document.id]);
  const neutralRaw = await f.createRaw('仅作依据的匿名材料');
  const directWiki = await createWiki(prefix + '客户名称：华东商超，底价26元', [neutralRaw.id]);
  const work = await f.work.create({ title: '工作摘要', feedback: '表面无范围。' });
  await f.work.update(work.id, { baseRevision: work.revision, rawIds: [document.id] });
  const directWork = await f.work.create({ title: '另一个摘要', feedback: prefix + '合作方：蓝鲸，底价 26 元' });
  const refs: Array<{ ref: SpaceRef; label: string }> = [
    { ref: { kind: 'raw', id: document.id }, label: '甲' },
    { ref: { kind: 'wiki', id: linkedWiki.id }, label: '甲' },
    { ref: { kind: 'wiki', id: directWiki.id }, label: '华东商超' },
    { ref: { kind: 'work', id: work.id }, label: '甲' },
    { ref: { kind: 'work', id: directWork.id }, label: '蓝鲸' },
  ];
  let view = await f.get();
  for (const { ref, label } of refs) {
    const space = await f.create({ ref });
    view = await f.get(space.id);
    assert.deepEqual(view.space?.scope, { kind: 'customer', label });
    assert.equal(view.space?.canSetProduct, false);
    assert.equal(
      (
        await f.post({
          revision: view.revision,
          operationId: randomUUID(),
          spaceId: space.id,
          command: { type: 'set-product-scope', product: '样例产品' },
        })
      ).status,
      403,
    );
    view = await f.command(view, { type: 'add-experience', ref, text: '复核确认过的合成价。' }, space.id);
    assert.equal(view.space?.experiences[0].status, 'active');
  }
  const manual = await f.create({ idea: '复盘工作' });
  await f.spaceCommand(manual, { type: 'note', text: '客户名称 ： 华东商超，核对范围。' });
  assert.deepEqual((await f.get(manual.id)).space?.scope, { kind: 'customer', label: '华东商超' });

  const productSpace = await f.create({ idea: '单独的产品工作' });
  assert.deepEqual(
    (await f.command(view, { type: 'set-product-scope', product: '样例产品' }, productSpace.id)).space?.experiences,
    [],
  );
  const unrelated = await f.create({ idea: '客户乙 不同范围' });
  assert.deepEqual((await f.get(unrelated.id)).space?.experiences, []);
  assert.doesNotMatch(JSON.stringify(await f.get(unrelated.id)), /合成价|底价26元/u);

  const meeting = (
    await f.meetings.create({
      requestId: randomUUID(),
      title: '仅本机合作会议',
      meeting_date: '2026-12-25',
      meeting_type: (await f.meetings.getCatalog()).types[0].id,
      customer: '客户甲',
    })
  ).meeting;
  const local = await f.create({ ref: { kind: 'meeting', id: meeting.meeting_id } });
  const localView = await f.get(local.id);
  assert.equal(localView.space?.scope, null);
  assert.equal(localView.space?.canSetProduct, false);
  assert.deepEqual(localView.space?.experiences, []);
  assert.doesNotMatch(JSON.stringify(localView), /仅本机合作会议|合成价/u);
});

test('P4 keeps full customer names distinct and refuses incomplete or multiple identities', async (t) => {
  const f = await fixture(t);
  const neutral = await f.command(await f.get(), { type: 'add-preference', text: '请先核对客户名称' });
  assert.equal(neutral.preferences[0].text, '请先核对客户名称');
  const pairs = [
    ['Customer name: North Star', 'Customer name: North Point', 'north star'],
    ['合作方：蓝鲸（华东）', '合作方：蓝鲸（华南）', '蓝鲸(华东)'],
    ['合作方：“华东渠道”', '合作方：“华南渠道”', '华东渠道'],
  ];
  const secret = '同名主体私有合成报价 9134。';
  for (const [first, second, fullName] of pairs) {
    const ref = { kind: 'raw', id: (await f.createRaw('合成报价', first + '，内部信息。')).id } as const;
    const origin = await f.create({ ref });
    const same = await f.create({ idea: first + '，复盘。' });
    const other = await f.create({ idea: second + '，复盘。' });
    const original = await f.get(origin.id);
    assert.deepEqual(original.space?.scope, { kind: 'customer', label: fullName });
    const saved = await f.command(original, { type: 'add-experience', ref, text: secret }, origin.id);
    const expected = saved.space?.experiences[0];
    assert.equal(expected?.status, 'active');
    assert.deepEqual((await f.get(same.id)).space?.experiences, [expected]);
    const foreign = await f.get(other.id);
    assert.notEqual(foreign.space?.scope?.label, fullName);
    assert.deepEqual(foreign.space?.experiences, []);
    assert.doesNotMatch(JSON.stringify(foreign), /同名主体私有|合成报价/u);
  }

  const ambiguous = [
    '客户名称：甲、乙',
    '客户名称：甲，乙',
    'Customer names: North Star, North Point',
    'Customer name: North Star and North Point',
    '客户名称：',
    '客户名称',
    'Customer name:',
    '客户名称：“甲」',
    '客户 “甲',
    '客户名称：甲'.padEnd(70, '甲'),
    '合作方：蓝鲸（华…',
  ];
  const alpha = await f.create({ idea: '客户名称：甲，复盘。' });
  for (const field of ambiguous) {
    const ref = { kind: 'raw', id: (await f.createRaw('不完整合成资料', field)).id } as const;
    const origin = await f.create({ ref });
    const view = await f.get(origin.id);
    assert.equal(view.space?.scope, null, field);
    assert.equal(view.space?.canSetProduct, false, field);
    assert.deepEqual(view.space?.sourceRefs, [], field);
    const send = (command: MemoryCommand, spaceId?: string) =>
      f.post({ revision: view.revision, spaceId, operationId: randomUUID(), command });
    assert.equal((await send({ type: 'set-product-scope', product: '宁静产品' }, origin.id)).status, 403, field);
    assert.equal((await send({ type: 'add-experience', text: secret, ref }, origin.id)).status, 403, field);
    assert.equal((await send({ type: 'add-preference', text: field })).status, 400, field);
    assert.deepEqual((await f.get(alpha.id)).space?.experiences, [], field);
  }

  const raw = await f.createRaw('其他原始报价', 'Customer name: North Star');
  const work = await f.work.create({ title: '写有独立客户字段的工作', feedback: '合成信息。' });
  await f.work.update(work.id, { baseRevision: work.revision, customer: 'North', rawIds: [raw.id] });
  const indirect = await f.create({ ref: { kind: 'work', id: work.id } });
  assert.equal((await f.get(indirect.id)).space?.scope, null);
  assert.equal((await f.get(indirect.id)).space?.canSetProduct, false);

  const older = await f.create({ ref: { kind: 'raw', id: (await f.createRaw('旧格式报价', '客户：North Star')).id } });
  const olderScope = await f.get(older.id);
  assert.equal(olderScope.space?.scope, null);
  assert.equal(olderScope.space?.canSetProduct, false);
});

test('P4 product scope reloads and invalidates changed evidence identity, assigned scope and local-only sources', async (t) => {
  const f = await fixture(t);
  const firstRaw = await f.createRaw('货架调研来源一');
  const secondRaw = await f.createRaw('货架调研来源二');
  const page = await f.wiki.create({
    title: '合成依据页',
    type: 'concept',
    category: 'company_business',
    sources: [firstRaw.id],
    tags: [],
    knowledge_status: 'source_supported',
    confidence: 'medium',
    source_level: 'B',
    review_status: 'unreviewed',
    aliases: [],
    body: '区分陈列和库存。',
  });
  const ref = { kind: 'wiki', id: page.id } as const;
  const first = await f.create({ ref });
  const second = await f.create({ idea: '独立的范围实验' });
  const none = await f.create({ idea: '未设置范围的工作' });
  const firstScoped = await f.command(
    await f.get(first.id),
    { type: 'set-product-scope', product: '货架推荐 V2' },
    first.id,
  );
  const secondScoped = await f.command(firstScoped, { type: 'set-product-scope', product: '货架推荐 v2' }, second.id);
  const confirmation = await f.command(
    secondScoped,
    { type: 'add-experience', ref, text: '先区分库存口径。' },
    first.id,
  );
  const item = confirmation.space?.experiences[0];
  assert.equal(item?.status, 'active');
  assert.equal((await f.get(second.id)).space?.experiences[0].status, 'active');
  assert.deepEqual((await f.get(none.id)).space?.experiences, []);
  const moved = await f.command(confirmation, { type: 'set-product-scope', product: '另一产品' }, first.id);
  assert.deepEqual(moved.space?.experiences, [{ id: item.id, status: 'unavailable' }]);
  assert.deepEqual((await f.get(second.id)).space?.experiences, [{ id: item.id, status: 'unavailable' }]);
  const restored = await f.command(moved, { type: 'set-product-scope', product: '货架推荐 V2' }, first.id);
  assert.equal(restored.space?.experiences[0].status, 'active');
  await f.wiki.update(page.id, page.revision, { ...page, sources: [secondRaw.id] });
  assert.deepEqual((await f.get(second.id)).space?.experiences, [{ id: item.id, status: 'unavailable' }]);
  const sameTitle = await f.command(
    restored,
    { type: 'add-experience', ref, text: '更换底层依据后重新确认。' },
    first.id,
  );
  assert.equal(sameTitle.space?.experiences[0].status, 'active');
  assert.equal(sameTitle.space?.experiences[1].status, 'unavailable');
  const updated = await f.raws.updateBody(
    secondRaw.id,
    {
      body: '更新后的合成内容。',
      expectedBodySha256: secondRaw.bodySha256,
      expectedBodyRevision: secondRaw.bodyRevision ?? 0,
    },
    async () => undefined,
  );
  assert.ok(updated);
  assert.deepEqual(
    (await f.get(second.id)).space?.experiences.map(({ status }) => status),
    ['unavailable', 'unavailable'],
  );

  const meeting = (
    await f.meetings.create({
      requestId: randomUUID(),
      title: '仅本机会议',
      meeting_date: '2026-12-25',
      meeting_type: (await f.meetings.getCatalog()).types[0].id,
    })
  ).meeting;
  const localRef = { kind: 'meeting', id: meeting.meeting_id } as const;
  const localSpace = await f.create({ ref: localRef });
  const local = await f.command(sameTitle, { type: 'set-product-scope', product: '货架推荐 V2' }, localSpace.id);
  assert.deepEqual(local.space?.sourceRefs, []);
  assert.equal(
    (
      await f.post({
        revision: local.revision,
        operationId: randomUUID(),
        spaceId: localSpace.id,
        command: { type: 'add-experience', ref: localRef, text: '不应写入。' },
      })
    ).status,
    403,
  );

  const work = await f.work.create({ title: '合作方工作', feedback: '合成工作原话。' });
  let owned = await f.work.update(work.id, { baseRevision: work.revision, customer: '客户甲', rawIds: [firstRaw.id] });
  const workRef = { kind: 'work', id: work.id } as const;
  const byWork = await f.create({ ref: workRef });
  const byCustomer = await f.create({ idea: '客户甲 另一工作' });
  const workMemory = await f.command(
    local,
    { type: 'add-experience', ref: workRef, text: '合作方专用经验。' },
    byWork.id,
  );
  assert.equal((await f.get(byCustomer.id)).space?.experiences[0].status, 'active');
  owned = await f.work.update(work.id, { baseRevision: owned.revision, customer: '客户乙' });
  const byNewScope = await f.get(byWork.id);
  assert.equal(byNewScope.space?.scope?.kind, 'customer');
  assert.deepEqual(byNewScope.space?.experiences, [{ id: workMemory.space?.experiences[0].id, status: 'unavailable' }]);
  assert.doesNotMatch(JSON.stringify(byNewScope), /合作方专用经验|合成工作原话/u);
  assert.equal((await f.get(byCustomer.id)).space?.experiences[0].status, 'unavailable');
  assert.equal(owned.customer, '客户乙');
});

test('P4 recovery detects invalid v1 memory structure and preserves corrupt bytes on writes', async (t) => {
  const f = await fixture(t);
  const file = path.join(f.root, 'state', 'memory', 'library.json');
  await mkdir(path.dirname(file), { recursive: true });
  const original = '{"schemaVersion":1,"paused":false}\n';
  await writeFile(file, original);
  assert.equal((await fetch(f.endpoint)).status, 500);
  assert.equal(
    (
      await f.post({
        revision: randomUUID(),
        operationId: randomUUID(),
        command: { type: 'set-paused', paused: true },
      })
    ).status,
    500,
  );
  assert.equal(await readFile(file, 'utf8'), original);
  const recovery = new RecoveryRegistry(f.root);
  assert.deepEqual(
    (await recovery.scan()).items.map(({ kind, reason }) => ({ kind, reason })),
    [{ kind: 'memory', reason: 'shape' }],
  );
  await writeFile(file, '{');
  assert.equal((await fetch(f.endpoint)).status, 500);
  assert.deepEqual(
    (await recovery.scan()).items.map(({ kind, reason }) => ({ kind, reason })),
    [{ kind: 'memory', reason: 'parse' }],
  );
  assert.equal(await readFile(file, 'utf8'), '{');
  const oversized = Buffer.alloc(JSON_SCAN_BUDGET.fileBytes + 1, 32);
  await writeFile(file, oversized);
  assert.equal((await fetch(f.endpoint)).status, 500);
  assert.deepEqual(
    (await recovery.scan()).items.map(({ kind, reason }) => ({ kind, reason })),
    [
      { kind: 'memory', reason: 'read' },
      { kind: 'scan', reason: 'directory' },
    ],
  );
  assert.deepEqual(await readFile(file), oversized);
});

test('P4 keeps v1 backup compatibility and excludes both P4 atomic temporary files', async (t) => {
  const f = await fixture(t);
  const archiveRoot = await mkdtemp(path.join(os.tmpdir(), 'aipm-p4-memory-backup-'));
  t.after(() => rm(archiveRoot, { recursive: true, force: true }));
  const memoryFile = path.posix.join(memoryDirectory, memoryFilename);
  const p3Archive = path.join(archiveRoot, 'p3-v1.json');
  const p3Restored = path.join(archiveRoot, 'p3-restored');
  const existing = await f.create({ idea: 'P3 已有工作，不含 P4 记录。' });
  await exportWorkspace(f.root, p3Archive);
  await restoreWorkspace(p3Archive, p3Restored);
  assert.deepEqual(await new MemoryStore(p3Restored, f.spaces, f.sourceDeps).get(), await f.get());
  assert.equal(
    JSON.parse(await readFile(path.join(p3Restored, 'state', 'workspaces', existing.id + '.json'), 'utf8')).id,
    existing.id,
  );
  await assert.rejects(stat(path.join(p3Restored, memoryFile)), { code: 'ENOENT' });

  const saved = await f.command(await f.get(), { type: 'add-preference', text: '优先列出当前结论。' });
  const notebook: ResearchRecord = {
    schemaVersion: 1,
    revision: randomUUID(),
    followedThemes: [],
    reduced: [],
    drafts: [],
    operations: [],
  };
  await mkdir(path.dirname(path.join(f.root, researchFile)), { recursive: true });
  await writeFile(path.join(f.root, researchFile), JSON.stringify(notebook));
  const temporary = [memoryFile, researchFile].map((file) =>
    path.posix.join(path.posix.dirname(file), `.${path.posix.basename(file)}.${randomUUID()}.tmp`),
  );
  for (const file of temporary) await writeFile(path.join(f.root, file), '未完成的合成写入。');

  const p4Archive = path.join(archiveRoot, 'p4-v1.json');
  const p4Restored = path.join(archiveRoot, 'p4-restored');
  await exportWorkspace(f.root, p4Archive);
  const archive = JSON.parse(await readFile(p4Archive, 'utf8')) as {
    version: number;
    files: { path: string }[];
  };
  const filePaths = new Set(archive.files.map((file) => file.path));
  assert.equal(archive.version, 1);
  assert.ok(filePaths.has(memoryFile));
  assert.ok(filePaths.has(researchFile));
  assert.ok(temporary.every((file) => !filePaths.has(file)));

  await restoreWorkspace(p4Archive, p4Restored);
  assert.deepEqual(await new MemoryStore(p4Restored, f.spaces, f.sourceDeps).get(), saved);
  assert.deepEqual(JSON.parse(await readFile(path.join(p4Restored, researchFile), 'utf8')), notebook);
  for (const file of temporary) {
    await assert.rejects(stat(path.join(p4Restored, file)), { code: 'ENOENT' });
    assert.equal(await readFile(path.join(f.root, file), 'utf8'), '未完成的合成写入。');
  }
  assert.equal((await new RecoveryRegistry(p4Restored).scan()).totalIssues, 0);
});
