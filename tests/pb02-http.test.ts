import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { WeeklyPlanRequest, WeeklyPlanResult, WeeklyPlanView } from '../services/weekly-plans/types.ts';
import { withoutInheritedEmbeddings } from './support/isolated-embedding-env.mjs';

test('PB02 real HTTP routes preserve URL view, enforce conflicts/security, and replay after service restart', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb02-http-'));
  const cleanEnv = withoutInheritedEmbeddings(
    Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !/^(FMCG_|NODE_OPTIONS$|OPENAI_API_KEY$|ANTHROPIC_API_KEY$)|proxy/i.test(key),
      ),
    ),
  );
  const start = async () => {
    const socket = createServer().listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const port = (socket.address() as AddressInfo).port;
    await new Promise<void>((resolve) => socket.close(() => resolve()));
    const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        ...cleanEnv,
        FMCG_DATA_DIR: root,
        FMCG_PORT: String(port),
        FMCG_LLM_CONFIG_FILE: path.join(root, 'missing.env'),
      },
    });
    const stopped = once(child, 'exit');
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    const base = 'http://127.0.0.1:' + port;
    for (let i = 0; i < 150; i++) {
      if (
        await fetch(base + '/api/health').then(
          (response) => response.ok,
          () => false,
        )
      )
        return {
          base,
          stop: async () => {
            child.kill();
            await stopped;
          },
        };
      if (child.exitCode !== null) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    child.kill();
    await stopped;
    throw Error('isolated PB02 server failed to start: ' + stderr);
  };
  let server: Awaited<ReturnType<typeof start>> | undefined;
  try {
    server = await start();
    const request = async <T = WeeklyPlanView>(route: string, body?: unknown, expected = 200, headers = {}) => {
      const session =
        body === undefined
          ? undefined
          : ((await fetch(server!.base + '/api/weekly-plans/session').then((response) => response.json())) as {
              writeToken: string;
            });
      const response = await fetch(server!.base + '/api/weekly-plans/' + route, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          ...(body === undefined
            ? {}
            : { 'content-type': 'application/json', 'X-FMCG-Weekly-Plan-Token': session!.writeToken }),
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      assert.equal(response.status, expected, route + ': ' + text);
      return JSON.parse(text) as T;
    };
    const current = await request('current');
    assert.match(current.currentWeek, /^\d{4}-W\d{2}$/);
    const blockedSession = await fetch(server.base + '/api/weekly-plans/session', {
      headers: { origin: 'https://untrusted.example' },
    });
    assert.equal(blockedSession.status, 403);
    assert.doesNotMatch(await blockedSession.text(), /writeToken/);
    const sources = await request<{ blueprints: unknown[]; workItems: unknown[]; errors: unknown[] }>('sources');
    assert.deepEqual(sources, { blueprints: [], workItems: [], errors: [] });
    const week = '2026-W47',
      target = '2027-W01';
    const empty = await request(week);
    assert.equal(empty.availableDays, null);
    await request('2025-W53', undefined, 400);
    await request('2026-W54', undefined, 400);
    const command: WeeklyPlanRequest = {
      operationId: randomUUID(),
      baseRevision: empty.revision,
      command: {
        type: 'create_task',
        title: '跨周合成任务',
        expectedOutput: '设计结果',
        actualOutput: '',
        estimateDays: 1,
        links: {},
      },
    };
    await request(week + '/commands', command, 403, { origin: 'https://untrusted.example' });
    await request(week + '/commands', command, 403, { 'X-FMCG-Weekly-Plan-Token': '' });
    await request(week + '/commands', command, 403, { 'X-FMCG-Weekly-Plan-Token': 'wrong' });
    await request(week + '/commands', command, 415, { 'content-type': 'text/plain' });
    const created = await request<WeeklyPlanResult>(week + '/commands', command);
    const taskId = created.taskIds[0];
    assert.equal(created.replayed, false);
    assert.equal(created.view.tasks[0].id, taskId);
    assert.equal(created.view.weekKey, week);
    await request(week + '/commands', { ...command, operationId: 'invalid' }, 400);
    await request(week + '/commands', { ...command, operationId: randomUUID(), baseRevision: empty.revision }, 409);
    await request(week + '/commands', { ...command, command: { ...command.command, title: '异载荷' } }, 409);
    await request(
      week + '/commands',
      {
        operationId: randomUUID(),
        baseRevision: created.view.revision,
        command: {
          type: 'update_task',
          ownerWeek: week,
          taskId: randomUUID(),
          title: '无此任务',
          expectedOutput: '',
          actualOutput: '',
          estimateDays: 1,
          links: {},
          status: 'todo',
        },
      },
      404,
    );
    const carried = await request<WeeklyPlanResult>(target + '/commands', {
      operationId: randomUUID(),
      baseRevision: created.view.revision,
      command: { type: 'carry_task', ownerWeek: week, taskId, targetWeek: target, reason: '安排到跨年周' },
    });
    assert.equal(carried.view.weekKey, target);
    assert.equal(carried.view.tasks[0].id, taskId);
    assert.equal((await request(week)).departures[0].taskId, taskId);
    const file = path.join(root, 'weekly-plans', week + '.json');
    const beforeRestart = await readFile(file);
    await server.stop();
    server = await start();
    const replay = await request<WeeklyPlanResult>(target + '/commands', command, 409);
    assert.ok(replay, 'same operation ID cannot be moved to a different creation URL');
    const retried = await request<WeeklyPlanResult>(week + '/commands', command);
    assert.equal(retried.replayed, true);
    assert.deepEqual(retried.taskIds, [taskId]);
    assert.equal((await request(target)).tasks.length, 1);
    assert.deepEqual(await readFile(file), beforeRestart);
    await writeFile(file, '{damaged');
    const damaged = await request<{ error: { message: string; details: unknown } }>(target, undefined, 500);
    assert.doesNotMatch(JSON.stringify(damaged), /[A-Z]:\\|stack|node_modules/);
    assert.match(JSON.stringify(damaged), /recovery|inspect_or_restore/);
    await request(target + '/commands', { ...command, operationId: randomUUID() }, 500);
    assert.equal(await readFile(file, 'utf8'), '{damaged');
  } finally {
    if (server) await server.stop();
    await rm(root, { recursive: true, force: true });
  }
});
