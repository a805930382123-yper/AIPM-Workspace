import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test, { type TestContext } from 'node:test';
import express from 'express';
import { registerKnowledgeRoutes } from '../server/knowledge-api.ts';
import { KnowledgeAnswerService, type KnowledgeAskInput } from '../services/llm/knowledge-answers.ts';
import { searchPublicWeb, type ExternalCitation, type WebSearchOptions } from '../services/llm/web-search.ts';
import { writeJsonAtomic } from '../services/storage/files.ts';
import { questionHash } from '../services/wiki/question-input.ts';
import { lwFixture } from './lw01-fixture.ts';

const aText = '客户A订货：金雀起订金额为 1800 元。';
const bText = '客户 B 返利：青铜鹭专属结算标记，返利 69 万。';
const secret = 'wk05-private-fixture-012345';
type Payload = {
  question: string;
  wiki: Array<{ id: string; body?: string; chunks?: Array<{ rawText: string }> }>;
  rawFragments: Array<{ rawId: string; quote: string }>;
  externalCitations?: ExternalCitation[];
  history?: Array<{ turnId: string; question: string }>;
};
function answerPayload(payload: Payload) {
  const citations = [
    ...payload.rawFragments.flatMap(({ rawId, quote }, index) =>
      quote ? [{ id: 'raw-' + index, recordId: rawId, quote, kind: 'raw' }] : [],
    ),
    ...payload.wiki.flatMap(({ id, body, chunks }, index) => {
      const quote = (body ?? chunks?.[0]?.rawText)?.split('\n').find((line) => line.trim() && !line.startsWith('#'));
      return quote ? [{ id: 'wiki-' + index, recordId: id, quote, kind: 'wiki' }] : [];
    }),
  ];
  const sections = citations.length
    ? [{ kind: 'fact', text: citations[0].quote, citationIds: [citations[0].id] }]
    : [{ kind: 'model_supplement', text: '通用建议是按周复核。', citationIds: [] }];
  const external = payload.externalCitations?.[0];
  const extra = external
    ? [{ kind: 'model_supplement', text: external.snippet, citationIds: [], externalCitationIds: [external.id] }]
    : [];
  return { version: 1, sections: [...sections, ...extra], citations, needsRaw: [] };
}
async function fixture(t: TestContext, webSearch: WebSearchOptions = { endpoint: '' }) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-wk05-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const f = await lwFixture(root);
  const requests: Payload[] = [];
  let respond: (payload: Payload) => unknown = answerPayload;
  f.provider.complete = async (request) => {
    const payload = JSON.parse(request.user) as Payload;
    requests.push(payload);
    const text = JSON.stringify(respond(payload));
    return { text, bytes: Buffer.byteLength(text), finishReason: 'stop' };
  };
  const provider = { ...f.provider, secrets: [secret] };
  const deps = { root, raws: f.rawStore, wiki: f.wiki, drafts: f.drafts, provider: () => provider, webSearch };
  const service = new KnowledgeAnswerService(deps);
  await service.initialize();
  const raw = (title: string, body: string, tags: string[] = []) =>
    f.rawStore.create({ title, body, tags, sourceType: 'report', sourceName: 'WK05 fixture' });
  const wiki = (title: string, body: string, sources: string[] = [], aliases: string[] = []) =>
    f.wiki.create({
      title,
      body,
      sources,
      aliases,
      type: 'concept',
      category: 'customer',
      tags: [],
      knowledge_status: 'ai_organized',
      confidence: 'low',
      source_level: 'D',
      review_status: 'unreviewed',
    });
  return {
    ...f,
    deps,
    service,
    requests,
    raw,
    page: wiki,
    respond: (next: typeof respond) => {
      respond = next;
    },
  };
}
async function httpFixture(t: TestContext, deps: Awaited<ReturnType<typeof fixture>>['deps']) {
  const app = express();
  app.use(express.json());
  registerKnowledgeRoutes(app, deps);
  app.use(
    (
      error: { status?: number; code?: string; message?: string },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      res.status(error.status ?? 500).json({ error: { code: error.code, message: error.message } });
    },
  );
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert(address && typeof address !== 'string');
  return async (suffix: string, method = 'GET', input?: unknown, accept?: string) => {
    const response = await fetch('http://127.0.0.1:' + address.port + '/api/knowledge/' + suffix, {
      method,
      headers: { 'Content-Type': 'application/json', ...(accept ? { Accept: accept } : {}) },
      ...(input !== undefined ? { body: JSON.stringify(input) } : {}),
    });
    const body =
      accept === 'application/x-ndjson'
        ? (await response.text())
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line))
        : await response.json();
    return { status: response.status, body };
  };
}
const ask = (service: KnowledgeAnswerService, question: string, extra: Partial<KnowledgeAskInput> = {}) =>
  service.ask({ requestId: randomUUID(), question, ...extra });

