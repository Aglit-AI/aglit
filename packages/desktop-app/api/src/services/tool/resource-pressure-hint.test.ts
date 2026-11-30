// Cleanup reminder on the next tool result while the host is hot.
// Run: node --experimental-strip-types --test <this file>
// CommonJS form because packages/desktop-app is "type": "commonjs".
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { attachResourcePressureHint, resetResourcePressureHintsForTest } = require('./resource-pressure-hint.ts');

const metrics = (system: Record<string, unknown>) => ({ capturedAt: 'now', system });
const result = { content: [{ type: 'text', text: 'ok' }], _meta: { x_aglit_ai_hint: 'Todo reminder.' } };
const hint = (out: { _meta?: { x_aglit_ai_hint?: string } }) => out._meta?.x_aglit_ai_hint ?? '';

beforeEach(() => resetResourcePressureHintsForTest());

test('appends a cleanup hint after existing hints when CPU is at least 80%', () => {
  const out = attachResourcePressureHint(result, 's1', () => metrics({ cpuPercent: 86, memoryPercent: 40 }), 0);
  assert.match(hint(out), /^Todo reminder\.\n\nResource pressure on this computer: CPU 86%\./);
  assert.match(hint(out), /close browser tabs this task opened/);
});

test('fires on memory, kernel pressure or swap and stays quiet on a healthy host', () => {
  assert.match(hint(attachResourcePressureHint(result, 'a', () => metrics({ memoryPercent: 91 }), 0)), /memory 91%/);
  assert.match(hint(attachResourcePressureHint(result, 'b', () => metrics({ memoryPressureLevel: 'warn' }), 0)), /kernel memory pressure warn/);
  assert.match(hint(attachResourcePressureHint(result, 'c', () => metrics({ swapUsedBytes: 9, swapTotalBytes: 10 }), 0)), /swap 90%/);
  assert.equal(attachResourcePressureHint(result, 'd', () => metrics({ cpuPercent: 30, memoryPercent: 50 }), 0), result);
});

test('repeats at most every two minutes per chat', () => {
  const hot = () => metrics({ cpuPercent: 99 });
  assert.notEqual(attachResourcePressureHint(result, 's', hot, 0), result);
  assert.equal(attachResourcePressureHint(result, 's', hot, 60_000), result);
  assert.notEqual(attachResourcePressureHint(result, 'other', hot, 60_000), result);
  assert.notEqual(attachResourcePressureHint(result, 's', hot, 121_000), result);
});

test('never fails the tool result when metrics are unavailable', () => {
  assert.equal(attachResourcePressureHint(result, 'x', () => { throw Error('boom'); }, 0), result);
  assert.equal(attachResourcePressureHint(result, 'y', () => null, 0), result);
});
