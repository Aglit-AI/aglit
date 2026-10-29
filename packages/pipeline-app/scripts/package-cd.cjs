#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID } = require('node:crypto');

const { DatabaseSync } = require('node:sqlite');
const { packageCdRunner, packageCdRunnerToken, parsePackageCdRunnerReport, parsePackageCdRunnerGate, parsePackageCdReport, parsePackageCdGate, packageCdGateKey, packageCdRecoveryKey, parsePackageCdRecoveryRequest, parsePackageCdRecoveryStatus, packageCdBuildKey, parsePackageCdBuildRequest } = require('../src/package-cd-report.cjs');
const { resolveCloudflareDeployToken } = require('../../../scripts/deploy/cloudflare-deploy-auth.cjs');
const { nativePackageManager } = require('../../../scripts/deploy/native-package-manager.cjs');
const storage = require('./package-cd-storage.cjs');
const {executionRecorder}=require('./package-cd-executions.cjs');
const {pipelineRunKey,pipelineRunIndexKey,pipelineCurrentKey,pipelineLogKey,parsePipelineRunIndex,parsePipelineCurrent}=require('../src/package-cd-report.cjs');
const { createRecoveryJournal, readRecordedRecovery, reconcileRecovery, consumeRecovery, storedRequest, completedCanaryRecovery, historicalCanaryRecovery } = require('./package-cd-recovery.cjs');
const freshBuild = require('./package-cd-build-current.cjs');
const {preserveUnstartedBuild}=require('./package-cd-unstarted-build.cjs');
const {pausedClosedCommandFailure}=require('./package-cd-failed-build.cjs');
const { retryAdmission } = require('./package-cd-retry-admission.cjs');
const {automaticRetryDecision,capacityWaitRecord}=require('./package-cd-automatic-retry.cjs');
const dispatch = require('./package-cd-dispatcher.cjs');
const sourcePolicy = require('../../../scripts/deploy/package-source-policy.cjs');
const receiptFiles = require('../../../scripts/deploy/package-receipt-files.cjs');
const {dispatchReservation,supportsDispatchReservation} = require('./package-cd-dispatch-reservation.cjs');
const {runCapacityStatus,readCapacityOwnership}=require('./package-cd-capacity-status.cjs');
const {runClosedOutputMaintenance}=require('./package-cd-output-maintenance.cjs');
const controller=require('./package-cd-controller.cjs');
const {targetPipeline}=require('./package-pipeline-config.cjs');
const {reportingMobileReleaseCapability}=require('./package-cd-mobile.cjs');
const {readMobileCandidate}=require('./package-cd-mobile-candidate.cjs');
const {storeObservations}=require('./package-cd-store-observations.cjs');
const exec = promisify(execFile);
let workerMode = false;
let credentialRecoveryAttempted = false;
function controllerDeployToken() {
  const lookup=()=>resolveCloudflareDeployToken({execute:(command,args,options)=>execFileSync(command,args,{...options,timeout:2000})});
  try{return lookup();}catch(error){
    if(process.platform!=='darwin'||credentialRecoveryAttempted||error.code!=='DEPLOYER_KEYCHAIN_FAILED'||error.loginKeychainLocked!==true||error.nativeStatus!==-25293)throw error;
    // One recovery for a positively locked original keychain, never a fallback
    // credential or periodic permission prompt. Fresh normal lookup is required.
    credentialRecoveryAttempted=true;
    try{require('../../../scripts/deploy/macos-signing-keychain.cjs').unlockManagedMacLoginKeychain();}
    catch{const message='Controller login keychain remains locked; check the login password in the original private release credential file from the original GUI deployer session. No access permissions were changed.';console.error(message);throw Error(message);}
    try{return lookup();}catch(error){console.error('Controller credential lookup still unavailable after one native unlock; use the original GUI deployer session. No further unlock attempts will run in this controller process.');throw error;}
  }
}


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
    object(target, ['id', 'directory', 'package', 'stages', 'platform', 'inputs', 'buildScript', 'rootScriptScope', 'nativeBuildInput', 'pipelineBranch', 'macNotaryProfile'], 'CD target');
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(target.id || '') || ids.has(target.id)) throw Error('Target IDs must be unique lowercase names');
    if (!path.isAbsolute(target.directory || '') || directories.has(path.resolve(target.directory))) throw Error('Each target needs its own absolute source directory');
    if (!/^packages\/[a-z0-9-]+(?:\/[a-z0-9-]+)?$/.test(target.package || '')) throw Error('Invalid package directory');
    if(target.pipelineBranch!==undefined&&(typeof target.pipelineBranch!=='string'||target.pipelineBranch.length>512||!/^(?:[a-z0-9][a-z0-9-]*)(?:\/[a-z0-9][a-z0-9-]*)*$|^$/.test(target.pipelineBranch)))throw Error('Invalid package pipeline branch');
    if (target.buildScript !== undefined && (typeof target.buildScript !== 'string' || !/^[a-z0-9][a-z0-9:-]*$/.test(target.buildScript))) throw Error('buildScript must name one package script');
    if (target.rootScriptScope !== undefined && !['all', 'inputs'].includes(target.rootScriptScope)) throw Error('rootScriptScope must be all or inputs');
    if (target.platform && !['darwin', 'win32', 'linux'].includes(target.platform)) throw Error('Invalid target platform');
    if (target.inputs !== undefined && (!Array.isArray(target.inputs) || target.inputs.some(input => typeof input !== 'string' || !/^[A-Za-z0-9._/-]+$/.test(input) || input.startsWith('/') || input.split('/').includes('..')))) throw Error('inputs must be repository-relative paths');
    if (!Array.isArray(target.stages) || !target.stages.length || target.stages.length > 16 || new Set(target.stages).size !== target.stages.length || target.stages.some(stage => stage === 'build' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(stage))) throw Error('Set unique deploy stages; use default for deploy; build is reserved');
    if(target.nativeBuildInput!==undefined&&(typeof target.nativeBuildInput!=='string'||!path.isAbsolute(target.nativeBuildInput)||path.resolve(target.nativeBuildInput)!==target.nativeBuildInput||/[\x00-\x1f\x7f]/.test(target.nativeBuildInput)))throw Error('nativeBuildInput must be an absolute package input descriptor path');
    if(target.macNotaryProfile!==undefined&&(target.package!=='packages/desktop-app'||target.platform!=='darwin'||typeof target.macNotaryProfile!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(target.macNotaryProfile)))throw Error('macNotaryProfile must name an existing Keychain profile for a Mac Desktop target');
    if(config.report?.runner&&(target.platform!==packageCdRunner.platform||!Object.hasOwn(packageCdRunner.targets,target.id)||target.package!=='packages/'+packageCdRunner.targets[target.id].split('/')[1]||target.stages.some(stage=>!packageCdRunner.stages.includes(stage))))throw Error('Target is outside the fixed queue credential scope');
    ids.add(target.id); directories.add(path.resolve(target.directory));
  }
  return config;
}
const git = (directory, args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024 }).trim();
function descendant(directory,source,next){
  try{git(directory,['merge-base','--is-ancestor',source,next]);return true;}
  catch(error){if(error.status===1)return false;throw error;}
}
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
async function run(directory, args, sourceCommit, stateDirectory, onCommand, nativeBuildInput, recorder, stepId, employeeId, sourceAdmission, macNotaryProfile) {
  const command = nativePackageManager('pnpm');
  const env = { ...process.env, NX_DAEMON:'false', AGLIT_PACKAGE_CD_SOURCE_COMMIT: sourceCommit, AGLIT_PACKAGE_CD_STATE_DIRECTORY:stateDirectory };
  delete env[sourcePolicy.ENV];
  // Scope generated branding to the package actually dispatched, rather than
  // inheriting a stale launcher value through nested package lifecycles.
  delete env.AGLIT_PACKAGE_CD_PACKAGE_DIRECTORY;
  if(args.length===4&&args[0]==='--dir'&&args[2]==='run'&&/^packages\/[a-z0-9-]+$/.test(args[1]))env.AGLIT_PACKAGE_CD_PACKAGE_DIRECTORY=args[1];
  delete env.AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT;
  delete env.AGLIT_PACKAGE_CD_EMPLOYEE_ID;
  delete env.AGLIT_PACKAGE_CD_QUALIFICATION_CHANNEL;
  if(employeeId!==undefined){if(typeof employeeId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(employeeId)||args.length!==4||args[0]!=='--dir'||args[1]!=='packages/host-app'||args[2]!=='run'||!['deploy:verify-canary','deploy:verify-production'].includes(args[3]))throw Error('Closed selected employee Host qualification required');env.AGLIT_PACKAGE_CD_EMPLOYEE_ID=employeeId;env.AGLIT_PACKAGE_CD_QUALIFICATION_CHANNEL=args[3]==='deploy:verify-canary'?'canary':'stable';}
  if(nativeBuildInput!==undefined)env.AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT=nativeBuildInput;
  // A target's public profile name overrides a stale launcher only for this
  // child. Credentials and sibling package environments remain in native custody.
  if(macNotaryProfile!==undefined){
    if(process.platform!=='darwin'||args.length!==4||args[0]!=='--dir'||args[1]!=='packages/desktop-app'||args[2]!=='run'||typeof macNotaryProfile!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(macNotaryProfile))throw Error('Mac Desktop notarization profile scope changed');
    env.APPLE_NOTARY_PROFILE=macNotaryProfile;
  }
  const execute=(begin,onOutput)=>storage.run(command.executable,[...command.args,...args],{cwd:directory,stdio:'inherit',shell:false,env},storage.configuration(directory,stateDirectory),()=>{onCommand?.();begin?.();sourceAdmission?.(env);},onOutput);
  return recorder?recorder.run(stepId,env,execute):execute();
}

