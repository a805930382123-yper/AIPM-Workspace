import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LlmAttemptLedger, resolveRouterConfig } from '../services/llm/provider-router.ts';
import { MeetingStore } from '../services/meeting/store.ts';
import { NewsService } from '../services/news/service.ts';
import { PlannerStore } from '../services/planner/store.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { PromptStore } from '../services/prompt/store.ts';
import { RawStore } from '../services/raw/store.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';
import { WikiStore } from '../services/wiki/store.ts';
import { WorkItemStore } from '../services/work-items/store.ts';
import { workspaceVisibility } from '../services/workspace/visibility.ts';
import { createSpaceContext } from '../services/workspaces/context.ts';
import { WorkspaceStore } from '../services/workspaces/store.ts';
import type { Ask, SpaceCommand, SpaceView } from '../services/workspaces/types.ts';

test('P2 rechecks actual persisted customer and transitive Raw lineage through real business stores', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-p2-lineage-'));
  const reply = { facts: [], summary: '合成答复摘要', inferences: [], questions: [], suggestion: '合成私有答复 968' };
  let calls = 0;
  let onReply: () => Promise<void> = async () => undefined;
  const server = createServer(async (req, res) => {
    for await (const chunk of req) assert.ok(chunk);
    calls++;
    await onReply();
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }] }));
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const raws = new RawStore(root);
  await raws.initialize();
  const wiki = new WikiStore(root, raws);
  const work = new WorkItemStore(root, raws);
  const blueprints = new ProductBlueprintStore(root, raws, wiki, work);
  const meetings = new MeetingStore(root);
  const visibility = workspaceVisibility({
    raws,
    wiki,
    work,
    blueprints,
    meetings,
    prompts: new PromptStore(root, wiki),
  });
  const weeklyPlans = new WeeklyPlanStore(root, blueprints, work, undefined, visibility);
  const context = createSpaceContext({
    visibility,
    weeklyPlans,
    planner: new PlannerStore(root, weeklyPlans),
    llmAttempts: new LlmAttemptLedger(root),
    news: new NewsService({
      root,
      clock: () => new Date('2026-12-26T10:00:00.000Z'),
      aiEnabled: false,
      readSources: async () => ({ items: [], sources: [] }),
      providerFactory: async () => undefined,
    }),
    loadRouting: async () =>
      resolveRouterConfig(
        {
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          model: 'local-lineage-test',
          apiKey: 'p2-lineage-fixture',
          source: 'env',
        },
        {},
        {},
      ),
  });
  const store = new WorkspaceStore(root, context);
  const target = { endpoint: 'primary', tier: 'heavy' } as const;
  const request = (text: string, refs: Ask['refs'] = []): Ask => ({
    target,
    mode: 'discuss',
    history: true,
    text,
    refs,
  });
  const command = (view: SpaceView, command: SpaceCommand) =>
    store.command(view.id, { revision: view.revision, operationId: randomUUID(), command });
  async function send(view: SpaceView, ask: Ask) {
    const input = { revision: view.revision, ask };
    const preview = await store.preview(view.id, input);
    return store.ask(
      view.id,
      { ...input, proof: preview.proof, operationId: randomUUID() },
      new AbortController().signal,
    );
  }
  async function protect(saved: SpaceView, ask: Ask) {
    const reopened = await new WorkspaceStore(root, context).get(saved.id);
    assert.equal(reopened.blocked, true);
    assert.deepEqual(reopened.messages, []);
    assert.equal(reopened.draft.body, '');
    assert.doesNotMatch(JSON.stringify(reopened), /合成私有答复/u);
    assert.equal((await store.list()).items.find((entry) => entry.id === saved.id)?.blocked, true);
    await assert.rejects(store.export(saved.id, { revision: saved.revision }), { status: 403 });
    await assert.rejects(store.preview(saved.id, { revision: saved.revision, ask }), { status: 403 });
  }

  const workItem = await work.create({ title: '渠道工作事项', feedback: '正文保持不变' });
  let owned = await work.update(workItem.id, { baseRevision: workItem.revision, customer: '客户甲' });
  const workRef = { kind: 'work', id: owned.id } as const;
  const byWork = await store.create({ operationId: randomUUID(), ref: workRef });
  const workReply = await send(byWork, request('核对货架', [workRef]));
  assert.doesNotMatch(JSON.stringify(workReply), /"lineage"|"dependencies"/u);
  const adoptedWork = await command(workReply, { type: 'adopt', messageId: workReply.messages.at(-1)!.id });
  owned = await work.update(owned.id, { baseRevision: owned.revision, followUpOn: '2027-01-04' });
  assert.equal((await store.get(byWork.id)).draft.body, reply.suggestion);
  await work.update(owned.id, { baseRevision: owned.revision, customer: '客户乙' });
  await protect(adoptedWork, { ...request('核对客户乙', [workRef]), mode: 'rewrite', selection: { start: 0, end: 4 } });
  await assert.rejects(command(adoptedWork, { type: 'adopt', messageId: workReply.messages.at(-1)!.id }), {
    status: 403,
  });

  const rawInput = { sourceType: 'report', sourceName: '合成文档', body: '核对货架陈列。' } as const;
  const first = await raws.create({ ...rawInput, tags: [], title: '第一份原文' });
  const second = await raws.create({ ...rawInput, tags: [], title: '第二份原文' });
  let page = await wiki.create({
    title: '相同外观的 Wiki',
    type: 'concept',
    category: 'company_business',
    sources: [first.id],
    tags: [],
    knowledge_status: 'source_supported',
    confidence: 'medium',
    source_level: 'B',
    review_status: 'unreviewed',
    aliases: [],
    body: '页面摘录保持不变。',
  });
  const wikiRef = { kind: 'wiki', id: page.id } as const;
  const byWiki = await store.create({ operationId: randomUUID(), ref: wikiRef });
  const pageReply = await send(byWiki, request('核对货架', [wikiRef]));
  const adoptedPage = await command(pageReply, { type: 'adopt', messageId: pageReply.messages.at(-1)!.id });
  page = await wiki.update(page.id, page.revision, { ...page, sources: [second.id] });
  await raws.delete(first.id);
  await protect(adoptedPage, { ...request('核对货架', [wikiRef]), mode: 'rewrite', selection: { start: 0, end: 4 } });

  const withoutSource = await store.create({ operationId: randomUUID(), idea: '单独的销量笔记' });
  const privateReply = await send(withoutSource, request('客户甲 毛利968'));
  const adoptedPrivate = await command(privateReply, { type: 'adopt', messageId: privateReply.messages.at(-1)!.id });
  const wrongCustomer = {
    ...request('客户乙 核对'),
    mode: 'rewrite' as const,
    selection: { start: 0, end: adoptedPrivate.draft.body.length },
  };
  await assert.rejects(store.preview(withoutSource.id, { revision: adoptedPrivate.revision, ask: wrongCustomer }), {
    status: 403,
    code: 'SPACE_SOURCE_CONFLICT',
    message: /新建工作空间/u,
  });
  await assert.rejects(command(adoptedPrivate, { type: 'attach', ref: workRef }), {
    status: 403,
    code: 'SPACE_SOURCE_CONFLICT',
  });
  assert.equal(calls, 3);

  const duringCall = await store.create({ operationId: randomUUID(), idea: '并发期间校验来源' });
  const linked = await command(duringCall, { type: 'attach', ref: wikiRef });
  const replacement = await raws.create({ ...rawInput, tags: [], title: '第三份原文' });
  onReply = async () => {
    await wiki.update(page.id, page.revision, { ...page, sources: [replacement.id] });
  };
  await assert.rejects(send(linked, request('复核改动', [wikiRef])), { code: 'SPACE_REPLY_SOURCE_CHANGED' });
  assert.equal(calls, 4);
  assert.equal((await store.get(linked.id)).messages.length, 1);
  assert.equal((await store.get(linked.id)).calls, 1);
});
