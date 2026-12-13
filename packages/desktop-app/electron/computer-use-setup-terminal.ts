import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { app } from 'electron';

const execute = promisify(execFile);
const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
const powershellQuote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const cliEnvironment = ['NODE_ENV', 'NODE_OPTIONS', 'NODE_PATH', 'ELECTRON_RUN_AS_NODE',
  'AGLIT_DEV_SOURCE_ROOT', 'AGLIT_DEV_COMPUTER_USE_ROOT', 'AGLIT_CLI_ENVIRONMENT', 'AGLIT_CLI_MINI_COMPUTER'];

export async function openComputerUseSetupTerminal(environment: 'production' | 'staging' | 'dev', repairControls = false): Promise<void> {
  const profile = app.getPath('userData');
  const root = path.dirname(profile);
  const development = require('../shared/computer-use-development.cjs').readComputerUseDevelopment();
  const sourceEnv: Record<string, string> = {};
  let node: string;
  let launcher: string;
  if (development) {
    if (environment !== 'dev' || development.profile !== profile) throw new Error('Original source profile required');
    node = require('../shared/computer-use-development-node.cjs').readDevelopmentNodeExecutable();
    if (!node) throw new Error('Original source CLI is unavailable');
    launcher = path.join(root, 'cli-launcher.cjs');
    sourceEnv.NODE_ENV = 'development';
    sourceEnv.AGLIT_DEV_COMPUTER_USE_ROOT = root;
    sourceEnv.AGLIT_DEV_SOURCE_ROOT = development.sourceRoot;
  } else {
    // Follow the same private launcher and Node that this installation uses at login.
    const { args } = require('../../cli/src/startup.cjs').startupPlan({
      root, profile, environment, executable: app.getPath('exe'),
    });
    [node, launcher] = args;
  }

  const command = [node, launcher, 'init', ...(repairControls ? ['--repair'] : [])];
  if (process.platform === 'darwin') {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'aglit-setup-'));
    const script = path.join(directory, 'Finish Aglit Setup.command');
    try {
      const exports = Object.entries(sourceEnv).map(([key, value]) => `export ${key}=${shellQuote(value)}`);
      await writeFile(script, [
        '#!/bin/sh',
        `/bin/rm -f ${shellQuote(script)}`,
        `/bin/rmdir ${shellQuote(directory)}`,
        `unset ${cliEnvironment.join(' ')}`,
        ...exports,
        `exec ${command.map(shellQuote).join(' ')}`,
        '',
      ].join('\n'), { flag: 'wx', mode: 0o700 });
      await execute('/usr/bin/open', ['-a', '/System/Applications/Utilities/Terminal.app', script], { timeout: 10000 });
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
    return;
  }

  if (process.platform !== 'win32') throw new Error('Unsupported setup terminal platform');
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const env = { ...process.env };
  for (const key of cliEnvironment) delete env[key];
  const encoded = Buffer.from(`& ${command.map(powershellQuote).join(' ')}`, 'utf16le').toString('base64');
  await execute(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    `$ErrorActionPreference = 'Stop'; Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList '-NoLogo','-NoProfile','-NoExit','-EncodedCommand','${encoded}'`,
  ], { env: { ...env, ...sourceEnv }, windowsHide: true, timeout: 10000 });
}
