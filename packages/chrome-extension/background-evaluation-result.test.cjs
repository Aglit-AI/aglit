const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8');
function load(scripting, runtime) {
  let calls = 0;
  const context = vm.createContext({
    executeScriptInTab: async () => {
      if (scripting instanceof Error) throw scripting;
      return scripting;
    },
    executeScriptViaDebugger: async () => {
      calls++;
      return runtime;
    },
    describeDebuggerException: details => details.exception?.description || details.text,
  });
  vm.runInContext(
    source.slice(
      source.indexOf('async function executeScriptViaDebuggerWithResult('),
      source.indexOf('async function executeUserScriptViaDebugger(')
    ),
    context
  );
  return { context, calls: () => calls };
}
for (const result of [[], undefined, null, [null]]) {
  test(`missing scripting frame ${JSON.stringify(result)} fails without replay`, async () => {
    const harness = load(result);
    const response = await harness.context.executeScriptWithFallback(
      42,
      'sideEffect()',
      Date.now() + 1000
    );
    assert.equal(response.ok, false);
    assert.match(response.error, /no.*frame.*result/i);
    assert.equal(harness.calls(), 0);
  });
}
for (const value of [null, false, 0, '', { elements: [] }]) {
  test(`explicit scripting value ${JSON.stringify(value)} remains successful`, async () => {
    const harness = load([{ frameId: 0, result: value }]);
    const response = await harness.context.executeScriptWithFallback(
      42,
      'read()',
      Date.now() + 1000
    );
    assert.equal(response.ok, true);
    assert.equal(response.result, value);
  });
}
for (const runtime of [undefined, {}, { result: null }, { result: { type: 'object' } }]) {
  test(`missing debugger value ${JSON.stringify(runtime)} fails`, async () => {
    const harness = load([], runtime);
    const response = await harness.context.executeScriptViaDebuggerWithResult(42, 'read()');
    assert.equal(response.ok, false);
    assert.match(response.error, /no.*(remote object|value)/i);
  });
}
test('debugger explicit null and undefined are distinct successful values', async () => {
  for (const [remote, expected] of [
    [{ type: 'object', subtype: 'null', value: null }, null],
    [{ type: 'undefined' }, undefined],
  ]) {
    const harness = load([], { result: remote });
    const response = await harness.context.executeScriptViaDebuggerWithResult(42, 'read()');
    assert.equal(response.ok, true);
    assert.equal(response.result, expected);
  }
});
test('renderer exceptions keep their precise description', async () => {
  const message = 'Execution context was destroyed: fixture detail';
  const harness = load([], { exceptionDetails: { exception: { description: message } } });
  const response = await harness.context.executeScriptViaDebuggerWithResult(42, 'read()');
  assert.equal(response.ok, false);
  assert.equal(response.error, message);
});

test('Chrome optional result represents evaluated undefined without null conversion', async () => {
  const harness = load([{ frameId: 0 }]);
  const response = await harness.context.executeScriptWithFallback(42, 'void 0', Date.now() + 1000);
  assert.equal(response.ok, true);
  assert.equal(response.result, undefined);
  assert.equal(harness.calls(), 0);
});

test('timeouts and precise renderer script errors are not replayed', async () => {
  for (const input of [
    new Error('Script execution timed out'),
    [{ result: { __aglit_error: true, message: 'ReferenceError: fixtureName is not defined' } }],
  ]) {
    const harness = load(input);
    const response = await harness.context.executeScriptWithFallback(
      42,
      'sideEffect()',
      Date.now() + 1000
    );
    assert.equal(response.ok, false);
    assert.equal(response.error, input instanceof Error ? input.message : input[0].result.message);
    assert.equal(harness.calls(), 0);
  }
});
