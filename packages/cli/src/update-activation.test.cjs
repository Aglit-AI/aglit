'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Exercise the real activation transaction with native IO replaced, so these
// failure cases cannot retire the desktop or modify an installed profile.
function activationFixture(failure) {
  const source = fs.readFileSync(path.join(__dirname, 'updates.cjs'), 'utf8');
  const start = source.indexOf('async function activatePreparedUpdate(');
  const end = source.indexOf('async function localBuildBundle(', start);
  assert.ok(start >= 0 && end > start);
  const installed = {executable:'/fixture/old'}, runtime = {executable:'/fixture/runtimes/new'};
  const records = new Map(), actions = [];
  const activate = vm.runInNewContext(source.slice(start, end) + '\nactivatePreparedUpdate', {
    path, Error, Number, Date,
    installation: {root:'/fixture', profile:'/fixture/profile', canonical() {}, verifyRuntime() {}},
    validatePointer() {},
    rememberStatus: value => value,
    state: () => ({current:{directory:'/fixture/cli/current'},previous:null}),
    runtimeStopped: value => value === runtime,
    need: (value, message) => { if (!value) throw Error(message); },
    writeJson: (file, value) => records.set(path.basename(file), value),
    control: async (_config, action) => {
      actions.push(action);
      if (action === 'status') return {pid:123,enabled:false};
      if (action === 'update-status') return {supported:true,busy:false};
      if (action === 'update-prepare') throw failure;
      throw Error('Unexpected native action: ' + action);
    },
  });
  return {records, actions, installed, runtime, run:() => activate({
    prepared:{candidate:{directory:'/fixture/cli/candidate'},runtime}, installed,
    cli:{version:'1.0.2'}, cancelled() {}, selected:'staging',
    policy:{revision:2,automatic:true},
  })};
}
for (const message of ['Active native work cannot be evicted', 'Native connection closed before command acknowledgement']) {
  test('activation preserves recovery and reports native failure: ' + message, async () => {
    const failure = Error(message), f = activationFixture(failure);
    await assert.rejects(f.run(), error => {
      assert.match(error.message, /^Update stopped; previous runtime and recovery receipt preserved: /);
      assert.ok(error.message.endsWith(message));
      assert.equal(error.cause, failure);
      return true;
    });
    assert.deepEqual(f.actions, ['status','update-status','update-prepare']);
    assert.equal(f.records.get('update-transaction.json').retirementRequested, true);
    const recovery = f.records.get('update-recovery.json');
    assert.equal(recovery.previous, f.installed);
    assert.equal(recovery.runtime, f.runtime);
    assert.equal(recovery.rolledBack, false);
    assert.equal(f.records.has('installation.json'), false);
    assert.equal(f.records.has('update-activation.json'), false);
  });
}