test('WK05-A01/A02/A03 HTTP conversation CRUD, concurrent replay, continuity, restart and NDJSON', async (t) => {
  const f = await fixture(t);
  await f.page('经销商订货', '经销商订货依次登记、复核。');
  const http = await httpFixture(t, f.deps);
  assert.deepEqual((await http('conversations')).body, { items: [] });
  const created = await http('conversations', 'POST', {});
  assert.equal(created.status, 201);
  const { conversationId } = created.body;
  assert.equal(created.body.currentMode, 'kb_first');
  assert.deepEqual(created.body.currentScope, { preset: 'all' });
  const other = (await http('conversations', 'POST', { title: '第二对话' })).body.conversationId;
  const first = { requestId: randomUUID(), question: '经销商订货', conversationId };
  const firstResults = await Promise.all([http('answers', 'POST', first), http('answers', 'POST', first)]);
  assert.equal(firstResults[0].body.id, firstResults[1].body.id);
  assert.equal(f.requests.length, 1);
  const second = await http('answers', 'POST', { ...first, requestId: randomUUID(), question: '订货怎么复核？' });
  assert.deepEqual(second.body.historyContextSummary.includedTurnIds, [first.requestId]);
  const third = await http(
    'answers',
    'POST',
    { ...first, requestId: randomUUID(), question: '有哪些机会？' },
    'application/x-ndjson',
  );
  assert.equal(third.body[0].type, 'start');
  assert.equal(third.body.at(-1).type, 'done');
  assert.equal(third.body.at(-1).answer.historyContextSummary.includedTurnIds.length, 2);
  assert.equal(f.requests[2].history?.length, 2);
  const restarted = await httpFixture(t, f.deps);
  const restored = await restarted('conversations/' + conversationId);
  assert.equal(restored.body.conversation.turns.length, 3);
  assert.equal(Object.keys(restored.body.answers).length, 3);
  assert.equal(f.requests.length, 3);
  const mismatch = await restarted('answers', 'POST', { ...first, conversationId: other });
  assert.equal(mismatch.body.error.code, 'ANSWER_KEY_MISMATCH');
  const patched = await restarted('conversations/' + other, 'PATCH', { title: '重命名', currentMode: 'strict_kb' });
  assert.equal(patched.body.currentMode, 'strict_kb');
  assert.equal(patched.body.turnCount, 0);
  assert.equal((await restarted('conversations')).body.items[0].conversationId, other);
  assert.equal((await restarted('conversations/' + other, 'DELETE')).body.deleted, true);
  assert.equal((await restarted('conversations/' + other)).status, 404);
  assert.equal((await restarted('answers', 'POST', { ...first, mode: 'bogus' })).status, 400);
  assert.equal((await restarted('answers', 'POST', { ...first, scope: { rawIds: 'all' } })).status, 400);
});

test('failed conversation tail retries explicitly with its original evidence scope and prior-turn context', async (t) => {
  const f = await fixture(t);
  const raw = await f.raw('客户A金雀订货', aText);
  await f.raw('客户B青铜鹭返利', bText);
  const http = await httpFixture(t, f.deps);
  const mode = 'strict_kb';
  const scope = { preset: 'custom', rawIds: [raw.id] };
  const { conversationId } = (await http('conversations', 'POST', { currentMode: mode, currentScope: scope })).body;
  const prior = await http('answers', 'POST', { requestId: randomUUID(), question: '金雀订货', conversationId });
  assert.equal(prior.body.status, 'completed');
  const input = { requestId: randomUUID(), question: '金雀订货起订金额？', conversationId, mode, scope };
  const retry = { ...input, retry: true };
  f.respond(() => {
    throw new Error('fixture model interruption');
  });
  const failed = await http('answers', 'POST', input);
  assert.equal(failed.body.status, 'failed');
  assert.equal(failed.body.attempts, 1);
  assert.equal((await http('answers', 'POST', input)).body.status, 'failed');
  assert.equal((await http('conversations/' + conversationId)).body.conversation.turns.length, 2);
  assert.equal(f.requests.length, 2);

  f.respond(answerPayload);
  for (const change of [
    { question: '另一问题' },
    { mode: 'kb_first' },
    { scope: { preset: 'all' } },
    { conversationId: (await http('conversations', 'POST', {})).body.conversationId },
  ]) {
    assert.equal((await http('answers', 'POST', { ...retry, ...change })).body.error.code, 'ANSWER_KEY_MISMATCH');
  }
  await http('conversations/' + conversationId, 'PATCH', { currentScope: { preset: 'all' } });
  assert.equal((await http('answers', 'POST', retry)).body.error.code, 'ANSWER_RETRY_CONTEXT_CHANGED');
  assert.equal(f.requests.length, 2);
  await http('conversations/' + conversationId, 'PATCH', { currentScope: scope });
  const [streamed, json] = await Promise.all([
    http('answers', 'POST', retry, 'application/x-ndjson'),
    http('answers', 'POST', retry),
  ]);
  assert.equal(streamed.body[0].type, 'start');
  const done = streamed.body.at(-1);
  assert.equal(done.type, 'done');
  assert.deepEqual(
    [done.answer, json.body].map(({ id, status, attempts }) => [id, status, attempts]),
    [
      [input.requestId, 'completed', 2],
      [input.requestId, 'completed', 2],
    ],
  );
  assert.equal(f.requests.length, 3);
  assert.deepEqual(
    f.requests[2].history?.map(({ turnId }) => turnId),
    [prior.body.id],
  );
  assert.doesNotMatch(JSON.stringify(f.requests[2]), /青铜鹭|69 万/);
  const restored = (await http('conversations/' + conversationId)).body;
  assert.deepEqual(
    restored.conversation.turns.map(({ answerId, status }: { answerId: string; status: string }) => [answerId, status]),
    [
      [prior.body.id, 'completed'],
      [input.requestId, 'completed'],
    ],
  );
  assert.equal(restored.answers[input.requestId].error, undefined);
});

