import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import { resolveQuoteRange } from '../services/llm/quote-range.ts';

test('locate exact citations inside sent excerpts despite UTF-16 drift; ambiguous matches require a valid hint', () => {
  assert.deepEqual(resolveQuoteRange('🍎原句。', 100, '原句', 101), { start: 102, end: 104 });
  assert.equal(resolveQuoteRange('原句；原句', 0, '原句', undefined), undefined);
  assert.deepEqual(
    resolveQuoteRange('原句；原句', 0, '原句', undefined, (start) => start >= 3),
    { start: 3, end: 5 },
  );
  assert.equal(resolveQuoteRange('原句。', 0, '杜撰', 0), undefined);
});

test('backups omit disposable search database and live journal files while restoring other state exactly', async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'core02-archive-'));
  for (const key of Object.keys(process.env)) if (/^(FMCG_LLM_|EMBEDDING_)/.test(key)) delete process.env[key];
  const source = path.join(temp, 'source');
  process.env.FMCG_DATA_DIR = source;
  process.env.FMCG_LLM_CONFIG_FILE = path.join(temp, 'absent.env');
  t.after(() => rm(temp, { recursive: true, force: true }));
  await mkdir(path.join(source, 'state'), { recursive: true });
  for (const name of ['search-index.sqlite', 'search-index.sqlite-wal', 'search-index.sqlite-shm', 'keep.json'])
    await writeFile(path.join(source, 'state', name), name);
  const file = path.join(temp, 'backup.json');
  await exportWorkspace(source, file);
  const archive = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(
    archive.files.map((row: { path: string }) => row.path),
    ['state/keep.json'],
  );
  // Old archives may carry a correctly hashed SQLite payload.
  archive.files.push({ ...archive.files[0], path: 'state/search-index.sqlite' });
  await writeFile(file, JSON.stringify(archive));
  const target = path.join(temp, 'restored');
  await restoreWorkspace(file, target);
  assert.deepEqual(await readdir(path.join(target, 'state')), ['keep.json']);
  assert.equal(await readFile(path.join(target, 'state/keep.json'), 'utf8'), 'keep.json');
});
