import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import express, { type ErrorRequestHandler } from 'express';
import { registerCollaborationRoutes } from '../server/collaboration-api.ts';
import { registerWeeklyPlanRoutes } from '../server/weekly-plans-api.ts';
import { registerWorkspaceRoutes } from '../server/workspaces-api.ts';
import { collaborationDirectory } from '../services/collaboration/record.ts';
import { CollaborationStore } from '../services/collaboration/store.ts';
import type { CollaborationInput, CollaborationPreview, CollaborationView } from '../services/collaboration/types.ts';
import type { FeishuCopy } from '../services/feishu-copy.ts';
import { LlmAttemptLedger } from '../services/llm/provider-router.ts';
import { RawStore } from '../services/raw/store.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { createSpaceContext } from '../services/workspaces/context.ts';
import type { SpaceModelDependencies } from '../services/workspaces/model.ts';
import { workspaceDirectory } from '../services/workspaces/record.ts';
import type { SpaceSourceDependencies } from '../services/workspaces/sources.ts';
import { WorkspaceStore } from '../services/workspaces/store.ts';
import type { SpaceCommand, SpaceView } from '../services/workspaces/types.ts';

const token = 'x-fmcg-weekly-plan-token';
const sourceTitle = '虚构访谈标题标记';
const sourceBody = '虚构访谈原文标记';
const initialIdea = '从讨论生成的标题标记';
const history = '讨论历史只存原地';
const privateMarkers = new RegExp([sourceTitle, sourceBody, initialIdea, history].join('|'), 'u');

async function responseJson<T>(response: Response): Promise<T> {
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const value: unknown = await response.json();
  assert.equal(response.status, 200, JSON.stringify(value));
  return value as T;
}

async function rejected(response: Response, status: number) {
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.status, status);
  assert.doesNotMatch(await response.text(), privateMarkers);
}

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'aipm-p9b-service-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const rawStore = new RawStore(root);
  await rawStore.initialize();
  const raw = await rawStore.create({
    title: sourceTitle,
    body: sourceBody,
    sourceType: 'report',
    sourceName: '合成测试',
    tags: [],
  });
  const ref = { kind: 'raw', id: raw.id } as const;
  let restricted = false;
  const unused = async () => assert.fail('P9b requests stay on the synthetic local paths');
  const deps = {
    visibility: {
      async raw(rawId: string) {
        if (restricted) return { status: 'restricted' };
        const value = await rawStore.get(rawId);
        return value ? { status: 'visible', value } : { status: 'missing' };
      },
      wiki: unused,
      work: unused,
      blueprint: unused,
      meeting: unused,
    },
    planner: { getLocal: unused },
    weeklyPlans: { readSnapshot: unused },
    news: { edition: unused },
    loadRouting: unused,
    llmAttempts: new LlmAttemptLedger(root),
  } satisfies SpaceSourceDependencies & SpaceModelDependencies;
  const spaces = new WorkspaceStore(root, createSpaceContext(deps));
  const collaboration = new CollaborationStore(root, spaces, { ...deps, simulate: unused });
  const app = express();
  const weeklyPlans = new WeeklyPlanStore(root, { list: unused, get: unused }, { list: unused });
  const canWrite = registerWeeklyPlanRoutes(app, weeklyPlans);
  registerWorkspaceRoutes(app, spaces, canWrite);
  registerCollaborationRoutes(app, collaboration, canWrite);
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
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  const { writeToken } = await responseJson<{ writeToken: string }>(
    await fetch(`${origin}/api/weekly-plans/session`, { headers: { origin } }),
  );
  const post = (route: string, value: unknown, headers: Record<string, string> = {}) =>
    fetch(origin + '/api' + route, {
      method: 'POST',
      headers: { origin, [token]: writeToken, 'content-type': 'application/json', ...headers },
      body: typeof value === 'string' ? value : JSON.stringify(value),
    });
  const create = async (input: { ref: typeof ref } | { idea: string } = { ref }) =>
    responseJson<SpaceView>(await post('/workspaces', { ...input, operationId: randomUUID() }));
  const command = async (space: SpaceView, value: SpaceCommand) =>
    responseJson<SpaceView>(
      await post(`/workspaces/${space.id}/commands`, {
        revision: space.revision,
        operationId: randomUUID(),
        command: value,
      }),
    );
  return {
    root,
    ref,
    post,
    create,
    command,
    collaboration,
    restrict(value = true) {
      restricted = value;
    },
    updateSource: () =>
      rawStore.updateBody(
        raw.id,
        { body: '虚构的来源已更新。', expectedBodySha256: raw.bodySha256, expectedBodyRevision: raw.bodyRevision ?? 0 },
        async () => undefined,
      ),
  };
}

