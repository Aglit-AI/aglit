#!/usr/bin/env node

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const packageDir = path.resolve(__dirname, '..');
const helperSourceDir = path.join(packageDir, 'native', 'windows-camera-capture-helper');
const outputDir = path.join(packageDir, 'dist-electron', 'desktop-app', 'bin');

const isDevBuild = process.argv.includes('--dev') || process.env.AGLIT_DEV_BUILD === '1';
const buildConfig = isDevBuild ? 'Debug' : 'Release';
const binaryName = 'WindowsCameraCaptureHelper.exe';
const binaryPath = path.join(helperSourceDir, 'bin', buildConfig, 'net8.0', binaryName);
const outputBinaryPath = path.join(outputDir, binaryName);

function log(message) {
  console.log(`[windows-camera-capture-helper] ${message}`);
}

function ensureBinary() {
  if (process.platform !== 'win32') {
    log('Skipping build (Windows camera capture helper is win32-only).');
    return false;
  }

  if (!fs.existsSync(helperSourceDir)) {
    log(`Source directory not found: ${helperSourceDir}`);
    return false;
  }

  const buildArgs = ['build', '-c', buildConfig];
  log(`Building helper via "dotnet ${buildArgs.join(' ')}"...`);
  const buildResult = spawnSync('dotnet', buildArgs, {
    cwd: helperSourceDir,
    stdio: 'inherit',
  });

  if (buildResult.error) {
    throw new Error(
      `Failed to launch dotnet build (is .NET SDK installed?): ${buildResult.error.message}`
    );
  }

  if (buildResult.status !== 0) {
    throw new Error(
      'Failed to build windows-camera-capture-helper (dotnet build exited with error).'
    );
  }

  if (!fs.existsSync(binaryPath)) {
    throw new Error(`Windows camera capture helper binary not found after build: ${binaryPath}`);
  }

  return true;
}

function copyBinaryToDist() {
  if (isDevBuild) {
    log(`Dev build ready at ${binaryPath}`);
    return;
  }

  fs.mkdirSync(outputDir, { recursive: true });
  fs.copyFileSync(binaryPath, outputBinaryPath);
  log(`Helper copied to ${outputBinaryPath}`);
}

function main() {
  try {
    const built = ensureBinary();
    if (built) {
      copyBinaryToDist();
      log('Windows camera capture helper ready.');
    }
  } catch (error) {
    console.error('❌ [windows-camera-capture-helper] Build failed:', error);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = { main };