test('conversation retry cannot repeat a consumed retry, run a past failure, or bypass source authorization', async (t) => {
  const f = await fixture(t);
  const raw = await f.raw('客户A金雀订货', aText);
  const http = await httpFixture(t, f.deps);
  const { conversationId } = (await http('conversations', 'POST', {})).body;
  const input = { requestId: randomUUID(), question: '金雀订货', conversationId };
  f.respond(() => {
    throw new Error('fixture model interruption');
  });
  assert.equal((await http('answers', 'POST', input)).body.status, 'failed');
  const duplicate = { ...input, retry: true };
  const retried = await Promise.all([http('answers', 'POST', duplicate), http('answers', 'POST', duplicate)]);
  assert.deepEqual(
    retried.map(({ body }) => [body.status, body.attempts, body.retryUsed]),
    [
      ['failed', 2, true],
      ['failed', 2, true],
    ],
  );
  assert.equal(f.requests.length, 2);
  const restarted = await httpFixture(t, f.deps);
  assert.equal((await restarted('answers', 'POST', duplicate)).body.attempts, 2);
  assert.equal(f.requests.length, 2);

  const older = { ...input, requestId: randomUUID() };
  const latest = { ...input, requestId: randomUUID() };
  assert.equal((await http('answers', 'POST', older)).body.status, 'failed');
  assert.equal((await http('answers', 'POST', latest)).body.status, 'failed');
  assert.equal(
    (await http('answers', 'POST', { ...older, retry: true })).body.error.code,
    'ANSWER_RETRY_CONTEXT_CHANGED',
  );
  assert.equal((await http('answers', 'POST', { ...latest, requestId: randomUUID(), retry: true })).status, 404);
  assert.equal(f.requests.length, 4);

  const rawFile = path.join(f.root, 'knowledge', 'raw', 'reports', raw.id + '.md');
  await writeFile(rawFile, (await readFile(rawFile, 'utf8')).replace(/^---\r?\n/u, '---\norigin: malformed\n'));
  const denied = await http('answers', 'POST', { ...latest, retry: true });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.code, 'MEETING_SOURCE_RESTRICTED');
  assert.equal(f.requests.length, 4);
  const restored = (await http('conversations/' + conversationId)).body;
  assert.equal(restored.unavailableTurns[latest.requestId], 'MEETING_SOURCE_RESTRICTED');
  assert.equal(restored.answers[latest.requestId], undefined);
});

test('WK05-A04/A05 strict and implicit legacy zero hit are insufficient, explicit KB-first labels supplement', async (t) => {
  const f = await fixture(t);
  const question = '火星采矿许可';
  assert.equal((await f.service.ask({ requestId: randomUUID(), question })).status, 'insufficient');
  const strict = await ask(f.service, question, { mode: 'strict_kb' });
  assert.equal(strict.status, 'insufficient');
  assert.equal(strict.kbZeroHit, true);
  assert.equal(f.requests.length, 0);
  const result = await ask(f.service, question, { mode: 'kb_first' });
  assert.equal(result.kbZeroHit, true);
  assert.deepEqual(
    result.sections.map(({ kind }) => kind),
    ['insufficient', 'model_supplement'],
  );
  assert.deepEqual(result.citations, []);
  f.respond(() => ({
    version: 1,
    sections: [{ kind: 'fact', text: '捏造内部事实', citationIds: [] }],
    citations: [],
    needsRaw: [],
  }));
  const invented = await ask(f.service, question, { mode: 'kb_first' });
  assert.equal(invented.status, 'insufficient');
  assert.doesNotMatch(JSON.stringify(invented.sections), /捏造/);
});

