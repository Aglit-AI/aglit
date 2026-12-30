'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const installation = require('./installation.cjs');
const { control } = require('./control.cjs');
// Windows PowerShell alone can take over 15 s to start on a busy or small PC. The old 15 s
// limit deferred an automatic update on a demo VM (spawnSync powershell.exe ETIMEDOUT, 2026-12-14).
const WINDOWS_POWERSHELL_TIMEOUT_MS = 45000;
const ownPackage = path.resolve(__dirname, '..');
const identity = JSON.parse(fs.readFileSync(path.join(ownPackage, 'package.json'), 'utf8'));
const channels = require('./update-channels.cjs').channels;
const registry = 'https://registry.npmjs.org/';
const stateFile = path.join(installation.root, 'cli-installation.json');
const settingsFile = path.join(installation.root, 'cli-update-settings.json');
const need = (value, message) => { if (!value) throw Error(message); };
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function compareVersions(left, right) {
  const parse = value => {
    need(typeof value === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[a-z0-9]+(?:[.-][a-z0-9]+)*)?$/.test(value), 'Invalid npm version');
    const [core, ...suffix] = value.split('-'); const numbers = core.split('.').map(Number);
    need(numbers.every(Number.isSafeInteger), 'Invalid npm version'); return { numbers, suffix: suffix.join('-') };
  };
  const a = parse(left), b = parse(right);
  for (let index = 0; index < 3; index++) if (a.numbers[index] !== b.numbers[index]) return Math.sign(a.numbers[index] - b.numbers[index]);
  if (!a.suffix || !b.suffix) return a.suffix === b.suffix ? 0 : a.suffix ? -1 : 1;
  const x = a.suffix.split('.'), y = b.suffix.split('.');
  for (let index = 0; index < Math.max(x.length, y.length); index++) {
    if (x[index] === y[index]) continue;
    if (x[index] === undefined || y[index] === undefined) return x[index] === undefined ? -1 : 1;
    const xn = /^\d+$/.test(x[index]), yn = /^\d+$/.test(y[index]);
    if (xn && yn) return BigInt(x[index]) > BigInt(y[index]) ? 1 : -1;
    if (xn !== yn) return xn ? -1 : 1;
    return x[index] > y[index] ? 1 : -1;
  }
  return 0;
}
function privateJson(file) {
  installation.canonical(file); const stat = fs.statSync(file);
  need(stat.isFile() && stat.nlink === 1 && stat.size <= 65536 &&
    (process.platform === 'win32' || stat.uid === process.getuid() && !(stat.mode & 0o077)), 'Private updater record required');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function writeJson(file, value, prepareStage) {
  const stage = file + '.' + crypto.randomUUID();
  fs.writeFileSync(stage, JSON.stringify(value) + '\n', {flag: 'wx', mode: 0o600});
  try {
    prepareStage?.(stage);
    renameRetrying(stage, file);
  } finally { if (fs.existsSync(stage)) fs.unlinkSync(stage); }
  installation.restoreWindowsOwnershipOnExit(file);
}
// Windows refuses a replacing rename while another process (Desktop reading its
// status, an antivirus scan) briefly holds the target open. Retry for up to ~2 s
// instead of deferring the whole update a cycle (EBUSY seen on Joe, Eglit, Iris).
function renameRetrying(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(from, to); return; } catch (error) {
      if (process.platform !== 'win32' || attempt >= 20 || !['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}
function packageDirectory(prefix) { return path.join(prefix, 'node_modules', '@aglit-ai', 'cli'); }
function pointer(prefix, manifest, integrity = null) {
  const entry = path.join(packageDirectory(prefix), 'bin/aglit.cjs'); installation.canonical(entry);
  return { directory: prefix, version: manifest.version, integrity, sha256: sha(fs.readFileSync(entry)) };
}
function validatePointer(value) {
  need(value && Object.keys(value).sort().join(',') === 'directory,integrity,sha256,version' &&
    value.directory.startsWith(path.join(installation.root, 'cli') + path.sep) && /^[a-f0-9]{64}$/.test(value.sha256) &&
    (value.integrity === null || /^sha512-[A-Za-z0-9+/]{86}==$/.test(value.integrity)), 'Invalid private CLI installation');
  compareVersions(value.version, value.version);
  const entry = path.join(packageDirectory(value.directory), 'bin/aglit.cjs'); installation.canonical(entry);
  need(sha(fs.readFileSync(entry)) === value.sha256, 'Installed CLI entry changed'); return value;
}
function settings() {
  const policy = require('./update-channels.cjs');
  const environment = installation.environment?.name || 'production';
  if (!fs.existsSync(settingsFile)) return {channel: policy.defaultChannel(environment), automatic: true, revision: 0};
  return policy.readSettings(privateJson(settingsFile), environment);
}
function migrateLegacySettings() {
  if (!fs.existsSync(settingsFile)) return;
  const policy = require('./update-channels.cjs'), environment = installation.environment?.name || 'production';
  const before = privateJson(settingsFile);
  if (policy.migrateSettings(before, environment) === before) return;
  const unlock = lock(path.join(installation.root, 'updater-settings.lock'));
  if (!unlock) return; // The active writer owns settings; reads still use the normalized channel.
  try { const current = privateJson(settingsFile), migrated = policy.migrateSettings(current, environment);
    if (migrated !== current) writeJson(settingsFile, migrated);
  } finally { unlock(); }
}
function saveSettings(patch) {
  const unlock = lock(path.join(installation.root, 'updater-settings.lock')); need(unlock, 'Update settings are busy; retry the command');
  try { const value = {...settings(), ...patch}; writeJson(settingsFile, {kind: 'aglit-cli-update-settings-v1', ...value, revision: value.revision + 1}); }
  finally { unlock(); }
}
function savePointer(value) { writeJson(stateFile, {kind: 'aglit-cli-installation-v1', current: value.current, previous: value.previous}); }
function state() {
  const policy = settings();
  if (!fs.existsSync(stateFile)) return {kind: 'aglit-cli-installation-v1', ...policy, current: null, previous: null};
  installation.privateRoot(); const value = privateJson(stateFile);
  need(value && Object.keys(value).sort().join(',') === 'current,kind,previous' && value.kind === 'aglit-cli-installation-v1', 'Invalid private CLI state');
  if (value.current) validatePointer(value.current);
  if (value.previous) validatePointer(value.previous);
  return {...value, ...policy};
}
function resolvePackage(name, from) {
  const requireFrom = createRequire(path.join(from, 'package.json')); let entry;
  try { return path.dirname(requireFrom.resolve(name + '/package.json')); } catch (error) { if (!['MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(error.code)) throw error; }
  entry = requireFrom.resolve(name);
  for (let directory = path.dirname(entry), count = 0; count < 20; directory = path.dirname(directory), count++) {
    const file = path.join(directory, 'package.json');
    if (fs.existsSync(file) && JSON.parse(fs.readFileSync(file)).name === name) return directory;
    if (path.dirname(directory) === directory) break;
  }
  throw Error('Installed CLI dependency is unavailable');
}
function copyPackage(source, target, cli = false, ancestors = []) {
  const manifest = JSON.parse(fs.readFileSync(path.join(source, 'package.json')));
  const key = manifest.name + '@' + manifest.version;
  need(!ancestors.includes(key) && ancestors.length < 16, 'CLI dependency graph cannot be copied safely');
  fs.mkdirSync(target, {recursive: true, mode: 0o700});
  const names = cli ? ['package.json', 'README.md', 'bin', 'src'] : fs.readdirSync(source).filter(name => name !== 'node_modules');
  for (const name of names) fs.cpSync(path.join(source, name), path.join(target, name), {recursive: true, dereference: false, errorOnExist: true, force: false});
  for (const name of Object.keys(manifest.dependencies || {})) {
    need(/^(@[a-z0-9-]+\/)?[a-z0-9][a-z0-9._-]*$/.test(name), 'Invalid CLI dependency');
    copyPackage(resolvePackage(name, source), path.join(target, 'node_modules', name), false, [...ancestors, key]);
  }
}
function sourceSnapshotDigest(packageRoot) {
  const digest=crypto.createHash('sha256');let files=0,total=0;
  const add=(file,label)=>{
    const info=fs.lstatSync(file);
    need(info.isFile()&&!info.isSymbolicLink()&&info.nlink===1&&info.size<=1024*1024,'Original source CLI file required');
    total+=info.size;need(++files<=1024&&total<=16*1024*1024,'Source CLI snapshot exceeds its bound');
    digest.update(label+'\0');digest.update(fs.readFileSync(file));digest.update('\0');
  };
  const walk=(directory,prefix)=>{
    const info=fs.lstatSync(directory);need(info.isDirectory()&&!info.isSymbolicLink(),'Original source CLI directory required');
    for(const name of fs.readdirSync(directory).sort()) {
      const file=path.join(directory,name),label=prefix+'/'+name,stat=fs.lstatSync(file);
      if(stat.isDirectory()&&!stat.isSymbolicLink())walk(file,label);else add(file,label);
    }
  };
  add(path.join(packageRoot,'package.json'),'package.json');add(path.join(packageRoot,'README.md'),'README.md');
  walk(path.join(packageRoot,'bin'),'bin');walk(path.join(packageRoot,'src'),'src');
  for(const name of ['computer-use-development.cjs','user-data-isolation.js'])add(path.resolve(packageRoot,'../desktop-app/shared',name),'source-support/'+name);
  return digest.digest('hex');
}
function copySourceSupport(target) {
  const directory=path.resolve(target,'../desktop-app/shared');fs.mkdirSync(directory,{recursive:true,mode:0o700});
  for(const name of ['computer-use-development.cjs','user-data-isolation.js'])
    fs.copyFileSync(path.resolve(ownPackage,'../desktop-app/shared',name),path.join(directory,name),fs.constants.COPYFILE_EXCL);
}
function writeSourceCommand() {
  const directory=path.join(installation.root,'bin');fs.mkdirSync(directory,{recursive:true,mode:0o700});installation.canonical(directory);
  const quote=value=>"'"+value.replaceAll("'","'\"'\"'")+"'";
  const entry="'use strict';const fs=require('node:fs'),path=require('node:path');const root=path.resolve(__dirname,'..'),receipt=JSON.parse(fs.readFileSync(path.join(root,'installation.json'),'utf8'));if(receipt.kind!=='aglit-computer-use-development-v1'||receipt.root!==root)throw Error('Original source profile required');Object.assign(process.env,{NODE_ENV:'development',AGLIT_DEV_SOURCE_ROOT:receipt.sourceRoot,AGLIT_DEV_COMPUTER_USE_ROOT:root});require(path.join(root,'cli-launcher.cjs'));\n";
  const commands={'aglit.cjs':entry,...(process.platform==='win32'?{'aglit.cmd':'@echo off\r\n"'+fs.realpathSync(process.execPath).replaceAll('%','%%')+'" "%~dp0aglit.cjs" %*\r\n'}:{aglit:'#!/bin/sh\nexec '+quote(fs.realpathSync(process.execPath))+' "$(dirname "$0")/aglit.cjs" "$@"\n'})};
  commands['aglit-dev.cjs'] = entry.replace("NODE_ENV:'development',", "NODE_ENV:'development',AGLIT_CLI_ENVIRONMENT:'dev',");
  if (process.platform === 'win32') commands['aglit-dev.cmd'] = commands['aglit.cmd'].replaceAll('aglit.cjs', 'aglit-dev.cjs');
  else commands['aglit-dev'] = commands.aglit.replaceAll('aglit.cjs', 'aglit-dev.cjs');
  for(const [name,bytes]of Object.entries(commands)) {
    const target=path.join(directory,name);
    if(fs.existsSync(target)){const info=fs.lstatSync(target);need(info.isFile()&&!info.isSymbolicLink()&&info.nlink===1&&fs.readFileSync(target,'utf8')===bytes,'Existing Dev command differs; preserve it');continue;}
    fs.writeFileSync(target,bytes,{flag:'wx',mode:['aglit','aglit-dev'].includes(name)?0o700:0o600});
  }
}
function writeStartup() {
  const launcher = path.join(installation.root, 'cli-launcher.cjs');
  const source = fs.readFileSync(path.join(__dirname, 'launcher.cjs'));
  if(fs.existsSync(launcher)){installation.canonical(launcher);need(fs.lstatSync(launcher).isFile()&&fs.lstatSync(launcher).nlink===1,'Original private CLI launcher required');}
  if(!fs.existsSync(launcher)||!fs.readFileSync(launcher).equals(source)) {
    const staged = launcher + '.' + crypto.randomUUID(); fs.writeFileSync(staged, source, {flag: 'wx', mode: 0o600}); fs.renameSync(staged, launcher);
  }
  // Keep the recorded Node while it is still installed, so running the CLI under another
  // node.exe on PATH does not rewrite the login item on every update.
  const startupFile=path.join(installation.root,'cli-startup.json');
  let nodeExecutable=fs.realpathSync(process.execPath);
  try{const recorded=privateJson(startupFile).nodeExecutable;if(typeof recorded==='string'&&path.isAbsolute(recorded)&&fs.lstatSync(recorded).isFile()&&fs.realpathSync(recorded)===recorded)nodeExecutable=recorded;}catch{/* Missing or unreadable: record this Node. */}
  const startup={kind:'aglit-computer-use-cli-startup-v1',nodeExecutable,launcher};
  const protectStartup = process.platform === 'win32' && installation.development
    ? installation.protectWindowsSourceStartupRecord : undefined;
  if (!fs.existsSync(startupFile) || JSON.stringify(privateJson(startupFile)) !== JSON.stringify(startup)) {
    writeJson(startupFile, startup, protectStartup);
  } else {
    protectStartup?.(startupFile);
  }
  if(installation.development)writeSourceCommand();
  // Refreshing the sign-in entry must never block updates: on 2026-12-07 a
  // startup.cjs root mismatch threw here on every activation, so Windows
  // Production CLIs could not update to the build that fixed it.
  if (!installation.development && !installation.miniComputer) {
    try { require('./startup.cjs').setStartup({root:installation.root,profile:installation.profile,environment:installation.environment.name,executable:installation.readInstallation().executable},true,{refreshOnly:true}); }
    catch (error) {
      const message = 'Sign-in startup entry could not be refreshed: ' + String(error?.message || error).slice(0, 500);
      process.stderr.write('aglit: ' + message + '\n');
      try { fs.appendFileSync(path.join(installation.root, 'updater.log'), new Date().toISOString() + ' ' + message + '\n', {mode: 0o600}); } catch { /* stderr has it. */ }
    }
  }
}
// A runtime activated by an older CLI keeps that CLI's sign-in entry until the
// next activation. Refresh it once per installed runtime when the current CLI
// sees that runtime serving.
function refreshWindowsLaunchers(current) {
  require('./windows-command-shims.cjs').repairWindowsCommandShims();
  if (process.platform !== 'win32' || installation.development || installation.miniComputer) return;
  const installed = installation.readInstallation();
  if (!current?.running || current.version !== installed.version) return;
  const marker = path.join(installation.root, 'windows-launchers.json');
  try { if (privateJson(marker).executable === installed.executable) return; } catch { /* Not refreshed for this runtime yet. */ }
  writeStartup();
  writeJson(marker, {kind: 'aglit-windows-launchers-v1', executable: installed.executable});
}
function initialize(channel) {
  need(channel === undefined || channels.includes(channel), 'Invalid update channel');
  installation.readInstallation(); migrateLegacySettings(); let value = state();
  if (channel && channel !== value.channel) { saveSettings({channel}); value = state(); }
  const updating = path.join(installation.root, 'updating.lock');
  if (fs.existsSync(updating)) { const owner = privateJson(updating); if (owner.pid !== process.pid && live(owner.pid)) return value; }
  const sourceDigest=installation.development?sourceSnapshotDigest(ownPackage):null;
  let sourceChanged=false;
  if(sourceDigest&&value.current) {
    try {sourceChanged=sourceSnapshotDigest(packageDirectory(value.current.directory))!==sourceDigest;}
    catch(error){if(error.code!=='ENOENT')throw error;sourceChanged=true;}
  }
  if (!value.current || sourceChanged || (!installation.miniComputer && compareVersions(identity.version, value.current.version) > 0)) {
    const parent = path.join(installation.root, 'cli'); fs.mkdirSync(parent, {recursive: true, mode: 0o700});
    const prefix = path.join(parent, identity.version + '-' + crypto.randomUUID());
    copyPackage(ownPackage, packageDirectory(prefix), true);
    if(installation.development){copySourceSupport(packageDirectory(prefix));need(sourceSnapshotDigest(ownPackage)===sourceDigest&&sourceSnapshotDigest(packageDirectory(prefix))===sourceDigest,'Source CLI changed while creating its snapshot');}
    const current = pointer(prefix, identity); value = {...value, previous: value.current, current}; savePointer(value);
  }
  writeStartup(); return value;
}
function delegate(entry) {
  if (!fs.existsSync(stateFile)) return null;
  const current = state().current;
  if (!current || (!installation.miniComputer && compareVersions(current.version, identity.version) <= 0)) return null;
  const selectedPackage = fs.realpathSync(packageDirectory(current.directory));
  // A Host seed version is not a registry release ranking. Follow the admitted
  // pointer, but never recurse between the two bins of that same package.
  if (installation.miniComputer && path.dirname(path.dirname(fs.realpathSync(entry))) === selectedPackage) return null;
  const target = path.join(selectedPackage, installation.miniComputer ? 'bin/aglit-mini-computer.cjs' : 'bin/aglit.cjs');
  if (fs.realpathSync(entry) === fs.realpathSync(target)) return null;
  const result = spawnSync(process.execPath, [target, ...process.argv.slice(2)], {stdio: 'inherit', windowsHide: true});
  if (result.error) throw Error('Updated CLI could not start'); return result.status ?? 1;
}
async function manifest(name, selector) {
  need(/^@aglit-ai\/(?:cli|desktop-runtime-(?:darwin-arm64|darwin-x64|win32-x64|linux-x64|linux-arm64)(?:-part-\d{2})?)$/.test(name), 'Unexpected npm package');
  const platformSuffix = '-' + process.platform + '-' + process.arch;
  const platformChannel = name === '@aglit-ai/cli' &&
    (selector === 'staging' + platformSuffix && installation.environment.name === 'staging' ||
      selector === 'latest' + platformSuffix && installation.environment.name === 'production');
  if (!platformChannel && !channels.includes(selector) && !/^runtime-(?:darwin-arm64|darwin-x64|win32-x64|linux-x64|linux-arm64)-(?:latest|embedded|staging)$/.test(selector)) compareVersions(selector, selector);
  const url = new URL(encodeURIComponent(name) + '/' + encodeURIComponent(selector), registry);
  const response = await fetch(url, {redirect: 'error', signal: AbortSignal.timeout(30000)});
  if (!response.ok) {
    try { await response.body?.cancel(); } catch {}
  }
  if (response.status === 404) {
    if (platformChannel) return null;
    if (/^runtime-(?:darwin-arm64|darwin-x64|win32-x64|linux-x64|linux-arm64)-/.test(selector)) throw Error('No published verified Desktop runtime is available for ' + process.platform + ' ' + process.arch + ' in npm channel ' + selector);
    if (name === '@aglit-ai/cli') throw Error('The Aglit CLI npm release ' + selector + ' has not been published yet');
    if (name === runtimePackage()) throw Error('No published verified Desktop runtime is available for ' + process.platform + ' ' + process.arch + ' in npm channel/version ' + selector);
    throw Error('A required verified Desktop runtime part is not published yet');
  }
  need(response.ok && response.body, 'Published npm release is unavailable');
  let size = 0; const chunks = [];
  for await (const chunk of response.body) { size += chunk.length; need(size <= 2 * 1024 ** 2, 'npm metadata is too large'); chunks.push(chunk); }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  need(value.name === name && value._npmUser?.name === 'aglit-ai-dev' && value._npmUser?.email === 'developers@aglit.ai' &&
    /^sha512-[A-Za-z0-9+/]{86}==$/.test(value.dist?.integrity), 'Company npm publisher and integrity required');
  compareVersions(value.version, value.version);
  const tarball = new URL(value.dist.tarball); need(tarball.protocol === 'https:' && tarball.hostname === 'registry.npmjs.org' && !tarball.username && !tarball.password, 'Untrusted npm archive');
  return value;
}
function runtimePackage() {
  need(require('./environment.cjs').runtimePlatforms.includes(process.platform + '-' + process.arch), 'Published runtime does not support this platform');
  return '@aglit-ai/desktop-runtime-' + process.platform + '-' + process.arch;
}
function runtimeVersion(value) {
  const environment = require('./environment.cjs');
  environment.assertDescriptor(value.aglitDesktopEnvironment);
  if (value.name === runtimePackage()) {
    need(installation.environment.name === 'production', 'Scoped runtime requires an environment-specific npm coordinate');
    compareVersions(value.version, value.version); return value.version;
  }
  need(value.name === '@aglit-ai/cli', 'Unexpected runtime npm package');
  return environment.runtimeCoordinate(value.version, process.platform + '-' + process.arch);
}
function runtimeTag(channel) { runtimePackage(); need(channels.includes(channel), 'Invalid update channel'); return 'runtime-' + process.platform + '-' + process.arch + '-' + channel; }
async function releaseManifests(cli, offeredRuntime) {
  const result = [{...cli, installName: '@aglit-ai/cli'}], name = runtimePackage();
  const pin = installation.environment.name !== 'production' || cli.aglitDesktopRuntimeVersions
    ? 'npm:@aglit-ai/cli@' + require('./environment.cjs').runtimePin(cli, process.platform + '-' + process.arch)
    : cli.optionalDependencies?.[name];
  let runtime = offeredRuntime;
  if (!runtime) {
    need(typeof pin === 'string', 'Published CLI has no runtime for this platform');
    const alias = /^npm:@aglit-ai\/cli@(\d+\.\d+\.\d+-runtime\.(?:darwin-arm64|darwin-x64|win32-x64|linux-x64|linux-arm64)(?:\.environment-(?:dev|staging))?(?:\.staging\.[a-f0-9]{12})?)$/.exec(pin);
    if (alias) runtime = await manifest('@aglit-ai/cli', alias[1]);
    else { need(/^\d+\.\d+\.\d+$/.test(pin), 'Runtime bootstrap pin differs'); runtime = await manifest(name, pin); }
  }
  if (typeof pin === 'string' && pin.startsWith('npm:@aglit-ai/cli@')) need(runtime.version === pin.slice('npm:@aglit-ai/cli@'.length), 'Offered runtime differs from the paired CLI pin');
  require('./environment.cjs').assertDescriptor(runtime.aglitDesktopEnvironment);
  const nativeVersion = runtimeVersion(runtime), aliased = runtime.name === '@aglit-ai/cli';
  result.push({...runtime, installName: name});
  const entries = Object.entries(runtime.dependencies || {});
  need(entries.length > 0 && entries.length <= 64, 'Runtime part dependencies are unavailable');
  // Fetch small, independently pinned manifests in order-preserving batches.
  const readPart = async index => {
    const installName = name + '-part-' + String(index).padStart(2, '0');
    const version = aliased ? runtime.version + '.part-' + String(index).padStart(2, '0') : nativeVersion;
    need(runtime.dependencies[installName] === (aliased ? 'npm:@aglit-ai/cli@' : '') + version, 'Runtime part alias or pin differs');
    const part = await manifest(aliased ? '@aglit-ai/cli' : installName, version);
    need(part.version === version && !Object.keys(part.dependencies || {}).length, 'Runtime part package differs');
    return {...part, installName};
  };
  for (let start = 0; start < entries.length; start += 4) {
    const batch = entries.slice(start, start + 4).map((_, offset) => readPart(start + offset));
    result.push(...await Promise.all(batch));
  }
  return result;
}
function npmEntry() {
  const node = fs.realpathSync(process.execPath), directory = path.dirname(node);
  const candidates = [path.join(directory, 'node_modules/npm/bin/npm-cli.js'), path.resolve(directory, '../lib/node_modules/npm/bin/npm-cli.js')];
  for (const file of candidates) if (fs.existsSync(file)) return fs.realpathSync(file);
  const nearby = path.join(path.dirname(process.execPath), process.platform === 'win32' ? 'npm.cmd' : 'npm');
  if (process.platform !== 'win32' && fs.existsSync(nearby)) return fs.realpathSync(nearby);
  throw Error('npm must be installed with Node.js to update Aglit');
}
async function stage(cli, parent, offeredRuntime, cliOnly = false, accept = value => value, {temporaryRuntime = false} = {}) {
  need(cli.name === '@aglit-ai/cli' && (cli.bin?.aglit === 'bin/aglit.cjs' || cli.bin?.['aglit-staging'] === 'bin/aglit.cjs') && !/-runtime\.(?:darwin-arm64|darwin-x64|win32-x64|linux-x64|linux-arm64)/.test(cli.version), 'Selected npm version is not the Aglit CLI launcher');
  const manifests = cliOnly ? [{...cli, installName: '@aglit-ai/cli'}] : await releaseManifests(cli, offeredRuntime);
  const runtime = manifests[1];
  return require('./staging-directory.cjs').withStagingDirectory(parent, 'aglit-cli-', async directory => {
    const result = {directory, packageDirectory: packageDirectory(directory),
      runtimeDirectory: runtime ? path.join(directory, 'node_modules', runtime.installName) : null, cli};
    if (cli.aglitCliVendorBundle === 1) {
      const cancellation = new AbortController();
      const timer = setInterval(() => {
        if (fs.existsSync(path.join(installation.root, 'updater-stop.json'))) cancellation.abort();
      }, 1000);
      try {
        if (fs.existsSync(path.join(installation.root, 'updater-stop.json'))) cancellation.abort();
        const signal = AbortSignal.any([cancellation.signal, AbortSignal.timeout(30 * 60000)]);
        // A CLI generation outlives the download. Keep temporary parts out of
        // its dependency tree and release them once the assembled ZIP verifies.
        let runtimeRoot = directory;
        if (temporaryRuntime && runtime) {
          const scratch = fs.mkdtempSync(path.join(directory, 'download-'));
          const original = fs.lstatSync(scratch);
          runtimeRoot = scratch;
          result.runtimeDirectory = path.join(scratch, 'node_modules', runtime.installName);
          result.releaseDownload = async () => {
            installation.canonical(scratch);
            const current = fs.lstatSync(scratch);
            need(current.isDirectory() && current.dev === original.dev && current.ino === original.ino,
              'Runtime download directory changed');
            await fs.promises.rm(scratch, {recursive: true, maxRetries: 3, retryDelay: 100});
          };
        }
        await require('./runtime-download.cjs').stageRegistryPackages(directory, manifests, signal, runtimeRoot);
        return accept(result);
      } finally { clearInterval(timer); }
    }
    // Previously published releases still require package-manager staging.
    fs.writeFileSync(path.join(directory, 'package.json'), '{"private":true}\n', {mode: 0o600});
    const config = path.join(directory, 'npmrc');
    fs.writeFileSync(config, 'registry=' + registry + '\n@aglit-ai:registry=' + registry + '\n', {mode: 0o600});
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_|^node_auth_token$|^npm_token$|^node_options$|^node_path$/i.test(key)));
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [npmEntry(), 'install', '--ignore-scripts', '--omit=optional', '--no-audit', '--no-fund', '--save-exact', '--package-lock=true', '--registry=' + registry,
        '--userconfig=' + config, '--globalconfig=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'), cli.name + '@' + cli.version, ...(runtime ? [runtime.installName + '@' + (runtime.name === runtime.installName ? runtime.version : 'npm:' + runtime.name + '@' + runtime.version)] : [])], {cwd: directory, env, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore']});
      let timedOut = false;
      const timeout = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, 30 * 60000);
      const cancellation = setInterval(() => {
        if (fs.existsSync(path.join(installation.root, 'updater-stop.json'))) child.kill('SIGKILL');
      }, 1000);
      let failure;
      child.on('error', error => { failure = error; });
      child.once('close', code => {
        clearInterval(cancellation);
        clearTimeout(timeout);
        if (timedOut) reject(Error('npm update download timed out; current runtime preserved'));
        else if (failure) reject(Error('npm update could not complete', {cause: failure}));
        else if (code !== 0) reject(Error('npm update download failed; current runtime preserved'));
        else resolve();
      });
    });
    validateInstalledGraph(directory, manifests);
    fs.unlinkSync(config);
    return accept(result);
  });
}
function validateInstalledGraph(directory, manifests) {
  const lock = JSON.parse(fs.readFileSync(path.join(directory, 'package-lock.json'), 'utf8'));
  for (const expected of manifests) {
    const entry = lock.packages?.['node_modules/' + expected.installName];
    need(entry?.version === expected.version && entry.integrity === expected.dist.integrity, 'Downloaded npm package integrity differs');
    const installed = JSON.parse(fs.readFileSync(path.join(directory, 'node_modules', expected.installName, 'package.json')));
    need(installed.name === expected.name && installed.version === expected.version, 'Installed npm package identity differs');
  }
  return true;
}
async function bootstrap(channel) {
  const selected = channel || state().channel;
  need(channels.includes(selected), 'Invalid update channel');
  const offered = await offers(selected);
  // Windows adopts this entire directory as its first installed CLI. Stage
  // the vendor download separately so only the launcher moves into place.
  const temporaryRuntime = process.platform === 'win32' && ['staging', 'production'].includes(installation.environment.name);
  return {...await stage(offered.cli, fs.realpathSync(os.tmpdir()), offered.runtime, false, undefined, {temporaryRuntime}), channel: selected};
}
function adoptBootstrap(value) {
  const parent = path.join(installation.root, 'cli'); fs.mkdirSync(parent, {recursive: true, mode: 0o700});
  const target = path.join(parent, value.cli.version + '-' + crypto.randomUUID());
  try { fs.renameSync(value.directory, target); } catch (error) { if (error.code !== 'EXDEV') throw error; fs.cpSync(value.directory, target, {recursive: true}); fs.rmSync(value.directory, {recursive: true}); }
  const prior = state(); saveSettings({channel: value.channel}); savePointer({...prior, current: pointer(target, value.cli, value.cli.dist.integrity), previous: prior.current}); writeStartup();
}
function live(pid) { try { process.kill(pid, 0); return true; } catch (error) { if (error.code === 'ESRCH') return false; throw error; } }
function lock(file) {
  if (fs.existsSync(file)) {
    const value = privateJson(file); need(Number.isSafeInteger(value.pid) && value.pid > 0, 'Invalid updater lock');
    if (live(value.pid)) return null; fs.unlinkSync(file);
  }
  const nonce = crypto.randomUUID();
  try { fs.writeFileSync(file, JSON.stringify({pid: process.pid, nonce}) + '\n', {flag: 'wx', mode: 0o600}); }
  catch (error) { if (error.code === 'EEXIST') return null; throw error; }
  return () => { if (fs.existsSync(file) && privateJson(file).nonce === nonce) fs.unlinkSync(file); };
}
async function offeredCli(selected) {
  const platformKey = process.platform + '-' + process.arch;
  const production = selected === 'latest' && installation.environment.name === 'production';
  const staging = selected === 'staging' && installation.environment.name === 'staging';
  const [shared, scoped] = await Promise.all([
    manifest('@aglit-ai/cli', selected),
    production || staging ? manifest('@aglit-ai/cli', selected + '-' + platformKey) : null,
  ]);
  if (production && scoped) {
    need(require('./runtime-download.cjs').isPlatformProductionCli(scoped), 'Production platform CLI metadata differs');
  }
  const standalone = identity.aglitCliVendorBundle === 1;
  const pins = staging ? shared.aglitDesktopRuntimeEnvironments?.staging : shared.aglitDesktopRuntimeVersions;
  const requiresScoped = (production || staging) && ['darwin-x64', 'linux-x64', 'linux-arm64'].includes(platformKey) && !pins?.[platformKey];
  need(!requiresScoped || scoped && (!standalone || scoped.aglitCliVendorBundle === 1),
    'No verified Aglit release is published for ' + platformKey + ' in ' + selected);
  let cli = shared;
  if (scoped && (!standalone || scoped.aglitCliVendorBundle === 1) &&
      (requiresScoped || standalone && shared.aglitCliVendorBundle !== 1 || compareVersions(scoped.version, shared.version) > 0)) {
    if (staging) need(scoped.version.endsWith('.' + platformKey) && scoped.os?.length === 1 && scoped.os[0] === process.platform &&
      scoped.cpu?.length === 1 && scoped.cpu[0] === process.arch && scoped.bin?.['aglit-staging'] === 'bin/aglit.cjs' &&
      Object.keys(scoped.bin).length === 1 && !Object.hasOwn(scoped, 'aglitDesktopRuntimeVersions') &&
      Object.keys(scoped.aglitDesktopRuntimeEnvironments?.staging || {}).join(',') === platformKey, 'Staging platform CLI metadata differs');
    cli = scoped;
  }
  // An explicitly installed qualified candidate must bootstrap its own pair.
  // Stable installations never consult the candidate tag.
  if (standalone && cli.aglitCliVendorBundle !== 1 ||
      identity.aglitDesktopRuntimeVersions && compareVersions(identity.version, cli.version) > 0) {
    cli = await manifest('@aglit-ai/cli', identity.version);
  }
  need((cli.bin?.aglit === 'bin/aglit.cjs' || cli.bin?.['aglit-staging'] === 'bin/aglit.cjs') && !/-runtime\.(?:darwin-arm64|darwin-x64|win32-x64|linux-x64|linux-arm64)/.test(cli.version), 'Selected channel does not identify the CLI launcher');
  return cli;
}
async function offeredRuntime(cli) {
  const pin = require('./environment.cjs').runtimePin(cli, process.platform + '-' + process.arch);
  const runtime = await manifest('@aglit-ai/cli', pin);
  runtimeVersion(runtime);
  require('./environment.cjs').assertDescriptor(runtime.aglitDesktopEnvironment);
  return runtime;
}
async function offers(selected) {
  const cli = await offeredCli(selected);
  return {cli, runtime: await offeredRuntime(cli)};
}
// Report the volume that holds the installation, including inside a guest.
// The staging estimate is advisory. Archive sizes and available space vary.
function updateDiskStatus() {
  try {
    const {bavail, bsize} = fs.statfsSync(installation.root);
    const freeDiskBytes = bavail * bsize;
    if (bsize > 0 && Number.isSafeInteger(freeDiskBytes) && freeDiskBytes >= 0) {
      return freeDiskBytes < 4e9
        ? {freeDiskBytes, diskWarning: 'Less than 4 GB is free on the installation drive. A Desktop update may run out of space.'}
        : {freeDiskBytes};
    }
  } catch { /* Disk information is optional for version checks. */ }
  return {};
}
async function status() {
  const value = state(), latest = await offers(value.channel);
  const version = value.current?.version || identity.version;
  const installedRuntimeVersion = fs.existsSync(path.join(installation.root, 'installation.json')) ? installation.readInstallation().version : null;
  return {channel: value.channel, automatic: value.automatic, version, availableVersion: latest.cli.version,
    runtimeVersion: installedRuntimeVersion, availableRuntimeVersion: runtimeVersion(latest.runtime),
    updateAvailable: compareVersions(latest.cli.version, version) > 0 || installedRuntimeVersion !== null && compareVersions(runtimeVersion(latest.runtime), installedRuntimeVersion) > 0,
    worker: workerStatus(), ...stagedUpdateStatus(), ...updateDiskStatus()};
}
// A restart refused by the running Desktop stays staged and is retried every
// check. Past this bound a pipeline-owner wait is reported as blocked; the CLI
// still never forces the restart.
const STAGED_WAIT_BLOCKED_MS = 30 * 60000;
function stagedWaitMessage(waiting, now = Date.now()) {
  const since = Date.parse(waiting.since);
  if (/pipeline/.test(waiting.reason) && now - since >= STAGED_WAIT_BLOCKED_MS)
    return 'update blocked by pipeline owners since ' + waiting.since + ' (' + waiting.reason + ')';
  return 'update staged, waiting for ' + waiting.reason + ' since ' + waiting.since;
}
function stagedUpdateStatus() {
  const file = path.join(installation.root, 'pending-update.json');
  try {
    if (!fs.existsSync(file)) return {};
    const pending = privateJson(file);
    if (pending.kind !== 'aglit-cli-pending-update-v1' || pending.activation !== 'next-launch') return {};
    const waiting = pending.waiting && typeof pending.waiting.reason === 'string' && Number.isFinite(Date.parse(pending.waiting.since)) ? pending.waiting : null;
    return {stagedRuntimeVersion: pending.runtimeVersion,
      stagedUpdate: waiting ? stagedWaitMessage(waiting) : 'update staged for the next Desktop launch'};
  } catch { return {}; }
}
function verifiedSeparateMacProcess(pid, executable) {
  try {
    const identity = () => execFileSync('/bin/ps', ['-ww', '-p', String(pid), '-o', 'pid=,ppid=,uid=,lstart=,comm='], {encoding: 'utf8', timeout: 5000, maxBuffer: 8192}).trim();
    const before = identity(), fields = before.split(/\s+/);
    if (fields[0] !== String(pid) || fields[2] !== String(process.getuid()) || fields.slice(8).join(' ') !== executable) return false;
    const args = execFileSync('/bin/ps', ['-ww', '-p', String(pid), '-o', 'command='], {encoding: 'utf8', timeout: 5000, maxBuffer: 16384}).trim();
    if (/(?:^|\s)--computer-use(?:\s|=|$)/.test(args)) return false;
    const profile = fs.realpathSync(installation.profile);
    const rows = execFileSync('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-Fn'], {encoding: 'utf8', timeout: 5000, maxBuffer: 2 * 1024**2}).trim().split('\n');
    if (rows[0] !== 'p' + pid) return false;
    const opened = rows.filter(row => row.startsWith('n')).map(row => row.slice(1));
    const scoped = opened.filter(file => file === profile || file.startsWith(profile + path.sep));

    // Chrome can keep the original signed executable alive in Node mode after
    // Desktop quits. Exclude only the exact registered browser transport.
    const browser = path.join(profile, 'open-browser-use');
    const helper = path.resolve(executable, '../../Resources/chrome-extension/open-browser-use-native-host.cjs');
    const prefix = executable + ' ' + helper + ' ' + profile + ' ';
    if (args.startsWith(prefix)) {
      const match = /^([a-p]{32}) chrome-extension:\/\/\1\/$/.exec(args.slice(prefix.length));
      if (!match || fs.realpathSync(helper) !== helper || fs.realpathSync(browser) !== browser ||
          !scoped.includes(browser) || scoped.some(file => file !== browser && !file.startsWith(browser + path.sep))) return false;
      const connection = privateJson(path.join(browser, 'connection.json'));
      return connection.version === 1 && connection.pid === pid && connection.browserPid === Number(fields[1]) &&
        connection.extensionId === match[1] && /^ai\.aglit\.browser_use(?:\.staging)?$/.test(connection.nativeHost) && identity() === before;
    }

    const database = path.join(os.homedir(), 'Library/Application Support/Aglit AI/storage-v2.sqlite');
    const stat = fs.lstatSync(database);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid() || fs.realpathSync(database) !== database || database.startsWith(profile + path.sep)) return false;
    // Unknown/starting apps and Computer Use launches still hold activation.
    return opened.includes(database) && scoped.length === 0 && identity() === before;
  } catch { return false; }
}
function runtimeStopped(installed) {
  installation.canonical(installed.executable);
  if (process.platform === 'darwin') {
    const output = execFileSync('/bin/ps', ['-axo', 'pid=,uid=,comm='], {encoding: 'utf8', timeout: 15000, maxBuffer: 8 * 1024 ** 2});
    const lines = output.trim().split('\n'); need(lines.length > 1, 'Native process inventory unavailable');
    return !lines.some(line => {
      const found = /^\s*(\d+)\s+(-?\d+)\s+(.+)$/.exec(line); need(found, 'Native process inventory is incomplete');
      return found[3].trim() === installed.executable &&
        (found[2] !== String(process.getuid()) || !verifiedSeparateMacProcess(Number(found[1]), installed.executable));
    });
  }
  if (process.platform === 'win32') {
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const script = '$ErrorActionPreference="Stop";$name=[IO.Path]::GetFileName($env:AGLIT_EXPECTED_RUNTIME);$rows=@(Get-CimInstance Win32_Process|Where-Object{$_.Name -eq $name});$unknown=@($rows|Where-Object{![bool]$_.ExecutablePath});$matches=@($rows|Where-Object{$_.ExecutablePath -eq $env:AGLIT_EXPECTED_RUNTIME});@{stopped=($unknown.Count -eq 0 -and $matches.Count -eq 0)}|ConvertTo-Json -Compress';
    const output = execFileSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {encoding: 'utf8', timeout: WINDOWS_POWERSHELL_TIMEOUT_MS, maxBuffer: 65536, windowsHide: true, env: {...process.env, PSModulePath:path.join(path.dirname(powershell),'Modules'), AGLIT_EXPECTED_RUNTIME: installed.executable}});
    return JSON.parse(output).stopped === true;
  }
  if (process.platform === 'linux') {
    // /proc/<pid>/exe names the exact binary; a replaced file reads "<path> (deleted)".
    for (const entry of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(entry)) continue;
      let executable;
      try { executable = fs.readlinkSync('/proc/' + entry + '/exe'); } catch { continue; }
      if (executable === installed.executable || executable === installed.executable + ' (deleted)') return false;
    }
    return true;
  }
  throw Error('Native process ownership proof unavailable');
}
// Restarting Desktop restarts its Windows guests, and a guest can be a
// Production VM (Eglit hosts one). An update must never restart a running guest,
// idle or not: hold for every running engine of this Desktop.
function guestRestartHold(installed, desktopPid) {
  if (!Number.isSafeInteger(desktopPid) || desktopPid <= 0) return 'VM activity to be confirmed';
  if (process.platform === 'darwin') {
    // The VZ service itself is reparented to launchd. Its store-vm-engine
    // controller is a direct child of the exact Desktop asked to retire.
    try {
      const rows = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,comm='], {
        encoding: 'utf8', timeout: 15000, maxBuffer: 8 * 1024 ** 2,
      }).trim().split('\n');
      let foundDesktop = false;
      for (const row of rows) {
        const processRow = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(row);
        if (!processRow) return 'macOS VM activity to be confirmed';
        const [, pid, parent, executable] = processRow;
        if (Number(parent) === desktopPid && ['store-vm-engine', 'tart'].includes(path.basename(executable.trim())))
          return 'the running macOS VM to stop';
        if (Number(pid) === desktopPid) foundDesktop = executable.trim() === installed.executable;
      }
      return foundDesktop ? null : 'macOS VM activity to be confirmed';
    } catch { return 'macOS VM activity to be confirmed'; }
  }
  // Linux Desktop hosts no local guests.
  if (process.platform === 'linux') return null;
  if (process.platform !== 'win32') return 'VM activity to be confirmed';
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const script = `$ErrorActionPreference = 'Stop'
    $owner = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $env:AGLIT_DESKTOP_PID)
    if (!$owner -or $owner.ExecutablePath -ne $env:AGLIT_DESKTOP_EXE) { 'unknown'; return }
    $engines = @(Get-CimInstance Win32_Process -Filter "Name='openvmm.exe'")
    if (@($engines | Where-Object { $_.ParentProcessId -eq [int]$env:AGLIT_DESKTOP_PID -or $_.ExecutablePath -eq $env:AGLIT_GUEST_ENGINE }).Count) { 'active' }
    elseif (@($engines | Where-Object { !$_.ExecutablePath }).Count) { 'unknown' }
    else { 'clear' }`;
  try {
    const state = execFileSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', timeout: WINDOWS_POWERSHELL_TIMEOUT_MS, maxBuffer: 65536, windowsHide: true,
      env: {...process.env, PSModulePath: path.join(path.dirname(powershell), 'Modules'), AGLIT_DESKTOP_PID: String(desktopPid),
        AGLIT_DESKTOP_EXE: installed.executable, AGLIT_GUEST_ENGINE: path.join(path.dirname(installed.executable), 'resources', 'windows-openvmm', 'openvmm.exe')},
    }).trim();
    if (state === 'clear') return null;
    if (state === 'active') return 'the running Windows VM to stop';
  } catch {}
  return 'Windows VM activity to be confirmed';
}
function rememberStatus(value) {
  need(value?.running && Number.isSafeInteger(value.pid) && typeof value.deviceId === 'string' && value.deviceId.length > 0 &&
    (value.email === null || typeof value.email === 'string') && typeof value.enabled === 'boolean', 'Current runtime identity is incomplete');
  const saved = {kind: 'aglit-cli-runtime-status-v1', version: value.version, deviceId: value.deviceId, email: value.email,
    enabled: value.enabled, provider: value.provider, mode: value.mode, pid: value.pid};
  writeJson(path.join(installation.root, 'last-runtime-status.json'), saved); return saved;
}
function offlineStatus(installed) {
  const previous = path.join(installation.root, 'last-runtime-status.json');
  if (fs.existsSync(previous)) { const value = privateJson(previous); need(value.kind === 'aglit-cli-runtime-status-v1' && value.version === installed.version, 'Previous runtime identity is unavailable'); return value; }
  // A never-enrolled legacy installation can migrate without reading any auth
  // files. Existing registered profiles require an authenticated prior status.
  const file = path.join(installation.profile, 'system-settings.json');
  const value = privateJson(file).settings;
  need(value && value.enableAnywhereAccess === false && typeof value.remoteAccessDeviceId === 'string' && !value.providerSettings?.chatProvider,
    'Start the existing Desktop and run aglit status, then quit it normally before the first npm update');
  return {deviceId: value.remoteAccessDeviceId, email: null, enabled: false, provider: null, mode: 'headless'};
}
// The full status also reads remote access, SSH tunnels and permissions. Right
// after an update launch those wait on the network: about one launch in ten
// answered 10-12 s late (Brian, Miki and Mike, 2026-12-12/13) while chats waited
// for the acceptance. Continuity needs only local fields. A runtime that
// predates the field answers with a rejection; then read the full status.
let continuityStatusRejections = 0;
async function candidateStatus(config) {
  if (continuityStatusRejections < 3) {
    try { return await control(config, 'status', {continuity: 'true'}); }
    catch (error) {
      // A starting runtime has no socket yet (error.code) or drops the
      // connection ('Native ...'); only an answered rejection counts.
      const message = String(error?.message || '');
      if (!error?.code && !/^(Native |Private native )/.test(message)) continuityStatusRejections++;
      if (continuityStatusRejections < 3) throw error;
    }
  }
  return control(config, 'status');
}
function continuity(value, original, runtime) {
  return value?.running && value.version === runtime.version && value.deviceId === original.deviceId && value.email === original.email &&
    value.enabled === original.enabled && value.provider === original.provider;
}
function parentPid(pid) {
  try {
    let output;
    if (process.platform === 'win32') {
      const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
      output = execFileSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
        '$ErrorActionPreference="Stop";(Get-CimInstance Win32_Process -Filter ("ProcessId=" + [int]$env:AGLIT_EXPECTED_PID)).ParentProcessId'],
        {encoding: 'utf8', timeout: WINDOWS_POWERSHELL_TIMEOUT_MS, maxBuffer: 65536, windowsHide: true, env: {...process.env, PSModulePath: path.join(path.dirname(powershell), 'Modules'), AGLIT_EXPECTED_PID: String(pid)}});
    } else output = execFileSync('/bin/ps', ['-o', 'ppid=', '-p', String(pid)], {encoding: 'utf8', timeout: 5000, maxBuffer: 8192});
    const value = Number(output.trim());
    return /^\d+$/.test(output.trim()) && Number.isSafeInteger(value) && value > 1 ? value : null;
  } catch { return null; }
}
// Which process answers `status` for the runtime this CLI just launched. Physical
// Computer Use answers from the launched process itself. A mini computer launches
// its supervisor, and the control socket is answered by the generation that
// supervisor starts, so the two pids never match: comparing them reported every
// healthy mini computer update as a continuity failure. Accept the answering
// process only when the OS shows it descends from this exact launch.
function launchedOccurrence(pid, launched) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  if (pid === launched.pid) return true;
  if (!installation.miniComputer) return false;
  for (let current = pid, depth = 0; depth < 4; depth++) {
    current = parentPid(current);
    if (current === null) return false;
    if (current === launched.pid) return true;
  }
  return false;
}
function activationHold(runtime, original) {
  return {kind: 'aglit-computer-use-update-activation-v1', root: installation.root, profile: installation.profile,
    ...runtime, deviceId: original.deviceId, email: original.email, enabled: original.enabled, provider: original.provider};
}
function removeHold(runtime) {
  const file = path.join(installation.root, 'update-activation.json'); if (!fs.existsSync(file)) return;
  const hold = privateJson(file);
  need(hold.kind === 'aglit-computer-use-update-activation-v1' && hold.executable === runtime.executable && hold.version === runtime.version &&
    hold.sha256 === runtime.sha256 && hold.sourceCommit === runtime.sourceCommit && hold.root === installation.root && hold.profile === installation.profile, 'Candidate activation hold changed');
  fs.unlinkSync(file);
}
async function acceptCandidate(config, pid, runtime, original) {
  const version = runtime.version;
  // The native contract makes this action idempotent for one running occurrence.
  // Retry only this explicit acknowledgement, never general mutation commands.
  let result;
  for (let attempt = 0; attempt < 2; attempt++) {
    try { result = await control(config, 'update-accept'); break; }
    catch (error) {
      if (attempt === 1) {
        // Published runtimes before this native acknowledgement can finish a
        // signed-out migration only. An active account still requires its native
        // continuity acknowledgement; never accept a lost or changed identity.
        if (error.message !== 'Unknown Computer Use command or field' || original.email !== null || original.enabled !== false) throw error;
        const observed = await control(config, 'status');
        need(observed.pid === pid && observed.connected === false && continuity(observed, original, runtime), 'Signed-out migration continuity differs');
        const hold = privateJson(path.join(installation.root, 'update-activation.json'));
        need(JSON.stringify(hold) === JSON.stringify(activationHold(runtime, original)), 'Signed-out migration hold differs');
        installation.verifyRuntime(runtime.executable, runtime);
        removeHold(runtime);
        return {accepted: true, pid, version, legacySignedOut: true};
      }
      await delay(250);
    }
  }
  need(result?.accepted === true && result.pid === pid && result.version === version, 'Updated runtime did not accept its continuity hold');
  return result;
}
function clearFailedPending(runtime) {
  const pending = path.join(installation.root, 'pending-update.json');
  if (!fs.existsSync(pending)) return;
  const staged = privateJson(pending);
  if (staged.runtime?.sha256 === runtime.sha256 && staged.runtime.executable === runtime.executable)
    fs.unlinkSync(pending);
}
async function recoverActivation(ownedLock = false) {
  const file = path.join(installation.root, 'update-transaction.json');
  if (!fs.existsSync(file)) {
    const pendingFile = path.join(installation.root, 'pending-update.json');
    if (!ownedLock && fs.existsSync(pendingFile)) {
      const prepared = privateJson(pendingFile), installed = installation.readInstallation();
      if (prepared.kind === 'aglit-cli-pending-update-v1' && prepared.activation === 'next-launch' &&
          prepared.previousArchive === installed.sha256 && runtimeStopped(installed)) {
        const unlock = lock(path.join(installation.root, 'updating.lock'));
        if (!unlock) return {recovered: false, updating: true};
        try {
          const policy = settings();
          const fresh = privateJson(pendingFile), current = installation.readInstallation();
          if (fresh.previousArchive !== current.sha256 || fresh.activation !== 'next-launch' ||
              fresh.policy?.channel !== policy.channel || fresh.policy.revision !== policy.revision && !policy.automatic)
            return {recovered: false};
          return await activatePreparedUpdate({prepared: fresh, installed: current, cli: {version: fresh.cliVersion},
            cancelled: () => need(!fs.existsSync(path.join(installation.root, 'updater-stop.json')), 'Update cancelled before launch'),
            selected: policy.channel, policy});
        } finally { unlock(); }
      }
    }
    return {recovered: false};
  }
  need(!installation.isElevatedWindows(), 'Run aglit update from a non-elevated Windows terminal to recover the interrupted Desktop update.');
  const unlock = ownedLock ? () => {} : lock(path.join(installation.root, 'updating.lock')); if (!unlock) return {recovered: false, updating: true};
  try {
    const tx = privateJson(file), current = installation.readInstallation();
    need(tx.kind === 'aglit-cli-activation-recovery-v1' && tx.previous.root === installation.root && tx.previous.profile === installation.profile &&
      tx.runtime.executable.startsWith(path.join(installation.root, 'runtimes') + path.sep), 'Interrupted update recovery binding differs');
    validatePointer(tx.candidate); if (tx.previousCli.current) validatePointer(tx.previousCli.current);
    const holdFile = path.join(installation.root, 'update-activation.json');
    const policy = settings();
    const cancelled = tx.policy && (policy.channel !== tx.policy.channel || policy.revision !== tx.policy.revision && !policy.automatic);
    if (current.sha256 === tx.runtime.sha256 && current.executable === tx.runtime.executable) {
      let launched = null, measured = null;
      if (!cancelled && runtimeStopped(current)) { writeJson(holdFile, activationHold(tx.runtime, tx.original)); launched = installation.start(); }
      const deadline = Date.now() + 120000, config = path.join(installation.profile, 'ipc/sdk-ipc.json');
      if (!cancelled) do {
        try { const value = await control(config, 'status'); if (continuity(value, tx.original, tx.runtime) && (!launched || launchedOccurrence(value.pid, launched))) { measured = value; break; } }
        catch { /* Account/provider restore may still be in flight. */ }
        await delay(250);
      } while (Date.now() < deadline && !runtimeStopped(current));
      if (measured) {
        if (fs.existsSync(holdFile)) { await acceptCandidate(config, measured.pid, tx.runtime, tx.original); }
        fs.unlinkSync(file); const pending = path.join(installation.root, 'pending-update.json'); if (fs.existsSync(pending)) fs.unlinkSync(pending);
        return {recovered: true, accepted: true, runtimePid: measured.pid};
      }
      // Recovery does not own a running candidate's chats either. Keep its
      // transaction and original profile until normal exit permits rollback.
      if (!runtimeStopped(current)) return {recovered: false, recoveryPending: true, reason: 'candidate-running'};
      need(runtimeStopped(current), 'Candidate process remains active; recovery preserved');
    } else {
      need(current.sha256 === tx.previous.sha256 && current.executable === tx.previous.executable, 'Installation changed outside interrupted update');
      if (!fs.existsSync(holdFile)) {
        if (tx.retirementRequested) {
          if (!runtimeStopped(tx.previous)) {
            try { await control(path.join(installation.profile, 'ipc/sdk-ipc.json'), 'status'); }
            catch {
              const deadline = Date.now() + 30000; while (!runtimeStopped(tx.previous) && Date.now() < deadline) await delay(500);
              need(runtimeStopped(tx.previous), 'Previous runtime is still retiring; profile preserved');
            }
          }
          if (runtimeStopped(tx.previous)) installation.start();
        }
        fs.unlinkSync(file); return {recovered: true, activated: false};
      }
      need(runtimeStopped({...current, ...tx.runtime}), 'Interrupted candidate process is still active');
    }
    removeHold(tx.runtime);
    writeJson(path.join(installation.root, 'installation.json'), tx.previous); savePointer(tx.previousCli); writeStartup();
    if (runtimeStopped(tx.previous)) installation.start();
    if (current.sha256 === tx.runtime.sha256 && !cancelled) writeJson(path.join(installation.root, 'update-recovery.json'), {...tx, rolledBack: true});
    clearFailedPending(tx.runtime);
    fs.unlinkSync(file);
    return {recovered: true, rolledBack: true};
  } finally { unlock(); }
}
function collectSoftwareRetention() {
  let retention;
  try {
    retention = require('./software-retention.cjs');
    if (process.platform === 'darwin' &&
        !fs.existsSync(path.join(installation.root, 'update-transaction.json')) &&
        !fs.existsSync(path.join(installation.root, 'update-activation.json'))) {
      const selected = state();
      // The selected CLI is running. The Desktop transaction retains its own
      // rollback inputs until acceptance, and native readers still pin old CLI files.
      if (selected.previous && selected.current && ownPackage === packageDirectory(selected.current.directory))
        savePointer({...selected, previous: null});
    }
    const result = retention.prune(installation.root);
    if (!result.rows) return {status: 'deferred', reason: result.reason};
    return {status: 'checked', removed: result.rows.filter(row => row.disposition === 'removed').length};
  } catch (error) {
    const reason = retention?.cleanupFailureReason(error) ?? 'Retention module unavailable';
    console.warn(`Aglit software cleanup did not complete: ${reason}.`);
    return {status: 'failed', reason};
  }
}

