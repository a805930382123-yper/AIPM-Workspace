import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { KnowledgeAnswerService, type AnswerReadRaw } from '../services/llm/knowledge-answers.ts';
import { OpenAiCompatibleProvider } from '../services/llm/provider.ts';
import { RawStore, type RawInput } from '../services/raw/store.ts';
import { identifyWebImages } from '../services/raw/web-material.ts';
import { OpenAiEmbeddingProvider } from '../services/search/embedding-provider.ts';
import { WikiSearchIndexer } from '../services/search/indexer.ts';
import { openSearchIndex } from '../services/search/sqlite-store.ts';
import { DraftStore } from '../services/wiki/drafts.ts';
import { questionHash } from '../services/wiki/question-input.ts';
import { WikiStore } from '../services/wiki/store.ts';

const firstOrder = '华东试点经销商的首次订货最低金额为 18,600 元。';
const question = '华东试点经销商的首次订货最低金额是多少？';
const input = (body: string, extra: Partial<RawInput> = {}): RawInput => ({
  title: 'S02 华东渠道资料',
  sourceType: 'report',
  sourceName: 'WK01',
  tags: [],
  body,
  ...extra,
});

const cleanups = new WeakMap<TestContext, Array<() => void | Promise<void>>>();
function cleanup(t: TestContext, job: () => void | Promise<void>) {
  if (!cleanups.has(t)) {
    const pending: Array<() => void | Promise<void>> = [];
    cleanups.set(t, pending);
    t.after(async () => {
      for (const close of pending.reverse()) await close();
    });
  }
  cleanups.get(t)!.push(job);
}

