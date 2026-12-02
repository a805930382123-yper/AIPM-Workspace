import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { MeetingStore } from '../services/meeting/store.ts';
import { meetingErrorMiddleware, registerMeetingMinutesRoutes, registerMeetingRoutes } from '../server/meeting-api.ts';

async function localMeeting(store: MeetingStore) {
  const { meeting } = await store.create({
    requestId: randomUUID(),
    title: '合成分场会议',
    meeting_date: '2026-12-02',
    meeting_type: (await store.getCatalog()).types[0].id,
    confidentiality: 'Internal',
  });
  return store.updatePolicy(meeting.meeting_id, {
    baseRevision: meeting.revision,
    storage_mode: 'local_archive',
    local_storage_authorized: true,
    confirm_local_storage: true,
    raw_transfer_authorized: true,
    confirm_raw_transfer: true,
  });
}

async function fixture(work: (root: string, store: MeetingStore, url: string) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aipm-meeting-multi-'));
  const store = new MeetingStore(root);
  await store.initialize();
  const app = express();
  registerMeetingMinutesRoutes(app, store);
  app.use(express.json());
  registerMeetingRoutes(app, store);
  app.use(meetingErrorMiddleware);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address === 'object');
    await work(root, store, `http://127.0.0.1:${address.port}/api/meetings`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    const target = path.resolve(root);
    const prefix = path.join(path.resolve(os.tmpdir()), 'aipm-meeting-multi-');
    assert(target.startsWith(prefix));
    await rm(target, { recursive: true, force: true });
  }
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

function upload(baseRevision: number, entries: { name: string; body: string; label: string }[], force = false) {
  const body = new FormData();
  body.append('baseRevision', String(baseRevision));
  if (force) body.append('allow_duplicate', 'true');
  for (const entry of entries) {
    body.append('files[]', new Blob([entry.body]), entry.name);
    body.append('labels[]', entry.label);
  }
  return body;
}

test('multi-minute API imports, reports mixed outcomes, protects stale retries and revises one item', async () =>
  fixture(async (_root, store, url) => {
    const meeting = await localMeeting(store);
    const minutes = `${url}/${meeting.meeting_id}/minutes`;
    const items = `${minutes}/items`;
    const first = { name: '20261202测试会议纪要_第一场.txt', body: '第一场正文\r\n', label: '' };
    const second = { name: '第二场.txt', body: '第二场正文\n', label: '' };
    const broken = { name: '损坏.docx', body: '不是 DOCX', label: '坏文件' };
    const response = await fetch(items, {
      method: 'POST',
      body: upload(meeting.revision, [first, first, broken, second]),
    });
    assert.equal(response.status, 201);
    const result = await response.json();
    assert.deepEqual(
      result.created_items.map((item: { label: string }) => item.label),
      ['第一场', '第二场'],
    );
    assert.deepEqual(
      result.duplicate_files.map((file: { index: number }) => file.index),
      [1],
    );
    assert.deepEqual(
      result.failed_files.map((file: { index: number }) => file.index),
      [2],
    );
    assert.equal(result.duplicate_files[0].item_id, result.items[0].item_id);
    const [a, b] = result.items;
    const stale = await fetch(items, { method: 'POST', body: upload(meeting.revision, [first]) });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).error.code, 'REVISION_CONFLICT');
    const duplicate = await fetch(items, { method: 'POST', body: upload(result.revision, [first, broken]) });
    assert.equal(duplicate.status, 409);
    const error = (await duplicate.json()).error;
    assert.equal(error.code, 'DUPLICATE_MINUTE_FILE');
    assert.equal(error.details.duplicate_files[0].label, '第一场');
    assert.equal(error.details.failed_files[0].index, 1);
    const forced = await fetch(items, { method: 'POST', body: upload(result.revision, [first], true) });
    assert.equal(forced.status, 201);
    const forcedResult = await forced.json();
    assert.equal(forcedResult.item_count, 3);
    const revision = await fetch(
      `${items}/${a.item_id}/versions`,
      json('POST', {
        baseRevision: forcedResult.revision,
        content_text: '只修订第一场',
      }),
    );
    assert.equal(revision.status, 201);
    const revised = await revision.json();
    assert.equal(revised.item.version_count, 2);
    assert.equal(revised.item.current_version.version_no, 2);
    assert.equal(revised.item.current_version.raw_registered, false);
    assert.equal(revised.items[1].current_version.version_id, b.current_version.version_id);
    const oldDownload = await fetch(new URL(a.current_version.download_url, minutes));
    assert.equal(await oldDownload.text(), first.body);
    const metadata = await (await fetch(`${minutes}?include_content=false`)).json();
    assert(!('content_text' in metadata.items[0].versions[0]));
    const edit = await fetch(
      `${minutes}/${b.current_version.version_id}`,
      json('PATCH', { baseRevision: revised.revision, editable_minutes: '第二场工作副本' }),
    );
    assert.equal(edit.status, 200);
    const edited = await edit.json();
    const renamed = await (
      await fetch(
        `${items}/${a.item_id}`,
        json('PATCH', {
          baseRevision: edited.revision,
          label: '第一场调整版',
        }),
      )
    ).json();
    assert.equal(renamed.items[0].label, '第一场调整版');
    assert.equal(renamed.items[1].current_version.editable_minutes, '第二场工作副本');
    assert.equal(renamed.items[1].current_version.content_text, second.body);
    const ordered = await (
      await fetch(
        `${items}/reorder`,
        json('PUT', {
          baseRevision: renamed.revision,
          item_ids: [b.item_id, a.item_id, forcedResult.created_items[0].item_id],
        }),
      )
    ).json();
    assert.deepEqual(
      ordered.items.map((item: { label: string }) => item.label),
      ['第二场', '第一场调整版', '第一场'],
    );
    assert.deepEqual(
      ordered.items.map((item: { sort_order: number }) => item.sort_order),
      [10, 20, 30],
    );
    const moved = await (
      await fetch(`${items}/${b.item_id}`, json('PATCH', { baseRevision: ordered.revision, sort_order: 20 }))
    ).json();
    assert.deepEqual(
      moved.items.map((item: { label: string }) => item.label),
      ['第一场调整版', '第二场', '第一场'],
    );
  }));

