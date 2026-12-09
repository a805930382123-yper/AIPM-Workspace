// Run from the repository root: node --import tsx scripts/bench-opt-http.mjs [--edge]
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const edge = process.argv.includes('--edge');
const temp = await mkdtemp(path.join(os.tmpdir(), 'aipm-opt01-'));
for (const key of Object.keys(process.env)) {
  if (/^(FMCG_LLM_|EMBEDDING_)/.test(key)) delete process.env[key];
}
process.env.FMCG_DATA_DIR = temp;
process.env.FMCG_LLM_CONFIG_FILE = path.join(temp, 'absent.env');
process.env.FMCG_PORT = '0';
try {
  const { seedDataset, SCALES } = await import('./bench-opt-seed.mts');
  for (const scale of edge ? SCALES.slice(0, 1) : SCALES) {
    const root = path.join(temp, scale.label);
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
      console.log(JSON.stringify({ scale: scale.label, coldMs: performance.now() - start, reads: ready.reads }));
      if (edge) {
        await (await import('./bench-opt-browser.mjs')).smokeEdge(ready.port);
        continue;
      }
      for (const route of [
        '/api/raw?summary=true',
        '/api/raw/11111111-0000-4000-8000-000000000001',
        '/api/wiki',
        '/api/weekly-plans/current',
        '/api/stats',
      ]) {
        const samples = [];
        const counts = [];
        let digest, size;
        for (let i = 0; i < 21; i++) {
          child.send('count');
          const [before] = await once(child, 'message');
          const begin = performance.now();
          const response = await fetch('http://127.0.0.1:' + ready.port + route);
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
          if (route.endsWith('summary=true')) {
            for (const row of body.items) {
              if ('bodyLength' in row && row.bodyLength !== bodyLengths.get(row.id))
                throw Error('invalid summary length');
              delete row.bodyLength;
            }
          }
          const currentDigest = createHash('sha256').update(JSON.stringify(body)).digest('hex');
          if (digest && currentDigest !== digest) throw Error('response varied between samples: ' + route);
          digest = currentDigest;
          size = bytes.length;
        }
        samples.sort((a, b) => a - b);
        counts.sort((a, b) => a - b);
        console.log(
          JSON.stringify({
            scale: scale.label,
            route,
            p50: samples[9],
            p95: samples[18],
            size,
            reads: counts[9],
            digest,
          }),
        );
      }
    } finally {
      if (child.exitCode === null) child.kill();
      await exit;
    }
  }
} finally {
  await rm(temp, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
}