async function rootFor(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'aipm-wk01-'));
  cleanup(t, () => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

async function upstream(t: TestContext) {
  const docs: string[][] = [];
  const queries: string[] = [];
  const answers: Array<{ question: string; rawFragments: AnswerReadRaw[]; wiki: Array<{ id: string }> }> = [];
  let waitForDocs: Promise<void> | undefined;
  let reply = (fragments: AnswerReadRaw[]) =>
    fragments
      .filter(({ quote }) => quote.includes(firstOrder))
      .slice(0, 1)
      .map((fragment) => ({
        kind: 'raw',
        recordId: fragment.rawId,
        quote: firstOrder,
        start: fragment.start + fragment.quote.indexOf(firstOrder),
      }));
  const server = createServer(async (req, res) => {
    const body: Buffer[] = [];
    for await (const chunk of req) body.push(chunk as Buffer);
    const wire = JSON.parse(Buffer.concat(body).toString('utf8'));
    if (req.url?.endsWith('/embeddings')) {
      const texts = Array.isArray(wire.input) ? wire.input : [wire.input];
      if (texts.some((text: string) => text.startsWith('标题: '))) {
        docs.push(texts);
        await waitForDocs;
      } else queries.push(...texts);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: texts.map((_: string, index: number) => ({ index, embedding: [1, 0] })) }));
      return;
    }
    const payload = JSON.parse(wire.messages[1].content);
    if (payload.stage === 'raw_note_segment') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  facts: [],
                  organizedSections: [{ title: 'WK01 来源笔记夹具', text: payload.text, factIds: [] }],
                  inferences: [],
                  openQuestions: [],
                  candidates: [],
                }),
              },
            },
          ],
        }),
      );
      return;
    }
    answers.push(payload);
    const citations = reply(payload.rawFragments).map((item, i) => ({ ...item, id: 'c' + i }));
    const section = citations.length
      ? {
          kind: 'fact',
          text: citations.map(({ quote }) => quote).join('\n'),
          citationIds: citations.map(({ id }) => id),
        }
      : { kind: 'insufficient', text: '依据不足。', citationIds: [] };
    if (wire.stream) {
      res.setHeader('Content-Type', 'text/event-stream');
      for (const item of [{ sections: section }, ...citations.map((citation) => ({ citations: citation }))])
        res.write(
          'data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify(item) + '\n' } }] }) + '\n\n',
        );
      res.end('data: [DONE]\n\n');
    } else {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  version: 1,
                  sections: [section],
                  citations,
                  needsRaw: [],
                }),
              },
            },
          ],
        }),
      );
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup(t, () => {
    server.closeAllConnections();
    server.close();
  });
  return {
    docs,
    queries,
    answers,
    baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`,
    setReply: (fn: typeof reply) => {
      reply = fn;
    },
    pauseDocs: (promise: Promise<void>) => {
      waitForDocs = promise;
    },
  };
}

async function fixture(t: TestContext, endpoint: Awaited<ReturnType<typeof upstream>>, root: string) {
  const raws = new RawStore(root);
  const drafts = new DraftStore(root);
  let model = '';
  const index: WikiSearchIndexer = new WikiSearchIndexer(
    root,
    {
      authorize: async () => {},
      authorizeRawOutbound: async (text) => {
        if (text.includes('wk01-local-secret')) throw Error('known test secret');
      },
      withSourceLock: (work) => wiki.withLock(work),
      provider: async () =>
        model
          ? new OpenAiEmbeddingProvider({
              enabled: true,
              provider: 'openai-compatible',
              baseUrl: endpoint.baseUrl,
              apiKey: 'wk01-loopback-only',
              model,
              dimensions: 2,
              batchSize: 32,
              indexTimeoutMs: 2500,
              queryTimeoutMs: 2500,
            })
          : null,
    },
    raws,
  );
  const wiki = new WikiStore(root, raws, undefined, index);
  const provider = new OpenAiCompatibleProvider({
    baseUrl: endpoint.baseUrl,
    apiKey: 'wk01-loopback-only',
    model: 'local-answer',
    source: 'env',
  });
  const answers = new KnowledgeAnswerService({ root, wiki, raws, drafts, provider: () => provider });
  await raws.initialize();
  await wiki.initialize();
  await answers.initialize();
  cleanup(t, () => index.close());
  return {
    raws,
    drafts,
    index,
    wiki,
    provider,
    answers,
    rawIndex: raws.searchIndex!,
    setModel: (value: string) => {
      model = value;
    },
    ask: (question: string, requestId = randomUUID()) => answers.ask({ question, requestId }),
  };
}

test('WK01-A01/02/07/09 Raw import, exact answer context, NDJSON, status endpoints and request replay', async (t) => {
  const root = await rootFor(t);
  const endpoint = await upstream(t);
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = (socket.address() as { port: number }).port;
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  const start = async (withLlm: boolean) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
      cwd: path.resolve(import.meta.dirname, '..'),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(FMCG_LLM_|EMBEDDING_)/iu.test(name))),
        FMCG_DATA_DIR: root,
        FMCG_PORT: String(port),
        FMCG_LLM_CONFIG_FILE: path.join(root, 'absent.env'),
        SEARCH_ENGINE: withLlm ? 'sqlite_fts' : 'legacy_scan',
        ...(withLlm
          ? {
              FMCG_LLM_BASE_URL: endpoint.baseUrl,
              FMCG_LLM_MODEL: 'local-answer',
              FMCG_LLM_API_KEY: 'wk01-loopback-only',
            }
          : {}),
      },
    });
    const stop = async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    };
    cleanup(t, stop);
    let logs = '';
    child.stderr.on('data', (data) => {
      logs += data;
    });
    child.stdout.resume();
    for (let i = 0; i < 160; i++) {
      if (child.exitCode !== null) throw new Error(logs);
      if ((await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => undefined))?.ok) return stop;
      await delay(100);
    }
    throw new Error(logs || 'Server startup timed out');
  };
  const stop = await start(true);
  const request = (url: string, options?: RequestInit) =>
    fetch(`http://127.0.0.1:${port}${url}`, { ...options, signal: AbortSignal.timeout(10000) });
  const ask = (question: string, requestId = randomUUID(), stream = false) =>
    request('/api/knowledge/answers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(stream ? { Accept: 'application/x-ndjson' } : {}) },
      body: JSON.stringify({ question, requestId }),
    });
  assert.deepEqual((await (await request('/api/raw/index-status')).json()).items, []);
  const form = new FormData();
  form.append('file', new Blob([firstOrder]), 'S02.txt');
  form.append('metadata', JSON.stringify({ title: 'S02', sourceType: 'report', sourceName: 'fixture' }));
  const imported = await request('/api/raw/import', { method: 'POST', body: form });
  assert.equal(imported.status, 201);
  const { raw } = await imported.json();
  const status = await (await request(`/api/raw/${raw.id}/index-status`)).json();
  assert.equal(status.ftsStatus, 'ready');
  assert.equal(status.vectorStatus, 'disabled');
  assert.equal(status.chunkCount, 1);
  const unauthorizedVector = await request(`/api/raw/${raw.id}/vector-permission`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ allow: true, bodySha256: raw.bodySha256 }),
  });
  assert.equal(unauthorizedVector.status, 409);
  assert.equal(
    (await (await request(`/api/raw/${raw.id}/index-rebuild`, { method: 'POST' })).json()).ftsStatus,
    'ready',
  );
  assert.equal((await request(`/api/raw/${randomUUID()}/index-status`)).status, 404);
  const result = await (await ask(question)).json();
  assert.equal(result.status, 'completed');
  assert.deepEqual(endpoint.answers[0].wiki, []);
  assert.equal(endpoint.answers[0].rawFragments[0].quote, firstOrder);
  assert.equal(result.citations[0].quote, firstOrder);
  assert.equal(raw.body.slice(result.citations[0].start, result.citations[0].end), firstOrder);
  const citation = await request(`/api/knowledge/answers/${result.id}/citations/${result.citations[0].id}`);
  assert.equal(citation.headers.get('cache-control'), 'no-store');
  assert.equal((await citation.json()).quote, firstOrder);
  assert.equal((await (await ask('火星采矿许可证有哪些？')).json()).status, 'insufficient');
  assert.equal(endpoint.answers.length, 1);
  const streamId = randomUUID();
  const stream = await ask(question, streamId, true);
  const reader = stream.body!.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /"type":"start"/u);
  await reader.cancel();
  for (let i = 0; i < 80 && endpoint.answers.length < 2; i++) await delay(25);
  let resumed;
  for (let i = 0; i < 80; i++) {
    resumed = await (await request(`/api/knowledge/answers/${streamId}`)).json();
    if (resumed.status === 'completed') break;
    await delay(25);
  }
  assert.equal(resumed.status, 'completed');
  assert.equal((await (await ask(question, streamId)).json()).id, streamId);
  assert.equal(endpoint.answers.length, 2);
  const edited = await request(`/api/raw/${raw.id}/body`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      expectedBodySha256: raw.bodySha256,
      expectedBodyRevision: 0,
      body: firstOrder.replace('18,600', '20,500'),
    }),
  });
  assert.equal(edited.status, 200);
  assert.equal((await (await request(`/api/raw/${raw.id}/index-status`)).json()).bodyRevision, 1);
  assert.equal((await request(`/api/knowledge/answers/${result.id}/citations/${result.citations[0].id}`)).status, 409);
  await stop();
  await start(false);
  assert.equal((await (await request(`/api/raw/${raw.id}/index-status`)).json()).ftsStatus, 'ready');
  assert.equal((await (await request(`/api/knowledge/answers/${result.id}`)).json()).status, 'completed');
  assert.match((await (await ask(question)).json()).error.message, /配置问答模型/u);
  assert.equal(endpoint.answers.length, 2);
  assert.equal(endpoint.docs.length, 0);
  assert.equal(endpoint.queries.length, 0);
});