test('WK05-A06/A07 narrow after four turns, block mixed-source Wiki and zero-citation cross-customer history', async (t) => {
  const f = await fixture(t);
  const a = await f.raw('客户A金雀订货', aText);
  const b = await f.raw('客户B青铜鹭返利', bText);
  await f.page('客户A金雀订货', aText, [a.id]);
  await f.page('客户B青铜鹭返利', bText, [b.id]);
  const mixed = await f.page('客户A金雀订货对比', aText + '\n' + bText, [a.id, b.id]);
  await f.page('DMS覆盖', 'DMS覆盖先从门店资料核对。');
  const { conversationId } = await f.service.conversations.create({});
  const first = await ask(f.service, '客户A金雀订货', { conversationId });
  const second = await ask(f.service, 'DMS覆盖', { conversationId });
  assert.ok(second.historyContextSummary?.includedTurnIds.includes(first.id));
  const third = await ask(f.service, '客户 B 青铜鹭返利', { conversationId });
  assert.match(JSON.stringify(f.requests.at(-1)), /青铜鹭/);
  const fourth = await ask(f.service, '哪些适合AI？', { conversationId });
  assert.ok(fourth.historyContextSummary?.includedTurnIds.includes(third.id));
  const result = await ask(f.service, '客户 A 金雀订货，哪些适合AI？', {
    conversationId,
    scope: { entityRefs: ['客户 A'] },
  });
  assert.ok(['completed', 'partial'].includes(result.status), JSON.stringify(result.error));
  for (const turn of [second, third, fourth])
    assert.ok(result.historyContextSummary?.filteredTurnIds.includes(turn.id));
  assert.ok(result.historyContextSummary?.filterReasons[third.id]);
  const sent = JSON.stringify(f.requests.at(-1));
  assert.match(sent, /金雀/);
  assert.doesNotMatch(
    sent + JSON.stringify(result.sections) + JSON.stringify(result.citations),
    /青铜鹭|客户\s*[BZ]/iu,
  );
  assert.ok(!result.candidateWikiIds.includes(mixed.id));
  assert.ok(result.citations.every(({ rawIds }) => rawIds.every((id) => id === a.id)));
  const blocked = await ask(f.service, '客户 B 怎样结算？', { conversationId });
  assert.equal(blocked.status, 'insufficient');
  assert.equal(blocked.attempts, 0);
  const isolated = await f.service.conversations.create({});
  const noCitation = await ask(f.service, '客户Z火星采矿许可', { conversationId: isolated.conversationId });
  assert.equal(noCitation.citations.length, 0);
  const narrowed = await ask(f.service, '客户A金雀订货', {
    conversationId: isolated.conversationId,
    scope: { entityRefs: ['客户A'] },
  });
  assert.equal(narrowed.historyContextSummary?.filterReasons[noCitation.id], 'excluded_entity');
});

test('WK05-A08 raw/wiki intersection, ambiguous Raw and meeting denial, restore revocation', async (t) => {
  const f = await fixture(t);
  const a = await f.raw('客户A金雀订货', aText, ['customer']);
  const a2 = await f.raw('客户A独立补货', '客户A独立补货金额 99 元。', ['customer']);
  const confusing = await f.raw('客户AB完整订货', '客户AB完整订货金额 99 万。', ['customer']);
  const mixedRaw = await f.raw('客户A讨论订货', aText + bText, ['customer']);
  await writeJsonAtomic(path.join(f.root, 'state', 'knowledge-scope', a.id + '.json'), {
    scopeType: 'customer_project',
    confirmed: true,
    entityRef: '客户A',
  });
  const single = await f.page('金雀订货', aText, [a.id]);
  const many = await f.page('金雀订货比较', aText + '\n补货金额 99 元。', [a.id, a2.id]);
  const meetingId = randomUUID();
  await f.rawStore.createMeetingRegistration({
    id: meetingId,
    title: '受限订货磋商',
    body: '会议红线特有内容。',
    sourceName: 'meeting',
    tags: [],
    importedAt: new Date().toISOString(),
    origin: {
      kind: 'meeting',
      meeting_id: randomUUID(),
      import_id: randomUUID(),
      original_sha256: questionHash('meeting'),
      registered_confidentiality: 'Restricted',
      processing_policy: 'meeting_local_only',
    },
  });
  for (const mode of ['strict_kb', 'kb_first', 'enhanced_research'] as const) {
    const blocked = await ask(f.service, '会议红线特有内容', { mode, scope: { rawIds: [meetingId] } });
    assert.equal(blocked.status, 'insufficient');
    if (mode === 'enhanced_research') assert.equal(blocked.externalSearchTrace?.status, 'skipped');
  }
  assert.equal(f.requests.length, 0);
  const { conversationId } = await f.service.conversations.create({});
  const narrowed = await ask(f.service, '金雀订货', {
    conversationId,
    scope: {
      rawIds: [a.id],
      wikiIds: [single.id, many.id],
      entityRefs: ['客户A'],
      scopeTypes: ['customer_project'],
      categories: ['customer'],
    },
  });
  assert.equal(narrowed.status, 'completed', JSON.stringify(narrowed.error));
  assert.deepEqual(
    narrowed.rawSnapshots.map(({ id }) => id),
    [a.id],
  );
  assert.ok(!narrowed.candidateWikiIds.includes(many.id));
  const wikiOnly = await ask(f.service, '金雀订货', { mode: 'strict_kb', scope: { wikiIds: [single.id] } });
  assert.deepEqual(
    wikiOnly.citations.map(({ recordId }) => recordId),
    [single.id],
  );
  assert.equal(wikiOnly.readRaw.length, 0);
  const suspects = await ask(f.service, '订货金额', {
    mode: 'strict_kb',
    scope: { rawIds: [confusing.id, mixedRaw.id], entityRefs: ['客户A'] },
  });
  assert.equal(suspects.kbZeroHit, true);
  const rawFile = path.join(f.root, 'knowledge', 'raw', 'reports', a.id + '.md');
  const data = await readFile(rawFile, 'utf8');
  await writeFile(rawFile, data.replace(/^---\r?\n/u, '---\norigin: malformed\n'));
  const count = f.requests.length;
  const restored = await f.service.conversationDetail(conversationId);
  assert.equal(restored.unavailableTurns[narrowed.id], 'MEETING_SOURCE_RESTRICTED');
  assert.deepEqual(restored.answers, {});
  assert.doesNotMatch(JSON.stringify(restored), /1800|金雀/);
  assert.equal(f.requests.length, count);
  await assert.rejects(f.service.saveKnowledge(narrowed.id, { resultRevision: narrowed.revision }, false), {
    code: 'MEETING_SOURCE_RESTRICTED',
  });
});

