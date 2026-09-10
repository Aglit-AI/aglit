const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8');
const start = source.indexOf('async function captureDebuggerScreenshot(');
const end = source.indexOf('\nasync function captureActionRecordingScreenshotDataUrl(', start);
function load(sendDebuggerCommand) {
  const context = vm.createContext({ sendDebuggerCommand, DEBUGGER_COMMAND_TIMEOUT_MS: 15000, Date });
  vm.runInContext(source.slice(start, end), context);
  return context.captureDebuggerScreenshot;
}
test('surface-only Chrome retries the same target within the remaining deadline', async () => {
  const calls = [];
  const capture = load(async (...args) => {
    calls.push(args);
    if (calls.length === 1) throw new Error('{"code":-32000,"message":"Only screenshots from surface are allowed."}');
    return { data: 'jpeg' };
  });
  let remaining = 4000;
  const params = { format: 'jpeg', quality: 82, fromSurface: false, captureBeyondViewport: false };
  assert.deepEqual(await capture(216, params, () => remaining -= 1000), { data: 'jpeg' });
  assert.equal(calls.length, 2);
  assert.equal(calls[1][0], 216);
  assert.equal(calls[1][1], 'Page.captureScreenshot');
  assert.equal(calls[1][2].fromSurface, true);
  assert.equal(calls[1][2].captureBeyondViewport, false);
  assert.equal(calls[1][3], 2000);
  assert.equal(params.fromSurface, false);
});
test('timeouts and unrelated errors are never replayed', async () => {
  for (const message of ['Native messaging timeout', 'Target closed', 'Screenshot deadline exceeded']) {
    let count = 0;
    const capture = load(async () => { count++; throw new Error(message); });
    await assert.rejects(capture(216, { fromSurface: false }), new RegExp(message));
    assert.equal(count, 1);
  }
});
test('successful captures and already-surface requests do not retry', async () => {
  let count = 0;
  const capture = load(async () => { count++; return { data: 'jpeg' }; });
  await capture(216, { fromSurface: false });
  assert.equal(count, 1);
  count = 0;
  const reject = load(async () => { count++; throw new Error('Only screenshots from surface are allowed.'); });
  await assert.rejects(reject(216, { fromSurface: true }));
  assert.equal(count, 1);
});
test('expired overall budget prevents the compatibility retry', async () => {
  let count = 0;
  let budgetCalls = 0;
  const capture = load(async () => { count++; throw new Error('Only screenshots from surface are allowed.'); });
  await assert.rejects(capture(216, { fromSurface: false }, () => {
    if (budgetCalls++) throw new Error('Screenshot deadline exceeded');
    return 1;
  }), /Screenshot deadline exceeded/);
  assert.equal(count, 1);
});
