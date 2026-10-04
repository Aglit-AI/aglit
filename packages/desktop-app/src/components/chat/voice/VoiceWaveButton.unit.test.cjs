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

test('existing labeled buttons retain visible text', () => {
  const html = renderButton({ label: 'Speak' });
  assert.ok(html.includes('aria-label="Speak"'));
  assert.ok(html.includes('>Speak</span>'));
  assert.ok(html.includes('min-width:102px'));
});

module.exports = { renderButton };
