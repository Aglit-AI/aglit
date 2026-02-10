#!/usr/bin/env node

const { spawnSync } = require('child_process');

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

const nodeEnv = process.env.NODE_ENV || '';
const serialOverride = process.env.AGLIT_SERIAL_PREBUILD;
const serialByDefaultInProd = nodeEnv === 'production' && serialOverride !== '0';
const serial = serialOverride === '1' || serialByDefaultInProd;

log(
  `Mode: ${serial ? 'serial' : 'parallel'} (NODE_ENV=${JSON.stringify(nodeEnv)}, AGLIT_SERIAL_PREBUILD=${JSON.stringify(
    serialOverride || ''
  )})`
);

// Keep early steps identical across modes; these are cheap and help ensure consistent outputs.
run('pnpm run clean:dist');
run("node -e \"require('fs').rmSync('node_modules/.cache',{recursive:true,force:true})\"");
run('node scripts/ensure-sharp-deps.js');
run('pnpm run install:electron');
run('pnpm run build:kokoro-tts-helper');

if (serial) {
  // Serial mode avoids random SIGKILL (137) failures on 16GB machines under memory pressure.
  run('pnpm run build:deps');
  run('pnpm run build:screen-capture-helper');
  run('pnpm run build:camera-capture-helper');
  run('pnpm run build:windows-audio-capture-helper');
  run('pnpm run build:windows-window-enumeration-helper');
  run('pnpm run build:home-assistant-helper');
  run('pnpm run build:sdk-xpc-client');
  run('pnpm run build:sdk-xpc-broker');
  run('pnpm run patch:gradient-string');
  run('pnpm run build:api');
  run('pnpm run sync:interfaces');
} else {
  run(
    'concurrently -g ' +
      '"pnpm run build:deps" ' +
      '"pnpm run build:screen-capture-helper" ' +
      '"pnpm run build:camera-capture-helper" ' +
      '"pnpm run build:windows-audio-capture-helper" ' +
      '"pnpm run build:windows-window-enumeration-helper" ' +
      '"pnpm run build:home-assistant-helper" ' +
      '"pnpm run build:sdk-xpc-client" ' +
      '"pnpm run build:sdk-xpc-broker" ' +
      '"pnpm run patch:gradient-string"'
  );
  run('concurrently -g "pnpm run build:api" "pnpm run sync:interfaces"');
}

run('pnpm run smart-rebuild');
