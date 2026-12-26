import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { parseLocation } from '../app/router/routes';
import { useAppRoute } from '../app/router/useAppRoute';

const first = 'f5a4b840-0290-44f2-a03f-6029516cfac3';
const second = '82fd4b59-90b8-4da5-88c8-ee14798350fe';

test('shared workspace link opens without history and rejects malformed IDs', () => {
  assert.equal(parseLocation({ search: `?space=${first}` }), 'workspace');
  assert.equal(parseLocation({ search: '?space=attach&ref=raw' }), 'home');
});

test('workspace navigation clears stale page parameters and restores its selected ID on Back', async () => {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost/?meeting=m1&minuteView=merged&keep=yes#notes',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  for (const [name, value] of Object.entries({
    window,
    document: window.document,
    navigator: window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  }
  const { act, createElement } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.getElementById('root')!);
  let route!: ReturnType<typeof useAppRoute>;
  function Harness() {
    route = useAppRoute();
    return createElement('div', null, route.page, route.spaceId);
  }
  async function goBack() {
    await act(async () => {
      const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
      window.history.back();
      await popped;
    });
  }
  try {
    await act(async () => root.render(createElement(Harness)));
    assert.equal(route.page, 'meeting');
    await act(async () => route.navigate('workspace', { spaceId: first }));
    assert.equal(route.page, 'workspace');
    assert.equal(route.spaceId, first);
    assert.equal(window.location.search, `?keep=yes&space=${first}`);
    await act(async () => route.navigate('workspace', { spaceId: second }));
    assert.equal(route.spaceId, second);
    await act(async () => route.navigate('home'));
    assert.equal(window.location.search, '?keep=yes');
    assert.equal(route.spaceId, undefined);
    await goBack();
    assert.equal(route.spaceId, second);
    await goBack();
    assert.equal(route.spaceId, first);
    await goBack();
    assert.equal(route.page, 'meeting');
    assert.equal(window.location.search, '?meeting=m1&minuteView=merged&keep=yes');
    assert.equal(window.location.hash, '#notes');

    await act(async () => {
      window.history.replaceState(null, '', `/?space=${first}&blueprintTab=weekly&week=2026-W53&keep=yes#notes`);
      window.dispatchEvent(new window.PopStateEvent('popstate'));
    });
    assert.equal(route.spaceId, first);
    assert.equal(window.location.search, `?space=${first}&keep=yes`);
  } finally {
    await act(async () => root.unmount());
    window.close();
  }
});
