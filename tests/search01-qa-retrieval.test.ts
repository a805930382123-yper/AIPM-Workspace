import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { evalSearch01Qa } from '../scripts/eval-search01-qa.ts';

test('SEARCH01 heldout fixture retains its fingerprint and retrieves 10/10', async () => {
  const file = await readFile(new URL('../evals/fixtures/core02-heldout.json', import.meta.url));
  assert.equal(
    createHash('sha256').update(file).digest('hex'),
    'd87ac5d4337eac558471c3c860af5e827aaaa24aec7d16a2b7cbed044d6a4249',
  );
  const log = execFileSync(process.execPath, ['--import', 'tsx', 'scripts/eval-core02-heldout.ts'], {
    encoding: 'utf8',
  });
  assert.match(log, /10\/10\s*$/u);
});

test('SEARCH01 frozen QA evaluation checks first-chunk citations and denies restricted lineage offline', async () => {
  const file = await readFile(new URL('../evals/cases/qa-retrieval/synthetic-v1.json', import.meta.url));
  assert.equal(
    createHash('sha256').update(file).digest('hex'),
    '1f29910fe89be1123b82197473427bcfe04604095617af900caceb3249549b97',
  );
  const result = await evalSearch01Qa();
  assert.equal(result.pass, true, JSON.stringify(result));
});
