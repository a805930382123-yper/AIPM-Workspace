import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import { FlowDiagram } from '../app/pages/product-blueprint/BlueprintCanvas';

test('flow labels and captions remain text in the native SVG', () => {
  const label = '<script>marker</script><img onerror="marker">';
  const html = renderToStaticMarkup(
    createElement(FlowDiagram, {
      flow: {
        id: 'f',
        name: '业务流程',
        nodes: [{ id: 'n', label, featureIds: ['feature'] }],
        edges: [{ from: 'n', to: 'n', label }],
      },
      select: () => {},
    }),
  );
  const fragment = JSDOM.fragment(html);
  assert.equal(fragment.querySelectorAll('script,img,[onerror]').length, 0);
  assert.equal(fragment.querySelector('g[role=button]')?.getAttribute('aria-label'), label);
  assert.equal(fragment.querySelector('path + title')?.textContent, label);
});
