#!/usr/bin/env node
'use strict';
// Builds the native Windows process helper that Pipeline custody uses for every
// process identity lookup (start time, parent, owner, image, command line).
// The Pipeline controller cannot work without it on Windows, so on win32 a
// missing SDK or a failed build is an error, never a skip.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const packageDir = path.resolve(__dirname, '..');
const sourceDir = path.join(packageDir, 'native', 'windows-process-helper');
const project = path.join(sourceDir, 'WindowsProcessHelper.csproj');
const HELPER = 'WindowsProcessHelper.exe';
// packages/pipeline-app/src/windows-process-native.cjs reads this same path in
// a source checkout.
const output = path.join(sourceDir, 'bin', 'Release', 'net8.0', 'win-x64', 'publish', HELPER);

function dotnet() {
  const candidates = [
    process.env.DOTNET_ROOT && path.join(process.env.DOTNET_ROOT, 'dotnet.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'dotnet', 'dotnet.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'dotnet', 'dotnet.exe'),
  ].filter(Boolean);
  const found = candidates.find(candidate => fs.existsSync(candidate));
  if (!found) throw Error(`The .NET 8 SDK is required to build ${HELPER}; looked in ${candidates.join(', ')}`);
  return found;
}

/** Returns the built helper path. Windows only. */
function buildWindowsProcessHelper() {
  if (process.platform !== 'win32') throw Error(`${HELPER} is built only on Windows`);
  // Release symbols would embed the build account's absolute source path.
  const args = ['publish', project, '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true',
    '-p:DebugType=None', '-p:DebugSymbols=false', '-nologo'];
  const result = spawnSync(dotnet(), args, { cwd: sourceDir, stdio: 'inherit', windowsHide: true });
  if (result.error) throw Error(`Could not start dotnet for ${HELPER}: ${result.error.message}`);
  if (result.status !== 0) throw Error(`dotnet publish failed for ${HELPER} (exit ${result.status})`);
  const stat = fs.lstatSync(output, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw Error(`${HELPER} is missing after the build: ${output}`);
  return output;
}

if (require.main === module) {
  if (process.platform !== 'win32') {
    console.log(`[windows-process-helper] Skipping: ${HELPER} is Windows-only.`);
  } else {
    try {
      console.log(`[windows-process-helper] Built ${buildWindowsProcessHelper()}`);
    } catch (error) {
      console.error(`[windows-process-helper] ${error.message}`);
      process.exitCode = 1;
    }
  }
}

module.exports = { buildWindowsProcessHelper, HELPER };
