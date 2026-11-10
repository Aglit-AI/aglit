'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const schema = require('./shared-chrome-extension-packaging.schema.json');

const receiptName = 'packaging-receipt.json';
const resourceFiles = [...schema.$defs.file.properties.path.enum];
const preparedReceipts = new WeakMap();
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const oid = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const countValid = value => Number.isSafeInteger(value) && value >= 1 && value <= 65535;
const denied = () => new Error('Shared Chrome extension source and packaging receipt must be verified');
function closed(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length ||
      keys.some(key => !Object.hasOwn(value, key))) throw denied();
}
function options(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) throw denied();
}
function canonicalDirectory(directory) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw denied();
  const s = fs.lstatSync(directory);
  if (!s.isDirectory() || s.isSymbolicLink() || fs.realpathSync(directory) !== directory) throw denied();
  return directory;
}
function ownedStagingDirectory(directory, privateStage = false, newPrivateStage = false) {
  canonicalDirectory(directory);
  if (process.platform !== 'win32') {
    const s = fs.lstatSync(directory);
    if (typeof process.getuid !== 'function' || s.uid !== process.getuid() || (s.mode & 0o022) ||
        (privateStage && (s.mode & 0o077))) throw denied();
    return;
  }
  // Only this packaging task's generated staging directories use ACL admission.
  // Ordinary Git/source/package directories keep their normal native ACLs.
  const encodedPath = Buffer.from(directory, 'utf8').toString('base64');
  const script = `$ProgressPreference='SilentlyContinue';$ErrorActionPreference='Stop'
try {
 $target=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedPath}'))
 $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
 $sid=$identity.User.Value
 $principal=[Security.Principal.WindowsPrincipal]::new($identity)
 $acl=Get-Acl -LiteralPath $target
 $owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
 if($owner -ne $sid -and -not ($owner -eq 'S-1-5-32-544' -and $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))){exit 3}
 $trusted=@($sid,'S-1-5-18','S-1-5-32-544')
 $write=[long]([Security.AccessControl.FileSystemRights]::WriteData -bor [Security.AccessControl.FileSystemRights]::AppendData -bor [Security.AccessControl.FileSystemRights]::WriteExtendedAttributes -bor [Security.AccessControl.FileSystemRights]::WriteAttributes -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership) -bor 0x40000000 -bor 0x10000000
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
  if($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and $rule.IdentityReference.Value -notin $trusted -and (${privateStage ? '$true' : '$false'} -or ([long]$rule.FileSystemRights -band $write) -ne 0)){exit 3}
 }
 if(${newPrivateStage ? '$true' : '$false'}){
  $private=[Security.AccessControl.DirectorySecurity]::new()
  $private.SetOwner($identity.User);$private.SetAccessRuleProtection($true,$false)
  foreach($value in $trusted){
   $account=[Security.Principal.SecurityIdentifier]::new($value)
   $rule=[Security.AccessControl.FileSystemAccessRule]::new($account,[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow)
   $private.AddAccessRule($rule)
  }
  Set-Acl -LiteralPath $target -AclObject $private
 }
 [Console]::Write('owned-task-stage')
} catch {exit 3}`;
  // Windows PowerShell must load its own signed ACL module, not pwsh's module path.
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key];
  try {
    const result = execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { encoding: 'utf8', timeout: 15000, windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
    if (result !== 'owned-task-stage') throw denied();
  } catch { throw denied(); }
  canonicalDirectory(directory);
}
const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.nlink === b.nlink &&
  a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
