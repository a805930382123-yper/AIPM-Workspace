import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import type { BlueprintAiInput, BlueprintAiRunComplete } from '../services/product-blueprints/ai-types.ts';
import type { BlueprintDetail } from '../services/product-blueprints/types.ts';
import { startFakeProvider } from './support/fake-llm.ts';
import { withoutInheritedEmbeddings } from './support/isolated-embedding-env.mjs';

const cleanEnv = withoutInheritedEmbeddings(
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(FMCG_|NODE_OPTIONS$)|proxy/i.test(name))),
);
const secret = 'pb04-loopback-primary-secret';
const quote = '门店每周手工核对货架缺货。';
const proposed = {
  oneLiner: '缩短门店核对时间',
  background: '根据访谈整理',
  businessGoal: '每周更快核对',
  constraints: '先覆盖试点门店',
  northStar: '被及时发现的缺货',
  targetScope: '每周货架核对',
  outOfScope: '自动采购',
};
const draftOutput = (input: BlueprintAiInput) => {
  const blueprint = { kind: 'blueprint', id: input.blueprint.id };
  switch (input.capability) {
    case 'extract_roles_pains': {
      const raw = { kind: 'raw', id: input.raws![0].id };
      return [
        {
          type: 'persona',
          references: [raw],
          data: { name: '店员', side: 'external', relations: ['user'], profile: '试点门店', frequency: '每周' },
        },
        {
          type: 'pain',
          references: [{ ...raw, quote }],
          data: { text: '手工核对货架缺货', kind: 'fact', severity: 'high' },
        },
      ];
    }
    case 'challenge_value': {
      const valueId = input.values![0].id;
      return [
        {
          type: 'value_challenge',
          references: [{ kind: 'value', id: valueId }],
          data: { valueId, challenge: '是否有额外手工维护成本？', validation: '跟踪两周试点记录。' },
        },
      ];
    }
    case 'derive_features': {
      const valueIds = input.values!.map(({ id }) => id);
      return [
        {
          type: 'feature',
          references: valueIds.map((id) => ({ kind: 'value', id })),
          data: {
            title: '货架清单',
            description: '标记缺货位置',
            valueIds,
            priority: 'must',
            phase: 'mvp',
            wontReason: '',
          },
        },
      ];
    }
    case 'draft_blueprint':
      return [{ type: 'blueprint', references: [blueprint], data: proposed }];
    case 'draft_weekly_tasks': {
      const milestoneId = input.milestones![0].id;
      return input.weeks!.map((week, index) => ({
        type: 'weekly_task',
        data: { week, title: '核对试点 ' + (index + 1), deliverable: '货架清单', estimatedDays: 1.5, milestoneId },
        references: [
          { kind: 'milestone', id: milestoneId },
          { kind: 'feature', id: input.features![0].id },
        ],
      }));
    }
  }
};