// Automatic updates retry every minute. Avoid unpacking over a live build
// on a tight Staging Mac. The build can also see our updating.lock.
function stagingBuildDeferral() {
  if (process.platform !== 'darwin' || installation.environment.name !== 'staging') return;
  try {
    const disk = fs.statfsSync(installation.root);
    if (disk.bavail * disk.bsize >= 18e9) return;
    const root = path.join(os.homedir(), '.aglit-ai/deploy/aglit-ai/.deploy-locks/build-invocations');
    // Build heartbeats are advisory, not private updater records. Never act
    // on a stale PID, another host, or a path redirected outside this tree.
    if (fs.existsSync(root)) for (const entry of fs.readdirSync(root, {withFileTypes:true})) {
      if (!entry.isDirectory()) continue;
      try {
        const file = path.join(root, entry.name, 'build.lease/owner.json');
        if (fs.realpathSync(file) !== file) continue;
        const stat = fs.statSync(file);
        if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o022 || stat.size > 65536) continue;
        const owner = JSON.parse(fs.readFileSync(file, 'utf8'));
        const age = Date.now() - Date.parse(owner.heartbeatAt);
        if (owner.family !== 'build' || owner.hostname !== os.hostname() || !(age >= 0 && age < 90000) ||
            !Number.isSafeInteger(owner.pid) || owner.pid <= 1 || !live(owner.pid)) continue;
        if (owner.label === 'mobile-pipeline-android') return 'android-build-in-progress';
        if (['public-api-build', 'public-api-staging-build', 'web-app-build'].includes(owner.label)) return 'build-in-progress';
      } catch { /* A lease can close during this scan. */ }
    }
  } catch { /* Older runners may have only the preparation pool. */ }
  try {
    const pool = path.join(os.homedir(), '.aglit-ai/pipelines/cache/mobile-preparations/staging-android');
    for (const name of fs.readdirSync(pool)) {
      if (!/^[a-f0-9]{64}[.]json$/.test(name)) continue;
      try {
        const row = privateJson(path.join(pool, name));
        if (row.pool === 'staging-android' && ['preparing', 'prepared'].includes(row.status) &&
            Date.now() - row.createdAt < 60 * 60 * 1000 && // A dead preparation can outlive its PID.
            Number.isSafeInteger(row.ownerPid) && row.ownerPid > 1 && live(row.ownerPid)) return 'android-build-in-progress';
      } catch { /* The slot may have closed. */ }
    }
  } catch { /* Most devices have no build pool. */ }
}

