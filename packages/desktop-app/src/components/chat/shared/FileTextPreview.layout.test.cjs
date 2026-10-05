const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');
const postcss = require('postcss');
const tailwind = require('tailwindcss');
const { chromium } = require('playwright');

// Render the real primitives and compile only their utilities. No app server or profile.
function loadComponent(filePath, imports = {}) {
  const context = {
    exports: {},
    require: name => {
      if (name.endsWith('.css')) return {};
      return imports[name] ?? require(name);
    },
  };
  const result = ts.transpileModule(fs.readFileSync(filePath, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
    },
    reportDiagnostics: true,
  });
  assert.equal(result.diagnostics.length, 0);
  vm.runInNewContext(result.outputText, context);
  return context.exports;
}

test('file previews stay bounded and outgoing previews cannot cover following speech', async () => {
  const codePath = path.resolve(__dirname, '../live-stream/CodePreview.tsx');
  const filePath = path.join(__dirname, 'FileTextPreview.tsx');
  const code = loadComponent(codePath);
  const { FileTextContent } = loadComponent(filePath, { '../live-stream/CodePreview': code });
  const content = Array.from({ length: 50 }, (_, i) => `Build log line ${i + 1}`).join('\n');
  const markup = renderToStaticMarkup(React.createElement(FileTextContent, { content }));
  const utilities = await postcss([
    tailwind({ content: [{ raw: [fs.readFileSync(codePath, 'utf8'), fs.readFileSync(filePath, 'utf8')].join('\n') }] }),
  ]).process('@tailwind base; @tailwind utilities;', { from: undefined });
  const css = fs.readFileSync(path.resolve(__dirname, '../../../index.css'), 'utf8');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.abort());
    for (const width of [390, 658]) {
      await page.setViewportSize({ width, height: 900 });
      await page.setContent(`<style>${utilities.css}${css}</style><main style="padding:20px"><p>Read pre-upload build outcome</p><div id="file">${markup}</div><p id="speech">I’m verifying the combined revision before deployment.</p></main>`);
      const geometry = await page.evaluate(() => {
        const file = document.querySelector('#file');
        const preview = document.querySelector('[data-code-preview]');
        const scroll = preview.querySelector('.overflow-auto');
        return {
          height: file.getBoundingClientRect().height,
          previewHeight: preview.getBoundingClientRect().height,
          scrollHeight: scroll.scrollHeight,
          clientHeight: scroll.clientHeight,
          gap: document.querySelector('#speech').getBoundingClientRect().top - file.getBoundingClientRect().bottom,
        };
      });
      assert.equal(geometry.height, 144);
      assert.ok(geometry.previewHeight <= 144);
      assert.ok(geometry.scrollHeight > geometry.clientHeight);
      assert.ok(geometry.gap >= 0);
      await page.locator('[data-code-preview] .overflow-auto').evaluate(e => { e.scrollTop = e.scrollHeight; });
      assert.ok(await page.locator('[data-code-preview] .overflow-auto').evaluate(e => e.scrollTop > 0));
      if (process.env.AGLIT_LAYOUT_PROOF_DIR) {
        fs.mkdirSync(process.env.AGLIT_LAYOUT_PROOF_DIR, { recursive: true });
        await page.screenshot({ path: path.join(process.env.AGLIT_LAYOUT_PROOF_DIR, `file-preview-${width}.png`) });
      }
    }
    // Make the outgoing fixture hit-testable so this checks paint clipping, not its inertness.
    await page.setContent(`<style>${utilities.css}${css}</style><main style="padding:20px"><div class="timeline-tool-transition"><div class="timeline-tool-outgoing" style="pointer-events:auto">${markup}</div><div style="height:24px">Next tool request</div></div><p id="speech" style="height:180px">Following assistant speech</p></main>`);
    const hit = await page.evaluate(() => {
      const speech = document.querySelector('#speech').getBoundingClientRect();
      return Boolean(document.elementFromPoint(speech.left + 20, speech.top + 20)?.closest('#speech'));
    });
    assert.equal(hit, true, 'outgoing file content must not cover the next message');
  } finally {
    await browser.close();
  }
});