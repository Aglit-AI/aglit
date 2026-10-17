'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const budget = require('./pipeline-disk-budget.cjs');
const GiB = 1024 ** 3;
const config = { stateDirectory: os.tmpdir(), releasePipelineDirectory: os.tmpdir(), artifactDirectory: os.tmpdir() };
const free = bytes => () => ({ bavail: bytes / 4096, bsize: 4096 });
test('build admission rejects low space before a watcher or writer starts', () => {
  let scheduled = false;
  assert.throws(() => budget.watch(config, () => assert.fail(), { statfs: free(63 * GiB), schedule: () => { scheduled = true; } }), /Insufficient disk/);
  assert.equal(scheduled, false);
});
test('a separate artifact volume must also satisfy the build floor', () => {
  let calls = 0;
  assert.equal(budget.inspect(config, { statfs: () => free(++calls === 1 ? 100 * GiB : 40 * GiB)() }).admitted, false);
});
test('configured policy can strengthen but cannot lower the floor', () => {
  assert.equal(budget.inspect({ ...config, minimumBuildFreeBytes: 0 }, { statfs: free(63 * GiB) }).admitted, false);
  assert.equal(budget.inspect({ ...config, minimumBuildFreeBytes: 100 * GiB }, { statfs: free(90 * GiB) }).admitted, false);
});
test('a running writer stops once at the system reserve and releases its watcher', () => {
  let available = 100 * GiB, check, stops = 0, cancelled;
  const close = budget.watch(config, error => { assert.match(error.message, /32 GiB/); stops++; }, {
    statfs: () => free(available)(), schedule: callback => { check = callback; return 42; }, cancel: timer => { cancelled = timer; }
  });
  available = 40 * GiB; check(); assert.equal(stops, 0);
  available = 31 * GiB; check(); check(); assert.equal(stops, 1);
  close(); assert.equal(cancelled, 42);
});
test('unknown capacity fences an active writer', () => {
  let fail = false, check, stops = 0;
  const close = budget.watch(config, () => stops++, {
    statfs: () => { if (fail) throw Error('unavailable'); return free(100 * GiB)(); },
    schedule: callback => { check = callback; return 1; }, cancel: () => {}
  });
  fail = true; check(); assert.equal(stops, 1); close();
});
test('invalid or nonfinite filesystem accounting fails closed', () => {
  assert.throws(() => budget.inspect(config, { statfs: () => ({ bavail: NaN, bsize: 4096 }) }), /unavailable/);
  assert.throws(() => budget.inspect({ ...config, minimumBuildFreeBytes: -1 }, { statfs: free(100 * GiB) }), /Invalid/);
});
