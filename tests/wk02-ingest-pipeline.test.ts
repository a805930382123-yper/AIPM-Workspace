import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test, { type TestContext } from 'node:test';
import { deflateSync } from 'node:zlib';
import express from 'express';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { registerRawImportRoute } from '../server/raw-import.ts';
import { AutomationScheduler } from '../services/automation/scheduler.ts';
import {
  NewsPipeline,
  newsCandidateDirectory,
  organizeType,
  type NewsCandidate,
} from '../services/automation/pipeline/service.ts';
import { OpenAiCompatibleProvider } from '../services/llm/provider.ts';
import { NewsService } from '../services/news/service.ts';
import type { NewsItem } from '../services/news/types.ts';
import { AssetStore } from '../services/raw/assets.ts';
import { RawIngestPipeline, type RawNoteResponse, type RawPipelineStatus } from '../services/raw/ingest-pipeline.ts';
import type { NoteFact, StoredNote } from '../services/raw/notes.ts';
import { PdfPageService } from '../services/raw/pdf-pages.ts';
import { RawStateStore } from '../services/raw/state.ts';
import { RawStore, type RawInput, type RawRecord } from '../services/raw/store.ts';
import { WikiSearchIndexer } from '../services/search/indexer.ts';
import { RecoveryRegistry } from '../services/storage/recovery.ts';
import { WikiStore } from '../services/wiki/store.ts';
import { newsRawFixture } from './support/news-raw-fixture.ts';

const sha = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
const saveMetadata = { title: 'WK02 虚构资料', sourceType: 'article', sourceName: '隔离测试' } as const;
const facts = [
  '渠道试点首次订货最低金额为 18,600 元。',
  '仓库冷藏试点将损耗率降到 2.7%。',
  '返利结算日期为 12 月 21 日。',
] as const;
const rootPrefix = 'aipm-wk02-';
const fixtureDir = path.join(import.meta.dirname, 'fixtures', 'b03');

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function eventually<T>(read: () => Promise<T | undefined> | T | undefined, label = '状态未更新'): Promise<T> {
  const until = Date.now() + 25_000;
  while (Date.now() < until) {
    const value = await read();
    if (value !== undefined) return value;
    await delay(35);
  }
  return assert.fail(label);
}

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

function responseContent(text: string) {
  const quotes = facts.filter((fact) => text.includes(fact));
  const entries = (
    quotes.length
      ? quotes
      : [
          text
            .split('\n')
            .find((line) => line.trim())
            ?.trim()
            .slice(0, 100) ?? '',
        ]
  )
    .filter(Boolean)
    .map((quote, i) => ({ id: 'fact' + i, quote, text: quote, start: text.indexOf(quote) }));
  const factIds = entries.map(({ id }) => id);
  return {
    facts: entries,
    organizedSections: [{ title: '来源整理', text: '渠道与库存简报', factIds }],
    inferences: ['可以进一步比较不同区域。'],
    openQuestions: ['样本是否覆盖所有经销商？'],
    candidates: factIds.length
      ? [
          {
            title: '门店补货',
            type: 'business_process',
            category: '渠道',
            summary: '来源中的补货资料。',
            factIds,
          },
        ]
      : [],
  };
}

type Call = {
  model: string;
  stage: string;
  system?: string;
  responseFormat?: string;
  segmentIndex?: number;
  text?: string;
  page?: number;
  image?: boolean;
  rawFragments?: Array<{ rawId: string; start: number; quote: string }>;
};
type MockResult = { content?: unknown; failure?: number; wait?: Promise<void>; finishReason?: string | null };

async function loopback(t: TestContext) {
  const calls: Call[] = [];
  let override: ((call: Call) => MockResult | undefined) | undefined;
  const server = createServer(async (req, res) => {
    try {
      const bytes: Buffer[] = [];
      for await (const data of req) bytes.push(data);
      const wire = JSON.parse(Buffer.concat(bytes).toString('utf8'));
      assert.equal(req.url, '/v1/chat/completions');
      const content = wire.messages.find((message: { role: string }) => message.role === 'user').content;
      const text = Array.isArray(content) ? content.find(({ type }) => type === 'text').text : content;
      const payload = JSON.parse(text);
      const call: Call = {
        stage: payload.stage ?? 'knowledge_answer',
        model: wire.model,
        system: wire.messages.find((message: { role: string }) => message.role === 'system')?.content,
        responseFormat: wire.response_format?.type,
        segmentIndex: payload.segmentIndex,
        text: payload.text,
        page: payload.page,
        rawFragments: payload.rawFragments,
        image: Array.isArray(content) && content.some(({ type }) => type === 'image_url'),
      };
      calls.push(call);
      const controlled = override?.(call);
      await controlled?.wait;
      res.setHeader('Content-Type', 'application/json');
      if (controlled?.failure) {
        res.statusCode = controlled.failure;
        res.end(JSON.stringify({ error: { message: 'synthetic failure' } }));
        return;
      }
      let result = controlled?.content;
      if (!result && call.stage === 'raw_note_segment') result = responseContent(call.text!);
      if (!result && call.stage === 'pdf_page_understanding') {
        assert.ok(call.image);
        const blank = call.page === 3;
        result = {
          blank,
          content: blank ? '' : '扫描页 ' + call.page + ' 的试点销量为 120 件。',
          visuals: '',
          inference: blank ? '' : '可能需要核对销量口径。',
          questions: blank ? [] : ['订单是否含退货？'],
          topics: blank
            ? []
            : [
                {
                  title: '试点销量',
                  type: 'metric',
                  category: '销量',
                  summary: '试点销量为 120 件。',
                  basedOn: ['content'],
                },
              ],
        };
      }
      if (!result && call.rawFragments) {
        const fragment = call.rawFragments.find(({ quote }) => quote.includes(facts[0]));
        const citations = fragment
          ? [
              {
                id: 'c0',
                kind: 'raw',
                recordId: fragment.rawId,
                quote: facts[0],
                start: fragment.start + fragment.quote.indexOf(facts[0]),
              },
            ]
          : [];
        result = {
          version: 1,
          citations,
          needsRaw: [],
          sections: fragment
            ? [{ kind: 'fact', text: facts[0], citationIds: ['c0'] }]
            : [{ kind: 'insufficient', text: '没有足够依据。', citationIds: [] }],
        };
      }
      assert.ok(result, 'unexpected Provider request: ' + call.stage);
      res.end(
        JSON.stringify({
          choices: [
            {
              finish_reason: controlled?.finishReason === undefined ? 'stop' : controlled.finishReason,
              message: { content: JSON.stringify(result) },
            },
          ],
          usage: { prompt_tokens: 15, completion_tokens: 18 },
        }),
      );
    } catch (error) {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: { message: String(error) } }));
    }
  });
  const port = await listen(server);
  t.after(() => close(server));
  return {
    url: 'http://127.0.0.1:' + port + '/v1',
    calls,
    control: (fn?: typeof override) => {
      override = fn;
    },
  };
}

