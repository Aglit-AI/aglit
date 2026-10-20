#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { installSnapshot, sameInstall } = require('./package-cd-install.cjs');
const { packageCdRunner, packageCdRunnerToken, parsePackageCdRunnerReport, parsePackageCdRunnerGate, parsePackageCdReport, parsePackageCdGate, packageCdGateKey, packageCdRecoveryKey, parsePackageCdRecoveryRequest, packageCdBuildKey, parsePackageCdBuildRequest } = require('../src/package-cd-report.cjs');
const { resolveCloudflareDeployToken } = require('../../../scripts/deploy/cloudflare-deploy-auth.cjs');
const { nativePackageManager } = require('../../../scripts/deploy/native-package-manager.cjs');
const storage = require('./package-cd-storage.cjs');
const { createRecoveryJournal, reconcileRecovery, consumeRecovery, storedRequest } = require('./package-cd-recovery.cjs');
const freshBuild = require('./package-cd-build-current.cjs');
const { retryAdmission } = require('./package-cd-retry-admission.cjs');
const { reconcilePublicApi } = require('./package-cd-public-api-reconcile.cjs');

function object(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw Error(`Invalid ${label}`);
}
function configAt(file) {
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  object(config, ['branch', 'stateDirectory', 'intervalSeconds', 'targets', 'report'], 'CD config');
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(config.branch || '') || !path.isAbsolute(config.stateDirectory || '') || !Array.isArray(config.targets) || !config.targets.length) throw Error('Set branch, absolute stateDirectory and targets');
  if (!Number.isInteger(config.intervalSeconds) || config.intervalSeconds < 15 || config.intervalSeconds > 3600) throw Error('intervalSeconds must be 15–3600');
  if (config.report !== undefined) {
    if(config.report?.runner!==undefined) {
      object(config.report,['runner','credentialPath'],'CD runner report config');
      if(config.report.runner!==packageCdRunner.id||!/^[A-Za-z]:\\/.test(config.report.credentialPath||'')||process.platform!==packageCdRunner.platform)throw Error('Invalid package CD runner configuration');
    } else {
      object(config.report, ['accountId', 'namespaceId', 'key'], 'CD report config');
      if (Object.values(config.report).some(value => typeof value !== 'string') || !/^[a-f0-9]{32}$/.test(config.report.accountId || '') || !/^[a-f0-9]{32}$/.test(config.report.namespaceId || '') || !/^package-cd:[a-z0-9][a-z0-9-]{0,63}$/.test(config.report.key || '')) throw Error('Invalid package CD report destination');
    }
  }
  if (config.targets.length > 32) throw Error('At most 32 package targets');
  const ids = new Set(), directories = new Set();
  for (const target of config.targets) {
    object(target, ['id', 'directory', 'package', 'stages', 'platform', 'inputs', 'buildScript', 'rootScriptScope'], 'CD target');
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(target.id || '') || ids.has(target.id)) throw Error('Target IDs must be unique lowercase names');
    if (!path.isAbsolute(target.directory || '') || directories.has(path.resolve(target.directory))) throw Error('Each target needs its own absolute source directory');
    if (!/^packages\/[a-z0-9-]+(?:\/[a-z0-9-]+)?$/.test(target.package || '')) throw Error('Invalid package directory');
    if (target.buildScript !== undefined && (typeof target.buildScript !== 'string' || !/^[a-z0-9][a-z0-9:-]*$/.test(target.buildScript))) throw Error('buildScript must name one package script');
    if (target.rootScriptScope !== undefined && !['all', 'inputs'].includes(target.rootScriptScope)) throw Error('rootScriptScope must be all or inputs');
    if (target.platform && !['darwin', 'win32', 'linux'].includes(target.platform)) throw Error('Invalid target platform');
    if (target.inputs !== undefined && (!Array.isArray(target.inputs) || target.inputs.some(input => typeof input !== 'string' || !/^[A-Za-z0-9._/-]+$/.test(input) || input.startsWith('/') || input.split('/').includes('..')))) throw Error('inputs must be repository-relative paths');
    if (!Array.isArray(target.stages) || !target.stages.length || target.stages.length > 16 || new Set(target.stages).size !== target.stages.length || target.stages.some(stage => stage === 'build' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(stage))) throw Error('Set unique deploy stages; use default for deploy; build is reserved');
    if(config.report?.runner&&(target.platform!==packageCdRunner.platform||!Object.hasOwn(packageCdRunner.targets,target.id)||target.package!=='packages/'+packageCdRunner.targets[target.id].split('/')[1]||target.stages.some(stage=>!packageCdRunner.stages.includes(stage))))throw Error('Target is outside the fixed queue credential scope');
    ids.add(target.id); directories.add(path.resolve(target.directory));
  }
  return config;
}
const git = (directory, args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024 }).trim();
function protectWorkspace(directory) {
  const root = fs.realpathSync(path.resolve(git(directory, ['rev-parse', '--show-toplevel'])));
  if (root !== fs.realpathSync(directory)) throw Error('Target directory must be a dedicated Git checkout root');
  const gitDirectory = git(directory, ['rev-parse', '--path-format=absolute', '--git-dir']);
  const commonDirectory = git(directory, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (gitDirectory !== commonDirectory && !fs.existsSync(path.join(gitDirectory, 'locked'))) {
    git(directory, ['worktree', 'lock', '--reason', 'Persistent package CD source and build cache', directory]);
  }
}
function write(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, file);
}
async function run(directory, args, sourceCommit, stateDirectory, onCommand, nativeInstallPackage) {
  const command = nativePackageManager('pnpm');
  const options = { cwd: directory, stdio: 'inherit', shell: false, env: { ...process.env, AGLIT_PACKAGE_CD_SOURCE_COMMIT: sourceCommit } };
  if (nativeInstallPackage) {
    if (!['desktop-app','public-api'].includes(nativeInstallPackage)) throw Error('Native package install scope required');
    const method = require('../../../scripts/deploy/pipeline-pnpm-import.cjs').packageImportMethod(nativeInstallPackage,process.platform);
    if (process.platform !== 'darwin' || method !== 'clone') throw Error('Native cloned package import required');
    const root=path.resolve(__dirname,'../../..');
    await storage.run(process.execPath,[path.join(root,'scripts/deploy/with-heavy-deploy-lease.js'),'--label','package-cd-install','--wait-ms','60000','--',process.execPath,path.join(root,'scripts/dev/low-resource-run.js'),'--',command.executable,...command.args,...args,'--package-import-method='+method],options,storage.configuration(directory,stateDirectory),onCommand);
  } else await storage.run(command.executable,[...command.args,...args],options,storage.configuration(directory,stateDirectory),onCommand);
}
function manifest(directory, packagePath, buildScript) {
  const pkg = JSON.parse(fs.readFileSync(path.join(directory, packagePath, 'package.json'), 'utf8'));
  if (typeof pkg.name !== 'string' || !/^(?:@[a-z0-9][a-z0-9_-]*(?:\.[a-z0-9_-]+)*\/)?[a-z0-9][a-z0-9_-]*(?:\.[a-z0-9_-]+)*$/.test(pkg.name)) throw Error(`${packagePath} requires a valid package name`);
  if (!pkg.scripts?.build || !pkg.scripts?.deploy) throw Error(`${packagePath} must own build and deploy commands`);
  if (typeof pkg.scripts[buildScript] !== 'string' || !pkg.scripts[buildScript].trim()) throw Error(`${packagePath} has no build script ${buildScript}`);
  return pkg;
}
function releaseDocumentation(file) {
  // Package Markdown may be a shipped prompt or skill. Only established
  // guidance roots and conventional package-root documents are nonshipping.
  return /^(?:docs|skills|\.agents)\//.test(file) || file === 'AGENTS.md' ||
    /^(?:packages\/[^/]+\/)?(?:README|CHANGELOG|CONTRIBUTING|LICENSE)(?:\.(?:md|mdx|rst|txt))?$/i.test(file);
}
function affected(directory, packagePath, previous, current, extraInputs = [], rootScriptScope = 'all') {
  if (!previous) return true;
  const bytes = execFileSync('git', ['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--name-only', '-z', previous, current, '--'],
    { cwd: directory, timeout: 60000, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  if (!bytes.length) return false;
  if (bytes[bytes.length - 1] !== 0) throw Error('Invalid bounded release path list');
  let names;
  try { names = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, -1)).split('\0'); }
  catch { return true; } // Unknown path bytes cannot prove that release inputs are unchanged.
  const changed = names.filter(file => file && !releaseDocumentation(file));
  if (!changed.length) return false;
  // Read the compared tree rather than the executing checkout's index/HEAD.
  const roots = git(directory, ['ls-tree', '--name-only', `${current}:packages`]).split('\n').filter(name => /^[a-z0-9][a-z0-9-]*$/.test(name));
  const paths = git(directory, ['ls-tree', '-r', '--name-only', current, '--', ...roots.map(name => `packages/${name}/package.json`)]).split('\n').filter(Boolean);
  const packages = new Map(paths.map(file => {
    const pkg = JSON.parse(git(directory, ['show', `${current}:${file}`]));
    return [pkg.name, { path: path.posix.dirname(file), pkg }];
  }));
  const included = new Set();
  function include(entry) {
    if (!entry || included.has(entry.path)) return;
    included.add(entry.path);
    for (const name of Object.keys({ ...entry.pkg.dependencies, ...entry.pkg.devDependencies, ...entry.pkg.optionalDependencies })) include(packages.get(name));
  }
  include([...packages.values()].find(entry => entry.path === packagePath));
  return changed.some(file => included.size === 0 || [...included, ...extraInputs].some(prefix => file === prefix || file.startsWith(`${prefix.replace(/\/$/, '')}/`)) || (rootScriptScope === 'all' && file.startsWith('scripts/')) || /^(package.json|pnpm-lock.yaml|pnpm-workspace.yaml|nx.json|tsconfig[^/]*|\.npmrc)$/.test(file));
}
function latestRemoteHead(directory, branch) {
  const ref = `refs/heads/${branch}`;
  const observe = () => {
    const rows = git(directory, ['ls-remote', '--exit-code', '--refs', 'origin', ref]).split('\n');
    if (rows.length !== 1) throw Error('Release branch head is unavailable');
    const [sha, name] = rows[0].split(/\s+/);
    if (!/^[a-f0-9]{40}$/.test(sha || '') || name !== ref) throw Error('Release branch head is invalid');
    return sha;
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    const sha = observe();
    // Import objects only. Keep the frozen checkout, index, FETCH_HEAD and
    // remote-tracking refs unchanged while inspecting a newer release source.
    git(directory, ['fetch', '--no-tags', '--no-auto-maintenance', '--no-recurse-submodules',
      '--no-write-fetch-head', '--refmap=', 'origin', sha]);
    if (observe() === sha) return sha;
  }
  throw Error('Release branch changed during freshness verification');
}
function reportPackageName(target, state) {
  if (state.package !== undefined && state.package !== target.package) throw Error('Report state belongs to another package');
  // Retired/quarantined release checkouts may be absent. Keep display metadata
  // from release admission; legacy states use the controller's committed manifest.
  const name = state.packageName ?? JSON.parse(fs.readFileSync(path.join(__dirname, '../../..', target.package, 'package.json'), 'utf8')).name;
  if (typeof name !== 'string' || name.length > 128 || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)) throw Error('Invalid report package name');
  return name;
}
// A queue credential stays in this process; never insert it into config, child env or reports.
const runnerCredentials=new WeakMap();
const recoveryAvailable = new Set();
const currentBuildSources = new Map(), gateReports = new Map();
let buildJournal;
const targetContext = (config, target) => freshBuild.context(config, target, buildJournal);
function runnerAuthorization(report) {
  if(runnerCredentials.has(report))return runnerCredentials.get(report);
  const file=path.resolve(report.credentialPath),before=fs.lstatSync(file);
  if(!before.isFile()||before.nlink!==1||before.isSymbolicLink()||before.size<1||before.size>256||fs.realpathSync(file)!==file)throw Error('Queue credential unavailable');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try {
    const held=fs.fstatSync(fd);
    if(held.dev!==before.dev||held.ino!==before.ino||held.size!==before.size||held.mtimeMs!==before.mtimeMs)throw Error('Queue credential changed');
    // Windows POSIX mode bits do not establish privacy. Ask the original native ACL reader.
    const script="$ErrorActionPreference='Stop';$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$a=Get-Acl -LiteralPath '"+file.replace(/'/g,"''")+"';if($sid -ne 'S-1-5-21-1778931381-4266543411-850914771-1001' -or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid -or -not $a.AreAccessRulesProtected){exit 1};foreach($r in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($r.AccessControlType -eq 'Allow' -and $r.IdentityReference.Value -ne $sid){exit 1}}";
    const powershell=path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
    // Windows PowerShell cannot load the parent PowerShell 7 module directory.
    execFileSync(powershell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{stdio:'pipe',timeout:3000,env:{...process.env,PSModulePath:path.join(path.dirname(powershell),'Modules')}});
    const token=fs.readFileSync(fd,'utf8').trim(),after=fs.lstatSync(file),last=fs.fstatSync(fd);
    if(!packageCdRunnerToken.test(token)||after.dev!==held.dev||after.ino!==held.ino||after.size!==held.size||after.mtimeMs!==held.mtimeMs||last.ctimeMs!==held.ctimeMs||fs.realpathSync(file)!==file)throw Error('Queue credential changed');
    const authorization='Bearer '+token;runnerCredentials.set(report,authorization);return authorization;
  } finally {fs.closeSync(fd);}
}
function runnerRequest(report, suffix, options={}) {
  return fetch(packageCdRunner.origin+'/api/pipeline/package-cd/runners/'+packageCdRunner.id+'/'+suffix,{...options,headers:{Authorization:runnerAuthorization(report),'Content-Type':'application/json'},redirect:'error',signal:AbortSignal.timeout(3000)});
}
let reportPending;
function publishReport(config) {
  if (!config.report) return Promise.resolve();
  // Serialize phase updates and heartbeats; each publication reads current state.
  const pending = (reportPending || Promise.resolve()).then(() => writeReport(config));
  reportPending = pending;
  return pending.finally(() => { if (reportPending === pending) reportPending = undefined; });
}
async function writeReport(config) {
  if (!config.report) return;
  // Reporting is best effort: no reporting error may alter or replay a release.
  try {
    const targets = config.targets.filter(target => !target.platform || target.platform === process.platform).map(target => {
      const current = targetContext(config,target), file = current.stateFile;
      const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
      const value = { id: target.id, packageName: reportPackageName(target, state), phase: state.phase || 'not-run', stages: target.stages, gateObservations: gateReports.get(target.id) || state.gateObservations || [], completedStages: state.completedStages || [] };
      if (currentBuildSources.has(target.id) && !current.record) value.buildCurrentSource = currentBuildSources.get(target.id);
      if (current.buildCurrent) { value.buildCurrent = current.buildCurrent; value.retainedFailure = current.retainedFailure; }
      if (recoveryAvailable.has(target.id)) { value.recoverySupported = true; value.recoveryVersion = 2; }
      if (state.recovery !== undefined) value.recovery = state.recovery;
      for (const [output, input] of Object.entries({sourceCommit:'sha',deployedCommit:'deployedSha',observedCommit:'observedSha',stage:'stage',startedAt:'startedAt',completedAt:'completedAt',failedAt:'failedAt',checkedAt:'checkedAt'})) if (state[input] !== undefined) value[output] = state[input];
      return value;
    });
    const body = JSON.stringify(parsePackageCdReport(JSON.stringify({ reportedAt: new Date().toISOString(), intervalSeconds: config.intervalSeconds, targets })));
    if(config.report.runner){
      parsePackageCdRunnerReport(body);
      const response=await runnerRequest(config.report,'report',{method:'POST',body});
      await response.body?.cancel();
      if(!response.ok)throw Error('Report rejected');
      return;
    }
    const token = resolveCloudflareDeployToken({ execute: (command, args, options) => execFileSync(command, args, { ...options, timeout: 2000 }) });
    const { accountId, namespaceId, key } = config.report;
    const response = await fetch('https://api.cloudflare.com/client/v4/accounts/' + accountId + '/storage/kv/namespaces/' + namespaceId + '/values/' + encodeURIComponent(key), {method:'PUT',headers:{Authorization:'Bearer ' + token,'Content-Type':'application/json'},body,signal:AbortSignal.timeout(3000)});
    await response.body?.cancel();
    if (!response.ok) throw Error('Report rejected');
  } catch { console.error('Package CD status report unavailable; release progress is unchanged.'); }
}
async function readGate(config, target, stage) {
  const observation = { stage, observedAt: new Date().toISOString() };
  if (!config.report) return { ...observation, revision: 0, enabled: true };
  try {
    if(config.report.runner){
      if(!Object.hasOwn(packageCdRunner.targets,target.id)||!packageCdRunner.stages.includes(stage))throw Error('Invalid gate scope');
      const response=await runnerRequest(config.report,'gates?'+new URLSearchParams({targetId:target.id,stage}));
      if(!response.ok){await response.body?.cancel();throw Error('Gate unavailable');}
      const text=await response.text();
      const gate=parsePackageCdRunnerGate(text);
      return {...observation,revision:gate.revision,enabled:gate.enabled};
    }
    const { accountId, namespaceId, key } = config.report, gateKey = packageCdGateKey(key, target.id, stage);
    const token = resolveCloudflareDeployToken({ execute: (command, args, options) => execFileSync(command, args, { ...options, timeout: 2000 }) });
    const response = await fetch('https://api.cloudflare.com/client/v4/accounts/' + accountId + '/storage/kv/namespaces/' + namespaceId + '/bulk/get', {method:'POST',headers:{Authorization:'Bearer ' + token,'Content-Type':'application/json'},body:JSON.stringify({keys:[gateKey],type:'text'}),signal:AbortSignal.timeout(3000)});
    if (!response.ok) throw Error('Gate unavailable');
    const result = await response.json();
    if (result.success !== true || !Object.hasOwn(result.result?.values || {}, gateKey)) throw Error('Gate unavailable');
    const gate = parsePackageCdGate(result.result.values[gateKey]);
    return { ...observation, revision: gate.revision, enabled: gate.enabled };
  } catch { return observation; }
}
async function boundedResponse(response, maximum) {
  if (!response.ok || !response.body) { await response.body?.cancel(); throw Error('Recovery unavailable'); }
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maximum) throw Error('Recovery unavailable');
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  return Buffer.concat(chunks).toString('utf8');
}
async function readRecovery(config, target) {
  recoveryAvailable.delete(target.id);
  if (!config.report) return { available: false };
  try {
    let text;
    if (config.report.runner) {
      if (!Object.hasOwn(packageCdRunner.targets, target.id)) throw Error('Invalid recovery scope');
      text = await boundedResponse(await runnerRequest(config.report, 'recovery?' + new URLSearchParams({ targetId: target.id })), 4096);
    } else {
      const { accountId, namespaceId, key } = config.report;
      const recoveryKey = packageCdRecoveryKey(key, target.id);
      const token = resolveCloudflareDeployToken({ execute: (command, args, options) => execFileSync(command, args, { ...options, timeout: 2000 }) });
      const response = await fetch('https://api.cloudflare.com/client/v4/accounts/' + accountId + '/storage/kv/namespaces/' + namespaceId + '/bulk/get', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ keys: [recoveryKey], type: 'text' }), signal: AbortSignal.timeout(3000) });
      const result = JSON.parse(await boundedResponse(response, 16384));
      if (result.success !== true || !Object.hasOwn(result.result?.values || {}, recoveryKey)) throw Error('Recovery unavailable');
      const value = result.result.values[recoveryKey];
      if (value !== null && typeof value !== 'string') throw Error('Recovery unavailable');
      text = value === null ? 'null' : value;
    }
    const request = parsePackageCdRecoveryRequest(text);
    if (request && request.targetId !== target.id) throw Error('Invalid recovery scope');
    recoveryAvailable.add(target.id);
    return { available: true, request };
  } catch { return { available: false }; }
}
async function readBuildCurrent(config, target) {
  currentBuildSources.delete(target.id);
  if (!freshBuild.supported(config,target)) return undefined;
  try {
    const {accountId,namespaceId,key}=config.report, recordKey=packageCdBuildKey(key,target.id);
    const token=resolveCloudflareDeployToken({execute:(command,args,options)=>execFileSync(command,args,{...options,timeout:2000})});
    const response=await fetch('https://api.cloudflare.com/client/v4/accounts/'+accountId+'/storage/kv/namespaces/'+namespaceId+'/bulk/get',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({keys:[recordKey],type:'text'}),signal:AbortSignal.timeout(3000)});
    const result=JSON.parse(await boundedResponse(response,16384));
    if(result.success!==true||!Object.hasOwn(result.result?.values||{},recordKey))throw Error('Build intent unavailable');
    const value=result.result.values[recordKey];
    if(value!==null&&typeof value!=='string')throw Error('Build intent unavailable');
    const request=parsePackageCdBuildRequest(value===null?'null':value);
    if(request&&request.targetId!==target.id)throw Error('Invalid build scope');
    const source=freshBuild.observeMaster(config,target);
    if(source)currentBuildSources.set(target.id,source);
    return request;
  } catch { return undefined; }
}
function releaseSignature(config, target) {
  const buildScript = target.buildScript ?? 'build', rootScriptScope = target.rootScriptScope ?? 'all';
  return JSON.stringify([target.package, path.resolve(target.directory), config.branch, target.stages, target.inputs || [], ...(buildScript === 'build' ? [] : [buildScript]), ...(rootScriptScope === 'all' ? [] : [{ rootScriptScope }])]);
}
async function release(config, target, retry, stopped, recovery = {}) {
  const directory = target.directory;
  const statusFile = recovery.stateFile || path.join(config.stateDirectory, `${target.id}.json`);
  const save = async () => { write(statusFile, state); await publishReport(config); };
  let state = fs.existsSync(statusFile) ? JSON.parse(fs.readFileSync(statusFile, 'utf8')) : {};
  let recoveredStage = false;
  let superseded = false;
  const result = () => ({ completed: recoveredStage, ...(superseded ? { superseded: true } : {}) });
  const onCommand = recovery.onCommand || recovery.assertAdmission || recovery.expiresAt !== undefined ? () => {
    if (recovery.expiresAt !== undefined && Date.now() >= recovery.expiresAt) throw Object.assign(Error('Publication reconciliation expired before command admission'), {capacityReason:'reconciliation',packageCommandStarted:false});
    if (recovery.assertAdmission) recovery.assertAdmission();
    if (recovery.onCommand) state.recovery = recovery.onCommand();
  } : undefined;
  const buildScript = target.buildScript ?? 'build';
  const rootScriptScope = target.rootScriptScope ?? 'all';
  // Preserve default build/scope receipts while binding explicit alternatives.
  const signature = releaseSignature(config, target);
  if (state.package && state.package !== target.package) throw Error(`${target.id}: existing state belongs to another package`);
  const publicNative = ['packages/host-app', 'packages/desktop-app'].includes(target.package) && target.stages.some(stage => ['canary', 'default'].includes(stage));
  const orderedNativeStages = JSON.stringify(target.stages) === JSON.stringify(['canary', 'verify-canary', 'default', 'verify-production']);
  // Keep legacy status readable and let an operator settle only its exact
  // uncertain publication. No old stage list may admit new source/build work.
  const settlement = state.legacyPublicationSettlement;
  const heldSettlement = settlement && Object.keys(settlement).sort().join(',') === 'sha,signature,stage' &&
    settlement.sha === state.sha && settlement.signature === signature && settlement.stage === state.stage &&
    ['paused', 'waiting'].includes(state.phase);
  const retainedPublicationRetry = retry && state.signature === signature && /^[a-f0-9]{40}$/.test(state.sha || '') &&
    (['deploying', 'attention'].includes(state.phase) || heldSettlement) && target.stages.includes(state.stage) &&
    state.legacyStageMigrationRequired !== true && Array.isArray(state.completedStages) && !state.completedStages.includes(state.stage);
  if (publicNative && !orderedNativeStages && !retainedPublicationRetry) {
    throw Error('Public Host and Desktop queues require canary, verify-canary, default, verify-production in order before new release work');
  }
  protectWorkspace(directory);
  if (publicNative && !orderedNativeStages) {
    state.legacyPublicationSettlement = { sha: state.sha, signature, stage: state.stage };
    await save();
  }
  // The controller lock cannot prove that a crashed owner's detached build
  // children exited. Preserve its frozen source until native inspection/retry.
  if (state.phase === 'building') { state.phase = 'attention'; state.stage = 'build'; await save(); }
  if (['deploying', 'attention'].includes(state.phase) && !retry) {
    throw Error(`Unfinished package outcome needs inspection; use --retry ${target.id} after checking the original build/deployment`);
  }
  const pendingFetch = state.phase === 'waiting' && state.stage === 'build' && state.capacityBeforeFetch === true;
  const pendingBuild = !pendingFetch && (['paused', 'waiting'].includes(state.phase) || retry && ['attention','build-failed'].includes(state.phase)) && state.stage === 'build';
  const resuming = !pendingFetch && ['ready', 'paused', 'waiting'].includes(state.phase) || retry && ['deploying', 'attention','build-failed'].includes(state.phase);
  if (resuming && state.signature !== signature) throw Error('Restore the original build script and stage list before retrying a deployment');
  // Observe even idle/unaffected targets, without creating a pending release.
  state.gateObservations = await Promise.all(['build', ...target.stages].map(stage => readGate(config, target, stage)));
  await save();
  if (git(directory, ['status', '--porcelain', '--untracked-files=normal'])) throw Error(`${target.id}: source directory has uncommitted files`);
  // Check before source fetch/checkout writes as well as every package command.
  try { storage.assertCapacity(storage.configuration(directory, config.stateDirectory)); }
  catch (error) {
    state.phase = 'waiting';
    state.stage = resuming ? state.stage || target.stages.find(stage => !state.completedStages?.includes(stage)) || target.stages[0] : 'build';
    if (!resuming) state.capacityBeforeFetch = true;
    state.error = error.message; await save(); return result();
  }
  delete state.capacityBeforeFetch;
  if (recovery.sourceCommit && git(directory, ['rev-parse','HEAD']) !== recovery.sourceCommit) throw Error('Admitted new-build source changed');
  if (!resuming && !recovery.sourceCommit) git(directory, ['pull', '--ff-only', 'origin', config.branch]);
  const sha = git(directory, ['rev-parse', 'HEAD']);
  if (!resuming && !recovery.sourceCommit && sha !== git(directory, ['rev-parse', 'FETCH_HEAD'])) throw Error('Dedicated checkout contains local commits beyond the fetched release branch');
  if (resuming && state.sha !== sha) throw Error('Pending deployment source changed; inspect it before retrying');
  if (!retry && state.observedSha === sha && state.signature === signature && state.phase === 'idle') return result();
  const pkg = manifest(directory, target.package, buildScript);
  state.packageName = pkg.name;
  for (const stage of target.stages) if (!pkg.scripts[stage === 'default' ? 'deploy' : `deploy:${stage}`]) throw Error(`${target.package} has no deploy command for ${stage}`);
  const changed = state.signature !== signature || affected(directory, target.package, state.deployedSha, sha, target.inputs, rootScriptScope);
  if (!resuming && !retry && !changed) {
    state = { ...state, observedSha: sha, signature, phase: 'idle', checkedAt: new Date().toISOString() };
    await save(); return result();
  }
  if (!resuming) state = { id: target.id, package: target.package, packageName: pkg.name, sha, signature, deployedSha: state.deployedSha, completedAt: state.completedAt, gateObservations: state.gateObservations, dependencyInstall: state.dependencyInstall, completedStages: [], phase: 'building', startedAt: new Date().toISOString() };
  await save();
  try {
    if (!resuming || pendingBuild) {
      state.phase = 'building'; state.stage = 'build'; await save();
      const admitBuild = async () => {
        if (stopped()) { state.phase = 'waiting'; await save(); return false; }
        const gate = await readGate(config, target, 'build');
        state.gateObservations = [...state.gateObservations.filter(value => value.stage !== 'build'), gate];
        if (gate.enabled !== true) {
          state.phase = gate.enabled === false ? 'paused' : 'waiting'; await save(); return false;
        }
        try { storage.assertCapacity(storage.configuration(directory, config.stateDirectory)); }
        catch (error) {
          state.phase = 'waiting'; state.error = error.message; await save(); return false;
        }
        if (stopped()) { state.phase = 'waiting'; await save(); return false; }
        write(statusFile, state);
        return true;
      };
      const filter = `${pkg.name}...`;
      if (!sameInstall(state.dependencyInstall, installSnapshot(directory, filter))) {
        delete state.dependencyInstall; await save();
        if (!await admitBuild()) return result();
        await run(directory, ['--filter', filter, 'install', '--frozen-lockfile'], sha, config.stateDirectory, onCommand, recovery.nativeInstall === true ? path.posix.basename(target.package) : undefined);
        const installed = installSnapshot(directory, filter);
        if (installed) { state.dependencyInstall = installed; await save(); }
      } else console.log(`${target.id}: dependency inputs and installed layout unchanged; reusing installation`);
      if (stopped()) { state.phase = 'waiting'; await save(); return result(); }
      if (!await admitBuild()) return result();
      console.log(`${target.id}: ${buildScript} ${sha}`);
      await run(directory, ['--dir', target.package, 'run', buildScript], sha, config.stateDirectory, onCommand);
      if (recovery.stage === 'build') recoveredStage = true;
      state.phase = 'ready'; delete state.stage; await save();
    }
    if (git(directory, ['rev-parse', 'HEAD']) !== sha) throw Error('Source commit changed during build');
    for (const stage of target.stages) {
      if (state.completedStages.includes(stage)) continue;
      if (stopped()) return result();
      // A completed build/stage is a safe boundary. Never interrupt its active
      // native child, move its checkout or publish stale affected inputs.
      let newest;
      try {
        storage.assertCapacity(storage.configuration(directory, config.stateDirectory));
        newest = latestRemoteHead(directory, config.branch);
      } catch (error) {
        state.phase = 'waiting'; state.stage = stage;
        state.error = error.capacityReason ? 'Release source check is waiting for storage capacity'
          : 'Latest release source could not be verified; publication remains pending';
        await save(); return result();
      }
      if (git(directory, ['rev-parse', 'HEAD']) !== sha) throw Error('Frozen deployment source changed during freshness verification');
      if (newest !== sha && affected(directory, target.package, sha, newest, target.inputs, rootScriptScope)) {
        const supersededAt = new Date().toISOString();
        const history = path.join(config.stateDirectory, 'superseded');
        fs.mkdirSync(history, { recursive: true, mode: 0o700 });
        const archiveName=`${target.id}-${sha}-${randomUUID()}.json`;
        write(path.join(history, archiveName), {
          ...state, phase: 'superseded', pendingStage: stage, supersededBy: newest,
          supersededAt, commandClosed: true,
        });
        state.phase = 'idle'; state.checkedAt = supersededAt;
        delete state.observedSha; delete state.stage; delete state.error;
        state.supersededRelease=archiveName;
        superseded = true;
        write(statusFile,state);
        recovery.onSuperseded?.();
        await publishReport(config);
        console.log(`${target.id}: completed source ${sha} superseded by affected changes at ${newest}; selecting latest on the next check`);
        return result();
      }
      // Read again at the command boundary; observation does not cancel an in-flight command.
      const gate = await readGate(config, target, stage);
      state.gateObservations = [...(state.gateObservations || []).filter(value => value.stage !== stage), gate];
      if (gate.enabled !== true) {
        state.phase = gate.enabled === false ? 'paused' : 'waiting'; state.stage = stage; await save(); return result();
      }
      if (stopped()) return result();
      state.phase = 'deploying'; state.stage = stage; write(statusFile, state);
      console.log(`${target.id}: deploy ${stage} ${sha}`);
      // Start directly after the fresh gate read; status publication cannot delay admission.
      const [command] = await Promise.allSettled([run(directory, ['--dir', target.package, 'run', stage === 'default' ? 'deploy' : `deploy:${stage}`], sha, config.stateDirectory, onCommand), publishReport(config)]);
      if (command.status === 'rejected') throw command.reason;
      state.completedStages.push(stage); state.phase = 'ready'; delete state.legacyPublicationSettlement; await save();
      if (recovery.stage === stage) recoveredStage = true;
      if (publicNative && !orderedNativeStages && state.completedStages.length < target.stages.length) {
        state.legacyStageMigrationRequired = true;
        throw Error('Original legacy publication settled; inspect retained state and migrate required stages before further release work');
      }
    }
    state = { ...state, phase: 'idle', deployedSha: sha, observedSha: sha, completedAt: new Date().toISOString() };
    delete state.error; delete state.stage; await save();
    return result();
  } catch (error) {
    // Its command is already closed. Keep the exact archived idle state so a
    // journal/storage interruption can reconcile supersession on the next tick.
    if (superseded) throw error;
    state.phase = error.nativeClosureUnconfirmed || state.phase === 'deploying' && error.packageCommandStarted !== false ? 'attention' : error.capacityReason ? 'waiting' : 'build-failed';
    state.error = error.message; state.failedAt = new Date().toISOString();
    state.failureCommandClosed = error.nativeClosureUnconfirmed !== true && error.packageCommandClosed === true;
    await save();
    if (recoveredStage) error.recoveryCompleted = true;
    throw error;
  }
}
async function main() {
  const args = process.argv.slice(2).filter(arg => arg !== '--'), options = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (['--watch', '--status', '--plan'].includes(key)) options[key] = true;
    else if (['--config', '--target', '--retry'].includes(key) && args[i + 1] && !args[i + 1].startsWith('--')) options[key] = args[++i];
    else throw Error('Usage: package-cd.cjs --config <file> [--watch | --status | --plan] [--target <id>] [--retry <id>]');
  }
  if (!options['--config']) throw Error('Provide --config <file>');
  if (options['--watch'] && options['--retry']) throw Error('Retry is a one-time operator action');
  const config = configAt(path.resolve(options['--config']));
  const targets = config.targets.filter(target => (!target.platform || target.platform === process.platform) && (!options['--target'] || target.id === options['--target']) && (!options['--retry'] || target.id === options['--retry']));
  if (!targets.length) throw Error('No matching targets on this platform');
  if (options['--plan']) { console.log(JSON.stringify(targets.map(target => ({ ...target, commands: [`pnpm run ${target.buildScript ?? 'build'}`, ...target.stages.map(stage => stage === 'default' ? 'pnpm run deploy' : `pnpm run deploy:${stage}`)] })), null, 2)); return; }
  if (options['--status']) {
    const journal=process.platform === 'darwin' ? freshBuild.createBuildJournal(config.stateDirectory,true) : undefined;
    try { for (const target of targets) { const file = freshBuild.context(config,target,journal).stateFile; console.log(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : JSON.stringify({ id: target.id, phase: 'not-run' })); } } finally { journal?.close(); }
    return;
  }
  fs.mkdirSync(config.stateDirectory, { recursive: true, mode: 0o700 });
  // The OS releases SQLite's lock on exit, including crashes; no stale PID cleanup.
  const lock = new DatabaseSync(path.join(config.stateDirectory, 'runner-lock.sqlite'));
  try { lock.exec('BEGIN EXCLUSIVE'); } catch { lock.close(); throw Error('Another package CD runner is active'); }
  // Only the lock owner refreshes long-running commands; no separate process.
  const heartbeat = config.report ? setInterval(() => {
    if (!reportPending) void publishReport(config);
  }, 60000) : undefined;
  let stopping = false;
  let recoveryJournal;
  process.on('SIGTERM', () => { stopping = true; }); process.on('SIGINT', () => { stopping = true; });
  try {
    if (process.platform === 'darwin' && targets.some(target => freshBuild.supported(config,target))) buildJournal = freshBuild.createBuildJournal(config.stateDirectory);
    do {
      let failed = false;
      const observed = [];
      const recoveries = new Map(), builds = new Map();
      // Expose every queued build gate before the first long-running command.
      for (const target of targets) {
        if (stopping) break;
        try {
          if (buildJournal) freshBuild.reconcileBuild(config,target,buildJournal,releaseSignature(config,target));
          const current = targetContext(config,target), file = current.stateFile;
          if (freshBuild.continuesQueue(current.record) && !fs.existsSync(file)) throw Error('Owned new-build state unavailable; inspect the retained attempt');
          const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
          if (!state || typeof state !== 'object' || Array.isArray(state) || state.package !== undefined && state.package !== target.package) throw Error('Existing state does not belong to this package');
          const gateObservations = await Promise.all(['build', ...target.stages].map(stage => readGate(config, target, stage)));
          recoveries.set(target.id, await readRecovery(config, target));
          if (buildJournal && !current.record) builds.set(target.id,await readBuildCurrent(config,target));
          gateReports.set(target.id,gateObservations);
          if (!current.record || freshBuild.continuesQueue(current.record)) write(file, { ...state, gateObservations });
          observed.push(target);
        } catch (error) { failed = true; console.error(`${target.id}: ${error.message}`); }
      }
      await publishReport(config);
      for (const originalTarget of observed) {
        if (stopping) break;
        let target=originalTarget;
        try {
          let currentContext=targetContext(config,originalTarget);
          let file=currentContext.stateFile;
          if (currentContext.record && !freshBuild.continuesQueue(currentContext.record)) continue;
          const readState = () => JSON.parse(fs.readFileSync(file, 'utf8'));
          const report = async recovery => {
            write(file, { ...readState(), recovery }); await publishReport(config);
          };
          recoveryJournal ??= createRecoveryJournal(config.stateDirectory);
          if (await reconcileRecovery({ target, journal: recoveryJournal, report })) continue;
          const buildRequest=builds.get(target.id);
          if (buildRequest && !currentContext.record) {
            if ((await readGate(config,target,'build')).enabled !== true || stopping) continue;
            storage.assertCapacity(storage.configuration(target.directory,config.stateDirectory));
            await freshBuild.admitBuild({config,target,request:buildRequest,journal:buildJournal,signature:releaseSignature(config,target),recoveryJournal,readState,publish:()=>publishReport(config)});
            currentContext=targetContext(config,originalTarget);
            await publishReport(config);
            if (!currentContext.record) continue;
          }
          if (currentContext.record) {
            if (!freshBuild.continuesQueue(currentContext.record)) continue;
            currentContext=freshBuild.assertActive(config,originalTarget,buildJournal,releaseSignature(config,originalTarget));
            target=currentContext.target; file=currentContext.stateFile;
          }
          const freshOptions=currentContext.record ? {stateFile:file,nativeInstall:true,...(currentContext.record.status === 'active' ? {sourceCommit:currentContext.request.buildSourceCommit} : {}),assertAdmission:()=>freshBuild.assertActive(config,originalTarget,buildJournal,releaseSignature(config,originalTarget)),onSuperseded:()=>freshBuild.supersedeBuild(config,originalTarget,buildJournal,releaseSignature(config,originalTarget))} : {};
          const deferred = recoveryJournal.deferred(target.id);
          const request = deferred ? storedRequest(deferred) : recoveries.get(target.id)?.request;
          if (request && (deferred || !options['--retry'])) {
            const state = readState();
            const result = await consumeRecovery({ request, target, state, signature: releaseSignature(config, target),
              sourceCommit: deferred || ['attention','build-failed'].includes(state.phase) ? git(target.directory, ['rev-parse', 'HEAD']) : undefined,
              journal: recoveryJournal, readState, report,
              admit: input => retryAdmission({...input,reconcilePublicApi}),
              execute: (onCommand, admission) => release(config, target, true, () => stopping, { ...freshOptions, onCommand, stage: request.stage, expiresAt:admission.expiresAt }),
            });
            if (result.failed) failed = true;
            if (result.retried || result.hold) continue;
          }
          const current = readState();
          if (current.recovery?.status === 'blocked' && ['publication-unconfirmed','native-work-active','reconciliation-unavailable'].includes(current.recovery.reason)) continue;
          let cliAdmission;
          if (options['--retry'] === target.id && ['attention','build-failed'].includes(current.phase)) {
            const request = {targetId:target.id,sourceCommit:current.sha,stage:current.stage,failedAt:current.failedAt};
            const failureFingerprint = require('node:crypto').createHash('sha256').update(JSON.stringify([request.targetId,request.sourceCommit,request.stage,request.failedAt])).digest('hex');
            cliAdmission = await retryAdmission({target,state:current,request,failureFingerprint,reconcilePublicApi});
            if (!cliAdmission.allowed) throw Error('Original package retry requires native/publication reconciliation: ' + cliAdmission.reason);
          }
          await release(config, target, options['--retry'] === target.id, () => stopping, {...freshOptions,expiresAt:cliAdmission?.expiresAt});
          if (currentContext.record?.status === 'active') {
            const finished=readState();
            if (finished.phase === 'idle' && finished.sha === currentContext.request.buildSourceCommit && finished.deployedSha === finished.sha && target.stages.every(stage=>finished.completedStages?.includes(stage))) buildJournal.finish(target.id,'completed');
          }
        }
        catch (error) { failed = true; console.error(`${target.id}: ${error.message}`); }
      }
      await publishReport(config);
      if (!options['--watch']) { if (failed) process.exitCode = 1; break; }
      for (let seconds = 0; seconds < config.intervalSeconds && !stopping; seconds++) await new Promise(resolve => setTimeout(resolve, 1000));
    } while (!stopping);
  } finally {
    if (heartbeat !== undefined) clearInterval(heartbeat);
    try { await reportPending; } finally { try { recoveryJournal?.close(); buildJournal?.close(); buildJournal=undefined; } finally { lock.close(); } }
  }
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { configAt, affected, latestRemoteHead, publishReport, readGate, readRecovery, protectWorkspace };