// A Windows CLI release can advance while still pinning the same Desktop.
// Bind only an updater-owned pending tree to the exact verified registry input.
// This checks for changes across CLI handoffs. It never replaces publisher verification.
function windowsPendingDigest(installed, selected, offer, runtime) {
  return sha(JSON.stringify([installed.executable, installed.sha256, installed.sourceCommit, selected,
    offer.version, offer.dist.integrity, runtime, installation.runtimeTreeHash(path.dirname(runtime.executable))]));
}
function rebindWindowsPending(prepared, installed, selected, cli, offer) {
  const {runtime, candidate, windowsPendingSha256} = prepared;
  if (process.platform !== 'win32' || !windowsPendingSha256 || cli.aglitCliVendorBundle !== 1 ||
      runtime?.windowsSigningPolicy !== 'signed' || runtime.version !== prepared.runtimeVersion ||
      !candidate?.integrity || candidate.version !== prepared.cliVersion ||
      compareVersions(cli.version, prepared.cliVersion) <= 0 ||
      (prepared.policy && prepared.policy.channel !== selected)) return null;
  const current = state().current;
  if (current?.version !== cli.version || current.integrity !== cli.dist.integrity) return null;
  const generation = path.dirname(path.dirname(runtime.executable));
  if (path.dirname(generation) !== path.join(installation.root, 'runtimes') ||
      runtime.executable !== path.join(generation, 'runtime', installation.environment.productName + '.exe') ||
      runtime.executable === installed.executable) return null;
  validatePointer(candidate);
  const {runtimePin} = require('./environment.cjs');
  if (runtimePin(cli, 'win32-x64') !== offer.version) return null;
  for (const pointer of [candidate, current]) {
    const manifest = privateJson(path.join(packageDirectory(pointer.directory), 'package.json'));
    if (manifest.name !== '@aglit-ai/cli' || manifest.aglitCliVendorBundle !== 1 || manifest.version !== pointer.version ||
        runtimePin(manifest, 'win32-x64') !== offer.version) return null;
  }
  if (windowsPendingDigest(installed, selected, offer, runtime) !== windowsPendingSha256) return null;
  installation.verifyRuntime(runtime.executable, runtime);
  return {...prepared, cliVersion: cli.version, candidate: current};
}

