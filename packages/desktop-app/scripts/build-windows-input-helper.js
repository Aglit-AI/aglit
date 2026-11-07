#!/usr/bin/env node

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const packageDir = path.resolve(__dirname, '..');
const helperSourceDir = path.join(packageDir, 'native', 'windows-input-helper');
const outputDir = path.join(packageDir, 'dist-electron', 'desktop-app', 'native');

const isDevBuild = process.argv.includes('--dev') || process.env.AGLIT_DEV_BUILD === '1';
const isRequired = process.argv.includes('--required');
const buildConfig = isDevBuild ? 'Debug' : 'Release';
const binaryName = 'WindowsInputHelper.exe';
const binaryPath = path.join(
  helperSourceDir,
  'bin',
  buildConfig,
  'net8.0',
  'win-x64',
  'publish',
  binaryName
);
const outputBinaryPath = path.join(outputDir, binaryName);

function log(message) {
  console.log(`[windows-input-helper] ${message}`);
}

function resolveDotnetPath() {
  const candidates = [];
  const addCandidate = candidate => {
    if (candidate && !candidates.includes(candidate)) {
      candidates.push(candidate);
    }
  };

  const dotnetRoot = process.env.DOTNET_ROOT;
  if (dotnetRoot) {
    addCandidate(path.join(dotnetRoot, 'dotnet.exe'));
    addCandidate(path.join(dotnetRoot, 'dotnet'));
  }
  if (process.env.HOME) {
    addCandidate(path.join(process.env.HOME, '.dotnet', 'dotnet'));
  }

  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    addCandidate(path.join(localAppData, 'Microsoft', 'dotnet', 'dotnet.exe'));
  }

  const programFiles = process.env.ProgramFiles;
  if (programFiles) {
    addCandidate(path.join(programFiles, 'dotnet', 'dotnet.exe'));
  }

  for (const candidate of candidates) {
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
    log('Cross-compiling win-x64 helper from a non-Windows host.');
  }

  const dotnetPath = resolveDotnetPath();
  if (!hasDotnetSdk(dotnetPath)) {
    if (isRequired) {
      throw new Error('Cannot build required Windows input helper: .NET SDK not found.');
    }
    log('Skipping build (dotnet SDK not found). Install .NET SDK to enable native input.');
    return false;
  }

  if (!fs.existsSync(helperSourceDir)) {
    if (isRequired) {
      throw new Error(
        `Required Windows input helper source directory not found: ${helperSourceDir}`
      );
    }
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
    throw new Error('Failed to build windows-input-helper (dotnet publish exited with error).');
  }

  if (!fs.existsSync(binaryPath)) {
    throw new Error(`Windows input helper binary not found after build: ${binaryPath}`);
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
      log('Windows input helper ready.');
    }
  } catch (error) {
    console.error('❌ [windows-input-helper] Build failed:', error);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = { main };