test('P9b workspace HTTP copies only the current saved draft after checking its space and sources', async (t) => {
  const f = await fixture(t);
  let space = await f.create();
  assert.equal(space.title, sourceTitle);
  const route = `/workspaces/${space.id}/feishu-copy`;
  await rejected(await f.post(route, { revision: space.revision }), 400);
  space = await f.command(space, { type: 'note', text: history });
  space = await f.command(space, {
    type: 'save',
    draft: { body: '## 虚构访谈计划\n\n在两家门店记录**补货时点**。', questions: '谁核对计算口径？', cursor: 1 },
  });
  const unnamed = await responseJson<FeishuCopy>(await f.post(route, { revision: space.revision }));
  assert.match(unnamed.html, /<strong>补货时点<\/strong>/u);
  assert.match(unnamed.text, /虚构访谈计划[\s\S]*补货时点[\s\S]*谁核对计算口径/u);
  assert.doesNotMatch(unnamed.html + unnamed.text, privateMarkers);

  const oldDraft = space.revision;
  space = await f.command(space, {
    type: 'save',
    draft: { body: '## 更新后的虚构访谈计划\n\n记录两家门店的冷藏库存。', questions: '谁回访店员？', cursor: 0 },
  });
  await rejected(await f.post(route, { revision: oldDraft }), 409);
  const oldTitle = space.revision;
  space = await f.command(space, { type: 'rename', title: '本人保存的标题' });
  await rejected(await f.post(route, { revision: oldTitle }), 409);
  await rejected(await f.post(route, { revision: space.draft.revision }), 409);
  const other = await f.create({ idea: `   ${initialIdea}   ` });
  assert.equal(other.title, initialIdea);
  await rejected(await f.post(`/workspaces/${other.id}/feishu-copy`, { revision: space.revision }), 409);
  const saved = await f.command(other, {
    type: 'save',
    draft: { body: '', questions: '虚构的问题可以单独复制。', cursor: 0 },
  });
  const questionsOnly = await responseJson<FeishuCopy>(
    await f.post(`/workspaces/${saved.id}/feishu-copy`, { revision: saved.revision }),
  );
  assert.match(questionsOnly.text, /虚构的问题可以单独复制/u);
  assert.doesNotMatch(questionsOnly.html + questionsOnly.text, privateMarkers);

  const file = path.join(f.root, workspaceDirectory, `${space.id}.json`);
  const before = await readFile(file);
  const output = await responseJson<FeishuCopy>(await f.post(route, { revision: space.revision }));
  assert.match(output.html, /本人保存的标题/u);
  assert.match(output.text, /本人保存的标题[\s\S]*记录两家门店的冷藏库存[\s\S]*谁回访店员/u);
  assert.doesNotMatch(output.html + output.text, /补货时点|谁核对计算口径/u);
  assert.doesNotMatch(output.html + output.text, privateMarkers);
  f.restrict();
  await rejected(await f.post(route, { revision: space.revision }), 403);
  assert.deepEqual(await readFile(file), before);
});

test('P9b copy routes enforce local origin, an instance token and an exact JSON request', async (t) => {
  const f = await fixture(t);
  const space = await f.create();
  const request = { revision: space.revision };
  const routes = [
    [`/workspaces/${space.id}/feishu-copy`, request],
    [`/collaboration/${space.id}/feishu-copy`, { ...request, runId: randomUUID(), kind: 'brief' }],
  ] as const;
  for (const [route, body] of routes) {
    await rejected(await f.post(route, body, { origin: 'https://foreign.invalid' }), 403);
    await rejected(await f.post(route, body, { 'sec-fetch-site': 'cross-site' }), 403);
    await rejected(await f.post(route, body, { [token]: '' }), 403);
    await rejected(await f.post(route, body, { [token]: 'other-instance' }), 403);
    await rejected(await f.post(route, body, { 'content-type': 'text/plain' }), 415);
    await rejected(await f.post(route, '{'), 400);
    await rejected(await f.post(route, []), 400);
    await rejected(await f.post(route, { ...body, revision: 'incomplete' }), 400);
    await rejected(await f.post(`${route}?text=outside`, body), 400);
    await rejected(await f.post(route, { ...body, html: '<b>outside</b>' }), 400);
    await rejected(await f.post(route, { ...body, markdown: 'outside' }), 400);
  }
});

