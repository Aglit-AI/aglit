const { test } = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

test('preview timer follows visible demand for the exact desktop', () => {
  const document = new EventTarget();
  const timers = new Set();
  let id = 0, samples = 0, unsubscribe;
  const window = {
    setInterval(fn, ms) { assert.equal(ms, 2000); timers.add(++id); return id; },
    clearInterval(handle) { timers.delete(handle); },
  };
  const visibility = state => {
    document.visibilityState = state;
    document.dispatchEvent(new Event('visibilitychange'));
  };
  const react = {
    useEffect() {}, useCallback: callback => callback,
    useSyncExternalStore(subscribe, read) {
      unsubscribe = subscribe(() => {});
      return read();
    },
  };
  const transport = {
    customerHostMediaReadScope: () => ({ namespace: 'qa', epoch: 1 }),
    subscribeCustomerHostTransport: () => () => {},
  };
  const source = readFileSync(join(__dirname, 'nativeDesktopPreviewFrame.ts'), 'utf8');
  const code = ts.transpileModule(source.replaceAll('import.meta.hot', 'undefined'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const api = {};
  new Function('require', 'exports', 'window', 'document', code)(
    name => name === 'react' ? react : transport, api, window, document);
  visibility('visible');
  const stop = api.scheduleDesktopPreview(JSON.stringify(['qa', 1, 'mac']), () => samples++);
  const mount = device => {
    api.useNativeDesktopPreviewFrame(device, true);
    return unsubscribe;
  };
  const other = mount('other');
  assert.equal(timers.size, 0);
  const first = mount('mac'), second = mount('mac');
  assert.equal(timers.size, 1);
  assert.equal(samples, 1);
  first();
  assert.equal(timers.size, 1);
  visibility('hidden');
  assert.equal(timers.size, 0);
  visibility('visible');
  visibility('visible');
  assert.equal(samples, 2);
  assert.equal(timers.size, 1);
  second();
  assert.equal(timers.size, 0);
  const last = mount('mac');
  assert.equal(samples, 3);
  stop();
  visibility('visible');
  assert.equal(timers.size, 0);
  last();
  other();
});
