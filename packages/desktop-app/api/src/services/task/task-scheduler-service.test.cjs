'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function schedulerFixture(runPass) {
  const pending = new Set();
  const setTimeout = callback => {
    const timer = { callback, unref() {} };
    pending.add(timer);
    return timer;
  };
  const clearTimeout = timer => pending.delete(timer);
  const source = fs.readFileSync(path.join(__dirname, 'task-scheduler-service.ts'), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  vm.runInNewContext(compiled.outputText, {
    exports, setTimeout, clearTimeout,
    setInterval: callback => ({ callback }), clearInterval() {},
  });
  const scheduler = new exports.TaskSchedulerService(30_000, runPass, assert.fail);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const fire = () => {
    assert.equal(pending.size, 1);
    const [timer] = pending;
    pending.delete(timer);
    timer.callback();
  };
  return { scheduler, pending, flush, fire };
}

test('continuations coalesce behind the same pass that owns lease acquisition', async () => {
  const calls = [];
  let settle;
  const { scheduler, pending, flush, fire } = schedulerFixture(source => {
    calls.push(source);
    return calls.length === 1 ? new Promise(resolve => { settle = resolve; }) : Promise.resolve();
  });
  scheduler.start();
  scheduler.requestPass();
  scheduler.requestPass();
  await flush();
  assert.deepEqual(calls, ['Initial']);
  assert.equal(pending.size, 0);
  settle();
  await flush();
  fire();
  await flush();
  assert.deepEqual(calls, ['Initial', 'Backfill']);
  assert.equal(scheduler.busy, false);
  assert.equal(pending.size, 0);
  scheduler.stop();
});

test('shutdown drops a queued pass while allowing the current pass to settle', async () => {
  let settle;
  let calls = 0;
  const { scheduler, pending, flush } = schedulerFixture(() => {
    calls++;
    return new Promise(resolve => { settle = resolve; });
  });
  scheduler.start();
  await flush();
  scheduler.requestPass();
  scheduler.stop();
  settle();
  await flush();
  scheduler.requestPass();
  scheduler.start();
  await flush();
  assert.equal(calls, 1);
  assert.equal(pending.size, 0);
});