test('startup migration backs up exact legacy JSON, preserves version and Raw IDs, and wipes only the target meeting on clear', async () =>
  fixture(async (root, store, url) => {
    const meeting = await localMeeting(store);
    const other = await localMeeting(store);
    const minutes = `${url}/${meeting.meeting_id}/minutes`;
    const records = path.join(root, 'meetings', 'records');
    const recordFile = path.join(records, `${meeting.meeting_id}.json`);
    const otherFile = path.join(records, `${other.meeting_id}.json`);
    const one = Buffer.from('第一场存量\r\n');
    const two = Buffer.from('第二场存量\r\n');
    const firstIdempotencyKey = randomUUID();
    const fileSource = (bytes: Buffer, filename: string) => ({
      text: bytes.toString(),
      original_filename: filename,
      file_base64: bytes.toString('base64'),
      file_format: 'txt',
      file_sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    const first = await store.importMinutes(meeting.meeting_id, {
      baseRevision: meeting.revision,
      requestId: firstIdempotencyKey,
      ...fileSource(one, '第一场.txt'),
    });
    const second = await store.importMinutes(meeting.meeting_id, {
      baseRevision: first.meeting.revision,
      requestId: randomUUID(),
      confirmReimport: true,
      ...fileSource(two, '第二场.txt'),
    });
    const pending = await store.beginRawRegistration(meeting.meeting_id, {
      baseRevision: second.meeting.revision,
      requestId: randomUUID(),
      import_id: second.imported.import_id,
      confirm: true,
    });
    const rawMeeting = pending.meeting;
    rawMeeting.raw_links[0] = { ...pending.link, status: 'linked', registered_at: pending.link.created_at };
    rawMeeting.raw_source_id = pending.link.raw_id;
    const { minute_items: _minuteItems, ...legacyMeeting } = rawMeeting;
    legacyMeeting.imports = rawMeeting.imports.map(({ item_id: _item, version_no: _number, ...version }) => version);
    const legacyBytes = Buffer.from(JSON.stringify(legacyMeeting, null, 2) + '\n');
    await writeFile(recordFile, legacyBytes);
    const otherBytes = await readFile(otherFile);
    await new MeetingStore(root).initialize();
    const backupNames = (await readdir(root)).filter((name) => name.startsWith('backup_before_multi_minutes_'));
    assert.equal(backupNames.length, 1);
    const backup = path.join(root, backupNames[0], 'records');
    assert.deepEqual(await readFile(path.join(backup, `${meeting.meeting_id}.json`)), legacyBytes);
    const migratedBytes = await readFile(recordFile);
    await new MeetingStore(root).initialize();
    assert.deepEqual(await readFile(recordFile), migratedBytes);
    assert.deepEqual(
      (await readdir(root)).filter((name) => name.startsWith('backup_before_multi_minutes_')),
      backupNames,
    );
    const view = await (await fetch(`${minutes}?view=legacy`)).json();
    assert.equal(view.items.length, 1);
    assert.equal(view.items[0].label, '第二场');
    const previous = view.items[0].versions;
    assert.deepEqual(
      previous.map((version: { version_id: string }) => version.version_id),
      [first.imported.import_id, second.imported.import_id],
    );
    const splitResponse = await fetch(
      `${minutes}/items/${view.items[0].item_id}/split-versions`,
      json('POST', {
        baseRevision: view.revision,
      }),
    );
    assert.equal(splitResponse.status, 200);
    let split = await splitResponse.json();
    assert.deepEqual(
      split.items.map((item: { label: string }) => item.label),
      ['第一场', '第二场'],
    );
    assert.equal(split.items[1].current_version.raw_record_id, pending.link.raw_id);
    for (const [index, item] of split.items.entries()) {
      const version = item.current_version;
      assert.equal(version.version_no, 1);
      assert.equal(version.version_id, previous[index].version_id);
      assert.equal(version.sha256, previous[index].sha256);
      const downloaded = await fetch(new URL(previous[index].download_url, minutes));
      assert.equal(downloaded.status, 200);
      assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), [one, two][index]);
    }
    const deletion = await fetch(
      `${minutes}/items/${split.items[0].item_id}`,
      json('DELETE', {
        baseRevision: split.revision,
        confirm: true,
      }),
    );
    split = await deletion.json();
    assert.equal(split.items[0].label, '第二场');
    assert.equal(split.local_minute_version_count, 2);
    assert.equal((await fetch(new URL(previous[0].download_url, minutes))).status, 404);
    await assert.rejects(
      store.importMinutes(meeting.meeting_id, {
        baseRevision: meeting.revision,
        requestId: firstIdempotencyKey,
        ...fileSource(one, '第一场.txt'),
      }),
      { code: 'MINUTES_REQUEST_DELETED' },
    );
    const allHidden = await (
      await fetch(
        `${minutes}/items/${split.items[0].item_id}`,
        json('DELETE', {
          baseRevision: split.revision,
          confirm: true,
        }),
      )
    ).json();
    assert.equal(allHidden.item_count, 0);
    assert.equal(allHidden.local_minute_version_count, 2);
    const detail = await (await fetch(`${url}/${meeting.meeting_id}`)).json();
    assert.deepEqual(detail.imports, []);
    assert.equal(detail.raw_links[0].raw_id, pending.link.raw_id);
    const manual = path.join(root, 'backup_before_multi_minutes_manual');
    await mkdir(manual);
    await writeFile(path.join(manual, `${meeting.meeting_id}.json`), legacyBytes);
    const cleared = await (
      await fetch(minutes, json('DELETE', { baseRevision: allHidden.revision, confirm: true }))
    ).json();
    assert.equal(cleared.local_minute_version_count, 0);
    assert(!(await readFile(recordFile, 'utf8')).includes('第一场存量'));
    await assert.rejects(readFile(path.join(backup, `${meeting.meeting_id}.json`)), { code: 'ENOENT' });
    assert.deepEqual(await readFile(path.join(backup, `${other.meeting_id}.json`)), otherBytes);
    assert.deepEqual(await readFile(path.join(manual, `${meeting.meeting_id}.json`)), legacyBytes);
  }));