function requestAt(base: string) {
  return async <T>(url: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => {
    const response = await fetch(base + url, {
      method,
      signal: AbortSignal.timeout(12_000),
      ...(body instanceof FormData
        ? { body }
        : body === undefined
          ? {}
          : {
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            }),
    });
    return { status: response.status, bytes: response.headers.get('Content-Type'), json: (await response.json()) as T };
  };
}

async function product(t: TestContext, root: string, baseUrl?: string) {
  const portProbe = createServer();
  const port = await listen(portProbe);
  await close(portProbe);
  const base = 'http://127.0.0.1:' + port;
  let child: ChildProcess | undefined;
  const stop = async () => {
    const process = child;
    if (!process || process.exitCode !== null || process.signalCode !== null) return;
    const exit = once(process, 'exit');
    process.kill();
    await exit;
  };
  t.after(stop);
  const start = async () => {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !/^(?:FMCG_LLM_|EMBEDDING_|FMCG_NEWS_|FMCG_SCANNED_PDF_|SEARCH_ENGINE$)/iu.test(key),
      ),
    );
    child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
      cwd: path.resolve(import.meta.dirname, '..'),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...env,
        FMCG_DATA_DIR: root,
        FMCG_PORT: String(port),
        FMCG_LLM_CONFIG_FILE: path.join(root, 'absent.env'),
        SEARCH_ENGINE: 'sqlite_fts',
        ...(baseUrl
          ? {
              FMCG_LLM_BASE_URL: baseUrl,
              FMCG_LLM_API_KEY: 'wk02-loopback-fixture-only',
              FMCG_LLM_MODEL: 'local-heavy',
              FMCG_LLM_LIGHT_MODEL: 'local-light',
            }
          : {}),
      },
    });
    let logs = '';
    child.stderr?.on('data', (data) => {
      logs += String(data);
    });
    child.stdout?.on('data', (data) => {
      logs += String(data);
    });
    await eventually(() => {
      if (child?.exitCode !== null) throw new Error(logs || 'product child exited');
      return logs.includes('FMCG AI PM Workspace API:') ? true : undefined;
    }, 'product startup timed out');
  };
  const request = requestAt(base);
  const status = async (id: string) => {
    const response = await request<RawPipelineStatus>('/api/raw/' + id + '/pipeline');
    assert.equal(response.status, 200, JSON.stringify(response.json));
    return response.json;
  };
  const note = async (id: string) => {
    const response = await request<RawNoteResponse>('/api/raw/' + id + '/note');
    assert.equal(response.status, 200, JSON.stringify(response.json));
    return response.json;
  };
  const wait = (id: string, state: RawPipelineStatus['noteStatus']) =>
    eventually(async () => {
      const view = await status(id);
      return view.noteStatus === state ? view : undefined;
    }, 'product note did not reach ' + state);
  const makeRaw = async (
    body: string,
    extra: Partial<RawInput> & { localOnly?: boolean; autoOrganize?: boolean } = {},
  ) => {
    const response = await request<RawRecord>('/api/raw', { ...saveMetadata, body, ...extra });
    assert.equal(response.status, 201, JSON.stringify(response.json));
    return response.json;
  };
  await start();
  return { request, status, note, wait, makeRaw, start, stop };
}

function rawPath(root: string, folder: string, id: string) {
  return path.join(root, 'knowledge', 'raw', folder, id + '.md');
}
const pipelinePath = (root: string, id: string) => path.join(root, 'state', 'raw-ingest-pipeline', id + '.json');
const notePath = (root: string, id: string) => path.join(root, 'state', 'raw-notes', id + '.json');

async function rawFile<T>(
  request: ReturnType<typeof requestAt>,
  name: string,
  bytes: Buffer,
  fields: Record<string, string> = {},
) {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(bytes)]), name);
  form.append('metadata', JSON.stringify(saveMetadata));
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  const response = await request<T>('/api/raw/import', form);
  assert.equal(response.status, 201, JSON.stringify(response.json));
  return response.json;
}

function scannedPdf(pageCount: number) {
  // Real PDF image XObject repeated on each page except the intentionally blank third page.
  const image = deflateSync(Buffer.from([20, 70, 100, 250, 240, 10, 150, 20, 40, 40, 40, 40]));
  const stream = (data: Buffer, attributes = '') =>
    Buffer.concat([
      Buffer.from('<< /Length ' + data.length + attributes + ' >>\nstream\n'),
      data,
      Buffer.from('\nendstream'),
    ]);
  const objects: Array<Buffer | string> = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' +
      pageCount +
      ' /Kids [' +
      Array.from({ length: pageCount }, (_, index) => 4 + index * 2 + ' 0 R').join(' ') +
      '] >>',
    stream(
      image,
      ' /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode',
    ),
  ];
  for (let page = 1; page <= pageCount; page++)
    objects.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /XObject << /Scan 3 0 R >> >> /Contents ' +
        (3 + 2 * page) +
        ' 0 R >>',
      stream(Buffer.from(page === 3 ? '' : 'q 80 0 0 80 10 10 cm /Scan Do Q')),
    );
  const chunks = [Buffer.from('%PDF-1.7\n')];
  const offsets = [0];
  let size = chunks[0].length;
  objects.forEach((value, index) => {
    offsets.push(size);
    const object = Buffer.concat([Buffer.from(index + 1 + ' 0 obj\n'), Buffer.from(value), Buffer.from('\nendobj\n')]);
    chunks.push(object);
    size += object.length;
  });
  chunks.push(
    Buffer.from(
      'xref\n0 ' +
        offsets.length +
        '\n0000000000 65535 f \n' +
        offsets
          .slice(1)
          .map((offset) => String(offset).padStart(10, '0') + ' 00000 n \n')
          .join('') +
        'trailer\n<< /Root 1 0 R /Size ' +
        offsets.length +
        ' >>\nstartxref\n' +
        size +
        '\n%%EOF\n',
    ),
  );
  return Buffer.concat(chunks);
}

