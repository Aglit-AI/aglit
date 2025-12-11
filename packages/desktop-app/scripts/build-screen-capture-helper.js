#!/usr/bin/env node

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const packageDir = path.resolve(__dirname, '..');
const helperSourceDir = path.join(packageDir, 'native', 'screen-capture-helper');
const releaseBinaryPath = path.join(
  helperSourceDir,
  '.build',
  'release',
  'screen-capture-helper'
);
const outputDir = path.join(packageDir, 'dist-electron', 'desktop-app', 'bin');
const outputBinaryPath = path.join(outputDir, 'screen-capture-helper');

function log(message) {
  console.log(`[screen-capture-helper] ${message}`);
}

function ensureSwiftBinary() {
  if (process.platform !== 'darwin') {
    log('Skipping build (ScreenCaptureKit helper is macOS-only).');
    return false;
  }

  if (!fs.existsSync(helperSourceDir)) {
    log(`Source directory not found: ${helperSourceDir}`);
    return false;
  }

  const buildArgs = ['build', '-c', 'release'];
  log(`Building helper via "swift ${buildArgs.join(' ')}"...`);
  const buildResult = spawnSync('swift', buildArgs, {
    cwd: helperSourceDir,
    stdio: 'inherit',
  });

  if (buildResult.error) {
    throw new Error(
      `Failed to launch swift build (is Xcode Command Line Tools installed?): ${buildResult.error.message}`
    );
  }

  if (buildResult.status !== 0) {
    throw new Error('Failed to build screen-capture-helper (swift build exited with error).');
  }

  if (!fs.existsSync(releaseBinaryPath)) {
    throw new Error(
      `Screen capture helper binary not found after build: ${releaseBinaryPath}`
    );
  }

  return true;
}

function copyBinaryToDist() {
  fs.mkdirSync(outputDir, { recursive: true });
  fs.copyFileSync(releaseBinaryPath, outputBinaryPath);
  fs.chmodSync(outputBinaryPath, 0o755);
  log(`Helper copied to ${outputBinaryPath}`);
}

function main() {
  try {
    const built = ensureSwiftBinary();
    if (built) {
      copyBinaryToDist();
      log('Screen capture helper ready.');
    }
  } catch (error) {
    console.error('❌ [screen-capture-helper] Build failed:', error);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = { main };