test('WK05-A08 notes only contribute search terms for exact verified Raw quotes', async (t) => {
  const f = await fixture(t);
  const body = '按门店逐项确认。';
  const raw = await f.raw('快消渠道口径', body);
  const noteFile = path.join(f.root, 'state', 'raw-notes', raw.id + '.json');
  const note = {
    contractVersion: 1,
    rawId: raw.id,
    bodySha256: raw.bodySha256,
    bodyRevision: 0,
    strategy: 'light',
    updatedAt: new Date().toISOString(),
    stale: false,
    parts: [
      {
        segment: { segmentIndex: 0, globalStart: 0, globalEnd: body.length, fingerprint: questionHash(body) },
        status: 'completed',
        content: {
          facts: [{ id: 'first', text: '晶橙转化', source: 'raw', start: 0, end: body.length, quote: body }],
          organizedSections: [],
          inferences: [],
          openQuestions: [],
          candidates: [],
        },
      },
    ],
  };
  const settings = { mode: 'strict_kb' as const, scope: { rawIds: [raw.id] } };
  await writeJsonAtomic(noteFile, note);
  const matched = await ask(f.service, '晶橙转化', settings);
  assert.equal(matched.citations[0]?.quote, body);
  assert.equal(matched.citations[0]?.recordId, raw.id);
  await writeJsonAtomic(noteFile, { ...note, stale: true });
  assert.equal((await ask(f.service, '晶橙转化', settings)).status, 'insufficient');
});

const json = (value: unknown) => ({
  status: 200,
  headers: { 'content-type': 'application/json' },
  body: Readable.from([JSON.stringify(value)]),
});
const textPage = (value: string) => ({
  status: 200,
  headers: { 'content-type': 'text/plain' },
  body: Readable.from([value]),
});
test('WK05-A09 real loopback HTTP search and page read with explicit DI opt-in, public query projection', async (t) => {
  let search = '';
  const server = createServer((req, res) => {
    const origin = 'http://' + req.headers.host;
    const url = new URL(req.url!, origin);
    if (url.pathname === '/search') {
      search = url.searchParams.get('q') ?? '';
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ results: [{ url: origin + '/page', snippet: 'fake search snippet' }] }));
    } else {
      res.setHeader('content-type', 'text/html');
      res.end('<title>公开报告</title><p>每周盘点库存，有助于跟踪波动。</p><script>bad()</script>');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert(address && typeof address !== 'string');
  const endpoint = 'http://127.0.0.1:' + address.port + '/search';
  const rejected = await searchPublicWeb('库存', [], [], { endpoint });
  assert.equal(rejected.trace.sources[0].error, 'URL_FETCH_BLOCKED');
  const f = await fixture(t, { endpoint, allowLoopbackForTest: true });
  const privateId = randomUUID();
  const result = await ask(f.service, '库存最佳实践 客户 A ' + privateId + ' C:\\私密\\文件.txt “长内部库存引用”', {
    mode: 'enhanced_research',
  });
  assert.equal(search, '库存 最佳实践');
  assert.equal(result.externalSearchTrace?.status, 'completed');
  assert.equal(result.externalCitations?.[0].title, '公开报告');
  assert.equal(result.externalCitations?.[0].snippet, '每周盘点库存，有助于跟踪波动。');
  assert.equal(result.externalSearchTrace?.sources[0].fetchedAt, result.externalCitations?.[0].retrievedAt);
  assert.doesNotMatch(JSON.stringify(result.externalSearchTrace), /私密|长内部|fake search snippet/);
  assert.equal(result.sections.at(-1)?.externalCitationIds?.[0], result.externalCitations?.[0].id);
  const input = { resultRevision: result.revision, title: '外部库存学习笔记' };
  const preview = await f.service.saveKnowledge(result.id, input, false);
  assert.ok('sources' in preview && preview.sources.length === 0 && preview.internalFacts.length === 0);
  const saved = await f.service.saveKnowledge(result.id, input, true);
  assert.ok('wikiId' in saved && saved.wikiId);
  const page = await f.wiki.get(saved.wikiId);
  assert.match(page!.body, /模型补充与外部参考（非内部来源）/u);
  assert.match(page!.body, /\/page>/u);
  assert.deepEqual(page!.answerDerivations?.[0].rawIds, []);
  const direct = await searchPublicWeb('DMS ' + secret + ' 内部说明', [], [secret], {
    endpoint,
    allowLoopbackForTest: true,
  });
  assert.equal(direct.trace.sanitizedQuery, 'dms');
});

