import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { MeetingStore } from '../services/meeting/store.ts';
import { RawStore } from '../services/raw/store.ts';
import { MeetingRawBridge } from '../services/meeting/raw-bridge.ts';
import { assertRawNotMeeting, meetingOrigin } from '../services/meeting/source-policy.ts';
import { meetingErrorMiddleware, registerMeetingMinutesRoutes, registerMeetingRoutes } from '../server/meeting-api.ts';
import { exportWorkspace, restoreWorkspace } from '../scripts/backup_workspace.ts';
import type { MeetingRawTarget } from '../services/meeting/types.ts';

async function stores(root: string) {
  const meetings = new MeetingStore(root);
  const raws = new RawStore(root);
  await meetings.initialize();
  await raws.initialize();
  return { meetings, raws, bridge: new MeetingRawBridge(meetings, raws) };
}

async function fixture(
  work: (context: Awaited<ReturnType<typeof stores>> & { url: string; base: string; root: string }) => Promise<void>,
) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'aipm-multi-raw-'));
  const root = path.join(base, 'original');
  const context = await stores(root);
  const app = express();
  registerMeetingMinutesRoutes(app, context.meetings);
  app.use(express.json());
  registerMeetingRoutes(app, context.meetings, context.bridge);
  app.use(meetingErrorMiddleware);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address === 'object');
    await work({ ...context, base, root, url: `http://127.0.0.1:${address.port}/api/meetings` });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    const target = path.resolve(base);
    assert(target.startsWith(path.join(path.resolve(os.tmpdir()), 'aipm-multi-raw-')));
    await rm(target, { recursive: true, force: true });
  }
}

async function minutes(meetings: MeetingStore, authorizeRaw = true) {
  const { meeting } = await meetings.create({
    requestId: randomUUID(),
    title: '合成 Raw 会议',
    meeting_date: '2026-12-02',
    meeting_type: (await meetings.getCatalog()).types[0].id,
    confidentiality: 'Public',
  });
  const local = await meetings.updatePolicy(meeting.meeting_id, {
    baseRevision: meeting.revision,
    storage_mode: 'local_archive',
    ...(authorizeRaw ? { raw_transfer_authorized: true, confirm_raw_transfer: true } : {}),
  });
  const created = await meetings.addMinuteItems(meeting.meeting_id, {
    baseRevision: local.revision,
    entries: [
      { index: 0, label: '第一场', source: { text: '导入第一场\r\n\n' } },
      { index: 1, label: '第二场', source: { text: '导入第二场  \n' } },
    ],
  });
  const targets = created.meeting.minute_items!.map((item) => ({
    item_id: item.item_id,
    version_id: item.current_version_id,
  }));
  return { meeting: created.meeting, targets };
}

function batch(
  revision: number,
  targets: MeetingRawTarget[],
  options: { mode?: 'merged' | 'separate'; force?: boolean } = {},
) {
  return {
    baseRevision: revision,
    targets,
    mode: options.mode ?? 'separate',
    confirm: true,
    requestId: randomUUID(),
    force_reregister: options.force ?? false,
  };
}

async function post(url: string, body: unknown, status = 200) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, status);
  return response.json();
}