test('WK02-A01/A02/A03/A08/A10 JSON paste, capture, DOCX, text PDF, batch, local only and HTTP compatibility', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), rootPrefix));
  const root = path.join(dir, 'workspace');
  const upstream = await loopback(t);
  const service = await product(t, root, upstream.url);
  t.after(async () => {
    await service.stop();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const wikiDir = path.join(root, 'knowledge', 'wiki');
  const wikiBefore = await readdir(wikiDir);
  assert.deepEqual((await service.request('/api/raw/pipeline')).json, { items: [] });

  const firstRun = gate();
  t.after(firstRun.resolve);
  upstream.control(({ stage }) => (stage === 'raw_note_segment' ? { wait: firstRun.promise } : undefined));
  const raw = await service.makeRaw(facts[0] + '\n与门店沟通。\n', { sourceType: 'note' });
  await service.wait(raw.id, 'running');
  const duplicate = await service.makeRaw(raw.body.replace(/\n/gu, '\r\n'), { title: '换行方言', sourceType: 'note' });
  assert.equal((await service.status(duplicate.id)).noteStatus, 'queued');
  await eventually(() => (upstream.calls.length === 1 ? true : undefined));
  firstRun.resolve();
  upstream.control();
  await service.wait(raw.id, 'ready');
  await service.wait(duplicate.id, 'ready');
  assert.notEqual(duplicate.id, raw.id);
  assert.notEqual(duplicate.bodySha256, raw.bodySha256);
  assert.equal(upstream.calls.length, 1);
  assert.equal(upstream.calls[0].model, 'local-light');
  for (const item of [raw, duplicate]) {
    const { note, status } = await service.note(item.id);
    assert.equal(status.strategy, 'light');
    assert.equal(status.wikiMaintenanceStatus, 'disabled_mode');
    assert.equal(status.indexStatus.ftsStatus, 'ready');
    assert.equal(note?.id, item.id);
    assert.equal(note?.facts[0].quote, facts[0]);
    assert.ok(note?.organizedSections.length && note.inferences.length && note.openQuestions.length);
    assert.equal(note?.candidates[0].scope.confirmed, false);
    assert.equal(note?.candidates[0].factIds[0], note?.facts[0].id);
  }
  const same = await service.makeRaw(raw.body, { sourceType: 'note' });
  await service.wait(same.id, 'ready');
  assert.equal(upstream.calls.length, 1);

  const article =
    facts[1] +
    '\n\n' +
    Array.from({ length: 60 }, (_, i) => '第 ' + (i + 1) + ' 家门店的正文材料按区域和业态独立统计。').join('\n');
  const paste = await service.request<{ kind: string; raw: RawRecord }>('/api/raw/import', {
    metadata: saveMetadata,
    body: article,
  });
  assert.equal(paste.status, 201);
  assert.equal(paste.json.kind, 'paste');
  assert.equal(paste.json.raw.body, article);
  assert.equal((await service.wait(paste.json.raw.id, 'ready')).strategy, 'standard');
  assert.equal(upstream.calls[1].model, 'local-heavy');
  const nearDuplicate = await service.makeRaw(article.replace('第 3 家', '第 303 家'));
  assert.equal((await service.wait(nearDuplicate.id, 'ready')).strategy, 'light');
  assert.equal(upstream.calls[2].model, 'local-light');
  const exactArticle = await service.makeRaw(article);
  assert.equal((await service.wait(exactArticle.id, 'ready')).strategy, 'standard');
  assert.equal(upstream.calls.length, 3);

  const form = new FormData();
  form.append('metadata', JSON.stringify({ sourceName: '批量测试', sourceType: 'report' }));
  const names = ['zh-report.docx', 'zh-report.pdf', 'broken.pdf'];
  const original = await Promise.all(names.map((name) => readFile(path.join(fixtureDir, name))));
  original.forEach((bytes, index) => form.append('files', new Blob([new Uint8Array(bytes)]), names[index]));
  const batch = await service.request<{ kind: string; items: Array<{ raw?: RawRecord; error?: { code: string } }> }>(
    '/api/raw/import',
    form,
  );
  assert.equal(batch.status, 207, JSON.stringify(batch.json));
  assert.equal(batch.json.kind, 'batch');
  assert.ok(batch.json.items[2].error);
  for (const [index, item] of batch.json.items.slice(0, 2).entries()) {
    assert.ok(item.raw);
    const raw = item.raw;
    assert.equal(raw.assetSha256, sha(original[index]));
    assert.ok(raw.body.trim());
    await service.wait(raw.id, 'ready');
    const { note } = await service.note(raw.id);
    assert.equal(note?.facts[0].source, 'raw');
    assert.ok(
      note?.facts[0].source === 'raw' && note.facts[0].quote === raw.body.slice(note.facts[0].start, note.facts[0].end),
    );
    if (index === 1) {
      assert.equal(note?.facts[0].pageNumber, 1);
      assert.ok(note?.coverage.textLayerPages?.covered.includes(1));
      const modified = await service.request<RawRecord>(
        '/api/raw/' + raw.id + '/body',
        {
          body: '人工换版 ' + facts[2],
          expectedBodyRevision: 0,
          expectedBodySha256: raw.bodySha256,
        },
        'PATCH',
      );
      assert.equal(modified.status, 200);
      const stale = await service.note(raw.id);
      assert.equal(stale.status.bodyRevision, 1);
      assert.equal(stale.note?.stale, true);
      assert.deepEqual(stale.note?.facts, []);
      const oldQuote = note!.facts[0].quote;
      const onDisk = await readFile(notePath(root, raw.id), 'utf8');
      const persisted = JSON.parse(onDisk) as StoredNote;
      assert.equal(persisted.stale, true);
      assert.equal(persisted.rawId, raw.id);
      assert.equal(persisted.bodySha256, raw.bodySha256);
      assert.equal(persisted.bodyRevision, 0);
      assert.deepEqual(persisted.parts, []);
      assert.ok(!onDisk.includes(oldQuote));
      const archiveFile = path.join(dir, 'redacted-note.json');
      await exportWorkspace(root, archiveFile);
      const archive = JSON.parse(await readFile(archiveFile, 'utf8')) as {
        files: Array<{ path: string; base64: string }>;
      };
      const savedNote = archive.files.find(({ path }) => path === 'state/raw-notes/' + raw.id + '.json');
      assert.ok(savedNote);
      assert.equal(Buffer.from(savedNote.base64, 'base64').toString('utf8'), onDisk);
    }
  }

  const beforeLocal = upstream.calls.length;
  const capture = new FormData();
  for (const [key, value] of Object.entries({ ...saveMetadata, body: '单独本地索引 ' + facts[2], localOnly: 'true' }))
    capture.append(key, value);
  const local = await service.request<RawRecord>('/api/raw', capture);
  assert.equal(local.status, 201, JSON.stringify(local.json));
  assert.equal((await service.status(local.json.id)).noteStatus, 'local_only');
  assert.equal((await service.status(local.json.id)).indexStatus.ftsStatus, 'ready');
  const localScan = await rawFile<{ raw: RawRecord }>(service.request, 'local.pdf', scannedPdf(2), {
    localOnly: 'true',
  });
  assert.equal((await service.status(localScan.raw.id)).noteStatus, 'local_only');
  assert.deepEqual((await service.status(localScan.raw.id)).pdfScan?.unprocessedPages, [1, 2]);
  assert.equal((await service.request('/api/raw/' + localScan.raw.id + '/pipeline/continue-pdf', {})).status, 409);
  assert.equal((await service.request('/api/raw/' + local.json.id + '/pipeline/retry', { stage: 'note' })).status, 409);
  const optedOut = await service.makeRaw('显式暂不自动整理', { autoOrganize: false });
  assert.equal((await service.status(optedOut.id)).noteStatus, 'idle');
  const ordinaryMeeting = await service.makeRaw('会议分类也不默认外发', { sourceType: 'meeting' });
  assert.equal((await service.status(ordinaryMeeting.id)).noteStatus, 'local_only');
  assert.equal(upstream.calls.length, beforeLocal);

  const forbiddenOption = await service.request('/api/raw', { ...saveMetadata, body: '假选项', localOnly: 'true' });
  assert.equal(forbiddenOption.status, 400);
  const forbiddenOrigin = await service.request('/api/raw/import', {
    metadata: saveMetadata,
    body: '不得采纳外部来源标识',
    origin: { kind: 'bad' },
  });
  assert.equal(forbiddenOrigin.status, 403);
  assert.equal(upstream.calls.length, beforeLocal);
  assert.equal((await service.request('/api/raw/' + randomUUID() + '/note')).status, 404);
  const home = await service.request<{ items: Array<{ kind: string }> }>('/api/home/actions');
  assert.ok(!home.json.items.some(({ kind }) => kind === 'draft'));
  assert.deepEqual(await readdir(wikiDir), wikiBefore);

  const concurrentFailure = gate();
  t.after(concurrentFailure.resolve);
  const failingBody = '重复提交的测试资料，模拟同一允许输入的失败。';
  const countFailedInput = () => upstream.calls.filter(({ text }) => text === failingBody).length;
  upstream.control(({ text }) =>
    text === failingBody ? { wait: concurrentFailure.promise, failure: 500 } : undefined,
  );
  const failing = await service.makeRaw(failingBody);
  await eventually(() => (countFailedInput() === 1 ? true : undefined));
  const equivalentFailure = await service.makeRaw(failingBody);
  assert.equal((await service.status(equivalentFailure.id)).noteStatus, 'queued');
  concurrentFailure.resolve();
  await service.wait(failing.id, 'failed');
  await service.wait(equivalentFailure.id, 'failed');
  assert.equal(countFailedInput(), 1);
  const laterDuplicate = await service.makeRaw(failingBody);
  const laterStatus = await service.wait(laterDuplicate.id, 'failed');
  assert.deepEqual(laterStatus.availableActions, ['retry_note']);
  assert.equal(countFailedInput(), 1);
  upstream.control();
  assert.equal((await service.request('/api/raw/' + laterDuplicate.id + '/pipeline/retry', {})).status, 202);
  await service.wait(laterDuplicate.id, 'ready');
  assert.equal(countFailedInput(), 2);

  const deleted = await service.request('/api/raw/' + raw.id, undefined, 'DELETE');
  assert.equal(deleted.status, 200);
  for (const file of [notePath(root, raw.id), pipelinePath(root, raw.id)])
    await assert.rejects(readFile(file), { code: 'ENOENT' });
  assert.equal((await service.request('/api/raw/' + raw.id + '/note')).status, 404);
});