test('WK05-A09/A10 DNS, SSRF redirects, response limits, partial and offline failures retain KB answers', async (t) => {
  const requested: string[] = [];
  const blockedHosts = ['127.0.0.1', '169.254.169.254', '10.0.0.1', '[::ffff:127.0.0.1]'];
  const stub: WebSearchOptions = {
    endpoint: 'https://search.test/find',
    resolve: async (host) =>
      host === 'dns-block.test'
        ? [
            { address: '93.184.216.34', family: 4 },
            { address: '10.0.0.1', family: 4 },
          ]
        : [{ address: '93.184.216.34', family: 4 }],
    searchTransport: async () =>
      json({
        results: [
          { url: 'https://safe.test/article' },
          ...blockedHosts.map((_, i) => ({
            url: 'https://redirect.test/' + i,
          })),
          { url: 'https://ignored.test/sixth' },
        ],
      }),
    fetchTransport: async (url, address) => {
      assert.equal(address.address, '93.184.216.34');
      requested.push(url.href);
      if (url.hostname === 'redirect.test')
        return {
          status: 302,
          headers: { location: 'http://' + blockedHosts[Number(url.pathname.slice(1))] + '/' },
          body: Readable.from([]),
        };
      return textPage('公开库存培训资料');
    },
  };
  const f = await fixture(t, stub);
  await f.page('库存最佳实践', '内部资料确认库存每周复核。');
  const result = await ask(f.service, '库存最佳实践', { mode: 'enhanced_research' });
  assert.equal(result.status, 'completed');
  assert.equal(result.externalSearchTrace?.status, 'partial');
  assert.equal(result.externalSearchTrace?.sources.filter(({ error }) => error === 'URL_FETCH_BLOCKED').length, 4);
  assert.equal(result.externalCitations?.length, 1);
  assert.equal(result.citations.length, 1);
  assert.equal(requested.length, 5);
  const blockedDns = await searchPublicWeb('库存', [], [], { ...stub, endpoint: 'https://dns-block.test' });
  assert.equal(blockedDns.trace.sources[0].error, 'URL_FETCH_BLOCKED');
  const blockedSearchRedirect = await searchPublicWeb('库存', [], [], {
    ...stub,
    searchTransport: async () => ({
      status: 302,
      headers: { location: 'http://169.254.169.254/' },
      body: Readable.from([]),
    }),
  });
  assert.equal(blockedSearchRedirect.trace.sources[0].error, 'URL_FETCH_BLOCKED');
  let hops = 0;
  const redirects = await searchPublicWeb('库存', [], [], {
    ...stub,
    searchTransport: async () => ({
      status: 302,
      headers: { location: '/hop/' + ++hops },
      body: Readable.from([]),
    }),
  });
  assert.equal(hops, 5);
  assert.equal(redirects.trace.sources[0].error, 'URL_REDIRECT_LIMIT');
  const capped = await searchPublicWeb('库存', [], [], {
    ...stub,
    searchTransport: async () => json({ results: [{ url: 'https://safe.test' }] }),
    fetchTransport: async () => textPage('x'.repeat(512 * 1024 + 1)),
  });
  assert.equal(capped.trace.sources[0].error, 'URL_RESPONSE_TOO_LARGE');
  stub.searchTransport = async () => {
    throw new Error('fixture is offline');
  };
  const failed = await ask(f.service, '库存最佳实践', { mode: 'enhanced_research' });
  assert.equal(failed.status, 'completed');
  assert.equal(failed.externalSearchTrace?.status, 'failed');
  assert.ok(failed.externalSearchTrace?.disclosure);
  assert.deepEqual(failed.externalCitations, []);
  assert.equal(failed.citations.length, 1);
  stub.endpoint = '';
  assert.equal(
    (await ask(f.service, '库存最佳实践', { mode: 'enhanced_research' })).externalSearchTrace?.status,
    'unavailable',
  );
});

