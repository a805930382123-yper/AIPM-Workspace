import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import type { Meeting, MeetingMinuteItem, MeetingMinutesView } from '../app/api';
import { parseLocation } from '../app/router/routes';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
const { window } = dom;
for (const [name, value] of Object.entries({
  window,
  document: window.document,
  navigator: window.navigator,
  HTMLElement: window.HTMLElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLTextAreaElement: window.HTMLTextAreaElement,
  Event: window.Event,
  MouseEvent: window.MouseEvent,
  Node: window.Node,
  FormData: window.FormData,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { MeetingMinutes } = await import('../app/MeetingMinutes.tsx');
const meeting = {
  meeting_id: 'meeting-01',
  revision: 1,
  imports: [],
  capabilities: { canImportMinutes: true },
} as unknown as Meeting;
const endpoint = `/api/meetings/${meeting.meeting_id}/minutes`;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const button = (name: string) => {
  const result = [...document.querySelectorAll('button')].find((value) => value.textContent === name);
  assert(result, `找不到按钮 ${name}`);
  return result;
};
async function click(element: HTMLElement) {
  await act(async () => {
    element.click();
    await tick();
  });
}
function item(id: string, label: string, content: string, index: number): MeetingMinuteItem {
  const version = {
    version_id: `${id}-v1`,
    version_no: 1,
    source_type: 'file' as const,
    filename: `${label}.txt`,
    sha256: 'f'.repeat(64),
    download_url: `${endpoint}/${id}-v1/file`,
    raw_registered: false,
    raw_record_id: null,
    raw_registered_at: null,
    created_at: '2026-12-02T07:00:00.000Z',
    content_text: `原始 ${content}`,
    editable_minutes: `已保存 ${content}\n`,
  };
  return {
    item_id: id,
    label,
    sort_order: (index + 1) * 10,
    current_version_id: version.version_id,
    version_count: 1,
    current_version: version,
    versions: [version],
  };
}
function view(items: MeetingMinuteItem[], revision = 1, local = items.length): MeetingMinutesView {
  return {
    meeting_id: meeting.meeting_id,
    revision,
    items,
    item_count: items.length,
    local_minute_version_count: local,
  };
}
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

test('minute deep links survive mounting and merged preview follows ordered saved copies with exact clipboard text', async () => {
  const list = [item('a', '第一场', 'A', 0), item('b', '第二场', 'B', 1), item('c', '第三场', 'C', 2)];
  let copied = '';
  let scrolled = '';
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied = text;
      },
    },
  });
  window.HTMLElement.prototype.scrollIntoView = function () {
    scrolled = this.id;
  };
  window.history.replaceState({}, '', '/?meeting=meeting-01&minuteItem=b&keep=yes#top');
  assert.equal(parseLocation(window.location, {}), 'meeting');
  globalThis.fetch = (async () => reply(view(list))) as typeof fetch;
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () => {
      root.render(<MeetingMinutes meeting={meeting} onRefresh={() => {}} />);
      await tick();
    });
    assert.equal(button('第二场').getAttribute('aria-pressed'), 'true');
    assert.match(document.querySelector('.meeting-minute-reader')!.textContent!, /已保存 B/);
    assert.equal(document.querySelector('[aria-label="查看纪要版本"]'), null);
    await click(button('合并预览'));
    const search = new URLSearchParams(window.location.search);
    assert.equal(search.get('minuteView'), 'merged');
    assert.equal(search.get('minuteItem'), null);
    assert.equal(search.get('keep'), 'yes');
    assert.equal(window.location.hash, '#top');
    assert.equal(parseLocation(window.location, {}), 'meeting');
    const entries = [...document.querySelectorAll('.meeting-minute-merged-section')];
    assert.deepEqual(
      entries.map((section) => section.querySelector('h4')!.textContent),
      ['01 / 第一场 · 第一场.txt', '02 / 第二场 · 第二场.txt', '03 / 第三场 · 第三场.txt'],
    );
    await click(document.querySelectorAll<HTMLButtonElement>('[aria-label="合并纪要目录"] button')[2]);
    assert.equal(scrolled, 'minute-section-c');
    await click(button('一键复制全文'));
    assert.equal(
      copied,
      [
        '## 01 / 第一场 · 第一场.txt\n\n已保存 A\n',
        '## 02 / 第二场 · 第二场.txt\n\n已保存 B\n',
        '## 03 / 第三场 · 第三场.txt\n\n已保存 C\n',
      ].join('\n\n'),
    );
    await click(entries[2].querySelector('button')!);
    assert.equal(new URLSearchParams(window.location.search).get('minuteItem'), 'c');
    await act(async () => {
      const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
      window.history.back();
      await popped;
      await tick();
    });
    assert.equal(button('合并预览').getAttribute('aria-pressed'), 'true');
  } finally {
    await act(async () => root.unmount());
  }
});