test('WK02-A08 one canonical tier and two requests at the LF/CRLF threshold in either order and concurrently', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), rootPrefix));
  const upstream = await loopback(t);
  const service = await product(t, root, upstream.url);
  t.after(async () => {
    await service.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  for (const [marker, firstCRLF, concurrent] of [
    ['甲', false, false],
    ['乙', true, false],
    ['丙', false, true],
  ] as const) {
    const lf = (marker + facts[0]).padEnd(14_999, marker) + '\n' + facts[2].padEnd(15_000, marker);
    const crlf = lf.replace('\n', '\r\n');
    assert.equal(lf.length, 30_000);
    assert.equal(crlf.length, 30_001);
    const before = upstream.calls.length;
    const firstRun = gate();
    t.after(firstRun.resolve);
    if (concurrent)
      upstream.control(({ segmentIndex }) => (segmentIndex === 0 ? { wait: firstRun.promise } : undefined));
    const first = await service.makeRaw(firstCRLF ? crlf : lf, { sourceType: 'report' });
    if (concurrent) await eventually(() => (upstream.calls.length === before + 1 ? true : undefined));
    else await service.wait(first.id, 'ready');
    const second = await service.makeRaw(firstCRLF ? lf : crlf, { sourceType: 'report' });
    if (concurrent) assert.equal((await service.status(second.id)).noteStatus, 'queued');
    upstream.control();
    firstRun.resolve();
    for (const raw of [first, second]) {
      const ready = await service.wait(raw.id, 'ready');
      assert.equal(ready.strategy, 'standard');
      assert.equal(ready.segments?.completed, 2);
      const { note } = await service.note(raw.id);
      assert.ok(note);
      assert.equal(note.segments.length, 2);
      assert.equal(note.facts[1].quote, facts[2]);
      assert.equal(note.facts[1].source, 'raw');
      assert.equal(note.facts[1].start, raw.body.indexOf(facts[2]));
    }
    assert.deepEqual(
      upstream.calls.slice(before).map(({ segmentIndex }) => segmentIndex),
      [0, 1],
    );
    assert.deepEqual(
      (await service.note(first.id)).note?.segments.map(({ fingerprint }) => fingerprint),
      (await service.note(second.id)).note?.segments.map(({ fingerprint }) => fingerprint),
    );
  }
});

test('WK02-A07/A08 empty model output fails a nonempty note and repeated partial imports only retry on request', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), rootPrefix));
  const upstream = await loopback(t);
  const service = await product(t, root, upstream.url);
  t.after(async () => {
    await service.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const empty = { facts: [], organizedSections: [], inferences: [], openQuestions: [], candidates: [] };
  upstream.control(() => ({ content: empty }));
  const raw = await service.makeRaw('非空内容明确销售为三百元。');
  const failed = await service.wait(raw.id, 'failed');
  assert.equal(failed.error?.code, 'RAW_NOTE_EMPTY_OUTPUT');
  assert.equal(failed.indexStatus.ftsStatus, 'ready');
  assert.deepEqual(failed.availableActions, ['retry_note']);
  assert.equal((await service.note(raw.id)).note, null);
  upstream.control();
  assert.equal((await service.request('/api/raw/' + raw.id + '/pipeline/retry', { stage: 'note' })).status, 202);
  await service.wait(raw.id, 'ready');
  assert.equal(upstream.calls.length, 2);

  // An already completed segment of the equivalent source stays reusable across a restart.
  const body = facts[0].padEnd(14_999, '销') + '\n' + facts[2];
  upstream.control(({ segmentIndex }) => (segmentIndex === 1 ? { failure: 400 } : undefined));
  const partial = await service.makeRaw(body);
  await service.wait(partial.id, 'partial');
  assert.equal(upstream.calls.length, 4);
  await service.stop();
  await service.start();
  const duplicate = await service.makeRaw(body);
  const reused = await service.wait(duplicate.id, 'partial');
  assert.equal(reused.segments?.completed, 1);
  assert.equal(reused.segments?.failed, 1);
  assert.deepEqual(reused.availableActions, ['retry_note']);
  assert.equal(upstream.calls.length, 4);
  upstream.control();
  assert.equal((await service.request('/api/raw/' + duplicate.id + '/pipeline/retry', { stage: 'note' })).status, 202);
  await service.wait(duplicate.id, 'ready');
  assert.deepEqual(
    upstream.calls.slice(4).map(({ segmentIndex }) => segmentIndex),
    [1],
  );
});

test('WK03-TUNE note organization keeps exact facts and drops invalid entries without losing the segment', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), rootPrefix));
  const upstream = await loopback(t);
  const service = await product(t, root, upstream.url);
  t.after(async () => {
    await service.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const exact = '门店每周盘点。\n盘点后核对差异。';
  upstream.control(() => ({
    content: {
      facts: [
        { id: 'bad', text: '无依据', quote: '未出现在原文。' },
        { id: 'ok', text: '每周盘点并核对差异。', quote: exact },
        { id: 'ok', text: '重复 ID', quote: '门店每周盘点。' },
        { id: 'incomplete', quote: '门店每周盘点。' },
      ],
      organizedSections: [
        { title: '库存', text: '盘点', factIds: ['ok', 'bad'] },
        { title: '无依据', text: '误报', factIds: ['bad'] },
      ],
      candidates: [
        { title: '库存管理', type: 'business_process', category: '库存', summary: '核对差异', factIds: ['ok', 'bad'] },
        { title: '异常类型', type: 'bad', category: '库存', summary: '无依据', factIds: ['ok'] },
      ],
      openQuestions: ['哪些门店参与？', '  ', null],
    },
  }));
  const raw = await service.makeRaw(exact.replace('\n', '\r\n'));
  await service.wait(raw.id, 'ready');
  const note = (await service.note(raw.id)).note!;
  assert.equal(upstream.calls[0].responseFormat, 'json_object');
  assert.equal(note.facts.length, 1);
  const [fact] = note.facts;
  assert.equal(fact.source, 'raw');
  if (fact.source === 'raw') assert.equal(fact.quote, raw.body.slice(fact.start, fact.end));
  assert.equal(fact.quote, raw.body);
  assert.deepEqual(
    note.organizedSections.map(({ factIds }) => factIds),
    [[fact.id]],
  );
  assert.deepEqual(
    note.candidates.map(({ factIds }) => factIds),
    [[fact.id]],
  );
  assert.deepEqual(note.inferences, []);
  assert.deepEqual(note.openQuestions, ['哪些门店参与？']);

  upstream.control(() => ({ content: { facts: [{ id: 'bad', text: '异常', quote: '该引文不存在。' }] } }));
  const invalid = await service.makeRaw('供应商每月提供合同。');
  assert.equal((await service.wait(invalid.id, 'failed')).error?.code, 'RAW_NOTE_INVALID');
  assert.equal((await service.note(invalid.id)).note, null);
});

