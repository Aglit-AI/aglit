#!/usr/bin/env node

const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const fs = require('fs');

function log(message) {
  console.log(`[dotnet-sdk] ${message}`);
}

function resolveDotnetRoot() {
  if (process.env.DOTNET_ROOT) {
    return process.env.DOTNET_ROOT;
  }
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    return path.join(localAppData, 'Microsoft', 'dotnet');
  }
  const programFiles = process.env.ProgramFiles;
  if (programFiles) {
    return path.join(programFiles, 'dotnet');
  }
  return null;
}

function resolveDotnetPath() {
  const dotnetRoot = resolveDotnetRoot();
  if (dotnetRoot) {
    const candidate = path.join(dotnetRoot, 'dotnet.exe');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return 'dotnet';
}

function hasDotnetSdk(dotnetPath) {
  const result = spawnSync(dotnetPath, ['--list-sdks'], { encoding: 'utf8' });
  if (result.status !== 0) {
    return false;
  }
  return `${result.stdout || ''}`.trim().length > 0;
}

function runPowerShell(command) {
  return spawnSync(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command],
    { stdio: 'inherit' }
  );
}

function installDotnetSdk() {
  const dotnetRoot = resolveDotnetRoot();
  if (!dotnetRoot) {
    log('Unable to determine DOTNET_ROOT. Skipping installation.');
    return false;
  }

  const tempPath = path.join(os.tmpdir(), `dotnet-install-${Date.now()}.ps1`);
  const installCommand = [
    '$ErrorActionPreference = "Stop";',
    `Invoke-WebRequest https://dot.net/v1/dotnet-install.ps1 -OutFile "${tempPath}";`,
    `& "${tempPath}" -Channel LTS -InstallDir "${dotnetRoot}";`,
  ].join(' ');

  log('Installing .NET SDK (LTS)...');
  const result = runPowerShell(installCommand);
  if (result.status !== 0) {
    log('Failed to install .NET SDK.');
    return false;
  }

  const updateEnvCommand = [
    '$ErrorActionPreference = "SilentlyContinue";',
    `$dotnetRoot="${dotnetRoot}";`,
    '[Environment]::SetEnvironmentVariable("DOTNET_ROOT", $dotnetRoot, "User");',
    '$userPath=[Environment]::GetEnvironmentVariable("PATH","User");',
    'if ($userPath -and $userPath -notlike "*"+$dotnetRoot+"*") {',
    '  [Environment]::SetEnvironmentVariable("PATH", "$userPath;$dotnetRoot", "User");',
    '}',
  ].join(' ');

  runPowerShell(updateEnvCommand);
  log(`.NET SDK installed to ${dotnetRoot}. Restart your terminal if dotnet is still not on PATH.`);
  return true;
}

function main() {
  if (process.platform !== 'win32') {
    log('Skipping install (Windows only).');
    return;
  }

  const dotnetPath = resolveDotnetPath();
  if (hasDotnetSdk(dotnetPath)) {
    log('Dotnet SDK already installed.');
    return;
  }

  installDotnetSdk();
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    log(`Error: ${error?.message || error}`);
  }
}
