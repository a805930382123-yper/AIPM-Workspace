import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { RawStore, RawIntegrityError } from '../services/raw/store.ts';
import { WikiStore } from '../services/wiki/store.ts';
import { assertRawNotMeeting, SourcePolicyError } from '../services/meeting/source-policy.ts';
import { WikiSearchIndexer } from '../services/search/indexer.ts';
import { meetingProjection } from '../services/search/meeting-metadata.ts';
import { WorkspaceMetadata } from '../services/search/metadata.ts';
import { MeetingStore } from '../services/meeting/store.ts';
import { PromptStore } from '../services/prompt/store.ts';
import { ProductBlueprintStore } from '../services/product-blueprints/store.ts';
import { WeeklyPlanStore } from '../services/weekly-plans/store.ts';

test('five domain projections follow canonical writes, external Raw changes and SQLite loss', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'aipm-core02-meta-'));
  for (const k of Object.keys(process.env)) if (/^(FMCG_LLM_|EMBEDDING_)/.test(k)) delete process.env[k];
  process.env.FMCG_DATA_DIR = root;
  process.env.FMCG_LLM_CONFIG_FILE = path.join(root, 'absent');
  process.env.SEARCH_ENGINE = 'sqlite_fts';
  const index = new WikiSearchIndexer(root);
  const metadata = new WorkspaceMetadata(root, () => index);
  const raw = new RawStore(root, undefined, metadata);
  const wiki = new WikiStore(root, raw, undefined, index);
  const meetings = new MeetingStore(root, meetingProjection(metadata));
  const prompts = new PromptStore(root, wiki, undefined, metadata);
  const work = {
    list: async () => [],
    get: async () => {
      throw Error('unexpected work read');
    },
  };
  const blueprints = new ProductBlueprintStore(root, raw, wiki, work, metadata);
  const weekly = new WeeklyPlanStore(root, blueprints, work, metadata);
  t.after(async () => {
    metadata.close();
    await index.close();
    await rm(root, { recursive: true, force: true });
  });
  await raw.initialize();
  await wiki.initialize();
  await meetings.initialize();
  await prompts.initialize();
  await index.reconcileOnStartup();
  const record = await raw.create({ title: '原件', sourceName: '测试', body: '测试🧾', sourceType: 'note', tags: [] });
  const file = path.join(root, 'knowledge', 'raw', 'notes', record.id + '.md');
  const placeholder = '#'.padEnd(512, ' ');
  await writeFile(file, (await readFile(file, 'utf8')).replace('---\n', '---\n' + placeholder + '\n'));
  const timestamp = new Date('2026-01-01T00:00:00.000Z');
  await utimes(file, timestamp, timestamp);
  const page = await wiki.create({
    title: '依赖原件',
    body: '证据',
    sources: [record.id],
    type: 'concept',
    category: 'channel',
    aliases: [],
    tags: [],
    knowledge_status: 'inferred',
    confidence: 'low',
    source_level: 'D',
    review_status: 'unreviewed',
  });
  const meeting = (
    await meetings.create({
      requestId: randomUUID(),
      title: '会议',
      meeting_date: '2026-12-08',
      meeting_type: (await meetings.getCatalog()).types[0].id,
    })
  ).meeting;
  const prompt = (
    await prompts.create(randomUUID(), {
      name: '测试提示',
      category: 'customer',
      scenario: '',
      body: '模板',
      inputRequirements: '',
      outputRequirements: '',
      relatedWikiIds: [],
      examples: '',
      tags: [],
      favorite: false,
    })
  ).prompt;
  await blueprints.create({ title: '测试构想' });
  const week = '2026-W48';
  const plan = await weekly.get(week);
  await weekly.execute(week, {
    operationId: randomUUID(),
    baseRevision: plan.revision,
    command: { type: 'set_week', goal: '准备', availableDays: 3 },
  });
  const snapshot = async () => ({
    raws: await raw.listSummaries(),
    meetings: await meetings.list(),
    prompts: await prompts.quickSearchSummary(),
    blueprints: await blueprints.list(),
    week: await weekly.get(week),
    candidates: await blueprints.candidates(),
  });
  const before = await snapshot();
  assert.equal(before.raws[0].bodyLength, record.body.length);
  assert.equal(before.meetings[0].meeting_id, meeting.meeting_id);
  assert.deepEqual(before.prompts, [{ id: prompt.id, title: prompt.name }]);
  assert.equal(before.week.goal, '准备');
  assert.deepEqual(before.candidates.wiki, [{ id: page.id, title: page.title }]);
  const tables = ['raw_meta', 'meeting_meta', 'prompt_meta', 'blueprint_meta', 'weekly_plan_meta'];
  for (const table of tables)
    assert.equal(
      index.read((db) =>
        db
          .prepare('SELECT count(*) FROM ' + table)
          .pluck()
          .get(),
      ),
      1,
      table,
    );
  await index.close();
  await rm(index.databaseFile);
  await index.reconcileOnStartup();
  assert.deepEqual(await snapshot(), before);
  for (const table of tables)
    assert.equal(
      index.read((db) =>
        db
          .prepare('SELECT count(*) FROM ' + table)
          .pluck()
          .get(),
      ),
      1,
      table,
    );
  // On hosts which permit unlinking an open SQLite file, retain the live handle.
  // Windows may require closing it before removing or replacing the same file.
  try {
    await rm(index.databaseFile);
  } catch (error) {
    if (!['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    await index.close();
    await rm(index.databaseFile);
  }
  for (const damaged of [false, true]) {
    if (damaged) {
      await index.close();
      await writeFile(index.databaseFile, 'corrupt index');
    }
    assert.deepEqual(await raw.listSummaries(), before.raws);
    for (let n = 0; n < 200 && index.availability !== 'ready'; n++) await delay(10);
    assert.equal(index.availability, 'ready');
    assert.deepEqual(await snapshot(), before);
  }
  const original = await readFile(file, 'utf8');
  const origin = {
    kind: 'meeting',
    meeting_id: meeting.meeting_id,
    import_id: randomUUID(),
    original_sha256: record.bodySha256,
    registered_confidentiality: 'Sensitive',
    processing_policy: 'meeting_local_only',
  };
  const restricted = original.replace(
    placeholder,
    ('origin: ' + JSON.stringify(origin)).padEnd(placeholder.length, ' '),
  );
  assert.equal(Buffer.byteLength(restricted), Buffer.byteLength(original));
  await writeFile(file, restricted);
  await utimes(file, timestamp, timestamp);
  assert.equal((await stat(file)).mtimeMs, timestamp.getTime());
  assert.deepEqual(await wiki.visibleCatalog(true), []);
  assert.deepEqual((await blueprints.candidates(true)).wiki, []);
  assert.deepEqual((await raw.get(record.id))?.origin, origin);
  await assert.rejects(async () => assertRawNotMeeting(await raw.get(record.id)), SourcePolicyError);
  assert.equal((await blueprints.candidates(true)).raw.length, 0);
  assert.deepEqual((await blueprints.candidates(true)).restrictedRawIds, [record.id]);
  await assert.rejects(
    () =>
      raw.updateBody(
        record.id,
        { body: '禁止', expectedBodyRevision: 0, expectedBodySha256: record.bodySha256 },
        async () => {},
      ),
    { code: 'MEETING_RAW_EDIT_FORBIDDEN' },
  );
  assert.equal(
    index.read((db) => db.prepare('SELECT origin_restricted FROM raw_meta').pluck().get()),
    1,
  );
  // A malformed origin is also denied instead of silently reverting to public.
  await writeFile(file, original.replace('---\n', '---\norigin: {}\n'));
  await assert.rejects(async () => assertRawNotMeeting(await raw.get(record.id)), SourcePolicyError);
  await writeFile(file, original.replace(record.bodySha256, '0'.repeat(64)));
  await assert.rejects(() => raw.sourceSummary(record.id), RawIntegrityError);
  await assert.rejects(() => raw.get(record.id), RawIntegrityError);
  await assert.rejects(() => blueprints.candidates(), RawIntegrityError);
  await assert.rejects(
    () =>
      raw.updateBody(
        record.id,
        { body: '禁止', expectedBodyRevision: 0, expectedBodySha256: record.bodySha256 },
        async () => {},
      ),
    RawIntegrityError,
  );
});