function stageScript(stage,target) {
  const step=target?.pipelinePlan?.steps.find(value=>value.id===stage);
  if(step){
    if(!step.script)throw Error('Agent workflow requires the device task runtime');
    if(step.employeeId&&(target.package!=='packages/host-app'||!['deploy:verify-canary','deploy:verify-production'].includes(step.script)||step.platform!==process.platform))
      throw Error('Selected employee step requires the registered task runtime or original physical Host qualifier');
    return step.script;
  }
  return stage === 'default' ? 'deploy' : `deploy:${stage}`;
}
function applyPackagePipeline(target,directory,sourceCommit,config){
  const plan=targetPipeline(directory,target,sourceCommit,config.targets.map(value=>value.directory));if(!plan)return;
  target.pipelinePlan=plan;target.buildScript=plan.steps[0].script;target.stages=plan.steps.slice(1).map(step=>step.id);
}
function admittedReportTarget(config,target,state){
  if(!/^[a-f0-9]{40}$/.test(state.sha||'')||typeof state.signature!=='string')return target;
  if(git(target.directory,['rev-parse',state.sha+'^{commit}'])!==state.sha)throw Error('Original report source changed');
  const selected={...target};let signature;
  try{signature=JSON.parse(state.signature);}catch{throw Error('Original report pipeline admission differs');}
  const nativeInputs=Array.isArray(signature)?signature.slice(5).filter(item=>item&&typeof item==='object'&&Object.hasOwn(item,'nativeBuildInput')):[];
  // Report retained work with its original input selector. The configured target
  // still carries the new selector for a separately admitted successor build.
  delete selected.nativeBuildInput;
  if(nativeInputs.length){
    const input=nativeInputs[0];
    if(nativeInputs.length!==1||Object.keys(input).length!==1||typeof input.nativeBuildInput!=='string'||!path.isAbsolute(input.nativeBuildInput)||path.resolve(input.nativeBuildInput)!==input.nativeBuildInput||/[\x00-\x1f\x7f]/.test(input.nativeBuildInput))throw Error('Original report native build input invalid');
    selected.nativeBuildInput=input.nativeBuildInput;
  }
  const profiles=Array.isArray(signature)?signature.slice(5).filter(item=>item&&typeof item==='object'&&Object.hasOwn(item,'macNotaryProfile')):[];
  if(selected.package==='packages/desktop-app'&&selected.platform==='darwin')delete selected.macNotaryProfile;
  if(profiles.length){
    const profile=profiles[0];
    if(profiles.length!==1||Object.keys(profile).length!==1||selected.package!=='packages/desktop-app'||selected.platform!=='darwin'||typeof profile.macNotaryProfile!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(profile.macNotaryProfile))throw Error('Original report notarization profile invalid');
    selected.macNotaryProfile=profile.macNotaryProfile;
  }
  applyPackagePipeline(selected,target.directory,state.sha,config);
  if(releaseSignature(config,selected)!==state.signature)throw Error('Original report pipeline admission differs');
  return selected;
}
function stageDependencies(target,stage){
  const ids=['build',...target.stages],index=ids.indexOf(stage),dependencies=target.pipelinePlan?.dependencies?.[stage]??[ids[index-1]];
  if(index<1||!Array.isArray(dependencies)||!dependencies.length||new Set(dependencies).size!==dependencies.length||dependencies.some(id=>!ids.slice(0,index).includes(id)))throw Error('Original completed stage dependencies are unavailable');
  return dependencies;
}
const optionalStage=(target,stage)=>Boolean(target.pipelinePlan?.stages.some(value=>value.id===stage&&value.needs));
function targetForRecovery(config,target,state){
  const selected={...target};
  if(['attention','build-failed'].includes(state.phase)||state.recovery?.status==='deferred'){
    if(!/^[a-f0-9]{40}$/.test(state.sha||''))throw Error('Original recovery source required');
    // Compare the original committed plan, including its source policy, before
    // retry admission. Loading it inside release() is too late for this check.
    applyPackagePipeline(selected,selected.directory,state.sha,config);
  }
  return selected;
}

