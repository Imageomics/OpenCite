import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

// Smoke test: `vite build` does not flag undefined identifiers, so render each
// page of App to catch ReferenceErrors (e.g. values lost in a merge).
const PAGES = [
  { page: 'generator', heading: 'Generate citation metadata from one clean form.' },
  { page: 'review', heading: 'Run a citation health review for any GitHub repository.' },
];

test('App renders the generator and review pages without throwing', async () => {
  const originalWindow = globalThis.window;
  globalThis.window = {
    localStorage: { getItem: () => null, setItem: () => {} },
    matchMedia: () => ({ matches: false }),
  };

  try {
    for (const { page, heading } of PAGES) {
      const server = await createServer({
        server: { middlewareMode: true, hmr: false },
        appType: 'custom',
        logLevel: 'silent',
        plugins: [{
          name: 'initial-page',
          transform: (code, id) => (id.endsWith('/src/App.jsx')
            ? code.replace(/useState\(['"]generator['"]\)/, `useState('${page}')`)
            : null),
        }],
      });
      try {
        const { default: App } = await server.ssrLoadModule('/src/App.jsx');
        const html = renderToStaticMarkup(React.createElement(App));
        assert.ok(html.includes(heading), `${page} page should render its heading`);
      } finally {
        await server.close();
      }
    }
  } finally {
    if (originalWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = originalWindow;
    }
  }
});