test('WK01-A03 PDF page/UTF-16 boundaries, repeated quote hints, revised PDF and independent picture coordinates', async (t) => {
  const root = await rootFor(t);
  const endpoint = await upstream(t);
  const f = await fixture(t, endpoint, root);
  await f.index.reconcileOnStartup();
  const prefix = '字'.repeat(1199) + '🧾\r\n';
  const left = prefix + firstOrder;
  const right = '右页\r\n' + firstOrder;
  const body = left + '\r\n\r\n' + right;
  const secondPage = body.length - right.length;
  const raw = await f.raws.create(
    input(body, {
      assetFormat: 'pdf',
      pdf: {
        hasTextLayer: true,
        pageCount: 3,
        pages: [
          { page: 1, textStart: 0, textEnd: left.length },
          { page: 2, textStart: null, textEnd: null },
          { page: 3, textStart: secondPage, textEnd: body.length },
        ],
      },
    }),
  );
  const search = await f.rawIndex.retrieve(question);
  assert.deepEqual([...new Set(search.hits.map(({ pageNumber }) => pageNumber))].sort(), [1, 3]);
  assert.deepEqual((await f.rawIndex.status(raw.id))?.unlocatedPages, [2]);
  for (const hit of search.hits) assert.equal(body.slice(hit.startOffset, hit.endOffset), hit.rawText);
  endpoint.setReply((fragments) =>
    fragments
      .filter(({ quote }) => quote.includes(firstOrder))
      .map((part) => ({
        kind: 'raw',
        recordId: part.rawId,
        quote: firstOrder,
        start: part.start + part.quote.indexOf(firstOrder),
      })),
  );
  const answer = await f.ask(question);
  assert.deepEqual(answer.citations.map(({ pageNumber }) => pageNumber).sort(), [1, 3]);
  assert.equal(answer.independentRawIds.length, 1);
  await f.raws.updateBody(
    raw.id,
    { body: right, expectedBodySha256: raw.bodySha256, expectedBodyRevision: 0 },
    async () => {},
  );
  const edited = await f.ask(question);
  assert.equal(edited.citations[0].pageNumber, undefined);
  await assert.rejects(f.answers.citation(answer.id, answer.citations[0].id), { code: 'ANSWER_BASIS_CHANGED' });
  const newsId = randomUUID();
  const newsPdf = input(right, {
    assetFormat: 'pdf',
    newsMaterial: { kind: 'report_pdf', revision: 0 },
    pdf: {
      hasTextLayer: true,
      pageCount: 1,
      pages: [{ page: 1, textStart: 0, textEnd: right.length }],
    },
  });
  const news = await f.raws.createNewsRegistration(newsId, newsPdf);
  await f.raws.updateBody(
    newsId,
    { body: left, expectedBodySha256: news.bodySha256, expectedBodyRevision: 0 },
    async () => {},
    {
      ...newsPdf,
      body: left,
      newsMaterial: { kind: 'report_pdf', revision: 1 },
      pdf: {
        hasTextLayer: true,
        pageCount: 1,
        pages: [{ page: 1, textStart: 0, textEnd: left.length }],
      },
    },
  );
  assert.equal((await f.rawIndex.retrieve(question)).hits.find(({ recordId }) => recordId === newsId)?.pageNumber, 1);
  const marker = '【来源图片 1】';
  const web = await f.raws.create(
    input(marker, {
      webImages: [{ start: 0, label: '证据', status: 'transcribed', sourceUrl: 'https://example.invalid/image.png' }],
    }),
  );
  const image = identifyWebImages(web.id, web.webImages)[0];
  const mediaText = '冷柜识别码为 ZS-4017。';
  const ocr = {
    routeStatus: 'ocr_ready' as const,
    routeReasons: [],
    ocrRawText: '',
    metrics: {
      effectiveCharCount: 10,
      nonEmptyLineCount: 1,
      shortLineRatio: 0,
      gibberishRatio: 0,
      layoutDispersion: 0,
      chartSignalScore: 0,
      avgConfidence: null,
      qualityScore: 1,
    },
  };
  await f.raws.saveMediaArtifact(web.id, image.mediaId, { ...ocr, ocrCleanText: mediaText });
  endpoint.setReply((parts) =>
    parts.flatMap((part) =>
      (part.images ?? []).map((photo) => ({
        kind: 'raw',
        recordId: photo.mediaId,
        quote: mediaText,
        start: 0,
      })),
    ),
  );
  const picture = await f.ask('冷柜识别码是多少？');
  assert.equal(picture.citations[0].recordId, web.id);
  assert.equal(picture.citations[0].media?.mediaId, image.mediaId);
  assert.equal(picture.citations[0].media?.textSha256, questionHash(mediaText));
  assert.equal((await f.answers.citation(picture.id, picture.citations[0].id)).quote, mediaText);
  await f.raws.saveMediaArtifact(web.id, image.mediaId, { ...ocr, ocrCleanText: '促销时间星期四。' });
  await assert.rejects(f.answers.citation(picture.id, picture.citations[0].id), { code: 'ANSWER_CITATION_INVALID' });
  assert((await f.rawIndex.retrieve('冷柜识别码')).hits.every(({ recordId }) => recordId !== web.id));
});