test('merged Raw uses byte-exact originals in saved order and retains every source, separate receipt, digest and restore', async () =>
  fixture(async ({ meetings, raws, url, base, root }) => {
    const { meeting, targets } = await minutes(meetings);
    const id = meeting.meeting_id;
    const endpoint = `${url}/${id}/raw/register`;
    const edited = await meetings.updateEditableMinutes(id, targets[0].version_id, {
      baseRevision: meeting.revision,
      editable_minutes: '只保存在工作副本',
    });
    const ordered = await meetings.changeMinuteItems(id, edited.revision, {
      type: 'reorder',
      itemIds: [targets[1].item_id, targets[0].item_id],
    });
    const separate = await post(endpoint, batch(ordered.revision, targets.slice(0, 1)));
    const standaloneId = separate.results[0].raw_record_id;
    assert.equal((await raws.get(standaloneId))?.body, '导入第一场\r\n\n');
    const request = batch(separate.meeting.revision, targets, { mode: 'merged' });
    const combined = await post(endpoint, request);
    const combinedId = combined.results[0].raw_record_id;
    assert(combined.results.every((result: { raw_record_id: string }) => result.raw_record_id === combinedId));
    const merged = (await raws.get(combinedId))!;
    const expected = '## 01 / 第二场\n\n导入第二场  \n\n\n## 02 / 第一场\n\n导入第一场\r\n\n';
    assert.equal(merged.body, expected);
    assert.equal(merged.bodySha256, createHash('sha256').update(expected, 'utf8').digest('hex'));
    assert.deepEqual(
      merged.origin?.sources?.map((source) => source.version_id),
      [targets[1].version_id, targets[0].version_id],
    );
    assert.deepEqual(
      merged.origin?.sources?.map((source) => source.label),
      ['第二场', '第一场'],
    );
    assert.equal(merged.origin?.original_sha256, merged.bodySha256);
    assert.equal(meetingOrigin(merged)?.processing_policy, 'meeting_local_only');
    assert.throws(() => assertRawNotMeeting(merged), { code: 'MEETING_SOURCE_RESTRICTED' });
    const views = await (await fetch(`${url}/${id}/minutes?include_content=false`)).json();
    assert.deepEqual(
      views.items[0].current_version.raw_registrations.map((item: { raw_id: string }) => item.raw_id),
      [combinedId],
    );
    assert.deepEqual(
      views.items[1].current_version.raw_registrations.map((item: { raw_id: string }) => item.raw_id),
      [standaloneId, combinedId],
    );
    const repeated = await post(endpoint, { ...request, targets: [...targets].reverse() });
    assert(repeated.results.every((result: { status: string }) => result.status === 'skipped_duplicate'));
    assert.equal(repeated.meeting.revision, combined.meeting.revision);
    const renewed = await post(endpoint, batch(repeated.meeting.revision, targets, { mode: 'merged' }));
    assert(renewed.results.every((result: { raw_record_id: string }) => result.raw_record_id === combinedId));
    const forcedInput = batch(renewed.meeting.revision, targets, { mode: 'merged', force: true });
    const forced = await post(endpoint, forcedInput);
    assert.notEqual(forced.results[0].raw_record_id, combinedId);
    assert.equal((await post(endpoint, forcedInput)).results[0].raw_record_id, forced.results[0].raw_record_id);
    assert.equal((await raws.list()).length, 3);
    const revised = await meetings.addMinuteItems(id, {
      baseRevision: forced.meeting.revision,
      targetItemId: targets[1].item_id,
      entries: [{ index: 0, source: { text: '第二场新修订' } }],
    });
    const next = await (await fetch(`${url}/${id}/minutes?view=legacy`)).json();
    assert.equal(next.items[0].current_version.raw_registered, false);
    assert.equal(next.items[0].versions[0].raw_registered, true);
    assert.equal(next.revision, revised.meeting.revision);
    const archive = path.join(base, 'multi-raw-backup.json');
    const restoredRoot = path.join(base, 'restored');
    await exportWorkspace(root, archive);
    await restoreWorkspace(archive, restoredRoot);
    const restored = await stores(restoredRoot);
    assert.deepEqual(await restored.raws.get(combinedId), merged);
    const resumed = await restored.bridge.registerBatch(id, forcedInput);
    assert.equal(resumed.results[0].raw_record_id, forced.results[0].raw_record_id);
    assert.equal((await restored.raws.list()).length, 3);
  }));

