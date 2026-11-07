import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import os from 'node:os';
import { initializeWindowsSystemPromptRuntime } from '../api/src/services/core/system-prompt/windows-system-prompt-runtime';
import { SystemPromptService } from '../api/src/services/core/system-prompt/system-prompt-service';
import { admitWindowsSystemPromptBroker, requestWindowsSystemPromptBroker,
  closeWindowsSystemPromptBroker } from '../api/src/services/core/system-prompt/windows-system-prompt-broker';

// Interactive local developer entry, not a test runner or production enrollment.
// Build with esbuild --bundle --platform=node; pass the built native executable.
const shell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const executable = path.resolve(process.argv[2] ?? '');
const provisioned = process.argv[3] === '--provisioned';
const installedMode = process.argv[3] === '--installed';
const commandDirectory = (provisioned || installedMode) && process.argv[4] ? path.resolve(process.argv[4]) : undefined;
if (process.argv.length > (installedMode ? 6 : provisioned ? 5 : 3) || (process.argv[3] && !provisioned && !installedMode)) throw new Error('Closed development options required.');
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key];
function shellArgs(code: string): string[] {
  return ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand',
    Buffer.from("$ProgressPreference='SilentlyContinue';" + code, 'utf16le').toString('base64')];
}
function native(code: string, input: unknown): string {
  return execFileSync(shell, shellArgs(code), { input: JSON.stringify(input), env, windowsHide: true,
    timeout: 10000, maxBuffer: 4096 }).toString();
}
const write = (value: unknown) => process.stdout.write(JSON.stringify(value) + '\n');
const service = new SystemPromptService();
const scope = { employeeId: 'local-development-operator', sessionId: randomUUID() };
const launchers = new Set<ReturnType<typeof spawn>>();
let closing: Promise<void> | undefined;
let installer: ReturnType<typeof spawn> | undefined;
let installerDone: Promise<unknown> | undefined;
let sourceFile: string | undefined;
let sourceDirectory: string | undefined;
const id = randomUUID();

async function close(): Promise<void> {
  if (closing) return closing;
  closing = (async () => {
    service.close();
    try { await closeWindowsSystemPromptBroker(); } catch { write({ stage: 'broker_close_unconfirmed' }); }
    if (installerDone) await Promise.race([installerDone, new Promise(resolve => setTimeout(resolve, 10000))]);
    for (const child of launchers) if (child.exitCode === null) write({ stage: 'pending_uac_request', pid: child.pid });
    if (sourceFile && fs.existsSync(sourceFile)) fs.unlinkSync(sourceFile);
    if (sourceDirectory && fs.existsSync(sourceDirectory)) fs.rmdirSync(sourceDirectory);
    write({ stage: 'closed', nativeInstallerExited: installer ? installer.exitCode !== null : null });
  })();
  return closing;
}