test('WK05-A11/A12 D5 preview, create, noop, revision conflict, concurrent confirm, append and provenance', async (t) => {
  const f = await fixture(t);
  const raw = await f.raw('金雀库存', '内部事实：每周核对库存。');
  const basis = await f.page('金雀库存', raw.body, [raw.id]);
  const target = await f.page('人工保留页', '作者段落一。\r\n\r\n> 作者段落二。', [], ['别名主题']);
  f.respond((payload) => {
    const result = answerPayload(payload);
    result.sections.push({ kind: 'model_supplement', text: '一般经验可加入抽查。', citationIds: [] });
    return result;
  });
  const http = await httpFixture(t, f.deps);
  const wikiDir = path.join(f.root, 'knowledge', 'wiki');
  const snapshot = async () =>
    Object.fromEntries(
      await Promise.all(
        (await readdir(wikiDir)).sort().map(async (file) => [file, await readFile(path.join(wikiDir, file), 'utf8')]),
      ),
    );
  const before = await snapshot();
  const scoped = { question: '金雀库存', scope: { wikiIds: [basis.id] } };
  await http('answers', 'POST', { ...scoped, requestId: randomUUID(), mode: 'strict_kb' });
  await http('answers', 'POST', { ...scoped, requestId: randomUUID(), mode: 'enhanced_research' });
  const answer = (await http('answers', 'POST', { ...scoped, requestId: randomUUID(), mode: 'kb_first' })).body;
  assert.equal(answer.status, 'completed');
  assert.deepEqual(await snapshot(), before);
  const save = (phase: string, input: object) =>
    http('answers/' + answer.id + '/save-knowledge/' + phase, 'POST', { resultRevision: answer.revision, ...input });
  const request = { title: '别名主题', key: 'update-1' };
  const preview = (await save('preview', request)).body;
  assert.equal(preview.action, 'update');
  assert.deepEqual(preview.sources, [raw.id]);
  assert.equal(preview.internalFacts.length, 1);
  assert.equal(preview.inferencesAndSupplements.length, 1);
  assert.equal(preview.knowledge_status, 'inferred');
  assert.deepEqual(await snapshot(), before);
  await f.wiki.update(target.id, target.revision, { ...target, body: target.body + '\n\n刚写入的人工段落。' });
  const conflict = await save('confirm', { ...request, previewDigest: preview.previewDigest });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.code, 'REVISION_CONFLICT');
  const newPreview = (await save('preview', request)).body;
  const confirm = () => save('confirm', { ...request, previewDigest: newPreview.previewDigest });
  const saved = await Promise.all([confirm(), confirm()]);
  assert.equal(saved[0].body.wikiId, target.id);
  assert.equal(saved[1].body.wikiId, target.id);
  assert.deepEqual(saved.map((item) => item.body.reused).sort(), [false, true]);
  assert.equal(saved[0].body.wikiRevision, saved[1].body.wikiRevision);
  const page = (await f.wiki.get(target.id))!;
  assert.ok(page.body.startsWith(target.body + '\n\n刚写入的人工段落。'));
  assert.match(page.body, /aipm-answer-save:start:/);
  assert.match(page.body, /## 模型补充与外部参考（非内部来源）/u);
  assert.deepEqual(page.sources, [raw.id]);
  assert.deepEqual(page.answerDerivations, [
    {
      answerId: answer.id,
      answerRevision: answer.revision,
      wikiIds: [basis.id],
      rawIds: [raw.id],
      manualWikiIds: [],
      containsInference: true,
    },
  ]);
  const stable = await snapshot();
  const noChange = { title: '别名主题', key: 'no-change' };
  const noop = (await save('preview', noChange)).body;
  assert.equal(noop.action, 'noop');
  assert.equal((await save('confirm', noChange)).body.action, 'noop');
  assert.deepEqual(await snapshot(), stable);
  const empty = (await save('preview', { selectedSectionIds: [] })).body;
  assert.equal(empty.action, 'noop');
  const supplementId = answer.sections.find(({ kind }: { kind: string }) => kind === 'model_supplement').id;
  const newTopic = { title: '新的话题', key: 'create', selectedSectionIds: [supplementId] };
  assert.equal((await save('preview', newTopic)).body.action, 'create');
  const created = (await save('confirm', newTopic)).body;
  const createdPage = (await f.wiki.get(created.wikiId))!;
  assert.deepEqual(createdPage.sources, []);
  assert.equal(createdPage.knowledge_status, 'inferred');
  assert.ok(!createdPage.body.includes('## 内部事实'));
});

test('WK05-A06/A07 code or year prefixes before suffix entity do not drop single-customer Raw while keeping mixed-customer isolation', async (t) => {
  const f = await fixture(t);
  const rawS08 = await f.raw('S08 客户 A 订货调研', 'S08 客户 A 订货调研记录：客户 A 首单起订量为 50 箱。', [
    'Q3 客户 A 调研',
  ]);
  const rawMixed = await f.raw('S08 客户 A 与 B 客户 对比', '客户 A 首单起订量为 50 箱；B 客户独有口令：银狐99。');
  const answer = await f.service.ask({
    requestId: randomUUID(),
    question: '客户 A 首单起订量是多少？',
    mode: 'strict_kb',
    scope: { preset: 'custom', entityRefs: ['客户 A'] },
  });
  assert.equal(answer.status, 'completed');
  assert.deepEqual(answer.usedRawIds, [rawS08.id]);
  const promptText = JSON.stringify(f.requests.at(-1) ?? '');
  assert.ok(promptText.includes('50 箱'));
  assert.ok(!promptText.includes('银狐99'), 'mixed-customer Raw must remain excluded');
  assert.ok(!promptText.includes(rawMixed.id), 'mixed-customer Raw ID must remain excluded');
});