test('WK01-A06/08/09 v6 migration, explicit vectors, live deletion, revoked sources, backup and restart', async (t) => {
  const root = await rootFor(t);
  const endpoint = await upstream(t);
  const historic = new RawStore(root);
  await historic.initialize();
  const allowed = await historic.create(input(firstOrder));
  const other = await historic.create(input('允许保留的资料内容。'));
  const invalid = await historic.create(input('畸形来源标识保密句。'));
  const reportDir = path.join(root, 'knowledge', 'raw', 'reports');
  const invalidFile = path.join(reportDir, invalid.id + '.md');
  const invalidOriginal = await readFile(invalidFile, 'utf8');
  await writeFile(invalidFile, invalidOriginal.replace(/^---\r?\n/u, '---\norigin: malformed\n'));
  const meetingId = randomUUID();
  await historic.createMeetingRegistration({
    id: meetingId,
    title: '会议保密标题',
    sourceName: 'meeting',
    tags: [],
    importedAt: new Date().toISOString(),
    body: '会议保密测试正文。',
    origin: {
      kind: 'meeting',
      meeting_id: randomUUID(),
      import_id: randomUUID(),
      original_sha256: questionHash('meeting'),
      registered_confidentiality: 'Restricted',
      processing_policy: 'meeting_local_only',
    },
  });
  const attachment = path.join(root, 'knowledge', 'raw', 'assets', 'original.bin');
  await writeFile(attachment, Buffer.from([0, 255, 31, 42]));
  const v6 = new WikiSearchIndexer(root);
  await v6.reconcileOnStartup();
  v6.read((db) =>
    db.exec(`DROP TABLE raw_vectors; DROP TABLE raw_chunks_vocab; DROP TABLE raw_chunks_fts;
    DROP TABLE raw_chunks; DROP TABLE raw_docs; UPDATE meta SET value='6' WHERE key='schema_version';`),
  );
  await v6.close();
  const f = await fixture(t, endpoint, root);
  f.setModel('embedding-one');
  const originals = async (base: string) => {
    const files = await readdir(path.join(base, 'knowledge', 'raw'), { recursive: true, withFileTypes: true });
    return Object.fromEntries(
      await Promise.all(
        files
          .filter((entry) => entry.isFile())
          .map(async (entry) => {
            const relative = path.relative(base, path.join(entry.parentPath, entry.name));
            return [
              relative,
              createHash('sha256')
                .update(await readFile(path.join(base, relative)))
                .digest('hex'),
            ];
          }),
      ),
    );
  };
  const before = await originals(root);
  assert.equal(await f.index.reconcileOnStartup(), true);
  f.index.read((db) => {
    assert.equal(db.prepare("SELECT value FROM meta WHERE key='schema_version'").pluck().get(), '7');
    assert.equal(db.prepare('SELECT count(*) FROM chunks').pluck().get(), 0);
    assert.equal(db.prepare('SELECT count(*) FROM raw_docs').pluck().get(), 2);
  });
  assert.deepEqual((await f.rawIndex.statuses()).map(({ rawId }) => rawId).sort(), [allowed.id, other.id].sort());
  const answer = await f.ask(question);
  assert.equal(answer.status, 'completed');
  const legacy = { ...answer };
  delete legacy.retrievalHits;
  delete legacy.authorizedRawIds;
  delete legacy.supportingRawIds;
  const interrupted = randomUUID();
  const oldFile = (id: string) => path.join(root, 'state', 'knowledge-answers', id + '.json');
  await writeFile(oldFile(answer.id), JSON.stringify(legacy));
  await writeFile(
    oldFile(interrupted),
    JSON.stringify({ ...legacy, id: interrupted, status: 'running', stage: 'answering', citations: [], sections: [] }),
  );
  assert.equal((await f.ask('会议保密测试正文')).status, 'insufficient');
  assert.equal((await f.ask('畸形来源标识保密句')).status, 'insufficient');
  await f.index.rebuildAll();
  assert.deepEqual(await originals(root), before);
  assert.equal(endpoint.docs.length, 0);
  assert.equal(endpoint.queries.length, 0);
  assert.equal((await f.rawIndex.vectorPermission(allowed.id, allowed.bodySha256, true))?.vectorStatus, 'ready');
  assert.equal(endpoint.docs.length, 1);
  assert.equal((await f.rawIndex.retrieve('不同术语', () => {})).hits[0].hitSource, 'vector');
  assert.equal(endpoint.queries.length, 1);
  await f.rawIndex.retrieve('wk01-local-secret', () => {});
  assert.equal(endpoint.queries.length, 1);
  const archive = path.join(await rootFor(t), 'backup.json');
  const restored = await rootFor(t);
  await exportWorkspace(root, archive);
  await restoreWorkspace(archive, restored);
  const copy = await fixture(t, endpoint, restored);
  copy.setModel('embedding-one');
  await copy.index.reconcileOnStartup();
  assert.deepEqual(await originals(restored), before);
  assert.equal((await copy.rawIndex.status(allowed.id))?.vectorStatus, 'not_authorized');
  assert.equal((await copy.answers.read(answer.id))?.status, 'completed');
  assert.equal((await copy.answers.read(interrupted))?.error?.code, 'ANSWER_INTERRUPTED');
  assert.equal(endpoint.answers.length, 1);
  assert.equal(endpoint.docs.length, 1);
  f.setModel('embedding-two');
  await f.rawIndex.retrieve(question, () => {});
  await assert.rejects(readFile(path.join(root, 'state', 'raw-vector-permissions', allowed.id + '.json')), {
    code: 'ENOENT',
  });
  f.setModel('embedding-one');
  const switched = await f.rawIndex.status(allowed.id);
  assert.equal(switched?.vectorStatus, 'not_authorized');
  assert.equal(switched?.vectorChunkCount, 0);
  assert.deepEqual((await f.rawIndex.retrieve('不同术语', () => {})).hits, []);
  assert.equal((await f.rawIndex.retrieve(question, () => {})).hits[0].hitSource, 'fts');
  assert.equal(endpoint.docs.length, 1);
  assert.equal(endpoint.queries.length, 1);
  const file = path.join(reportDir, allowed.id + '.md');
  const original = await readFile(file, 'utf8');
  await writeFile(file, original.replace(/^---\r?\n/u, '---\norigin: [malformed]\n'));
  assert.equal((await f.rawIndex.retrieve(question)).hits.length, 0);
  await assert.rejects(f.answers.read(answer.id), { code: 'MEETING_SOURCE_RESTRICTED' });
  await assert.rejects(f.answers.citation(answer.id, answer.citations[0].id), { code: 'MEETING_SOURCE_RESTRICTED' });
  assert.deepEqual(
    (await f.answers.listSummaries()).items.filter(({ id }) => id === answer.id),
    [],
  );
  await writeFile(file, original);
  let release!: () => void;
  endpoint.pauseDocs(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const pending = f.rawIndex.vectorPermission(other.id, other.bodySha256, true);
  for (let i = 0; i < 100 && endpoint.docs.length < 2; i++) await delay(10);
  try {
    assert.equal(endpoint.docs.length, 2);
    await f.wiki.withLock(() => f.raws.delete(other.id));
  } finally {
    release();
  }
  assert.equal(await pending, undefined);
  assert.equal((await f.rawIndex.retrieve('允许保留的资料内容')).hits.length, 0);
  await f.index.close();
  await f.index.reconcileOnStartup();
  assert.equal((await f.rawIndex.retrieve('允许保留的资料内容')).hits.length, 0);
  assert.equal(endpoint.docs.length, 2);
  const db = openSearchIndex(f.index.databaseFile);
  try {
    assert.equal(db.prepare('SELECT count(*) FROM raw_vectors').pluck().get(), 0);
    assert.equal(db.prepare('SELECT count(*) FROM raw_chunks WHERE raw_id=?').pluck().get(other.id), 0);
  } finally {
    db.close();
  }
});

test('WK01-A09 full rebuild and dirty index recovery discard Raw vector grants', async (t) => {
  const root = await rootFor(t);
  const endpoint = await upstream(t);
  const f = await fixture(t, endpoint, root);
  f.setModel('embedding-one');
  await f.index.reconcileOnStartup();
  const raw = await f.raws.create(input(firstOrder));
  const permit = path.join(root, 'state', 'raw-vector-permissions', raw.id + '.json');
  const rebuilds = [
    () => f.index.rebuildAll(),
    async () => {
      f.index.read((db) => db.exec("UPDATE meta SET value='1' WHERE key='index_dirty'"));
      assert.equal(await f.index.reconcileOnStartup(), true);
    },
  ];
  for (const [i, rebuild] of rebuilds.entries()) {
    assert.equal((await f.rawIndex.vectorPermission(raw.id, raw.bodySha256, true))?.vectorChunkCount, 1);
    assert.equal(endpoint.docs.length, i + 1);
    await readFile(permit);
    await rebuild();
    await assert.rejects(readFile(permit), { code: 'ENOENT' });
    const status = await f.rawIndex.status(raw.id);
    assert.equal(status?.vectorStatus, 'not_authorized');
    assert.equal(status?.vectorChunkCount, 0);
    f.index.read((db) => assert.equal(db.prepare('SELECT COUNT(*) FROM raw_vectors').pluck().get(), 0));
    assert.equal((await f.rawIndex.retrieve(question, () => {})).hits[0].hitSource, 'fts');
    assert.equal(endpoint.docs.length, i + 1);
    assert.equal(endpoint.queries.length, 0);
  }
});

test('WK01-A09 a clean startup with another provider revokes Raw vectors before any retrieval', async (t) => {
  const root = await rootFor(t);
  const providerA = await upstream(t);
  const providerB = await upstream(t);
  const start = async (provider: typeof providerA) => {
    const f = await fixture(t, provider, root);
    f.setModel('embedding-one');
    assert.equal(await f.index.reconcileOnStartup(), true);
    await f.index.backfillMissingEmbeddings();
    return f;
  };

  const initial = await start(providerA);
  const raw = await initial.raws.create(input(firstOrder));
  const permit = path.join(root, 'state', 'raw-vector-permissions', raw.id + '.json');
  assert.equal((await initial.rawIndex.vectorPermission(raw.id, raw.bodySha256, true))?.vectorStatus, 'ready');
  initial.index.read((db) => assert.equal(db.prepare('SELECT COUNT(*) FROM raw_vectors').pluck().get(), 1));
  await readFile(permit);
  assert.equal(providerA.docs.length, 1);
  await initial.index.close();

  const switched = await start(providerB);
  await assert.rejects(readFile(permit), { code: 'ENOENT' });
  switched.index.read((db) => assert.equal(db.prepare('SELECT COUNT(*) FROM raw_vectors').pluck().get(), 0));
  assert.equal(providerB.docs.length, 0);
  assert.equal(providerB.queries.length, 0);
  await switched.index.close();

  const returned = await start(providerA);
  const status = await returned.rawIndex.status(raw.id);
  assert.equal(status?.vectorStatus, 'not_authorized');
  assert.equal(status?.vectorChunkCount, 0);
  assert.deepEqual((await returned.rawIndex.retrieve('未见过的向量查询', () => {})).hits, []);
  assert.equal((await returned.rawIndex.retrieve(question, () => {})).hits[0].hitSource, 'fts');
  assert.equal(providerA.docs.length, 1);
  assert.equal(providerA.queries.length, 0);
});

test('WK01-A04/05 independent roots, manual Wiki, current Raw revisions and stale Wiki evidence', async (t) => {
  const root = await rootFor(t);
  const endpoint = await upstream(t);
  const f = await fixture(t, endpoint, root);
  await f.index.reconcileOnStartup();
  const source = await f.raws.create(input(firstOrder));
  const supplementary = await f.raws.create(input('华东试点经销商的首次订货使用标准流程提交。'));
  const pageInput = {
    type: 'concept' as const,
    category: 'channel' as const,
    tags: ['首次订货'],
    aliases: [],
    knowledge_status: 'ai_organized' as const,
    confidence: 'low' as const,
    source_level: 'D' as const,
    review_status: 'unreviewed' as const,
  };
  const derived = await f.wiki.create({
    ...pageInput,
    title: '华东试点经销商首次订货',
    body: firstOrder,
    sources: [source.id],
  });
  const manualQuote = '华东试点经销商的首次订货需要登记复核。';
  const manual = await f.wiki.create({ ...pageInput, title: '首次订货人工补充', body: manualQuote, sources: [] });
  endpoint.setReply((parts) => {
    const part = parts.find(({ rawId }) => rawId === source.id);
    return [
      ...(part ? [{ recordId: source.id, kind: 'raw', quote: firstOrder, start: part.start }] : []),
      { recordId: derived.id, kind: 'wiki', quote: firstOrder, start: 0 },
      { recordId: manual.id, kind: 'wiki', quote: manualQuote, start: 0 },
    ];
  });
  const answer = await f.ask(question);
  assert.equal(answer.status, 'completed', JSON.stringify(answer.error));
  assert.deepEqual(answer.independentRawIds, [source.id]);
  assert.deepEqual(answer.supportingRawIds, [source.id]);
  assert.deepEqual(new Set(answer.authorizedRawIds), new Set([source.id, supplementary.id]));
  assert.deepEqual(answer.manualWikiIds, [manual.id]);
  assert.deepEqual(answer.retrievalHits?.find(({ recordId }) => recordId === derived.id)?.rootBodySha256Map, {
    [source.id]: source.bodySha256,
  });
  const newLine = '华东试点经销商的首次订货最低金额为 20,500 元。';
  await f.wiki.withLock(() =>
    f.raws.updateBody(
      source.id,
      {
        body: newLine,
        expectedBodyRevision: 0,
        expectedBodySha256: source.bodySha256,
      },
      async () => {},
    ),
  );
  endpoint.setReply(() => [{ kind: 'raw', recordId: source.id, quote: newLine, start: 0 }]);
  const revised = await f.ask(question);
  assert.equal(revised.status, 'completed', JSON.stringify(revised.error));
  assert.equal(revised.citations[0].quote, newLine);
  assert(!JSON.stringify(endpoint.answers.at(-1)).includes('18,600'));
  assert(!revised.readWiki.some(({ id }) => id === derived.id));
  assert.equal(revised.rawSnapshots.find(({ id }) => id === source.id)?.bodySha256, questionHash(newLine));
  await f.wiki.withLock(() => f.raws.delete(source.id));
  const missing = await f.ask('华东试点经销商 18,600 元首次订货');
  assert(!missing.readWiki.some(({ id }) => id === derived.id));
  await assert.rejects(f.answers.citation(answer.id, answer.citations[0].id));
});

test('WK01-A10 textless PDFs and link-only Raw have empty status and never call the answer provider', async (t) => {
  const root = await rootFor(t);
  const endpoint = await upstream(t);
  const f = await fixture(t, endpoint, root);
  await f.index.reconcileOnStartup();
  const scan = await f.raws.create(
    input('', {
      title: '扫描件含首次订货价格',
      assetFormat: 'pdf',
      pdf: { hasTextLayer: false, pageCount: 1, pages: [{ page: 1, textStart: null, textEnd: null }] },
    }),
  );
  const link = await f.raws.create(input('', { title: '仅链接含首次订货价格', url: 'https://example.invalid' }));
  assert.deepEqual((await f.rawIndex.status(scan.id))?.unlocatedPages, [1]);
  for (const raw of [scan, link]) assert.equal((await f.rawIndex.status(raw.id))?.ftsStatus, 'empty_body');
  const answer = await f.ask(question);
  assert.equal(answer.status, 'insufficient');
  assert.match(answer.sections[0].text, /暂无可用正文/u);
  assert.deepEqual(answer.citations, []);
  assert.equal(endpoint.answers.length, 0);
});
