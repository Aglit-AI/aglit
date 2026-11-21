'use strict';
// Shared by the CLI and native Desktop entry. Selecting this mode never adopts
// a physical Computer Use profile: it requires the original private VM owner.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const need = value => { if (!value) throw Error('Original enrolled mini computer required'); };
function paths() {
  need(process.platform === 'darwin' || process.platform === 'win32');
  const base = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support') : process.env.LOCALAPPDATA;
  need(typeof base === 'string' && path.isAbsolute(base));
  const parent = path.join(base, 'Aglit Customer Guest');
  return {parent, root: path.join(parent, 'cli-installation'), profile: path.join(parent, 'profile')};
}
function readContext() {
  const locations = paths(), file = path.join(locations.profile, 'native-local-owner.json');
  for (const directory of [locations.parent, locations.profile]) {
    const stat = fs.lstatSync(directory);
    need(stat.isDirectory() && !stat.isSymbolicLink() && fs.realpathSync(directory) === directory);
    if (process.platform === 'darwin') need(stat.uid === process.getuid() && !(stat.mode & 0o077));
  }
  const stamp = st => [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':');
  const before = fs.lstatSync(file);
  need(before.isFile() && !before.isSymbolicLink() && before.nlink === 1 && before.size > 0 && before.size <= 4096 && fs.realpathSync(file) === file);
  if (process.platform === 'darwin') need(before.uid === process.getuid() && !(before.mode & 0o077));
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let bytes;
  try {
    need(stamp(before) === stamp(fs.fstatSync(fd)));
    bytes = fs.readFileSync(fd);
    need(stamp(before) === stamp(fs.fstatSync(fd)) && stamp(before) === stamp(fs.lstatSync(file)));
  } finally { fs.closeSync(fd); }
  const owner = JSON.parse(bytes);
  need(uuid.test(owner.installationId) && uuid.test(owner.enrollmentRevision));
  if (process.platform === 'darwin') {
    need(Object.keys(owner).sort().join(',') === 'enrollmentRevision,guestUid,hostBinding,installationId,kind,vmId' &&
      owner.kind === 'customer-local-guest-owner-v1' && owner.guestUid === process.getuid() &&
      /^customer-mac:[a-f0-9]{64}$/.test(owner.hostBinding) && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(owner.vmId));
    const hardware = execFileSync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {encoding:'utf8',timeout:10000,maxBuffer:65536});
    need(/"model"\s*=\s*<"VirtualMac[0-9]+,[0-9]+">/.test(hardware));
  } else {
    need(Object.keys(owner).sort().join(',') === 'enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId' &&
      owner.kind === 'customer-windows-local-guest-owner-v1' && uuid.test(owner.guestHardwareId) &&
      owner.vmId === 'aglit-' + owner.guestHardwareId && /^S-1-5-21-(\d+-){3}\d+$/.test(owner.guestSid) &&
      typeof owner.hostBinding === 'string' && owner.hostBinding.length <= 256);
    const script = String.raw`
$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$c=Get-CimInstance Win32_ComputerSystem
if(!($c.Model -ceq 'VirtualBox' -or ($c.Model -ceq 'Virtual Machine' -and $c.Manufacturer -ceq 'Microsoft Corporation')) -or $sid -cne $r.owner.guestSid -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId){throw 'Original enrolled VM required'}
$paths=@($r.parent,$r.profile,$r.file)
if(Test-Path -LiteralPath $r.root){
 $paths+=$r.root;$receipt=Join-Path $r.root 'installation.json'
 if(Test-Path -LiteralPath $receipt){$paths+=$receipt}
}
foreach($p in $paths){
 $i=Get-Item -LiteralPath $p -Force;$a=Get-Acl -LiteralPath $p
 if(($i.Attributes -band [IO.FileAttributes]::ReparsePoint)-or ($i.PSIsContainer -and !$a.AreAccessRulesProtected) -or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Private native owner required'}
 foreach($rule in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
  if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private native owner required'}
 }
}
[Console]::Write('verified')`;
    const output = execFileSync(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoLogo','-NoProfile','-NonInteractive','-Command',script],
      {input:JSON.stringify({...locations,file,owner}),encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:4096});
    need(output === 'verified');
  }
  need(stamp(before) === stamp(fs.lstatSync(file)));
  return Object.freeze({...locations, owner: Object.freeze(owner), ownerSha256: crypto.createHash('sha256').update(bytes).digest('hex')});
}
function current() {
  if (process.env.AGLIT_CLI_MINI_COMPUTER === undefined) return null;
  need(process.env.AGLIT_CLI_MINI_COMPUTER === '1');
  return readContext();
}
function runtimeContext(executable) {
  const context = readContext(), file = path.join(context.root,'installation.json');
  const directory = fs.lstatSync(context.root), stat = fs.lstatSync(file);
  need(directory.isDirectory() && !directory.isSymbolicLink() && fs.realpathSync(context.root) === context.root &&
    stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.size > 0 && stat.size <= 65536 && fs.realpathSync(file) === file);
  if (process.platform === 'darwin') need(directory.uid === process.getuid() && !(directory.mode & 0o077) && stat.uid === process.getuid() && !(stat.mode & 0o077));
  const installation = JSON.parse(fs.readFileSync(file,'utf8'));
  need(installation.kind === 'aglit-computer-use-installation-v1' && installation.root === context.root && installation.profile === context.profile &&
    installation.miniComputerOwnerSha256 === context.ownerSha256 && typeof installation.executable === 'string' &&
    installation.miniComputerBootstrapVersion === 1 &&
    ['runtime','runtimes'].some(name=>installation.executable.startsWith(path.join(context.root,name)+path.sep)) &&
    fs.realpathSync(installation.executable) === fs.realpathSync(executable) && /^[a-f0-9]{64}$/.test(installation.sha256) &&
    /^[a-f0-9]{40}$/.test(installation.sourceCommit) && /^\d+\.\d+\.\d+$/.test(installation.version));
  return Object.freeze({...context,installation:Object.freeze(installation)});
}
// Returns whether this installation's own runtime is already running; any other
// Desktop process still owns the mini computer and blocks the handoff.
function assertNoLegacyRuntime(context) {
  const current = readContext();
  need(current.ownerSha256 === context.ownerSha256);
  const own = file => file.startsWith(current.root+path.sep);
  let executables;
  if (process.platform === 'darwin') {
    const rows = execFileSync('/bin/ps',['-axo','comm='],{encoding:'utf8',timeout:10000,maxBuffer:2*1024**2});
    executables = rows.split('\n').map(row=>row.trim()).filter(row=>path.basename(row) === 'Aglit AI');
  } else {
    const output = execFileSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop';[Console]::Write((@(Get-CimInstance Win32_Process -Filter \"Name='Aglit AI.exe'\")|ForEach-Object{[string]$_.ExecutablePath}) -join \"`n\")"],
      {encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:256*1024});
    executables = output.split('\n').map(row=>row.trim()).filter(Boolean);
  }
  if (executables.some(file=>!own(file)))
    throw Error('An existing Desktop still owns this mini computer; close it normally before the CLI handoff');
  return executables.length > 0;
}
module.exports = {paths, readContext, runtimeContext, current, assertNoLegacyRuntime};
