#!/usr/bin/env node

const { spawnSync } = require('child_process');
const os = require('os');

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
const buildHomeAssistantHelper = process.env.AGLIT_ENABLE_HOME_ASSISTANT_HELPER_BUILD === '1';

log(
  `Mode: ${serial ? 'serial' : 'parallel'} (NODE_ENV=${JSON.stringify(nodeEnv)}, AGLIT_SERIAL_PREBUILD=${JSON.stringify(
    serialOverride || ''
  )})`
);

// Keep early steps identical across modes; these are cheap and help ensure consistent outputs.
run('pnpm run clean:dist');
if (process.env.AGLIT_CLEAN_BUILD_CACHE === '1') {
  run("node -e \"require('fs').rmSync('node_modules/.cache',{recursive:true,force:true})\"");
}
run('node scripts/ensure-sharp-deps.js');
run('pnpm run install:electron');
run('node scripts/prepare-windows-system-prompt-identity.cjs');

if (serial) {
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
  if (buildHomeAssistantHelper) {
    run('pnpm run build:home-assistant-helper');
  } else {
    log('Skipping home-assistant-helper build (disabled by default)');
  }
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
      (buildHomeAssistantHelper ? '"pnpm run build:home-assistant-helper" ' : '') +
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
run('pnpm --filter @aglit-ai/runtime-api run build:node');

run('pnpm run smart-rebuild');