async function startApi(data: string, config: string, model: NodeJS.ProcessEnv = {}) {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  const base = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...cleanEnv, ...model, FMCG_PORT: String(port), FMCG_DATA_DIR: data, FMCG_LLM_CONFIG_FILE: config },
  });
  let errors = '';
  child.stderr.on('data', (chunk) => {
    errors += String(chunk);
  });
  const stopped = once(child, 'exit');
  const stop = async () => {
    child.kill();
    await stopped;
  };
  for (let i = 0; i < 150; i++) {
    if (
      await fetch(base + '/api/health').then(
        (r) => r.ok,
        () => false,
      )
    )
      return { base, stop };
    if (child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await stop();
  throw Error('PB04 server failed to start: ' + errors);
}

test('PB04 production HTTP projects five capabilities, bounds requests and restores rounds with adoption', async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb04-http-'));
  const data = path.join(temp, 'data');
  const absent = path.join(temp, 'absent.env');
  const fake = await startFakeProvider(({ user }) => ({
    kind: 'content',
    content: JSON.stringify({ items: draftOutput(JSON.parse(user)) }),
  }));
  const backup = await startFakeProvider(() => ({ kind: 'status', status: 500 }));
  let api: Awaited<ReturnType<typeof startApi>> | undefined;
  t.after(async () => {
    if (api) await api.stop();
    await Promise.all([fake.close(), backup.close()]);
    await rm(temp, { recursive: true, force: true });
  });
  await mkdir(data);
  api = await startApi(data, absent, {
    FMCG_LLM_BASE_URL: fake.url,
    FMCG_LLM_API_KEY: secret,
    FMCG_LLM_MODEL: 'pb04-loopback-primary',
    FMCG_LLM_BACKUP_ENABLED: 'true',
    FMCG_LLM_BACKUP_BASE_URL: backup.url,
    FMCG_LLM_BACKUP_API_KEY: 'pb04-loopback-backup-secret',
    FMCG_LLM_BACKUP_MODEL: 'pb04-loopback-backup',
  });
  const request = async <T>(
    route: string,
    status: number,
    options: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) => {
    const response = await fetch(api!.base + route, {
      method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
      headers: { ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...options.headers },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const text = await response.text();
    assert.equal(response.status, status, route + ': ' + text);
    return JSON.parse(text) as T;
  };
  const raw = await request<{ id: string }>('/api/raw', 201, {
    body: {
      title: '合成门店访谈',
      autoOrganize: false,
      sourceType: 'note',
      sourceName: '内部测试元数据',
      body: quote,
      tags: ['不外发标签'],
    },
  });
  const bigRaw = await request<{ id: string }>('/api/raw', 201, {
    body: {
      title: '超限资料',
      autoOrganize: false,
      sourceType: 'note',
      sourceName: 'PB04',
      body: '测'.repeat(45_000),
      tags: [],
    },
  });
  const secretRaw = await request<{ id: string }>('/api/raw', 201, {
    body: {
      title: '合成凭证资料',
      autoOrganize: false,
      sourceType: 'note',
      sourceName: 'PB04',
      body: secret,
      tags: [],
    },
  });
  const rawPath = path.join(data, 'knowledge', 'raw', 'notes', raw.id + '.md');
  const rawBefore = await readFile(rawPath);
  let detail = await request<BlueprintDetail>('/api/product-blueprints', 201, {
    body: { title: '合成货架盘点', oneLiner: '保留人工定义' },
  });
  const route = '/api/product-blueprints/' + detail.blueprint.id;
  const runs = route + '/ai-runs';
  const save = async (section: string, data: unknown) => {
    detail = await request<BlueprintDetail>(route, 200, {
      method: 'PUT',
      body: { section, data, baseRevision: detail.blueprint.revision },
    });
  };
  await save('links', { rawIds: [raw.id, bigRaw.id, secretRaw.id], wikiIds: [], workItemIds: [] });
  await save('context', { background: '合成背景', businessGoal: '盘点', constraints: '仅试点' });
  await save('values', [
    {
      id: 'new:verified',
      advantage: '减少耗时',
      validation: '试点',
      confidence: 'verified',
      personaIds: [],
      painIds: [],
    },
    {
      id: 'new:assumed',
      advantage: '降低漏报',
      validation: '记录漏报',
      confidence: 'assumed',
      personaIds: [],
      painIds: [],
    },
  ]);
  const [verified, assumed] = detail.blueprint.values;
  await save('features', [
    {
      id: 'new:feature',
      title: '选择货架',
      description: '标记试点',
      priority: 'should',
      phase: 'mvp',
      wontReason: '',
      valueIds: [verified.id],
    },
  ]);
  const [feature] = detail.blueprint.features;
  await save('milestones', [
    { id: 'new:milestone', title: '首轮试点', targetWeek: '2026-W50', deliverable: '盘点表', featureIds: [feature.id] },
  ]);
  const [milestone] = detail.blueprint.milestones;
  const runRequest = (capability: BlueprintAiInput['capability'], selection: Record<string, unknown> = {}) => ({
    capability,
    baseRevision: detail.blueprint.revision,
    ...selection,
  });
  const extract = runRequest('extract_roles_pains', { rawIds: [raw.id] });
  const rejectBeforeSend = async (body: unknown, status: number, code: string, headers?: Record<string, string>) => {
    const error = await request<{ error: { code: string } }>(runs, status, { body, headers });
    assert.equal(error.error.code, code);
    assert.equal(fake.requests.length, 0);
    assert.equal(backup.requests.length, 0);
  };
  await rejectBeforeSend({ ...extract, baseRevision: 1 }, 409, 'REVISION_CONFLICT');
  await rejectBeforeSend({ ...extract, rawIds: [randomUUID()] }, 400, 'INVALID_BLUEPRINT_AI_INPUT');
  await rejectBeforeSend({ ...extract, rawIds: [raw.id, raw.id] }, 400, 'INVALID_BLUEPRINT_AI_INPUT');
  await rejectBeforeSend(
    { ...extract, rawIds: Array.from({ length: 9 }, () => randomUUID()) },
    400,
    'INVALID_BLUEPRINT_AI_INPUT',
  );
  await rejectBeforeSend({ ...extract, rawIds: [bigRaw.id] }, 413, 'BLUEPRINT_AI_INPUT_TOO_LARGE');
  await rejectBeforeSend({ ...extract, rawIds: [secretRaw.id] }, 400, 'BLUEPRINT_AI_INPUT_CONTAINS_SECRET');
  await rejectBeforeSend({ ...extract, rawBody: 'browser attempted injection' }, 400, 'INVALID_BLUEPRINT_AI_INPUT');
  await rejectBeforeSend(extract, 403, 'BLUEPRINT_AI_ORIGIN_FORBIDDEN', { origin: 'https://invalid.example' });
  await rejectBeforeSend(runRequest('derive_features', { valueIds: [assumed.id] }), 400, 'INVALID_BLUEPRINT_AI_INPUT');
  await rejectBeforeSend(
    runRequest('draft_weekly_tasks', { weeks: ['2026-W49', '2025-W53'] }),
    400,
    'INVALID_BLUEPRINT_AI_INPUT',
  );
  assert.deepEqual(await request(runs, 200), { items: [] });

  const blueprintPath = path.join(data, 'product-blueprints', detail.blueprint.id + '.json');
  const blueprintBefore = await readFile(blueprintPath);
  const weeks = ['2026-W49', '2026-W50'];
  const completed = async (body: unknown) => {
    const run = await request<BlueprintAiRunComplete>(runs, 201, { body });
    assert.equal(run.status, 'completed');
    assert(run.items.every(({ id }) => !!id));
    return run;
  };
  const [extracted, challenged, derived, concept, weekly] = [
    await completed(extract),
    await completed(runRequest('challenge_value', { valueIds: [assumed.id] })),
    await completed(runRequest('derive_features', { valueIds: [verified.id] })),
    await completed(runRequest('draft_blueprint', { rawIds: [raw.id] })),
    await completed(
      runRequest('draft_weekly_tasks', { featureIds: [feature.id], milestoneIds: [milestone.id], weeks }),
    ),
  ];
  assert.deepEqual(
    extracted.items.map(({ type }) => type),
    ['persona', 'pain'],
  );
  assert.equal(extracted.items[1].references[0].quote, quote);
  assert.equal(challenged.items[0].references[0].id, assumed.id);
  assert.equal(derived.items[0].references[0].id, verified.id);
  assert.deepEqual(concept.items[0].data, proposed);
  assert.deepEqual(
    weekly.items.map((item) => item.type === 'weekly_task' && item.data.week),
    weeks,
  );
  const prompts = fake.requests.map(({ user }) => JSON.parse(user) as BlueprintAiInput);
  assert.deepEqual(prompts[0], {
    capability: 'extract_roles_pains',
    blueprint: { id: detail.blueprint.id, title: detail.blueprint.title },
    raws: [{ id: raw.id, title: '合成门店访谈', body: quote }],
  });
  assert.deepEqual(prompts[1].values, [
    { id: assumed.id, advantage: assumed.advantage, confidence: assumed.confidence, validation: assumed.validation },
  ]);
  assert.equal(prompts[2].raws, undefined);
  assert.deepEqual(Object.keys(prompts[3].blueprint).sort(), [...Object.keys(proposed), 'id', 'title'].sort());
  assert.deepEqual(Object.keys(prompts[4]).sort(), ['blueprint', 'capability', 'features', 'milestones', 'weeks']);
  assert.deepEqual(Object.keys(prompts[4].features![0]).sort(), ['description', 'id', 'phase', 'priority', 'title']);
  assert.deepEqual(Object.keys(prompts[4].milestones![0]).sort(), ['deliverable', 'id', 'targetWeek', 'title']);
  assert.equal(extracted.input.raws![0].body, undefined);
  assert.deepEqual(await readFile(blueprintPath), blueprintBefore);
  assert.deepEqual(await readFile(rawPath), rawBefore);
  for (const week of weeks)
    assert.deepEqual((await request<{ tasks: unknown[] }>('/api/weekly-plans/' + week, 200)).tasks, []);

  const { writeToken } = await request<{ writeToken: string }>('/api/weekly-plans/session', 200);
  const tokenHeader = { 'X-FMCG-Weekly-Plan-Token': writeToken };
  const adoption = (run: BlueprintAiRunComplete, index = 0) => ({
    route: runs + '/' + run.id + '/adopt',
    body: { itemId: run.items[index].id, baseRevision: detail.blueprint.revision },
  });
  const firstTask = adoption(weekly);
  await request(firstTask.route, 403, { body: firstTask.body });
  await request(firstTask.route, 403, { body: firstTask.body, headers: { 'X-FMCG-Weekly-Plan-Token': 'incorrect' } });
  assert.deepEqual((await request<{ tasks: unknown[] }>('/api/weekly-plans/' + weeks[0], 200)).tasks, []);
  for (const [index, week] of weeks.entries()) {
    const task = adoption(weekly, index);
    const result = await request<{ receipt: { week: string; id: string } }>(task.route, 200, {
      body: task.body,
      headers: tokenHeader,
    });
    assert.equal(result.receipt.week, week);
    const plan = await request<{ tasks: { id: string }[] }>('/api/weekly-plans/' + week, 200);
    assert(plan.tasks.some(({ id }) => id === result.receipt.id));
  }
  const replay = await request<{ run: BlueprintAiRunComplete }>(firstTask.route, 200, {
    body: firstTask.body,
    headers: tokenHeader,
  });
  assert.equal(replay.run.receipts?.length, 2);
  assert.equal(fake.requests.length, 5);

  fake.setHandler(() => ({
    kind: 'content',
    content: JSON.stringify({
      items: [
        {
          type: 'pain',
          data: { text: '伪造事实', kind: 'fact', severity: 'high' },
          references: [{ kind: 'raw', id: raw.id, quote: '不存在于证据' }],
        },
      ],
    }),
  }));
  const invalid = await request<{ id: string; status: string; items?: unknown; error: { code: string } }>(runs, 201, {
    body: extract,
  });
  assert.equal(invalid.status, 'failed');
  assert.equal(invalid.error.code, 'BLUEPRINT_AI_OUTPUT_INVALID');
  assert.equal(invalid.items, undefined);
  await request(runs + '/' + invalid.id + '/adopt', 409, { body: firstTask.body, headers: tokenHeader });

  fake.setHandler(() => ({ kind: 'status', status: 429, body: { error: { message: '远端可能回显 ' + quote } } }));
  const failed = await request<{ id: string; status: string; error: { code: string } }>(runs, 201, { body: extract });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error.code, 'LLM_RATE_LIMITED');
  assert.equal(JSON.stringify(failed).includes(quote), false);
  assert.equal(fake.requests.length, 7);
  assert.equal(backup.requests.length, 0);

  const archive = path.join(temp, 'pb04-backup.json');
  await api.stop();
  api = undefined;
  await exportWorkspace(data, archive);
  const restored = path.join(temp, 'restored');
  await restoreWorkspace(archive, restored);
  const runFile = path.join('product-blueprints', 'ai-runs', detail.blueprint.id, extracted.id + '.json');
  assert.deepEqual(await readFile(path.join(restored, runFile)), await readFile(path.join(data, runFile)));
  api = await startApi(restored, absent);
  const restoredRun = await request<BlueprintAiRunComplete>(runs + '/' + weekly.id, 200);
  assert.equal(restoredRun.receipts?.length, 2);
  const missing = await request<{ error: { code: string } }>(runs, 400, { body: extract });
  assert.equal(missing.error.code, 'LLM_NOT_CONFIGURED');
  assert.equal(fake.requests.length, 7);
  assert.equal(backup.requests.length, 0);

  const restricted = rawBefore
    .toString('utf8')
    .replace(
      /^---\r?\n/,
      `---\norigin:\n  kind: meeting\n  meeting_id: ${randomUUID()}\n  import_id: ${randomUUID()}\n  original_sha256: ${'a'.repeat(64)}\n  registered_confidentiality: Restricted\n  processing_policy: meeting_local_only\n`,
    );
  await writeFile(path.join(restored, 'knowledge', 'raw', 'notes', raw.id + '.md'), restricted);
  const list = await request<{ items: { id: string; status: string }[] }>(runs, 200);
  for (const id of [extracted.id, concept.id, invalid.id, failed.id]) {
    const record = list.items.find((item) => item.id === id);
    assert.equal(record?.status, 'unavailable');
    assert.equal(JSON.stringify(record).includes(raw.id), false);
    const reread = await request(runs + '/' + id, 200);
    assert.deepEqual(record, reread);
  }
  const restoredSession = await request<{ writeToken: string }>('/api/weekly-plans/session', 200);
  const forbidden = adoption(extracted);
  await request(forbidden.route, 409, {
    body: forbidden.body,
    headers: { 'X-FMCG-Weekly-Plan-Token': restoredSession.writeToken },
  });
  assert.deepEqual((await request<BlueprintDetail>(route, 200)).blueprint.personas, []);
  assert.equal(fake.requests.length, 7);
  assert.equal(backup.requests.length, 0);
});