test('WK03-TUNE final overlong segment lists keep the first 48 entries with exact citations', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), rootPrefix));
  const upstream = await loopback(t);
  const service = await product(t, root, upstream.url);
  t.after(async () => {
    await service.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const facts = Array.from({ length: 50 }, (_, i) => ({
    id: `f${i}`,
    text: `盘点 ${i}`,
    quote: `📦记录 ${i}。\n已盘点。`,
  }));
  const content = {
    facts,
    organizedSections: facts.map(({ id, text }) => ({ title: text, text, factIds: [id] })),
    candidates: facts.map(({ id, text }) => ({
      title: text,
      type: 'concept',
      category: '渠道',
      summary: text,
      factIds: [id],
    })),
    inferences: facts.map(({ text }) => `推断 ${text}`),
    openQuestions: facts.map(({ text }) => `核对 ${text}？`),
  };
  assert.ok(Buffer.byteLength(JSON.stringify(content)) < 16 * 1024);
  upstream.control(() => ({ content }));
  const crlfQuote = (quote: string) => quote.replaceAll('\n', '\r\n');
  const raw = await service.makeRaw(facts.map(({ quote }) => crlfQuote(quote)).join('\r\n\r\n'), {
    sourceType: 'report',
  });
  const status = await service.wait(raw.id, 'ready');
  assert.equal(status.segments?.total, 1);
  assert.equal(upstream.calls.length, 1);
  const note = (await service.note(raw.id)).note!;
  assert.equal(note.facts.length, 48);
  for (const [i, fact] of note.facts.entries()) {
    assert.equal(fact.quote, crlfQuote(facts[i].quote));
    assert.equal(fact.source, 'raw');
    if (fact.source === 'raw') assert.equal(fact.quote, raw.body.slice(fact.start, fact.end));
  }
  const expectedReferences = note.facts.map(({ id }) => [id]);
  assert.deepEqual(
    note.organizedSections.map(({ factIds }) => factIds),
    expectedReferences,
  );
  assert.deepEqual(
    note.candidates.map(({ factIds }) => factIds),
    expectedReferences,
  );
  assert.deepEqual(note.inferences, content.inferences.slice(0, 48));
  assert.deepEqual(note.openQuestions, content.openQuestions.slice(0, 48));
  assert.match(upstream.calls[0].system ?? '', /每段聚焦提炼最关键的 5–20 条不重复事实/u);
});

test('WK03-TUNE Round 2 a valid JSON note requires a stop finish reason', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), rootPrefix));
  const upstream = await loopback(t);
  const service = await product(t, root, upstream.url);
  t.after(async () => {
    await service.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  for (const [index, finishReason] of [null, 'unexpected_finish', 'tool_calls', 'length'].entries()) {
    upstream.control(() => ({ finishReason }));
    const raw = await service.makeRaw(`门店每周盘点第 ${index + 1} 类商品。`);
    const status = await eventually(async () => {
      const current = await service.status(raw.id);
      return ['failed', 'ready'].includes(current.noteStatus) ? current : undefined;
    });
    assert.equal(status.error?.code, 'RAW_NOTE_INVALID', String(finishReason));
    assert.equal((await service.note(raw.id)).note, null);
  }
  upstream.control(() => ({ finishReason: 'stop' }));
  const valid = await service.makeRaw('门店提供盘点签收记录。');
  assert.equal((await service.wait(valid.id, 'ready')).noteStatus, 'ready');
});

test('WK03-TUNE deep note segments accept JSON above 16 KiB within the 32 KiB limit', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), rootPrefix));
  const upstream = await loopback(t);
  const service = await product(t, root, upstream.url);
  t.after(async () => {
    await service.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  upstream.control(({ text }) => {
    const quote = text!.trim().slice(0, 32);
    const content = {
      facts: [{ id: 'f', text: quote, quote, start: text!.indexOf(quote) }],
      openQuestions: ['问'.repeat(8_000)],
    };
    const bytes = Buffer.byteLength(JSON.stringify(content));
    assert.ok(bytes > 16 * 1024 && bytes < 32 * 1024);
    return { content };
  });
  const raw = await service.makeRaw('周度库存盘点与差异复核。\n\n'.repeat(2_600), { sourceType: 'report' });
  const status = await service.wait(raw.id, 'ready');
  assert.equal(status.strategy, 'deep');
  assert.ok(status.segments && status.segments.total > 1);
  assert.equal(status.segments.completed, status.segments.total);
  assert.equal(upstream.calls.length, status.segments.total);
  assert.ok(upstream.calls.every(({ responseFormat }) => responseFormat === 'json_object'));
  for (const fact of (await service.note(raw.id)).note!.facts) {
    assert.equal(fact.source, 'raw');
    if (fact.source === 'raw') assert.equal(fact.quote, raw.body.slice(fact.start, fact.end));
  }
});

test('WK02-A04–A08 long UTF-16 quote coordinates, first-question retrieval, failed-only retry and crash restart', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), rootPrefix));
  const upstream = await loopback(t);
  const service = await product(t, root, upstream.url);
  t.after(async () => {
    await service.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const block = (i: number) =>
    '# 第 ' +
    (i + 1) +
    ' 部分\r\n' +
    facts[i] +
    '\r\n\r\n' +
    ('📦 区域统计与商品补货频率记录。'.repeat(50) + '\r\n\r\n').repeat(14);
  const body = [0, 1, 2].map(block).join('\r\n');
  assert.ok(body.length > 30_000);
  const first = gate();
  const second = gate();
  const third = gate();
  t.after(() => {
    first.resolve();
    second.resolve();
    third.resolve();
  });
  let blockedSecond = false;
  upstream.control((call) => {
    if (call.stage !== 'raw_note_segment') return;
    if (call.segmentIndex === 0) return { wait: first.promise };
    if (call.segmentIndex === 1 && !blockedSecond) {
      blockedSecond = true;
      return { wait: second.promise };
    }
    if (call.segmentIndex === 1) return { failure: 500 };
    if (call.segmentIndex === 2) return { wait: third.promise };
  });
  const raw = await service.makeRaw(body, { sourceType: 'report' });
  const rawBefore = await readFile(rawPath(root, 'reports', raw.id));
  const running = await service.wait(raw.id, 'running');
  assert.equal(running.strategy, 'deep');
  assert.equal(running.indexStatus.ftsStatus, 'ready');
  assert.ok(running.segments && running.segments.total >= 3);
  assert.ok(running.segments.missingRanges.every(({ globalStart, globalEnd }) => globalEnd - globalStart <= 30_000));
  const answer = await service.request<{ citations: Array<{ quote: string }> }>('/api/knowledge/answers', {
    requestId: randomUUID(),
    question: '渠道试点首次订货最低金额是多少？',
  });
  assert.equal(answer.status, 200, JSON.stringify(answer.json));
  assert.equal(answer.json.citations[0].quote, facts[0]);
  assert.equal((await service.note(raw.id)).note, null);
  first.resolve();
  await eventually(() => (blockedSecond ? true : undefined));
  assert.equal((await service.status(raw.id)).segments?.completed, 1);
  const checkpoint = JSON.parse(await readFile(notePath(root, raw.id), 'utf8')) as StoredNote;
  assert.ok(
    checkpoint.parts.some(
      (part) => 'segment' in part && part.segment.segmentIndex === 0 && part.status === 'completed',
    ),
  );

  await service.stop();
  second.resolve();
  await service.start();
  third.resolve();
  const partial = await service.wait(raw.id, 'partial');
  assert.equal(partial.failedStage, 'note');
  assert.equal(partial.segments?.failed, 1);
  assert.deepEqual(partial.availableActions, ['retry_note']);
  const missing = partial.segments!.missingRanges;
  assert.deepEqual(
    missing.map(({ segmentIndex }) => segmentIndex),
    [1],
  );
  const partialNote = (await service.note(raw.id)).note!;
  assert.equal(partialNote.id, raw.id);
  assert.deepEqual(partialNote.coverage.failedSegments, [1]);
  assert.ok(partialNote.facts.some(({ quote }) => quote === facts[0]));
  const notes = () => upstream.calls.filter(({ stage }) => stage === 'raw_note_segment');
  assert.equal(notes().filter(({ segmentIndex }) => segmentIndex === 0).length, 1);
  upstream.control();
  const before = notes().length;
  const retry = await service.request<RawPipelineStatus>('/api/raw/' + raw.id + '/pipeline/retry', { stage: 'note' });
  assert.equal(retry.status, 202, JSON.stringify(retry.json));
  await service.wait(raw.id, 'ready');
  assert.deepEqual(
    notes()
      .slice(before)
      .map(({ segmentIndex }) => segmentIndex),
    [1],
  );
  const { note } = await service.note(raw.id);
  assert.deepEqual(note?.coverage.missingRanges, []);
  assert.equal(note?.id, partialNote.id);
  for (const quote of facts) {
    const fact: NoteFact | undefined = note?.facts.find((entry) => entry.quote === quote);
    assert.ok(fact?.source === 'raw', quote);
    assert.equal(body.slice(fact.start, fact.end), quote);
    assert.equal(fact.start, body.indexOf(quote));
  }
  assert.deepEqual(await readFile(rawPath(root, 'reports', raw.id)), rawBefore);
  assert.deepEqual(await readdir(path.join(root, 'state', 'raw-notes')), [raw.id + '.json']);
});

