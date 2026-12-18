// Run from the repository root. Capture shared routes with --baseline-only and
// compare the resulting JSONL with --baseline-json=<path>.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const edge = process.argv.includes('--edge');
const baselineOnly = process.argv.includes('--baseline-only');
const option = (name) => process.argv.find((arg) => arg.startsWith(name + '='))?.slice(name.length + 1);
const scaleName = option('--scale') ?? (edge ? '10x' : 'all');
const coldRuns = Number(option('--cold-runs') ?? 3);
assert.ok(['1x', '10x', 'all'].includes(scaleName), 'invalid scale');
assert.ok(Number.isSafeInteger(coldRuns) && coldRuns > 0, 'invalid cold run count');
const baselinePath = option('--baseline-json');
const baseline = baselinePath
  ? new Map(
      (await readFile(baselinePath, 'utf8'))
        .replace(/^\uFEFF/, '')
        .trim()
        .split(/\r?\n/)
        .map((line) => {
          const row = JSON.parse(line);
          return [row.scale + ' ' + row.route, row.digest];
        }),
    )
  : undefined;
const sharedRoutes = [
  '/api/raw?summary=true',
  '/api/raw/11111111-0000-4000-8000-000000000001',
  '/api/wiki',
  '/api/weekly-plans/current',
  '/api/stats',
  '/api/home/today',
];
const wikiSummaries = ['/api/wiki?summary=true&limit=4', '/api/wiki?summary=true'];
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
};
const temp = await mkdtemp(path.join(os.tmpdir(), 'aipm-opt01-'));
for (const key of Object.keys(process.env)) {
  if (/^(FMCG_LLM_|EMBEDDING_)/.test(key)) delete process.env[key];
}
process.env.FMCG_DATA_DIR = temp;
process.env.FMCG_LLM_CONFIG_FILE = path.join(temp, 'absent.env');
process.env.FMCG_PORT = '0';
try {
  const { seedDataset, SCALES } = await import('./bench-opt-seed.mts');
  for (const scale of SCALES.filter(({ label }) => scaleName === 'all' || label.startsWith(scaleName + '-'))) {
    const cold = [];
    const runs = edge ? 1 : coldRuns;
    for (let run = 1; run <= runs; run++) {
      const root = path.join(temp, scale.label + '-' + run);
      await mkdir(root);
      process.env.FMCG_DATA_DIR = root;
      const bodyLengths = await seedDataset(root, scale);
      if (edge) await (await import('./bench-opt-browser.mjs')).seedSmokeTable(root);
      const start = performance.now();
      const child = fork('server/index.ts', edge ? ['--production'] : [], {
        execArgv: ['--import', 'tsx', '--import', new URL('./bench-opt-probe.mjs', import.meta.url).href],
        silent: true,
      });
      child.stdout.resume();
      child.stderr.pipe(process.stderr);
      const exit = once(child, 'exit');
      try {
        const [ready] = await Promise.race([
          once(child, 'message'),
          exit.then(([code]) => {
            throw Error('server exited ' + code);
          }),
        ]);
        const coldRun = { coldMs: performance.now() - start, reads: ready.reads };
        cold.push(coldRun);
        console.log(JSON.stringify({ scale: scale.label, run, ...coldRun }));
        if (edge) {
          await (await import('./bench-opt-browser.mjs')).smokeEdge(ready.port);
        } else if (run === runs) {
          console.log(
            JSON.stringify({
              scale: scale.label,
              coldMedianMs: median(cold.map((row) => row.coldMs)),
              coldMedianReads: median(cold.map((row) => row.reads)),
            }),
          );
          await measure(ready.port, child, scale.label, bodyLengths);
        }
      } finally {
        if (child.exitCode === null) child.kill();
        await exit;
      }
    }
  }
} finally {
  await rm(temp, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
}

async function measure(port, child, scale, bodyLengths) {
  let fullWiki;
  for (const route of baselineOnly ? sharedRoutes : [...sharedRoutes, ...wikiSummaries]) {
    const samples = [];
    const counts = [];
    let digest, size;
    for (let i = 0; i < 21; i++) {
      child.send('count');
      const [before] = await once(child, 'message');
      const begin = performance.now();
      const response = await fetch('http://127.0.0.1:' + port + route);
      const bytes = Buffer.from(await response.arrayBuffer());
      const ms = performance.now() - begin;
      if (!response.ok) throw Error(route + ' ' + bytes.toString().slice(0, 200));
      child.send('count');
      const [after] = await once(child, 'message');
      if (i) {
        samples.push(ms);
        counts.push(after.reads - before.reads);
      }
      const body = JSON.parse(bytes);
      if (route === sharedRoutes[0]) {
        for (const row of body.items) {
          assert.equal(row.bodyLength, bodyLengths.get(row.id), 'invalid Raw summary length');
          delete row.bodyLength;
        }
      }
      if (route === '/api/wiki') fullWiki = body;
      if (wikiSummaries.includes(route)) {
        assert.ok(body.items.every((row) => !('body' in row)));
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.deepEqual(body.categoryCounts, fullWiki.categoryCounts);
        if (route === wikiSummaries[0]) {
          assert.ok(bytes.length <= 32_768);
          const preview = ({ id, title, type, sources, updated }) => ({ id, title, type, sources, updated });
          assert.deepEqual(body.items.map(preview), fullWiki.items.slice(0, 4).map(preview));
        } else {
          assert.deepEqual(
            body.items.map((row) => row.id),
            fullWiki.items.map((row) => row.id),
          );
        }
      }
      const currentDigest = createHash('sha256')
        .update(
          JSON.stringify(body, (_key, value) =>
            value && typeof value === 'object' && !Array.isArray(value)
              ? Object.fromEntries(
                  Object.keys(value)
                    .sort()
                    .map((key) => [key, value[key]]),
                )
              : value,
          ),
        )
        .digest('hex');
      if (digest && currentDigest !== digest) throw Error('response varied between samples: ' + route);
      digest = currentDigest;
      size = bytes.length;
    }
    const compare = baseline && sharedRoutes.includes(route);
    if (compare) assert.equal(digest, baseline.get(scale + ' ' + route), 'cross-version response changed: ' + route);
    console.log(
      JSON.stringify({
        scale,
        route,
        p50: median(samples),
        p95: samples.sort((a, b) => a - b)[18],
        size,
        reads: median(counts),
        digest,
        ...(compare ? { baselineMatch: true } : {}),
      }),
    );
  }
}
