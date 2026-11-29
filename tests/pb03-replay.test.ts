import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

test('PB03 synthetic replay keeps original cases and rejects wrong aggregation and forged references', async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb03-replay-test-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const fixture = JSON.parse(await readFile('evals/cases/weekly-review/synthetic-v1.json', 'utf8'));
  assert.deepEqual(
    fixture.cases.slice(0, 4).map((row: { id: string }) => row.id),
    ['active-week', 'overdue-and-failures', 'restricted-source-filtered', 'empty-week'],
  );
  assert.equal(fixture.origin, 'synthetic');
  assert.equal(fixture.cases.length, 9);
  const moduleUrl = pathToFileURL(path.resolve('scripts/eval/weekly-review.mjs')).href;
  const tsxUrl = import.meta.resolve('tsx');
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(FMCG_|EMBEDDING_|NODE_OPTIONS$|OPENAI_API_KEY$|ANTHROPIC_API_KEY$)/i.test(key),
    ),
  );
  env.FMCG_DATA_DIR = path.join(temp, 'unused-data');
  env.FMCG_LLM_CONFIG_FILE = path.join(temp, 'absent.env');
  for (const variant of ['baseline', 'wrong-done', 'double-parent', 'forged-ref']) {
    const cwd = path.join(temp, variant);
    const casesDir = path.join(cwd, 'evals', 'cases', 'weekly-review');
    await mkdir(casesDir, { recursive: true });
    await writeFile(path.join(cwd, 'evals', 'thresholds.json'), await readFile('evals/thresholds.json'));
    const input = structuredClone(fixture);
    if (variant === 'wrong-done') input.cases[4].weeklyPlan.records[0].tasks[0].status = 'doing';
    if (variant === 'double-parent') input.cases[5].weeklyPlan.records[0].tasks[0].status = 'done';
    if (variant === 'forged-ref') input.cases[4].recording.highlights[0].refs = ['weekly-task:forged'];
    await writeFile(path.join(casesDir, 'synthetic-v1.json'), JSON.stringify(input));
    const child = spawnSync(
      process.execPath,
      [
        '--import',
        tsxUrl,
        '--input-type=module',
        '--eval',
        `globalThis.fetch = () => { throw Error('Offline replay attempted a network request'); };
       const {runWeeklyReview} = await import(${JSON.stringify(moduleUrl)});
       const result = await runWeeklyReview(['--chain','weekly-review','--mode','replay']);
       if (!result.summary.pass) process.exitCode = 1;`,
      ],
      { cwd, env, encoding: 'utf8', windowsHide: true },
    );
    assert.ifError(child.error);
    assert.equal(child.status, variant === 'baseline' ? 0 : 1, child.stdout + child.stderr);
    const resultDir = path.join(cwd, 'evals', 'results');
    const file = (await readdir(resultDir)).find((name) => name.endsWith('.json'))!;
    const result = JSON.parse(await readFile(path.join(resultDir, file), 'utf8'));
    assert.equal(result.summary.networkRequests, 0);
    assert.equal(result.summary.realModelRequests, 0);
    assert.equal(result.summary.fakeRequests, 8);
    if (variant === 'baseline') {
      assert.equal(result.summary.passed, 9);
      assert.ok(
        result.cases.every((row: { aggregation: boolean; projection: boolean }) => row.aggregation && row.projection),
      );
    } else {
      const id = variant === 'double-parent' ? 'plan-carry-split-source' : 'plan-mixed-completion';
      const failed = result.cases.find((row: { id: string }) => row.id === id);
      assert.equal(failed.status, 'FAIL');
      if (variant !== 'forged-ref') assert.equal(failed.aggregation, false);
      else assert.equal(failed.measures.structure, 0);
    }
  }
});