test('WK02-A09 scanned PDF default cap, skipped blank, failed page retry and explicit continuation preserve originals', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), rootPrefix));
  const upstream = await loopback(t);
  const service = await product(t, root, upstream.url);
  t.after(async () => {
    await service.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  upstream.control(({ page }) => (page === 5 ? { failure: 502 } : undefined));
  const pdf = scannedPdf(12);
  const { raw, asset } = await rawFile<{ raw: RawRecord; asset: { storedFile: string } }>(
    service.request,
    'scan-12.pdf',
    pdf,
  );
  assert.equal(raw.pdf?.pageCount, 12);
  assert.equal(raw.body, '');
  const rawBytes = await readFile(rawPath(root, 'articles', raw.id));
  const rawAsset = path.join(root, 'knowledge', 'raw', 'assets', asset.storedFile);
  const partial = await service.wait(raw.id, 'partial');
  const pages = () => upstream.calls.map(({ page }) => page);
  assert.deepEqual(
    pages(),
    Array.from({ length: 10 }, (_, i) => i + 1),
  );
  assert.deepEqual(partial.pdfScan, {
    isScanned: true,
    pageCount: 12,
    autoCap: 10,
    recognizedPages: [1, 2, 4, 6, 7, 8, 9, 10],
    failedPages: [5],
    blankPages: [3],
    unprocessedPages: [11, 12],
  });
  assert.equal(partial.indexStatus.ftsStatus, 'empty_body');
  assert.equal(partial.failedStage, 'pdf_scan');
  assert.deepEqual(partial.availableActions, ['retry_pdf', 'continue_pdf']);
  assert.equal((await service.note(raw.id)).note?.coverage.pdfScan?.unprocessedPages.length, 2);
  upstream.control();
  const retry = await service.request('/api/raw/' + raw.id + '/pipeline/retry', { stage: 'pdf_scan' });
  assert.equal(retry.status, 202);
  await service.wait(raw.id, 'partial');
  assert.deepEqual(pages().slice(10), [5]);
  assert.equal((await service.request('/api/raw/' + raw.id + '/pipeline/continue-pdf', { pages: [13] })).status, 400);
  const next = await service.request('/api/raw/' + raw.id + '/pipeline/continue-pdf', { maxPages: 1 });
  assert.equal(next.status, 202);
  await service.wait(raw.id, 'partial');
  assert.deepEqual((await service.status(raw.id)).pdfScan?.unprocessedPages, [12]);
  assert.equal(
    (await service.request('/api/raw/' + raw.id + '/pipeline/continue-pdf', { pages: [10, 12] })).status,
    202,
  );
  await service.wait(raw.id, 'ready');
  const { note, status } = await service.note(raw.id);
  assert.deepEqual(pages().slice(10), [5, 11, 12]);
  assert.deepEqual(status.pdfScan?.unprocessedPages, []);
  assert.deepEqual(status.pdfScan?.failedPages, []);
  assert.deepEqual(status.pdfScan?.blankPages, [3]);
  assert.equal(note?.facts.length, 11);
  assert.equal(note?.candidates.length, 11);
  assert.ok(note?.candidates.every(({ type, factIds }) => type === 'metric' && factIds.length === 1));
  assert.ok(note?.facts.every((fact) => fact.source === 'pdf_scan' && fact.pageNumber > 0));
  assert.deepEqual(await readFile(rawAsset), pdf);
  assert.deepEqual(await readFile(rawPath(root, 'articles', raw.id)), rawBytes);
  const paused = await rawFile<{ raw: RawRecord }>(service.request, 'scan-auto-off.pdf', scannedPdf(1), {
    autoScannedPdfMaxPages: '0',
  });
  assert.equal((await service.status(paused.raw.id)).noteStatus, 'idle');
  assert.equal((await service.status(paused.raw.id)).pdfScan?.autoCap, 0);
  assert.equal(pages().length, 13);
});

