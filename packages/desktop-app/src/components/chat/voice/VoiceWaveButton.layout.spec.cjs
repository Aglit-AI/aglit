const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');
const postcss = require('postcss');
const tailwind = require('tailwindcss');
const { test, expect } = require('@playwright/test');

// Isolated browser regression: actual component markup and production parent CSS.
// No server, authenticated browser/profile, remote page, microphone or network.
function markup(recordingState = 'idle', iconOnly = true, captureConfirmed) {
  const context = {
    exports: {},
    require: name => {
      if (name === 'react') return React;
      if (name === 'react/jsx-runtime') return require('react/jsx-runtime');
      if (name === 'lucide-react') return require('lucide-react');
      throw new Error(`Unexpected import: ${name}`);
    },
  };
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync(path.join(__dirname, 'VoiceWaveButton.tsx'), 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText,
    context
  );
  const button = renderToStaticMarkup(
    React.createElement(context.exports.VoiceWaveButton, {
      onClick() {},
      recordingState,
      audioLevel: 0,
      size: 40,
      iconOnly,
      captureConfirmed,
      label:
        captureConfirmed === false
          ? 'Cancel voice startup'
          : recordingState === 'idle'
            ? 'Speak'
            : 'Cancel listening',
      className: 'aglit-new-chat-speak-action shrink-0',
    })
  );
  return `<div class="aglit-new-chat-composer"><div class="aglit-new-chat-composer-actions">${button}</div></div>`;
}

// Compile only this component's utility classes; do not scan/build the app.
const utilityCss = postcss([
  tailwind({
    content: [{ raw: fs.readFileSync(path.join(__dirname, 'VoiceWaveButton.tsx'), 'utf8') }],
  }),
])
  .process('@tailwind base; @tailwind utilities;', { from: undefined })
  .then(result => result.css);
const css = fs.readFileSync(path.resolve(__dirname, '../../../index.css'), 'utf8');
for (const [name, viewport] of [
  ['mobile', { width: 390, height: 844 }],
  ['short', { width: 1024, height: 500 }],
  ['desktop', { width: 1024, height: 768 }],
]) {
  test(`${name} composer keeps icon-only controls square and accessible`, async ({ page }) => {
    await page.route('**/*', route => route.abort());
    await page.setViewportSize(viewport);
    for (const state of ['idle', 'connecting', 'recording']) {
      await page.setContent(`<style>${await utilityCss}${css}</style>${markup(state)}`);
      const label = state === 'idle' ? 'Speak' : 'Cancel listening';
      const button = page.getByRole('button', { name: label, exact: true });
      await expect(button).toHaveText('');
      await expect(button).toHaveAttribute('title', label);
      const geometry = await button.evaluate(element => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return {
          width: style.width,
          height: style.height,
          rectWidth: rect.width,
          rectHeight: rect.height,
        };
      });
      expect(geometry).toEqual({ width: '40px', height: '40px', rectWidth: 40, rectHeight: 40 });
      await button.focus();
      await expect(button).toBeFocused();
    }
    await page.screenshot({ path: test.info().outputPath(`${name}-composer.png`) });
  });
}

test('mobile labeled callers retain their wide action', async ({ page }) => {
  await page.route('**/*', route => route.abort());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.setContent(`<style>${await utilityCss}${css}</style>${markup('idle', false)}`);
  const button = page.getByRole('button', { name: 'Speak', exact: true });
  await expect(button).toHaveText('Speak');
  const rect = await button.boundingBox();
  expect(rect.width).toBeGreaterThanOrEqual(80);
  expect(rect.height).toBe(32);
});

test('unconfirmed startup uses a neutral loading icon inside the mobile composer', async ({
  page,
}) => {
  await page.route('**/*', route => route.abort());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.setContent(
    `<style>${await utilityCss}${css}</style>${markup('connecting', true, false)}`
  );
  const button = page.getByRole('button', { name: 'Cancel voice startup', exact: true });
  await expect(button).toHaveText('');
  expect(await button.evaluate(element => getComputedStyle(element).backgroundImage)).toBe('none');
  const rect = await button.boundingBox();
  expect(rect.width).toBe(40);
  expect(rect.height).toBe(40);
  await page.screenshot({ path: test.info().outputPath('pending-startup-composer.png') });
});
