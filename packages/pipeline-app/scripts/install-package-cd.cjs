#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
// Only static PowerShell reaches EncodedCommand; paths and environment arrive as data.
const windowsInstaller = String.raw`
$ErrorActionPreference = 'Stop'
$data = [Console]::In.ReadToEnd() | ConvertFrom-Json
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
$consoleUser = (Get-CimInstance Win32_ComputerSystem).UserName
if ($identity.IsSystem -or $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or
    -not [Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0 -or
    -not $consoleUser -or $identity.Name -ne $consoleUser) {
  throw 'Install Package CD from the original signed-in Windows user in a non-elevated interactive terminal.'
}
if ($data.interval -lt 60) { throw 'Windows Scheduled Tasks require intervalSeconds of at least 60.' }
$taskName = 'Aglit-Package-CD'
if (Get-ScheduledTask -TaskPath '\' | Where-Object TaskName -eq $taskName) {
  throw 'Package CD is already installed; keep its source path or remove the stopped task before replacing its definition.'
}
# Reject junctions/symlinks and foreign-owned state before creating or changing it.
$ancestor = [IO.DirectoryInfo]::new($data.state)
while ($null -ne $ancestor) {
  if ($ancestor.Exists -and ($ancestor.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'State paths must not contain reparse points.' }
  $ancestor = $ancestor.Parent
}
if (Test-Path -LiteralPath $data.state) {
  if (-not (Test-Path -LiteralPath $data.state -PathType Container) -or
      (Get-Acl -LiteralPath $data.state).GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $identity.User.Value) {
    throw 'Package CD state must be a directory owned by the current user.'
  }
}
$log = Join-Path $data.state 'runner.log'
if (Test-Path -LiteralPath $log) {
  $item = Get-Item -LiteralPath $log -Force
  if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      (Get-Acl -LiteralPath $log).GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $identity.User.Value) {
    throw 'Runner log must be a regular file owned by the current user.'
  }
}
# No password or access grant: only this existing user's state/log permissions.
[IO.Directory]::CreateDirectory($data.state) | Out-Null
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetOwner($identity.User)
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($identity.User, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
Set-Acl -LiteralPath $data.state -AclObject $acl
if (-not (Test-Path -LiteralPath $log)) { [IO.File]::WriteAllText($log, '') }
$logAcl = New-Object Security.AccessControl.FileSecurity
$logAcl.SetOwner($identity.User)
$logAcl.SetAccessRuleProtection($true, $false)
$logAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($identity.User, 'FullControl', 'Allow'))
Set-Acl -LiteralPath $log -AclObject $logAcl
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$action = New-ScheduledTaskAction -Execute $powershell -WorkingDirectory $data.cwd -Argument ('-NoLogo -NoProfile -NonInteractive -EncodedCommand ' + $data.encodedRunner)
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval ([TimeSpan]::FromSeconds($data.interval))
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$taskPrincipal = New-ScheduledTaskPrincipal -UserId $identity.User.Value -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $taskName -TaskPath '\' -Action $action -Trigger $trigger -Settings $settings -Principal $taskPrincipal | Out-Null
Write-Output ('Installed ' + $taskName + ': poll every ' + $data.interval + 's while this user is signed in. Status: ' + $data.state)
`;
function windowsRunner(data) {
  const encoded = Buffer.from(JSON.stringify(data), 'utf8').toString('base64');
  return `$data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')) | ConvertFrom-Json
$env:PATH = $data.path
Set-Location -LiteralPath $data.cwd
& $data.node $data.runner --config $data.config *>> $data.log
exit $LASTEXITCODE
`;
}
function main() {
const { configAt } = require('./package-cd.cjs');
const args = process.argv.slice(2).filter(arg => arg !== '--');
if (args.length !== 2 || args[0] !== '--config') throw Error('Usage: install-package-cd.cjs --config <absolute-file>');
const file = path.resolve(args[1]), config = configAt(file);
const runner = path.join(__dirname, 'package-cd.cjs');
const xml = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
if (process.platform === 'darwin') {
  execFileSync('pnpm', ['--version'], { stdio: 'ignore', timeout: 20000 });
  const label = 'ai.aglit.package-cd', domain = `gui/${process.getuid()}`;
  try { execFileSync('launchctl', ['print', `${domain}/${label}`], { stdio: 'ignore' }); throw Error('Package CD is already installed; keep its source path or stop it before replacing its definition'); }
  catch (error) { if (error.status === undefined) throw error; }
  fs.mkdirSync(config.stateDirectory, { recursive: true, mode: 0o700 });
  const directory = path.join(os.homedir(), 'Library/LaunchAgents');
  fs.mkdirSync(directory, { recursive: true });
  const plist = path.join(directory, `${label}.plist`);
  const log = path.join(config.stateDirectory, 'runner.log');
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${[process.execPath, runner, '--config', file].map(arg => `<string>${xml(arg)}</string>`).join('')}</array>
<key>StartInterval</key><integer>${config.intervalSeconds}</integer><key>RunAtLoad</key><true/>
<key>WorkingDirectory</key><string>${xml(path.resolve(__dirname, '../../..'))}</string>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(process.env.PATH || '')}</string></dict>
<key>StandardOutPath</key><string>${xml(log)}</string><key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>\n`;
  fs.writeFileSync(plist, body, { mode: 0o600 });
  execFileSync('plutil', ['-lint', plist], { stdio: 'inherit' });
  execFileSync('launchctl', ['bootstrap', domain, plist], { stdio: 'inherit' });
  console.log(`Installed ${label}: poll every ${config.intervalSeconds}s. Status: ${config.stateDirectory}`);
} else if (process.platform === 'win32') {
  if (config.intervalSeconds < 60) throw Error('Windows Scheduled Tasks require intervalSeconds of at least 60');
  const data = { node: process.execPath, runner, config: file, cwd: path.resolve(__dirname, '../../..'), path: process.env.PATH || '', log: path.join(config.stateDirectory, 'runner.log') };
  const encodedRunner = Buffer.from(windowsRunner(data), 'utf16le').toString('base64');
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  execFileSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(windowsInstaller, 'utf16le').toString('base64')], {
    input: JSON.stringify({ state: config.stateDirectory, interval: config.intervalSeconds, cwd: data.cwd, encodedRunner }), stdio: ['pipe', 'inherit', 'inherit'], timeout: 30000,
  });
} else {
  throw Error('This installer supports macOS LaunchAgents and Windows Scheduled Tasks');
}
}
if (require.main === module) { try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; } }
module.exports = { windowsInstaller, windowsRunner };
