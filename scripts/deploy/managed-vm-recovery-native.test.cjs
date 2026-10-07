'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
function harness(options = {}) {
  const calls = [];
  let running = true;
  const exports = {};
  const filename = path.join(__dirname, 'managed-vm-recovery.cjs');
  const context = {
    module: { exports }, exports, process: { getuid: () => 501 }, Buffer,
    require: name => {
      if (name === 'node:fs') return { constants: { R_OK: 4 }, accessSync() { if (options.missingLauncher) throw Error('Missing launcher'); } };
      if (name === 'node:os') return { homedir: () => '/Users/host' };
      if (name === 'node:child_process') return {
        execFileSync(executable, args) {
          calls.push({ executable, args });
          if (executable === '/bin/launchctl') {
            if (args[0] === 'bootstrap') running = true;
            return Buffer.from('');
          }
          if (args[0] === 'stop') {
            if (options.stopFailure) throw Error('Stop failed');
            running = false;
          }
          return Buffer.from(JSON.stringify({ Running: running }));
        },
      };
      return require(name);
    },
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  return { calls, restart: () => context.module.exports.restartVm({ platform: 'mac', hypervisor: '/allowed/tart' }, { vm_name: 'enrolled' }) };
}
test('Mac recovery restores the existing enrolled launcher instead of replacing saved run configuration', async () => {
  const h = harness(); await h.restart();
  const nativeCalls = h.calls.map(c => JSON.parse(JSON.stringify(c)));
  assert.deepEqual(nativeCalls.filter(c => c.executable === '/bin/launchctl').map(c => c.args), [
    ['print', 'gui/501/ai.aglit.enrolled-vm'],
    ['bootout', 'gui/501/ai.aglit.enrolled-vm'],
    ['bootstrap', 'gui/501', '/Users/host/Library/LaunchAgents/ai.aglit.enrolled-vm.plist'],
  ]);
  assert.equal(nativeCalls.filter(c => c.args[0] === 'stop').length, 1);
  assert.equal(nativeCalls.filter(c => c.args[0] === 'run').length, 0);
});
test('missing enrolled launcher causes no native side effects', () => {
  const h = harness({ missingLauncher: true }); assert.throws(h.restart, /Missing launcher/);
  assert.equal(h.calls.length, 0);
});
test('a failed stop restores launcher registration and reports failure', () => {
  const h = harness({ stopFailure: true }); assert.throws(h.restart, /Stop failed/);
  assert.equal(h.calls.at(-1).args[0], 'bootstrap');
});
