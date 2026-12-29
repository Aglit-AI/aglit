'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn, execFileSync, spawnSync } = require('node:child_process');
const { pipeline, finished } = require('node:stream/promises');
const { once } = require('node:events');
const { createRequire } = require('node:module');

const environments = require('./environment.cjs');
const environment = environments.current();
const development = process.env.AGLIT_DEV_COMPUTER_USE_ROOT ? require('../../desktop-app/shared/computer-use-development.cjs').readComputerUseDevelopment() : null;
const miniComputer = require('./mini-computer-installation.cjs').current();
if (environment.name !== 'production' && (miniComputer || development && environment.name !== 'dev'))
  throw Error('Scoped installations cannot adopt another source environment');
if (miniComputer && development) throw Error('Mini computer and source profiles must remain separate');
const base = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support') :
  process.platform === 'win32' ? process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming') : path.join(os.homedir(), '.config');
const root = miniComputer?.root || development?.root || environments.installationRoot(base, environment.name);
const profile = miniComputer?.profile || development?.profile || path.join(root, environment.profileName);
const receiptPath = path.join(root, 'installation.json');
const same = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
// Bundled release platform names: 'mac', 'win' or 'linux' (any published Linux CPU).
function nativePlatform() {
  return process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : process.platform === 'linux' ? 'linux' : null;
}
function runtimePlatformKey(platform) {
  return platform === 'mac' ? 'darwin-' + process.arch : platform === 'win' ? 'win32-x64' : 'linux-' + process.arch;
}
// The Linux runtime's executable carries the product name, as on macOS; Desktop
// startup (electron/computer-use-environment.ts) checks it for scoped installs.
// packages/desktop-app/scripts/linux/linux-runtime.cjs uses the same name.
function linuxExecutableName() {
  return environment.productName;
}
function canonical(file) {
  if (!path.isAbsolute(file) || !same(fs.realpathSync(file), file) || fs.lstatSync(file).isSymbolicLink()) throw Error('Canonical installation path required');
}
function run(program, args, options = {}) {
  return execFileSync(program, args, { windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024, encoding: 'utf8', ...options });
}
const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
function privateRoot(create = false) {
  privateDirectory(root, {create});
  if (miniComputer && require('./mini-computer-installation.cjs').readContext().ownerSha256 !== miniComputer.ownerSha256)
    throw Error('Mini computer enrollment changed');
}
function privateDirectory(directory, {create = false, protectInherited = false} = {}) {
  canonical(directory);
  if (process.platform !== 'win32') {
    const stat = fs.statSync(directory);
    if (stat.uid !== process.getuid() || stat.mode & 0o077) throw Error('Private installation owner required');
    return;
  }
  const script = String.raw`
$ErrorActionPreference='Stop'
$target=$env:AGLIT_PRIVATE_ROOT;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
if($env:AGLIT_CREATE_PRIVATE_ROOT -eq '1'){
 $acl=[Security.AccessControl.DirectorySecurity]::new();$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
 foreach($identity in @($sid,$system)){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($identity,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
 Set-Acl -LiteralPath $target -AclObject $acl
}
$acl=Get-Acl -LiteralPath $target
if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value){throw 'Private installation owner required'}
$rules=$acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
foreach($rule in $rules){
 if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,$system.Value)){throw 'Private installation ACL required'}
}
if($env:AGLIT_PROTECT_INHERITED_ACL -eq '1' -and !$acl.AreAccessRulesProtected){
 # Only protect the existing CLI-created ACL. Keep both principals and their flags.
 $fullControl=@($rules | Where-Object { $_.FileSystemRights -eq 'FullControl' -and $_.PropagationFlags -eq 'None' } | ForEach-Object { $_.IdentityReference.Value })
 if($sid.Value -notin $fullControl -or $system.Value -notin $fullControl -or $fullControl.Count -ne $rules.Count){throw 'Private installation ACL required'}
 $acl.SetAccessRuleProtection($true,$true)
 Set-Acl -LiteralPath $target -AclObject $acl
 $acl=Get-Acl -LiteralPath $target
}
if(!$acl.AreAccessRulesProtected){throw 'Protected installation ACL required'}
`;
  run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], {
    env: { ...process.env, PSModulePath: path.join(path.dirname(powershell), 'Modules'), AGLIT_PRIVATE_ROOT: directory,
      AGLIT_CREATE_PRIVATE_ROOT: create ? '1' : '0', AGLIT_PROTECT_INHERITED_ACL: protectInherited ? '1' : '0' },
  });
}
function protectWindowsSourceStartupRecord(file) {
  const startupName = /^cli-startup\.json(?:\.[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})?$/;
  if (process.platform !== 'win32' || !development || !same(path.dirname(file), root) || !startupName.test(path.basename(file)))
    throw Error('Original Windows source startup record required');
  canonical(file);
  const record = fs.lstatSync(file);
  if (!record.isFile() || record.nlink !== 1) throw Error('Original Windows source startup file required');

  const script = String.raw`
$ErrorActionPreference='Stop'
$file=$env:AGLIT_PRIVATE_STARTUP_FILE
$sidType=[Security.Principal.SecurityIdentifier]
$owner=[Security.Principal.WindowsIdentity]::GetCurrent().User
$approved=@($owner.Value,'S-1-5-18')
function Assert-StartupRules($acl){
  $rules=@($acl.GetAccessRules($true,$true,$sidType))
  $allowed=@($rules | Where-Object {
    $_.AccessControlType -eq 'Allow' -and $_.FileSystemRights -eq 'FullControl' -and $_.IdentityReference.Value -in $approved
  })
  if($rules.Count -ne 2 -or $allowed.Count -ne 2 -or @($allowed.IdentityReference.Value | Sort-Object -Unique).Count -ne 2){
    throw 'Private startup ACL required'
  }
}
$acl=Get-Acl -LiteralPath $file
Assert-StartupRules $acl
$originalOwner=$acl.GetOwner($sidType).Value
if($originalOwner -notin @($owner.Value,'S-1-5-32-544')){throw 'Private startup owner required'}
if(!$acl.AreAccessRulesProtected -or $originalOwner -ne $owner.Value){
  $acl.SetAccessRuleProtection($true,$true)
  $acl.SetOwner($owner)
  Set-Acl -LiteralPath $file -AclObject $acl
  $acl=Get-Acl -LiteralPath $file
  Assert-StartupRules $acl
}
if(!$acl.AreAccessRulesProtected -or $acl.GetOwner($sidType).Value -ne $owner.Value){throw 'Protected startup custody required'}
`;
  run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], {
    env: { ...process.env, PSModulePath: path.join(path.dirname(powershell), 'Modules'), AGLIT_PRIVATE_STARTUP_FILE: file },
  });
}
// Windows OpenSSH sessions and "Run as administrator" terminals hold an elevated
// token whose default owner is BUILTIN\Administrators, so every file they create
// under this per-user root is owned by Administrators. Desktop's native custody
// then refuses to start ("Native Windows build custody unavailable
// (native-private-child-file)"); on 2026-12-07 that kept Eglit's Production
// runtime down. An elevated install or update hands ownership back to the token
// user (the same account, unelevated) before it returns.
let elevatedWindows;
function isElevatedWindows() {
  if (process.platform !== 'win32') return false;
  return elevatedWindows ??= run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
    '[Console]::Write([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))']).trim() === 'True';
}
function restoreWindowsUserOwnership() {
  if (process.platform !== 'win32' || !fs.existsSync(root) || !isElevatedWindows()) return false;
  run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
    '$ErrorActionPreference="Stop";$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;' +
    '& icacls.exe $env:AGLIT_PRIVATE_ROOT /setowner ("*"+$sid) /T /C /Q | Out-Null;if($LASTEXITCODE){throw "icacls exited $LASTEXITCODE"}'],
  { env: { ...process.env, PSModulePath: path.join(path.dirname(powershell), 'Modules'), AGLIT_PRIVATE_ROOT: root }, timeout: 15 * 60000 });
  return true;
}
// Smaller writes (for example `aglit status` refreshing last-runtime-status.json
// from an SSH session) are handed back once, when the process exits.
const ownedOnExit = new Set();
function restoreWindowsOwnershipOnExit(file) {
  if (process.platform !== 'win32') return;
  if (!ownedOnExit.size) process.once('exit', () => {
    try {
      if (!isElevatedWindows()) return;
      run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
        '$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;foreach($f in ($env:AGLIT_OWNED_FILES -split "`n")){if($f -and (Test-Path -LiteralPath $f)){& icacls.exe $f /setowner ("*"+$sid) /C /Q | Out-Null}}'],
      { env: { ...process.env, PSModulePath: path.join(path.dirname(powershell), 'Modules'), AGLIT_OWNED_FILES: [...ownedOnExit].join('\n') }, timeout: 60000 });
    } catch (error) { process.stderr.write('Aglit could not restore file ownership: ' + (error?.message || error) + '\n'); }
  });
  ownedOnExit.add(file);
}
function readInstallation(allowPartialCleanup = false) {
  privateRoot();
  canonical(receiptPath);
  if (fs.statSync(receiptPath).size > 65536) throw Error('Installation receipt too large');
  const value = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  if ((value.environment || (development && environment.name === 'dev' ? 'dev' : 'production')) !== environment.name) throw Error('Installation environment differs');
  if (value.miniComputerOwnerSha256 !== miniComputer?.ownerSha256) throw Error('Installation enrollment differs');
  if (value.kind !== (development ? 'aglit-computer-use-development-v1' : 'aglit-computer-use-installation-v1') || value.root !== root ||
      value.profile !== profile || typeof value.executable !== 'string' ||
      (!development && !value.executable.startsWith(root + path.sep)) || !/^[a-f0-9]{64}$/.test(value.sha256)) throw Error('Installation receipt differs');
  if (!allowPartialCleanup) { canonical(value.executable); canonical(value.profile); }
  return value;
}
function verifyPublisher(executable, release = {}, {allowLegacyInstalled = false} = {}) {
  if (process.platform === 'darwin') {
    // Only the original installed receipt may retain the previous publisher.
    // New archives always pass the new publisher check before activation.
    let publisher = 'certificate leaf[subject.OU] = "JXF6MR68Q8"';
    if (allowLegacyInstalled) {
      const installed = readInstallation();
      if (installed.executable !== executable || installed.version !== release.version || installed.sourceCommit !== release.sourceCommit || installed.sha256 !== release.sha256)
        throw Error('Legacy publisher requires the original installed runtime');
      publisher = '(' + publisher + ' or certificate leaf[subject.OU] = "8DVJD3J343")';
    }
    const bundle = path.resolve(executable, '../../..');
    // A first check reads the whole app. On a busy or slow Mac it can pass 60 seconds,
    // which stopped a new user's setup before Desktop was launched.
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--test-requirement', '=anchor apple generic and identifier "' + environment.appId + '" and ' + publisher, bundle], { timeout: 180000 });
    // Company signature verification is local; Desktop releases do not require notarization.
  } else if (process.platform === 'linux') {
    // Linux has no OS publisher check. Integrity comes from the verified npm or
    // local build archive; verifyRuntime pins the extracted tree by hash.
    if (!/^[a-f0-9]{64}$/.test(release.treeSha256 || '')) throw Error('Linux runtime tree hash required');
  } else {
    const unsigned = release.windowsSigningPolicy === 'unsigned-user-accepted';
    // Authenticode subjects quote values with commas: CN="Aglit AI, Inc." (Artifact Signing).
    const script = unsigned ? String.raw`$ErrorActionPreference='Stop'
$s=Get-AuthenticodeSignature -LiteralPath $env:AGLIT_VERIFY_EXECUTABLE
if ($s.Status -ne 'NotSigned') { throw 'Explicit unsigned Windows release required' }
` : String.raw`
$ErrorActionPreference='Stop'
# Temporary Azure Public Trust profile used during the Desktop publisher transition.
function Test-TemporaryArtifactPublisher($signature) {
  $leaf = $signature.SignerCertificate
  if (!$leaf -or !$signature.TimeStamperCertificate) { return $false }
  $extension = $leaf.Extensions['2.5.29.37']
  if (!$extension) { return $false }
  $usage = [System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($extension, $extension.Critical)
  $ekus = @($usage.EnhancedKeyUsages | ForEach-Object { $_.Value })
  if ($ekus -notcontains '1.3.6.1.4.1.311.97.1.0' -or
      $ekus -notcontains '1.3.6.1.4.1.311.97.671679781.663151708.525747025.49833456') { return $false }
  $chain = [System.Security.Cryptography.X509Certificates.X509Chain]::new()
  try {
    # Authenticode already validated the timestamp and signature. Use the leaf's
    # issuance time for this separate check of the issuing hierarchy.
    $chain.ChainPolicy.VerificationTime = $leaf.NotBefore.AddSeconds(1)
    $chain.ChainPolicy.RevocationMode = 'NoCheck'
    if (!$chain.Build($leaf)) { return $false }
    $root = $chain.ChainElements[$chain.ChainElements.Count - 1].Certificate
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
      return [BitConverter]::ToString($sha256.ComputeHash($root.RawData)).Replace('-', '') -ceq '5367F20C7ADE0E2BCA790915056D086B720C33C1FA2A2661ACF787E3292E1270'
    } finally { $sha256.Dispose() }
  } finally { $chain.Dispose() }
}
$s=Get-AuthenticodeSignature -LiteralPath $env:AGLIT_VERIFY_EXECUTABLE
if ($s.Status -ne 'Valid' -or !$s.SignerCertificate -or
    ($s.SignerCertificate.Subject -notmatch '(?:^|,\s*)CN="?Aglit AI(?:[,"]|$)' -and
     !(Test-TemporaryArtifactPublisher $s))) { throw 'Aglit publisher signature required' }
`;
    run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], { timeout: 120000, env: { ...process.env, PSModulePath: path.join(path.dirname(powershell), 'Modules'), AGLIT_VERIFY_EXECUTABLE: executable } });
  }
}
function embeddedRelease(platform, packageDirectory = path.resolve(__dirname, '..'), runtimeDirectory) {
  const packageName = '@aglit-ai/desktop-runtime-' + runtimePlatformKey(platform);
  let directory = path.join(runtimeDirectory || packageDirectory, 'runtime');
  if (!fs.existsSync(path.join(directory, 'desktop-runtime.json'))) {
    try { directory = path.join(path.dirname(createRequire(path.join(packageDirectory, 'package.json')).resolve(packageName + '/package.json')), 'runtime'); }
    catch (error) { if (error.code === 'MODULE_NOT_FOUND') return null; throw error; }
  }
  const metadata = path.join(directory, 'desktop-runtime.json');
  canonical(metadata);
  const stat = fs.statSync(metadata);
  if (!stat.isFile() || stat.size > 65536) throw Error('Invalid bundled Desktop metadata');
  const value = JSON.parse(fs.readFileSync(metadata, 'utf8'));
  const unsigned = value?.kind === 'aglit-cli-desktop-runtime-v4';
  const aliased = unsigned || value?.kind === 'aglit-cli-desktop-runtime-v3';
  const chunked = aliased || value?.kind === 'aglit-cli-desktop-runtime-v2';
  const keys = unsigned ? 'archive,chunks,kind,platform,sourceCommit,version,windowsSigningPolicy' : chunked ? 'archive,chunks,kind,platform,sourceCommit,version' : 'archive,kind,platform,sourceCommit,version';
  if (!value || Object.keys(value).filter(key => key !== 'aglitDesktopEnvironment').sort().join(',') !== keys ||
      !['aglit-cli-desktop-runtime-v1', 'aglit-cli-desktop-runtime-v2', 'aglit-cli-desktop-runtime-v3', 'aglit-cli-desktop-runtime-v4'].includes(value.kind) || value.platform !== platform ||
      !/^\d+\.\d+\.\d+$/.test(value.version) || !/^[a-f0-9]{40}$/.test(value.sourceCommit))
    throw Error('Bundled Desktop identity differs');
  environments.assertDescriptor(value.aglitDesktopEnvironment);
  if (unsigned && (platform !== 'win' || value.windowsSigningPolicy !== 'unsigned-user-accepted')) throw Error('Explicit Windows release policy required');
  const validAsset = asset => asset && Number.isSafeInteger(asset.size) && asset.size > 0 && asset.size <= 2 * 1024 ** 3 &&
    /^[a-f0-9]{64}$/.test(asset.sha256) && /^[A-Za-z0-9+/]{86}==$/.test(asset.sha512);
  const asset = value.archive;
  if (!validAsset(asset) || Object.keys(asset).sort().join(',') !== 'name,sha256,sha512,size' || asset.name !== 'desktop.zip')
    throw Error('Invalid bundled Desktop archive');
  const chunks = [];
  const normalDescriptorVersion = value.version + '-runtime.' + runtimePlatformKey(platform) + (environment.identity ? '.environment-' + environment.name : '');
  const stagedDescriptorVersion = normalDescriptorVersion + '.staging.' + value.sourceCommit.slice(0,12);
  const selectedDescriptorVersion = value.chunks?.[0]?.version === stagedDescriptorVersion + '.part-00' ? stagedDescriptorVersion : normalDescriptorVersion;
  if (aliased) {
    const descriptor = JSON.parse(fs.readFileSync(path.join(path.dirname(directory), 'package.json'), 'utf8'));
    const descriptorVersion = selectedDescriptorVersion;
    if (descriptor.name !== '@aglit-ai/cli' || descriptor.version !== descriptorVersion || !descriptor.dependencies ||
        Object.keys(descriptor.dependencies).length !== value.chunks?.length) throw Error('Desktop descriptor package differs');
    for (const part of value.chunks || []) if (descriptor.dependencies[part.installName] !== 'npm:@aglit-ai/cli@' + part.version)
      throw Error('Desktop part dependency alias differs');
  }
  if (chunked) {
    if (!Array.isArray(value.chunks) || !value.chunks.length || value.chunks.length > 64) throw Error('Invalid Desktop parts');
    const resolver = createRequire(path.join(path.dirname(directory), 'package.json'));
    for (let index = 0; index < value.chunks.length; index++) {
      const part = value.chunks[index];
      const name = packageName + '-part-' + String(index).padStart(2, '0');
      const internalVersion = selectedDescriptorVersion + '.part-' + String(index).padStart(2, '0');
      const expectedFields = aliased ? 'file,installName,package,sha256,sha512,size,version' : 'file,package,sha256,sha512,size,version';
      if (!validAsset(part) || Object.keys(part).sort().join(',') !== expectedFields ||
          part.package !== (aliased ? '@aglit-ai/cli' : name) || part.version !== (aliased ? internalVersion : value.version) ||
          aliased && part.installName !== name || part.file !== 'runtime/part.bin' || part.size > 64 * 1024 ** 2)
        throw Error('Invalid Desktop part identity');
      const manifest = resolver.resolve((aliased ? part.installName : part.package) + '/package.json'); canonical(manifest);
      const identity = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      if (identity.name !== part.package || identity.version !== part.version) throw Error('Desktop part package differs');
      const archive = path.join(path.dirname(manifest), part.file); canonical(archive);
      if (!fs.statSync(archive).isFile() || fs.statSync(archive).size !== part.size) throw Error('Desktop part size differs');
      chunks.push({ ...part, archive });
    }
    if (chunks.reduce((sum, part) => sum + part.size, 0) !== asset.size) throw Error('Desktop parts do not cover archive');
  } else {
    const archive = path.join(directory, asset.name); canonical(archive);
    if (!fs.statSync(archive).isFile() || fs.statSync(archive).size !== asset.size) throw Error('Bundled Desktop archive size differs');
    chunks.push({ ...asset, archive });
  }
  return { release: value, asset, chunks };
}
async function copyArchive(bundle, archive) {
  const output = fs.createWriteStream(archive, { flags: 'wx', mode: 0o600 });
  const completion = finished(output);
  completion.catch(() => {}); // Observe write failures while input is still being verified.
  const sha256 = crypto.createHash('sha256'), sha512 = crypto.createHash('sha512');
  let received = 0;
  try {
    for (const part of bundle.chunks) {
      const before = fs.statSync(part.archive);
      const part256 = crypto.createHash('sha256'), part512 = crypto.createHash('sha512'); let size = 0;
      for await (const chunk of fs.createReadStream(part.archive)) {
        size += chunk.length; received += chunk.length;
        if (size > part.size || received > bundle.asset.size) throw Error('Desktop archive exceeds declared size');
        part256.update(chunk); part512.update(chunk); sha256.update(chunk); sha512.update(chunk);
        if (!output.write(chunk)) await once(output, 'drain');
      }
      const after = fs.statSync(part.archive);
      if (size !== part.size || part256.digest('hex') !== part.sha256 || part512.digest('base64') !== part.sha512 ||
          ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].some(key => before[key] !== after[key])) throw Error('Desktop part checksum differs; archive was not executed');
    }
    output.end(); await completion;
    if (received !== bundle.asset.size || sha256.digest('hex') !== bundle.asset.sha256 || sha512.digest('base64') !== bundle.asset.sha512)
      throw Error('Desktop archive checksum differs; archive was not executed');
  } catch (error) { output.destroy(); await completion.catch(() => {}); throw error; }
}
async function stageRuntime(bundle, runtime, acceptUnsignedWindows = false, releaseDownload) {
  const unsigned = bundle.release.windowsSigningPolicy === 'unsigned-user-accepted';
  if (unsigned && (process.platform !== 'win32' || acceptUnsignedWindows !== true)) throw Error('This verified Windows release is unsigned. Run aglit install --accept-unsigned-windows to accept company-published unsigned Windows releases.');
  const archive = path.join(path.dirname(runtime), 'runtime.zip');
  await copyArchive(bundle, archive);
  if (releaseDownload) await releaseDownload();
  fs.mkdirSync(runtime, { mode: 0o700 });
  await require('./extract.cjs').extract(archive, runtime);
  const executable = process.platform === 'darwin' ? path.join(runtime, environment.productName+'.app/Contents/MacOS/'+environment.productName) :
    process.platform === 'linux' ? path.join(runtime, linuxExecutableName()) : path.join(runtime, environment.productName+'.exe');
  const policy = process.platform === 'win32' ? {windowsSigningPolicy: unsigned ? 'unsigned-user-accepted' : 'signed', treeSha256: unsigned ? runtimeTreeHash(runtime) : null} :
    process.platform === 'linux' ? {treeSha256: runtimeTreeHash(runtime)} : {};
  verifyRuntime(executable, {...bundle.release, ...policy});
  if (process.platform === 'win32') {
    const executableHash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(executable)) executableHash.update(chunk);
    policy.executableSha256 = executableHash.digest('hex');
  }
  fs.unlinkSync(archive);
  return { executable, version: bundle.release.version, sourceCommit: bundle.release.sourceCommit, sha256: bundle.asset.sha256, ...policy };
}
// Unsigned acceptance applies to the complete verified archive, including JavaScript.
// Refuse added files, links or changed bytes before every launch and activation.
function runtimeTreeHash(directory) {
  canonical(directory);
  const digest = crypto.createHash('sha256'), buffer = Buffer.alloc(1024 * 1024);
  let count = 0, total = 0;
  function walk(relative) {
    const parent = path.join(directory, relative);
    for (const name of fs.readdirSync(parent).sort()) {
      if (++count > 200000 || /[\x00-\x1f\\]/.test(name)) throw Error('Invalid Windows runtime tree');
      const child = path.join(parent, name), stat = fs.lstatSync(child, {bigint: true});
      if (stat.isSymbolicLink()) throw Error('Windows runtime links are not admitted');
      const entry = relative ? relative + '/' + name : name;
      if (stat.isDirectory()) { digest.update('directory\0' + entry + '\0'); walk(entry); continue; }
      if (!stat.isFile() || stat.nlink !== 1n || stat.size > 8n * 1024n ** 3n) throw Error('Invalid Windows runtime file');
      total += Number(stat.size); if (total > 16 * 1024 ** 3) throw Error('Windows runtime exceeds limit');
      const fd = fs.openSync(child, 'r'), fileHash = crypto.createHash('sha256');
      const stamp = value => ['dev','ino','size','nlink','mtimeNs','ctimeNs'].map(key => String(value[key])).join(':');
      try {
        if (stamp(stat) !== stamp(fs.fstatSync(fd, {bigint: true}))) throw Error('Windows runtime changed');
        let read; while ((read = fs.readSync(fd, buffer, 0, buffer.length, null))) fileHash.update(buffer.subarray(0, read));
        if (stamp(stat) !== stamp(fs.fstatSync(fd, {bigint: true})) || stamp(stat) !== stamp(fs.lstatSync(child, {bigint: true}))) throw Error('Windows runtime changed');
      } finally { fs.closeSync(fd); }
      digest.update('file\0' + entry + '\0' + stat.size + '\0' + fileHash.digest('hex') + '\0');
    }
  }
  walk(''); return digest.digest('hex');
}
function verifyRuntime(executable, release, options) {
  canonical(executable);
  if (release.windowsSigningPolicy !== undefined) {
    if (process.platform !== 'win32' || !['signed', 'unsigned-user-accepted'].includes(release.windowsSigningPolicy)) throw Error('Invalid Windows runtime signing policy');
    if (release.windowsSigningPolicy === 'unsigned-user-accepted' && (!/^[a-f0-9]{64}$/.test(release.treeSha256 || '') || runtimeTreeHash(path.dirname(executable)) !== release.treeSha256)) throw Error('Accepted Windows runtime contents differ');
  }
  if (process.platform === 'linux' && (!/^[a-f0-9]{64}$/.test(release.treeSha256 || '') || runtimeTreeHash(path.dirname(executable)) !== release.treeSha256))
    throw Error('Installed Linux runtime contents differ; it was not launched');
  verifyPublisher(executable, release, options);
  const resources = process.platform === 'darwin' ? path.resolve(path.dirname(executable), '../Resources') : path.join(path.dirname(executable), 'resources');
  environments.assertDescriptor(environments.packageMetadata(resources).aglitDesktopEnvironment);
  const buildInfoPath = path.join(resources, 'app.asar.unpacked/dist-electron/desktop-app/build-info.json'); canonical(buildInfoPath);
  if (fs.statSync(buildInfoPath).size > 16 * 1024 * 1024) throw Error('Build metadata too large');
  const info = JSON.parse(fs.readFileSync(buildInfoPath, 'utf8'));
  if (info.version !== release.version || info.gitCommit !== release.sourceCommit || info.dirty !== false || info.runtimeMinified !== true || info.computerUseControlVersion !== 1)
    throw Error('A published obfuscated desktop release with Computer Use CLI support is required; this archive was not launched');
  if (environment.name !== 'production' && info.computerUseEnvironmentVersion !== 1)
    throw Error('This scoped Desktop runtime lacks verified environment-aware CLI bootstrap; existing profiles were preserved');
  if (miniComputer && info.miniComputerBootstrapVersion !== 1)
    throw Error('This Desktop release does not support the mini computer CLI handoff; the existing guest was preserved');
  return {version: info.version, sourceCommit: info.gitCommit};
}

