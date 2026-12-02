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
    id,
    content: version.editable_minutes,
    originalFilename: version.filename,
    downloadUrl: version.download_url,
    sha256: version.sha256,
    updatedAt: version.created_at,
    legacyVersionCount: 1,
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

test('nine selected files upload in 8+1 chunks, accepting duplicate files and retaining failures', async () => {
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
    const duplicate = -1;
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
    await click(button('＋ 添加第一份会议纪要'));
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
    await click(button('添加纪要'));
    assert.deepEqual(
      batches.map((batch) => [batch.revision, batch.names.length]),
      [
        ['1', 8],
        ['2', 1],
      ],
    );
    assert.equal(button('第九场').getAttribute('aria-pressed'), 'true');
    assert.equal(saved.length, 8);
    assert.equal(document.querySelectorAll('.meeting-minute-upload-list li').length, 1);
    assert.match(document.querySelector('.meeting-minute-upload-list')!.textContent!, /文件正文无法读取/);
    await click(document.querySelector('[aria-label="移除 坏.docx"]')!);
    assert.equal(document.querySelectorAll('.meeting-minute-upload-list li').length, 0);
  } finally {
    await act(async () => root.unmount());
  }
});

async function typeText(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const prototype =
      element.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(new window.Event('input', { bubbles: true }));
    await tick();
  });
}

test('empty state has no resident import form; add overlay supports file and text without mode radios (UI1, UI4)', async () => {
  globalThis.fetch = (async () => reply(view([]))) as typeof fetch;
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () => {
      root.render(<MeetingMinutes meeting={meeting} onRefresh={() => {}} />);
      await tick();
    });
    assert(button('＋ 添加第一份会议纪要'));
    assert.equal(document.querySelector('[role="tablist"]'), null);
    assert.equal(document.querySelector('[role="tabpanel"]'), null);
    assert.equal(document.querySelector('input[type="file"], textarea'), null);
    await click(button('＋ 添加第一份会议纪要'));
    assert(document.querySelector('[role="dialog"][aria-label="添加会议纪要"]'));
    assert.equal(document.querySelector('input[type="radio"]'), null);
    assert(button('添加纪要'));
    await click(button('上传文件'));
    assert(document.querySelector('input[type="file"]'));
    await click(button('关闭'));
    assert.equal(document.querySelector('input[type="file"], textarea'), null);
  } finally {
    await act(async () => root.unmount());
  }
});

test('reading tabs stay clean; per-minute actions require confirmation; history is lazy and splits (UI2–UI4)', async () => {
  let saved = [item('a', '第一场', 'A', 0), item('b', '第二场', 'B', 1)];
  saved[1] = { ...saved[1], version_count: 2, legacyVersionCount: 2 };
  let historyGets = 0;
  let deletes = 0;
  let split = 0;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url.endsWith('/versions') && !init?.method) {
      historyGets++;
      return reply({
        versions: [
          {
            versionId: 'b-v1',
            versionLabel: 'v1',
            originalFilename: '旧.txt',
            content: '旧历史正文',
            createdAt: '2026-12-02T07:00:00Z',
          },
          {
            versionId: 'b-v2',
            versionLabel: 'v2',
            originalFilename: '新.txt',
            content: '新历史正文',
            createdAt: '2026-12-02T08:00:00Z',
          },
        ],
      });
    }
    if (init?.method === 'DELETE') {
      deletes++;
      saved = saved.filter((entry) => !url.endsWith(entry.item_id));
      return reply(view(saved, 2));
    }
    if (url.endsWith('/split-versions')) {
      split++;
      saved = [
        ...saved.map((entry) => ({ ...entry, version_count: 1, legacyVersionCount: 1 })),
        item('c', '新', '独立 C', 2),
      ];
      return reply(view(saved, 2));
    }
    return reply(view(saved));
  }) as typeof fetch;
  window.history.replaceState({}, '', '/?meeting=meeting-01&minuteItem=a');
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () => {
      root.render(<MeetingMinutes meeting={meeting} onRefresh={() => {}} />);
      await tick();
    });
    assert.match(document.querySelector('.meeting-minute-header h3')!.textContent!, /本地会议纪要 · 2 份/);
    assert.equal(document.querySelectorAll('[role="tab"]').length, 2);
    assert.equal(document.querySelector('input[type="file"], input[type="radio"], textarea, select'), null);
    assert.equal(document.querySelector('.meeting-minute-split-hint'), null);
    const actions = document.querySelector('.meeting-minute-item-more')!;
    assert.equal(actions.querySelector('button')!.textContent, '重命名');
    assert.equal(
      [...actions.querySelectorAll('button')].some((node) => node.textContent?.includes('查看历史版本')),
      false,
    );
    assert(button('删除此份').closest('details'));
    assert.equal(button('删除此份').previousElementSibling?.tagName, 'HR');
    assert.equal(document.querySelector('.meeting-minute-meta > code'), null);
    await click(button('删除此份'));
    assert.equal(deletes, 0);
    assert(document.querySelector('[role="dialog"][aria-label="删除此份纪要"]'));
    assert(button('确认删除').classList.contains('danger-fill'));
    await click(button('取消'));
    await click(button('替换这份内容'));
    assert.match(
      document.querySelector('[role="dialog"]')!.textContent!,
      /将替换「第一场」的正文与原文件，不会新建独立标签/,
    );
    assert.equal(document.querySelector('input[type="radio"]'), null);
    assert(button('确认替换'));
    await click(button('关闭'));
    await click(button('第二场'));
    assert.equal(historyGets, 0);
    button('查看历史版本（2）').focus();
    await click(button('查看历史版本（2）'));
    assert.equal(historyGets, 1);
    assert.match(document.querySelector('[role="dialog"]')!.textContent!, /旧历史正文.*新历史正文/);
    assert.equal(document.querySelector('[role="dialog"] textarea'), null);
    await act(async () => {
      document
        .querySelector('[role="dialog"]')!
        .dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await tick();
    });
    assert.equal(document.activeElement, document.querySelector('[aria-label="此份纪要更多操作"]'));
    button('查看历史版本（2）').focus();
    await click(button('查看历史版本（2）'));
    assert.equal(historyGets, 2);

    await click(button('拆分为独立纪要'));
    assert.equal(split, 1);
    assert.equal(document.querySelectorAll('[role="tab"]').length, 3);
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.equal(
      [...document.querySelectorAll('button')].some((node) => node.textContent?.includes('查看历史版本')),
      false,
    );
  } finally {
    await act(async () => root.unmount());
  }
});

