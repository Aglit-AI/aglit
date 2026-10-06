'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  parseBootstrapConfiguration,
  configurePackagedHostEnvironment,
} = require('./isolated-host-package-bootstrap.cjs');
const {
  isolatedBuilderConfiguration,
  isolatedRendererConfiguration,
  stageSqliteDependencies,
} = require('./package-isolated-local-host-shell.cjs');
const config = {
  googleLoginClientId: 'development.apps.googleusercontent.com',
  publicApiOrigin: 'https://console.aglit.app',
};

test('closed configuration denies production, credentials and caller launch settings', () => {
  assert.deepEqual(parseBootstrapConfiguration(config), config);
  for (const value of [
    null,
    [],
    {},
    { ...config, command: 'open' },
    { ...config, renderer: '/private' },
    { ...config, owner: 'claimed' },
    { ...config, publicApiOrigin: 'https://console.aglit.ai' },
    { ...config, publicApiOrigin: 'https://user:allen@aglit.ai' },
    { ...config, publicApiOrigin: 'https://console.aglit.app/path' },
    { ...config, googleLoginClientId: 'invalid' },
  ]) {
    assert.throws(() => parseBootstrapConfiguration(value));
  }
});
test('inherited runtime credentials and activation flags deny before environment mutation', () => {
  for (const key of [
    'AGLIT_USER_DATA_PATH',
    'AGLIT_API_SDK_IPC_CONFIG_PATH',
    'AGLIT_MANAGED_DEVICE_ID',
    'AGLIT_REMOTE_ACCESS_DEVICE_ID',
    'AGLIT_DEPLOY_GENERATION_ID',
    'AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT',
    'AGLIT_LOCAL_DESKTOP_RUNTIME_PORT',
    'SERVER_PORT',
    'AGLIT_MANAGED_DEVICE',
    'AGLIT_MANAGED_RUNTIME',
    'AGLIT_LOCAL_GUEST',
    'AGLIT_REMOTE_ACCESS_ENABLED',
    'AGLIT_REMOTE_TUNNELS_ENABLED',
    'NODE_OPTIONS',
  ]) {
    const env = { [key]: '1' };
    const before = { ...env };
    assert.throws(() => configurePackagedHostEnvironment(config, env));
    assert.deepEqual(env, before);
  }
  assert.throws(() => configurePackagedHostEnvironment(config, { NODE_ENV: 'production' }));
  const env = {};
  configurePackagedHostEnvironment(config, env);
  assert.equal(env.NODE_ENV, 'development');
  assert.equal(env.AGLIT_REMOTE_ACCESS_ENABLED, '0');
  assert.equal(env.AGLIT_REMOTE_TUNNELS_ENABLED, '0');
  assert.equal(env.AGLIT_USER_DATA_PATH, undefined);
  assert.equal(env.AGLIT_API_SDK_IPC_CONFIG_PATH, undefined);
});
test('isolated builder never imports managed packaging hooks, installs or publishes', () => {
  const options = isolatedBuilderConfiguration('/owned/stage', '/owned/output');
  assert.equal(options.appId, 'ai.aglit.isolated-local-host-development');
  assert.equal(options.mac.identity, null);
  assert.equal(options.mac.notarize, false);
  assert.equal(options.npmRebuild, false);
  assert.equal(options.publish, null);
  assert.equal(options.afterPack, undefined);
  assert.equal(options.afterSign, undefined);
  assert.equal(fs.existsSync(path.join(options.electronDist, 'Electron.app')), true);
  assert.deepEqual(options.directories, { app: '/owned/stage', output: '/owned/output' });
});
test('staged private storage dependency works under installed Electron ABI without UI', () => {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-host-package-abi-'));
  try {
    stageSqliteDependencies(stage);
    assert.equal(fs.existsSync(path.join(stage, 'node_modules/better-sqlite3/package.json')), true);
    assert.equal(
      fs.lstatSync(path.join(stage, 'node_modules/better-sqlite3')).isSymbolicLink(),
      false
    );
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
});

test('shipped renderer uses local transport and only the approved nonproduction gateway', () => {
  const options = isolatedRendererConfiguration(config, '/owned/stage');
  assert.deepEqual(options.envPrefix, []);
  assert.equal(JSON.parse(options.define['import.meta.env.VITE_API_BASE_URL']), '/api');
  assert.equal(JSON.parse(options.define['import.meta.env.VITE_API_PORT']), '');
  assert.equal(
    JSON.parse(options.define['import.meta.env.VITE_PUBLIC_API_BASE_URL']),
    'https://console.aglit.app/api'
  );
  assert.equal(options.build.outDir, '/owned/stage/renderer');
  assert.throws(() =>
    isolatedRendererConfiguration(
      { ...config, publicApiOrigin: 'https://console.aglit.ai/' },
      '/owned/stage'
    )
  );
});