// Migration changes software ownership, never the enrolled device or account.
// Only the selected environment's original, stopped profile may move atomically.
async function existingProfileMigration(requested) {
  const productionMac = process.platform === 'darwin' && environment.name === 'production' && !miniComputer && !development;
  if (!requested && !productionMac) return null;
  if (requested && (!environment.identity || miniComputer || development)) throw Error('Profile migration requires an explicit dev or staging installation');
  const base = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support') :
    process.platform === 'win32' ? process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming') : path.join(os.homedir(), '.config');
  // Production's CLI profile is named "profile", but the original app
  // stored its device settings, SQLite database and RSA key together here.
  const source = path.join(base, productionMac ? 'Aglit AI' : environment.profileName);
  if (productionMac && !fs.lstatSync(source, {throwIfNoEntry:false})) return null;
  canonical(source);
  const before = fs.lstatSync(source);
  let checkKey = () => {};
  if (productionMac) {
    const key = path.join(source, 'app-rsa-key.pem');
    const stat = fs.lstatSync(key, {throwIfNoEntry:false});
    if (!stat) return null;
    canonical(key);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() ||
        stat.mode & 0o077 || stat.size > 65536)
      throw Error('Original private Production key required');
    const keyBytes = fs.readFileSync(key);
    const identity = crypto.createPrivateKey(keyBytes);
    checkKey = () => {
      canonical(key);
      const current = fs.lstatSync(key);
      if (current.dev !== stat.dev || current.ino !== stat.ino || current.ctimeMs !== stat.ctimeMs ||
          !fs.readFileSync(key).equals(keyBytes)) throw Error('Production device key changed during installation');
    };
    if (identity.asymmetricKeyType !== 'rsa' || (identity.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
      throw Error('Original Production RSA identity required');
    if (!fs.existsSync(path.join(source, 'system-settings.json')) && !fs.existsSync(path.join(source, 'storage-v2.sqlite')))
      throw Error('Original Production device settings required');
  }
  if (!before.isDirectory() || process.platform !== 'win32' && (before.uid !== process.getuid() || before.mode & 0o077))
    throw Error('Original private environment profile required');
  if (process.platform === 'win32') {
    const script = '$ErrorActionPreference="Stop";$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$a=(Get-Item -LiteralPath $env:AGLIT_MIGRATION_PROFILE).GetAccessControl([Security.AccessControl.AccessControlSections]"Access,Owner");if($a.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid){throw "Original profile owner differs"};foreach($r in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($r.AccessControlType -eq "Allow" -and $r.IdentityReference.Value -notin @($sid,"S-1-5-18","S-1-5-32-544")){throw "Original private profile required"}}';
    run(powershell, ['-NoLogo','-NoProfile','-NonInteractive','-Command',script], {env:{...process.env, PSModulePath:path.join(path.dirname(powershell),'Modules'),AGLIT_MIGRATION_PROFILE:source}});
  }
  if (fs.existsSync(profile)) throw Error('The CLI profile already exists; both original profiles were preserved');
  const assertStopped = async () => {
    const names = productionMac ? ['Aglit AI', 'Aglit Computer Use', 'Aglit'] : [environment.productName, 'Aglit (' + (environment.name === 'dev' ? 'Dev' : 'Staging') + ')'];
    if (process.platform === 'darwin') {
      const commands = run('/bin/ps', ['-axo', 'command=']).split('\n');
      if (commands.some(command => names.some(name => command.includes('/' + name + '.app/Contents/MacOS/' + name))))
        throw Error('Quit the original environment app normally before migration; active work was preserved');
    } else if (process.platform === 'win32') {
      const script = '$ErrorActionPreference="Stop";$names=ConvertFrom-Json $env:AGLIT_MIGRATION_NAMES;$rows=@(Get-CimInstance Win32_Process|Where-Object{$_.Name -in $names});if($rows.Count){exit 3}';
      try { run(powershell, ['-NoLogo','-NoProfile','-NonInteractive','-Command',script], {env:{...process.env, AGLIT_MIGRATION_NAMES:JSON.stringify(names.map(name=>name+'.exe'))}}); }
      catch { throw Error('Quit the original environment app normally before migration; active work was preserved'); }
    }
    const config = path.join(source, 'ipc/sdk-ipc.json');
    if (fs.existsSync(config)) {
      canonical(config); const stat = fs.lstatSync(config);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536) throw Error('Original profile IPC custody differs');
      const value = JSON.parse(fs.readFileSync(config,'utf8'));
      if (typeof value.endpoint !== 'string' || !value.endpoint) throw Error('Original profile IPC identity differs');
      const active = await new Promise((resolve, reject) => {
        const socket = require('node:net').createConnection(value.endpoint); let settled = false;
        const finish = result => { if(settled)return;settled=true;socket.destroy();resolve(result); };
        socket.once('connect',()=>finish(true));socket.once('error',error=>{if(['ENOENT','ECONNREFUSED'].includes(error.code))finish(false);else {settled=true;socket.destroy();reject(Error('Original profile shutdown could not be confirmed'));}});
        socket.setTimeout(2000,()=>{if(!settled){settled=true;socket.destroy();reject(Error('Original profile shutdown could not be confirmed'));}});
      });
      if (active) throw Error('Original environment connection is still active; profile was preserved');
    }
  };
  await assertStopped();
  const origin = environment.identity?.appOrigin || 'https://console.aglit.ai';
  const enrollmentFile = path.join(base, 'Aglit Computer Use', 'native-devices', crypto.createHash('sha256').update(origin).digest('hex') + '.json');
  const readEnrollment = () => {
    let stat;
    try { stat = fs.lstatSync(enrollmentFile); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    canonical(enrollmentFile);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16384 ||
        process.platform !== 'win32' && (stat.uid !== process.getuid() || stat.mode & 0o077))
      throw Error('Original private native enrollment required');
    return fs.readFileSync(enrollmentFile, 'utf8');
  };
  const enrollment = readEnrollment();
  let relocatedEnrollment = null, enrollmentMoved = false;
  if (enrollment !== null) {
    const record = JSON.parse(enrollment);
    if (Object.keys(record).sort().join(',') !== 'deviceId,kind,origin,profile' ||
        record.kind !== 'aglit-native-computer-v1' || record.origin !== origin || record.profile !== source ||
        typeof record.deviceId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(record.deviceId))
      throw Error('Original native enrollment does not match the environment profile');
    relocatedEnrollment = JSON.stringify({...record, profile});
  }
  const replaceEnrollment = (expected, replacement) => {
    const temp = enrollmentFile + '.' + crypto.randomUUID();
    try {
      fs.writeFileSync(temp, replacement, {flag: 'wx', mode: 0o600});
      if (readEnrollment() !== expected) throw Error('Native enrollment changed during profile migration');
      fs.renameSync(temp, enrollmentFile);
    } finally { fs.rmSync(temp, {force: true}); }
  };
  const settings = path.join(source,'system-settings.json');
  const settingsHash = () => {if(!fs.existsSync(settings))return null;canonical(settings);const stat=fs.lstatSync(settings);if(!stat.isFile()||stat.nlink!==1||stat.size>8*1024**2)throw Error('Original settings custody differs');return crypto.createHash('sha256').update(fs.readFileSync(settings)).digest('hex');};
  const digest = settingsHash(); let moved = false;
  const unchanged = () => {canonical(source);const stat=fs.lstatSync(source);if(stat.dev!==before.dev||stat.ino!==before.ino||settingsHash()!==digest)throw Error('Original environment profile changed; migration stopped');};
  return {source, settingsSha256:digest,
    async commit() {
      unchanged(); await assertStopped(); unchanged(); checkKey();
      if (fs.existsSync(profile) || readEnrollment() !== enrollment) throw Error('Profile or native enrollment changed during migration');
      fs.renameSync(source, profile); moved = true;
      const stat = fs.lstatSync(profile);
      if (stat.dev !== before.dev || stat.ino !== before.ino) throw Error('Atomic profile migration custody differs');
      if (relocatedEnrollment !== null) {
        replaceEnrollment(enrollment, relocatedEnrollment);
        enrollmentMoved = true;
      }
    },
    rollback() {
      if (moved && !fs.existsSync(source) && fs.existsSync(profile)) {
        if (enrollmentMoved) replaceEnrollment(relocatedEnrollment, enrollment);
        fs.renameSync(profile, source); moved = false; enrollmentMoved = false;
      }
    },
  };
}

