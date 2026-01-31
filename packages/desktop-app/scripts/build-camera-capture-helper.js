#!/usr/bin/env node

const { spawnSync } = require('child_process');
const path = require('path');

const isWindows = process.platform === 'win32';
const scriptName = isWindows
  ? 'build-windows-camera-capture-helper.js'
  : 'build-macos-camera-capture-helper.js';

const scriptPath = path.join(__dirname, scriptName);
const result = spawnSync(process.execPath, [scriptPath, ...process.argv.slice(2)], {
  stdio: 'inherit',
});

if (result.status !== null) {
  process.exitCode = result.status;
} else if (result.error) {
  console.error('❌ [camera-capture-helper] Failed to run helper build script:', result.error);
  process.exitCode = 1;
}
