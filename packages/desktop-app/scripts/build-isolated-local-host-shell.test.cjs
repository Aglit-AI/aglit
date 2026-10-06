'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');
const { buildIsolatedLocalHostShell } = require('./build-isolated-local-host-shell.cjs');
const {
  createIsolatedHostControllerStagingManifest,
  stageSqliteDependencies,
} = require('./package-isolated-local-host-shell.cjs');

test('compiled held entry and sandboxed preload retain their native boundary', async () => {
  const manifest = await buildIsolatedLocalHostShell();
  const outputDirectory = manifest.rootDirectory;
  try {
    assert.equal(manifest.launchesApplication, false);
    assert.equal(manifest.requiresAuditedPhysicalHostLaunch, true);
    assert.equal(manifest.requiredArgument, '--aglit-isolated-local-host-shell');
    assert.equal(
      manifest.sourceInputs.includes('api/src/routers/remote-access-public-auth.ts'),
      false
    );
    for (const entry of [manifest.entry, manifest.preload, manifest.controllerEntry]) {
      const result = spawnSync(process.execPath, ['--check', entry], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    }
    for (const name of ['sqlite-storage-worker.cjs', 'sqlite-task-list-index.cjs']) {
      assert.equal(fs.existsSync(path.join(outputDirectory, 'native', name)), true);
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

test('portable native artifact loads without runtime-relative SDK package imports', async () => {
  const manifest = await buildIsolatedLocalHostShell({ portable: true });
  const outputDirectory = manifest.rootDirectory;
  try {
    const nativeModule = { exports: {} };
    const originalProfile = process.env.AGLIT_USER_DATA_PATH;
    const originalSdk = process.env.AGLIT_API_SDK_IPC_CONFIG_PATH;
    const nativeRequire = createRequire(manifest.entry);
    const electron = {
      app: {
        isReady: () => true,
        setPath: () => assert.fail('Import must not initialize storage'),
        exit: () => assert.fail('Import must not start the entry'),
      },
      BrowserWindow: class {
        constructor() {
          assert.fail('Import must not create a window');
        }
      },
      ipcMain: {},
    };
    const entryRequire = name => (name === 'electron' ? electron : nativeRequire(name));
    // Load the real portable artifact under Node with only Electron substituted.
    // This is import/denial evidence, never installed or physical UI proof.
    const loadNative = vm.runInThisContext(
      '(function(require,module,exports,__dirname,__filename){\n' +
        fs.readFileSync(manifest.entry, 'utf8') +
        '\n})',
      { filename: manifest.entry }
    );
    loadNative(
      entryRequire,
      nativeModule,
      nativeModule.exports,
      path.dirname(manifest.entry),
      manifest.entry
    );
    assert.equal(typeof nativeModule.exports.startIsolatedLocalHostShellEntry, 'function');
    await assert.rejects(
      nativeModule.exports.startIsolatedHostControllerChild('/private/renderer'),
      /Private host-controller child channel required/
    );
    assert.equal(process.env.AGLIT_USER_DATA_PATH, originalProfile);
    assert.equal(process.env.AGLIT_API_SDK_IPC_CONFIG_PATH, originalSdk);
    const controller = createRequire(manifest.controllerEntry)(manifest.controllerEntry);
    assert.equal(typeof controller.startApprovedHostController, 'function');
    assert.equal(typeof controller.fingerprintApprovedHostBuild, 'function');
    fs.mkdirSync(path.join(outputDirectory, 'renderer'));
    // Explicit static renderer fixture: checks staging, never rendered-product proof.
    fs.writeFileSync(
      path.join(outputDirectory, 'renderer/index.html'),
      '<html>staging fixture</html>'
    );
    stageSqliteDependencies(outputDirectory);
    const config = {
      googleLoginClientId: 'development.apps.googleusercontent.com',
      publicApiOrigin: 'http://127.0.0.1:8787',
    };
    const electronExecutable = require('electron');
    const staged = createIsolatedHostControllerStagingManifest(
      manifest,
      config,
      electronExecutable
    );
    assert.equal(staged.controllerEntry, 'controller/local-host-controller.js');
    assert.equal(staged.nativeEntry, 'native/local-host-shell-main.js');
    assert.equal(staged.rendererEntry, 'renderer/index.html');
    assert.equal(staged.approved, false);
    assert.equal(staged.installed, false);
    assert.equal(staged.launched, false);
    assert.equal(staged.physicalProof, false);
    assert.equal(
      staged.buildSha256,
      controller.fingerprintApprovedHostBuild(outputDirectory, fs.realpathSync(electronExecutable))
    );
    assert.throws(
      () =>
        createIsolatedHostControllerStagingManifest(
          { ...manifest, controllerEntry: manifest.entry },
          config,
          electronExecutable
        ),
      /layout/
    );
    fs.appendFileSync(path.join(outputDirectory, 'renderer/index.html'), 'changed');
    assert.notEqual(
      createIsolatedHostControllerStagingManifest(manifest, config, electronExecutable).buildSha256,
      staged.buildSha256
    );
    fs.unlinkSync(path.join(outputDirectory, 'renderer/index.html'));
    assert.throws(() =>
      createIsolatedHostControllerStagingManifest(manifest, config, electronExecutable)
    );
    fs.symlinkSync(manifest.entry, path.join(outputDirectory, 'renderer/index.html'));
    assert.throws(
      () => createIsolatedHostControllerStagingManifest(manifest, config, electronExecutable),
      /Canonical/
    );
    // Importing the real controller artifact starts no server/process and creates no profile.
    assert.equal(process.env.AGLIT_USER_DATA_PATH, originalProfile);
    assert.equal(process.env.AGLIT_API_SDK_IPC_CONFIG_PATH, originalSdk);
  } finally {
    fs.rmSync(outputDirectory, { recursive: true, force: true });
  }
});