async function install(channel, acceptUnsignedWindows = false, confirmUnsignedWindows, migrateExistingProfile = false, buildReceipt) {
  if (typeof migrateExistingProfile !== 'boolean') throw Error('Explicit profile migration decision required');
  if (buildReceipt !== undefined && (typeof buildReceipt !== 'string' || !path.isAbsolute(buildReceipt) || channel !== undefined || miniComputer || development))
    throw Error('Local build installation requires an original receipt without a channel or another runtime owner');
  if (confirmUnsignedWindows !== undefined && typeof confirmUnsignedWindows !== 'function') throw Error('Invalid Windows release confirmation');
  if (typeof acceptUnsignedWindows !== 'boolean' || acceptUnsignedWindows && process.platform !== 'win32') throw Error('Explicit Windows acceptance requires Windows');
  if (channel !== undefined && !['latest', 'embedded', 'staging'].includes(channel)) throw Error('Invalid npm channel');
  if (fs.existsSync(path.join(root, 'uninstalling.json'))) throw Error('Finish aglit uninstall before reinstalling');
  if (!environments.runtimePlatforms.includes(process.platform + '-' + process.arch)) throw Error('Unsupported platform. Public releases are available for Apple silicon Macs and Windows x64 PCs.');
  const release=miniComputer?require('./updates.cjs').lock(path.join(miniComputer.parent,'cli-installing.lock')):null;
  if(miniComputer&&!release)throw Error('The original mini computer installation is still active; check its status before retrying');
  try {
  if (fs.existsSync(receiptPath)) return { installed: true, ...readInstallation() };
  const migration = await existingProfileMigration(migrateExistingProfile);
  if (miniComputer && fs.existsSync(root)) {
    privateRoot();
    const attempt = require('./updates.cjs').privateJson(path.join(root,'installation-attempt.json'));
    if (attempt.kind !== 'aglit-computer-use-attempt-v1' || attempt.root !== root || attempt.miniComputerOwnerSha256 !== miniComputer.ownerSha256)
      throw Error('Unknown mini computer installation attempt preserved');
    if (require('./mini-computer-installation.cjs').assertNoLegacyRuntime(miniComputer))
      throw Error('The incomplete mini computer runtime is still running; check its status before retrying');
    // Retain failed software bytes for diagnosis. The existing profile is a
    // separate sibling and is never moved, purged or registered again.
    fs.renameSync(root,root+'.incomplete-'+crypto.randomUUID());
  }
  // A first installation that stopped before its receipt (lost connection,
  // closed terminal, failed step) holds only downloaded software. Clear it and
  // install again instead of stopping every retry at the leftover folder.
  if (fs.existsSync(root) && recoverableOwnAttempt()) purgeIncomplete();
  const sharedIdentityRoot = fs.existsSync(root) && adoptableSharedIdentityRoot();
  if (fs.existsSync(root) && !sharedIdentityRoot) throw Error(`Existing unowned installation directory preserved: ${root}`);
  const platform = nativePlatform();
  let bundled = buildReceipt !== undefined ? await require('./updates.cjs').localBuildBundle(buildReceipt) : miniComputer ? null : embeddedRelease(platform), bootstrap;
  if (!bundled) {
    bootstrap = await require('./updates.cjs').bootstrap(channel);
    bundled = embeddedRelease(platform, bootstrap.packageDirectory,
      bootstrap.releaseDownload ? bootstrap.runtimeDirectory : undefined);
    if (!bundled) throw Error('Published npm CLI has no runtime for this platform');
  }
  if (bundled.release.windowsSigningPolicy && !acceptUnsignedWindows && confirmUnsignedWindows)
    acceptUnsignedWindows = await confirmUnsignedWindows({version: bundled.release.version}) === true;
  if (bundled.release.windowsSigningPolicy && !acceptUnsignedWindows) throw Error('This verified Windows release is unsigned. Rerun with --accept-unsigned-windows to accept company-published unsigned Windows releases.');
  canonical(path.dirname(root));
  // The shared enrollment folder is kept in place; only its mode is made private.
  if (sharedIdentityRoot) {
    fs.chmodSync(root, 0o700);
    if (process.platform !== 'win32' && fs.existsSync(profile)) fs.chmodSync(profile, 0o700);
  } else fs.mkdirSync(root, { mode: 0o700 });
  privateRoot(true);
  fs.writeFileSync(path.join(root, 'installation-attempt.json'), JSON.stringify({ kind: 'aglit-computer-use-attempt-v1', root, environment: environment.name,
    ...(miniComputer ? {miniComputerOwnerSha256:miniComputer.ownerSha256} : {}) }) + '\n', { flag: 'wx', mode: 0o600 });
  const staged = await stageRuntime(bundled, path.join(root, 'runtime'), acceptUnsignedWindows, bootstrap?.releaseDownload);
  if (migration) {
    fs.writeFileSync(path.join(root,'profile-migration.json'),JSON.stringify({kind:'aglit-cli-profile-migration-v1',environment:environment.name,source:migration.source,target:profile,settingsSha256:migration.settingsSha256})+'\n',{flag:'wx',mode:0o600});
    try { await migration.commit(); } catch (error) { migration.rollback(); throw error; }
  } else if (!miniComputer) {
    // An adopted shared root may already hold the profile folder an SDK extension opened for its log.
    if (!(sharedIdentityRoot && fs.existsSync(profile))) fs.mkdirSync(profile, { mode: 0o700 });
    if (process.platform === 'win32') privateDirectory(profile, {create: true});
    const origin = environment.identity?.appOrigin || 'https://console.aglit.ai';
    const enrollmentFile = path.join(base, 'Aglit Computer Use', 'native-devices', crypto.createHash('sha256').update(origin).digest('hex') + '.json');
    const settings = { enableAnywhereAccess: false };
    if (!fs.lstatSync(enrollmentFile, { throwIfNoEntry: false })) settings.remoteAccessDeviceId = crypto.randomUUID();
    fs.writeFileSync(path.join(profile, 'system-settings.json'), JSON.stringify({ settings }) + '\n', { flag: 'wx', mode: 0o600 });
  } else if (!fs.existsSync(path.join(profile,'system-settings.json'))) {
    fs.writeFileSync(path.join(profile,'system-settings.json'),JSON.stringify({settings:{enableAnywhereAccess:false}})+'\n',{flag:'wx',mode:0o600});
  }
  const receipt = { kind: 'aglit-computer-use-installation-v1', root, profile, environment: environment.name, ...staged,
    ...(miniComputer ? {miniComputerOwnerSha256: miniComputer.ownerSha256,miniComputerBootstrapVersion:1} : {}) };
  // Commit a mini computer only after its verified public CLI pointer exists.
  // Interrupted software attempts remain recoverable beside the original profile.
  if (bootstrap && miniComputer) require('./updates.cjs').adoptBootstrap(bootstrap);
  try { fs.writeFileSync(receiptPath, JSON.stringify(receipt) + '\n', { flag: 'wx', mode: 0o600 }); }
  catch (error) { migration?.rollback(); throw error; }
  if (bootstrap && !miniComputer) require('./updates.cjs').adoptBootstrap(bootstrap);
  return { installed: true, ...receipt };
  } finally {try { restoreWindowsUserOwnership(); } finally { release?.(); }}
}
function runtimePorts() {
  if (environment.identity) {
    const base = environment.identity.apiPort, ports = [base, base + 1, base + 2, base + 3, base + 4];
    const file = path.join(root, 'runtime-ports.json');
    if (fs.existsSync(file)) {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 1024 ||
          process.platform !== 'win32' && (stat.uid !== process.getuid() || stat.mode & 0o077)) throw Error('Private runtime ports required');
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Array.isArray(saved) || saved.length !== ports.length || saved.some((port, index) => port !== ports[index])) throw Error('Scoped runtime ports differ');
    } else fs.writeFileSync(file, JSON.stringify(ports) + '\n', {flag:'wx',mode:0o600});
    return ports;
  }
  if (miniComputer) return [49117, 49118, 49119, 49120, 49121];
  const file = path.join(root, 'runtime-ports.json');
  if (fs.existsSync(file)) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 1024 ||
        process.platform !== 'win32' && (stat.uid !== process.getuid() || stat.mode & 0o077)) throw Error('Private runtime ports required');
    const ports = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(ports) || ports.length !== 5 || new Set(ports).size !== 5 || ports.some(port => !Number.isInteger(port) || port < 1024 || port > 65535)) throw Error('Runtime ports differ');
    return ports;
  }
  const probe = `const net=require('node:net');(async()=>{for(let base=49117;base<50117;base+=10){const servers=[];try{for(let i=0;i<5;i++){const server=net.createServer();servers.push(server);await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(base+i,'127.0.0.1',resolve);});}console.log(JSON.stringify(servers.map(server=>server.address().port)));return;}catch{}finally{for(const server of servers)server.close();}}process.exitCode=1;})()`;
  const ports = JSON.parse(run(process.execPath, ['-e', probe]));
  fs.writeFileSync(file, JSON.stringify(ports) + '\n', {flag:'wx',mode:0o600});
  return ports;
}
function start(options = {}) {
  return startSelected(options, true);
}
function startSelected({watchStartup = true, preparedRuntime, onTiming = () => {}}, allowReselect) {
  onTiming('startEntered');
  if (development) throw Error('Start the source runtime with scripts/dev/run-computer-use.cjs before invoking this CLI');
  if (fs.existsSync(path.join(root, 'uninstalling.json'))) throw Error('Computer Use is uninstalling. Run aglit uninstall to finish cleanup.');
  if (process.platform === 'win32') run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
    '$p=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()); if($p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw "Run aglit init from a non-elevated interactive user terminal"}' +
    // Name files an elevated shell left owned by Administrators, with the fix,
    // instead of letting Desktop fail later on native custody. Each one is first
    // taken back without elevation: the inherited ACL grants the user WRITE_OWNER,
    // so an update relaunch no longer leaves the computer stopped (Eglit, 2026-12-08).
    ';$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$foreign=@();foreach($d in @($env:AGLIT_PRIVATE_ROOT,$env:AGLIT_PRIVATE_PROFILE)|Select-Object -Unique){if(!(Test-Path -LiteralPath $d)){continue};foreach($i in @(Get-Item -LiteralPath $d -Force)+@(Get-ChildItem -LiteralPath $d -Force)){$o=(Get-Acl -LiteralPath $i.FullName).GetOwner([Security.Principal.SecurityIdentifier]);if($o.Value -ne $sid.Value){& icacls $i.FullName /setowner $sid.Translate([Security.Principal.NTAccount]).Value /T /C /Q *>$null;$o=(Get-Acl -LiteralPath $i.FullName).GetOwner([Security.Principal.SecurityIdentifier]);if($o.Value -ne $sid.Value){$foreign+=$i.FullName}}}}' +
    ';if($foreign.Count){throw ("$($foreign.Count) item(s) in Aglit\u0027s folder are not owned by "+$sid.Translate([Security.Principal.NTAccount]).Value+", so Aglit cannot start. An elevated shell (Windows OpenSSH sessions are elevated) wrote them. From an elevated shell run: icacls `""+$env:AGLIT_PRIVATE_ROOT+"`" /setowner `""+$sid.Translate([Security.Principal.NTAccount]).Value+"`" /T /C /Q  First items: "+(($foreign|Select-Object -First 5) -join \u0027; \u0027))}'],
    { env: { ...process.env, AGLIT_PRIVATE_ROOT: root, AGLIT_PRIVATE_PROFILE: profile } });
  const installed = readInstallation();
  if (preparedRuntime) require('./runtime-preparation.cjs').consume(preparedRuntime, installed.executable, installed);
  else { verifyRuntime(installed.executable, installed, {allowLegacyInstalled: true}); onTiming('codesignDone'); }
  onTiming('identityChecked');
  // Signature and tree checks can outlast a concurrent update. Never launch
  // the path we verified if the private installation has since moved on.
  const selectionChanged = () => {
    if (fs.existsSync(path.join(root, 'uninstalling.json'))) throw Error('Computer Use is uninstalling');
    const current = readInstallation();
    return !same(current.executable, installed.executable) || current.version !== installed.version ||
      current.sourceCommit !== installed.sourceCommit || current.sha256 !== installed.sha256;
  };
  // Desktop requires a protected profile DACL for native scheduler custody.
  if (process.platform === 'win32' && !miniComputer) {
    privateDirectory(profile, {protectInherited: true});
    const pipelines = path.join(profile, 'pipelines');
    if (fs.existsSync(pipelines)) privateDirectory(pipelines, {protectInherited: true});
    const ipc = path.join(profile, 'ipc');
    try { fs.mkdirSync(ipc, {mode: 0o700}); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (!fs.lstatSync(ipc).isDirectory()) throw Error('Private SDK IPC directory required');
    privateDirectory(ipc, {protectInherited: true});
  }
  runtimePorts();
  const env = { ...process.env };
  // Do not let an operator's guest/development environment adopt another identity.
  for (const key of Object.keys(env)) if (key.startsWith('AGLIT_') || key.startsWith('VITE_') || ['NODE_ENV', 'ELECTRON_RUN_AS_NODE', 'SERVER_PORT', 'ELECTRON_BRIDGE_PORT'].includes(key)) delete env[key];
  if (environment.identity) for (const key of ['REMOTE_ACCESS_SERVER_PORT', 'REMOTE_CHAT_PORT', 'REMOTE_WEBHOOK_PORT', 'PUBLIC_API_URL']) delete env[key];
  // A Production CLI can be invoked inside a Staging or Dev terminal.
  // Never select that environment's enrollment through its legacy API variable.
  if (environment.name === 'production' && !miniComputer && env.PUBLIC_API_URL) {
    const inherited = URL.canParse(env.PUBLIC_API_URL) ? new URL(env.PUBLIC_API_URL).origin : undefined;
    if (['dev', 'staging'].some(name => environments.current(name).identity.appOrigin === inherited))
      delete env.PUBLIC_API_URL;
  }
  Object.assign(env, { AGLIT_USER_DATA_PATH: profile, AGLIT_ELECTRON_USER_DATA_PATH: profile, ...(environment.identity ? {AGLIT_DESKTOP_ENVIRONMENT: environment.name} : {}) });
  // The verified packaged Staging profile needs production mode for its private route.
  if (process.platform === 'win32' && environment.name === 'staging' && environment.identity) env.NODE_ENV = 'production';
  const privateOrigin = environments.stagingPrivateOrigin(environment.name, process.env.AGLIT_PRIVATE_TAILSCALE_ORIGIN);
  if (privateOrigin) env.AGLIT_PRIVATE_TAILSCALE_ORIGIN = privateOrigin;
  const log = fs.openSync(path.join(root, 'runtime.log'), 'a', 0o600);
  const launchArguments = miniComputer ? ['--aglit-mini-computer-cli'] : ['--computer-use'];
  if (miniComputer) Object.assign(env, {
    AGLIT_LOCAL_GUEST: '1', AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED: '1',
    AGLIT_REMOTE_ACCESS_ENABLED: '1',
    AGLIT_RUNTIME_MODE: 'production', NODE_ENV: 'production', SERVER_PORT: '49117',
    AGLIT_SDK_IPC_DIR: path.join(profile, 'ipc'),
    AGLIT_SDK_IPC_CONFIG_PATH: path.join(profile, 'ipc/sdk-ipc.json'),
    AGLIT_API_SDK_IPC_CONFIG_PATH: path.join(profile, 'ipc/sdk-ipc.json'),
  });
  if (process.platform === 'darwin') {
    // Launch Services makes the signed app responsible for its own TCC grants.
    // Direct spawn from SSH/Terminal attributes screen/input access to the caller.
    const bundle = path.dirname(path.dirname(path.dirname(installed.executable)));
    if (!bundle.endsWith('.app')) { fs.closeSync(log); throw Error('Installed macOS application bundle required'); }
    fs.closeSync(log);
    const watchdog = miniComputer ? null : require('./startup-watchdog.cjs');
    const existing = watchdog?.findRuntime(installed.executable);
    if (selectionChanged()) {
      // The updater owns prepared launches. Never transfer a preparation or
      // its activation result to another generation. An ordinary Mac launch
      // can reverify once and reuse the replacement's exact process.
      if (!allowReselect || preparedRuntime || miniComputer) throw Error('Desktop selection changed during launch');
      return startSelected({watchStartup, onTiming}, false);
    }
    if (existing) {
      if (watchStartup) watchdog.arm(existing);
      onTiming('pidFound');
      return {pid: existing.pid};
    }
    run('/usr/bin/open', ['-n', '-g', '-a', bundle,
      '--env', 'AGLIT_USER_DATA_PATH=' + profile, '--env', 'AGLIT_ELECTRON_USER_DATA_PATH=' + profile,
      ...(miniComputer || environment.identity ? Object.entries(env).filter(([key]) => key.startsWith('AGLIT_') || ['SERVER_PORT','NODE_ENV'].includes(key)).flatMap(([key,value]) => ['--env', key + '=' + value]) : []),
      ...(env.PATH ? ['--env', 'PATH=' + env.PATH] : []),
      '--stdout', path.join(root, 'runtime.log'), '--stderr', path.join(root, 'runtime.log'),
      '--args', ...launchArguments], { env });
    onTiming('openReturned');
    // Launch Services owns TCC attribution, but open's PID is not the app PID.
    // Bind the result to the exact installed executable and current OS user.
    const deadline = Date.now() + 10000;
    do {
      if (watchdog) {
        const occurrence = watchdog.findRuntime(installed.executable);
        if (occurrence) {
          if (watchStartup) watchdog.arm(occurrence);
          onTiming('pidFound');
          return {pid: occurrence.pid};
        }
        execFileSync('/bin/sleep', ['0.1'], {timeout: 1000});
        continue;
      }
      const rows = execFileSync('/bin/ps', ['-axo', 'pid=,uid=,args='], {encoding: 'utf8', timeout: 15000, maxBuffer: 8 * 1024 ** 2});
      const matches = rows.split('\n').flatMap(line => {
        const row = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
        return row && Number(row[2]) === process.getuid() && row[3].trim() === installed.executable + ' ' + launchArguments.join(' ') ? [Number(row[1])] : [];
      });
      if (matches.length > 1) throw Error('Multiple installed Desktop processes; activation remains pending');
      if (matches.length === 1) { onTiming('pidFound'); return { pid: matches[0] }; }
      execFileSync('/bin/sleep', ['0.1'], {timeout: 1000});
    } while (Date.now() < deadline);
    throw Error('Launch Services did not expose the installed Desktop process; activation remains pending');
  }
  if (process.platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) {
    fs.closeSync(log);
    throw Error('Start Aglit from a graphical session: DISPLAY is not set. Screen control needs X11 (an Xorg session or Xvfb).');
  }
  // Windows network-share calls and local chat history use the same libuv
  // workers. Give the installed runtime headroom before Electron initializes
  // the pool. Preserve an operator's explicit setting and guest sizing.
  if (process.platform === 'win32' && !miniComputer && !development &&
      !Object.keys(env).some(key => key.toUpperCase() === 'UV_THREADPOOL_SIZE')) {
    env.UV_THREADPOOL_SIZE = '16';
  }
  // Other platforms do not have the Mac process lookup to avoid a duplicate.
  try {
    if (selectionChanged()) throw Error('Desktop selection changed during launch');
  } catch (error) { fs.closeSync(log); throw error; }
  const child = spawn(installed.executable, [...launchArguments, ...(miniComputer ? ['--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows','--disable-features=CalculateNativeWinOcclusion,DirectXCapturer'] : [])], { detached: true, windowsHide: true, stdio: ['ignore', log, log], env });
  child.on('error', error => { process.stderr.write(`Computer Use failed to start: ${error.message}\n`); });
  child.unref(); fs.closeSync(log);
  if (!Number.isSafeInteger(child.pid)) throw Error('Desktop process did not start');
  onTiming('openReturned'); onTiming('pidFound');
  return { pid: child.pid };
}
// `Aglit Computer Use/native-devices` holds every environment's native
// enrollment (installation.cjs readEnrollment, desktop-environment.ts). On a Mac
// that folder is also the Production installation root, so Staging or Dev on
// the same computer creates it before Production is ever installed.
function isSharedNativeIdentity(name) {
  return !miniComputer && !development && environment.name === 'production' &&
    same(root, path.join(base, 'Aglit Computer Use')) && name.toLowerCase() === 'native-devices';
}
// An existing Production root that only holds the shared enrollments (and the
// empty log folder an SDK extension may have opened in its profile) is not
// another installation: install into it and keep the enrollments.
function adoptableSharedIdentityRoot() {
  if (miniComputer || development || environment.name !== 'production' || !same(root, path.join(base, 'Aglit Computer Use'))) return false;
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || fs.realpathSync(root) !== root ||
      process.platform !== 'win32' && rootStat.uid !== process.getuid()) return false;
  const onlyFiles = (directory, pattern) => fs.readdirSync(directory, {withFileTypes: true})
    .every(entry => entry.isFile() && pattern.test(entry.name));
  return fs.readdirSync(root, {withFileTypes: true}).every(entry => {
    if (!entry.isDirectory()) return false;
    const directory = path.join(root, entry.name);
    if (isSharedNativeIdentity(entry.name)) return onlyFiles(directory, /^[a-f0-9]{64}\.json(?:\.[a-f0-9-]{36})?$/);
    if (entry.name !== 'profile') return false;
    return fs.readdirSync(directory, {withFileTypes: true}).every(child => child.isDirectory() && child.name === 'logs' &&
      onlyFiles(path.join(directory, 'logs'), /^[A-Za-z0-9._-]+\.log$/));
  });
}
function removeInstallationContents(retained) {
  for (const name of fs.readdirSync(root)) {
    if (retained.includes(name) || isSharedNativeIdentity(name)) continue;
    const target = path.join(root, name);
    if (path.dirname(target) !== root) throw Error('Cleanup target escapes installation');
    fs.rmSync(target, { recursive: true, force: false, maxRetries: 3, retryDelay: 300 });
  }
}
function finishInstallationCleanup() {
  const remaining = fs.readdirSync(root);
  if (!remaining.length) fs.rmdirSync(root);
  else if (!remaining.every(isSharedNativeIdentity)) throw Error('Computer Use cleanup is incomplete');
}
function purge() {
  readInstallation(true);
  // Exact fixed per-user root only. Node removes contained symlinks themselves;
  // it does not recursively follow them into Mini Computer or browser profiles.
  const knownRoot = miniComputer || development ? path.basename(root) === environment.rootName :
    same(root, environments.installationRoot(base, environment.name));
  if (path.resolve(root) !== root || !knownRoot) throw Error('Purge target differs');
  canonical(root);
  if (process.platform === 'darwin' && !miniComputer && !development &&
      fs.existsSync(path.join(root, 'screen-capture-service'))) {
    const job = `gui/${process.getuid()}/ai.aglit.desktop.screen-capture-service.${environment.name}`;
    const inspect = () => {
      const result = spawnSync('/bin/launchctl', ['print', job], { stdio: 'ignore', timeout: 5000 });
      if (result.error) throw result.error;
      return result.status === 0;
    };
    if (inspect()) {
      spawnSync('/bin/launchctl', ['bootout', job], { stdio: 'ignore', timeout: 10000 });
      if (inspect()) throw Error('Screen capture service is still loaded. Retry uninstall.');
    }
  }
  // Preserve recovery receipts until all potentially locked native payloads have
  // been removed. A failed Windows deletion can then resume the same uninstall.
  removeInstallationContents(['installation.json', 'uninstalling.json']);
  if (fs.existsSync(path.join(root, 'uninstalling.json'))) fs.unlinkSync(path.join(root, 'uninstalling.json'));
  fs.unlinkSync(receiptPath);
  finishInstallationCleanup();
}
// Only this environment's own attempt marker, with no migrated or used profile
// beside it, may be cleared without asking. Anything else waits for uninstall.
function recoverableOwnAttempt() {
  if (miniComputer || fs.existsSync(receiptPath) || fs.existsSync(path.join(root, 'profile-migration.json'))) return false;
  const attempt = path.join(root, 'installation-attempt.json'), stat = fs.lstatSync(attempt, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > 4096) return false;
  let value;
  try { value = JSON.parse(fs.readFileSync(attempt, 'utf8')); } catch { return false; }
  if (value?.kind !== 'aglit-computer-use-attempt-v1' || value.root !== root || (value.environment || 'production') !== environment.name) return false;
  const profileStat = fs.lstatSync(profile, { throwIfNoEntry: false });
  if (!profileStat) return true;
  return profileStat.isDirectory() && fs.readdirSync(profile, { withFileTypes: true }).every(child => child.isDirectory() && child.name === 'logs');
}
function purgeIncomplete() {
  if (fs.existsSync(receiptPath)) throw Error('Installed Computer Use must revoke access before uninstall');
  privateRoot();
  const attempt = path.join(root, 'installation-attempt.json');
  canonical(attempt);
  if (fs.statSync(attempt).size > 4096) throw Error('Invalid installation attempt');
  const receipt = JSON.parse(fs.readFileSync(attempt, 'utf8'));
  if (receipt.kind !== 'aglit-computer-use-attempt-v1' || receipt.root !== root || (receipt.environment || 'production') !== environment.name) throw Error('Unknown installation directory preserved');
  removeInstallationContents(['installation-attempt.json']);
  fs.unlinkSync(attempt);
  finishInstallationCleanup();
}
function readUninstall() {
  const file = path.join(root, 'uninstalling.json');
  if (!fs.existsSync(file)) return null;
  readInstallation(true); canonical(file);
  if (fs.statSync(file).size > 4096) throw Error('Invalid uninstall receipt');
  const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (receipt.kind !== 'aglit-computer-use-uninstall-v1' || receipt.root !== root || receipt.revoked !== true ||
      !Number.isSafeInteger(receipt.pid) || receipt.pid <= 0) throw Error('Invalid uninstall receipt');
  return receipt;
}
module.exports = { nativePlatform, linuxExecutableName, isElevatedWindows, restoreWindowsUserOwnership, restoreWindowsOwnershipOnExit, environment, runtimeTreeHash, runtimePorts, development, miniComputer, root, profile, readInstallation, install, start, purge, purgeIncomplete, readUninstall, privateRoot, privateDirectory, protectWindowsSourceStartupRecord, canonical, verifyPublisher, embeddedRelease, copyArchive, stageRuntime, verifyRuntime };