test('WK02-A10 history and origin are fail-closed, missing model is safe, and backup preserves validated checkpoints', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), rootPrefix));
  const root = path.join(dir, 'original');
  const raws = new RawStore(root);
  await raws.initialize();
  const history = await raws.create({ ...saveMetadata, tags: [], body: '升级前的本地正文' });
  const meeting = randomUUID();
  await raws.createMeetingRegistration({
    id: meeting,
    title: '禁止外发',
    sourceName: '会议',
    tags: [],
    importedAt: new Date().toISOString(),
    body: '保密会议正文',
    origin: {
      kind: 'meeting',
      meeting_id: randomUUID(),
      import_id: randomUUID(),
      original_sha256: sha('fixture'),
      registered_confidentiality: 'Restricted',
      processing_policy: 'meeting_local_only',
    },
  });
  const malformed = await raws.create({ ...saveMetadata, tags: [], body: '畸形标记正文' });
  const badFile = rawPath(root, 'articles', malformed.id);
  const markdown = await readFile(badFile, 'utf8');
  await writeFile(badFile, markdown.replace(/^---\r?\n/u, '---\norigin: { kind: bad }\n'));
  const upstream = await loopback(t);
  const configured = await product(t, root, upstream.url);
  t.after(async () => {
    await configured.stop();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  assert.deepEqual((await configured.request('/api/raw/pipeline')).json, { items: [] });
  assert.deepEqual((await configured.status(history.id)).availableActions, []);
  assert.equal((await configured.status(history.id)).noteStatus, 'idle');
  assert.equal((await configured.request('/api/raw/' + history.id + '/pipeline/retry', {})).status, 409);
  for (const id of [meeting, malformed.id])
    for (const resource of ['pipeline', 'note']) {
      const result = await configured.request<{ error: { code: string } }>('/api/raw/' + id + '/' + resource);
      assert.equal(result.status, 403, JSON.stringify({ id, resource, result }));
      assert.equal(result.json.error.code, 'MEETING_SOURCE_RESTRICTED');
    }
  assert.equal(upstream.calls.length, 0);
  const ready = await configured.makeRaw('可备份 ' + facts[2]);
  await configured.wait(ready.id, 'ready');
  const idle = await configured.makeRaw('本地归档', { localOnly: true });
  const corruptId = randomUUID();
  await writeFile(notePath(root, corruptId), '{"contractVersion":1,"parts":[null]}');
  const recovery = await new RecoveryRegistry(root).scan();
  assert.deepEqual(
    recovery.items.map(({ kind, reason }) => [kind, reason]),
    [['raw-notes', 'shape']],
  );
  await rm(notePath(root, corruptId));
  const pending = gate();
  t.after(pending.resolve);
  const pendingBody = '归档中尚未整理的 Raw';
  upstream.control((call) => (call.text === pendingBody ? { wait: pending.promise } : undefined));
  const queued = await configured.makeRaw(pendingBody);
  await configured.wait(queued.id, 'running');
  await eventually(() => (upstream.calls.some(({ text }) => text === pendingBody) ? true : undefined));
  await configured.stop();
  pending.resolve();
  upstream.control();

  const readyState = await readFile(pipelinePath(root, ready.id));
  const readyNote = await readFile(notePath(root, ready.id));
  const backup = path.join(dir, 'backup.json');
  const restored = path.join(dir, 'restored');
  const transient = path.join(root, 'state', 'raw-notes', '.' + ready.id + '.json.test.tmp');
  await writeFile(transient, 'transient checkpoint fixture');
  await exportWorkspace(root, backup);
  await restoreWorkspace(backup, restored);
  assert.deepEqual(await readFile(notePath(restored, ready.id)), readyNote);
  assert.deepEqual(await readFile(pipelinePath(restored, ready.id)), readyState);
  assert.deepEqual(await readFile(pipelinePath(restored, idle.id)), await readFile(pipelinePath(root, idle.id)));
  assert.equal(
    JSON.parse(await readFile(pipelinePath(restored, queued.id), 'utf8')).error.code,
    'RAW_PIPELINE_RESTORED',
  );
  assert.equal((await new RecoveryRegistry(restored).scan()).items.length, 0);
  await assert.rejects(readFile(path.join(restored, path.relative(root, transient))), { code: 'ENOENT' });
  await assert.rejects(readFile(path.join(restored, 'state', 'search-index.sqlite')), { code: 'ENOENT' });
  const reopened = await product(t, restored, upstream.url);
  assert.equal((await reopened.status(queued.id)).noteStatus, 'failed');
  assert.equal((await reopened.status(ready.id)).noteStatus, 'ready');
  assert.equal(upstream.calls.length, 2);
  assert.equal((await reopened.request('/api/raw/' + queued.id + '/pipeline/retry', {})).status, 202);
  await reopened.wait(queued.id, 'ready');
  assert.equal(upstream.calls.length, 3);
  await reopened.stop();
  const noModel = await product(t, restored);
  const saved = await noModel.makeRaw('没有任何产品模型仍可保存与索引。');
  const skipped = await noModel.wait(saved.id, 'skipped_no_model');
  assert.equal(skipped.indexStatus.ftsStatus, 'ready');
  assert.deepEqual((await noModel.note(saved.id)).note, null);
  await noModel.stop();
});

test('WK02-A01/A02 loopback URL import and explicitly confirmed PIPE01 share the production start service', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), rootPrefix));
  const upstream = await loopback(t);
  const provider = async () =>
    new OpenAiCompatibleProvider({
      model: 'wk02-local',
      apiKey: 'wk02-loopback-fixture-only',
      baseUrl: upstream.url,
      source: 'env',
    });
  const raws = new RawStore(root);
  const index = new WikiSearchIndexer(root, undefined, raws);
  const wiki = new WikiStore(root, raws, undefined, index);
  const assets = new AssetStore(root);
  const states = new RawStateStore(root);
  const pdf = new PdfPageService({ root, raws, assets, provider });
  const ingest = new RawIngestPipeline({ raws, pdf, provider, withSourceLock: (work) => wiki.withLock(work) });
  await raws.initialize();
  await wiki.initialize();
  await index.reconcileOnStartup();
  await assets.initialize();
  await states.initialize();
  await ingest.initialize();
  const wikiBefore = await readdir(path.join(root, 'knowledge', 'wiki'));

  const web = createServer((_req, res) => res.end(facts[1]));
  const url = 'http://127.0.0.1:' + (await listen(web)) + '/article';
  const app = express();
  app.use(express.json());
  registerRawImportRoute(app, {
    store: raws,
    assets,
    ingest,
    readUrl: async (value) => ({
      body: await (await fetch(value)).text(),
      title: '回环网页',
      finalUrl: value,
      fetchedAt: new Date().toISOString(),
      parser: 'fixture_loopback',
      note: '隔离网页夹具',
    }),
  });
  const apiServer = createServer(app);
  const request = requestAt('http://127.0.0.1:' + (await listen(apiServer)));
  t.after(async () => {
    await ingest.stop();
    index.close();
    await close(apiServer);
    await close(web);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const response = await request<{ raw: RawRecord; kind: string }>('/api/raw/import', { metadata: { url } });
  assert.equal(response.status, 201, JSON.stringify(response.json));
  assert.equal(response.json.kind, 'url');
  assert.equal(response.json.raw.url, url);
  assert.equal(response.json.raw.urlImport?.finalUrl, url);
  assert.equal(response.json.raw.body, facts[1]);
  const urlNote = await ingest.settle(response.json.raw.id);
  assert.equal(urlNote.noteStatus, 'ready', JSON.stringify({ urlNote, calls: upstream.calls }));
  assert.equal(urlNote.indexStatus.ftsStatus, 'ready');

  const now = '2026-12-24T09:00:00.000Z';
  const date = now.slice(0, 10);
  const articles: NewsItem[] = [facts[2], '只保存资讯来源正文。'].map((excerpt, id) => ({
    id: 'item-' + id,
    title: '独立资讯 ' + id,
    sourceId: 'source-' + id,
    sourceName: '资讯夹具',
    url: 'https://wk02.example.test/' + id,
    publishedAt: date,
    fetchedAt: now,
    excerpt,
    evidenceKind: 'article_excerpt',
  }));
  const news = new NewsService({
    root,
    clock: () => new Date(now),
    rawStore: raws,
    rawSave: newsRawFixture,
    aiEnabled: false,
    providerFactory: provider,
    readSources: async () => ({ items: [], sources: [] }),
  });
  const legacy = () => assert.fail('WK02 used legacy draft extraction');
  const scheduler = new AutomationScheduler({
    root,
    tasks: [],
    authorizedTypes: [organizeType],
    clock: () => Date.parse(now),
    instance: { pid: 1, port: 0, mode: 'development', startedAt: now, hostname: 'wk02' },
  });
  const pipe = new NewsPipeline({
    root,
    news,
    wiki,
    states,
    clock: () => new Date(now),
    scheduler,
    ingest,
    withProvider: (work) => work(),
    runner: { start: legacy, readJob: legacy, waitForSettlement: legacy },
  });
  t.after(() => scheduler.stop());
  await scheduler.initialize();
  await pipe.initialize();
  const staged = await pipe.stageEdition({
    schemaVersion: 1,
    date,
    updatedAt: now,
    sections: {
      fmcg: { status: 'ready', attempt: 1, startedAt: now, sources: [], items: articles },
    },
  });
  assert.equal(upstream.calls.length, 1);
  const [withNote, saveOnly] = staged;
  const confirmation = {
    requestId: randomUUID(),
    candidateIds: [withNote.id],
    organize: true,
    mode: 'standard' as const,
  };
  await pipe.confirm(confirmation);
  await pipe.confirm(confirmation);
  await pipe.confirm({ ...confirmation, requestId: randomUUID(), candidateIds: [saveOnly.id], organize: false });
  await pipe.tick();
  const settled = await eventually(async () => {
    const { items } = await pipe.list(date);
    const ready = items.every(({ execution }) => execution?.phase === 'saved');
    if (items.some(({ execution }) => execution?.phase === 'organize_failed')) assert.fail(JSON.stringify(items));
    return ready ? items : undefined;
  });
  assert.equal((await ingest.status(settled[0].savedRawId!)).noteStatus, 'ready');
  assert.equal((await ingest.status(settled[1].savedRawId!)).noteStatus, 'idle');
  assert.equal((await states.get(settled[0].savedRawId!)).status, 'unprocessed');
  assert.equal(upstream.calls.length, 2);
  await pipe.tick();
  assert.equal(upstream.calls.length, 2);
  assert.deepEqual(await readdir(path.join(root, 'drafts')), []);
  assert.deepEqual(await readdir(path.join(root, 'knowledge', 'wiki')), wikiBefore);
});