test('only soft-deleted minutes still require clearing before storage authorization can be revoked', async () =>
  fixture(async (_root, store, url) => {
    const meeting = await localMeeting(store);
    const minutes = `${url}/${meeting.meeting_id}/minutes`;
    const created = await (
      await fetch(
        `${minutes}/items`,
        json('POST', {
          baseRevision: meeting.revision,
          source_type: 'text',
          content_text: '隐私正文',
        }),
      )
    ).json();
    assert.equal(created.items[0].label, '纪要 1');
    const removed = await (
      await fetch(
        `${minutes}/items/${created.items[0].item_id}`,
        json('DELETE', {
          baseRevision: created.revision,
          confirm: true,
        }),
      )
    ).json();
    const policy = { storage_mode: 'cloud_index', local_storage_authorized: false, raw_transfer_authorized: false };
    await assert.rejects(store.updatePolicy(meeting.meeting_id, { ...policy, baseRevision: removed.revision }), {
      code: 'LOCAL_COPIES_PENDING',
    });
    const cleared = await (
      await fetch(minutes, json('DELETE', { baseRevision: removed.revision, confirm: true }))
    ).json();
    const revoked = await store.updatePolicy(meeting.meeting_id, { ...policy, baseRevision: cleared.revision });
    assert.equal(revoked.local_storage_authorized, false);
    assert.equal(revoked.imports.length, 0);
  }));