test('P9b collaboration HTTP releases one authorized saved result and rejects old or other selections', async (t) => {
  const f = await fixture(t);
  const space = await f.create();
  const other = await f.create({ idea: '其他工作空间' });
  const prefix = `/collaboration/${space.id}`;
  const route = prefix + '/feishu-copy';
  const text = '让试点人员填写渠道返点申请，便于内部核验。原问唯一标记。';
  const input: CollaborationInput = {
    text,
    useDraft: false,
    useQuestions: false,
    useLastNote: false,
    kinds: ['brief', 'checklist', 'demo'],
    perspectives: ['product'],
    refs: [f.ref],
    target: { method: 'local' },
  };
  const request = { spaceRevision: space.revision, input };
  const preview = await responseJson<CollaborationPreview>(await f.post(prefix + '/preview', request));
  assert.equal(preview.estimatedCalls, 0);
  const runId = randomUUID();
  await responseJson<CollaborationView>(
    await f.post(prefix + '/execute', { ...request, operationId: runId, proof: preview.proof }),
  );
  const deadline = Date.now() + 5000;
  let run = (await f.collaboration.get(space.id)).runs.find(({ id }) => id === runId);
  while (!run?.items.every(({ result }) => result) && Date.now() < deadline) {
    await setTimeout(20);
    run = (await f.collaboration.get(space.id)).runs.find(({ id }) => id === runId);
  }
  const [brief, checklist, demo] = run?.items ?? [];
  assert.ok(brief?.result && checklist?.result && demo?.result);
  const briefSelection = { runId, kind: brief.kind, revision: brief.result.revision };
  const checklistSelection = { runId, kind: checklist.kind, revision: checklist.result.revision };
  const file = path.join(f.root, collaborationDirectory, `${space.id}.json`);
  const before = await readFile(file);
  assert.match(brief.result.markdown, /原问唯一标记/u);
  assert.match(checklist.result.markdown, /虚构访谈原文标记/u);
  const briefCopy = await responseJson<FeishuCopy>(await f.post(route, briefSelection));
  const checklistCopy = await responseJson<FeishuCopy>(await f.post(route, checklistSelection));
  assert.match(briefCopy.text, /老板汇报[\s\S]*请决策/u);
  assert.doesNotMatch(briefCopy.text, /核对表|Demo 故事线/u);
  assert.match(checklistCopy.html, /<table[>\s]/u);
  assert.match(checklistCopy.text, /技术核对清单[\s\S]*联调与回退/u);
  assert.doesNotMatch(checklistCopy.text, /一句话建议|Demo 故事线/u);
  const copies = [briefCopy.html, briefCopy.text, checklistCopy.html, checklistCopy.text].join('\n');
  assert.doesNotMatch(copies, privateMarkers);
  assert.doesNotMatch(copies, /原问唯一标记|填写渠道返点申请|输入与可核查依据|来源定位/u);
  await rejected(await f.post(route, { runId, kind: demo.kind, revision: demo.result.revision }), 400);
  await rejected(await f.post(route, { ...briefSelection, kind: checklist.kind }), 409);
  await rejected(await f.post(route, { ...briefSelection, runId: randomUUID() }), 404);
  await rejected(await f.post(`/collaboration/${other.id}/feishu-copy`, briefSelection), 404);
  assert.deepEqual(await readFile(file), before);

  const edited = await responseJson<CollaborationView>(
    await f.post(prefix + '/edit', {
      ...briefSelection,
      markdown: '## 请决策\n\n确认两位访谈对象，收益仍待验证。',
      operationId: randomUUID(),
    }),
  );
  const result = edited.runs.find(({ id }) => id === runId)?.items.find(({ kind }) => kind === brief.kind)?.result;
  assert.ok(result);
  const active = { ...briefSelection, revision: result.revision };
  await rejected(await f.post(route, briefSelection), 409);
  const editedCopy = await responseJson<FeishuCopy>(await f.post(route, active));
  assert.match(editedCopy.text, /确认两位访谈对象，收益仍待验证/u);
  assert.deepEqual(await responseJson<FeishuCopy>(await f.post(route, checklistSelection)), checklistCopy);

  const afterEdit = await readFile(file);
  const bundle = f.collaboration.bundle.bind(f.collaboration);
  const recheck = t.mock.method(f.collaboration, 'bundle', async (...args: Parameters<typeof bundle>) => {
    const current = await bundle(...args);
    f.restrict();
    return current;
  });
  const blocked = await f.post(route, active);
  assert.equal(recheck.mock.callCount(), 2);
  await rejected(blocked, 403);
  recheck.mock.restore();
  f.restrict(false);
  assert.deepEqual(await responseJson<FeishuCopy>(await f.post(route, active)), editedCopy);
  await f.updateSource();
  await rejected(await f.post(route, active), 403);
  assert.deepEqual(await readFile(file), afterEdit);
  assert.equal(await f.collaboration.modelCalls(space.id), 0);
});
