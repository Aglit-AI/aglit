#!/usr/bin/env node
'use strict';
const {windowsRunner}=require('./package-cd-windows-runner.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const macHostInputPaths = new Set([
  'AGLIT_CUSTOMER_GUEST_BASELINE_MANIFEST', 'AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS',
  'AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST', 'AGLIT_CUSTOMER_RESTORE_HELPER_MANIFEST',
  'AGLIT_CUSTOMER_GUEST_RELEASE_TRUST',
]);
// Preserve only these existing, non-secret build paths; never import caller values.
const retainedMacBuildPaths = new Set([
  'AGLIT_DEPLOY_CONFIG_ROOT', 'ANDROID_HOME',
  'ANDROID_SDK_ROOT', 'DEVELOPER_DIR', 'GRADLE_USER_HOME', 'JAVA_HOME',
]);
function validateMacHostSetting(key, value) {
  if (typeof value !== 'string' || value.length > 32768 || /[\0\r\n]/.test(value)) throw Error('Invalid public Mac Host setting');
  if (retainedMacBuildPaths.has(key)) {
    if (value.length > 4096 || !path.isAbsolute(value) || path.resolve(value) !== value || /[\x00-\x1f\x7f]/.test(value)) throw Error('Invalid retained Mac build path');
  } else if (key === 'AGLIT_IOS_PROJECT_ARCHIVE') {
    if (!['0', '1'].includes(value)) throw Error('Invalid retained iOS project archive flag');
  } else if (macHostInputPaths.has(key)) {
    if (value.length > 4096 || !path.isAbsolute(value) || path.resolve(value) !== value) throw Error('Invalid public Mac Host input path');
  } else if (key === 'APPLE_NOTARY_PROFILE') {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)) throw Error('Invalid public Mac Host notary profile name');
  } else if (key === 'CSC_NAME') {
    if (!['Aglit AI, Inc. (8DVJD3J343)', 'Developer ID Application: Aglit AI, Inc. (8DVJD3J343)'].includes(value)) throw Error('Invalid public Mac Host signer name');
  } else throw Error('Unsupported public Mac Host setting');
}
function addCallerMacHostSettings(environment) {
  for (const key of [...macHostInputPaths, 'APPLE_NOTARY_PROFILE', 'CSC_NAME']) {
    const value = process.env[key];
    if (value === undefined) continue;
    validateMacHostSetting(key, value);
    if (Object.hasOwn(environment, key) && environment[key] !== value) throw Error('Caller Mac Host setting conflicts with the retained definition; preserve it for inspection');
    environment[key] = value;
  }
  return environment;
}
const stamp = stat => [stat.dev, stat.ino, stat.uid, stat.mode, stat.nlink, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
function retainMacEntry() {
  const source = path.resolve(__dirname, '../../..');
  const git = (...args) => execFileSync('git', ['--no-optional-locks', '-c', 'core.commitGraph=false', '-c', 'core.fsmonitor=false', '-C', source, ...args],
    { timeout: 60000, maxBuffer: 2 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0' } });
  const value = (...args) => git(...args).toString('utf8').trim();
  const head = value('rev-parse', 'HEAD'), common = value('rev-parse', '--path-format=absolute', '--git-common-dir'), metadata = value('rev-parse', '--path-format=absolute', '--git-dir');
  const verify = () => {
    if (!/^[a-f0-9]{40}$/.test(head) || fs.realpathSync(source) !== source || value('rev-parse', '--show-toplevel') !== source ||
        value('rev-parse', 'HEAD') !== head || value('rev-parse', '--path-format=absolute', '--git-common-dir') !== common ||
        value('rev-parse', '--path-format=absolute', '--git-dir') !== metadata || value('status', '--porcelain', '--untracked-files=normal')) throw Error('Clean original Package CD entry source required');
    for (const relative of ['packages/pipeline-app/scripts/install-package-cd.cjs', 'packages/pipeline-app/scripts/package-cd.cjs']) {
      const file = path.join(source, relative), stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid() || (stat.mode & 0o022) ||
          stat.size < 1 || stat.size > 2 * 1024 * 1024 || fs.realpathSync(file) !== file || !fs.readFileSync(file).equals(git('show', head + ':' + relative))) throw Error('Committed Package CD entry files required');
    }
  };
  verify();
  if (metadata !== common) {
    const marker = path.join(metadata, 'locked');
    const locked = () => {
      try {
        const stat = fs.lstatSync(marker);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid() || (stat.mode & 0o022) || fs.realpathSync(marker) !== marker) throw Error('Original Package CD worktree lock required');
        return true;
      } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    };
    if (!locked()) git('worktree', 'lock', '--reason', 'Persistent Package CD LaunchAgent entry', source);
    if (!locked()) throw Error('Persistent Package CD entry lock unavailable');
  }
  verify();
}
function stoppedMacAgent(domain, label) {
  try { execFileSync('/bin/launchctl', ['print', `${domain}/${label}`], { stdio: 'ignore', timeout: 10000 }); }
  catch (error) {
    if (!error.error && error.status === 113 && !error.signal) return;
    throw Error('Package CD registration state unavailable; preserve its existing definition');
  }
  throw Error('Package CD is already installed; stop its registration and drain its current work before replacing its definition');
}
/** Read only the fixed stopped installer definition. Never execute its argv,
 * source shell configuration, or read the files named by public input paths. */
function previousMacEnvironment(plist, label, file, config) {
  const environment = { PATH: process.env.PATH || '' };
  const parent = fs.lstatSync(path.dirname(plist));
  const verifyParent = () => {
    const current = fs.lstatSync(path.dirname(plist));
    if (!current.isDirectory() || current.isSymbolicLink() || current.uid !== process.getuid() || (current.mode & 0o022) ||
        current.dev !== parent.dev || current.ino !== parent.ino || fs.realpathSync(path.dirname(plist)) !== path.dirname(plist)) throw Error('Owned canonical LaunchAgents directory required');
  };
  verifyParent();
  let named;
  try { named = fs.lstatSync(plist); }
  catch (error) {
    if (error.code !== 'ENOENT') throw Error('Existing Package CD definition unavailable');
    return { environment: addCallerMacHostSettings(environment), verify() {
      verifyParent();
      try { fs.lstatSync(plist); }
      catch (error) { if (error.code === 'ENOENT') return; throw Error('Package CD definition state unavailable'); }
      throw Error('Package CD definition appeared during installation');
    }, close() {} };
  }
  let descriptor;
  try {
    if (!named.isFile() || named.isSymbolicLink() || named.nlink !== 1 || named.uid !== process.getuid() ||
        (named.mode & 0o022) || named.size < 1 || named.size > 65536 || fs.realpathSync(plist) !== plist || fs.realpathSync(file) !== file) throw Error('custody');
    descriptor = fs.openSync(plist, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const verify = () => {
      try {
        verifyParent();
        if (stamp(fs.fstatSync(descriptor)) === stamp(named) && stamp(fs.lstatSync(plist)) === stamp(named) && fs.realpathSync(plist) === plist) return;
      } catch {}
      throw Error('Existing Package CD definition changed');
    };
    verify();
    const buffer = Buffer.alloc(65537), count = fs.readSync(descriptor, buffer, 0, buffer.length, 0);
    if (count !== named.size) throw Error('size');
    const bytes = buffer.subarray(0, count);
    const previous = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { input: bytes, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 10000, maxBuffer: 131072 }));
    verify();
    const keys = ['Label', 'ProgramArguments', 'StartInterval', 'RunAtLoad', 'WorkingDirectory', 'EnvironmentVariables', 'StandardOutPath', 'StandardErrorPath'];
    const args = previous?.ProgramArguments, cwd = previous?.WorkingDirectory, log = path.join(config.stateDirectory, 'runner.log');
    if (!previous || Array.isArray(previous) || Object.keys(previous).length !== keys.length || Object.keys(previous).some(key => !keys.includes(key)) ||
        previous.Label !== label || !Number.isInteger(previous.StartInterval) || previous.StartInterval < 15 || previous.StartInterval > 3600 || previous.RunAtLoad !== true ||
        typeof cwd !== 'string' || !path.isAbsolute(cwd) || path.resolve(cwd) !== cwd ||
        !Array.isArray(args) || args.length !== 4 || args.some(value => typeof value !== 'string' || /[\0\r\n]/.test(value)) ||
        !path.isAbsolute(args[0]) || args[1] !== path.join(cwd, 'packages/pipeline-app/scripts/package-cd.cjs') ||
        args[2] !== '--config' || args[3] !== file || fs.realpathSync(args[3]) !== file ||
        previous.StandardOutPath !== log || previous.StandardErrorPath !== log ||
        !previous.EnvironmentVariables || Array.isArray(previous.EnvironmentVariables) || typeof previous.EnvironmentVariables !== 'object') throw Error('binding');
    for (const [key, value] of Object.entries(previous.EnvironmentVariables)) {
      if (typeof value !== 'string' || value.length > 32768 || /[\0\r\n]/.test(value)) throw Error('environment');
      if (key === 'PATH') continue; // The current caller PATH remains authoritative.
      if (key === 'AGLIT_PACKAGE_CD_BYPASS_MEMORY_LIMITS') {
        if (!['0', '1'].includes(value)) throw Error('environment');
      } else validateMacHostSetting(key, value);
      environment[key] = value;
    }
    return { environment: addCallerMacHostSettings(environment), verify, close() { fs.closeSync(descriptor); } };
  } catch {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    throw Error('Existing Package CD definition, config binding or public environment is unsupported; preserve it for inspection');
  }
}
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
# Persist DACL changes only. Set-Acl can request SACL privileges for a protected
# DACL; the original nonadmin owner must not need audit or owner privileges.
function SetPrivateDacl($item, $access, $inheritance) {
  $item.Refresh()
  if (-not $item.Exists -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      $item.GetAccessControl([Security.AccessControl.AccessControlSections]::Owner).GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $identity.User.Value) {
    throw 'Package CD paths must remain owned by the original user.'
  }
  $item.SetAccessControl($access)
  $item.Refresh()
  $actual = $item.GetAccessControl([Security.AccessControl.AccessControlSections]::Owner -bor [Security.AccessControl.AccessControlSections]::Access)
  $rules = @($actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
  if (-not $item.Exists -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      $actual.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $identity.User.Value -or
      -not $actual.AreAccessRulesProtected -or $rules.Count -ne 2 -or
      @($rules | Where-Object { $_.IdentityReference.Value -eq $identity.User.Value }).Count -ne 1 -or
      @($rules | Where-Object { $_.IdentityReference.Value -eq 'S-1-5-18' }).Count -ne 1 -or
      @($rules | Where-Object {
        $_.IsInherited -or $_.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or
        $_.FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl -or
        $_.InheritanceFlags -ne $inheritance -or
        $_.PropagationFlags -ne [Security.AccessControl.PropagationFlags]::None
      }).Count -ne 0) {
    throw 'Package CD private DACL or owner changed.'
  }
}
[IO.Directory]::CreateDirectory($data.state) | Out-Null
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($identity.User, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-5-18'), 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
SetPrivateDacl ([IO.DirectoryInfo]::new($data.state)) $acl ([Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit)
if (-not (Test-Path -LiteralPath $log)) { [IO.File]::WriteAllText($log, '') }
$logAcl = New-Object Security.AccessControl.FileSecurity
$logAcl.SetAccessRuleProtection($true, $false)
$logAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($identity.User, 'FullControl', 'Allow'))
$logAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-5-18'), 'FullControl', 'Allow'))
SetPrivateDacl ([IO.FileInfo]::new($log)) $logAcl ([Security.AccessControl.InheritanceFlags]::None)
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$action = New-ScheduledTaskAction -Execute $powershell -WorkingDirectory $data.cwd -Argument ('-NoLogo -NoProfile -NonInteractive -EncodedCommand ' + $data.encodedRunner)
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval ([TimeSpan]::FromSeconds($data.interval))
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$taskPrincipal = New-ScheduledTaskPrincipal -UserId $identity.User.Value -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $taskName -TaskPath '\' -Action $action -Trigger $trigger -Settings $settings -Principal $taskPrincipal | Out-Null
Write-Output ('Installed ' + $taskName + ': poll every ' + $data.interval + 's while this user is signed in. Status: ' + $data.state)
`;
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
  stoppedMacAgent(domain, label);
  const directory = path.join(os.homedir(), 'Library/LaunchAgents');
  fs.mkdirSync(directory, { recursive: true });
  const plist = path.join(directory, `${label}.plist`);
  const log = path.join(config.stateDirectory, 'runner.log');
  const previous = previousMacEnvironment(plist, label, file, config);
  const temporary = `${plist}.${process.pid}.${randomUUID()}.tmp`;
  try {
  fs.mkdirSync(config.stateDirectory, { recursive: true, mode: 0o700 });
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${[process.execPath, runner, '--config', file].map(arg => `<string>${xml(arg)}</string>`).join('')}</array>
<key>StartInterval</key><integer>${config.intervalSeconds}</integer><key>RunAtLoad</key><true/>
<key>WorkingDirectory</key><string>${xml(path.resolve(__dirname, '../../..'))}</string>
<key>EnvironmentVariables</key><dict>${Object.entries(previous.environment).map(([key, value]) => `<key>${xml(key)}</key><string>${xml(value)}</string>`).join('')}</dict>
<key>StandardOutPath</key><string>${xml(log)}</string><key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>\n`;
  fs.writeFileSync(temporary, body, { flag: 'wx', mode: 0o600 });
  try { execFileSync('/usr/bin/plutil', ['-lint', temporary], { stdio: 'ignore', timeout: 10000 }); }
  catch { throw Error('Package CD replacement definition failed validation; existing definition preserved'); }
  // The LaunchAgent must retain its source even between finite invocations.
  retainMacEntry();
  stoppedMacAgent(domain, label);
  previous.verify();
  fs.renameSync(temporary, plist);
  } finally { previous.close(); fs.rmSync(temporary, { force: true }); }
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