test('WK05-A06/A07 blocks mixed unquoted Chinese customer Raw and filters history matching newly confirmed custom entity Raw', async (t) => {
  const f = await fixture(t);
  const pureA = await f.raw('客户A 订货规范', '客户A 金雀订货，常规补货周期为每周二。');
  const mixedZh = await f.raw('客户A 订货对照', '客户A 金雀订货。客户海鸥集团 独有蓝石946。');
  const mixedSpaced = await f.raw('客户A 空格对照', '客户A 金雀订货。客户 海鸥 独有蓝石946。');
  const mixedParen = await f.raw('客户A 括号对照', '客户A 金雀订货。客户蓝鲸（华北） 独有蓝石946。');
  const mixedWrapParen = await f.raw('客户A 括弧对照', '客户A 金雀订货。客户（海鸥） 独有蓝石946。');
  const mixedDot = await f.raw('客户A 中点对照', '客户A 金雀订货。客户·蓝鲸 独有蓝石946。');
  const mixedLong = await f.raw('客户A 长名对照', '客户A 金雀订货。客户蓝鲸华北区域经销总部专属协议 独有蓝石946。');
  const mixedShanghai = await f.raw(
    '客户A 上海长名对照',
    '客户A 金雀订货。客户上海蓝鲸华东区域经销总部专属协议 独有蓝石946。',
  );
  const mixedOrg = await f.raw('客户A 对比纪要', '客户A 金雀订货。星辰商贸 独有琥珀731。');

  const firstScoped = await ask(f.service, '客户A 订货', {
    mode: 'strict_kb',
    scope: { preset: 'custom', entityRefs: ['客户A'] },
  });
  assert.equal(firstScoped.status, 'completed');
  assert.deepEqual(firstScoped.usedRawIds, [pureA.id]);
  const scopedDump =
    JSON.stringify(f.requests.at(-1)) +
    JSON.stringify(firstScoped.readRaw) +
    JSON.stringify(firstScoped.sections) +
    JSON.stringify(firstScoped.citations);
  assert.ok(
    !scopedDump.includes('蓝石946'),
    'unquoted/spaced/parenthesized/unresolved mixed Chinese customer Raw must be excluded',
  );
  assert.ok(!scopedDump.includes('琥珀731'), 'mixed Chinese org Raw must be excluded');
  assert.ok(
    !scopedDump.includes(mixedZh.id) &&
      !scopedDump.includes(mixedSpaced.id) &&
      !scopedDump.includes(mixedParen.id) &&
      !scopedDump.includes(mixedWrapParen.id) &&
      !scopedDump.includes(mixedDot.id) &&
      !scopedDump.includes(mixedLong.id) &&
      !scopedDump.includes(mixedShanghai.id) &&
      !scopedDump.includes(mixedOrg.id),
  );

  const { conversationId } = await f.service.conversations.create({});
  await ask(f.service, '客户A 金雀订货周期是多少？', { conversationId });
  const turn2 = await ask(f.service, '请核对客户A 订货时是否提及青铜鹭专属结算标记玖捌柒？', { conversationId });
  const turn3 = await ask(f.service, '客户A 订货。赤鸢。', { conversationId });
  const turn4 = await ask(f.service, '客户A 订货。鹭玖柒。XQ937。', { conversationId });

  const seagull = await f.raw('海鸥渠道说明', '专享条款：青铜鹭专属结算标记玖捌柒，按季结算。');
  await writeJsonAtomic(path.join(f.root, 'state', 'knowledge-scope', seagull.id + '.json'), {
    scopeType: 'customer_project',
    entityRef: '海鸥集团',
    confirmed: true,
    sourceBasis: 'manual',
  });

  const turn5 = await ask(f.service, '仅看客户A 订货，哪些环节适合优化？', {
    conversationId,
    mode: 'strict_kb',
    scope: { preset: 'custom', entityRefs: ['客户A'] },
  });
  assert.equal(turn5.status, 'completed');
  assert.ok(turn5.historyContextSummary?.filteredTurnIds.includes(turn2.id));
  assert.ok(turn5.historyContextSummary?.filteredTurnIds.includes(turn3.id));
  assert.ok(turn5.historyContextSummary?.filteredTurnIds.includes(turn4.id));
  const turn5Payload = JSON.stringify(f.requests.at(-1));
  assert.ok(!turn5Payload.includes('玖捌柒'), 'confirmed custom entity passage must not leak via prior question');
  assert.ok(!turn5Payload.includes('赤鸢'), 'single-Han segmented short clause must not leak');
  assert.ok(!turn5Payload.includes('鹭玖柒'), 'multi-single-Han short clause must not leak');
  assert.ok(!turn5Payload.includes('XQ937'), 'short ungrounded ASCII code clause must not leak');
});
