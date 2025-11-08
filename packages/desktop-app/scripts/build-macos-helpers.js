#!/usr/bin/env node

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const packageDir = path.resolve(__dirname, '..');
const helpersDir = path.join(packageDir, 'macos-helpers');
const outputDir = path.join(packageDir, 'dist-electron', 'desktop-app', 'electron', 'bin');

if (process.env.SKIP_MACOS_HELPERS === '1') {
  console.log('[build-macos-helpers] Skipping macOS helpers build (SKIP_MACOS_HELPERS=1).');
  process.exit(0);
}

if (process.platform !== 'darwin') {
  console.log('[build-macos-helpers] Skipping macOS helpers build (not on macOS).');
  process.exit(0);
}

if (!fs.existsSync(path.join(helpersDir, 'Package.swift'))) {
  console.warn('[build-macos-helpers] Package.swift not found, skipping helper build.');
  process.exit(0);
}

console.log('[build-macos-helpers] Building macOS helper binaries...');
const buildResult = spawnSync('swift', ['build', '-c', 'release'], {
  cwd: helpersDir,
  stdio: 'inherit',
});

if (buildResult.status !== 0) {
  console.error('[build-macos-helpers] swift build failed');
  process.exit(buildResult.status ?? 1);
}

const binaryName = 'running-applications';
const sourceBinary = path.join(helpersDir, '.build', 'release', binaryName);

if (!fs.existsSync(sourceBinary)) {
  console.error(`[build-macos-helpers] Expected helper binary missing at ${sourceBinary}`);
  process.exit(1);
}

fs.mkdirSync(outputDir, { recursive: true });
const destBinary = path.join(outputDir, binaryName);
fs.copyFileSync(sourceBinary, destBinary);
fs.chmodSync(destBinary, 0o755);

console.log(`[build-macos-helpers] Helper copied to ${destBinary}`);
