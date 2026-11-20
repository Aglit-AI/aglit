#!/usr/bin/env node

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { needsRebuild, forceRebuild, swiftBuildArguments } = require('./swift-build-cache');
const { resolveElectronDistDir } = require('./utils/electron-dist-paths');

const packageDir = path.resolve(__dirname, '..');
const helperSourceDir = path.join(packageDir, 'native', 'sdk-xpc-client');
const outputDir = path.join(resolveElectronDistDir({ packageDir }), 'desktop-app', 'bin');
const outputBinaryPath = path.join(outputDir, 'sdk-xpc-client');

const isDevBuild = process.argv.includes('--dev') || process.env.AGLIT_DEV_BUILD === '1';
const buildConfig = isDevBuild ? 'debug' : 'release';

const binaryPath = path.join(helperSourceDir, '.build', buildConfig, 'sdk-xpc-client');

function log(message) {
  console.log(`[sdk-xpc-client] ${message}`);
}

function ensureSwiftBinary() {
  if (process.platform !== 'darwin') {
    log('Skipping build (sdk-xpc-client is macOS-only).');
    return false;
  }

  if (!fs.existsSync(helperSourceDir)) {
    throw new Error(`Source directory not found: ${helperSourceDir}`);
  }

  // Check if rebuild is needed (skip if binary is up-to-date)
  if (!forceRebuild() && !needsRebuild(binaryPath, helperSourceDir, 'sdk-xpc-client')) {
    return true; // Binary exists and is up-to-date
  }

  const buildArgs = swiftBuildArguments(isDevBuild ? undefined : 'release');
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
    throw new Error('Failed to build sdk-xpc-client (swift build exited with error).');
  }

  if (!fs.existsSync(binaryPath)) {
    throw new Error(`sdk-xpc-client binary not found after build: ${binaryPath}`);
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
  log(`Helper copied to ${outputBinaryPath}`);
}

function main() {
  try {
    const built = ensureSwiftBinary();
    if (built) {
      copyBinaryToDist();
      log('sdk-xpc-client ready.');
    }
  } catch (error) {
    console.error('❌ [sdk-xpc-client] Build failed:', error);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = { main };
