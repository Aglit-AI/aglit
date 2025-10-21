#!/usr/bin/env node
/**
 * Starts Expo with a clean slate so we avoid stale simulator/device metadata.
 * - Deletes the Expo devices cache so simctl UDIDs from previous runs do not stick around.
 * - Defaults to Expo Go (no dev client) unless --dev-client is passed.
 * - Unsets EXPO_IOS_DEVICE unless explicitly provided so Xcode chooses the active booted sim.
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..');
const expoDir = path.join(projectRoot, '.expo');
const devicesJson = path.join(expoDir, 'devices.json');
const virtualEntry = path.join(expoDir, '.virtual-metro-entry');
const virtualEntryJs = `${virtualEntry}.js`;

try {
  fs.rmSync(devicesJson, { force: true });
} catch (error) {
  console.warn('[mobile-app] Failed to clear .expo/devices.json', error);
}

try {
  fs.mkdirSync(expoDir, { recursive: true });
  const entrySource = `import '../index.js';\n`;
  fs.writeFileSync(virtualEntry, entrySource, 'utf8');
  fs.writeFileSync(virtualEntryJs, entrySource, 'utf8');
} catch (error) {
  console.warn('[mobile-app] Failed to write .expo/.virtual-metro-entry.js', error);
}

const rawArgs = process.argv.slice(2);

const filteredArgs = [];
let useDevClient = true;

for (const arg of rawArgs) {
  if (arg === '--expo-go' || arg === '--use-expo-go') {
    useDevClient = false;
    continue;
  }
  if (arg === '--dev-client') {
    useDevClient = true;
    continue;
  }
  filteredArgs.push(arg);
}

if (useDevClient) {
  filteredArgs.push('--dev-client');
}

const expoArgs = ['expo', 'start', ...filteredArgs];

const env = { ...process.env };
env.EXPO_USE_DEV_CLIENT = useDevClient ? '1' : '0';

if (useDevClient) {
  // Let Expo pick the currently booted simulator automatically.
  delete env.EXPO_IOS_DEVICE;
} else if (env.EXPO_IOS_DEVICE && env.EXPO_IOS_DEVICE.trim() === '') {
  delete env.EXPO_IOS_DEVICE;
}

const child = spawn('npx', expoArgs, {
  cwd: projectRoot,
  stdio: 'inherit',
  env,
  shell: true,
});

child.on('exit', code => {
  process.exit(code ?? 0);
});
