#!/usr/bin/env node

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { needsRebuild, forceRebuild } = require('./swift-build-cache');

const packageDir = path.resolve(__dirname, '..');
const helperSourceDir = path.join(packageDir, 'native', 'screen-capture-helper');
const outputDir = path.join(packageDir, 'dist-electron', 'desktop-app', 'bin');
const outputBinaryPath = path.join(outputDir, 'screen-capture-helper');
const devElectronOutputDir = path.join(packageDir, 'dist-dev-electron', 'desktop-app', 'bin');
const devElectronOutputBinaryPath = path.join(devElectronOutputDir, 'screen-capture-helper');

// Check if we're building for dev or prod
const isDevBuild = process.argv.includes('--dev') || process.env.AGLIT_DEV_BUILD === '1';
const buildConfig = isDevBuild ? 'debug' : 'release';

const binaryPath = path.join(
  helperSourceDir,
  '.build',
  buildConfig,
  'screen-capture-helper'
);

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

  // Check if rebuild is needed (skip if binary is up-to-date)
  if (!forceRebuild() && !needsRebuild(binaryPath, helperSourceDir, 'screen-capture-helper')) {
    return true; // Binary exists and is up-to-date
  }

  const buildArgs = ['build'];
  if (!isDevBuild) {
    buildArgs.push('-c', 'release');
  }
  log(`Building helper via "swift ${buildArgs.join(' ')}" (${buildConfig} mode)...`);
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

  if (!fs.existsSync(binaryPath)) {
    throw new Error(
      `Screen capture helper binary not found after build: ${binaryPath}`
    );
  }

  return true;
}

function copyBinaryToDist() {
  if (isDevBuild) {
    fs.mkdirSync(devElectronOutputDir, { recursive: true });
    fs.copyFileSync(binaryPath, devElectronOutputBinaryPath);
    fs.chmodSync(devElectronOutputBinaryPath, 0o755);
    log(`Dev helper copied to ${devElectronOutputBinaryPath}`);
    return;
  }

  fs.mkdirSync(outputDir, { recursive: true });
  fs.copyFileSync(binaryPath, outputBinaryPath);
  fs.chmodSync(outputBinaryPath, 0o755);
  log(`Helper copied to ${outputBinaryPath}`);

  fs.mkdirSync(devElectronOutputDir, { recursive: true });
  fs.copyFileSync(binaryPath, devElectronOutputBinaryPath);
  fs.chmodSync(devElectronOutputBinaryPath, 0o755);
  log(`Helper copied to ${devElectronOutputBinaryPath}`);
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