async function update({check = false, channel, cliFirst = false, beforeDesktopStart = false} = {}) {
  // Recursive Windows removal can take minutes per old runtime. Let the normal
  // update worker collect after Desktop starts, including on registry errors.
  const retain = beforeDesktopStart && process.platform === 'win32'
    ? () => ({status: 'deferred', reason: 'desktop-starting'})
    : collectSoftwareRetention;
  need(channel === undefined || channels.includes(channel), 'Update channel must be latest, embedded or staging');
  if (check) {
    const current = state(), latest = await offers(channel || current.channel);
    const installed = fs.existsSync(path.join(installation.root, 'installation.json')) ? installation.readInstallation() : null;
    return {channel: channel || current.channel, version: current.current?.version || identity.version, availableVersion: latest.cli.version,
      runtimeVersion: installed?.version || null, availableRuntimeVersion: runtimeVersion(latest.runtime),
      updateAvailable: compareVersions(latest.cli.version, current.current?.version || identity.version) > 0 || Boolean(installed && compareVersions(runtimeVersion(latest.runtime), installed.version) > 0),
      automatic: current.automatic, ...(installed ? updateDiskStatus() : {})};
  }
  installation.readInstallation();
  const unlock = lock(path.join(installation.root, 'updating.lock')); if (!unlock) return {updated: false, updating: true};
  try {
    const recovery = await recoverActivation(true);
    if (recovery.recoveryPending || recovery.rolledBack)
      return {updated: false, deferred: true, reason: recovery.reason || 'previous-runtime-restored'};
    initialize(channel);
    const value = state(), policy = settings(), installed = installation.readInstallation();
    const selected = value.channel, latestCli = await offeredCli(selected), currentVersion = value.current?.version || identity.version;
    const cancelled = () => {
      const current = settings();
      need(!fs.existsSync(path.join(installation.root, 'updater-stop.json')) && current.channel === selected &&
        !(current.revision !== policy.revision && !current.automatic), 'Update cancelled before activation; current profile preserved');
    };
    cancelled();
    const cliAvailable = compareVersions(latestCli.version, currentVersion) > 0;
    const pendingFile = path.join(installation.root, 'pending-update.json');
    // Replacing a VM-held pending record strands the unpacked Desktop. Even
    // the same Desktop needs a fresh unpack on a CLI change if the old worker
    // recorded no tree digest. Allow verified pairs to rebind as usual.
    if (cliFirst && process.platform === 'win32' && fs.existsSync(pendingFile)) {
      const pending = privateJson(pendingFile);
      if (pending.kind === 'aglit-cli-pending-update-v1' && pending.activation === 'next-launch' &&
          pending.previousArchive === installed.sha256 && pending.policy?.channel === selected &&
          pending.waiting?.reason === 'the running Windows VM to stop') {
        const {runtimeCoordinate, runtimePin} = require('./environment.cjs');
        const offered = runtimeCoordinate(runtimePin(latestCli, 'win32-x64'), 'win32-x64');
        const nextCliVersion = cliAvailable ? latestCli.version : currentVersion;
        const cannotRebind = pending.cliVersion !== nextCliVersion && !pending.windowsPendingSha256;
        if ((offered !== pending.runtimeVersion || cannotRebind) && compareVersions(offered, installed.version) > 0) {
          const running = await control(path.join(installation.profile, 'ipc/sdk-ipc.json'), 'status');
          if (running?.version !== installed.version || guestRestartHold(installed, running.pid))
            return {updated: false, deferred: true, reason: 'windows-vm-holds-pending-update'};
        }
      }
    }
    if (cliAvailable) {
      await stage(latestCli, path.join(installation.root, 'cli'), null, true, pending => {
        cancelled();
        savePointer({...state(), current: pointer(pending.directory, latestCli, latestCli.dist.integrity), previous: value.current});
      });
      writeStartup();
      // The background worker restarts from the new CLI before attempting Desktop.
      if (cliFirst) return {updated: true, version: latestCli.version, runtimeUpdated: false, softwareRetention: retain()};
    }
    const latestRuntime = await offeredRuntime(latestCli);
    const cli = cliAvailable || latestCli.version === currentVersion ? latestCli : await manifest('@aglit-ai/cli', currentVersion);
    if (compareVersions(runtimeVersion(latestRuntime), installed.version) <= 0)
      return {updated: cliAvailable, version: cli.version, runtimeVersion: installed.version, ...(cliAvailable ? {runtimeUpdated: false} : {}), softwareRetention: retain()};
    // Keep automatic polling for a newer offer without cycling the same
    // failed version. An explicit update can still retry after local repair.
    const recoveryFile = path.join(installation.root, 'update-recovery.json');
    if (cliFirst && fs.existsSync(recoveryFile)) {
      const failed = privateJson(recoveryFile);
      if (failed.rolledBack && failed.switched !== false && failed.previous?.sha256 === installed.sha256 &&
          failed.policy?.channel === selected && failed.runtime?.version === runtimeVersion(latestRuntime))
        return {updated: false, deferred: true, reason: 'runtime-previously-rolled-back'};
    }
    let prepared = fs.existsSync(pendingFile) ? privateJson(pendingFile) : null;
    // A newer build replaces the staged record while the same installed Desktop is
    // still held. Carry the wait over so "since" names when the hold began, not
    // when the latest build arrived (Milly: restarted with each of 154 builds).
    const heldWait = prepared?.kind === 'aglit-cli-pending-update-v1' && prepared.previousArchive === installed.sha256 &&
      typeof prepared.waiting?.reason === 'string' && Number.isFinite(Date.parse(prepared.waiting.since)) ? prepared.waiting : null;
    if (prepared && (prepared.kind !== 'aglit-cli-pending-update-v1' || prepared.runtimeVersion !== runtimeVersion(latestRuntime) || prepared.previousArchive !== installed.sha256)) prepared = null;
    if (prepared && prepared.cliVersion !== cli.version) {
      const rebound = rebindWindowsPending(prepared, installed, selected, cli, latestRuntime);
      if (rebound) {
        cancelled();
        const active = installation.readInstallation();
        need(!fs.existsSync(path.join(installation.root, 'update-transaction.json')) &&
          !fs.existsSync(path.join(installation.root, 'update-activation.json')) &&
          JSON.stringify(privateJson(pendingFile)) === JSON.stringify(prepared) &&
          active.sha256 === installed.sha256 && active.executable === installed.executable && active.sourceCommit === installed.sourceCommit &&
          JSON.stringify(state().current) === JSON.stringify(rebound.candidate), 'Pending update selection changed');
        writeJson(pendingFile, rebound);
      }
      prepared = rebound;
    }
    if (!prepared) {
      const deferral = cliFirst && stagingBuildDeferral();
      if (deferral) return {updated: false, deferred: true, reason: deferral};
      await stage(cli, path.join(installation.root, 'cli'), latestRuntime, false, async pending => {
        cancelled();
        const candidate = pointer(pending.directory, cli, cli.dist.integrity);
        const bundle = installation.embeddedRelease(installation.nativePlatform(), pending.packageDirectory, pending.runtimeDirectory);
        need(bundle && compareVersions(bundle.release.version, installed.version) > 0, 'Desktop update would not advance this computer');
        const generations = path.join(installation.root, 'runtimes'); fs.mkdirSync(generations, {recursive: true, mode: 0o700});
        await require('./staging-directory.cjs').withStagingDirectory(generations, bundle.release.version + '-', async generation => {
          const runtime = await installation.stageRuntime(bundle, path.join(generation, 'runtime'),
            installed.windowsSigningPolicy === 'unsigned-user-accepted', pending.releaseDownload);
          cancelled();
          const staged = {kind: 'aglit-cli-pending-update-v1', cliVersion: cli.version, runtimeVersion: runtime.version, previousArchive: installed.sha256, candidate, runtime, ...(heldWait ? {waiting: heldWait} : {})};
          if (process.platform === 'win32' && cli.aglitCliVendorBundle === 1 && runtime.windowsSigningPolicy === 'signed') {
            try { staged.windowsPendingSha256 = windowsPendingDigest(installed, selected, latestRuntime, runtime); }
            catch { /* Trees outside the hashing limits remain ineligible for reuse. */ }
            cancelled();
          }
          writeJson(pendingFile, staged);
          prepared = staged;
        });
      }, {temporaryRuntime: ['staging', 'production'].includes(installation.environment.name)});
    }
    const result = await activatePreparedUpdate({prepared, installed, cli, cancelled, selected, policy, retain});
    return cliAvailable && result.deferred ? {...result, updated: true, version: cli.version, runtimeUpdated: false} : result;
  } catch (error) {
    // Background and explicit attempts still collect on a deferred update.
    retain(); throw error;
  } finally {
    // An elevated (e.g. Windows OpenSSH) update must not leave Administrators-owned files.
    try { installation.restoreWindowsUserOwnership(); } finally { unlock(); }
  }
}
// Registry and owned local builds share the same native handoff, continuity
// acknowledgement and rollback transaction. Local activation publishes nothing.
async function activatePreparedUpdate({prepared, installed, cli, cancelled, selected, policy, retain = collectSoftwareRetention}) {
    need(!installation.isElevatedWindows(), 'The Desktop update is staged. Run aglit update from a non-elevated Windows terminal to apply it.');
    const pendingFile = path.join(installation.root, 'pending-update.json');
    const {candidate, runtime} = prepared; validatePointer(candidate);
    need(runtime.executable.startsWith(path.join(installation.root, 'runtimes') + path.sep), 'Invalid staged Desktop generation');
    installation.canonical(runtime.executable);
    // A running guest holds the restart. Re-check that hold before the
    // multi-minute preparation (signature check, cache and execution warm-up),
    // which otherwise repeated every retry on a busy build host for nothing.
    // The same goes for a wait the Desktop itself reports before it is asked to
    // quit (a live tool approval, a VM it is starting): on Agle 321 of 505
    // preparations were for restarts the Desktop then deferred. Pipeline waits
    // are only known to update-prepare, so those still prepare.
    if (prepared.activation === 'next-launch' && typeof prepared.waiting?.reason === 'string') {
      const config = path.join(installation.profile, 'ipc/sdk-ipc.json');
      const running = await control(config, 'status').catch(() => null);
      let held = false;
      if (Number.isSafeInteger(running?.pid) && running.version === installed.version) {
        if (['the running Windows VM to stop', 'the running macOS VM to stop'].includes(prepared.waiting.reason))
          held = guestRestartHold(installed, running.pid) === prepared.waiting.reason;
        else {
          const ready = await control(config, 'update-status').catch(() => null);
          // The reason update-prepare gives for the same busy state.
          held = ready?.busy === true && ready.pid === running.pid &&
            (ready.busyReason ?? 'the VM to stop or its state to be confirmed') === prepared.waiting.reason;
        }
      }
      if (held) {
        return {updated: false, version: cli.version, runtimeUpdated: false, runtimeStaged: true,
          availableRuntimeVersion: runtime.version, activation: 'next-launch', runtimePid: running.pid,
          stagedUpdate: stagedWaitMessage(prepared.waiting), softwareRetention: retain()};
      }
    }
    const timing = require('./update-timing.cjs')(installation.root, installed, runtime);
    timing.mark('preparationEntered');
    let launched = null, switched = false, oldRetired = false, accepted = false, replacement = null;
    try {
    let preparedRuntime;
    try {
      preparedRuntime = await require('./runtime-preparation.cjs').prepare(runtime.executable, runtime, installation.verifyRuntime, timing.mark);
    } catch (error) { timing.finish('preparation-failed'); throw error; }
    cancelled();
    const config = path.join(installation.profile, 'ipc/sdk-ipc.json');
    let original;
    try { original = rememberStatus(await control(config, 'status')); }
    catch { need(runtimeStopped(installed), 'Desktop is running but unavailable; stop it normally before updating'); original = offlineStatus(installed); }
    // A signed-out Desktop still updates. Continuity below and the native
    // update-accept compare the same identity (email null stays null), so the
    // update can neither sign anyone in nor carry a changed account across.
    const transaction = path.join(installation.root, 'update-transaction.json');
    const activation = path.join(installation.root, 'update-activation.json');
    const before = {kind: 'aglit-cli-activation-recovery-v1', previous: installed, previousCli: {current: state().current, previous: state().previous}, candidate, runtime, original, policy: {channel: selected, revision: policy.revision, automatic: policy.automatic}};
    writeJson(transaction, before);
    const stageForNextLaunch = (busy = null) => {
      fs.unlinkSync(transaction);
      const newlyStaged = prepared.activation !== 'next-launch';
      // Keep the first time this reason was seen; a new reason restarts the clock.
      const reason = busy ? String(busy.busyReason || 'the running Desktop to finish its work').replace(/\s+/g, ' ').slice(0, 200) : null;
      const previous = prepared.waiting?.reason === reason && Number.isFinite(Date.parse(prepared.waiting.since)) ? prepared.waiting : null;
      const waiting = reason ? {...(previous || {reason, since: Number.isFinite(Date.parse(busy.busySince)) ? busy.busySince : new Date().toISOString()})} : null;
      // updater.log: once per reason, and once when the wait becomes blocked.
      const message = waiting && stagedWaitMessage(waiting), blocked = Boolean(message?.startsWith('update blocked'));
      if (waiting && (!previous || blocked && !previous.blocked)) {
        process.stderr.write('Aglit ' + message + ' (Desktop ' + runtime.version + '); retrying without a forced restart.\n');
        if (blocked) waiting.blocked = true;
      }
      const {waiting: _prior, ...rest} = prepared;
      writeJson(pendingFile, {...rest, ...(waiting ? {waiting} : {}), activation: 'next-launch', policy: {channel: selected, revision: policy.revision, automatic: policy.automatic}});
      const current = state();
      if (candidate.directory !== current.current?.directory || candidate.sha256 !== current.current?.sha256) {
        savePointer({...current, current: candidate, previous: current.current});
        writeStartup();
      }
      return {updated: newlyStaged, version: cli.version, runtimeUpdated: false,
        runtimeStaged: true, availableRuntimeVersion: runtime.version, activation: 'next-launch', runtimePid: original.pid,
        ...(message ? {stagedUpdate: message} : {}), softwareRetention: retain()};
    };
    try {
      cancelled();
      if (!runtimeStopped(installed)) {
        need(Number.isSafeInteger(original.pid) && original.pid > 0 && original.version === installed.version,
          'Authenticated installed runtime identity required before restart');
        // Builds older than the update handoff do not answer update-status.
        const ready = await control(config, 'update-status').catch(() => null);
        const guestHold = guestRestartHold(installed, original.pid);
        if (guestHold) return stageForNextLaunch({busyReason: guestHold});
        if (ready?.restartOnUpdate !== true || ready.pid !== original.pid) {
          // Silence or an old protocol cannot authorize termination of a VM owner.
          return stageForNextLaunch({busyReason: 'a normal Desktop exit or confirmed restart handoff'});
        }
        writeJson(transaction, {...before, retirementRequested: true});
        require('./runtime-preparation.cjs').assertPrepared(preparedRuntime, runtime.executable, runtime);
        timing.mark('prepareSent');
        const closing = await control(config, 'update-prepare');
        // A genuine same-occurrence busy denial stages the existing candidate;
        // it never acknowledges a quit or retires the running Desktop.
        if (closing?.busy === true) {
          need(closing.pid === original.pid && closing.quitting === false,
            'The original Desktop did not confirm a deferred restart');
          return stageForNextLaunch(closing);
        }
        need(closing?.quitting === true && closing.pid === original.pid, 'The original Desktop did not accept the restart');
        timing.mark('quittingAcknowledged');
        // The API and its native controller can continue closing after the
        // app acknowledges the restart. Keep waiting for the original process.
        const deadline = Date.now() + 45_000;
        let stopped = runtimeStopped(installed);
        while (!stopped && Date.now() < deadline) { await delay(250); stopped = runtimeStopped(installed); }
        // The Desktop acknowledged the restart but is still running (a supervised
        // mini computer older than its update-retirement handoff keeps both of
        // its processes). Nothing was switched, so stage the candidate: the next
        // clean start applies it instead of every check timing out here again.
        if (!stopped)
          return stageForNextLaunch({busyReason: 'the running Desktop to exit after its accepted update restart', busySince: new Date().toISOString()});
      }
      // Either branch has just seen the original Desktop stopped. Every check is a
      // full process inventory (on Windows a PowerShell start plus a CIM query) and
      // runs while the computer is down: two more ran here back to back before the
      // one below. That one, after the cancellation check, stays the gate.
      timing.mark('oldProcessGone');
      oldRetired = true; cancelled();
      need(runtimeStopped(installed), 'A legacy Desktop started during activation; update remains staged');
      const authoritative = installation.readInstallation(); need(authoritative.sha256 === installed.sha256 && authoritative.executable === installed.executable, 'Installation changed during update');
      writeJson(path.join(installation.root, 'installation.previous.json'), installed);
      writeJson(activation, activationHold(runtime, original));
      writeJson(path.join(installation.root, 'installation.json'), {...installed, ...runtime}); switched = true;
      timing.mark('installationSwitched');
      if (candidate.directory !== before.previousCli.current?.directory || candidate.sha256 !== before.previousCli.current?.sha256)
        savePointer({...state(), current: candidate, previous: before.previousCli.current});
      writeStartup();
      cancelled(); launched = installation.start({preparedRuntime, onTiming: timing.mark});
      const deadline = Date.now() + 120000;
      do {
        await delay(250);
        try { const current = await candidateStatus(config);
          if (current?.version === runtime.version && launchedOccurrence(current.pid, launched)) {
            timing.mark('firstStatusAnswer');
            timing.pending(['running', 'deviceId', 'email', 'enabled', 'provider'].filter(key =>
              key === 'running' ? !current.running : current[key] !== original[key]));
          }
          if (continuity(current, original, runtime) && launchedOccurrence(current.pid, launched)) { replacement = current; timing.mark('continuityMatched'); break; }
        } catch { /* Allow the replacement account/provider settings to restore. */ }
      } while (live(launched.pid) && Date.now() < deadline);
      need(replacement, 'Updated Desktop continuity did not match before its readiness deadline'); cancelled();
      // The native acknowledgement names the occurrence that answered status.
      await acceptCandidate(config, replacement.pid, runtime, original);
      accepted = true; timing.mark('accept');
      let windowRestored = true;
      if (original.mode === 'headed') { try { await control(config, 'window', {mode: 'headed'}); } catch { windowRestored = false; } }
      try { fs.unlinkSync(pendingFile); fs.unlinkSync(transaction); } catch { /* Accepted runtime stays active; next start settles only metadata. */ }
      return {updated: true, version: cli.version, runtimeUpdated: true, runtimeVersion: runtime.version, runtimePid: replacement.pid, windowRestored, softwareRetention: retain()};
    } catch (error) {
      if (accepted) return {updated: true, version: cli.version, runtimeUpdated: true, runtimeVersion: runtime.version, runtimePid: replacement?.pid ?? launched.pid, recoveryMetadataPending: true};
      // A candidate can be retired only through its own authenticated
      // handoff. Never kill an unproven process or start two profile owners.
      let candidateStopped = runtimeStopped(runtime);
      // The launcher can report exit just before OS process enumeration catches up.
      for (let n = 0; launched && !live(launched.pid) && !candidateStopped && n < 20; n++) {
        await delay(100);
        candidateStopped = runtimeStopped(runtime);
      }
      // Never stop a running candidate to roll back an update. It may already
      // own a resumed chat; retain recovery metadata until its normal exit.
      let restored = false;
      if (candidateStopped && (oldRetired || switched)) {
        try {
          removeHold(runtime);
          writeJson(path.join(installation.root, 'installation.json'), installed); savePointer(before.previousCli); writeStartup();
          if (runtimeStopped(installed)) installation.start();
          if (switched) clearFailedPending(runtime);
          restored = true; if (fs.existsSync(transaction)) fs.unlinkSync(transaction);
        } catch { /* Durable recovery record retains original receipt and CLI. */ }
      }
      writeJson(path.join(installation.root, 'update-recovery.json'), {...before, switched, rolledBack: restored});
      const outcome = restored ? 'Updated Desktop failed; previous runtime restored with the original profile' : 'Update stopped; previous runtime and recovery receipt preserved';
      // Preserve the native failure so recovery can distinguish a retirement
      // denial from a transport timeout or a candidate continuity failure.
      throw new Error(outcome + (typeof error?.message === 'string' ? ': ' + error.message : ''), {cause: error});
    }
    } finally { timing.finish(accepted ? 'accepted' : oldRetired ? 'failed-after-retirement' : 'not-retired'); }
}
async function localBuildBundle(buildReceipt) {
  if (process.platform === 'linux') return localLinuxBuildBundle(buildReceipt);
  need(process.platform === 'darwin', 'Local build installs require macOS or Linux');
  const capsule = path.dirname(buildReceipt), id = path.basename(capsule);
  need(/^[a-f0-9-]{36}$/.test(id) && buildReceipt === path.join(os.homedir(), '.aglit-ai/pipelines/release-artifacts/.package-operations-desktop-app', id, 'built-package-receipt.json'), 'Select the original local build receipt');
  const built = privateJson(buildReceipt), operation = privateJson(path.join(capsule, 'operation.json'));
  need(operation.kind === 'aglit-native-package-build-operation-v1' && operation.packageName === 'desktop-app' && operation.platform === 'mac' && operation.id === id && operation.state === 'built' && operation.builtReceiptSha256 === sha(fs.readFileSync(buildReceipt)) &&
    operation.source === built.source && operation.plannedOutputs?.outputDirectory === built.directory && built.platform === 'mac' && built.windowsSigningPolicy === 'signed' &&
    /^\d+\.\d+\.\d+$/.test(built.version) && /^[a-f0-9]{40}$/.test(built.source), 'Completed original signed build required');
  require('./environment.cjs').assertDescriptor(built.aglitDesktopEnvironment);
  const stem = installation.environment.identity ? 'Aglit.' + installation.environment.name : 'Aglit.AI';
  const zip = built.assets?.find(asset => asset.name === stem + '-' + built.version + '-mac-' + process.arch + '.zip');
  need(zip && Number.isSafeInteger(zip.size) && zip.size > 0 && zip.size <= 2 * 1024 ** 3 && /^[a-f0-9]{64}$/.test(zip.sha256), 'Original signed archive receipt required');
  const archive = path.join(built.directory, zip.name); installation.canonical(archive);
  const archiveStat = fs.lstatSync(archive); need(archiveStat.isFile() && archiveStat.nlink === 1 && archiveStat.size === zip.size, 'Original archive size differs');
  const digest = crypto.createHash('sha512'); for await (const bytes of fs.createReadStream(archive)) digest.update(bytes);
  const asset = {...zip, sha512: digest.digest('base64')};
  return {release: {version: built.version, sourceCommit: built.source, ...(built.aglitDesktopEnvironment ? {aglitDesktopEnvironment: built.aglitDesktopEnvironment} : {})}, asset, chunks: [{...asset, archive}]};
}
// Linux has no OS publisher signature. A local build is admitted by its receipt
// digest (written by packages/desktop-app/scripts/linux/linux-runtime.cjs); the
// installed tree is then pinned by hash and checked before every launch.
async function localLinuxBuildBundle(buildReceipt) {
  const capsule = path.dirname(buildReceipt), id = path.basename(capsule);
  need(/^[a-f0-9-]{36}$/.test(id) && buildReceipt === path.join(os.homedir(), '.aglit-ai/pipelines/release-artifacts/.package-operations-desktop-app', id, 'built-package-receipt.json'), 'Select the original local build receipt');
  const built = privateJson(buildReceipt), operation = privateJson(path.join(capsule, 'operation.json'));
  need(operation.kind === 'aglit-native-package-build-operation-v1' && operation.packageName === 'desktop-app' && operation.platform === 'linux' && operation.id === id && operation.state === 'built' &&
    operation.builtReceiptSha256 === sha(fs.readFileSync(buildReceipt)) && operation.source === built.source && built.platform === 'linux' && built.arch === process.arch &&
    built.linuxIntegrity === 'archive-sha256' && /^\d+\.\d+\.\d+$/.test(built.version) && /^[a-f0-9]{40}$/.test(built.source), 'Completed original Linux build required');
  require('./environment.cjs').assertDescriptor(built.aglitDesktopEnvironment);
  const stem = installation.environment.identity ? 'Aglit.' + installation.environment.name : 'Aglit.AI';
  const zip = built.assets?.find(asset => asset.name === stem + '-' + built.version + '-linux-' + process.arch + '.zip');
  need(zip && Number.isSafeInteger(zip.size) && zip.size > 0 && zip.size <= 2 * 1024 ** 3 && /^[a-f0-9]{64}$/.test(zip.sha256), 'Original Linux archive receipt required');
  const archive = path.join(capsule, zip.name); installation.canonical(archive);
  const archiveStat = fs.lstatSync(archive); need(archiveStat.isFile() && archiveStat.nlink === 1 && archiveStat.size === zip.size, 'Original archive size differs');
  const digest = crypto.createHash('sha512'); for await (const bytes of fs.createReadStream(archive)) digest.update(bytes);
  const asset = {...zip, sha512: digest.digest('base64')};
  return {release: {version: built.version, sourceCommit: built.source, ...(built.aglitDesktopEnvironment ? {aglitDesktopEnvironment: built.aglitDesktopEnvironment} : {})}, asset, chunks: [{...asset, archive}]};
}
async function updateFromBuild(buildReceipt) {
  const bundle = await localBuildBundle(buildReceipt), built = bundle.release;
  const unlock = lock(path.join(installation.root, 'updating.lock')); need(unlock, 'An update is already running');
  try {
    await recoverActivation(true);
    const installed = installation.readInstallation(), current = state(), policy = settings(), selected = current.channel;
    need(current.current && compareVersions(built.version, installed.version) > 0, 'Local build must advance the installed runtime'); validatePointer(current.current);
    const readiness = await control(path.join(installation.profile, 'ipc/sdk-ipc.json'), 'update-status');
    if (!readiness?.supported) return {updated:false, deferred:true, reason:'unsupported-update-handoff', availableRuntimeVersion:built.version};
    const cancelled = () => { const fresh = settings(); need(fresh.channel === selected && !fs.existsSync(path.join(installation.root, 'updater-stop.json')) && !(fresh.revision !== policy.revision && !fresh.automatic), 'Update cancelled before activation'); };
    const generations = path.join(installation.root, 'runtimes'); fs.mkdirSync(generations, {recursive:true, mode:0o700});
    let prepared;
    await require('./staging-directory.cjs').withStagingDirectory(generations, built.version + '-', async generation => {
      const runtime = await installation.stageRuntime(bundle, path.join(generation, 'runtime')); cancelled();
      prepared = {kind:'aglit-cli-pending-update-v1', cliVersion:current.current.version, runtimeVersion:runtime.version, previousArchive:installed.sha256, candidate:current.current, runtime};
      writeJson(path.join(installation.root, 'pending-update.json'), prepared);
    });
    return await activatePreparedUpdate({prepared, installed, cli: {version: current.current.version}, cancelled, selected, policy});
  } finally { try { installation.restoreWindowsUserOwnership(); } finally { unlock(); } }
}