test('WK02-A10 restored PIPE01 queues stay paused until each save or organization is explicitly retried', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), rootPrefix));
  const upstream = await loopback(t);
  const cleanups: Array<() => Promise<void>> = [];
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const now = '2026-12-24T09:00:00.000Z';
  const date = now.slice(0, 10);
  const legacy = () => assert.fail('WK02 used legacy draft extraction');
  const setup = async (root: string) => {
    const provider = async () =>
      new OpenAiCompatibleProvider({
        model: 'wk02-local',
        apiKey: 'wk02-loopback-fixture-only',
        baseUrl: upstream.url,
        source: 'env',
      });
    const raws = new RawStore(root);
    const index = new WikiSearchIndexer(root, undefined, raws);
    const wiki = new WikiStore(root, raws, undefined, index);
    const assets = new AssetStore(root);
    const states = new RawStateStore(root);
    const pdf = new PdfPageService({ root, raws, assets, provider });
    const ingest = new RawIngestPipeline({ raws, pdf, provider, withSourceLock: (work) => wiki.withLock(work) });
    const news = new NewsService({
      root,
      clock: () => new Date(now),
      rawStore: raws,
      rawSave: newsRawFixture,
      aiEnabled: false,
      providerFactory: provider,
      readSources: async () => ({ items: [], sources: [] }),
    });
    const scheduler = new AutomationScheduler({
      root,
      tasks: [],
      authorizedTypes: [organizeType],
      clock: () => Date.parse(now),
      instance: { pid: 1, port: 0, mode: 'development', startedAt: now, hostname: 'wk02' },
    });
    const pipe = new NewsPipeline({
      root,
      news,
      wiki,
      states,
      clock: () => new Date(now),
      scheduler,
      ingest,
      withProvider: (work) => work(),
      runner: { start: legacy, readJob: legacy, waitForSettlement: legacy },
    });
    cleanups.push(async () => {
      pipe.stop();
      await ingest.stop();
      await scheduler.stop();
      await index.close();
    });
    await raws.initialize();
    await assets.initialize();
    await wiki.initialize();
    await states.initialize();
    await index.reconcileOnStartup();
    await scheduler.initialize();
    await pipe.initialize();
    await ingest.initialize();
    return { pipe, news, ingest };
  };
  const root = path.join(dir, 'original');
  const original = await setup(root);
  const phases = ['queued_raw', 'saving_raw', 'queued_organize', 'organizing'] as const;
  const items: NewsItem[] = phases.map((phase, id) => ({
    id: 'restore-' + id,
    title: '恢复夹具 ' + phase,
    sourceId: 'local-fixture',
    sourceName: '恢复夹具',
    url: 'https://wk02.example.test/restore/' + id,
    publishedAt: date,
    fetchedAt: now,
    excerpt: '归档前的确认条目 ' + phase,
    evidenceKind: 'article_excerpt',
  }));
  const staged = await original.pipe.stageEdition({
    schemaVersion: 1,
    date,
    updatedAt: now,
    sections: { fmcg: { status: 'ready', attempt: 1, startedAt: now, sources: [], items } },
  });
  await original.pipe.confirm({
    requestId: randomUUID(),
    candidateIds: staged.map(({ id }) => id),
    organize: true,
    mode: 'standard',
  });
  const relative = path.join(newsCandidateDirectory, date + '.json');
  const originalDay = path.join(root, relative);
  const day = JSON.parse(await readFile(originalDay, 'utf8')) as { items: NewsCandidate[] };
  for (const [i, row] of day.items.entries()) {
    row.execution!.phase = phases[i];
    if (!i) continue;
    // Simulate a snapshot taken just after a save receipt was written, or just before note registration.
    const saved = await original.news.rawSaves().save(date, row.section, row.item, row.confirmation!.registrationId);
    if (i > 1) Object.assign(row.execution!, { rawId: saved.rawId, notePipeline: true });
    if (i === 3) {
      row.execution!.retryNote = true;
      upstream.control(() => ({ failure: 400 }));
      await original.ingest.register(saved.rawId);
      assert.equal((await original.ingest.settle(saved.rawId)).noteStatus, 'failed');
      upstream.control();
    }
  }
  const preRegistrationId = day.items[2].execution!.rawId!;
  const existingNoteId = day.items[3].execution!.rawId!;
  await assert.rejects(readFile(pipelinePath(root, preRegistrationId)), { code: 'ENOENT' });
  const checkpoint = await readFile(notePath(root, existingNoteId));
  await writeFile(originalDay, JSON.stringify(day));
  const backup = path.join(dir, 'backup.json');
  const restoredRoot = path.join(dir, 'restored');
  await exportWorkspace(root, backup);
  await restoreWorkspace(backup, restoredRoot);
  assert.deepEqual(JSON.parse(await readFile(originalDay, 'utf8')), day);
  assert.deepEqual(await readFile(notePath(restoredRoot, existingNoteId)), checkpoint);
  const restored = await setup(restoredRoot);
  restored.pipe.start();
  await restored.pipe.tick();
  await delay(1_100);
  const snapshot = (await restored.pipe.list(date)).items;
  assert.deepEqual(
    snapshot.map((row) => row.execution?.phase),
    ['raw_failed', 'raw_failed', 'organize_failed', 'organize_failed'],
  );
  assert.deepEqual(
    snapshot.map((row) => row.confirmation),
    day.items.map((row) => row.confirmation),
  );
  assert.equal(snapshot[3].execution?.retryNote, true);
  assert.equal(snapshot[0].savedRawId, undefined);
  assert.ok(snapshot[1].savedRawId);
  assert.equal((await restored.ingest.status(preRegistrationId)).noteStatus, 'idle');
  assert.equal(upstream.calls.length, 1);

  for (const [i, row] of snapshot.entries()) {
    const retried = await restored.pipe.retry(row.id, i < 2 ? 'raw' : 'organize');
    if (i >= 2) assert.equal(retried.execution?.retryNote, true);
  }
  await restored.pipe.tick();
  const finished = await eventually(async () => {
    const rows = (await restored.pipe.list(date)).items;
    return rows.every(({ execution }) => execution?.phase === 'saved') ? rows : undefined;
  });
  for (const [i, row] of finished.entries()) {
    assert.equal((await restored.ingest.status(row.savedRawId!)).noteStatus, 'ready');
    if (snapshot[i].savedRawId) assert.equal(row.savedRawId, snapshot[i].savedRawId);
    assert.equal(upstream.calls.slice(1).filter(({ text }) => text === items[i].excerpt).length, 1);
  }
  assert.equal(upstream.calls.length, 5);
});
