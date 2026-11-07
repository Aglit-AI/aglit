#!/usr/bin/env node

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const packageDir = path.resolve(__dirname, '..');
const helperSourceDir = path.join(packageDir, 'native', 'windows-camera-capture-helper');
const outputDir = path.join(packageDir, 'dist-electron', 'desktop-app', 'bin');
const outputBinaryName = 'WindowsCameraCaptureHelper.exe';
const outputBinaryPath = path.join(outputDir, outputBinaryName);

const isDevBuild = process.argv.includes('--dev') || process.env.AGLIT_DEV_BUILD === '1';
const buildConfig = isDevBuild ? 'Debug' : 'Release';

const binaryPath = path.join(
  helperSourceDir,
  'bin',
  buildConfig,
  'net8.0',
  'win-x64',
  'publish',
  outputBinaryName
);

function log(message) {
  console.log(`[windows-camera-capture-helper] ${message}`);
}

function resolveDotnetPath() {
  const dotnetRoot = process.env.DOTNET_ROOT;
  if (dotnetRoot) {
    const candidate = path.join(dotnetRoot, 'dotnet.exe');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    const candidate = path.join(localAppData, 'Microsoft', 'dotnet', 'dotnet.exe');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  const programFiles = process.env.ProgramFiles;
  if (programFiles) {
    const candidate = path.join(programFiles, 'dotnet', 'dotnet.exe');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return 'dotnet';
}

function hasDotnetSdk(dotnetPath) {
  const sdkResult = spawnSync(dotnetPath, ['--list-sdks'], { encoding: 'utf8' });
  if (sdkResult.status !== 0) {
    return false;
  }
  const stdout = `${sdkResult.stdout || ''}`.trim();
  return stdout.length > 0;
}

function ensureBinary() {
  if (process.platform !== 'win32') {
    log('Skipping build (Windows camera capture helper is win32-only).');
    return false;
  }

  const dotnetPath = resolveDotnetPath();
  if (!hasDotnetSdk(dotnetPath)) {
    log('Skipping build (dotnet SDK not found). Install .NET SDK to enable camera capture.');
    return false;
  }

  if (!fs.existsSync(helperSourceDir)) {
    log(`Source directory not found: ${helperSourceDir}`);
    return false;
  }

  const buildArgs = ['publish', '-c', buildConfig, '-r', 'win-x64', '--self-contained', 'true'];
  // Release PDB records embed the native build account's absolute source path.
  if (!isDevBuild) buildArgs.push('-p:DebugType=None', '-p:DebugSymbols=false');
  log(`Building helper via "dotnet ${buildArgs.join(' ')}"...`);
  const buildResult = spawnSync(dotnetPath, buildArgs, {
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
      'Failed to build windows-camera-capture-helper (dotnet publish exited with error).'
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
