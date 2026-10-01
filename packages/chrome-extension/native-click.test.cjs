const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8');
const start = source.indexOf('async function dispatchMouseClick(');
const end = source.indexOf('\nasync function dispatchMouseWheel(', start);
function harness(failMethod) {
  const events = [];
  const context = vm.createContext({
    withTabDebuggerActionLock: async (_, fn) => fn(),
    withDebugger: async (_, fn) => fn(),
    resolveViewportCenter: async () => ({ x: 100, y: 200 }),
    sendDebuggerCommand: async (tabId, method, event) => {
      events.push({ tabId, method, event });
      if (failMethod && (method === failMethod || event.type === failMethod))
        throw Error('native failure');
    },
  });
  vm.runInContext(source.slice(start, end), context);
  return { context, events };
}
test('background native input establishes renderer focus before a single click', async () => {
  const h = harness();
  await h.context.dispatchMouseClick(42, { x: 10, y: 20 });
  assert.equal(h.events[0].method, 'Emulation.setFocusEmulationEnabled');
  assert.equal(h.events[0].event.enabled, true);
  assert.deepEqual(
    h.events.slice(1).map(e => e.event.type),
    ['mousePressed', 'mouseReleased']
  );
  assert.ok(h.events.every(e => e.tabId === 42));
});
test('failed focus setup sends no pointer input', async () => {
  const h = harness('Emulation.setFocusEmulationEnabled');
  await assert.rejects(h.context.dispatchMouseClick(42, { x: 10, y: 20 }), /native failure/);
  assert.equal(h.events.length, 1);
});
test('ambiguous press is released but never replayed', async () => {
  const h = harness('mousePressed');
  await assert.rejects(h.context.dispatchMouseClick(42, { x: 10, y: 20 }), /native failure/);
  assert.deepEqual(
    h.events.slice(1).map(e => e.event.type),
    ['mousePressed', 'mouseReleased']
  );
});