test('partial registration recovers one fixed Raw ID after a failure between Raw write and receipt settlement', async () =>
  fixture(async ({ meetings, raws, url }) => {
    const { meeting, targets } = await minutes(meetings);
    const endpoint = `${url}/${meeting.meeting_id}/raw/register`;
    const original = raws.createMeetingRegistration.bind(raws);
    let failedId: string | undefined;
    raws.createMeetingRegistration = async (input) => {
      const result = await original(input);
      if (input.origin.import_id === targets[0].version_id && !failedId) {
        failedId = input.id;
        throw Object.assign(new Error('synthetic interruption'), { code: 'SYNTHETIC_INTERRUPTION' });
      }
      return result;
    };
    const command = batch(meeting.revision, targets);
    const result = await post(endpoint, command);
    const first = result.results.find((item: { version_id: string }) => item.version_id === targets[0].version_id);
    const second = result.results.find((item: { version_id: string }) => item.version_id === targets[1].version_id);
    assert.equal(first.status, 'failed');
    assert.equal(first.raw_record_id, undefined);
    assert.equal(first.code, 'SYNTHETIC_INTERRUPTION');
    assert.equal(second.status, 'registered');
    assert.equal((await raws.list()).length, 2);
    const retried = await post(endpoint, command);
    assert.equal(
      retried.results.find((item: { version_id: string }) => item.version_id === targets[0].version_id).raw_record_id,
      failedId,
    );
    assert.equal(
      retried.results.find((item: { version_id: string }) => item.version_id === targets[1].version_id).status,
      'skipped_duplicate',
    );
    assert.equal((await raws.list()).length, 2);
    const clash = await post(endpoint, { ...command, force_reregister: true }, 409);
    assert.equal(clash.error.code, 'IDEMPOTENCY_CONFLICT');
  }));

test('combined pending receipt recovers order after rename and reorder, and unapproved meetings reject registration', async () =>
  fixture(async ({ meetings, bridge, raws, url }) => {
    const noRaw = await minutes(meetings, false);
    const refused = await post(
      `${url}/${noRaw.meeting.meeting_id}/raw/register`,
      batch(noRaw.meeting.revision, noRaw.targets),
      403,
    );
    assert.equal(refused.error.code, 'RAW_NOT_AUTHORIZED');
    const { meeting, targets } = await minutes(meetings);
    const id = meeting.meeting_id;
    const pending = await meetings.beginRawBatch(id, batch(meeting.revision, targets, { mode: 'merged' }));
    const renamed = await meetings.changeMinuteItems(id, pending.meeting.revision, {
      type: 'patch',
      itemId: targets[0].item_id,
      label: '新的分场名',
    });
    await meetings.changeMinuteItems(id, renamed.revision, {
      type: 'reorder',
      itemIds: [targets[1].item_id, targets[0].item_id],
    });
    assert.deepEqual((await bridge.reconcile()).resumed, [pending.links[0].raw_id]);
    const raw = (await raws.get(pending.links[0].raw_id))!;
    assert.match(raw.body, /^## 01 \/ 第一场/);
    assert.equal(raw.origin?.sources?.[0].version_id, targets[0].version_id);
    const retry = await post(`${url}/${id}/raw-links/${pending.links[0].request_id}/retry`, { confirm: true });
    assert.equal(retry.raw_id, pending.links[0].raw_id);
    assert.equal((await raws.list()).length, 1);
  }));

test('replacement archives remain available for pending merged receipts and backup restore without visible history', async () =>
  fixture(async ({ meetings, raws, bridge, base, root, url }) => {
    const { meeting, targets } = await minutes(meetings);
    const id = meeting.meeting_id;
    const request = batch(meeting.revision, targets, { mode: 'merged' });
    const pending = await meetings.beginRawBatch(id, request);
    const endpoint = `${url}/${id}/minutes`;
    const response = await fetch(`${endpoint}/${targets[0].item_id}/content`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseRevision: pending.meeting.revision, content: '覆盖后的正文' }),
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert(result.items.every((item: { legacyVersionCount: number }) => item.legacyVersionCount === 1));
    const resumed = await bridge.retry(id, pending.links[0].request_id, { confirm: true });
    const raw = (await raws.get(resumed.rawId))!;
    assert.match(raw.body, /导入第一场/);
    assert.doesNotMatch(raw.body, /覆盖后的正文/);
    const archive = path.join(base, 'replacement-backup.json');
    await exportWorkspace(root, archive);
    const restoredRoot = path.join(base, 'replacement-restored');
    await restoreWorkspace(archive, restoredRoot);
    const restored = await stores(restoredRoot);
    const restoredMeeting = (await restored.meetings.get(id))!;
    assert.equal(restoredMeeting.imports.filter((version) => version.is_archived).length, 1);
    assert.deepEqual(await restored.raws.get(resumed.rawId), raw);
    const replay = await restored.bridge.retry(id, pending.links[0].request_id, { confirm: true });
    assert.equal(replay.rawId, resumed.rawId);
    assert.equal(replay.reused, true);
  }));
