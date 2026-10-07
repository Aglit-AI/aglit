const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const esbuild = require('esbuild');
const postcss = require('postcss');
const tailwind = require('tailwindcss');
const { chromium } = require('playwright');

test('loaded chat rows reserve space as messages and delayed proofs grow', async () => {
  const component = path.join(__dirname, 'TimelineRows.tsx');
  const entry = `
    const React = require('react');
    const { createRoot } = require('react-dom/client');
    const { flushSync } = require('react-dom');
    const { TimelineRows } = require(${JSON.stringify(component)});
    const root = createRoot(document.getElementById('root'));
    window.renderRows = (repeats = 1, proofHeight = 0) => flushSync(() => root.render(
      React.createElement(TimelineRows, { rows: Array.from({length: 20}, (_, i) => ({
        key: 'message-' + i,
        content: React.createElement('article', { 'data-message': i },
          React.createElement('p', {}, 'AGLE 10/4/2026, 9:07:16 PM'),
          React.createElement('p', {}, i < 2 ? 'The behavior tests are passing. The type check found missing root configuration files in the sparse checkout; I’m correcting that build setup before committing and deploying. '.repeat(i === 0 ? repeats : 1) : 'Later message ' + i),
          i === 1 && proofHeight ? React.createElement('div', {style: {height: proofHeight, background: '#eee'}}, 'Delayed proof preview') : null)
      })) })
    ));
    window.renderRows();
  `;
  const bundle = await esbuild.build({
    stdin: { contents: entry, resolveDir: __dirname },
    bundle: true,
    write: false,
    platform: 'browser',
    jsx: 'automatic',
    nodePaths: [path.dirname(require.resolve('react/package.json')) + '/..'],
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const css = await postcss([tailwind({ content: [{raw: fs.readFileSync(component, 'utf8')}] })])
    .process('@tailwind base; @tailwind utilities;', { from: undefined });
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.abort());
    for (const width of [390, 658]) {
      await page.setViewportSize({ width, height: 900 });
      await page.setContent('<style>' + css.css + ' article{font:16px/1.5 sans-serif;padding:12px} article p{margin:0 0 8px}</style><main id="root"></main>');
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      await page.evaluate(() => { window.firstRow = document.querySelector('[data-timeline-entry-key]'); });
      for (const [repeats, proofHeight] of [[1, 0], [4, 144], [1, 300]]) {
        await page.evaluate(([r, h]) => window.renderRows(r, h), [repeats, proofHeight]);
        const state = await page.evaluate(() => {
          const rows = [...document.querySelectorAll('[data-timeline-entry-key]')];
          const rectangles = rows.map(e => e.getBoundingClientRect());
          return {
            count: rows.length,
            sameFirstRow: rows[0] === window.firstRow,
            overlaps: rectangles.slice(1).some((rect, i) => rect.top < rectangles[i].bottom),
          };
        });
        assert.equal(state.count, 20);
        assert.equal(state.sameFirstRow, true);
        assert.equal(state.overlaps, false);
      }
      if (process.env.AGLIT_LAYOUT_PROOF_DIR) {
        fs.mkdirSync(process.env.AGLIT_LAYOUT_PROOF_DIR, { recursive: true });
        await page.screenshot({ path: path.join(process.env.AGLIT_LAYOUT_PROOF_DIR, `chat-rows-${width}.png`) });
      }
    }
  } finally {
    await browser.close();
  }
});