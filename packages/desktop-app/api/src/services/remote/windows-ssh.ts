import { execFile, spawn } from 'node:child_process';
import { closeSync, existsSync, openSync, promises as fs } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const loopback = '127.0.0.1';

export function windowsOpenSshBinary(name: 'sshd' | 'ssh-keygen') {
  const binary = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH', `${name}.exe`);
  if (!existsSync(binary)) {
    const feature = name === 'sshd' ? 'OpenSSH Server' : 'OpenSSH Client';
    throw Error(`Microsoft ${feature} is missing (${binary}). Ask your device administrator to make the Windows optional feature available.`);
  }
  return binary;
}

export async function windowsPrivateSshDirectory(directory: string) {
  const powershell = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = `
$ErrorActionPreference = 'Stop'
$directory = $env:AGLIT_PRIVATE_SSH_DIRECTORY
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$expected = [Security.AccessControl.DirectorySecurity]::new()
$expected.SetSecurityDescriptorSddlForm(('O:{0}D:P(A;OICI;FA;;;{0})' -f $sid.Value))
[IO.Directory]::CreateDirectory($directory, $expected) | Out-Null
$item = Get-Item -LiteralPath $directory -Force
if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Private SSH directory required' }
$actual = Get-Acl -LiteralPath $directory
$sections = [Security.AccessControl.AccessControlSections]::Owner -bor [Security.AccessControl.AccessControlSections]::Access
if ($actual.GetSecurityDescriptorSddlForm($sections) -cne $expected.GetSecurityDescriptorSddlForm($sections)) {
  throw 'Private SSH directory must be owned by and accessible only to the current Windows user'
}
`;
  await run(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    env: { ...process.env, AGLIT_PRIVATE_SSH_DIRECTORY: directory }, timeout: 10000, windowsHide: true,
  });
  return directory;
}

export async function reserveWindowsSshPort() {
  const reservation = net.createServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once('error', reject);
    reservation.listen({ host: loopback, port: 0, exclusive: true }, resolve);
  });
  const address = reservation.address();
  await new Promise<void>(resolve => reservation.close(() => resolve()));
  if (!address || typeof address === 'string') throw Error('Could not reserve private SSH loopback port');
  return address.port;
}

export function launchWindowsSshd(config: string, port: number) {
  const log = path.join(path.dirname(config), 'sshd.log');
  const binary = windowsOpenSshBinary('sshd');
  const fd = openSync(log, 'wx', 0o600);
  const child = (() => {
    try {
      return spawn(binary, ['-D', '-e', '-f', config, '-p', String(port)], {
        windowsHide: true, stdio: ['ignore', 'ignore', fd],
      });
    } finally { closeSync(fd); }
  })();
  let failure: Error | undefined;
  child.on('error', error => { failure = error; });
  const ready = (async () => {
    let output = '';
    const deadline = Date.now() + 5000;
    do {
      if (failure) throw failure;
      output = await fs.readFile(log, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
      if (child.exitCode !== null || child.signalCode !== null) break;
      if (output.includes(`Server listening on ${loopback} port ${port}.`)) return;
      await delay(50);
    } while (Date.now() < deadline);
    throw Error(`Microsoft OpenSSH did not start the private loopback listener${output ? ': ' + output.trim().slice(-2048) : ''}`);
  })();
  return { child, ready };
}
