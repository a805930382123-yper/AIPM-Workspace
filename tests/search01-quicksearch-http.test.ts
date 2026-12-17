import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { MeetingStore } from '../services/meeting/store.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { PromptStore } from '../services/prompt/store.ts';
import { RawStore } from '../services/raw/store.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { currentWeek } from '../services/weekly-plans/week.ts';
import { WikiStore } from '../services/wiki/store.ts';
import { WorkItemStore } from '../services/work-items/store.ts';
import { workspaceVisibility } from '../services/workspace/visibility.ts';

async function seedSearch01(root: string) {
  const raws = new RawStore(root);
  const wiki = new WikiStore(root, raws);
  const work = new WorkItemStore(root, raws);
  const blueprints = new ProductBlueprintStore(root, raws, wiki, work);
  const prompts = new PromptStore(root, wiki);
  const meetings = new MeetingStore(root);
  const historicPlans = new WeeklyPlanStore(root, blueprints, work);
  await Promise.all([raws.initialize(), wiki.initialize(), meetings.initialize(), prompts.initialize()]);

  const raw = await raws.create({
    title: '快搜原文',
    body: '可见原文正文',
    sourceType: 'report',
    sourceName: '合成',
    tags: [],
  });
  const secret = (
    await raws.createMeetingRegistration({
      id: randomUUID(),
      title: '受限原文哨兵',
      body: '受限原文正文哨兵',
      importedAt: new Date().toISOString(),
      sourceName: '合成',
      tags: [],
      origin: {
        kind: 'meeting',
        meeting_id: randomUUID(),
        import_id: randomUUID(),
        original_sha256: 'a'.repeat(64),
        registered_confidentiality: 'Restricted',
        processing_policy: 'meeting_local_only',
      },
    })
  ).record;
  const page = await wiki.create({
    title: '快搜知识',
    body: '可见知识正文',
    type: 'concept',
    category: 'channel',
    sources: [raw.id],
    aliases: [],
    tags: [],
    knowledge_status: 'verified',
    confidence: 'high',
    source_level: 'D',
    review_status: 'reviewed',
  });
  const hiddenPage = await wiki.create({ ...page, title: '受限知识哨兵', body: '受限知识正文哨兵' });
  const item = await work.create({ title: '快搜事项', feedback: '可见事项反馈' });
  const hiddenItem = await work.create({ title: '受限事项哨兵', feedback: '受限事项反馈哨兵' });
  const { blueprint } = await blueprints.create({ title: '快搜构想', oneLiner: '可见构想定义' });
  const { blueprint: hiddenBlueprint } = await blueprints.create({
    title: '受限构想哨兵',
    oneLiner: '受限构想定义哨兵',
  });
  const { blueprint: verificationOnly } = await blueprints.create({ title: '受限验证构想哨兵' });

  const meetingInputs = {
    meeting_date: '2026-12-15',
    meeting_type: (await meetings.getCatalog()).types[0].id,
    tags: [],
  };
  const { meeting } = await meetings.create({
    ...meetingInputs,
    requestId: randomUUID(),
    title: '快搜会议',
    confidentiality: 'Internal',
    description: '可见会议摘要',
  });
  const { meeting: hiddenMeeting } = await meetings.create({
    ...meetingInputs,
    requestId: randomUUID(),
    title: '受限会议哨兵',
    confidentiality: 'Restricted',
  });
  const promptInputs = {
    category: 'customer',
    scenario: '',
    examples: '',
    inputRequirements: '',
    outputRequirements: '',
    tags: [],
    favorite: false,
  };
  const { prompt } = await prompts.create(randomUUID(), {
    ...promptInputs,
    name: '快搜模板',
    body: '可见模板正文',
    relatedWikiIds: [page.id],
  });
  const { prompt: hiddenPrompt } = await prompts.create(randomUUID(), {
    ...promptInputs,
    name: '受限模板哨兵',
    body: '受限模板正文哨兵',
    relatedWikiIds: [hiddenPage.id],
  });
  const now = new Date();
  const week = currentWeek(now);
  const prior = currentWeek(new Date(+now - 7 * 86_400_000));
  const empty = currentWeek(new Date(+now + 7 * 86_400_000));
  const planRequest = async (command: unknown) => ({
    operationId: randomUUID(),
    baseRevision: (await historicPlans.readSnapshot()).revision,
    command,
  });
  const append = async (weekKey: string, command: unknown) => {
    const request = await planRequest(command);
    return { request, result: await historicPlans.execute(weekKey, request) };
  };
  const task = (title: string, links = {}) => ({
    type: 'create_task',
    title,
    links,
    expectedOutput: title + '产出',
    actualOutput: '',
    estimateDays: 1,
  });
  await append(week, { type: 'set_week', goal: '保密于摘要的周目标', availableDays: 5 });
  const initial = await append(prior, task('可见顺延任务', { workItemId: item.id }));
  await append(prior, {
    type: 'carry_task',
    ownerWeek: prior,
    taskId: initial.result.taskIds[0],
    targetWeek: week,
    reason: '顺延',
  });
  const replay = await append(week, task('受限事项任务哨兵', { workItemId: hiddenItem.id }));
  await append(empty, task('受限构想任务哨兵', { blueprintId: hiddenBlueprint.id }));
  await historicPlans.createAiTask(
    week,
    {
      title: '受限 AI 任务哨兵',
      expectedOutput: '受限 AI 产出哨兵',
      estimateDays: 1,
      links: {},
    },
    { blueprintId: hiddenBlueprint.id, runId: randomUUID(), itemId: randomUUID() },
  );

  await work.update(hiddenItem.id, { baseRevision: hiddenItem.revision, rawIds: [secret.id] });
  await writeFile(
    path.join(root, 'knowledge', 'wiki', hiddenPage.id + '.md'),
    wiki.pageContent({ ...hiddenPage, sources: [secret.id] }),
  );
  hiddenBlueprint.batchAdoptions = [
    {
      runId: randomUUID(),
      itemId: randomUUID(),
      revision: 1,
      sources: {
        rawIds: [secret.id],
        workItemIds: [],
        wikiIds: [],
      },
    },
  ];
  verificationOnly.verifications = [{ source: { kind: 'pain', id: randomUUID() }, workItemId: hiddenItem.id }];
  for (const b of [hiddenBlueprint, verificationOnly])
    await writeFile(path.join(root, 'product-blueprints', b.id + '.json'), JSON.stringify(b));

  const stores = { raws, wiki, work, blueprints, prompts, meetings };
  const visibility = workspaceVisibility(stores);
  const plans = new WeeklyPlanStore(root, blueprints, work, undefined, visibility);
  const visible = {
    raw: raw.id,
    wiki: page.id,
    work: item.id,
    blueprint: blueprint.id,
    meeting: meeting.meeting_id,
    prompt: prompt.id,
    week,
  };
  const restricted = {
    raw: secret.id,
    wiki: hiddenPage.id,
    work: hiddenItem.id,
    blueprint: hiddenBlueprint.id,
    meeting: hiddenMeeting.meeting_id,
    prompt: hiddenPrompt.id,
  };
  return {
    stores,
    visibility,
    plans,
    visible,
    restricted,
    verifyId: verificationOnly.id,
    prior,
    empty,
    replay: replay.request,
    task,
    planRequest,
  };
}

