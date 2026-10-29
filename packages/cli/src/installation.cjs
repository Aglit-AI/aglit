'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { Readable, Transform } = require('node:stream');

const root = path.join(process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support') :
  process.platform === 'win32' ? process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming') : path.join(os.homedir(), '.config'), 'Aglit Computer Use');
const profile = path.join(root, 'profile');
const receiptPath = path.join(root, 'installation.json');
const same = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
function canonical(file) {
  if (!path.isAbsolute(file) || !same(fs.realpathSync(file), file) || fs.lstatSync(file).isSymbolicLink()) throw Error('Canonical installation path required');
}
function run(program, args, options = {}) {
  return execFileSync(program, args, { windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024, encoding: 'utf8', ...options });
}
const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
function privateRoot(create = false) {
  canonical(root);
  if (process.platform !== 'win32') {
    const stat = fs.statSync(root);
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
if(!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value){throw 'Private installation owner required'}
foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
 if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,$system.Value)){throw 'Private installation ACL required'}
}
`;
  run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], {
    env: { ...process.env, AGLIT_PRIVATE_ROOT: root, AGLIT_CREATE_PRIVATE_ROOT: create ? '1' : '0' },
  });
}
function readInstallation(allowPartialCleanup = false) {
  privateRoot();
  canonical(receiptPath);
  if (fs.statSync(receiptPath).size > 65536) throw Error('Installation receipt too large');
  const value = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  if (value.kind !== 'aglit-computer-use-installation-v1' || value.root !== root ||
      value.profile !== profile || typeof value.executable !== 'string' ||
      !value.executable.startsWith(root + path.sep) || !/^[a-f0-9]{64}$/.test(value.sha256)) throw Error('Installation receipt differs');
  if (!allowPartialCleanup) { canonical(value.executable); canonical(value.profile); }
  return value;
}
async function download(url) {
  for (let hop = 0; hop < 6; hop++) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || !['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(target.hostname)) throw Error('Untrusted release URL');
    const response = await fetch(target, { redirect: 'manual', signal: AbortSignal.timeout(30 * 60 * 1000) });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      url = new URL(response.headers.get('location'), target).href;
      continue;
    }
    if (!response.ok || !response.body) throw Error(`Release download failed (${response.status})`);
    return response;
  }
  throw Error('Too many release redirects');
}
async function json(url) {
  const response = await download(url);
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 65536) throw Error('Release metadata too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function parseRelease(value, platform) {
  const fields = ['kind', 'package', 'platform', 'version', 'sourceCommit', 'assets', 'windowsSigningPolicy'];
  if (!value || Object.keys(value).some(key => !fields.includes(key)) || value.kind !== 'aglit-github-release-v1' ||
      value.package !== 'desktop-app' || value.platform !== platform || !/^\d+\.\d+\.\d+$/.test(value.version) ||
      !/^[a-f0-9]{40}$/.test(value.sourceCommit) || !Array.isArray(value.assets) || value.assets.length !== 3 ||
      value.windowsSigningPolicy !== undefined && (platform !== 'win' || value.windowsSigningPolicy !== 'unsigned-user-accepted')) throw Error('Invalid desktop release receipt');
  const stem = `Aglit.AI-${value.version}-${platform === 'mac' ? 'mac-arm64' : 'win-x64'}`;
  const names = platform === 'mac' ? [stem + '.dmg', stem + '.zip', stem + '.zip.blockmap'] : [stem + '.exe', stem + '.exe.blockmap', stem + '.zip'];
  for (let index = 0; index < 3; index++) {
    const asset = value.assets[index];
    if (!asset || Object.keys(asset).sort().join(',') !== 'name,sha256,sha512,size' || asset.name !== names[index] ||
        !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > 2 * 1024 ** 3 ||
        !/^[a-f0-9]{64}$/.test(asset.sha256) || !/^[A-Za-z0-9+/]{86}==$/.test(asset.sha512)) throw Error('Invalid release asset');
  }
  return value;
}
function verifyPublisher(executable) {
  if (process.platform === 'darwin') {
    const bundle = path.resolve(executable, '../../..');
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--test-requirement', '=anchor apple generic and identifier "ai.aglit.desktop" and certificate leaf[subject.OU] = "8DVJD3J343"', bundle]);
    run('/usr/sbin/spctl', ['--assess', '--type', 'execute', bundle]);
  } else {
    const script = '$s=Get-AuthenticodeSignature -LiteralPath $env:AGLIT_VERIFY_EXECUTABLE; if($s.Status -ne "Valid" -or $s.SignerCertificate.Subject -notmatch "(?:^|,\\s*)CN=Aglit AI(?:,|$)"){throw "Aglit publisher signature required"}';
    run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], { env: { ...process.env, AGLIT_VERIFY_EXECUTABLE: executable } });
  }
}
async function install() {
  if (fs.existsSync(path.join(root, 'uninstalling.json'))) throw Error('Finish aglit uninstall before reinstalling');
  if (!(process.platform === 'darwin' && process.arch === 'arm64') && !(process.platform === 'win32' && process.arch === 'x64')) throw Error('Published Computer Use releases currently support Apple silicon Macs and Windows x64');
  if (fs.existsSync(receiptPath)) return { installed: true, ...readInstallation() };
  if (fs.existsSync(root)) throw Error(`Existing unowned installation directory preserved: ${root}`);
  const platform = process.platform === 'darwin' ? 'mac' : 'win';
  const base = 'https://github.com/Aglit-AI/desktop-app-release/releases/download/';
  const desired = parseRelease(await json(base + `updates-${platform}/github-release-${platform}.json`), platform);
  const release = parseRelease(await json(base + `v${desired.version}/github-release-${platform}.json`), platform);
  if (JSON.stringify(desired) !== JSON.stringify(release)) throw Error('Release pointer differs from immutable release');
  // The product's unsigned Windows policy is not silently inherited by the CLI.
  if (release.windowsSigningPolicy) throw Error('This Windows release is unsigned; Computer Use installation requires a signed release');
  canonical(path.dirname(root));
  fs.mkdirSync(root, { mode: 0o700 });
  privateRoot(true);
  fs.writeFileSync(path.join(root, 'installation-attempt.json'), JSON.stringify({ kind: 'aglit-computer-use-attempt-v1', root }) + '\n', { flag: 'wx', mode: 0o600 });
  const asset = release.assets.find(item => item.name.endsWith('.zip'));
  const archive = path.join(root, 'runtime.zip');
  let received = 0;
  const sha256 = crypto.createHash('sha256'), sha512 = crypto.createHash('sha512');
  const meter = new Transform({ transform(chunk, _encoding, done) {
    received += chunk.length;
    if (received > asset.size) return done(Error('Release exceeds declared size'));
    sha256.update(chunk); sha512.update(chunk); done(null, chunk);
  } });
  const response = await download(base + `v${release.version}/${asset.name}`);
  await pipeline(Readable.fromWeb(response.body), meter, fs.createWriteStream(archive, { flags: 'wx', mode: 0o600 }));
  if (received !== asset.size || sha256.digest('hex') !== asset.sha256 || sha512.digest('base64') !== asset.sha512) throw Error('Release checksum differs; archive was not executed');
  const runtime = path.join(root, 'runtime');
  fs.mkdirSync(runtime, { mode: 0o700 });
  await require('./extract.cjs').extract(archive, runtime);
  const executable = process.platform === 'darwin' ? path.join(runtime, 'Aglit AI.app/Contents/MacOS/Aglit AI') : path.join(runtime, 'Aglit AI.exe');
  canonical(executable);
  verifyPublisher(executable);
  const resources = process.platform === 'darwin' ? path.join(runtime, 'Aglit AI.app/Contents/Resources') : path.join(runtime, 'resources');
  const buildInfoPath = path.join(resources, 'app.asar.unpacked/dist-electron/desktop-app/build-info.json');
  canonical(buildInfoPath);
  if (fs.statSync(buildInfoPath).size > 16 * 1024 * 1024) throw Error('Build metadata too large');
  const buildInfo = JSON.parse(fs.readFileSync(buildInfoPath, 'utf8'));
  if (buildInfo.gitCommit !== release.sourceCommit || buildInfo.dirty !== false ||
      buildInfo.runtimeMinified !== true || buildInfo.computerUseControlVersion !== 1)
    throw Error('A published obfuscated desktop release with Computer Use CLI support is required; this archive was not launched');
  fs.mkdirSync(profile, { mode: 0o700 });
  fs.writeFileSync(path.join(profile, 'system-settings.json'), JSON.stringify({ settings: { enableAnywhereAccess: false, remoteAccessDeviceId: crypto.randomUUID() } }) + '\n', { flag: 'wx', mode: 0o600 });
  const receipt = { kind: 'aglit-computer-use-installation-v1', root, profile, executable, version: release.version, sourceCommit: release.sourceCommit, sha256: asset.sha256 };
  fs.writeFileSync(receiptPath, JSON.stringify(receipt) + '\n', { flag: 'wx', mode: 0o600 });
  fs.unlinkSync(archive);
  return { installed: true, ...receipt };
}
function start() {
  if (fs.existsSync(path.join(root, 'uninstalling.json'))) throw Error('Computer Use is uninstalling. Run aglit uninstall to finish cleanup.');
  if (process.platform === 'win32') run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
    '$p=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()); if($p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw "Run aglit init from a non-elevated interactive user terminal"}']);
  const installed = readInstallation();
  verifyPublisher(installed.executable);
  const log = fs.openSync(path.join(root, 'runtime.log'), 'a', 0o600);
  const env = { ...process.env };
  // Do not let an operator's guest/development environment adopt another identity.
  for (const key of Object.keys(env)) if (key.startsWith('AGLIT_') || key.startsWith('VITE_') || ['NODE_ENV', 'ELECTRON_RUN_AS_NODE', 'SERVER_PORT', 'ELECTRON_BRIDGE_PORT'].includes(key)) delete env[key];
  Object.assign(env, { AGLIT_USER_DATA_PATH: profile, AGLIT_ELECTRON_USER_DATA_PATH: profile });
  const child = spawn(installed.executable, ['--computer-use'], { detached: true, windowsHide: true, stdio: ['ignore', log, log], env });
  child.on('error', error => { process.stderr.write(`Computer Use failed to start: ${error.message}\n`); });
  child.unref(); fs.closeSync(log);
}
function purge() {
  readInstallation(true);
  // Exact fixed per-user root only. Node removes contained symlinks themselves;
  // it does not recursively follow them into Mini Computer or browser profiles.
  if (path.resolve(root) !== root || path.basename(root) !== 'Aglit Computer Use') throw Error('Purge target differs');
  canonical(root);
  // Preserve recovery receipts until all potentially locked native payloads have
  // been removed. A failed Windows deletion can then resume the same uninstall.
  for (const name of fs.readdirSync(root)) {
    if (name === 'installation.json' || name === 'uninstalling.json') continue;
    const target = path.join(root, name);
    if (path.dirname(target) !== root) throw Error('Cleanup target escapes installation');
    fs.rmSync(target, { recursive: true, force: false, maxRetries: 3, retryDelay: 300 });
  }
  if (fs.existsSync(path.join(root, 'uninstalling.json'))) fs.unlinkSync(path.join(root, 'uninstalling.json'));
  fs.unlinkSync(receiptPath);
  fs.rmdirSync(root);
  if (fs.existsSync(root)) throw Error('Computer Use cleanup is incomplete');
}
function purgeIncomplete() {
  if (fs.existsSync(receiptPath)) throw Error('Installed Computer Use must revoke access before uninstall');
  privateRoot();
  const attempt = path.join(root, 'installation-attempt.json');
  canonical(attempt);
  if (fs.statSync(attempt).size > 4096) throw Error('Invalid installation attempt');
  const receipt = JSON.parse(fs.readFileSync(attempt, 'utf8'));
  if (receipt.kind !== 'aglit-computer-use-attempt-v1' || receipt.root !== root) throw Error('Unknown installation directory preserved');
  fs.rmSync(root, { recursive: true, force: false });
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
module.exports = { root, profile, readInstallation, install, start, purge, purgeIncomplete, readUninstall };