function manifest(directory, packagePath, buildScript) {
  const pkg = JSON.parse(fs.readFileSync(path.join(directory, packagePath, 'package.json'), 'utf8'));
  if (typeof pkg.name !== 'string' || !/^(?:@[a-z0-9][a-z0-9_-]*(?:\.[a-z0-9_-]+)*\/)?[a-z0-9][a-z0-9_-]*(?:\.[a-z0-9_-]+)*$/.test(pkg.name)) throw Error(`${packagePath} requires a valid package name`);
  if (typeof pkg.scripts?.[buildScript] !== 'string' || !pkg.scripts[buildScript].trim()) throw Error(`${packagePath} has no build script ${buildScript}`);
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
  if (['packages/desktop-app', 'packages/host-app'].includes(packagePath) && ['darwin', 'win32'].includes(process.platform)) {
    // Native publication rechecks this exact frozen scope. A configured sparse
    // checkout must not hide producer inputs and strand an unpublishable build.
    const { releaseInputs, affectsRelease } = require('../../../scripts/deploy/package-release-inputs.cjs');
    const inputs = releaseInputs(packagePath.slice('packages/'.length), process.platform === 'darwin' ? 'mac' : 'win',
      relative => JSON.parse(git(directory, ['show', `${previous}:${relative}`])));
    return names.some(file => affectsRelease(inputs, file) || extraInputs.some(prefix => file === prefix || file.startsWith(`${prefix.replace(/\/$/, '')}/`)));
  }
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
async function latestRemoteHead(directory, branch, stateDirectory) {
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
    await storage.run('git', ['fetch', '--no-tags', '--no-auto-maintenance', '--no-recurse-submodules',
      '--no-write-fetch-head', '--refmap=', 'origin', sha],{cwd:directory,stdio:'inherit',shell:false,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}},storage.configuration(directory,stateDirectory));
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
const currentBuildSources = new Map(), gateReports = new Map();
let buildJournal, dispatchJournal;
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
    execFileSync(powershell,['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{stdio:'pipe',windowsHide:true,timeout:3000,env:{...process.env,PSModulePath:path.join(path.dirname(powershell),'Modules')}});
    const token=fs.readFileSync(fd,'utf8').trim(),after=fs.lstatSync(file),last=fs.fstatSync(fd);
    if(!packageCdRunnerToken.test(token)||after.dev!==held.dev||after.ino!==held.ino||after.size!==held.size||after.mtimeMs!==held.mtimeMs||last.ctimeMs!==held.ctimeMs||fs.realpathSync(file)!==file)throw Error('Queue credential changed');
    const authorization='Bearer '+token;runnerCredentials.set(report,authorization);return authorization;
  } finally {fs.closeSync(fd);}
}
function runnerRequest(report, suffix, options={}) {
  return fetch(packageCdRunner.origin+'/api/pipeline/package-cd/runners/'+packageCdRunner.id+'/'+suffix,{...options,headers:{Authorization:runnerAuthorization(report),'Content-Type':'application/json'},redirect:'error',signal:AbortSignal.timeout(3000)});
}
const executionTokens=new WeakMap();
async function publishExecutionValue(config,key,value,metadata) {
  if(!config.report)return;
  let token=executionTokens.get(config.report);
  if(!token){token=controllerDeployToken();executionTokens.set(config.report,token);}
  const {accountId,namespaceId}=config.report;
  let body=JSON.stringify(value),headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
  if(metadata){const form=new FormData();form.set('value',body);form.set('metadata',JSON.stringify(metadata));body=form;headers={Authorization:'Bearer '+token};}
  const response=await fetch('https://api.cloudflare.com/client/v4/accounts/'+accountId+'/storage/kv/namespaces/'+namespaceId+'/values/'+encodeURIComponent(key),{method:'PUT',headers,body,signal:AbortSignal.timeout(3000)});
  await response.body?.cancel();if(!response.ok)throw Error('Pipeline execution publication unavailable');
}
function executionPublisher(config) {
  const post=async(suffix,value)=>{if(!config.report)return;const response=await runnerRequest(config.report,suffix,{method:'POST',body:JSON.stringify(value)});await response.body?.cancel();if(!response.ok)throw Error('Pipeline execution publication unavailable');};
  return {
    async publishRun(packet){
      if(!config.report)return;
      if(config.report.runner)return post('execution',packet);
      const run=packet.execution.run,index=parsePipelineRunIndex({version:1,pipelineId:run.pipelineId,runId:run.id,sourceCommit:run.sourceCommit,createdAt:run.createdAt,startedAt:run.startedAt,updatedAt:packet.updatedAt});
      const current=parsePipelineCurrent({version:1,runnerId:packet.runnerId,targetId:packet.targetId,runId:run.id,createdAt:run.createdAt,updatedAt:packet.updatedAt});
      await publishExecutionValue(config,pipelineRunKey(run.id),packet);
      await publishExecutionValue(config,pipelineRunIndexKey(run),index,index);
      await publishExecutionValue(config,pipelineCurrentKey(run.pipelineId),current);
    },
    async publishLog(packet){if(config.report?.runner)return post('logs',packet);await publishExecutionValue(config,pipelineLogKey(packet.runId,packet.stepAttemptId),packet);},
  };
}
let reportPending;
function publishReport(config) {
  if (workerMode || !config.report) return Promise.resolve();
  // Serialize phase updates and heartbeats; each publication reads current state.
  const pending = (reportPending || Promise.resolve()).then(() => writeReport(config));
  reportPending = pending;
  return pending.finally(() => { if (reportPending === pending) reportPending = undefined; });
}
function deployedReaderIncludes(config,readerCommit,journal=buildJournal) {
  // The optional report field must not reach the old deployed API parser. A
  // native completed release is authoritative only for its exact integrated
  // source; a later in-flight build retains that last successful receipt.
  const target=config.targets.find(target=>target.package==='packages/public-api');
  if(!target)return false;
  try {
    const current=freshBuild.context(config,target,journal),state=JSON.parse(fs.readFileSync(current.stateFile,'utf8'));
    if(!/^[a-f0-9]{40}$/.test(state.deployedSha||'')||!Number.isFinite(Date.parse(state.completedAt)))return false;
    git(current.target.directory,['--no-optional-locks','merge-base','--is-ancestor',readerCommit,state.deployedSha]);
    return true;
  }catch{return false;}
}
async function writeReport(config) {
  if (!config.report) return;
  // Reporting is best effort: no reporting error may alter or replay a release.
  let reportJournal;
  try {
    reportJournal=buildJournal || (process.platform==='darwin' ? freshBuild.createBuildJournal(config.stateDirectory,true) : undefined);
    const reportContext=target=>freshBuild.context(config,target,reportJournal);
    const mobileReaderReady=deployedReaderIncludes(config,'74fb272023a5ae725dc2b93a8664474c7bdab38b',reportJournal);
    const mobileCandidateReaderReady=deployedReaderIncludes(config,'63b15a29d39f19c0d88d247f8fda3543ce72c804',reportJournal);
    // The scoped Windows ingress uses the shared closed runner report contract.
    // This runner has no public-api target from which to infer Mac reader adoption.
    const recordedRecoveryReaderReady=config.report.runner===packageCdRunner.id||deployedReaderIncludes(config,'ff76c1c7f6d925e5c4c1bb678808a5a0749ebb72',reportJournal);
    const mobileStores=await storeObservations(config,deployedReaderIncludes(config,'3078e71a437607bb3e1e29c74316ba0ad58b8629',reportJournal));
    const targets = await Promise.all(config.targets.filter(target => !target.platform || target.platform === process.platform).map(async target => {
      // A sibling worker also reports this target, without a local source map.
      // Finish its read-only fallback before capturing occurrence/state/owners:
      // native work may advance while the branch observation is pending.
      const observed=reportContext(target);
      const source=currentBuildSources.get(target.id) || ((!observed.record || observed.record.status==='blocked'&&observed.record.reason==='stale-state') ? await freshBuild.observeMaster(config,target) : undefined);
      let current = reportContext(target), file = current.stateFile;
      let bytes = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '{}', state = JSON.parse(bytes);
      let candidate;
      if(mobileReaderReady && mobileCandidateReaderReady && reportingMobileReleaseCapability(current.target,state.sha,state)) {
        candidate=await readMobileCandidate(current.target,state.sha,state);
        // Artifact hashing may overlap a new occurrence, including another
        // build at the same source. Project its latest state without borrowing
        // the older occurrence's candidate identity.
        const latest=reportContext(target), latestBytes=fs.existsSync(latest.stateFile)?fs.readFileSync(latest.stateFile,'utf8'):'{}';
        if(latest.stateFile!==file || latestBytes!==bytes) {
          current=latest;file=current.stateFile;bytes=latestBytes;state=JSON.parse(bytes);candidate=undefined;
        }
      }
      const projection=admittedReportTarget(config,current.target,state),cachedGates=gateReports.get(target.id);
      const observations=cachedGates?.directory===projection.directory&&cachedGates.source===state.sha&&cachedGates.signature===state.signature?cachedGates.observations:state.gateObservations||[];
      const gates=await Promise.all(['build',...projection.stages].map(stage=>observations.find(value=>value.stage===stage)||readGate(config,projection,stage)));
      const value = { id: target.id, packageName: reportPackageName(target, state), phase: state.phase || 'not-run', stages: projection.stages, gateObservations:gates, completedStages: state.completedStages || [] };
      const ownership=dispatchJournal?.snapshot(dispatch.canonicalPackageOwner(target)).active;
      if(ownership && ['held','interrupted'].includes(ownership.status)) {
        value.phase='attention';
        value.stage=state.stage||'build';
      }
      if (!current.record || current.record.status==='blocked'&&current.record.reason==='stale-state') {
        if(source)value.buildCurrentSource=source;
      }
      if (current.buildCurrent) { value.buildCurrent = current.buildCurrent; value.retainedFailure = current.retainedFailure; }
      // Capability belongs to this runner version, not an in-flight intent read.
      value.recoverySupported = true; value.recoveryVersion = 2;
      if (state.recovery !== undefined) value.recovery = state.recovery;
      if (recordedRecoveryReaderReady) {
        try { const recorded=readRecordedRecovery(config.stateDirectory,target.id); if(recorded)value.recordedRecovery=recorded; }
        catch { console.error('Package retry history unavailable; original retry guards remain in force.'); }
      }
      if(mobileReaderReady) {
        const capability=reportingMobileReleaseCapability(current.target,state.sha,state);
        if(capability)value.mobileRelease={...capability,...(candidate?.sourceCommit===state.sha?{candidate}:{})};
      }
      for (const [output, input] of Object.entries({sourceCommit:'sha',deployedCommit:'deployedSha',observedCommit:'observedSha',stage:'stage',startedAt:'startedAt',completedAt:'completedAt',failedAt:'failedAt',checkedAt:'checkedAt'})) if (state[input] !== undefined) value[output] = state[input];
      if(state.queuedSource!==undefined)value.queuedSourceCommit=state.queuedSource;
      return value;
    }));
    const body = JSON.stringify(parsePackageCdReport(JSON.stringify({ reportedAt: new Date().toISOString(), intervalSeconds: config.intervalSeconds, targets,...(mobileStores===undefined?{}:{mobileStores}) })));
    if(config.report.runner){
      parsePackageCdRunnerReport(body);
      const response=await runnerRequest(config.report,'report',{method:'POST',body});
      await response.body?.cancel();
      if(!response.ok)throw Error('Report rejected');
      return;
    }
    const token = controllerDeployToken();
    const { accountId, namespaceId, key } = config.report;
    const response = await fetch('https://api.cloudflare.com/client/v4/accounts/' + accountId + '/storage/kv/namespaces/' + namespaceId + '/values/' + encodeURIComponent(key), {method:'PUT',headers:{Authorization:'Bearer ' + token,'Content-Type':'application/json'},body,signal:AbortSignal.timeout(3000)});
    await response.body?.cancel();
    if (!response.ok) throw Error('Report rejected');
  } catch { console.error('Package CD status report unavailable; release progress is unchanged.'); }
  finally { if(reportJournal!==buildJournal)reportJournal?.close(); }
}
async function readGate(config, target, stage) {
  const observation = { stage, observedAt: new Date().toISOString() };
  const initial=target.pipelinePlan?.stages.find(value=>value.id===stage)?.enabledByDefault!==false;
  if (!config.report) return { ...observation, revision: 0, enabled: initial };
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
    const token = controllerDeployToken();
    const response = await fetch('https://api.cloudflare.com/client/v4/accounts/' + accountId + '/storage/kv/namespaces/' + namespaceId + '/bulk/get', {method:'POST',headers:{Authorization:'Bearer ' + token,'Content-Type':'application/json'},body:JSON.stringify({keys:[gateKey],type:'text'}),signal:AbortSignal.timeout(3000)});
    if (!response.ok) throw Error('Gate unavailable');
    const result = await response.json();
    if (result.success !== true || !Object.hasOwn(result.result?.values || {}, gateKey)) throw Error('Gate unavailable');
    const gate = parsePackageCdGate(result.result.values[gateKey]);
    if(gate.revision===0)gate.enabled=initial;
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
  if (!config.report) return { available: false };
  try {
    let text;
    if (config.report.runner) {
      if (!Object.hasOwn(packageCdRunner.targets, target.id)) throw Error('Invalid recovery scope');
      text = await boundedResponse(await runnerRequest(config.report, 'recovery?' + new URLSearchParams({ targetId: target.id })), 4096);
    } else {
      const { accountId, namespaceId, key } = config.report;
      const recoveryKey = packageCdRecoveryKey(key, target.id);
      const token = controllerDeployToken();
      const response = await fetch('https://api.cloudflare.com/client/v4/accounts/' + accountId + '/storage/kv/namespaces/' + namespaceId + '/bulk/get', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ keys: [recoveryKey], type: 'text' }), signal: AbortSignal.timeout(3000) });
      const result = JSON.parse(await boundedResponse(response, 16384));
      if (result.success !== true || !Object.hasOwn(result.result?.values || {}, recoveryKey)) throw Error('Recovery unavailable');
      const value = result.result.values[recoveryKey];
      if (value !== null && typeof value !== 'string') throw Error('Recovery unavailable');
      text = value === null ? 'null' : value;
    }
    const request = parsePackageCdRecoveryRequest(text);
    if (request && request.targetId !== target.id) throw Error('Invalid recovery scope');
    return { available: true, request };
  } catch { return { available: false }; }
}
async function readBuildCurrent(config, target) {
  if (!freshBuild.supported(config,target)) {currentBuildSources.delete(target.id);return undefined;}
  try {
    const {accountId,namespaceId,key}=config.report, recordKey=packageCdBuildKey(key,target.id);
    const token=controllerDeployToken();
    const response=await fetch('https://api.cloudflare.com/client/v4/accounts/'+accountId+'/storage/kv/namespaces/'+namespaceId+'/bulk/get',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({keys:[recordKey],type:'text'}),signal:AbortSignal.timeout(3000)});
    const result=JSON.parse(await boundedResponse(response,16384));
    if(result.success!==true||!Object.hasOwn(result.result?.values||{},recordKey))throw Error('Build intent unavailable');
    const value=result.result.values[recordKey];
    if(value!==null&&typeof value!=='string')throw Error('Build intent unavailable');
    const request=parsePackageCdBuildRequest(value===null?'null':value);
    if(request&&request.targetId!==target.id)throw Error('Invalid build scope');
    const source=await freshBuild.observeMaster(config,target);
    // Reports may publish while these reads are pending. Replace or revoke the
    // last complete observation only after the whole lookup has settled.
    if(source)currentBuildSources.set(target.id,source);else currentBuildSources.delete(target.id);
    return request;
  } catch { currentBuildSources.delete(target.id);return undefined; }
}
function releaseSignature(config, target) {
  const buildScript = target.buildScript ?? 'build', rootScriptScope = target.rootScriptScope ?? 'all';
  return JSON.stringify([target.package, path.resolve(target.directory), config.branch, target.stages, target.inputs || [], ...(buildScript === 'build' ? [] : [buildScript]), ...(rootScriptScope === 'all' ? [] : [{ rootScriptScope }]),...(target.nativeBuildInput===undefined?[]:[{nativeBuildInput:target.nativeBuildInput}]),...(target.macNotaryProfile===undefined?[]:[{macNotaryProfile:target.macNotaryProfile}]),...(sourcePolicy.selected(target)?[process.platform==='win32'?{windowsPublicationSourcePolicy:sourcePolicy.MODE}:{macPublicationSourcePolicy:sourcePolicy.MODE}]:[]),...(target.pipelinePlan&&(target.pipelinePlan.steps.some(step=>step.employeeId)||target.pipelinePlan.steps.slice(1).some(step=>step.script!==stageScript(step.id)))?[{pipelineCommands:target.pipelinePlan.steps}]:[]),...(target.pipelinePlan?.dependencies?[{pipelineDependencies:target.pipelinePlan.dependencies}]:[])]);
}
async function release(config, target, retry, stopped, recovery = {}) {
  target={...target}; // Freeze this invocation; later config reads cannot alter it.
  const directory = target.directory;
  const statusFile = recovery.stateFile || path.join(config.stateDirectory, `${target.id}.json`);
  let recorder;
  const initialState=fs.existsSync(statusFile)?fs.readFileSync(statusFile,'utf8'):'{}';
  let state=JSON.parse(initialState);
  let recoveredStage = false, superseded = false, preserveState = false, completedRecovery;
  const assertCompletedRecovery=value=>{try{const proof=(recovery.assertCompletedCanaryRecovery||recovery.assertHistoricalCanaryRecovery)?.(value);if(!proof||completedRecovery&&JSON.stringify(proof)!==JSON.stringify(completedRecovery))throw Error('Completed publication recovery changed');completedRecovery=proof;return proof;}catch(error){preserveState=true;throw error;}};
  const pausedCanary = !retry && sourcePolicy.pausedCanary(state,target,assertCompletedRecovery);
  if(pausedCanary&&recovery.assertHistoricalCanaryRecovery)assertCompletedRecovery(state);
  let pausedSnapshot=pausedCanary&&receiptFiles.read(statusFile);
  if(pausedCanary&&(!pausedSnapshot||!pausedSnapshot.bytes.equals(Buffer.from(initialState))))throw Error('Original paused state changed before observation');
  const assertPausedState=()=>{try{if(!pausedSnapshot)throw Error('Original paused state unavailable');receiptFiles.unchanged(statusFile,pausedSnapshot);}catch(error){preserveState=true;throw error;}};
  const persist=()=>{
    if(pausedSnapshot)assertPausedState();write(statusFile,state);
    if(pausedSnapshot)try{const next=receiptFiles.read(statusFile);if(!next||!next.bytes.equals(Buffer.from(JSON.stringify(state,null,2)+'\n')))throw Error('Paused state changed during persistence');pausedSnapshot=next;}catch(error){preserveState=true;throw error;}
  };
  const save = async () => { recorder?.syncStatus();persist(); await publishReport(config); };
  const result = () => ({ completed: recoveredStage, ...(superseded ? {superseded:true} : {}) });
  const onCommand = () => {
    if (recovery.assertAdmission) recovery.assertAdmission();
    if (recovery.onCommand) state.recovery = recovery.onCommand();
    // A new native child cannot inherit the previous command's closure proof,
    // including when optional execution telemetry is unavailable after a crash.
    state.failureCommandClosed = false;
    delete state.capacityWait;
    persist();
  };
  const recordedDefinition=Boolean(state.execution&&!state.execution.config&&state.sha===git(directory,['rev-parse','HEAD'])&&['ready','paused','waiting','deploying','attention','build-failed'].includes(state.phase));
  if(!recordedDefinition||recovery.commandSuccessor)applyPackagePipeline(target,directory,recovery.commandSuccessor?.nextSource||git(directory,['rev-parse','HEAD']),config);
  let buildScript = target.buildScript ?? 'build';
  const rootScriptScope = target.rootScriptScope ?? 'all';
  // Preserve default build/scope receipts while binding explicit alternatives.
  let signature = releaseSignature(config, target);
  const commandSuccessor=recovery.commandSuccessor;
  if(commandSuccessor){
    if(commandSuccessor.stateFile!==statusFile||commandSuccessor.signature!==signature||commandSuccessor.nextSource!==recovery.packageSourceCommit)throw Error('Original command successor binding changed');
    commandSuccessor.assertUnchanged();
  }
  if (state.package && state.package !== target.package) throw Error(`${target.id}: existing state belongs to another package`);
  protectWorkspace(directory);
  // The controller lock cannot prove that a crashed owner's detached build
  // children exited. Preserve its frozen source until native inspection/retry.
  if (state.phase === 'building') { state.phase = 'attention'; state.stage = 'build'; await save(); }
  if (['deploying', 'attention'].includes(state.phase) && !retry && !commandSuccessor) {
    throw Error(`Unfinished package outcome needs inspection; use --retry ${target.id} after checking the original build/deployment`);
  }
  const pendingFetch = state.phase === 'waiting' && state.stage === 'build' && state.capacityBeforeFetch === true;
  const pendingBuild = !pendingFetch && (['paused', 'waiting'].includes(state.phase) || retry && ['attention','build-failed'].includes(state.phase)) && state.stage === 'build';
  const resuming = !commandSuccessor && (!pendingFetch && ['ready', 'paused', 'waiting'].includes(state.phase) || retry && ['deploying', 'attention','build-failed'].includes(state.phase));
  if (resuming && state.signature !== signature) throw Error('Restore the original build script and stage list before retrying a deployment');
  if(commandSuccessor && stopped())return {...result(),metadataOnly:true};
  // Observe even idle/unaffected targets, without creating a pending release.
  state.gateObservations = await Promise.all(['build', ...target.stages].map(stage => readGate(config, target, stage)));
  if(!commandSuccessor)await save();
  if (git(directory, ['status', '--porcelain', '--untracked-files=normal'])) throw Error(`${target.id}: source directory has uncommitted files`);
  if(commandSuccessor && git(directory,['rev-parse','HEAD'])!==(commandSuccessor.preparedSourceCommit||state.sha))throw Error('Closed command source changed before its successor');
  // Check before source fetch/checkout writes as well as every package command.
  try { storage.assertCapacity(storage.configuration(directory, config.stateDirectory)); }
  catch (error) {
    if(commandSuccessor){console.error(error.message);return {...result(),metadataOnly:true};}
    state.phase = 'waiting';
    state.stage = resuming ? state.stage || target.stages.find(stage => !state.completedStages?.includes(stage)) || target.stages[0] : 'build';
    if (!resuming) state.capacityBeforeFetch = true;
    state.error = error.message; await save(); return result();
  }
  delete state.capacityBeforeFetch;
  if (recovery.sourceCommit && git(directory, ['rev-parse','HEAD']) !== recovery.sourceCommit) throw Error('Admitted new-build source changed');
  if(commandSuccessor && stopped())return {...result(),metadataOnly:true};
  commandSuccessor?.assertUnchanged();
  await commandSuccessor?.assertGate?.();
  if (!resuming && !recovery.sourceCommit) {
    if(recovery.packageSourceCommit) {
      if(!/^[a-f0-9]{40}$/.test(recovery.packageSourceCommit))throw Error('Complete package dispatch source required');
      const capacity=storage.configuration(directory,config.stateDirectory);
      let previousClosure;
      const advanced=await freshBuild.advanceReusableSource({config,target,stateFile:statusFile,sourceCommit:recovery.packageSourceCommit,
        assertClaim:()=>{if(stopped())throw Error('Source advancement stopped');recovery.assertAdmission?.();commandSuccessor?.assertUnchanged(false);},
        assertReusable:previous=>{
          if(typeof recovery.assertClosedCommandPredecessor!=='function')throw Error('Reusable source requires native closed-target admission');
          const proof=recovery.assertClosedCommandPredecessor(previous.sourceCommit,target.id,state.checkedAt||state.completedAt);
          if(!proof||proof.status!=='closed'||proof.target_id!==target.id||(proof.target_source_commit??proof.source_commit)!==previous.sourceCommit||
              proof.exit_signal!==null||!Number.isSafeInteger(proof.worker_pid)||!proof.worker_birth||previousClosure&&JSON.stringify(proof)!==JSON.stringify(previousClosure))throw Error('Original reusable target closure changed');
          previousClosure=proof;
        }});
      if(!advanced){
        await storage.run('git',['fetch','--no-tags','--no-auto-maintenance','--no-recurse-submodules','origin',recovery.packageSourceCommit],{cwd:directory,stdio:'inherit',shell:false,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}},capacity);
        await storage.run('git',['merge','--ff-only',recovery.packageSourceCommit],{cwd:directory,stdio:'inherit',shell:false},capacity);
      }
    }else {
      if(workerMode)throw Error('Integrated package source observation unavailable; existing work is preserved');
      const requestId=path.basename(path.dirname(statusFile));
      if(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(requestId)&&require('./package-cd-build-source.cjs').readSourceLayout(config.stateDirectory,target.id,requestId))
        throw Error('Reusable source requires exact integrated package admission; existing work is preserved');
      git(directory, ['pull', '--ff-only', 'origin', config.branch]);
    }
  }
  const sha = git(directory, ['rev-parse', 'HEAD']);
  if(!recordedDefinition||!resuming)applyPackagePipeline(target,directory,sha,config);
  buildScript=target.buildScript??'build';signature=releaseSignature(config,target);
  if (!resuming && !recovery.sourceCommit && sha !== (recovery.packageSourceCommit||git(directory, ['rev-parse', 'FETCH_HEAD']))) throw Error('Dedicated checkout differs from the admitted integrated source');
  if (resuming && state.sha !== sha) throw Error('Pending deployment source changed; inspect it before retrying');
  commandSuccessor?.assertUnchanged(false);
  await commandSuccessor?.assertGate?.();
  recovery.onSource?.(sha,target.id);
  if (!retry && state.observedSha === sha && state.signature === signature && state.phase === 'idle') return result();
  const pkg = manifest(directory, target.package, buildScript);
  state.packageName = pkg.name;
  for (const stage of target.stages) if (!pkg.scripts[stageScript(stage,target)]) throw Error(`${target.package} has no deploy command for ${stage}`);
  const changed = Boolean(commandSuccessor) || state.signature !== signature || affected(directory, target.package, state.deployedSha, sha, target.inputs, rootScriptScope);
  if (!resuming && !retry && !changed) {
    delete state.queuedSource;
    state = { ...state, observedSha: sha, signature, phase: 'idle', checkedAt: new Date().toISOString() };
    await save(); return result();
  }
  if (!resuming) state = { id: target.id, package: target.package, packageName: pkg.name, sha, signature, deployedSha: state.deployedSha, completedAt: state.completedAt, gateObservations: state.gateObservations, dependencyInstall: state.dependencyInstall, completedStages: [], phase: 'building', startedAt: new Date().toISOString(), ...(sourcePolicy.selected(target)?{sourcePolicyEligible:true}:{}) };
  try{recorder=executionRecorder({state,target,runnerId:config.report?.runner||'agle',persist:()=>{if(!superseded&&!preserveState)persist();},...executionPublisher(config)});}catch{console.error('Package command execution reporting unavailable; command progress is unchanged.');}
  await save();
  try {
    if(recovery.commandSuccessor?.prepareOnly){state.phase='paused';state.stage='build';await save();return result();}
    if (!resuming || pendingBuild) {
      state.phase = 'building'; state.stage = 'build'; await save();
      let admittedHead;
      const admitBuild = async () => {
        if(state.sourcePolicyEligible===true)admittedHead=await latestRemoteHead(directory,config.branch,config.stateDirectory);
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
        persist();
        return true;
      };
      if (stopped()) { state.phase = 'waiting'; await save(); return result(); }
      if (!await admitBuild()) return result();
      console.log(`${target.id}: ${buildScript} ${sha}`);
      if(target.pipelinePlan?.steps[0]?.employeeId)stageScript('build',target);
      await run(directory, ['--dir', target.package, 'run', buildScript], sha, config.stateDirectory, onCommand,target.nativeBuildInput,recorder,'build',undefined,env=>{
        // A new actual build attempt cannot inherit a previous attempt's proof.
        if(state.sourceAdmission){delete state.sourceAdmission;persist();}
        if(state.sourcePolicyEligible!==true||!sourcePolicy.selected(target))return;
        // A changed head before native admission retains the strict legacy
        // publication rule; it cannot retrospectively qualify this build.
        const current=git(directory,['ls-remote','--exit-code','--refs','origin','refs/heads/'+config.branch]).split(/\s+/)[0];
        if(current!==sha||admittedHead!==sha)return;
        state.sourceAdmission=sourcePolicy.admit({state,target,stateFile:statusFile});persist();
        env[sourcePolicy.ENV]=JSON.stringify(state.sourceAdmission);
      },target.macNotaryProfile);
      if (recovery.stage === 'build') recoveredStage = true;
      state.phase = 'ready'; delete state.stage; await save();
    }
    if (git(directory, ['rev-parse', 'HEAD']) !== sha) throw Error('Source commit changed during build');
    if(!Array.isArray(state.completedStages)||new Set(state.completedStages).size!==state.completedStages.length||state.completedStages.some(stage=>!target.stages.includes(stage)||!stageDependencies(target,stage).every(id=>id==='build'||state.completedStages.includes(id))))throw Error('Original completed stage receipts are invalid');
    let blockedStage;
    for (const stage of target.stages) {
      if (state.completedStages.includes(stage)) continue;
      if(!stageDependencies(target,stage).every(id=>id==='build'||state.completedStages.includes(id))){blockedStage??={stage,phase:'waiting'};continue;}
      if (stopped()) return result();
      // Only a completed native command is a release-source boundary. Keep its
      // checkout and receipts frozen while importing the newest source objects.
      if (git(directory, ['rev-parse', 'HEAD']) !== sha) throw Error('Frozen deployment source changed');
      let newest;
      try {
        storage.assertCapacity(storage.configuration(directory, config.stateDirectory));
        newest = await latestRemoteHead(directory, config.branch, config.stateDirectory);
      } catch (error) {
        if(pausedCanary)assertPausedState();
        if(error.nativeClosureUnconfirmed){state.stage=stage;throw error;}
        state.phase = 'waiting'; state.stage = stage;
        state.error = error.capacityReason ? 'Release source check is waiting for storage capacity'
          : 'Latest release source could not be verified; publication remains pending';
        await save(); return result();
      }
      if (git(directory, ['rev-parse', 'HEAD']) !== sha) throw Error('Frozen deployment source changed during freshness verification');
      if (stopped()) return result();
      // Enabled package-owned stages finish the admitted frozen run. An
      // explicitly paused stage yields at this closed-command boundary so a
      // newer source can build without changing the publication gate.
      const relevant=newest!==sha&&affected(directory,target.package,sha,newest,target.inputs,rootScriptScope);
      if(pausedCanary)assertPausedState();
      const qualified=sourcePolicy.observeSuccessor(state,target,newest,relevant);
      let publishedYield=false,publishedClosure;
      if(qualified&&relevant&&pausedCanary&&stage==='verify-canary'&&recovery.assertSuccessfulPausedTarget&&
          descendant(directory,sha,newest)&&
          (await readGate(config,target,stage)).enabled===false){
        publishedClosure=recovery.assertSuccessfulPausedTarget(sha,target.id,pausedCanary.completedAt);
        // The proof does not grant a gate. Recheck both frozen admission and the
        // explicitly disabled QA boundary immediately before archiving.
        assertPausedState();sourcePolicy.controllerAdmission(state,target);
        publishedYield=(await readGate(config,target,stage)).enabled===false&&!stopped()&&
          sourcePolicy.pausedCanary(state,target,assertCompletedRecovery)?.id===pausedCanary.id&&releaseSignature(config,target)===state.signature;
      }
      const optionalYield=relevant&&optionalStage(target,stage)&&target.stages.filter(id=>!optionalStage(target,id)).every(id=>state.completedStages.includes(id))&&(await readGate(config,target,stage)).enabled===false;
      if (relevant && (optionalYield || publishedYield || !qualified &&
          (!target.pipelinePlan || (await readGate(config, target, stage)).enabled === false))) {
        if(publishedYield){assertPausedState();if(completedRecovery){assertCompletedRecovery(state);if(Date.parse(publishedClosure.finished_at)<Date.parse(completedRecovery.status.completedAt)){preserveState=true;throw Error('Publication worker closed before recovery settled');}}}
        const supersededAt = new Date().toISOString(), history = path.join(config.stateDirectory, 'superseded');
        fs.mkdirSync(history, { recursive: true, mode: 0o700 });
        const archiveName=`${target.id}-${sha}-${randomUUID()}.json`;
        // Close execution telemetry as superseded without persisting an interim
        // state before the durable archive/current-state pair is available.
        superseded=true;state.phase='superseded';await recorder?.close();recorder=undefined;
        if(publishedYield){assertPausedState();if(completedRecovery)assertCompletedRecovery(state);}
        write(path.join(history, archiveName), {
          ...state, phase:'superseded', pendingStage:stage, supersededBy:newest,
          supersededAt, commandClosed:true,
          ...(publishedYield?{publishedCanaryClosure:{attemptId:publishedClosure.id,worker:{pid:publishedClosure.worker_pid,birth:publishedClosure.worker_birth},targetId:publishedClosure.target_id,source:publishedClosure.target_source_commit,completedAt:pausedCanary.completedAt,finishedAt:publishedClosure.finished_at,closedPredecessors:publishedClosure.closed_predecessors,...(completedRecovery?{recovery:completedRecovery}:{})}}:{}),
        });
        state.phase='idle';state.checkedAt=supersededAt;state.supersededRelease=archiveName;
        delete state.observedSha;delete state.stage;delete state.error;
        persist();
        recovery.onSuperseded?.();
        await publishReport(config);
        console.log(`${target.id}: completed source ${sha} superseded by affected changes at ${newest}; selecting latest on the next check`);
        return result();
      }
      // Read again at the command boundary; observation does not cancel an in-flight command.
      const gate = await readGate(config, target, stage);
      if(pausedCanary)assertPausedState();
      state.gateObservations = [...(state.gateObservations || []).filter(value => value.stage !== stage), gate];
      if (gate.enabled !== true) {
        if(pausedCanary)assertPausedState();
        state.phase = gate.enabled === false ? 'paused' : 'waiting'; state.stage = stage;blockedStage??={stage,phase:state.phase};await save();continue;
      }
      if (stopped()) return result();
      state.phase = 'deploying'; state.stage = stage; persist();
      console.log(`${target.id}: deploy ${stage} ${sha}`);
      // Start directly after the fresh gate read; status publication cannot delay admission.
      const [command] = await Promise.allSettled([run(directory, ['--dir', target.package, 'run', stageScript(stage,target)], sha, config.stateDirectory, onCommand,target.nativeBuildInput,recorder,stage,target.pipelinePlan?.steps.find(step=>step.id===stage)?.employeeId,undefined,target.macNotaryProfile), publishReport(config)]);
      if (command.status === 'rejected') throw command.reason;
      state.completedStages.push(stage); state.phase = 'ready'; await save();
      if (recovery.stage === stage) recoveredStage = true;
    }
    const deliveryComplete=target.stages.filter(stage=>!optionalStage(target,stage)).every(stage=>state.completedStages.includes(stage));
    if(deliveryComplete){if(state.deployedSha!==sha||!state.completedAt)state.completedAt=new Date().toISOString();state.deployedSha=sha;state.observedSha=sha;}
    if(blockedStage){state.phase=blockedStage.phase;state.stage=blockedStage.stage;await save();return result();}
    if(!deliveryComplete)throw Error('Required delivery stages have no confirmed completion');
    Object.assign(state,{phase:'idle'});
    delete state.error; delete state.stage; await save();
    return result();
  } catch (error) {
    // Preserve the exact archived state if its journal/report settlement fails;
    // existing reconciliation binds it before another command is admitted.
    if(superseded||preserveState)throw error;
    state.phase = commandFailurePhase(error,state.stage,state.phase);
    state.error = error.message; state.failedAt = new Date().toISOString();
    state.failureCommandClosed = error.nativeClosureUnconfirmed !== true && error.packageCommandClosed === true;
    const capacityWait=capacityWaitRecord(state,error);
    if(capacityWait)state.capacityWait=capacityWait;else delete state.capacityWait;
    await save();
    if (recoveredStage) error.recoveryCompleted = true;
    throw error;
  } finally {await recorder?.close();}
}
function commandFailurePhase(error, stage, phase) {
  if (error.nativeClosureUnconfirmed) return 'attention';
  // A nested capacity gate may defer after the package wrapper started. Only
  // its positively closed command may wait; started work is never relabelled.
  if (error.capacityReason && (error.packageCommandStarted === false || error.packageCommandClosed === true)) return 'waiting';
  if (error.packageCommandStarted === true) return stage === 'build' ? 'build-failed' : 'attention';
  return phase === 'deploying' ? 'attention' : 'build-failed';
}
function canRequeueBuild(current) {
  return current.record?.status === 'blocked' && current.record.reason === 'native-work-active';
}
function canObserveBuildSelection(current) {
  return !current.record || canRequeueBuild(current) || current.record.status==='blocked'&&current.record.reason==='stale-state';
}
async function observeTargets(config, targets, stopped, writable) {
  const observed = [], recoveries = new Map(), builds = new Map();
  let failed = false;
  await Promise.all(targets.map(async target => {
    if (stopped()) return;
    try {
      // Only the package lease owner may reconcile an interrupted preparation.
      if (writable && buildJournal) freshBuild.reconcileBuild(config,target,buildJournal,releaseSignature(config,target));
      const current = targetContext(config,target), file = current.stateFile;
      if (current.record && freshBuild.continuesQueue(current.record) && !fs.existsSync(file)) throw Error('Owned new-build state unavailable; inspect the retained attempt');
      const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : {};
      if (!state || typeof state !== 'object' || Array.isArray(state) || state.package !== undefined && state.package !== target.package) throw Error('Existing state does not belong to this package');
      const projection=admittedReportTarget(config,current.target,state);
      const [gates,recovery,build] = await Promise.all([
        Promise.all(['build',...projection.stages].map(stage=>readGate(config,projection,stage))),
        readRecovery(config,target),
        buildJournal && canObserveBuildSelection(current) ? readBuildCurrent(config,target) : undefined,
      ]);
      gateReports.set(target.id,{directory:projection.directory,source:state.sha,signature:state.signature,observations:gates}); recoveries.set(target.id,recovery); builds.set(target.id,build);
      // The coordinator reads live worker state; it never overwrites it with an
      // earlier snapshot. Retained failures are immutable once a build is active.
      if (writable && (!current.record || freshBuild.continuesQueue(current.record) || canRequeueBuild(current))) write(file,{...state,gateObservations:gates});
      observed.push(target);
    } catch(error) { failed=true; console.error(`${target.id}: ${error.message}`); }
  }));
  return {observed,recoveries,builds,failed};
}
function nativeBuildInputReady(target) {
  if(sourcePolicy.buildInputConfigured(target))return true;
  console.error(`${target.id}: Host native build input is not configured; target admission deferred.`);
  return false;
}
async function runPass(config,targets,options,stopped,onSource,packageSourceCommit,workerAdmission) {
  targets=targets.filter(nativeBuildInputReady);
  let recoveryJournal, nativeHeld = false, packageWorkAttempted = false;
  const observation = await observeTargets(config,targets,stopped,true);
  const {recoveries,builds}=observation;
  const observed=targets.filter(target=>observation.observed.includes(target));
  let failed=observation.failed;
  try {
    await publishReport(config);

      for (const originalTarget of observed) {
        if (stopped()) break;
        let target=originalTarget,targetWorkAttempted=false,nativeInputCycle;
        try {
          let currentContext=targetContext(config,originalTarget);
          let file=currentContext.stateFile;
          if(currentContext.record?.status==='blocked'&&currentContext.record.reason==='preparation-failed'&&packageSourceCommit&&
              (await readGate(config,target,'build')).enabled===true){
            const advanced=await freshBuild.admitLatestPreparationSuccessor({config,target:originalTarget,journal:buildJournal,
              signature:releaseSignature(config,originalTarget),recoveryJournal:recoveryJournal??=createRecoveryJournal(config.stateDirectory),packageSourceCommit,
              publish:()=>publishReport(config),assertClosedPreparationPredecessor:workerAdmission?.assertClosedPreparationPredecessor,shouldStop:stopped});
            if(advanced){packageWorkAttempted=true;targetWorkAttempted=true;currentContext=targetContext(config,originalTarget);file=currentContext.stateFile;}
          }
          if (currentContext.record && !freshBuild.continuesQueue(currentContext.record) && !canRequeueBuild(currentContext) && freshBuild.originalQueueContext(currentContext).record) continue;

          const readState = () => JSON.parse(fs.readFileSync(file, 'utf8'));
          target=targetForRecovery(config,target,readState());
          const report = async recovery => {
            const state = readState(), next = parsePackageCdRecoveryStatus(recovery);
            const previous = state.recovery === undefined ? undefined : parsePackageCdRecoveryStatus(state.recovery);
            // Reprojecting terminal history must not replace the exact state
            // already admitted by a new-source command successor.
            if (!previous || ['requestId','status','requestedAt','reason','completedAt'].some(key => previous[key] !== next[key])) write(file, { ...state, recovery: next });
            await publishReport(config);
          };
          recoveryJournal ??= createRecoveryJournal(config.stateDirectory);
          if (await reconcileRecovery({ target, journal: recoveryJournal, report })) continue;
          const pendingRecovery=recoveryJournal.deferred(target.id);
          if (pendingRecovery && (!currentContext.record || canRequeueBuild(currentContext))) {
            const request=storedRequest(pendingRecovery),state=readState();
            const outcome=await consumeRecovery({request,target,state,signature:releaseSignature(config,target),sourceCommit:git(target.directory,['rev-parse','HEAD']),journal:recoveryJournal,readState,report,
              admit:input=>retryAdmission(input),
              execute:(onCommand)=>{packageWorkAttempted=true;targetWorkAttempted=true;return release(config,target,true,stopped,{onCommand,onSource,stage:request.stage});},
            });
            if(outcome.failed)failed=true;
            if(outcome.hold&&readState().recovery?.reason==='interrupted'){nativeHeld=true;break;}
            if(outcome.retried||outcome.hold)continue;
          }
          const buildRequest=builds.get(target.id);
          if (buildRequest && (!currentContext.record || canRequeueBuild(currentContext) || (buildRequest.expectedBuildRevision!==undefined||['attention','build-failed'].includes(readState().phase))&&currentContext.record.status==='blocked'&&currentContext.record.reason==='stale-state') && !recoveryJournal.deferred(target.id)) {
            const buildGate=await readGate(config,target,'build');
            if ((buildRequest.expectedBuildRevision===undefined ? buildGate.enabled!==true : buildGate.enabled!==false||buildGate.revision!==buildRequest.expectedBuildRevision) || stopped()) continue;
            storage.assertCapacity(storage.configuration(target.directory,config.stateDirectory));
            packageWorkAttempted=true;targetWorkAttempted=true;
            await freshBuild.admitBuild({config,target,request:buildRequest,buildGate,assertClosedCommandPredecessor:workerAdmission?.assertClosedCommandPredecessor,journal:buildJournal,signature:releaseSignature(config,target),recoveryJournal,readState,sourceCommit:packageSourceCommit,publish:()=>publishReport(config)});
            currentContext=targetContext(config,originalTarget);file=currentContext.stateFile;
            await publishReport(config);
            if (!currentContext.record) continue;
          }
          const failedBuild=readState(), requestedRecovery=recoveries.get(target.id)?.request;
          const recoveryClaim=requestedRecovery&&(recoveryJournal.get(requestedRecovery.requestId)||recoveryJournal.claimed(requestedRecovery));
          const retryPending=!recoveryClaim||['deferred','running'].includes(recoveryClaim.status)||recoveryClaim.reason==='interrupted';
          const matchingRetry=options['--retry']===target.id || retryPending && requestedRecovery && requestedRecovery.sourceCommit===failedBuild.sha && requestedRecovery.stage===failedBuild.stage && requestedRecovery.failedAt===failedBuild.failedAt;
          let ordinarySuccessor;
          if(options['--prepare-unstarted-build']){
            if(currentContext.record||recoveryJournal.deferred(target.id)||recoveryJournal.unresolved(target.id))throw Error('Unstarted preparation cannot replace recovery work');
            const nextSource=packageSourceCommit||await observeHead(config,target),nextTarget={...originalTarget};
            applyPackagePipeline(nextTarget,target.directory,nextSource,config);
            ordinarySuccessor=await preserveUnstartedBuild({config,target:nextTarget,stateFile:file,requestFile:options['--prepare-unstarted-build'],nextSource,
              signature:releaseSignature(config,nextTarget),readBuildGate:()=>readGate(config,target,'build'),
              assertNativeUnstarted:(createdAt,source)=>workerAdmission?.assertUnstartedTarget?.(target.id,createdAt,source),
              assertRecoveryClosed:()=>{if(recoveryJournal.deferred(target.id)||recoveryJournal.unresolved(target.id))throw Error('Unstarted recovery custody changed');}});
            target=nextTarget;
          }
          const failedCommand=['build-failed','attention'].includes(failedBuild.phase)||failedBuild.phase==='waiting'&&failedBuild.error&&failedBuild.failureCommandClosed===true||pausedClosedCommandFailure(config,target,failedBuild);
          if(failedCommand&&!matchingRetry&&options['--retry']!==target.id){
            const nextSource=packageSourceCommit||await observeHead(config,currentContext.target);
            if(stopped())continue;
            if(nextSource&&nextSource!==failedBuild.sha&&affected(currentContext.target.directory,currentContext.target.package,failedBuild.sha,nextSource,currentContext.target.inputs,currentContext.target.rootScriptScope??'all')){
              if((await readGate(config,target,'build')).enabled!==true)continue;
              storage.assertCapacity(storage.configuration(currentContext.target.directory,config.stateDirectory));
              let successor;
              try{
                const successorTarget={...originalTarget};
                applyPackagePipeline(successorTarget,currentContext.target.directory,nextSource,config);
                successor=await freshBuild.admitLatestCommandSuccessor({config,target:successorTarget,journal:buildJournal,signature:releaseSignature(config,successorTarget),recoveryJournal,packageSourceCommit:nextSource,
                  publish:()=>publishReport(config),assertClosedCommandPredecessor:workerAdmission?.assertClosedCommandPredecessor,assertCurrentTargetPreparation:workerAdmission?.assertCurrentTargetPreparation,serialOwner:workerAdmission?.serialOwner,shouldStop:stopped});
              }finally{if(successor!==false&&!successor?.ordinary){packageWorkAttempted=true;targetWorkAttempted=true;}}
              ordinarySuccessor=successor?.ordinary;
              currentContext=targetContext(config,originalTarget);file=currentContext.stateFile;
              await publishReport(config);
              if(!successor)continue;
            }
          }
          // A changed Store build descriptor is a new native build cycle even
          // when its authored source is unchanged. No other signature delta
          // gains this admission, and Retry keeps its original frozen meaning.
          if(!ordinarySuccessor&&failedCommand&&!matchingRetry&&options['--retry']!==target.id&&!currentContext.record&&packageSourceCommit===failedBuild.sha){
            const cycle=require('./package-cd-host-native-input-cycle.cjs');
            if(cycle.candidate(config,target,failedBuild,packageSourceCommit)){
              const assertRecoveryClosed=()=>{if(recoveryJournal.deferred(target.id)||recoveryJournal.unresolved(target.id)||recoveries.get(target.id)?.available!==true||recoveries.get(target.id)?.request)throw Error('Host native-input recovery custody unavailable');};
              assertRecoveryClosed();if(stopped()||(await readGate(config,target,'build')).enabled!==true)continue;
              storage.assertCapacity(storage.configuration(target.directory,config.stateDirectory));
              nativeInputCycle=await cycle.prepare({config,target,state:failedBuild,stateFile:file,nextSource:packageSourceCommit,assertCurrentTargetPreparation:workerAdmission?.assertCurrentTargetPreparation});
              if(!nativeInputCycle)continue;
              ordinarySuccessor=await require('./package-cd-failed-build.cjs').preserveClosedCommandFailure({config,target,stateFile:file,nextSource:packageSourceCommit,nativeInputCycle:nativeInputCycle.cycle,
                assertClosedCommandPredecessor:workerAdmission?.assertClosedHostNativeInputPredecessor,assertRecoveryClosed});
              if(!ordinarySuccessor)continue;
              ordinarySuccessor.assertGate=async()=>{assertRecoveryClosed();await nativeInputCycle.verify();if(stopped()||(await readGate(config,target,'build')).enabled!==true)throw Error('Host native-input build gate is not enabled');storage.assertCapacity(storage.configuration(target.directory,config.stateDirectory));};
            }
          }
          currentContext=freshBuild.originalQueueContext(currentContext);
          if (currentContext.record) {
            if (!freshBuild.continuesQueue(currentContext.record)) continue;
            if(currentContext.record.status==='completed' && currentContext.record.signature!==releaseSignature(config,originalTarget)) {
              await freshBuild.adoptCompletedStagePlan({config,target:originalTarget,journal:buildJournal,
                signatureFor:target=>releaseSignature(config,target),recoveryJournal,
                assertClosedTargetSource:workerAdmission?.assertClosedTargetSource});
            }
            currentContext=freshBuild.assertActive(config,originalTarget,buildJournal,releaseSignature(config,originalTarget));
            target=currentContext.target; file=currentContext.stateFile;
          }
          const reported=readState();let completedRecoveryEligible=false;
          const assertCompletedCanaryRecovery=state=>{const current=recoveries.get(target.id);if(current?.available!==true)throw Error('Current recovery selector unavailable');return completedCanaryRecovery({state,target,journal:recoveryJournal,requested:current.request});};
          if(reported.recovery!==undefined)completedRecoveryEligible=Boolean(sourcePolicy.pausedCanary(reported,target,assertCompletedCanaryRecovery));
          let historicalRecoveryEligible=false;
          const assertHistoricalCanaryRecovery=state=>{const current=recoveries.get(target.id);if(current?.available!==true)throw Error('Current recovery selector unavailable');return historicalCanaryRecovery({state,target,journal:recoveryJournal,requested:current.request,isAncestor:(source,next)=>descendant(target.directory,source,next)});};
          if(reported.recovery===undefined&&recoveries.get(target.id)?.available===true&&recoveries.get(target.id)?.request&&sourcePolicy.pausedCanary(reported,target)) {
            try{assertHistoricalCanaryRecovery(reported);historicalRecoveryEligible=true;}catch{/* Unknown or current recovery remains held. */}
          }
          const freshOptions={...(!recoveryJournal.deferred(target.id)&&!recoveryJournal.unresolved(target.id)&&(!recoveries.get(target.id)?.request||completedRecoveryEligible||historicalRecoveryEligible)?{assertSuccessfulPausedTarget:workerAdmission?.assertSuccessfulPausedTarget,...(completedRecoveryEligible?{assertCompletedCanaryRecovery}:{}),...(historicalRecoveryEligible?{assertHistoricalCanaryRecovery}:{})}:{}),assertClosedCommandPredecessor:workerAdmission?.assertClosedCommandPredecessor,packageSourceCommit:ordinarySuccessor?.nextSource||packageSourceCommit,...(ordinarySuccessor?{commandSuccessor:ordinarySuccessor}:{}),...(currentContext.record ? {stateFile:file,...(currentContext.record.status === 'active' ? {sourceCommit:currentContext.executionSource} : {}),assertAdmission:()=>freshBuild.assertActive(config,originalTarget,buildJournal,releaseSignature(config,originalTarget)),onSuperseded:()=>freshBuild.supersedeBuild(config,originalTarget,buildJournal,releaseSignature(config,originalTarget))} : {})};
          const deferred = recoveryJournal.deferred(target.id);
          const request = deferred ? storedRequest(deferred) : recoveries.get(target.id)?.request;
          if (request && (deferred || !options['--retry'])) {
            const state = readState();
            const result = await consumeRecovery({ request, target, state, signature: releaseSignature(config, target),
              sourceCommit: deferred || ['attention','build-failed'].includes(state.phase) ? git(target.directory, ['rev-parse', 'HEAD']) : undefined,
              journal: recoveryJournal, readState, report,
              admit: input => retryAdmission(input),
              execute: (onCommand) => {packageWorkAttempted=true;targetWorkAttempted=true;return release(config, target, true, stopped, { ...freshOptions, onCommand, onSource, stage: request.stage });},
            });
            if (result.failed) failed = true;
            if (result.hold && readState().recovery?.reason === 'interrupted') { nativeHeld=true; break; }
            if (result.retried || result.hold) continue;
          }
          const current = readState();
          if (options['--retry'] === target.id && ['attention','build-failed'].includes(current.phase)) {
            const request = {targetId:target.id,sourceCommit:current.sha,stage:current.stage,failedAt:current.failedAt};
            const cliAdmission = await retryAdmission({target,state:current,request});
            if (!cliAdmission.allowed) throw Error('Original package retry requires native closure: ' + cliAdmission.reason);
          }
          let automaticRetry=false;
          if((['attention','build-failed'].includes(current.phase)||current.phase==='waiting'&&current.error&&current.failureCommandClosed===true)&&options['--retry']!==target.id&&!ordinarySuccessor){
            if(stopped()||recoveryJournal.deferred(target.id)||recoveryJournal.unresolved(target.id))continue;
            const decision=automaticRetryDecision({state:current,target,signature:releaseSignature(config,target),sourceCommit:git(target.directory,['rev-parse','HEAD']),intervalSeconds:config.intervalSeconds,runnerId:config.report?.runner||'agle',
              pkg:manifest(target.directory,target.package,target.buildScript??'build')});
            if(!decision.due)continue;
            const admission=await retryAdmission({target,state:current,request:{targetId:target.id,sourceCommit:current.sha,stage:current.stage,failedAt:current.failedAt}});
            if(!admission.allowed)continue;
            automaticRetry=true;
          }
          const previousPackageWork=packageWorkAttempted,previousTargetWork=targetWorkAttempted;
          packageWorkAttempted=true;targetWorkAttempted=true;
          const released=await release(config, target, options['--retry'] === target.id||automaticRetry, stopped, {...freshOptions,onSource});
          // Only the successor's explicit pre-fetch deferral proves no source
          // preparation or package command was attempted in this release call.
          if(released.metadataOnly===true){packageWorkAttempted=previousPackageWork;targetWorkAttempted=previousTargetWork;}
          if (currentContext.record?.status === 'active') {
            const finished=readState();
            if (finished.phase === 'idle' && finished.sha === currentContext.executionSource && finished.deployedSha === finished.sha && target.stages.every(stage=>finished.completedStages?.includes(stage))) buildJournal.finish(target.id,'completed');
          }
        }
        catch (error) { failed = true; console.error(`${target.id}: ${error.message}`); if (error.nativeClosureUnconfirmed) { nativeHeld = true; break; } }
        finally { await nativeInputCycle?.close(); if(!targetWorkAttempted&&!nativeHeld)workerAdmission?.noteTargetMetadataOnly?.(originalTarget.id); }
      }

    await publishReport(config);
    return {failed,nativeHeld,metadataOnly:!packageWorkAttempted};
  } finally { recoveryJournal?.close(); }
}
async function observeHead(config,target) {
  try {
    const {stdout}=await exec('git',['ls-remote','--exit-code','origin','refs/heads/'+config.branch],{cwd:target.directory,encoding:'utf8',timeout:15000,maxBuffer:1024,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}});
    const parts=stdout.trim().split(/\s+/);
    if(parts.length===2 && /^[a-f0-9]{40}$/.test(parts[0]) && parts[1]==='refs/heads/'+config.branch) return parts[0];
  } catch { /* Keep the last durable observation on a transport outage. */ }
}
async function publishReadOnlyStatus(config,targets) {
  if(workerMode||buildJournal||dispatchJournal)throw Error('Stopped controller status owner required');
  buildJournal=freshBuild.createBuildJournal(config.stateDirectory,true);
  try {
    const nativeTargets=config.targets.filter(target=>!target.platform||target.platform===process.platform);
    const ownership=readCapacityOwnership(config.stateDirectory,[...new Set(nativeTargets.map(dispatch.canonicalPackageOwner))]);
    dispatchJournal={snapshot:owner=>({active:ownership.get(owner)})};
    // Read committed state and fixed remote metadata only. No source fetch,
    // journal reconciliation, target writes or package command is admitted.
    await Promise.all(targets.map(async target=>{
      const current=targetContext(config,target);
      const state=fs.existsSync(current.stateFile)?JSON.parse(fs.readFileSync(current.stateFile,'utf8')):{},projection=admittedReportTarget(config,current.target,state);
      const [gates]=await Promise.all([Promise.all(['build',...projection.stages].map(stage=>readGate(config,projection,stage))),readRecovery(config,target),
        freshBuild.supported(config,target)&&canObserveBuildSelection(current)?readBuildCurrent(config,target):undefined]);
      gateReports.set(target.id,{directory:projection.directory,source:state.sha,signature:state.signature,observations:gates});
    }));
    await publishReport(config);
  }finally{buildJournal?.close();buildJournal=undefined;dispatchJournal=undefined;}
}
async function reserveOrReportCapacity({config,configPath,args,reservationId,targets,watch=false,shouldStop=()=>false}) {
  for(let attempt=0;attempt<2&&!shouldStop();attempt++) {
    // A distinct, nonallocating phase runs before dispatch admission. Status
    // publication never authorizes or performs collection.
    if(!reservationId)await runClosedOutputMaintenance({config,shouldStop});
    try {return await dispatchReservation({config,configPath,args,reservationId});}
    catch(error) {
      if(!error.capacityReason)throw error;
      console.error(error.message);
      // The existing outer watch loop owns cadence. Do not remain indefinitely
      // inside status-only polling while below-floor maintenance is due again.
      const status=await runCapacityStatus({config,watch:false,shouldStop,publish:()=>publishReadOnlyStatus(config,targets)});
      if(!status.capacityReady)return {reserved:false,exitCode:0};
    }
  }
  return {reserved:false,exitCode:0};
}
async function main() {
  let invocation, returned=false;
  try { const result=await runMain(value=>{invocation=value;}); returned=true; return result; }
  finally { await invocation?.close({returned,exitCode:process.exitCode??0}); }
}
async function runMain(setInvocation) {
  const args=process.argv.slice(2).filter(arg=>arg!=='--'), options={};
  for(let i=0;i<args.length;i++) {
    const key=args[i];
    if(['--watch','--status','--plan'].includes(key)) options[key]=true;
    else if(['--config','--target','--retry','--prepare-unstarted-build','--package-worker','--dispatch-reserved','--controller-generation'].includes(key) && args[i+1] && !args[i+1].startsWith('--') && !Object.hasOwn(options,key)) options[key]=args[++i];
    else throw Error('Usage: package-cd.cjs --config <file> [--watch | --status | --plan] [--target <id>] [--retry <id> | --prepare-unstarted-build <private-request.json>]');
  }
  if(!options['--config'])throw Error('Provide --config <file>');
  if(options['--watch']&&options['--retry'])throw Error('Retry is a one-time operator action');
  if(options['--prepare-unstarted-build']&&(!options['--target']||['--watch','--retry','--status','--plan'].some(key=>options[key])||!path.isAbsolute(options['--prepare-unstarted-build'])))throw Error('Unstarted preparation requires one explicit finite target and private request');
  const configPath=fs.realpathSync(path.resolve(options['--config'])),config=configAt(configPath);
  let invocation;
  if(options['--controller-generation']&&process.env.AGLIT_PACKAGE_CD_INSTALLED_WATCHER!==undefined)throw Error('One original controller invocation required');
  if(options['--controller-generation']) {
    invocation=controller.validateInvocation({config,configPath,args,entryScript:__filename});
    setInvocation(invocation);
    // The immutable parent can create active.json in the SQLite gap. Only this
    // authenticated new child coordinates with the original native collector,
    // before any package reservation/worker admission. Unknown holders refuse.
    await invocation.waitForSourceCollector?.();
    args.splice(0,args.length,...invocation.args);
    delete options['--controller-generation'];
  }else if(process.env.AGLIT_PACKAGE_CD_CONTROLLER_INVOCATION!==undefined)throw Error('Original controller generation invocation required');
  else if(process.env.AGLIT_PACKAGE_CD_INSTALLED_WATCHER!==undefined){invocation=controller.validateInstalledWatcher({config,configPath,args,entryScript:__filename});setInvocation(invocation);}
  workerMode=options['--package-worker']!==undefined;
  if(workerMode && (options['--watch']||options['--plan']||options['--status']||options['--dispatch-reserved']||!supportsDispatchReservation()))throw Error('Invalid internal package worker mode');
  if(options['--dispatch-reserved']&&!supportsDispatchReservation())throw Error('Reserved dispatch is unavailable on this platform');
  if(workerMode)dispatch.validatePackageOwner(options['--package-worker']);
  const targets=config.targets.filter(target=>(!target.platform||target.platform===process.platform)&&(!options['--target']||target.id===options['--target'])&&(!options['--retry']||target.id===options['--retry'])&&(!workerMode||dispatch.canonicalPackageOwner(target)===options['--package-worker']));
  if(!targets.length)throw Error('No matching targets on this platform');
  // An explicit finite target retains the same reservation, journal and worker
  // lane. Its coordinator need not wait for unrelated workflows to drain.
  const finiteTargetCoordinator=process.platform==='darwin'&&supportsDispatchReservation()&&!workerMode&&!invocation&&
    typeof options['--target']==='string'&&targets.length===1&&!options['--watch']&&!options['--status']&&!options['--plan'];
  // Keep the canonical four-argument LaunchAgent stable. Its installed watcher
  // observes the configured targets; normal package updates replace its code.
  if(process.platform==='darwin'&&config.report?.key==='package-cd:agle'&&!invocation&&args.length===2&&args[0]==='--config'&&args[1]===configPath) {
    const result=await controller.runController({config,configPath,args,entryScript:__filename,publishStatus:()=>publishReadOnlyStatus(config,targets)});
    process.exitCode=result.exitCode;return;
  }
  if(options['--plan']) { for(const target of targets)applyPackagePipeline(target,target.directory,git(target.directory,['rev-parse','HEAD']),config);console.log(JSON.stringify(targets.map(target=>({...target,commands:[`pnpm run ${target.buildScript??'build'}`,...target.stages.map(stage=>`pnpm run ${stageScript(stage,target)}`)]})),null,2));return; }
  if(options['--status']) {
    const journal=process.platform==='darwin'?freshBuild.createBuildJournal(config.stateDirectory,true):undefined;
    try { for(const target of targets) { const file=freshBuild.context(config,target,journal).stateFile;console.log(fs.existsSync(file)?fs.readFileSync(file,'utf8'):JSON.stringify({id:target.id,phase:'not-run'})); } } finally {journal?.close();}return;
  }
  let reservation;
  if(!workerMode && supportsDispatchReservation()) {
    // Each drained pass keeps independent invocation custody. Idle polling
    // creates no machine build mutex; canonical package lanes remain exclusive.
    if(options['--watch']&&!options['--dispatch-reserved']) {
      let outerStopping=invocation?.shouldStop()===true;
      const stopOuter=()=>{outerStopping=true;};
      process.on('SIGTERM',stopOuter);process.on('SIGINT',stopOuter);
      try {
        while(!outerStopping) {
          const result=await reserveOrReportCapacity({config,configPath,args:args.filter(arg=>arg!=='--watch'),targets,watch:true,shouldStop:()=>outerStopping});
          if(result.exitCode)process.exitCode=result.exitCode;
          for(let seconds=0;seconds<config.intervalSeconds&&!outerStopping;seconds++)await new Promise(resolve=>setTimeout(resolve,1000));
        }
      }finally{process.off('SIGTERM',stopOuter);process.off('SIGINT',stopOuter);}
      return;
    }
    reservation=await reserveOrReportCapacity({config,configPath,args,reservationId:options['--dispatch-reserved'],targets,shouldStop:()=>invocation?.shouldStop()===true});
    if(!reservation.reserved){process.exitCode=reservation.exitCode;return;}
  }
  fs.mkdirSync(config.stateDirectory,{recursive:true,mode:0o700});
  let lock,lane,workerJournal,workerBinding,dispatcher,heartbeat,stopping=false,serialLockHeld=false;
  const stopped=()=>stopping||reservation?.shouldStop()===true||invocation?.shouldStop()===true;
  const stop=()=>{stopping=true;};
  process.on('SIGTERM',stop);process.on('SIGINT',stop);
  try {
    if(workerMode) {
      lane=dispatch.acquirePackageLane(config.stateDirectory,options['--package-worker']);
      if(lane.busy){process.exitCode=dispatch.busyExitCode;return;}
      workerJournal=dispatch.createDispatchJournal(config.stateDirectory);
      workerBinding=dispatch.validatedWorkerBinding({stateDirectory:config.stateDirectory,owner:options['--package-worker'],journal:workerJournal});
      workerJournal.attachWorker(workerBinding.owner,workerBinding.attemptId,workerBinding);
    } else {
      const file=path.join(config.stateDirectory,finiteTargetCoordinator?'runner-'+dispatch.canonicalPackageOwner(targets[0])+'-coordinator.sqlite':'runner-lock.sqlite');
      let original;
      if(finiteTargetCoordinator){
        try{fs.closeSync(fs.openSync(file,'wx',0o600));}catch(error){if(error.code!=='EEXIST')throw error;}
        original=fs.lstatSync(file);
        if(!original.isFile()||original.isSymbolicLink()||original.nlink!==1||original.uid!==process.getuid()||original.mode&0o077||fs.realpathSync(file)!==file)throw Error('Private package coordinator lease required');
      }
      lock=new DatabaseSync(file);
      if(original){const held=fs.lstatSync(file);if(['dev','ino','uid','mode','nlink'].some(key=>held[key]!==original[key]))throw Error('Package coordinator lease changed');}
      try {lock.exec('BEGIN EXCLUSIVE');serialLockHeld=true;}catch{throw Error('Another package CD runner is active');}
    }
    // The finite coordinator still reports every configured target from its
    // existing journal; it never reconciles or executes a sibling's state.
    if(process.platform==='darwin'&&(finiteTargetCoordinator?config.targets:targets).some(target=>freshBuild.supported(config,target)))buildJournal=freshBuild.createBuildJournal(config.stateDirectory);
    if(workerMode) {
      let noted=false;
      const packageSourceCommit=workerJournal.snapshot(workerBinding.owner).active.requested_source;
      const outcome=await runPass(config,targets,options,stopped,(sha,targetId)=>{
        workerJournal.noteTargetSource(workerBinding.owner,workerBinding.attemptId,targetId,sha);
        if(!noted){workerJournal.noteSource(workerBinding.owner,sha);noted=true;}
      },packageSourceCommit,
        {assertClosedPreparationPredecessor:(source,targetId,requestedAt)=>workerJournal.assertClosedPreparationPredecessor(workerBinding.owner,workerBinding.attemptId,source,targetId,requestedAt),
          assertUnstartedTarget:(targetId,createdAt,source)=>workerJournal.assertUnstartedTarget(workerBinding.owner,workerBinding.attemptId,targetId,createdAt,source),
          assertClosedCommandPredecessor:(source,targetId,failedAt)=>workerJournal.assertClosedCommandPredecessor(workerBinding.owner,workerBinding.attemptId,source,targetId,failedAt),
          assertClosedHostNativeInputPredecessor:(source,targetId,failedAt)=>workerJournal.assertClosedHostNativeInputPredecessor(workerBinding.owner,workerBinding.attemptId,source,targetId,failedAt),
          assertCurrentTargetPreparation:(targetId,source)=>workerJournal.assertCurrentTargetPreparation(workerBinding.owner,workerBinding.attemptId,targetId,source),
          assertClosedTargetSource:(source,targetId,completedAt)=>workerJournal.assertClosedTargetPredecessor(workerBinding.owner,workerBinding.attemptId,source,targetId,completedAt),
          assertSuccessfulPausedTarget:(source,targetId,completedAt)=>workerJournal.assertSuccessfulPausedTarget(workerBinding.owner,workerBinding.attemptId,source,targetId,completedAt),
          noteTargetMetadataOnly:targetId=>workerJournal.noteTargetMetadataOnly(workerBinding.owner,workerBinding.attemptId,targetId)});
      // This receipt is written while the package lease is still held and only
      // after all awaited command/cleanup paths have returned. It says nothing
      // about publication success; per-target state remains authoritative.
      workerJournal.complete(workerBinding.owner,workerBinding.attemptId,{outcome:outcome.nativeHeld?'held':'closed',metadataOnly:!outcome.nativeHeld&&outcome.metadataOnly===true});
      if(outcome.failed)process.exitCode=1;
      return;
    }
    if(reservation) {
      let failed=false, oneTimeRetryClosed=false;
      const workerArgs=['--target','--retry','--prepare-unstarted-build'].flatMap(key=>options[key]?[key,options[key]]:[]);
      dispatcher=dispatch.createPackageDispatcher({configPath,scriptPath:__filename,stateDirectory:config.stateDirectory,targets,intervalMs:config.intervalSeconds*1000,workerArgs,workerEnv:base=>reservation.workerEnv(base),
        admit:async(_owner,configured)=>oneTimeRetryClosed?[]:configured.filter(nativeBuildInputReady).map(target=>target.id),
        observe:async journal=>{
          await Promise.all([...new Set(targets.map(dispatch.canonicalPackageOwner))].map(async owner=>{
            const target=targets.find(item=>dispatch.canonicalPackageOwner(item)===owner),sha=await observeHead(config,target);
            if(sha)journal.observe(owner,{sourceCommit:sha});
          }));
        },
        publish:async()=>{await observeTargets(config,targets,stopped,false);await publishReport(config);},
        onExit:async result=>{
          if(result.exitCode!==0)failed=true;
          // A finite --retry belongs to one admitted native attempt. Keep busy
          // admission waiting and uncertain custody held, but never force a new
          // build after that attempt has durably closed (success or failure).
          if(options['--retry']&&result.outcome==='closed')oneTimeRetryClosed=true;
        },
        onError:kind=>{failed=true;console.error('Package CD '+kind+'; admitted work is preserved.');},
      });
      dispatchJournal=dispatcher.journal;
      heartbeat=config.report?setInterval(()=>{if(!reportPending)void publishReport(config);},60000):undefined;
      let nextTick=0;
      do {
        if(!stopped()&&Date.now()>=nextTick){await dispatcher.tick();nextTick=Date.now()+config.intervalSeconds*1000;}
        if(stopped()||oneTimeRetryClosed||!options['--watch']&&dispatcher.settled&&!dispatcher.hasUnclosedWork())break;
        // Continue polling idle package lanes while another package is building.
        await new Promise(resolve=>setTimeout(resolve,Math.min(1000,config.intervalSeconds*1000)));
      }while(true);
      await dispatcher.drain();
      if(failed)process.exitCode=1;
    }else {
      // Preserve native Windows host custody until its parallel reservation is
      // qualified. Its existing serial runner still advances every enabled step.
      heartbeat=config.report?setInterval(()=>{if(!reportPending)void publishReport(config);},60000):undefined;
      do {
        const result=await runPass(config,targets,options,stopped,undefined,undefined,
          {serialOwner:()=>!workerMode&&serialLockHeld&&lock?.isOpen===true});
        if(result.failed)process.exitCode=1;
        if(!options['--watch'])break;
        for(let seconds=0;seconds<config.intervalSeconds&&!stopped();seconds++)await new Promise(resolve=>setTimeout(resolve,1000));
      }while(!stopped());
    }
  }finally {
    if(heartbeat!==undefined)clearInterval(heartbeat);
    process.off('SIGTERM',stop);process.off('SIGINT',stop);
    try{if(dispatcher){await dispatcher.drain();await dispatcher.close();}await reportPending;}
    finally{try{buildJournal?.close();buildJournal=undefined;dispatchJournal=undefined;workerJournal?.close();}finally{lane?.close?.();serialLockHeld=false;lock?.close();reservation?.close();}}
  }
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { controllerDeployToken, commandFailurePhase, configAt, affected, latestRemoteHead, publishReport, writeReport, readGate, readRecovery, protectWorkspace, releaseSignature, applyPackagePipeline, admittedReportTarget, stageDependencies, release, observeTargets, targetForRecovery };
