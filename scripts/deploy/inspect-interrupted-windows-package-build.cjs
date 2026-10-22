'use strict';
// Read-only first: this does not restore an interrupted command's closure marker.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const files=require('./package-receipt-files.cjs');
const schema=require('./inspect-interrupted-windows-package-build.schema.json');
const custody=require('./customer-controller-windows-custody.cjs');
const {parsePipelineExecution}=require('../../packages/pipeline-app/src/package-cd-report.cjs');
const ROOT=path.resolve(__dirname,'../..');
const OWN=['scripts/deploy/inspect-interrupted-windows-package-build.cjs','scripts/deploy/inspect-interrupted-windows-package-build.ps1','scripts/deploy/inspect-interrupted-windows-package-build.schema.json','scripts/deploy/package-publication-windows-retirement.ps1','scripts/deploy/package-receipt-files.cjs','scripts/deploy/pipeline-windows-private.cjs','scripts/deploy/customer-controller-windows-custody.cjs','scripts/deploy/customer-controller-windows-custody.schema.json','packages/pipeline-app/src/package-cd-report.cjs'];
const need=(v,code='interrupted-windows-build-inspection-unavailable')=>{if(!v)throw Error(code);};
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const json=v=>Buffer.from(JSON.stringify(v)+'\n');
const stamp=s=>[s.dev,s.ino,s.size,s.nlink,s.mtimeNs,s.ctimeNs].map(String).join(':');
function heldFile(file,expected){
 const named=fs.lstatSync(file,{bigint:true});need(named.isFile()&&!named.isSymbolicLink()&&named.nlink===1n&&named.size>0n&&named.size<=2097152n,'interrupted-windows-build-source-unavailable');const fd=fs.openSync(file,'r');let closed=false;
 try{const opened=fs.fstatSync(fd,{bigint:true});need(['dev','ino','size','nlink'].every(k=>opened[k]===named[k]),'interrupted-windows-build-input-changed');const pathStamp=stamp(named),fdStamp=stamp(opened);
  const unchanged=()=>{need(!closed&&stamp(fs.fstatSync(fd,{bigint:true}))===fdStamp&&stamp(fs.lstatSync(file,{bigint:true}))===pathStamp,'interrupted-windows-build-input-changed');};
  const bounded=Buffer.alloc(Number(named.size)+1);let size=0;while(size<bounded.length){const n=fs.readSync(fd,bounded,size,bounded.length-size,size);if(!n)break;size+=n;}need(size===Number(named.size),'interrupted-windows-build-input-changed');const bytes=bounded.subarray(0,size);need(!expected||hash(bytes)===expected,'interrupted-windows-build-input-changed');unchanged();
  return {bytes,unchanged,verifyBytes(){
    unchanged();const current=Buffer.alloc(bytes.length+1);let read=0;
    while(read<current.length){const count=fs.readSync(fd,current,read,current.length-read,read);if(!count)break;read+=count;}
    need(read===bytes.length&&hash(current.subarray(0,read))===hash(bytes),'interrupted-windows-build-input-changed');unchanged();
  },close(){if(!closed){closed=true;fs.closeSync(fd);}}};
 }catch(e){fs.closeSync(fd);throw e;}
}
function shape(v,rule){
 need(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===rule.required.slice().sort().join(','),'interrupted-windows-build-input-invalid');
 for(const[k,r]of Object.entries(rule.properties)){
  const x=v[k];need((!Object.hasOwn(r,'const')||x===r.const)&&(!r.enum||r.enum.includes(x))&&(!r.type||(Array.isArray(r.type)?r.type:[r.type]).some(t=>t==='null'?x===null:t==='integer'?Number.isSafeInteger(x):typeof x===t))&&(!r.pattern||typeof x==='string'&&new RegExp(r.pattern).test(x))&&(r.minimum===undefined||x>=r.minimum)&&(r.maximum===undefined||x<=r.maximum),'interrupted-windows-build-input-invalid');
 }
 return v;
}
function canonicalJson(bytes){need(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=65536,'interrupted-windows-build-input-invalid');let v;try{v=JSON.parse(bytes.toString('utf8'));}catch{need(false,'interrupted-windows-build-input-invalid');}need(json(v).equals(bytes),'interrupted-windows-build-input-invalid');return v;}
function requestShape(request){
 const rule=request?.kind===schema.$defs.request.properties.kind.const?schema.$defs.request:request?.kind===schema.$defs.runningRequest.properties.kind.const?schema.$defs.runningRequest:undefined;
 need(rule,'interrupted-windows-build-input-invalid');return shape(request,rule);
}
function noConsoleTask(request,launcherBytes,dataBytes){
 requestShape(request);
 need(request.kind===schema.$defs.runningRequest.properties.kind.const&&hash(launcherBytes)===request.taskLauncherSha256&&hash(dataBytes)===request.taskDataSha256,'interrupted-windows-build-task-changed');
 const launch=JSON.parse(dataBytes.toString('utf8')),flags=['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-EncodedCommand'];
 need(launch&&Object.keys(launch).sort().join(',')==='arguments,cwd,kind,powershell'&&launch.kind==='aglit-local-package-cd-no-console-v1'&&launch.powershell==='C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'&&typeof launch.cwd==='string'&&Array.isArray(launch.arguments)&&launch.arguments.length===7&&flags.every((flag,index)=>launch.arguments[index]===flag)&&typeof launch.arguments[6]==='string'&&/^[A-Za-z0-9+/]+=*$/.test(launch.arguments[6]),'interrupted-windows-build-task-changed');
 const script=Buffer.from(launch.arguments[6],'base64').toString('utf16le');
 const match=/^\$data = \[Text.Encoding\]::UTF8.GetString\(\[Convert\]::FromBase64String\('([A-Za-z0-9+/]+=*)'\)\) \| ConvertFrom-Json/.exec(script);
 need(match,'interrupted-windows-build-task-changed');
 const data=JSON.parse(Buffer.from(match[1],'base64').toString('utf8'));
 const expected="$data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+match[1]+"')) | ConvertFrom-Json\n$env:PATH = $data.path\nSet-Location -LiteralPath $data.cwd\n& $data.node $data.runner --config $data.config *>> $data.log\nexit $LASTEXITCODE\n";
 need(data&&Object.keys(data).sort().join(',')==='config,cwd,log,node,path,runner'&&Object.values(data).every(value=>typeof value==='string')&&script===expected&&data.config===request.configPath&&data.cwd===launch.cwd&&data.node.toLowerCase()===process.execPath.toLowerCase()&&data.runner===path.join(data.cwd,'packages','pipeline-app','scripts','package-cd.cjs'),'interrupted-windows-build-task-changed');
}
function git(directory,args,maximum=1048576){const r=spawnSync('git',['--no-replace-objects','--no-optional-locks','-c','core.fsmonitor=false','-C',directory,...args],{encoding:null,windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:15000,maxBuffer:maximum,env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'}});need(!r.error&&!r.signal&&r.status===0&&!r.stderr.length,'interrupted-windows-build-source-unavailable');return r.stdout;}
function inputs(request,config,state,operation,receipt){
 requestShape(request);
 const runningAttempt=request.kind===schema.$defs.runningRequest.properties.kind.const;
 need(config.branch==='master'&&config.report?.runner==='eglit'&&config.stateDirectory===path.join(path.dirname(request.configPath),'state')&&Array.isArray(config.targets),'interrupted-windows-build-config-changed');
 const targets=config.targets.filter(v=>v.id===request.targetId);need(targets.length===1,'interrupted-windows-build-config-changed');const target=targets[0];
 need(target.package==='packages/desktop-app'&&target.platform==='win32'&&target.directory===request.sourceRoot,'interrupted-windows-build-config-changed');
 need(state.id===target.id&&state.package===target.package&&state.sha===request.sourceCommit&&state.phase==='attention'&&state.stage==='build'&&state.failureCommandClosed===false&&(!Object.hasOwn(state,'failedAt')||state.failedAt===null)&&Array.isArray(state.completedStages)&&state.completedStages.length===0,'interrupted-windows-build-state-changed');
 const execution=parsePipelineExecution(state.execution),run=execution.run,attempt=execution.attempts.at(-1);
 need(run.id===request.runId&&run.pipelineId==='eglit:'+request.targetId&&run.sourceCommit===request.sourceCommit&&run.status==='running'&&run.completedAt===null&&attempt?.id===request.attemptId&&attempt.runId===run.id&&attempt.stepId==='build'&&attempt.attempt>=1&&attempt.signal===null&&attempt.logRef===attempt.id&&
  (runningAttempt?attempt.status==='running'&&attempt.exitCode===null&&attempt.completedAt===null:attempt.status==='blocked'&&attempt.exitCode===request.exitCode&&attempt.completedAt===request.completedAt),'interrupted-windows-build-attempt-changed');
 need(operation.kind==='aglit-native-package-build-operation-v1'&&operation.version===1&&operation.id===request.operationId&&operation.action==='build'&&operation.packageName==='desktop-app'&&operation.platform==='win'&&operation.sourceRoot===request.sourceRoot&&operation.source===request.sourceCommit&&/^\d+\.\d+\.\d+$/.test(operation.marketingVersion)&&operation.state==='building'&&Number.isSafeInteger(operation.owner?.pid)&&operation.owner.pid>1&&Number.isSafeInteger(operation.owner.parentPid)&&operation.owner.parentPid>1&&operation.owner.platform==='win32'&&operation.stateFile===path.join(request.sourceRoot,'.deploy-state','desktop-app-package.json')&&operation.previousReceiptSha256===request.receiptSha256,'interrupted-windows-build-operation-changed');
 const workspace=path.join(request.sourceRoot,'release','github-build-'+operation.id);
 need(operation.plannedOutputs?.workspace===workspace&&operation.plannedOutputs.outputDirectory===path.join(workspace,'artifacts')&&/^[a-f0-9]{40}$/.test(receipt.source)&&/^\d+\.\d+\.\d+$/.test(receipt.version)&&receipt.platform==='win'&&receipt.continuous===true&&['signed','unsigned-user-accepted','unsigned-build-only'].includes(receipt.windowsSigningPolicy)&&(runningAttempt||request.nextSource!==request.sourceCommit)&&path.resolve(request.nextSourceRoot)===request.nextSourceRoot&&request.nextSourceRoot.toLowerCase()!==request.sourceRoot.toLowerCase()&&typeof target.nativeBuildInput==='string','interrupted-windows-build-receipt-changed');
 return {target,workspace};
}
function freshSource(request) {
  const directory = request.nextSourceRoot;
  const top = path.resolve(git(directory, ['rev-parse', '--show-toplevel']).toString().trim());
  const common = path.resolve(git(directory, ['rev-parse', '--path-format=absolute', '--git-common-dir']).toString().trim());
  const admin = path.resolve(git(directory, ['rev-parse', '--path-format=absolute', '--git-dir']).toString().trim());
  const durableCommon = path.resolve(git(ROOT, ['rev-parse', '--path-format=absolute', '--git-common-dir']).toString().trim());
  const origins = ['https://github.com/Aglit-AI/monorepo.git', 'git@github.com:Aglit-AI/monorepo.git', 'ssh://git@github.com/Aglit-AI/monorepo.git'];
  need([directory, request.sourceRoot].every(root => origins.includes(git(root, ['remote', 'get-url', 'origin']).toString().trim())),
    'interrupted-windows-build-fresh-source-changed');
  need(top.toLowerCase() === directory.toLowerCase() && common.toLowerCase() === durableCommon.toLowerCase() &&
    path.dirname(admin).toLowerCase() === path.join(common, 'worktrees').toLowerCase() &&
    git(directory, ['rev-parse', 'HEAD']).toString().trim() === request.nextSource &&
    !git(directory, ['status', '--porcelain', '--untracked-files=normal']).length,
    'interrupted-windows-build-fresh-source-changed');
  need(!fs.existsSync(path.join(directory, '.deploy-state', 'desktop-app-package.json')) &&
    !directory.toLowerCase().startsWith(request.sourceRoot.toLowerCase() + path.sep) &&
    !request.sourceRoot.toLowerCase().startsWith(directory.toLowerCase() + path.sep),
    'interrupted-windows-build-fresh-source-changed');
  git(directory, ['merge-base', '--is-ancestor', request.sourceCommit, request.nextSource]);
  const reference = git(directory, ['symbolic-ref', 'HEAD']).toString().trim();
  need(reference.startsWith('refs/heads/codex/'), 'interrupted-windows-build-fresh-source-changed');
  let referenceFile = path.resolve(git(directory, ['rev-parse', '--path-format=absolute', '--git-path', reference]).toString().trim());
  need(referenceFile.startsWith(common + path.sep), 'interrupted-windows-build-fresh-source-changed');
  try { fs.lstatSync(referenceFile); }
  catch (error) {
    need(error.code === 'ENOENT', 'interrupted-windows-build-fresh-source-changed');
    referenceFile = path.join(common, 'packed-refs');
  }
  need(git(directory, ['show-ref', '--hash', '--verify', reference]).toString().trim() === request.nextSource,
    'interrupted-windows-build-fresh-source-changed');
  return {admin, files: [path.join(directory, '.git'), path.join(admin, 'HEAD'), path.join(admin, 'gitdir'), path.join(admin, 'commondir'), referenceFile]};
}
function nextMetadata(config, request) {
  const nextConfig = structuredClone(config);
  nextConfig.targets.find(value => value.id === request.targetId).directory = request.nextSourceRoot;
  const nextState = {id: request.targetId, package: 'packages/desktop-app', phase: 'waiting', stage: 'build', capacityBeforeFetch: true, completedStages: []};
  return {config: json(nextConfig), state: json(nextState)};
}
async function inspect(requestFile, expectedRequestSha256, mode = 'inspect') {
  need(process.platform === 'win32' && process.arch === 'x64' && ['inspect', 'apply'].includes(mode) && /^[a-f0-9]{64}$/.test(expectedRequestSha256 || ''), 'interrupted-windows-build-platform-required');
  const originalRequest = files.read(requestFile);
  need(originalRequest && originalRequest.sha256 === expectedRequestSha256, 'interrupted-windows-build-request-changed');
  const request = requestShape(canonicalJson(originalRequest.bytes));
  need(request.configPath.startsWith(path.join(os.homedir(), '.aglit-ai') + path.sep), 'interrupted-windows-build-original-profile-required');
  const revision = git(ROOT, ['rev-parse', 'HEAD']).toString().trim();
  need(/^[a-f0-9]{40}$/.test(revision) && !git(ROOT, ['status', '--porcelain', '--untracked-files=normal']).length, 'interrupted-windows-build-source-unavailable');
  const held = [];
  let lease;
  function hold(file, expected, gitMetadata = false) {
    const value = heldFile(file, expected);
    held.push({file, value, gitMetadata});
    return value.bytes;
  }
  function unchanged(applied = false) {
    for (const item of held) if (!applied || ![request.configPath, stateFile].includes(item.file)) {
      if (item.gitMetadata) item.value.verifyBytes(); else item.value.unchanged();
    }
  }
  const stateRoot = path.join(path.dirname(request.configPath), 'state');
  const stateFile = path.join(stateRoot, request.targetId + '.json');
  const operationFile = path.join(os.homedir(), '.aglit-ai', 'release-artifacts', '.package-operations-desktop-app', request.operationId, 'operation.json');
  const receiptFile = path.join(request.sourceRoot, '.deploy-state', 'desktop-app-package.json');
  try {
    const programs = {}, sourceFiles = [];
    for (const relative of OWN) {
      const file = path.join(ROOT, relative), bytes = hold(file);
      need(bytes.equals(git(ROOT, ['show', revision + ':' + relative])), 'interrupted-windows-build-source-unavailable');
      programs[relative] = bytes;
      sourceFiles.push({path: file, sha256: hash(bytes)});
    }
    const inputFiles = [
      {role: 'request', path: requestFile, sha256: expectedRequestSha256},
      {role: 'config', path: request.configPath, sha256: request.configSha256},
      {role: 'state', path: stateFile, sha256: request.stateSha256},
      {role: 'operation', path: operationFile, sha256: request.operationSha256},
      {role: 'receipt', path: receiptFile, sha256: request.receiptSha256},
    ];
    if(request.kind===schema.$defs.runningRequest.properties.kind.const){
      inputFiles.push({role:'task-launcher',path:path.join(path.dirname(request.configPath),'no-console-launcher.py'),sha256:request.taskLauncherSha256},
        {role:'task-data',path:path.join(path.dirname(request.configPath),'no-console-launch.json'),sha256:request.taskDataSha256});
    }
    const admitted = custody.heldPrivateWindowsBatch(inputFiles.map(value => value.path), 65536);
    const bytes = inputFiles.map((value, index) => {
      need(hash(admitted[index]) === value.sha256, 'interrupted-windows-build-input-changed');
      const captured = hold(value.path, value.sha256);
      need(captured.equals(admitted[index]), 'interrupted-windows-build-input-changed');
      return captured;
    });
    const [config, state, operation, receipt] = bytes.slice(1,5).map(value => JSON.parse(value));
    const bound = inputs(request, config, state, operation, receipt);
    if(request.kind===schema.$defs.runningRequest.properties.kind.const)noConsoleTask(request,bytes[5],bytes[6]);
    inputFiles.push({role: 'native-input', path: bound.target.nativeBuildInput, sha256: request.nativeBuildInputSha256});
    const policyPath = path.join(request.nextSourceRoot, '.deploy-state', 'windows-publication-policy.json');
    inputFiles.push({role: 'new-policy', path: policyPath, sha256: request.newPolicySha256});
    const extra = custody.heldPrivateWindowsBatch([bound.target.nativeBuildInput, policyPath], 65536);
    for (const [index, value] of inputFiles.slice(-2).entries()) {
      need(hash(extra[index]) === value.sha256 && hold(value.path, value.sha256).equals(extra[index]), 'interrupted-windows-build-input-changed');
    }
    const policy = canonicalJson(extra[1]);
    need(Object.keys(policy).sort().join(',') === 'channels,kind,nativeBuildInputSha256,package,platform,sourceRoot,windowsSigningPolicy' &&
      policy.kind === 'aglit-windows-continuous-publication-policy-v1' && policy.package === 'desktop-app' && policy.platform === 'win' &&
      policy.sourceRoot === request.nextSourceRoot && policy.nativeBuildInputSha256 === request.nativeBuildInputSha256 &&
      policy.windowsSigningPolicy === 'unsigned-user-accepted' && JSON.stringify(policy.channels) === '["canary","stable"]',
      'interrupted-windows-build-new-policy-changed');
    need(git(request.sourceRoot, ['rev-parse', 'HEAD']).toString().trim() === request.sourceCommit &&
      !git(request.sourceRoot, ['status', '--porcelain', '--untracked-files=normal']).length,
      'interrupted-windows-build-original-source-changed');
    const fresh = freshSource(request);
    for (const file of fresh.files) {
      hold(file, undefined, true); // Public Git metadata may be cloud-backed; retain same-fd bytes and exact Git joins.
    }
    const next = nextMetadata(config, request);
    const archiveRoot = path.join(stateRoot, 'interrupted-build-handoffs', expectedRequestSha256);
    need(!fs.existsSync(archiveRoot), 'interrupted-windows-build-handoff-already-present');
    const intent = json({kind: 'aglit-interrupted-windows-new-source-handoff-intent-v1', inspectionSource: revision,
      requestSha256: expectedRequestSha256, targetId: request.targetId, configPath: request.configPath,
      oldConfigSha256: request.configSha256, oldStateSha256: request.stateSha256,
      operationFile, operationSha256: request.operationSha256, receiptFile, receiptSha256: request.receiptSha256,
      runId: request.runId, attemptId: request.attemptId, oldSourceRoot: request.sourceRoot, oldSource: request.sourceCommit,
      newSourceRoot: request.nextSourceRoot, newSource: request.nextSource, nativeBuildInputSha256: request.nativeBuildInputSha256,
      taskActionSha256: request.taskActionSha256, newPolicySha256: request.newPolicySha256, newConfigSha256: hash(next.config), newStateSha256: hash(next.state),
      oldOutcome: 'interrupted-unsettled', oldFailureCommandClosed: false, historicalDescendantClosureVerified: false});
    const lockFile = path.join(stateRoot, 'runner-lock.sqlite');
    files.directory(stateRoot, true);
    const beforeLock = fs.lstatSync(lockFile, {bigint: true});
    need(beforeLock.isFile() && !beforeLock.isSymbolicLink() && beforeLock.nlink === 1n && beforeLock.size <= 65536n, 'interrupted-windows-build-queue-changed');
    lease = new DatabaseSync(lockFile, {open: true});
    lease.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
    const currentLock = fs.lstatSync(lockFile, {bigint: true});
    need(['dev', 'ino', 'nlink', 'birthtimeNs'].every(key => currentLock[key] === beforeLock[key]), 'interrupted-windows-build-queue-changed');
    const parent = programs['scripts/deploy/package-publication-windows-retirement.ps1'].toString('utf8');
    const start = parent.indexOf('using System;'), end = parent.indexOf("\n'@", start);
    need(start >= 0 && end > start, 'interrupted-windows-build-source-unavailable');
    const typeSource = parent.slice(start, end);
    need(typeSource.split('(directory?0x20080u:').length === 2, 'interrupted-windows-build-source-unavailable');
    const outputType = require('./customer-controller-windows-custody.cjs').windowsPrivateOutputTypeSource();
    const outputStart = outputType.indexOf('public static class AglitControllerBuildCustody');
    need(outputStart > 0, 'interrupted-windows-build-source-unavailable');
    const nativeRequest = {mode, request, sourceFiles, inputFiles, archiveRoot,
      typeSource: Buffer.from(typeSource.replace('(directory?0x20080u:', '(directory?0x20081u:') + '\n' + outputType.slice(outputStart)).toString('base64'),
      newConfig: next.config.toString('base64'), newState: next.state.toString('base64'), intent: intent.toString('base64'),
      requesterPid: process.pid, node: process.execPath};
    const bootstrap = String.raw`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$v=[Console]::In.ReadToEnd()|ConvertFrom-Json;if(($v.PSObject.Properties.Name|Sort-Object)-join','-cne'code,request'){exit 1};$b=[Convert]::FromBase64String($v.code);if($b.Length-lt1-or$b.Length-gt65536){exit 1};[Console]::SetIn([IO.StringReader]::new($v.request));. ([ScriptBlock]::Create([Text.UTF8Encoding]::new($false,$true).GetString($b)))`;
    const env = {SystemRoot: 'C:\\Windows', WINDIR: 'C:\\Windows', PATH: 'C:\\Windows\\System32', PSModulePath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules'};
    for (const key of ['TEMP', 'TMP']) if (process.env[key]) env[key] = process.env[key];
    unchanged();
    const child = spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(bootstrap, 'utf16le').toString('base64')],
      {cwd: ROOT, env, encoding: 'utf8', windowsHide: true, input: JSON.stringify({code: programs['scripts/deploy/inspect-interrupted-windows-package-build.ps1'].toString('base64'), request: JSON.stringify(nativeRequest)}), stdio: ['pipe', 'pipe', 'pipe'], timeout: 120000, maxBuffer: 65536});
    need(!child.error && !child.signal && child.status === 0 && !child.stderr, 'interrupted-windows-build-native-inspection-unavailable');
    const result = shape(JSON.parse(child.stdout), schema.$defs.nativeResult);
    need(result.nativePid === child.pid && result.ready === (result.blocker === null) &&
      result.newConfigSha256 === hash(next.config) && result.newStateSha256 === hash(next.state) &&
      (result.archiveRoot === null || mode === 'apply' && result.archiveRoot === archiveRoot) &&
      (!result.applied || mode === 'apply' && result.ready && result.archiveRoot === archiveRoot && /^[a-f0-9]{64}$/.test(result.handoffSha256 || '')) &&
      (mode !== 'apply' || !result.ready || result.applied), 'interrupted-windows-build-native-inspection-unavailable');
    unchanged(result.applied || result.blocker === 'handoff-partial');
    files.unchanged(requestFile, originalRequest);
    freshSource(request);
    need(git(ROOT, ['rev-parse', 'HEAD']).toString().trim() === revision && !git(ROOT, ['status', '--porcelain', '--untracked-files=normal']).length, 'interrupted-windows-build-source-unavailable');
    if (result.applied) {
      need(files.read(request.configPath)?.sha256 === hash(next.config) && files.read(stateFile)?.sha256 === hash(next.state) &&
        files.read(path.join(archiveRoot, 'original-config.json'))?.sha256 === request.configSha256 &&
        files.read(path.join(archiveRoot, 'original-state.json'))?.sha256 === request.stateSha256 &&
        files.read(path.join(archiveRoot, 'handoff.json'))?.sha256 === result.handoffSha256, 'interrupted-windows-build-handoff-readback-unavailable');
    }
    return {kind: 'aglit-interrupted-windows-new-source-plan-v1', inspectionSource: revision, requestSha256: expectedRequestSha256,
      stateSha256: request.stateSha256, oldOutcome: 'interrupted-unsettled', oldFailureCommandClosed: false,
      oldSourceMutationPerformed: false, historicalDescendantClosureVerified: false, native: result};
  } finally {
    try { lease?.close(); } finally { for (const item of held) item.value.close(); }
  }
}
async function main(args) {
  need(args.length === 4 && ['--inspect', '--apply'].includes(args[0]) && args[2] === '--request-sha256' && path.isAbsolute(args[1]),
    'Usage: inspect-interrupted-windows-package-build.cjs --inspect|--apply <private-request> --request-sha256 <sha256>');
  return inspect(args[1], args[3], args[0].slice(2));
}
if (require.main === module) main(process.argv.slice(2)).then(value => process.stdout.write(JSON.stringify(value) + '\n')).catch(error => {
  const code = /^interrupted-windows-build-[a-z-]+$/.test(error.message) ? error.message : 'interrupted-windows-build-inspection-unavailable';
  process.stderr.write(code + '\n'); process.exitCode = 1;
});
module.exports = {inspect, shape, canonicalJson, inputs, heldFile, freshSource, nextMetadata, noConsoleTask};