test('explicit minutes endpoints isolate creation, replacement and lazy legacy snapshots (BE1–BE5)', async () =>
  fixture(async (_root, store, url) => {
    const meeting = await localMeeting(store);
    const endpoint = `${url}/${meeting.meeting_id}/minutes`;
    const add = async (revision: number) => {
      const form = new FormData();
      form.append('baseRevision', String(revision));
      form.append('file', new Blob(['原件正文']), '20261202觅决周会纪要_第二场.txt');
      const response = await fetch(endpoint, { method: 'POST', body: form });
      assert.equal(response.status, 201);
      return response.json();
    };
    const first = await add(meeting.revision);
    const second = await add(first.revision);
    assert.equal(second.items.length, 2);
    const [a, b] = second.items;
    assert.notEqual(a.id, b.id);
    assert.equal(a.label, '20261202觅决周会纪要_第二场');
    assert(second.items.every((item: { legacyVersionCount: number }) => item.legacyVersionCount === 1));
    const pending = await store.beginRawRegistration(meeting.meeting_id, {
      baseRevision: second.revision,
      requestId: randomUUID(),
      import_id: b.current_version.version_id,
      confirm: true,
    });
    const form = new FormData();
    form.append('baseRevision', String(pending.meeting.revision));
    form.append('file', new Blob(['替换正文']), '新文件.txt');
    const response = await fetch(`${endpoint}/${b.id}/content`, { method: 'PUT', body: form });
    assert.equal(response.status, 200);
    const replacement = await response.json();
    assert.deepEqual(replacement.items[0], a);
    assert.equal(replacement.items[1].label, b.label);
    assert.equal(replacement.items[1].content, '替换正文');
    assert.equal(replacement.items[1].originalFilename, '新文件.txt');
    assert.notEqual(replacement.items[1].sha256, b.sha256);
    assert.equal(replacement.items[1].legacyVersionCount, 1);
    assert.equal(await (await fetch(new URL(b.downloadUrl, endpoint))).text(), '原件正文');
    const retry = await store.beginRawRegistration(meeting.meeting_id, {
      baseRevision: second.revision,
      requestId: pending.link.request_id,
      import_id: b.current_version.version_id,
      confirm: true,
    });
    assert.equal(retry.imported.imported_minutes, '原件正文');
    const renamed = await (
      await fetch(`${endpoint}/items/${b.id}`, json('PATCH', { baseRevision: replacement.revision, label: '下半场' }))
    ).json();
    assert.equal(renamed.items[1].label, '下半场');
    assert.equal(renamed.items[1].content, '替换正文');
    const list = await (await fetch(endpoint)).json();
    assert.deepEqual(list.items[1].versions, []);
    const snapshots = await (await fetch(`${endpoint}/${b.id}/versions`)).json();
    assert.equal(snapshots.versions.length, 1);
    assert.equal(snapshots.versions[0].content, '替换正文');
    const old = await store.importMinutes(meeting.meeting_id, {
      baseRevision: renamed.revision,
      requestId: randomUUID(),
      text: '存量 v2',
      confirmReimport: true,
    });
    const legacy = await (await fetch(endpoint)).json();
    const target = legacy.items.find((item: { id: string }) => item.id === b.id);
    assert.equal(target.legacyVersionCount, 2);
    assert.equal(target.content, '存量 v2');
    assert.equal((await (await fetch(`${endpoint}/${b.id}/versions`)).json()).versions.length, 2);
    const split = await (
      await fetch(`${endpoint}/items/${b.id}/split-versions`, json('POST', { baseRevision: old.meeting.revision }))
    ).json();
    assert.equal(split.items.length, 3);
    assert(split.items.every((item: { legacyVersionCount: number }) => item.legacyVersionCount === 1));
  }));

test('long filename defaults and splitting preserve readable storage and Unicode labels', async () =>
  fixture(async (_root, store, url) => {
    const meeting = await localMeeting(store);
    const endpoint = `${url}/${meeting.meeting_id}/minutes`;
    const filename = '会'.repeat(99) + '😀' + '纪'.repeat(20) + '.txt';
    const form = new FormData();
    form.append('baseRevision', String(meeting.revision));
    form.append('file', new Blob(['长文件名正文']), filename);
    const created = await fetch(endpoint, { method: 'POST', body: form });
    assert.equal(created.status, 201);
    const added = await created.json();
    assert.equal(added.items[0].label, '会'.repeat(99));
    assert.equal(added.items[0].originalFilename, filename);
    assert.equal((await store.get(meeting.meeting_id))!.minute_items![0].label, '会'.repeat(99));
    const old = await store.importMinutes(meeting.meeting_id, {
      baseRevision: added.revision,
      requestId: randomUUID(),
      text: '旧版追加',
      original_filename: '字'.repeat(120) + '.txt',
      confirmReimport: true,
    });
    const split = await fetch(
      `${endpoint}/${added.items[0].id}/split-versions`,
      json('POST', { baseRevision: old.meeting.revision }),
    );
    assert.equal(split.status, 200);
    assert.equal((await store.get(meeting.meeting_id))!.minute_items!.length, 2);
    const result = await (await fetch(endpoint)).json();
    assert(result.items.every((item: { label: string }) => item.label.length <= 100));
  }));