async function main(): Promise<void> {
  if (process.platform !== 'win32' || !executable.endsWith('PromptBroker.exe') || !fs.statSync(executable).isFile()) {
    throw new Error('Built Windows prompt broker required.');
  }
  const expires = Date.now() + 300000;
  if (installedMode) {
    const profile = installedMode && process.argv[5] ? path.resolve(process.argv[5]) : path.join(os.homedir(), 'AppData', 'Local', 'Aglit Customer Guest', 'profile');
    const state = await initializeWindowsSystemPromptRuntime(profile, path.dirname(path.dirname(executable)));
    write({ stage: 'installed_runtime_readiness', ...state });
    if (state.state !== 'ready') throw Error('Installed runtime unavailable.');
  } else {
  const identity = JSON.parse(native(`$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$p=Get-Process -Id $r.pid;
@{sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;birth=$p.StartTime.ToUniversalTime().ToFileTimeUtc().ToString();session=$p.SessionId}|ConvertTo-Json -Compress`, { pid: process.pid }));
  const key = randomBytes(32);
  const plan = { id, ownerPid: process.pid, birth: identity.birth, sid: identity.sid, session: identity.session,
    expires: new Date(expires).toISOString(), key: key.toString('hex'),
    sourceSha256: createHash('sha256').update(fs.readFileSync(executable)).digest('hex') };
  sourceDirectory = path.join(path.dirname(executable), 'admission-' + id);
  sourceFile = path.join(sourceDirectory, 'plan.json');
  native(`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;
if(Test-Path -LiteralPath $r.directory){throw 'New admission directory required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$acl=[Security.AccessControl.DirectorySecurity]::new();$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false);
foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
[IO.Directory]::CreateDirectory($r.directory,$acl)|Out-Null;[IO.File]::WriteAllText((Join-Path $r.directory 'plan.json'),$r.content,[Text.UTF8Encoding]::new($false))`,
    { directory: sourceDirectory, content: JSON.stringify(plan) });
  admitWindowsSystemPromptBroker({ id, key, expires }); key.fill(0);
  const hash = createHash('sha256').update(fs.readFileSync(sourceFile)).digest('hex');
  // Values are passed through stdin JSON, not interpreted as PowerShell source.
  const bootstrap = `$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;
try{$info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$r.executable;$info.Arguments='--install "'+$r.plan+'" '+$r.sha256;$info.Verb='runas';$info.UseShellExecute=$true;$info.WindowStyle='Hidden';$p=[Diagnostics.Process]::Start($info);if(!$p){exit 198};$p.WaitForExit();exit $p.ExitCode}catch{$cause=$_.Exception;while($cause.InnerException){$cause=$cause.InnerException};@{stage='setup_launch_failure';error_type=$cause.GetType().FullName;error_id=$_.FullyQualifiedErrorId}|ConvertTo-Json -Compress;if($cause -is [ComponentModel.Win32Exception]){exit $cause.NativeErrorCode};exit 199}`;
  if (provisioned) {
    // The existing owner-bound elevated guest provisioning channel launches
    // --install directly. Never synthesize a click on the bootstrap's own UAC.
    write({ stage: 'provisioning_admission_pending', plan: sourceFile, sha256: hash,
      backendPid: process.pid, expires_in_seconds: 300 });
  } else {
    installer = spawn(shell, shellArgs(bootstrap), { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let launchOutput = '';
    installer.stdout!.on('data', bytes => {
      launchOutput += bytes;
      if (launchOutput.length > 4096) return;
      const end = launchOutput.indexOf('\n');
      if (end < 0) return;
      try {
        const value = JSON.parse(launchOutput.slice(0, end));
        if (value.stage === 'setup_launch_failure' && typeof value.error_type === 'string' &&
            /^[A-Za-z0-9_.]{1,200}$/.test(value.error_type) && typeof value.error_id === 'string' && value.error_id.length < 200) {
          write({ stage: value.stage, error_type: value.error_type, error_id: value.error_id });
        }
      } catch { /* Never forward raw launcher output or configuration. */ }
      launchOutput = '';
    });
    installer.stdin!.end(JSON.stringify({ executable, plan: sourceFile, sha256: hash }));
    installerDone = new Promise(resolve => installer!.once('close', code => {
      write({ stage: 'installer_exited', code, reason: code === 4551 ? 'application_control_blocked' : undefined });
      resolve(code);
    }));
    write({ stage: 'administrator_setup_pending', expires_in_seconds: 300,
      backendPid: process.pid, installerPid: installer.pid, admissionId: id });
  }
  // Keep the human approval window within the five-minute admission while
  // reserving at least one minute for native inspection/response and cleanup.
  const deadline = Math.min(Date.now() + 240000, expires - 60000);
  let ready = false;
  while (Date.now() < deadline && (!installer || installer.exitCode === null)) {
    try {
      const receipt = await requestWindowsSystemPromptBroker({ operation: 'inspect' });
      if (receipt && typeof receipt === 'object' && 'status' in receipt) {
        write({ stage: 'native_readiness', receipt });
        ready = true; break;
      }
    } catch { /* Read-only readiness can wait for initial administrator approval. */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  if (!ready) throw new Error('Administrator-admitted broker did not become ready.');
  fs.unlinkSync(sourceFile); fs.rmdirSync(sourceDirectory); sourceFile = undefined; sourceDirectory = undefined;
  }
  write({ stage: 'ready', admissionId: id });
  async function* commands() {
    if (!commandDirectory) {
      const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
      try { for await (const line of input) yield line; } finally { input.close(); }
      return;
    }
    // Explicit local developer control, separate from agent authorization. The
    // original guest operator creates this private directory before launch.
    native(`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$i=Get-Item -LiteralPath $r.directory -Force;$a=Get-Acl -LiteralPath $r.directory;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;if(!$i.PSIsContainer -or ($i.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid -or !$a.AreAccessRulesProtected){throw 'Private operator directory required'};foreach($rule in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private operator directory required'}}`, { directory: commandDirectory });
    const file = path.join(commandDirectory, 'command.json');
    while (!closing && Date.now() < expires) {
      if (fs.existsSync(file)) {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) throw new Error('Bounded developer command required.');
        const line = fs.readFileSync(file, 'utf8'); fs.unlinkSync(file); yield line;
      } else await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  for await (const line of commands()) {
    if (line.length > 4096) { write({ error: 'Bounded development command required.' }); continue; }
    try {
      const command = JSON.parse(line);
      if (Object.keys(command).join(',') === 'action' && command.action === 'open_uac') {
        const launcher = spawn(shell, shellArgs(`try{$p=Start-Process -FilePath 'C:\\Windows\\System32\\whoami.exe' -ArgumentList '/?' -Verb RunAs -PassThru -Wait -WindowStyle Hidden;exit 0}catch{exit 1}`),
          { env, windowsHide: true, stdio: 'ignore' });
        launchers.add(launcher);
        launcher.once('close', code => { launchers.delete(launcher); write({ stage: 'uac_request_exited', pid: launcher.pid, code }); });
        write({ stage: 'uac_requested', pid: launcher.pid });
      } else if (Object.keys(command).join(',') === 'action' && command.action === 'close') {
        break;
      } else {
        const result = await service.execute(scope, command, async () => {
          if (closing || Date.now() >= expires) throw new Error('Original developer admission expired.');
        });
        write({ action: command.action, ...result });
      }
    } catch { write({ error: 'Invalid development command or unavailable operation.' }); }
  }
  await close();
}
process.once('SIGINT', () => { void close(); });
process.once('SIGTERM', () => { void close(); });
main().catch(async () => { write({ stage: 'development_session_failed' }); await close(); process.exitCode = 1; });