test('nine selected files upload in 8+1 chunks, retaining only failures and duplicates for separate action', async () => {
  window.history.replaceState({}, '', '/?meeting=meeting-01');
  let saved: MeetingMinuteItem[] = [];
  let revision = 1;
  const batches: { revision: string; names: string[]; forced: boolean }[] = [];
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return reply(view(saved, revision));
    const form = init.body as unknown as FormData;
    const names = (form.getAll('files[]') as File[]).map((file) => file.name);
    const labels = form.getAll('labels[]').map(String);
    const forced = form.get('allow_duplicate') === 'true';
    batches.push({ revision: String(form.get('baseRevision')), names, forced });
    const bad = names.indexOf('坏.docx');
    const duplicate = !forced ? names.indexOf('重复.txt') : -1;
    const created = names.flatMap((name, index) =>
      index === bad || index === duplicate ? [] : [item(name, labels[index], name, saved.length + index)],
    );
    saved = [...saved, ...created];
    revision += 1;
    return reply(
      {
        ...view(saved, revision),
        created_items: created,
        failed_files:
          bad < 0 ? [] : [{ index: bad, filename: names[bad], reason: '文件正文无法读取', code: 'INVALID_FILE' }],
        duplicate_files: duplicate < 0 ? [] : [{ index: duplicate, filename: names[duplicate], label: '第一场' }],
      },
      201,
    );
  }) as typeof fetch;
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () => {
      root.render(<MeetingMinutes meeting={meeting} onRefresh={() => {}} />);
      await tick();
    });
    await click(button('上传文件'));
    const files = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const names = [
      '第一场.txt',
      '重复.txt',
      '坏.docx',
      '第四场.txt',
      '第五场.txt',
      '第六场.txt',
      '第七场.txt',
      '第八场.txt',
      '第九场.txt',
    ];
    const selection = names.map((name) => new window.File(['内容'], name));
    assert.equal(files.multiple, true);
    await act(async () => {
      Object.defineProperty(files, 'files', { value: selection, configurable: true });
      files.dispatchEvent(new window.Event('change', { bubbles: true }));
      await tick();
    });
    assert.equal(document.querySelectorAll('.meeting-minute-upload-list li').length, 9);
    await click(button('确认导入'));
    assert.deepEqual(
      batches.map((batch) => [batch.revision, batch.names.length]),
      [
        ['1', 8],
        ['2', 1],
      ],
    );
    assert.equal(button('第一场').getAttribute('aria-pressed'), 'true');
    assert.equal(document.querySelectorAll('.meeting-minute-upload-list li').length, 2);
    assert.match(document.querySelector('.meeting-minute-upload-list')!.textContent!, /内容完全一致.*文件正文无法读取/);
    await click(button('仍添加重复文件'));
    assert.deepEqual(batches[2], { revision: '3', names: ['重复.txt'], forced: true });
    assert.equal(document.querySelectorAll('.meeting-minute-upload-list li').length, 1);
    await click(document.querySelector('[aria-label="移除 坏.docx"]')!);
    assert.equal(document.querySelectorAll('.meeting-minute-upload-list li').length, 0);
  } finally {
    await act(async () => root.unmount());
  }
});

test.after(() => dom.window.close());
