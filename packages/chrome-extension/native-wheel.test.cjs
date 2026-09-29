const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8');
const start = source.indexOf('async function dispatchMouseWheel(');
const end = source.indexOf('\n/**', start);
function harness(fail = false) {
  const events = [];
  const context = vm.createContext({
    withTabDebuggerActionLock: async (_, fn) => fn(), withDebugger: async (_, fn) => fn(),
    resolveViewportCenter: async () => ({ x: 100, y: 200 }),
    sendDebuggerCommand: async (tabId, method, event) => { events.push({ tabId, method, event }); if (fail) throw Error('timeout'); },
  });
  vm.runInContext(source.slice(start, end), context);
  return { context, events };
}
test('wheel emits one native wheel event without a blocking hover', async () => {
  const h = harness(); await h.context.dispatchMouseWheel(42, { deltaY: 300 });
  assert.equal(h.events.length, 1); assert.equal(h.events[0].event.type, 'mouseWheel');
  assert.equal(h.events[0].event.x, 100); assert.equal(h.events[0].event.deltaY, 300);
});
test('invalid wheel inputs fail before dispatch', async () => {
  const h = harness();
  for (const args of [{ deltaY: NaN }, { x: 1 }, { x: 1, y: Infinity }])
    await assert.rejects(h.context.dispatchMouseWheel(42, args), /Invalid|require/);
  assert.equal(h.events.length, 0);
});
test('an ambiguous wheel failure is not replayed', async () => {
  const h = harness(true); await assert.rejects(h.context.dispatchMouseWheel(42, { deltaY: 300 }), /timeout/);
  assert.equal(h.events.length, 1);
});