async function serveSearch01(root: string, production = false) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(FMCG_LLM_|EMBEDDING_)/u.test(key)));
  const child = fork('server/index.ts', production ? ['--production'] : [], {
    silent: true,
    windowsHide: true,
    env: { ...env, FMCG_DATA_DIR: root, FMCG_PORT: '0', FMCG_LLM_CONFIG_FILE: path.join(root, 'absent.env') },
    execArgv: ['--import', 'tsx', '--import', new URL('../scripts/core02-edge-port.mjs', import.meta.url).href],
  });
  child.stdout?.resume();
  child.stderr?.resume();
  const exited = once(child, 'exit');
  const stop = async () => {
    child.kill();
    await exited;
  };
  try {
    const [ready] = await Promise.race([
      once(child, 'message'),
      exited.then(() => {
        throw new Error('Workspace server exited during startup');
      }),
    ]);
    return { base: 'http://127.0.0.1:' + (ready as { port: number }).port, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

test('SEARCH01 HTTP projects seven visible kinds, denies revoked and incomplete links, and protects weekly views', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-search01-http-'));
  let stop = async () => {};
  t.after(async () => {
    await stop();
    await rm(root, { recursive: true, force: true });
  });
  const f = await seedSearch01(root);
  const server = await serveSearch01(root);
  stop = server.stop;
  const request = (route: string, init?: RequestInit) => fetch(server.base + '/api' + route, init);
  async function get(route: string, status = 200, headers?: HeadersInit) {
    const res = await request(route, { headers });
    const text = await res.text();
    assert.equal(res.status, status, route + ' ' + text);
    assert.equal(res.headers.get('cache-control'), 'no-store', route);
    assert.doesNotMatch(text, /哨兵|linkLabels.*受限/u);
    return JSON.parse(text);
  }
  const summary = await get('/workspace/search-summary');
  for (const [kind, id] of Object.entries(f.visible)) {
    const row = summary.find((entry: { kind: string; id: string }) => entry.kind === kind && entry.id === id);
    assert(row, kind);
    assert.deepEqual(Object.keys(row).sort(), ['id', 'kind', 'title']);
    if (kind === 'week') assert.equal(row.title, id);
  }
  assert.doesNotMatch(JSON.stringify(summary), /周目标|正文|反馈|定义/u);
  const preview = (kind: string, id: string) =>
    kind === 'raw'
      ? '/raw/' + id + '?inspector=true'
      : kind === 'wiki'
        ? '/wiki/' + id
        : '/workspace/inspect-' + kind + '/' + id;
  for (const [kind, id] of Object.entries(f.restricted)) {
    assert(!summary.some((entry: { id: string }) => entry.id === id));
    await get(preview(kind, id), 403);
  }
  assert(!summary.some((entry: { id: string }) => entry.id === f.verifyId));
  const blueprintRefs = [f.visible.blueprint, f.restricted.blueprint, f.verifyId].map((id) => 'blueprint:' + id);
  const recent = await get('/home/recent?refs=' + encodeURIComponent(blueprintRefs.join(',')));
  assert.deepEqual(
    recent.items.map(({ id }: { id: string }) => id),
    [f.visible.blueprint],
  );
  await get(preview('blueprint', f.verifyId), 403);
  const keys = {
    work: ['feedback', 'title'],
    meeting: ['description', 'meeting_date', 'title'],
    blueprint: ['background', 'oneLiner', 'title'],
    prompt: ['body', 'title'],
    week: ['goal', 'tasks', 'weekKey'],
  };
  for (const [kind, id] of Object.entries(f.visible)) {
    const route = preview(kind, id);
    const doc = await get(route);
    if (kind in keys) assert.deepEqual(Object.keys(doc).sort(), keys[kind as keyof typeof keys]);
    await get(route, 403, { Origin: 'https://untrusted.invalid' });
    if (kind in keys) {
      await get(preview(kind, 'invalid'), 400);
      await get(preview(kind, kind === 'week' ? '2034-W01' : randomUUID()), 404);
    }
  }
  await get('/workspace/search-summary', 403, { Origin: 'https://untrusted.invalid' });
  assert.deepEqual((await get(preview('week', f.visible.week))).tasks, [{ title: '可见顺延任务' }]);
  assert.deepEqual((await get(preview('week', f.empty))).tasks, []);
  const sourceView = await get('/weekly-plans/sources');
  assert.deepEqual(sourceView.errors, []);
  assert(!sourceView.workItems.some((i: { id: string }) => i.id === f.restricted.work));
  assert(!sourceView.blueprints.some((i: { id: string }) => i.id === f.restricted.blueprint));
  const disk = path.join(root, 'weekly-plans', f.visible.week + '.json');
  const bytes = await readFile(disk);
  const revision = (await f.plans.readSnapshot()).revision;
  for (const week of ['current', f.visible.week, f.prior, f.empty])
    assert.equal((await get('/weekly-plans/' + week)).revision, revision);

  const { writeToken } = await get('/weekly-plans/session');
  async function post(body: unknown, status: number) {
    const response = await request('/weekly-plans/' + f.visible.week + '/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-fmcg-weekly-plan-token': writeToken },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    assert.equal(response.status, status, text);
    assert.doesNotMatch(text, /哨兵/u);
    return JSON.parse(text);
  }
  const replay = await post(f.replay, 200);
  assert.equal(replay.replayed, true);
  assert.equal(replay.view.revision, revision);
  assert.deepEqual(await readFile(disk), bytes);
  for (const links of [{ workItemId: f.restricted.work }, { blueprintId: f.restricted.blueprint }])
    await post(await f.planRequest(f.task('非法新关联', links)), 400);
  await assert.rejects(
    f.plans.createAiTask(
      f.visible.week,
      {
        title: '不保存',
        estimateDays: 1,
        expectedOutput: '',
        links: {},
      },
      { blueprintId: f.restricted.blueprint, runId: randomUUID(), itemId: randomUUID() },
    ),
    { status: 400 },
  );
  assert.deepEqual(await readFile(disk), bytes);
  const write = await post(await f.planRequest(f.task('可见新任务')), 200);
  assert.notEqual(write.view.revision, revision);
  assert.match((await readFile(disk)).toString('utf8'), /受限事项任务哨兵/u);
  // A broken lineage stays hidden while the rest of the index remains usable.
  await rm(path.join(root, 'knowledge', 'wiki', f.restricted.wiki + '.md'));
  await get(preview('prompt', f.restricted.prompt), 403);
  const after = await get('/workspace/search-summary');
  assert(after.some((entry: { id: string }) => entry.id === f.visible.prompt));
  assert(!after.some((entry: { id: string }) => entry.id === f.restricted.prompt));
});

test('SEARCH01 separates verified meeting restrictions from missing and invalid origins before writes', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-search01-integrity-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const f = await seedSearch01(root);
  assert.equal((await f.visibility.blueprint(f.restricted.blueprint)).status, 'restricted');
  const rawDir = path.join(root, 'knowledge', 'raw');
  const dirs = await readdir(rawDir, { withFileTypes: true });
  const rawPaths = dirs.filter((d) => d.isDirectory()).map((d) => path.join(rawDir, d.name, f.restricted.raw + '.md'));
  let sourceFile = '',
    complete = '';
  for (const file of rawPaths) {
    const text = await readFile(file, 'utf8').catch(() => undefined);
    if (text !== undefined) {
      sourceFile = file;
      complete = text;
      break;
    }
  }
  assert(sourceFile);
  const plan = path.join(root, 'weekly-plans', f.visible.week + '.json');
  const before = await readFile(plan);
  for (const variant of ['missing', 'invalid-origin', 'corrupt'] as const) {
    if (variant === 'missing') await rm(sourceFile);
    else
      await writeFile(
        sourceFile,
        variant === 'invalid-origin' ? complete.replace('meeting_local_only', 'invalid') : 'corrupt',
      );
    assert.equal((await f.visibility.blueprint(f.restricted.blueprint)).status, 'unavailable');
    assert((await f.plans.sources()).errors.some(({ id }) => id === f.restricted.blueprint));
    await assert.rejects(f.plans.current(), { code: 'WEEKLY_PLAN_SOURCE_ERROR', status: 500 });
    await assert.rejects(f.plans.execute(f.visible.week, await f.planRequest(f.task('不保存'))), {
      code: 'WEEKLY_PLAN_SOURCE_ERROR',
      status: 500,
    });
    assert.deepEqual(await readFile(plan), before);
  }
  await writeFile(sourceFile, complete);
  assert.equal((await f.plans.sources()).errors.length, 0);
});
