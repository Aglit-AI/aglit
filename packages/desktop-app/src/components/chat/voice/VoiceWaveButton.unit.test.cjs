const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');

function renderButton(props) {
  const context = {
    exports: {},
    require: name => {
      if (name === 'react') return React;
      if (name === 'react/jsx-runtime') return require('react/jsx-runtime');
      if (name === 'lucide-react') return { Loader2: () => React.createElement('svg') };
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
  return renderToStaticMarkup(
    React.createElement(context.exports.VoiceWaveButton, {
      onClick() {},
      recordingState: 'idle',
      audioLevel: 0,
      size: 40,
      ...props,
    })
  );
}

for (const [recordingState, label] of [
  ['idle', 'Speak'],
  ['connecting', 'Cancel listening'],
  ['recording', 'Cancel listening'],
]) {
  test(`icon-only ${recordingState} keeps its accessible action and compact geometry`, () => {
    const html = renderButton({ recordingState, label, iconOnly: true });
    assert.ok(html.includes(`aria-label="${label}"`));
    assert.ok(html.includes('width:40px;height:40px'));
    assert.ok(!html.includes(`<span`));
    assert.ok(!html.includes('min-width:'));
    assert.ok(html.includes('<div'));
  });
}

test('idle labeled Speak buttons are blue with a white waveform and visible text', () => {
  const html = renderButton({ label: 'Speak' });
  assert.ok(html.includes('bg-blue-600'));
  assert.ok(html.includes('bg-white'));
  assert.ok(html.includes('aria-label="Speak"'));
  assert.ok(html.includes('>Speak</span>'));
  assert.ok(html.includes('min-width:102px'));
});

module.exports = { renderButton };

test('processing Speak remains blue while showing its loading indicator', () => {
  const html = renderButton({ recordingState: 'processing', label: 'Speak' });
  assert.ok(html.includes('bg-blue-600'));
  assert.ok(html.includes('<svg'));
});

test('unconfirmed connecting capture stays neutral with a loading icon', () => {
  const html = renderButton({
    recordingState: 'connecting',
    label: 'Cancel voice startup',
    iconOnly: true,
    captureConfirmed: false,
  });
  assert.ok(html.includes('<svg'));
  assert.ok(!html.includes('from-red-500'));
  assert.ok(html.includes('aria-label="Cancel voice startup"'));
});

test('legacy connecting callers keep active styling unless capture confirmation is supplied', () => {
  const html = renderButton({ recordingState: 'connecting', label: 'Connecting' });
  assert.ok(html.includes('from-red-500'));
});
