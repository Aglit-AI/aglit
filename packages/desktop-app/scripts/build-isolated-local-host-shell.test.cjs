'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { buildIsolatedLocalHostShell } = require('./build-isolated-local-host-shell.cjs');

test('compiled held entry and sandboxed preload retain their native boundary', async () => {
  const manifest = await buildIsolatedLocalHostShell();
  const outputDirectory = path.dirname(manifest.entry);
  try {
    assert.equal(manifest.launchesApplication, false);
    assert.equal(manifest.requiresAuditedPhysicalHostLaunch, true);
    assert.equal(manifest.requiredArgument, '--aglit-isolated-local-host-shell');
    for (const entry of [manifest.entry, manifest.preload]) {
      const result = spawnSync(process.execPath, ['--check', entry], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    }
    for (const name of ['sqlite-storage-worker.cjs', 'sqlite-task-list-index.cjs']) {
      assert.equal(fs.existsSync(path.join(outputDirectory, name)), true);
    }
    let exposed;
    const calls = [];
    const electron = {
      contextBridge: {
        exposeInMainWorld(name, value) {
          assert.equal(name, 'electronAPI');
          exposed = value;
        },
      },
      ipcRenderer: {
        invoke(channel, request) {
          calls.push({ channel, request });
          return Promise.resolve('native-response');
        },
      },
    };
    // Electron sandbox preloads cannot load arbitrary Node packages. Evaluate the
    // actual compiled artifact with that restricted require contract, without UI.
    vm.runInNewContext(fs.readFileSync(manifest.preload, 'utf8'), {
      require(name) {
        assert.equal(name, 'electron');
        return electron;
      },
      module: { exports: {} },
      exports: {},
    });
    assert.equal(Object.isFrozen(exposed), true);
    await assert.rejects(exposed.invoke('unknown-channel', {}), /channel unavailable/);
    assert.equal(calls.length, 0);
    const request = { method: 'GET', path: '/local-host-shell/metadata' };
    assert.equal(await exposed.invoke('api', request), 'native-response');
    assert.deepEqual(calls, [{ channel: 'isolated-local-host-api', request }]);
  } finally {
    fs.rmSync(outputDirectory, { recursive: true, force: true });
  }
});
