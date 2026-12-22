#!/usr/bin/env node

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function log(msg) {
  console.log(`[prebuild] ${msg}`);
}

function run(cmd, opts = {}) {
  const result = spawnSync(cmd, {
    stdio: 'inherit',
    shell: true,
    ...opts,
  });
  if (result.error) {
    throw result.error;
  }
  if (typeof result.status === 'number' && result.status !== 0) {
    const suffix = result.signal ? ` (signal ${result.signal})` : '';
    throw new Error(`Command failed (exit ${result.status}${suffix}): ${cmd}`);
  }
}

function isRetryablePrebuildFailure(error) {
  const message = String(error && error.message ? error.message : error || '');
  return (
    /\bexit 137\b/i.test(message) ||
    /\bexit 9\b/i.test(message) ||
    /\(signal SIGKILL\)/i.test(message) ||
    /\bKilled:\s*9\b/i.test(message)
  );
}

function runWithRetries(cmd, options = {}) {
  const retries = Number.isInteger(options.retries) ? options.retries : 2;
  const baseDelayMs = Number.isInteger(options.baseDelayMs) ? options.baseDelayMs : 10000;
  const retryable = typeof options.retryable === 'function' ? options.retryable : () => false;

  for (let attempt = 1; attempt <= retries + 1; attempt += 1) {
    try {
      run(cmd, options.runOptions || {});
      return;
    } catch (error) {
      if (attempt > retries || !retryable(error)) {
        throw error;
      }
      const waitMs = baseDelayMs * attempt;
      log(`Retrying command after transient failure (attempt ${attempt}/${retries + 1}): ${cmd}`);
      if (error && error.message) {
        log(`Previous error: ${error.message}`);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
    }
  }
}

const nodeEnv = process.env.NODE_ENV || '';
const serialOverride = process.env.AGLIT_SERIAL_PREBUILD;
const serialByDefault = nodeEnv === 'production' || os.totalmem() <= 16 * 1024 ** 3;
const serial = serialOverride === '1' || (serialOverride !== '0' && serialByDefault);

log(
  `Mode: ${serial ? 'serial' : 'parallel'} (NODE_ENV=${JSON.stringify(nodeEnv)}, AGLIT_SERIAL_PREBUILD=${JSON.stringify(
    serialOverride || ''
  )})`
);

// A Windows release packages Staging, then Production, from the same commit in
// the same checkout. The shared packages and native helpers do not depend on
// that identity, so the second pass keeps what the first one just compiled.
// package-commands.cjs names the commit; a missing output means a full build.
function reusesFirstPass() {
  const commit = process.env.AGLIT_WINDOWS_DESKTOP_PREBUILD_REUSE;
  if (process.platform !== 'win32' || !/^[a-f0-9]{40}$/.test(commit || '') ||
      commit !== process.env.AGLIT_PIPELINE_SOURCE_COMMIT) return false;
  const helpers = 'dist-electron/desktop-app';
  const missing = ['../types/dist', '../crypto/dist', '../public-api-client/dist', '../sdk/dist',
    '../host-setup-shared/dist/native', '../runtime-api/dist/node',
    `${helpers}/bin/WindowsCameraCaptureHelper.exe`, `${helpers}/native/WindowsAudioCaptureHelper.exe`,
    `${helpers}/native/WindowsWindowEnumerationHelper.exe`, `${helpers}/native/WindowsInputHelper.exe`].filter(name => {
    try {
      const target = path.resolve(__dirname, '..', name), stat = fs.statSync(target);
      return stat.isDirectory() ? fs.readdirSync(target).length === 0 : stat.size === 0;
    } catch { return true; }
  });
  if (missing.length) log(`Full build: the first pass left no ${missing.join(', ')}`);
  return missing.length === 0;
}
const reuse = reusesFirstPass();
const startedAt = Date.now();

// Keep early steps identical across modes; these are cheap and help ensure consistent outputs.
run('pnpm run clean:dist');
if (process.env.AGLIT_CLEAN_BUILD_CACHE === '1') {
  run("node -e \"require('fs').rmSync('node_modules/.cache',{recursive:true,force:true})\"");
}
run('node scripts/ensure-sharp-deps.js');
run('pnpm run install:electron');
run('node scripts/prepare-windows-system-prompt-identity.cjs');

if (reuse) {
  log('Reusing the shared packages and native helpers the first pass of this commit compiled.');
  run('pnpm run sync:interfaces');
} else if (serial) {
  // Serial mode avoids random SIGKILL (137) failures on 16GB machines under memory pressure.
  runWithRetries('pnpm run build:deps', {
    retries: 0,
    baseDelayMs: 15000,
    retryable: isRetryablePrebuildFailure,
  });
  run('pnpm run build:screen-capture-helper');
  run('pnpm run build:camera-capture-helper');
  run('pnpm run build:windows-audio-capture-helper');
  run('pnpm run build:windows-window-enumeration-helper');
  run('pnpm run build:windows-input-helper');
  run('pnpm run build:sdk-xpc-client');
  run('pnpm run build:sdk-xpc-broker');
  run('pnpm run patch:gradient-string');
  run('pnpm run sync:interfaces');
} else {
  runWithRetries(
    'concurrently -g ' +
      '"pnpm run build:deps" ' +
      '"pnpm run build:screen-capture-helper" ' +
      '"pnpm run build:camera-capture-helper" ' +
      '"pnpm run build:windows-audio-capture-helper" ' +
      '"pnpm run build:windows-window-enumeration-helper" ' +
      '"pnpm run build:windows-input-helper" ' +
      '"pnpm run build:sdk-xpc-client" ' +
      '"pnpm run build:sdk-xpc-broker" ' +
      '"pnpm run patch:gradient-string"',
    {
      retries: 0,
      baseDelayMs: 15000,
      retryable: isRetryablePrebuildFailure,
    }
  );
  run('pnpm run sync:interfaces');
}

// Electron and provider adapters consume this package's declared dist/node exports.
// Build it after Types on clean runners, rather than relying on a developer cache.
// `pnpm -C` instead of `--filter`: pnpm 12 writes a filtered run's task state at a path that
// exceeds MAX_PATH in Windows Pipeline build directories and fails with os error 3.
if (!reuse) run('pnpm -C ../runtime-api run build:node');

run('pnpm run smart-rebuild');
log(`Finished in ${((Date.now() - startedAt) / 1000).toFixed(1)}s${reuse ? ' (reused)' : ''}`);
