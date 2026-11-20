#!/usr/bin/env node

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { needsRebuild, forceRebuild, swiftBuildArguments } = require('./swift-build-cache');

const packageDir = path.resolve(__dirname, '..');
const helperSourceDir = path.join(packageDir, 'native', 'sdk-xpc-broker');
const outputDir = path.join(packageDir, 'dist-electron', 'desktop-app', 'bin');
const outputBinaryPath = path.join(outputDir, 'aglit-sdk-extension');

const isDevBuild = process.argv.includes('--dev') || process.env.AGLIT_DEV_BUILD === '1';
const buildConfig = isDevBuild ? 'debug' : 'release';

const binaryPath = path.join(helperSourceDir, '.build', buildConfig, 'aglit-sdk-extension');

function log(message) {
  console.log(`[sdk-xpc-broker] ${message}`);
}

function ensureSwiftBinary() {
  if (process.platform !== 'darwin') {
    log('Skipping build (sdk-xpc-broker is macOS-only).');
    return false;
  }

  if (!fs.existsSync(helperSourceDir)) {
    log(`Source directory not found: ${helperSourceDir}`);
    return false;
  }

  // Check if rebuild is needed (skip if binary is up-to-date)
  if (!forceRebuild() && !needsRebuild(binaryPath, helperSourceDir, 'sdk-xpc-broker')) {
    return true; // Binary exists and is up-to-date
  }

  const buildArgs = swiftBuildArguments(isDevBuild ? undefined : 'release');
  log(`Building broker via "swift ${buildArgs.join(' ')}" (${buildConfig} mode)...`);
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
    throw new Error('Failed to build sdk-xpc-broker (swift build exited with error).');
  }

  if (!fs.existsSync(binaryPath)) {
    throw new Error(`sdk-xpc-broker binary not found after build: ${binaryPath}`);
  }
  require('./swift-build-cache').removeBuildHostRpaths(binaryPath);

  return true;
}

function copyBinaryToDist() {
  if (isDevBuild) {
    log(`Dev build ready at ${binaryPath}`);
    return;
  }

  fs.mkdirSync(outputDir, { recursive: true });
  fs.copyFileSync(binaryPath, outputBinaryPath);
  fs.chmodSync(outputBinaryPath, 0o755);
  log(`Broker copied to ${outputBinaryPath}`);
}

function main() {
  try {
    const built = ensureSwiftBinary();
    if (built) {
      copyBinaryToDist();
      log('sdk-xpc-broker ready.');
    }
  } catch (error) {
    console.error('❌ [sdk-xpc-broker] Build failed:', error);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = { main };