async function stopWorker() {
  if (!fs.existsSync(installation.root)) return;
  installation.privateRoot(); const marker = path.join(installation.root, 'updater-stop.json');
  writeJson(marker, {kind: 'aglit-cli-updater-stop-v1'});
  const file = path.join(installation.root, 'updater-worker.json');
  const deadline = Date.now() + 30000;
  while (fs.existsSync(file) && Date.now() < deadline) {
    const worker = privateJson(file);
    if (!Number.isSafeInteger(worker.pid) || !live(worker.pid)) { fs.unlinkSync(file); break; }
    await delay(250);
  }
  need(!fs.existsSync(file), 'Updater is closing; installation preserved. Retry aglit uninstall.');
  if (fs.existsSync(marker)) fs.unlinkSync(marker);
}
async function prepareUninstall() {
  await stopWorker(); const unlock = lock(path.join(installation.root, 'updating.lock'));
  need(unlock, 'An update is still active; installation preserved. Retry uninstall after it finishes.');
  try { if (!installation.development && !installation.miniComputer) require('./startup.cjs').setStartup({root:installation.root,profile:installation.profile,environment:installation.environment.name,executable:installation.readInstallation().executable},false); } catch (error) { unlock(); throw error; }
  return unlock;
}
// A worker that cannot start must say so: on 2026-12-07 Eglit's Production CLI
// never updated because initialize() threw here and every caller swallowed it.
const workerFailureFile = () => path.join(installation.root, 'updater-worker-failure.json');
function ensureWorker(runtimePid) {
  try {
    // Elevated status calls can observe the user's live updater. They must
    // neither start one nor write a startup failure for an already held lock.
    if (process.platform === 'win32' && !fs.existsSync(path.join(installation.root, 'updater-stop.json')) &&
        workerStatus().running) return;
    startWorker(runtimePid);
    try { fs.rmSync(workerFailureFile(), {force: true}); } catch { /* Cleared next start. */ }
  } catch (error) {
    const message = String(error?.message || error).slice(0, 500);
    try {
      fs.appendFileSync(path.join(installation.root, 'updater.log'), new Date().toISOString() + ' Update worker could not start: ' + message + '\n', {mode: 0o600});
      if (fs.existsSync(workerFailureFile())) fs.unlinkSync(workerFailureFile());
      writeJson(workerFailureFile(), {kind: 'aglit-cli-updater-worker-failure-v1', at: new Date().toISOString(), message});
    } catch { /* The thrown error still reaches the caller. */ }
    throw error;
  }
}
function workerStatus() {
  let pid = null, failure = null;
  try {
    const value = privateJson(path.join(installation.root, 'updater-worker.json'));
    if (Number.isSafeInteger(value.pid) && value.pid > 0 && live(value.pid)) pid = value.pid;
  } catch { /* Not running. */ }
  if (pid !== null) return {running: true, pid};
  try { const value = privateJson(workerFailureFile()); if (value?.kind === 'aglit-cli-updater-worker-failure-v1') failure = {at: value.at, message: value.message}; } catch { /* None recorded. */ }
  return {running: false, pid: null, ...(failure ? {lastFailure: failure} : {})};
}
function startWorker(runtimePid) {
  if (!settings().automatic) return;
  need(!installation.isElevatedWindows(), 'Start automatic updates from a non-elevated Windows terminal.');
  const stop = path.join(installation.root, 'updater-stop.json'); if (fs.existsSync(stop)) { privateJson(stop); fs.unlinkSync(stop); }
  const file = path.join(installation.root, 'updater-worker.json');
  if (fs.existsSync(file)) { const previous = privateJson(file); if (Number.isSafeInteger(previous.pid) && live(previous.pid)) return; fs.unlinkSync(file); }
  const value = initialize(); if (!value.automatic) return;
  const script = path.join(packageDirectory(value.current.directory), 'src/update-worker.cjs'); installation.canonical(script);
  const env = {...process.env}; for (const key of Object.keys(env)) if (/^AGLIT_|^VITE_|^NODE_OPTIONS$|^NODE_PATH$|^ELECTRON_RUN_AS_NODE$/.test(key)) delete env[key];
  env.AGLIT_CLI_ENVIRONMENT = installation.environment.name;
  const privateOrigin = require('./environment.cjs').stagingPrivateOrigin(installation.environment.name, process.env.AGLIT_PRIVATE_TAILSCALE_ORIGIN);
  if (privateOrigin) env.AGLIT_PRIVATE_TAILSCALE_ORIGIN = privateOrigin;
  const log = fs.openSync(path.join(installation.root, 'updater.log'), 'a', 0o600);
  if (installation.miniComputer) env.AGLIT_CLI_MINI_COMPUTER = '1';
  const child = spawn(process.execPath, [script, String(runtimePid)], {detached: true, windowsHide: true, env, stdio: ['ignore', log, log]}); child.on('error', () => {}); child.unref(); fs.closeSync(log);
}
module.exports = {guestRestartHold, localBuildBundle, updateFromBuild, compareVersions, state, initialize, delegate, manifest, bootstrap, adoptBootstrap, status, update, ensureWorker, stopWorker, prepareUninstall, lock, writeJson, privateJson, live, stage, settings, runtimeStopped, rememberStatus, refreshWindowsLaunchers, recoverActivation, runtimeVersion, runtimeTag, releaseManifests, validateInstalledGraph};