test('add, rename, replace and confirmed delete keep independent tabs and deterministic selection', async () => {
  let saved = [item('a', '第一场', 'A', 0)];
  let revision = 1;
  const requests: { url: string; method: string }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (!init?.method) return reply(view(saved, revision));
    requests.push({ url, method: init.method });
    const body = JSON.parse(init.body as string);
    revision++;
    if (init.method === 'POST') {
      const added = item('b', body.label, body.content, 1);
      saved.push(added);
      return reply({ ...view(saved, revision), created_items: [added] }, 201);
    }
    if (init.method === 'PATCH')
      saved = saved.map((entry) => (entry.item_id === 'b' ? { ...entry, label: body.label } : entry));
    if (init.method === 'PUT') {
      saved = saved.map((entry) =>
        entry.item_id === 'b'
          ? {
              ...entry,
              content: body.content,
              current_version: { ...entry.current_version, editable_minutes: body.content },
            }
          : entry,
      );
      return reply({ ...view(saved, revision), item: saved[1] });
    }
    if (init.method === 'DELETE') saved = saved.filter((entry) => !url.endsWith('/' + entry.item_id));
    return reply(view(saved, revision));
  }) as typeof fetch;
  window.history.replaceState({}, '', '/?meeting=meeting-01&minuteItem=a');
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () => {
      root.render(<MeetingMinutes meeting={meeting} onRefresh={() => {}} />);
      await tick();
    });
    await click(button('＋ 添加纪要'));
    await typeText(document.querySelector('[aria-label="粘贴会议纪要"]')!, '第二场正文');
    await typeText(document.querySelector('[role="dialog"] input')!, '第二场');
    await click(button('添加纪要'));
    assert.equal(button('第二场').getAttribute('aria-selected'), 'true');
    assert.match(document.body.textContent!, /已添加「第二场」/);
    await click(button('重命名'));
    await typeText(document.querySelector('[aria-label="分场标签"]')!, '下半场');
    await act(async () => {
      document.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
      await tick();
    });
    assert.equal(button('下半场').getAttribute('aria-selected'), 'true');
    await click(button('替换这份内容'));
    await typeText(document.querySelector('[aria-label="粘贴会议纪要"]')!, '替换后的正文');
    await click(button('确认替换'));
    assert.equal(button('下半场').getAttribute('aria-selected'), 'true');
    assert.match(document.querySelector('.meeting-minute-reader')!.textContent!, /替换后的正文/);
    assert.equal(saved[0].content, '已保存 A\n');
    assert.match(document.body.textContent!, /已替换「下半场」的内容/);
    button('删除此份').focus();
    await click(button('删除此份'));
    assert.equal(requests.filter((entry) => entry.method === 'DELETE').length, 0);
    await click(button('确认删除'));
    assert.equal(button('第一场').getAttribute('aria-selected'), 'true');
    assert.equal(document.activeElement, button('第一场'));
    assert.deepEqual(
      requests.map((entry) => [entry.method, entry.url]),
      [
        ['POST', endpoint],
        ['PATCH', `${endpoint}/items/b`],
        ['PUT', `${endpoint}/b/content`],
        ['DELETE', `${endpoint}/items/b`],
      ],
    );
    button('删除此份').focus();
    await click(button('删除此份'));
    await click(button('确认删除'));
    assert.equal(document.querySelectorAll('[role="tab"]').length, 0);
    assert.equal(document.activeElement, button('＋ 添加第一份会议纪要'));
  } finally {
    await act(async () => root.unmount());
  }
});

test.after(() => dom.window.close());
