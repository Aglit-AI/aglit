'use strict';

// Exercise the SDK's actual transitive imports, including obfuscated production
// output, with the distributed Node. ASAR inventories and signatures alone do
// not establish that standalone Node can load the sealed runtime dependencies.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function probe(unpackedRoot) {
  const { createRequire, builtinModules } = require('node:module');
  const builtins = new Set(builtinModules.flatMap(name => [name, `node:${name}`]));
  const Module = require('node:module');
  const resolve = Module._resolveFilename;
  const inside = file => file === unpackedRoot || file.startsWith(unpackedRoot + path.sep);
  let root = 'sdk';
  let dependency = 'other';
  const known = new Set(['@aglit-ai/sdk', 'undici', 'ws']);
  Module._resolveFilename = function (request, ...args) {
    let file;
    try {
      file = resolve.call(this, request, ...args);
    } catch (error) {
      if (known.has(request)) dependency = request;
      throw error;
    }
    if (!builtins.has(file) && !inside(fs.realpathSync(file))) {
      if (known.has(request)) dependency = request;
      const error = Error('Packaged dependency required');
      error.code = 'PACKAGED_MODULE_OUTSIDE';
      throw error;
    }
    return file;
  };
  try {
    const requireFromSupervisor = createRequire(path.join(
      unpackedRoot, 'dist-electron', 'desktop-app', 'electron', 'runtime-supervisor.js'
    ));
    const sdk = requireFromSupervisor('@aglit-ai/sdk');
    if (typeof sdk.createLocalClient !== 'function' || typeof sdk.createLocalHttpClient !== 'function') {
      throw Object.assign(Error('Packaged SDK exports required'), { code: 'PACKAGED_EXPORTS_INVALID' });
    }
    root = 'ws';
    const ws = requireFromSupervisor('ws');
    if (typeof ws.WebSocket !== 'function' || typeof ws.WebSocketServer !== 'function') {
      throw Object.assign(Error('Packaged WebSocket exports required'), { code: 'PACKAGED_EXPORTS_INVALID' });
    }
    process.stdout.write(JSON.stringify({ ok: true }));
  } catch (error) {
    const reason = ({
      MODULE_NOT_FOUND: 'module-not-found',
      PACKAGED_MODULE_OUTSIDE: 'outside-package',
      PACKAGED_EXPORTS_INVALID: 'exports-invalid',
    })[error?.code] || 'load-failed';
    process.stdout.write(JSON.stringify({ ok: false, root, dependency, reason }));
    process.exitCode = 1;
  } finally {
    Module._resolveFilename = resolve;
  }
}

function assertPackagedRuntimeModuleClosure(unpackedRoot) {
  const fail = (root, dependency, reason) => {
    const error = Error(`Packaged runtime module closure failed: ${root}/${dependency}/${reason}`);
    error.code = 'PACKAGED_RUNTIME_MODULE_CLOSURE_FAILED';
    throw error;
  };
  let root;
  try {
    root = fs.realpathSync(unpackedRoot);
    for (const name of ['dist-electron/desktop-app/electron/runtime-supervisor.js',
      `dist-electron/runtime/${process.platform === 'win32' ? 'node.exe' : 'node'}`]) {
      const file = path.join(root, name);
      if (!fs.statSync(file).isFile() || !fs.realpathSync(file).startsWith(root + path.sep)) {
        fail('layout', 'other', 'layout-invalid');
      }
    }
  } catch {
    fail('layout', 'other', 'layout-invalid');
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-packaged-module-closure-'));
  fs.chmodSync(home, 0o700);
  try {
    // No inherited NODE_OPTIONS/NODE_PATH, SDK configuration, provider state or
    // user home. Only load exports; never call an SDK operation or open a socket.
    const code = `const fs=require('node:fs'),path=require('node:path');(${probe.toString()})(${JSON.stringify(root)})`;
    const runProbe = timeout => spawnSync(path.join(root, 'dist-electron/runtime', process.platform === 'win32' ? 'node.exe' : 'node'), ['-e', code], {
      cwd: root, env: { HOME: home, USERPROFILE: home, TMPDIR: home, TMP: home, TEMP: home,
        ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}) },
      encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 65536, windowsHide: true,
    });
    let result = runProbe(15000);
    if (result.error?.code === 'ETIMEDOUT') {
      console.warn('Packaged runtime module probe timed out; retrying once with a 60-second deadline.');
      result = runProbe(60000);
    }
    if (result.error || result.signal) fail('probe', 'other', result.error?.code === 'ETIMEDOUT' ? 'timeout' : 'probe-failed');
    let value;
    try { value = JSON.parse(result.stdout); } catch { fail('probe', 'other', 'probe-failed'); }
    if (result.status === 0 && value?.ok === true && Object.keys(value).join(',') === 'ok') return;
    if (result.status === 1 && value?.ok === false &&
      Object.keys(value).sort().join(',') === 'dependency,ok,reason,root' &&
      ['sdk', 'ws'].includes(value.root) && ['@aglit-ai/sdk', 'undici', 'ws', 'other'].includes(value.dependency) &&
      ['module-not-found', 'outside-package', 'exports-invalid', 'load-failed'].includes(value.reason)) {
      fail(value.root, value.dependency, value.reason);
    }
    fail('probe', 'other', 'probe-failed');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

module.exports = { assertPackagedRuntimeModuleClosure };