function readRegular(file, limit = 16 * 1024 * 1024) {
  const named = fs.lstatSync(file);
  if (!named.isFile() || named.isSymbolicLink() || named.nlink !== 1 || named.size < 1 || named.size > limit ||
      fs.realpathSync(file) !== file) throw denied();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const held = fs.fstatSync(fd); if (!same(held, named)) throw denied();
    const bytes = Buffer.alloc(held.size + 1); let at = 0;
    while (at < bytes.length) { const n = fs.readSync(fd, bytes, at, bytes.length - at, at); if (!n) break; at += n; }
    if (at !== held.size || !same(fs.fstatSync(fd), held) || !same(fs.lstatSync(file), named)) throw denied();
    return bytes.subarray(0, at);
  } finally { fs.closeSync(fd); }
}
function git(repoRoot, args) {
  canonicalDirectory(repoRoot);
  return execFileSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function sourceBinding(repoRoot, revision) {
  if (revision !== 'HEAD' && !oid(revision)) throw denied();
  const sourceCommit = git(repoRoot, ['rev-parse', '--verify', `${revision}^{commit}`]);
  const extensionTreeOid = git(repoRoot, ['rev-parse', `${sourceCommit}:packages/chrome-extension`]);
  if (!oid(sourceCommit) || !oid(extensionTreeOid)) throw denied();
  return { sourceCommit, extensionTreeOid };
}
// A count alone never grants provenance. The complete selected graph must walk;
// a partial object pack cannot certify an extension release count.
function extensionRevisionCount(repoRoot, revision = 'HEAD') {
  const binding = sourceBinding(repoRoot, revision);
  if (git(repoRoot, ['rev-parse', '--is-shallow-repository']) !== 'false') throw denied();
  const result = git(repoRoot, ['rev-list', '--count', binding.sourceCommit, '--', 'packages/chrome-extension']);
  if (!/^[1-9][0-9]*$/.test(result) || !countValid(Number(result))) throw denied();
  return result;
}
function managedExtensionVersion(baseVersion, count) {
  if ((typeof count !== 'string' && typeof count !== 'number') || !countValid(Number(count)) ||
      typeof baseVersion !== 'string' || !/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(baseVersion)) throw denied();
  const parts = [...baseVersion.split('.'), String(count)];
  if (parts.some(p => !/^(0|[1-9][0-9]*)$/.test(p) || Number(p) > 65535) || Number(count) < 1) throw denied();
  return parts.join('.');
}
function revisionContract(value) {
  closed(value, schema.$defs.revision.required);
  if (value.kind !== schema.$defs.revision.properties.kind.const || !oid(value.sourceCommit) ||
      !oid(value.extensionTreeOid) || !countValid(value.revisionCount)) throw denied();
  return value;
}
function packagedContract(value) {
  closed(value, schema.$defs.packaged.required);
  if (value.kind !== schema.$defs.packaged.properties.kind.const || !oid(value.sourceCommit) || !oid(value.extensionTreeOid) ||
      !countValid(value.revisionCount) || typeof value.version !== 'string' ||
      value.version !== managedExtensionVersion(value.version.split('.').slice(0, 3).join('.'), value.revisionCount) ||
      !Array.isArray(value.files) || value.files.length !== resourceFiles.length) throw denied();
  for (let i = 0; i < resourceFiles.length; i++) {
    const row = value.files[i]; closed(row, schema.$defs.file.required);
    if (row.path !== resourceFiles[i] || !Number.isSafeInteger(row.bytes) || row.bytes < 1 || row.bytes > 16 * 1024 * 1024 ||
        typeof row.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(row.sha256)) throw denied();
  }
  return value;
}
function resolveRevision(value) {
  options(value, ['repoRoot', 'revision', 'revisionReceiptPath', 'revisionReceiptSha256', 'revisionCount']);
  const { repoRoot, revision = process.env.AGLIT_DEPLOY_SOURCE_COMMIT || 'HEAD', revisionReceiptPath,
    revisionReceiptSha256, revisionCount = process.env.AGLIT_MANAGED_EXTENSION_REVISION_COUNT } = value;
  const binding = sourceBinding(repoRoot, revision);
  if (git(repoRoot, ['rev-parse', 'HEAD']) !== binding.sourceCommit) throw denied();
  let verifiedCount;
  if (revisionReceiptPath !== undefined || revisionReceiptSha256 !== undefined) {
    // The native owner must independently pin this public SHA in reviewed source
    // admission. These values are never renderer/IPC/tool arguments.
    if (typeof revisionReceiptPath !== 'string' || !path.isAbsolute(revisionReceiptPath) ||
        typeof revisionReceiptSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(revisionReceiptSha256)) throw denied();
    const bytes = readRegular(revisionReceiptPath, 4096);
    if (sha256(bytes) !== revisionReceiptSha256) throw denied();
    const receipt = revisionContract(JSON.parse(bytes.toString('utf8')));
    if (receipt.sourceCommit !== binding.sourceCommit || receipt.extensionTreeOid !== binding.extensionTreeOid) throw denied();
    verifiedCount = receipt.revisionCount;
  } else verifiedCount = Number(extensionRevisionCount(repoRoot, binding.sourceCommit));
  if (revisionCount !== undefined && ((typeof revisionCount !== 'string' && typeof revisionCount !== 'number') ||
      !/^[1-9][0-9]*$/.test(String(revisionCount)) || !countValid(Number(revisionCount)) ||
      String(revisionCount) !== String(verifiedCount))) throw denied();
  return { ...binding, revisionCount: verifiedCount };
}
function assertResourceClosure(directory) {
  const inspectNames = (root, names) => {
    canonicalDirectory(root); const before = fs.lstatSync(root); const expected = new Set(names);
    const handle = fs.opendirSync(root);
    try {
      for (let entry; (entry = handle.readSync()) !== null;) {
        if (!expected.delete(entry.name)) throw denied();
      }
      if (expected.size || !same(fs.lstatSync(root), before)) throw denied();
    } finally { handle.closeSync(); }
  };
  const files = [...resourceFiles, receiptName], directories = new Set(['']);
  for (const file of files) { let parent = path.posix.dirname(file); while (parent !== '.') { directories.add(parent); parent = path.posix.dirname(parent); } }
  for (const dir of directories) inspectNames(path.join(directory, dir), [...new Set(files.filter(name => name.startsWith(dir ? dir + '/' : '')).map(name => name.slice(dir ? dir.length + 1 : 0).split('/')[0]))]);
}
function inspectPackagedExtension(value) {
  options(value, ['directory', 'expectedReceipt']);
  const directory = canonicalDirectory(value.directory);
  assertResourceClosure(directory);
  const bytes = readRegular(path.join(directory, receiptName), 16384);
  const receipt = packagedContract(JSON.parse(bytes.toString('utf8')));
  if (value.expectedReceipt !== undefined && (!Buffer.isBuffer(value.expectedReceipt) || !bytes.equals(value.expectedReceipt))) throw denied();
  for (const row of receipt.files) {
    const actual = readRegular(path.join(directory, row.path));
    if (actual.length !== row.bytes || sha256(actual) !== row.sha256) throw denied();
  }
  const manifest = JSON.parse(readRegular(path.join(directory, 'manifest.json'), 16384).toString('utf8'));
  if (manifest.manifest_version !== 3 || manifest.version !== receipt.version) throw denied();
  assertResourceClosure(directory);
  return receipt;
}
function snapshot(value) {
  options(value, ['repoRoot', 'destination', 'revision', 'revisionCount', 'revisionReceiptPath', 'revisionReceiptSha256', 'environment']);
  const { destination, environment, ...revisionOptions } = value;
  const verified = resolveRevision(revisionOptions);
  const source = path.join(value.repoRoot, 'packages', 'chrome-extension'); canonicalDirectory(source);
  if (typeof destination !== 'string' || !path.isAbsolute(destination) || destination === source || destination.startsWith(source + path.sep)) throw denied();
  const input = resourceFiles.map(name => {
    const bytes = readRegular(path.join(source, name));
    const blob = crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    if (git(value.repoRoot, ['rev-parse', `${verified.sourceCommit}:packages/chrome-extension/${name}`]) !== blob) throw denied();
    return { name, bytes };
  });
  const manifestEntry = input.find(row => row.name === 'manifest.json');
  const manifest = JSON.parse(manifestEntry.bytes.toString('utf8')); if (manifest.manifest_version !== 3) throw denied();
  // Only the explicit Desktop environment producer may select scoped hosts.
  if(environment){
    const identity=require('../../packages/desktop-app/shared/desktop-environment.cjs').descriptor(environment);
    manifest.name='Aglit Browser Use ('+(environment==='dev'?'Dev':'Staging')+')';
    for(const row of input){
      if(!/\.(?:js|cjs)$/.test(row.name))continue;
      let text=row.bytes.toString('utf8');
      text=text.replaceAll('com.aglit.desktop_webauthn',identity.webauthnHost).replaceAll('ai.aglit.browser_use',identity.browserHost);
      if(row.name==='install.cjs'){
        text=text.replaceAll("prepare(resources, userData, options['--managed'] === '1'", "prepare(resources, userData, true");
        text=text.replace("[...new Set([prepared.extensionId, require('./store-identity.json').extensionId])]", "[prepared.extensionId]");
        text=text.replace("if (options['--existing-extension-id']) {", "if (options['--existing-extension-id']) throw Error('Scoped environment cannot retain production extension identity');\n  if (options['--existing-extension-id']) {");
      }
      if(row.name==='native-host.cjs')text=text.replace("const publicStoreId = require('./store-identity.json').extensionId;", "const publicStoreId = ''; // Scoped host accepts only its prepared extension.");
      if(row.name==='browser-host.cjs')text=text.replace("const store = require('./store-identity.json');", "const store = {...require('./store-identity.json'),extensionId:''};");
      row.bytes=Buffer.from(text);
    }
    const adapted=input.find(row=>row.name==='open-browser-use-background.js');
    const vendorRow=input.find(row=>row.name==='open-browser-use-receipt.json');
    const vendor=JSON.parse(vendorRow.bytes.toString('utf8'));
    vendor.nativeHost=identity.browserHost;
    const file=vendor.files.find(row=>row.path===adapted.name);
    if(!file)throw denied();
    file.bytes=adapted.bytes.length;file.sha256=sha256(adapted.bytes);
    vendorRow.bytes=Buffer.from(JSON.stringify(vendor,null,2)+'\n');
  }
  const version = managedExtensionVersion(manifest.version, verified.revisionCount);
  manifestEntry.bytes = Buffer.from(JSON.stringify({ ...manifest, version }, null, 2) + '\n');
  const receipt = { kind: schema.$defs.packaged.properties.kind.const, ...verified, version,
    files: input.map(row => ({ path: row.name, bytes: row.bytes.length, sha256: sha256(row.bytes) })) };
  packagedContract(receipt);
  return { input, version, receiptBytes: Buffer.from(JSON.stringify(receipt, null, 2) + '\n') };
}
function publishSnapshot(destination, prepared) {
  if (fs.existsSync(destination)) {
    ownedStagingDirectory(destination, true);
    inspectPackagedExtension({ directory: destination, expectedReceipt: prepared.receiptBytes }); return prepared.version;
  }
  ownedStagingDirectory(path.dirname(destination)); fs.mkdirSync(destination, { mode: 0o700 });
  // Tighten only this newly created directory. Existing directories are never repaired.
  ownedStagingDirectory(destination, false, true); ownedStagingDirectory(destination, true);
  // Exclusive writes preserve source, existing bundles and every uncertain partial.
  for (const row of prepared.input) {
    const parent = path.dirname(path.join(destination, row.name));
    if (parent !== destination && !fs.existsSync(parent)) fs.mkdirSync(parent, { mode: 0o755 });
    canonicalDirectory(parent);
    fs.writeFileSync(path.join(destination, row.name), row.bytes, { mode: 0o644, flag: 'wx' });
  }
  fs.writeFileSync(path.join(destination, receiptName), prepared.receiptBytes, { mode: 0o644, flag: 'wx' });
  inspectPackagedExtension({ directory: destination, expectedReceipt: prepared.receiptBytes }); return prepared.version;
}
function stageManagedExtension(value) { const prepared = snapshot(value); return publishSnapshot(value.destination, prepared); }
function stagedResource(context) {
  const resources = context.packager.config.extraResources;
  const rows = Array.isArray(resources) ? resources.filter(row => row?.to === 'chrome-extension') : [];
  const parent = path.join(path.resolve(__dirname, '..', '..', 'packages', 'desktop-app'), '.cache', 'shared-chrome-extension');
  if (rows.length !== 1 || typeof rows[0].from !== 'string' || path.dirname(rows[0].from) !== parent ||
      !/^stage-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(path.basename(rows[0].from))) throw denied();
  return { directory: rows[0].from, parent };
}
function packagingRevisionOptions(repoRoot) {
  return { repoRoot, revisionReceiptPath: process.env.AGLIT_MANAGED_EXTENSION_REVISION_RECEIPT,
    revisionReceiptSha256: process.env.AGLIT_MANAGED_EXTENSION_REVISION_RECEIPT_SHA256 };
}
function verifyPackagingRevision(repoRoot) {
  return resolveRevision(packagingRevisionOptions(repoRoot));
}
function prepareSharedChromeResources(context) {
  const selected = stagedResource(context);
  // Validate all unknown inputs, provenance and mandatory source leaves before effects.
  const prepared = snapshot({ ...packagingRevisionOptions(path.resolve(__dirname, '..', '..')), destination: selected.directory,
    environment: context.packager.config.extraMetadata?.aglitDesktopEnvironment?.environment });
  let parent = path.resolve(__dirname, '..', '..', 'packages', 'desktop-app'); canonicalDirectory(parent);
  for (const part of ['.cache', 'shared-chrome-extension']) {
    parent = path.join(parent, part);
    if (!fs.existsSync(parent)) fs.mkdirSync(parent, { mode: 0o700 });
    ownedStagingDirectory(parent);
  }
  const previous = preparedReceipts.get(context.packager);
  if (previous && (previous.directory !== selected.directory || !previous.receipt.equals(prepared.receiptBytes))) throw denied();
  const version = publishSnapshot(selected.directory, prepared);
  // afterPack binds to the original snapshot, never a mutable stage reread.
  preparedReceipts.set(context.packager, { directory: selected.directory, receipt: Buffer.from(prepared.receiptBytes) });
  return version;
}
function verifySharedChromeResources(context, resourcesPath) {
  const selected = stagedResource(context);
  ownedStagingDirectory(selected.parent); ownedStagingDirectory(selected.directory, true);
  const prepared = preparedReceipts.get(context.packager);
  if (!prepared || prepared.directory !== selected.directory) throw denied();
  return inspectPackagedExtension({ directory: path.join(resourcesPath, 'chrome-extension'),
    expectedReceipt: prepared.receipt });
}
function writeRevisionReceipt(value) {
  options(value, ['repoRoot', 'revision', 'destination']);
  const binding = sourceBinding(value.repoRoot, value.revision === undefined ? 'HEAD' : value.revision);
  const receipt = revisionContract({ kind: schema.$defs.revision.properties.kind.const, ...binding,
    revisionCount: Number(extensionRevisionCount(value.repoRoot, binding.sourceCommit)) });
  if (typeof value.destination !== 'string' || !path.isAbsolute(value.destination)) throw denied();
  canonicalDirectory(path.dirname(value.destination));
  fs.writeFileSync(value.destination, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return sha256(readRegular(value.destination, 4096));
}
module.exports = { extensionRevisionCount, managedExtensionVersion, parsePackagedExtensionReceipt: packagedContract, stageManagedExtension, inspectPackagedExtension,
  prepareSharedChromeResources, verifySharedChromeResources, verifyPackagingRevision, writeRevisionReceipt };
if (require.main === module) {
  const [repoRoot, destination, ...rest] = process.argv.slice(2);
  if (!repoRoot || !destination || rest.length) throw denied();
  console.log(stageManagedExtension({ repoRoot, destination }));
}
