import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import express from 'express';
import { registerHomeRoutes } from '../server/home-api.ts';
import { RemindersStore, type ReminderCandidate } from '../services/automation/reminders.ts';
import { countTodayCategories, todayRows, type TodayResponse } from '../services/home/today-model.ts';
import { MeetingStore } from '../services/meeting/store.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { PromptStore } from '../services/prompt/store.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { WorkItemStore } from '../services/work-items/store.ts';
import type { WikiInput } from '../services/wiki/store.ts';
import { lwFixture } from './lw01-fixture.ts';

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-home01-http-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const key of Object.keys(process.env)) if (/^(FMCG_LLM_|EMBEDDING_)/u.test(key)) delete process.env[key];
  process.env.FMCG_DATA_DIR = root;
  process.env.FMCG_LLM_CONFIG_FILE = path.join(root, 'missing-llm.json');
  const f = await lwFixture(root);
  const work = new WorkItemStore(root, f.rawStore);
  const blueprints = new ProductBlueprintStore(root, f.rawStore, f.wiki, work);
  const plans = new WeeklyPlanStore(root, blueprints, work);
  const meetings = new MeetingStore(root);
  const prompts = new PromptStore(root, f.wiki);
  await Promise.all([meetings.initialize(), prompts.initialize()]);
  let clock = new Date('2027-01-03T15:59:59.999Z');
  const reminders = new RemindersStore(root, { send: async () => assert.fail('Desktop notification') }, () => +clock);
  const weeklyReads: Date[] = [];
  const dueReads: Date[] = [];
  const app = express();
  registerHomeRoutes(app, {
    root,
    raws: f.rawStore,
    wiki: f.wiki,
    runner: f.runner,
    productBlueprints: blueprints,
    meetings,
    prompts,
    reminders,
    now: () => clock,
    weeklyPlans: {
      current: (now = new Date()) => {
        weeklyReads.push(now);
        return plans.current(now);
      },
      quickSearchSummary: () => plans.quickSearchSummary(),
    },
    workItems: {
      get: (id) => work.get(id),
      list: (only, now = new Date()) => {
        if (only) dueReads.push(now);
        return work.list(only, now);
      },
    },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const request = (route: string, headers?: HeadersInit) =>
    fetch('http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/home/' + route, { headers });
  const today = async (search = '') => {
    const response = await request('today' + search);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return (await response.json()) as TodayResponse;
  };
  const makeRaw = () =>
    f.rawStore.create({
      title: '合成来源',
      sourceType: 'report',
      sourceName: '合成夹具',
      tags: [],
      body: '合成资料：渠道覆盖20家。',
    });
  const restricted = async () =>
    (
      await f.rawStore.createMeetingRegistration({
        id: randomUUID(),
        title: '受限夹具哨兵',
        sourceName: '合成夹具',
        tags: [],
        body: '夹具内容哨兵',
        importedAt: clock.toISOString(),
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
  return {
    ...f,
    work,
    blueprints,
    plans,
    meetings,
    prompts,
    reminders,
    request,
    today,
    weeklyReads,
    dueReads,
    makeRaw,
    restricted,
    now: () => clock,
    setNow: (value: string) => {
      clock = new Date(value);
    },
  };
}

test('today merges current records, suppresses stale and restricted reminders, and retries one bucket across Shanghai ISO rollover', async (t) => {
  const f = await fixture(t);
  const raw = await f.makeRaw();
  const privateRaw = await f.restricted();
  const product = (await f.blueprints.create({ title: '合成构想' })).blueprint;
  const questions = await f.blueprints.update(product.id, {
    baseRevision: product.revision,
    section: 'pains',
    data: [{ id: 'new:q', text: '合成待验证问题', kind: 'question', severity: 'high' }],
  });
  const source = { kind: 'pain' as const, id: questions.idMap['new:q'] };
  const linked = await f.blueprints.createVerification(
    product.id,
    { source, baseRevision: questions.blueprint.revision },
    f.work,
  );
  const verificationId = linked.blueprint.verifications![0].workItemId;
  const active = await f.work.update(verificationId, {
    baseRevision: 1,
    rawIds: [raw.id],
    followUpOn: '2027-01-03',
    analysis: { confirmedConclusions: '合成验证结论' },
  });
  const hidden = await f.work.create({ title: '受限事项哨兵', feedback: '合成反馈' });
  await f.work.update(hidden.id, {
    baseRevision: hidden.revision,
    followUpOn: '2027-01-03',
    rawIds: [raw.id, privateRaw.id],
  });
  const next = await f.work.create({ title: '未来跟进', feedback: '合成反馈' });
  await f.work.update(next.id, { baseRevision: next.revision, followUpOn: '2027-01-04' });
  const addTask = async (weekKey: string) => {
    const view = await f.plans.get(weekKey, f.now());
    const result = await f.plans.execute(
      weekKey,
      {
        baseRevision: view.revision,
        operationId: randomUUID(),
        command: {
          type: 'create_task',
          title: weekKey + ' 合成任务',
          expectedOutput: '产出哨兵',
          actualOutput: '',
          estimateDays: 1,
          links: {},
        },
      },
      f.now(),
    );
    return result.taskIds[0];
  };
  const overdue = await addTask('2026-W52');
  const sunday = await addTask('2026-W53');
  const weeklyReminder: ReminderCandidate = {
    itemId: overdue,
    itemTitle: '陈旧标题哨兵',
    itemKind: 'weekly_task',
    kind: 'weekly_task_due',
    ownerWeek: '2026-W52',
    scheduledWeek: '2026-W52',
    dedupeKey: 'weekly-fixture',
    summary: '陈旧摘要哨兵',
  };
  const due = (id: string, itemKind: 'customer_issue' | 'product_analysis', date: string): ReminderCandidate => ({
    itemId: id,
    itemTitle: '陈旧标题哨兵',
    itemKind,
    kind: 'due_follow_up',
    dedupeKey: JSON.stringify([id, 'due_follow_up', date]),
    summary: '陈旧摘要哨兵',
  });
  await f.reminders.updateSettings(1, { desktopNotificationsEnabled: false });
  await f.reminders.scan(
    async () => ({
      candidates: [
        weeklyReminder,
        due(active.id, 'product_analysis', '2027-01-03'),
        due(hidden.id, 'customer_issue', '2027-01-03'),
        due(next.id, 'customer_issue', '2027-01-03'),
        { ...weeklyReminder, dedupeKey: 'stale-week', itemId: sunday, scheduledWeek: '2026-W51' },
      ],
      issues: [],
      uncertain: () => false,
    }),
    new AbortController().signal,
  );
  const draft = await f.generate(raw.id);
  const paused = await f.drafts.setDeferred(draft.id, draft.revision, true);
  const first = await f.today();
  assert.equal(first.dateKey, '2027-01-03');
  assert.equal(first.currentWeek, '2026-W53');
  assert.deepEqual(f.weeklyReads, [f.now()]);
  assert.equal(f.weeklyReads[0], f.dueReads[0]);
  assert.deepEqual(
    todayRows(first).map((row) => row.tier),
    [0, 1, 1, 2, 2],
  );
  assert.equal(todayRows(first).filter((row) => row.id === overdue).length, 1);
  assert.equal(todayRows(first).filter((row) => row.id === active.id).length, 1);
  assert.equal(countTodayCategories(todayRows(first)).due_today, 2);
  assert.equal(first.buckets.actions?.items.find((item) => item.id === paused.id)?.status, 'deferred');
  assert.equal(first.buckets.verifications?.[0]?.readyToBackfill, true);
  assert.equal(first.buckets.reminders?.length, 2);
  assert.doesNotMatch(JSON.stringify(first), /受限|陈旧标题|陈旧摘要|产出哨兵/u);
  let reminders = await f.reminders.read();
  const readWeekly = reminders.items.find((row) => row.dedupeKey === weeklyReminder.dedupeKey)!;
  reminders = await f.reminders.mark(readWeekly.id, 'ack');
  const readWork = reminders.items.find((row) => row.itemId === active.id)!;
  await f.reminders.mark(readWork.id, 'snooze', '2027-01-04');
  const acknowledged = todayRows(await f.today());
  for (const id of [overdue, active.id]) {
    const row = acknowledged.find((item) => item.id === id);
    assert.ok(row && 'unread' in row);
    assert.equal(row.unread, false);
  }
  const file = path.join(f.root, 'state', 'automation', 'reminders.json');
  const bytes = await readFile(file);
  await writeFile(file, 'invalid');
  const broken = await f.today();
  assert.equal(broken.sources.reminders?.status, 'error');
  assert.equal(broken.sources.actions?.status, 'ok');
  assert.ok(todayRows(broken).some((row) => row.id === active.id));
  await writeFile(file, bytes);
  const weeklyReads = f.weeklyReads.length;
  const dueReads = f.dueReads.length;
  const retried = await f.today('?source=work-items');
  assert.deepEqual(Object.keys(retried.buckets), ['work-items']);
  assert.deepEqual(Object.keys(retried.sources), ['work-items']);
  assert.equal(f.weeklyReads.length, weeklyReads);
  assert.equal(f.dueReads.length, dueReads + 1);
  f.setNow('2027-01-03T16:00:00.000Z');
  const monday = await f.today();
  assert.equal(monday.dateKey, '2027-01-04');
  assert.equal(monday.currentWeek, '2027-W01');
  assert.equal(todayRows(monday).find((row) => row.id === sunday)?.tier, 0);
  assert.equal(todayRows(monday).find((row) => row.id === active.id)?.tier, 0);
  assert.equal(todayRows(monday).find((row) => row.id === next.id)?.tier, 1);
  await f.work.update(active.id, { baseRevision: active.revision, rawIds: [raw.id, privateRaw.id] });
  assert.deepEqual((await f.today('?source=verifications')).buckets.verifications, []);
  assert.equal((await f.request('today?source=unknown')).status, 400);
  assert.equal((await f.request('today', { origin: 'https://example.invalid' })).status, 403);
});

test('recent returns only live public pointers for seven kinds and rechecks revoked source lineage', async (t) => {
  const f = await fixture(t);
  const raw = await f.makeRaw();
  const restricted = await f.restricted();
  const pageInput: WikiInput = {
    title: '合成 Wiki',
    type: 'metric',
    category: 'metric',
    sources: [raw.id],
    tags: [],
    aliases: [],
    knowledge_status: 'needs_verification',
    confidence: 'low',
    source_level: 'D',
    review_status: 'reviewed',
    body: '最近使用正文哨兵',
  };
  const wiki = await f.wiki.create(pageInput);
  const derived = await f.wiki.create({
    ...pageInput,
    title: '合成派生 Wiki',
    sources: [],
    answerDerivations: [
      {
        answerId: randomUUID(),
        answerRevision: 1,
        wikiIds: [wiki.id],
        rawIds: [],
        manualWikiIds: [],
        containsInference: false,
      },
    ],
  });
  const item = await f.work.create({ title: '合成事项', feedback: '最近使用正文哨兵' });
  await f.work.update(item.id, { baseRevision: item.revision, rawIds: [raw.id] });
  const { blueprint } = await f.blueprints.create({ title: '合成构想' });
  const meetingInput = {
    title: '合成会议',
    meeting_date: '2027-01-03',
    meeting_type: (await f.meetings.getCatalog()).types[0].id,
    tags: [],
  };
  const { meeting } = await f.meetings.create({
    ...meetingInput,
    requestId: randomUUID(),
    confidentiality: 'Internal',
  });
  const { meeting: secret } = await f.meetings.create({
    ...meetingInput,
    title: '受限会议哨兵',
    requestId: randomUUID(),
    confidentiality: 'Restricted',
  });
  const weekKey = '2026-W53';
  await f.plans.execute(weekKey, {
    baseRevision: (await f.plans.get(weekKey)).revision,
    operationId: randomUUID(),
    command: { type: 'set_week', goal: '合成目标', availableDays: 5 },
  });
  const { prompt } = await f.prompts.create(randomUUID(), {
    name: '合成模板',
    category: 'customer',
    body: '最近使用正文哨兵',
    relatedWikiIds: [derived.id],
    scenario: '',
    examples: '',
    inputRequirements: '',
    outputRequirements: '',
    tags: [],
    favorite: false,
  });
  const refs = [
    'raw:' + raw.id,
    'wiki:' + derived.id,
    'work:' + item.id,
    'blueprint:' + blueprint.id,
    'meeting:' + meeting.meeting_id,
    'weekly-plan:' + weekKey,
    'prompt:' + prompt.id,
    'raw:' + restricted.id,
    'meeting:' + secret.meeting_id,
    'weekly-plan:2027-W01',
  ];
  const query = 'recent?refs=' + encodeURIComponent(refs.join(','));
  const response = await f.request(query);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const first = await response.text();
  assert.doesNotMatch(first, /哨兵/u);
  assert.deepEqual(
    JSON.parse(first).items.map((row: { kind: string }) => row.kind),
    ['raw', 'wiki', 'work', 'blueprint', 'meeting', 'weekly-plan', 'prompt'],
  );
  for (const row of JSON.parse(first).items) assert.deepEqual(Object.keys(row).sort(), ['id', 'kind', 'title']);
  await f.rawStore.delete(raw.id);
  const after = await (await f.request(query)).json();
  assert.deepEqual(
    after.items.map((row: { kind: string }) => row.kind),
    ['blueprint', 'meeting', 'weekly-plan'],
  );
  for (const suffix of [
    'refs=unknown:x',
    'refs=raw:bad',
    'refs=weekly-plan:2027-W53',
    'refs=x&refs=y',
    'refs=' + 'x'.repeat(1025),
    'refs=' + refs.concat(refs[0]).join(','),
  ])
    assert.equal((await f.request('recent?' + suffix)).status, 400, suffix);
  assert.equal((await f.request(query, { 'sec-fetch-site': 'cross-site' })).status, 403);
});
