'use strict';
const {validateRepositoryUrl:repositoryUrl,repositoryIdentity,pipelineDefinitionIdentity}=require('./device-pipeline-repository.cjs');
const {sessionCommandEnvironment}=require('../../../scripts/deploy/pipeline-session-environment.cjs');
const {pipelineGitEnvironment}=require('../../../scripts/deploy/pipeline-git-environment.cjs');
const {refreshGitRepository,githubKeyRefused,GITHUB_KEY_REFUSED}=require('../../../scripts/deploy/pipeline-git-refresh.cjs');
const {resolveCommandContext}=require('./device-pipeline-execution-context.cjs');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {execFile, execFileSync, spawn} = require('node:child_process');
const {promisify} = require('node:util');
const {StringDecoder} = require('node:string_decoder');
const execFileAsync=promisify(execFile);
const exec=(command,args,options={})=>execFileAsync(command,args,{env:sessionCommandEnvironment({environment:process.env}),windowsHide:true,...options});
const {compilePipelineFile} = require('./pipeline-config.cjs');
const {admitAgentAcceptance,candidateForWorkflow}=require('./pipeline-agent-acceptance.cjs');
const {stepRepair,isRepairActive}=require('./pipeline-automatic-repair.cjs');
const resourceRepair=require('./device-pipeline-resource-repair.cjs');
const {validatePipelineResult,redactPipelineResult}=require('./device-pipeline-result.cjs');
const {pipelineTargetMetadata}=require('./device-pipeline-metadata.cjs');
const {createPipelineHistoryIndex}=require('./device-pipeline-history-index.cjs');
const {createPipelineControls,settleCancelledSteps,shouldReplaceFailedRun,skipCancelledCommands}=require('./device-pipeline-controls.cjs');
const {isRunPromoted,promotionPrerequisitesComplete}=require('./pipeline-promotion.cjs');
const openRuns=require('./pipeline-open-runs.cjs');
const {openRunIds,syncActiveRun,isOpenRun,openRun,closeRun}=openRuns;
const nativeStorage = require('../scripts/package-cd-storage.cjs');
const stepRelease = require('./pipeline-step-release.cjs');
const {createExternalNodeService}=require('./device-pipeline-external.cjs');
const {runnerWaitReason}=require('./pipeline-controller-protocol.cjs');
// Stage IDs renamed in committed pipelines.yaml files (old → new). Production stages were
// once called `default` (2026-12-06). The new key inherits the old one's gate, last deploy
// and candidates. The old gate stays too: open runs frozen with the old config keep it.
const RENAMED_STAGES=Object.freeze({default:'production'});
const sameStage=(oldKey,newKey,current)=>oldKey===newKey||RENAMED_STAGES[oldKey]===newKey&&!current.nodes.some(node=>node.key===oldKey);
function carryRenamedStages(previous,current){
  for(const [oldKey,newKey] of Object.entries(RENAMED_STAGES)){
    if(!current.nodes.some(node=>node.key===newKey)||current.nodes.some(node=>node.key===oldKey))continue;
    for(const field of ['gates','stageDeployed','stageCandidates']){
      const values=previous[field];
      // A renamed gate starts closed: an approval given under the old name never carries over.
      if(values&&typeof values==='object'&&Object.hasOwn(values,oldKey)&&!Object.hasOwn(values,newKey))
        previous[field]={...values,[newKey]:field==='gates'?false:values[oldKey]};
    }
  }
}
const MAX_REPOSITORIES = 64, MAX_PIPELINES = 512, MAX_HISTORY = 1000;
const terminal = new Set(['succeeded','failed','interrupted','superseded']);
const terminalRun = status => status === 'skipped' || terminal.has(status);
// Off-branch snapshots may only install on the team's own Staging devices.
// Exact package/stage/command entries fail closed for stores, publishers and
// newly added stages, regardless of their name or approval setting.
const stagingSnapshotSteps=new Map([
  ...['staging','staging-mike','staging-miki','staging-milly','staging-brian']
    .map(key=>['packages/chrome-extension/'+key,'staging:update']),
]);
const stagingSnapshotStep=(packagePath,node)=>Boolean(node&&node.manualApproval!==true&&!node.agent&&!node.shellCommand&&
  typeof node.command==='string'&&stagingSnapshotSteps.get(packagePath+'/'+node.key)===node.command);

function recordFastLaneSkip(run, node, command, attempt, receipt) {
  if (attempt.status !== 'succeeded' || receipt.exitCode !== 0 || attempt.closureConfirmed !== true ||
      run.packagePath !== 'packages/cli' || !(
        node?.key === 'staging-app/build' && node.command === 'desktop:staging-application' ||
        node?.key === 'staging-app/apply' && node.command === 'desktop:staging-application-apply' ||
        node?.key === 'windows-staging-app/build' && node.command === 'desktop:staging-application' ||
        node?.key === 'windows-staging-app/apply' && node.command === 'desktop:windows-staging-application-local' ||
        node?.key === 'windows-staging-app/apply-joe' && node.command === 'desktop:staging-application-apply') ||
      command.cancelRequestedAt || run.cancelRequestedAt || !receipt.result) return;
  let report;
  try {
    const result = validatePipelineResult(receipt.result);
    if (result.truncated) return;
    report = JSON.parse(result.message);
  } catch {
    return;
  }
  if (report?.kind !== 'aglit-staging-application-lane-v1' || report.phase !== 'skipped' ||
      report.source !== run.sourceCommit || typeof report.reason !== 'string' ||
      !/^[a-z][a-z0-9-]{0,79}$/.test(report.reason)) return;
  command.status = attempt.status = 'skipped';
  command.reason = report.reason;
}

const now = () => new Date().toISOString();
// An agent workflow that never reports would otherwise hold its run for hours.
const DEFAULT_AGENT_TIMEOUT_MINUTES = 5;
const digest = input => crypto.createHash('sha256').update(input).digest('hex');
const clone = value => JSON.parse(JSON.stringify(value));
const scriptKey = node => node.shellCommand ? 'shell:' + node.key : node.packageSource ? node.packageSource + '/' + node.command : node.command;
const safeId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,95}$/.test(value);
const commitId = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
// Windows mode bits do not prove custody. Use the original native ACL reader
// primitives; protect only newly created state owned by this service.
// Each check starts PowerShell synchronously, which blocks the controller for
// about a second. Re-check a file only when it changes: on NTFS an owner or
// ACL change updates the change time, so hand edits are still caught at once.
const privateChecked=new Map();
function privateIdentity(file){const s=fs.statSync(file,{bigint:true});return s.dev+':'+s.ino+':'+s.size+':'+s.mtimeNs+':'+s.ctimeNs;}
function windowsPrivate(file,create=false){
  if(process.platform!=='win32')return;
  if(!create&&privateChecked.get(file)===privateIdentity(file))return;
  const powershell=path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
  const quoted=file.replace(/'/g,"''");
  const script="$ErrorActionPreference='Stop';$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$p='"+quoted+"';$a=Get-Acl -LiteralPath $p;"+
    (create?"$a.SetAccessRuleProtection($true,$false);foreach($r in @($a.Access)){[void]$a.RemoveAccessRuleAll($r)};$a.SetOwner($sid);$inherit=if((Get-Item -LiteralPath $p).PSIsContainer){[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'}else{[Security.AccessControl.InheritanceFlags]::None};foreach($identity in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$rule=New-Object Security.AccessControl.FileSystemAccessRule($identity,'FullControl',$inherit,'None','Allow');$a.AddAccessRule($rule)};Set-Acl -LiteralPath $p -AclObject $a;$a=Get-Acl -LiteralPath $p;":"")+
    "$o=$a.GetOwner([Security.Principal.SecurityIdentifier]).Value;if($o -ne $sid.Value){[Console]::Error.Write('owner '+$o+', expected '+$sid.Value);exit 3};foreach($r in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($r.AccessControlType -eq 'Allow' -and $r.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){[Console]::Error.Write('extra allow rule for '+$r.IdentityReference.Value+', expected only '+$sid.Value+' and S-1-5-18');exit 3}}";
  const check=timeout=>execFileSync(powershell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{stdio:'pipe',windowsHide:true,timeout,maxBuffer:4096,env:{...sessionCommandEnvironment({environment:process.env}),PSModulePath:path.join(path.dirname(powershell),'Modules')}});
  try{
    try{check(15000);}
    catch(error){
      // PowerShell can take longer than this to start on a busy computer.
      if(error?.code!=='ETIMEDOUT')throw error;
      console.error('[Pipelines] Windows permission check timed out; trying once more',{file:path.basename(file)});
      check(45000);
    }
  }
  catch(error){
    // Name the file and the actual owner, so a hand edit from an elevated shell is obvious.
    // An Administrators owner is fixed with: icacls <file> /setowner <app user>.
    if(error?.status===3)throw Error('Pipeline state file is not private to this account: '+file+' ('+String(error.stderr||'').trim().slice(0,300)+')');
    throw error;
  }
  if(privateChecked.size>=20000)privateChecked.clear();
  privateChecked.set(file,privateIdentity(file));
}
function privateMkdir(directory){
  if(fs.existsSync(directory)){privateDirectory(directory);return;}
  const parent=path.dirname(directory);if(!fs.existsSync(parent))privateMkdir(parent);
  fs.mkdirSync(directory,{mode:0o700});windowsPrivate(directory,true);privateDirectory(directory);
}
function privateDirectory(directory){
  const entry=fs.lstatSync(directory);windowsPrivate(directory);
  if(!entry.isDirectory()||entry.isSymbolicLink()||fs.realpathSync(directory)!==path.resolve(directory)||
    typeof process.getuid==='function'&&(entry.uid!==process.getuid()||(entry.mode&0o077)))throw Error('Private pipeline directory custody required');
}
function ownedWorktree(directory){const entry=fs.lstatSync(directory);windowsPrivate(directory);
  if(!entry.isDirectory()||entry.isSymbolicLink()||fs.realpathSync(directory)!==path.resolve(directory)||
    typeof process.getuid==='function'&&entry.uid!==process.getuid())throw Error('Pipeline worktree custody unavailable');
}
function privateFile(file,maximum=2*1024*1024){
  const entry=fs.lstatSync(file);windowsPrivate(file);
  if(!entry.isFile()||entry.isSymbolicLink()||entry.nlink!==1||entry.size>maximum||
    typeof process.getuid==='function'&&(entry.uid!==process.getuid()||(entry.mode&0o077)))throw Error('Private bounded pipeline record required');
  return entry;
}
function atomic(file, value, {skipUnchanged = false} = {}) {
  privateMkdir(path.dirname(file));
  privateDirectory(path.dirname(file));
  const existing = fs.existsSync(file) ? privateFile(file,16*1024*1024) : undefined;
  const serialized=JSON.stringify(value);
  const size = Buffer.byteLength(serialized);
  if(size>16*1024*1024)throw Error('Pipeline record exceeds bounded storage limit');
  if (skipUnchanged && existing?.size === size) {
    const current = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const held = fs.fstatSync(current);
      if (held.ino !== existing.ino || held.dev !== existing.dev) throw Error('Pipeline record custody changed');
      if (fs.readFileSync(current, 'utf8') === serialized) return;
    } finally { fs.closeSync(current); }
  }
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  const fd = fs.openSync(temp, 'wx', 0o600);windowsPrivate(temp,true);
  try { fs.writeFileSync(fd, serialized); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(temp, file);
}
function read(file, fallback) {
  try {
    privateDirectory(path.dirname(file));const named=privateFile(file,16*1024*1024),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    try{const held=fs.fstatSync(fd);if(held.ino!==named.ino||held.dev!==named.dev)throw Error('Pipeline record custody changed');return JSON.parse(fs.readFileSync(fd,'utf8'));}finally{fs.closeSync(fd);}
  } catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}
function alive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try { process.kill(pid,0); return true; } catch (error) { return error.code === 'EPERM'; }
}
function branchName(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > 200 || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) || value.includes('..') || value.includes('//') || value.endsWith('/') || value.endsWith('.lock')) throw Error('Invalid repository branch');
  return value;
}
function createDevicePipelineService(options = {}) {
  // Remote observations run inside the serial mutation lock; one unresponsive
  // runner must not hold every write for minutes. Lookups are repeatable.
  const REMOTE_OBSERVATION_MS=15_000;
  const bounded=(promise,label)=>{let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label+" timed out; it will be retried")),REMOTE_OBSERVATION_MS);timer.unref?.();})]).finally(()=>clearTimeout(timer));};
  if(options.localSdkControlPath!==undefined&&(typeof options.localSdkControlPath!=='string'||!path.isAbsolute(options.localSdkControlPath)||path.basename(options.localSdkControlPath)!=='sdk-ipc.json'||path.basename(path.dirname(options.localSdkControlPath))!=='ipc'))throw Error('Invalid original local SDK control configuration');
  const stateRoot = path.resolve(options.stateRoot || path.join(os.homedir(), '.aglit-ai','pipelines','device'));
  const catalogPath = path.join(stateRoot, 'state.json');
  const historyIndex = createPipelineHistoryIndex({file:path.join(stateRoot,'history.sqlite'),
    admitFile:file=>privateFile(file,1024*1024*1024),protectNewFile:file=>windowsPrivate(file,true)});
  // Source package and bundled Electron/API layouts both ship an exact native
  // supervisor, never a guessed current checkout or downloaded launcher.
  function supervisorPath(){
    const candidates=[path.join(__dirname,'device-pipeline-command.cjs'),path.join(__dirname,'device-pipeline-command.js')];
    const filename=candidates.find(candidate=>fs.existsSync(candidate));
    if(!filename)throw Error('Packaged pipeline command supervisor unavailable');
    const entry=fs.lstatSync(filename);
    if(!entry.isFile()||entry.isSymbolicLink())throw Error('Pipeline supervisor resource custody unavailable');
    return filename;
  }
  // Packaged native inspector by default; never a caller-supplied proof file.
  const inspectBuildClosure=options.inspectInterruptedBuildClosure||require('./device-pipeline-closure-inspector.cjs').inspectInterruptedBuildClosure;
  let externalService;
  let state, lease, serial = Promise.resolve(), closed = false, timer, ticking, mutationsPending=0, controllerTransfer, activationAttached;
  // Remote admissions this controller process is still sending. Any other
  // remote attempt without a runner reference was lost by an earlier process.
  const remoteStarts=new Set();
  // The signed Windows Desktop read can take 60s plus a separate log fetch.
  // Waiting on it inside the mutation lock stalls every release. Cutting it off
  // at 15s marked an active publisher interrupted and blocked its origin read.
  // Only the next normal reconciliation can apply a result. The callback has
  // no run, admission or publication authority and never writes durable state.
  const windowsPolls=new Map();
  function pollWindowsDesktop(run,attempt,identity){
    const entry={identity,pipelineId:run.pipelineId,runId:run.id,started:Date.now()};
    windowsPolls.set(attempt.id,entry);
    const reference=clone(attempt.execution);
    const deadline=setTimeout(()=>{
      entry.outcome={error:Error('Remote observation timed out; it will be retried')};
    },90_000);
    deadline.unref?.();
    Promise.resolve().then(()=>options.executionAdapter.poll(reference)).then(
      observation=>{entry.outcome??={observation};},
      error=>{entry.outcome??={error};},
    ).finally(()=>clearTimeout(deadline));
  }
  function initialize() {
    if (closed) throw Error('Pipeline service closed');
    if (state) return;
    privateMkdir(stateRoot);
    privateDirectory(stateRoot);
    const file=path.join(stateRoot,'owner.sqlite');
    try{const fd=fs.openSync(file,'wx',0o600);fs.closeSync(fd);windowsPrivate(file,true);}catch(error){if(error.code!=='EEXIST')throw error;}
    privateFile(file);
    const {DatabaseSync}=require('node:sqlite');
    const candidate=new DatabaseSync(file);
    try{
      candidate.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
      // SQLite holds an OS-backed writer lock for this process lifetime. Dead
      // owners release it automatically; PID guessing never grants custody.
      lease=candidate;
      state=read(catalogPath,{version:1,repositories:{},pipelines:{}});
      if(state.version!==1||!state.repositories||!state.pipelines)throw Error('Unsupported pipeline durable store');
      // Recover the derived index after a catalog commit or an upgrade. Imported
      // preparation files absent from the committed catalog cannot become visible.
      for(const value of Object.values(state.pipelines))for(const id of value.runIds)historyIndex.put(getRunRecord(value.id,id));
      for(const receipt of [...Object.values(state.legacyAdoptions||{}),...Object.values(state.legacyCompanionAdoptions||{})])historyIndex.commitPlan(receipt.planSha256);
      for(const archive of Object.values(state.legacyHistoryArchives||{}))for(const target of Object.values(archive.targets))if(target.lastPageSha256)historyIndex.commitPlan(target.lastPageSha256);
    }catch(error){candidate.close();lease=undefined;state=undefined;throw Error('Pipeline store custody unavailable: '+error.message);}
  }
  function exclusive(action) {
    mutationsPending++;const result = serial.then(async()=>{try{initialize();return await action();}finally{mutationsPending--;}});
    serial = result.catch(()=>{}); return result;
  }
  function readOnly(action){try{initialize();return Promise.resolve(action());}catch(error){return Promise.reject(error);}}
  const save = () => atomic(catalogPath,state,{skipUnchanged:true});
  function repo(id) { if (!safeId(id) || !state.repositories[id]) throw Error('Repository not found'); return state.repositories[id]; }
  function changeAdmissionHold(id,reason,expected){
    if(reason!==null&&(typeof reason!=='string'||!reason||reason.length>1000))throw Error('Invalid admission hold');
    const record=repo(id),revision=record.admissionHoldRevision??0;
    if(!Number.isSafeInteger(revision)||revision<0||revision>=Number.MAX_SAFE_INTEGER)throw Error('Invalid admission hold revision');
    if(expected&&(expected.expectedRevision!==revision||expected.expectedHold!==record.admissionHold))throw Object.assign(Error('Repository admission hold changed; refresh before releasing it'),{code:'PIPELINE_CONFLICT'});
    if(reason===null&&record.admissionHold){
      // A held repository is not fetched, so its last commit may be weeks old.
      // Check it on the next tick, and admit nothing until that check succeeds.
      record.sourceRefreshRequired=true;delete record.lastCheckedAt;
    }
    if(reason===null)delete record.admissionHold;else record.admissionHold=reason;
    record.admissionHoldRevision=revision+1;record.updatedAt=now();save();return clone(record);
  }
  function pipeline(id) { if (!safeId(id) || !state.pipelines[id]) throw Error('Pipeline not found'); return state.pipelines[id]; }
  function runPath(pipelineId, runId) {
    if (!safeId(pipelineId) || !safeId(runId)) throw Error('Invalid pipeline run identity');
    return path.join(stateRoot,'runs',pipelineId,runId + '.json');
  }
  function getRunRecord(pipelineId,runId) { const value = read(runPath(pipelineId,runId),null); if (!value || value.pipelineId !== pipelineId) throw Error('Pipeline run not found'); return value; }
  const saveRun = (run,originPlan) => {atomic(runPath(run.pipelineId,run.id),run,{skipUnchanged:true});historyIndex.put(run,originPlan);};
  const repositoryPath = record => path.join(stateRoot,'repositories',record.id + '.git');
  const preparationFile=(command,args,cwd)=>path.join(stateRoot,'preparations',digest(JSON.stringify({command,args,cwd}))+'.json');
  function assertPreparationClosed(command,args,cwd){const previous=read(preparationFile(command,args,cwd),null);
    if(previous&&['running','interrupted'].includes(previous.status))throw Object.assign(Error('Unresolved source preparation preserved; inspect the original admission before retry'),{nativeClosureUnconfirmed:true});return previous;}
  async function prepareCommand(command,args,{cwd,environment=sessionCommandEnvironment({environment:process.env}),maxBuffer=1024*1024}={}){
    const id=digest(JSON.stringify({command,args,cwd})),file=preparationFile(command,args,cwd);
    assertPreparationClosed(command,args,cwd);
    const receipt={id,status:'running',startedAt:now()};atomic(file,receipt);
    const gitClone=command==='git'&&args[2]==='clone';
    let cloneError='';
    let stdout='',bytes=0,overflow=false,supervisionStarted=false;const decoder=new StringDecoder('utf8');
    try{
      // Keep the same guest/original-host floor, pressure watcher, process-group
      // custody and closure proof as native package commands. A helper/Git exit
      // without proven closure cannot silently launch another source mutation.
      const config=nativeStorage.configuration(cwd,stateRoot);
      supervisionStarted=true;
      await nativeStorage.run(command,args,{cwd,env:environment,stdio:'inherit',shell:false,windowsHide:true},config,undefined,
        (stream,data)=>{
          if(gitClone&&stream==='stderr')cloneError=(cloneError+data.toString('utf8')).slice(-8192);
          if(stream==='stdout'){bytes+=data.length;if(bytes>maxBuffer)overflow=true;else stdout+=decoder.write(data);}
        },false);
      if(!overflow)stdout+=decoder.end();
      atomic(file,{...receipt,status:'succeeded',completedAt:now()});
      if(overflow)throw Error('Source preparation output exceeds its bounded receipt limit');
      return {stdout};
    }catch(error){
      if(gitClone&&githubKeyRefused(error,cloneError))error.message=GITHUB_KEY_REFUSED;
      const closed=!supervisionStarted||error.packageCommandClosed===true||error.packageCommandStarted===false;
      const status=error.nativeClosureUnconfirmed?'interrupted':closed?'failed':'interrupted';
      // A completed output-limit failure is still a closed source operation.
      const current=read(file,null);if(current?.status!=='succeeded')atomic(file,{...receipt,status,completedAt:now()});
      if(status==='interrupted'&&current?.status!=='succeeded')error.nativeClosureUnconfirmed=true;
      throw error;
    }
  }
  async function git(record,args, extra = {}) {
    const command=['-c','core.hooksPath=/dev/null',...(record.directory?['-C',record.directory]:['--git-dir',repositoryPath(record)]),...args];
    const environment=pipelineGitEnvironment(process.env);
    if(args[0]==='fetch')return refreshGitRepository({args:command,cwd:record.directory||repositoryPath(record),stateRoot,environment});
    // Cached blob reads need no build admission or disk reservation. Disable
    // lazy fetch explicitly so this fast path cannot launch network work. An
    // absent blob still falls through to the original supervised hydration.
    if(args[0]==='show'){
      try{return (await exec('git',['--no-lazy-fetch',...command.slice(0,command.length-args.length),'show','--no-ext-diff','--no-textconv',...args.slice(1)],{
        timeout:120000,maxBuffer:8*1024*1024,...extra,env:{...environment,GIT_NO_LAZY_FETCH:'1'},
      })).stdout;}catch{/* Supervised fallback below preserves partial-clone hydration. */}
    }
    // Mutations and any blob hydration keep their native process supervision.
    if(['worktree','config','show','diff'].includes(args[0]))return (await prepareCommand('git',command,{cwd:record.directory||repositoryPath(record),environment,maxBuffer:extra.maxBuffer||8*1024*1024})).stdout;
    return (await exec('git',command,{
      timeout:120000,maxBuffer:8*1024*1024,env:environment,...extra,
    })).stdout;
  }
  async function source(record,file,commit) {
    return git(record,['show',commit + ':' + file],{maxBuffer:1024*1024});
  }
  function yaml(text) {
    if (options.decodeYaml) return options.decodeYaml(text);
    // The dependency ships with the API; decoding is kept out of the compiler.
    const YAML = require('yaml');
    const document = YAML.parseDocument(text,{uniqueKeys:true,maxAliasCount:0});
    if (document.errors.length) throw Error('Invalid pipeline YAML: ' + document.errors[0].message);
    return document.toJS({maxAliasCount:0});
  }
  async function discover(record, commit, preview=false) {
    const files = (await git(record,['ls-tree','-rz','--name-only',commit])).split('\0').filter(Boolean);
    if (files.length > 100000) throw Error('Repository exceeds bounded pipeline discovery limit');
    const configs = files.filter(file => /(^|\/)\.aglit\/pipelines\.yaml$/.test(file));
    if (configs.length > 64) throw Error('Repository exceeds pipeline limit');
    const errors=[], found=[];
    for (const configPath of configs) {
      const identityPath = pipelineDefinitionIdentity(record.repositoryUrl, configPath);
      // Until the old definition is removed, run it as the sole Store pipeline.
      if (identityPath !== configPath && configs.includes(identityPath)) continue;
      const fileId = 'pipeline-' + digest(record.id + '\0' + identityPath).slice(0,32);
      let id = fileId;
      try {
        const raw = await source(record,configPath,commit);
        // A listed pipeline's identity includes its list id; a single-pipeline file keeps its original identity.
        for (const plan of compilePipelineFile(yaml(raw))) {
        id = plan.id === null ? fileId : 'pipeline-' + digest(record.id + '\0' + identityPath + '\0' + plan.id).slice(0,32);
        const packagePath = path.posix.dirname(path.posix.dirname(configPath));
        const manifestFile = packagePath === '.' ? 'package.json' : packagePath + '/package.json';
        const manifest = files.includes(manifestFile) ? JSON.parse(await source(record,manifestFile,commit)) : {};
        const packageSources = new Map();
        const workingDirectories = new Set(plan.nodes.map(node=>node.packageSource).filter(Boolean));
        for (const directory of workingDirectories) {
          if (directory !== '.' && !files.some(file=>file.startsWith(directory+'/'))) throw Error('Missing Pipeline working directory: ' + directory);
          const file=directory==='.'?'package.json':directory+'/package.json';
          packageSources.set(directory,files.includes(file)?JSON.parse(await source(record,file,commit)):{});
        }
        for (const node of plan.nodes) {
          const commandManifest = node.packageSource ? packageSources.get(node.packageSource) : manifest;
          if (node.command && !node.shellCommand && typeof commandManifest.scripts?.[node.command] !== 'string')
            throw Error('Missing package script: ' + scriptKey(node));
        }
        found.push({id,repositoryId:record.id,name:plan.name,packageName:manifest.name || plan.name,
          packagePath,configPath,sourceCommit:commit,configRevision:digest(raw),config:plan.config,nodes:plan.nodes,
          sourcePaths:['.'],status:'idle',updatedAt:now()});
        }
      } catch (error) { errors.push({configPath,message:String(error.message || error).slice(0,1000)}); if (!preview && state.pipelines[id]) { state.pipelines[id].status='configuration-error'; state.pipelines[id].configurationError=errors.at(-1).message; } }
    }
    // Only absence from a complete immutable tree retires a definition. A
    // present but invalid file stays visible for correction, without new runs.
    for (const old of (preview?[]:Object.values(state.pipelines)).filter(value=>value.repositoryId===record.id)) {
      if (!found.some(value=>value.id===old.id)) {
        old.status='configuration-error'; delete old.pendingSourceCommit;
        // A valid file that no longer lists this pipeline removed it, as does a deleted file.
        if (!configs.includes(old.configPath) || !errors.some(error=>error.configPath===old.configPath)) {
          old.removedSourceCommit=commit;
          old.retiredSourceNamespace=true;
          old.configurationError='Pipeline configuration removed from repository';
        } else {
          delete old.removedSourceCommit;
          old.configurationError=errors.find(error=>error.configPath===old.configPath)?.message || 'Invalid pipeline configuration';
        }
      }
    }
    record.configurationErrors=errors;
    return found;
  }
  function matchesProjectRepository(record,selection) {
    return !selection || ((!record.projectId || record.projectId===selection.projectId) &&
      digest(repositoryIdentity(record.repositoryUrl))===selection.repositoryKey);
  }
  function publicRun(run){
    const output=projectRun(run,repo(run.repositoryId).repositoryUrl);
    for(let index=0;index<run.commands.length;index++){
      const group=resourceRepair.groupFor(state.resourceBlockages,run.commands[index].resourceRepair);
      if(group)output.commands[index].resourceBlockage={id:group.id,kind:'local-disk',phase:group.clearedAt?'cleared':isRepairActive(group.repair)?group.repair.phase:'blocked',...(group.repair?.task?{task:{taskId:group.repair.task.taskId,runId:group.repair.task.runId}}:{})};
    }
    return output;
  }
  function safePublicPipeline(value) {
    const {dependencyPaths,sourcePaths,publisherInputs,nodes,runIds,controlReceipts,legacyAdoption,legacyCompanionAdoption,candidateAudit,admissionWaitReason,...result}=value;
    const repository=repo(value.repositoryId);
    const resultValue={...result,repositoryUrl:repository.repositoryUrl,branch:repository.branch,targetMetadata:pipelineTargetMetadata({config:value.config,repositoryUrl:repository.repositoryUrl,packagePath:value.packagePath,sourceCommit:value.sourceCommit})};
    // A held repository is not run by this computer (for example after the
    // controller moved to another device). Say so on every pipeline, so a list
    // of this frozen catalog is never mistaken for live fleet progress.
    if(repository.admissionHold)resultValue.admissionHold=repository.admissionHold;
    const closures=unconfirmedClosures(value);if(closures.length)resultValue.unconfirmedClosures=closures;
    // A newer tracked build may fail while an older run waits for approval.
    // Preserve activeRunId for operations, but never attribute old steps to new code.
    const latest=value.activeRunId||value.lastRunId||value.runIds?.[0];
    if(latest){try{resultValue.currentRun=publicRun(getRunRecord(value.id,latest));for(const command of resultValue.currentRun.commands)command.attempts=command.attempts.slice(-1);}catch{resultValue.currentRunUnavailable=true;}}
    if(resultValue.currentRun){
      const run=resultValue.currentRun;
      const deployed=value.stageDeployed?.staging;
      const step=run.commands.find(command=>command.id==='staging');
      const attempt=step?.attempts.at(-1);
      resultValue.revisionStatus={
        selectedCommit:value.sourceCommit,runCommit:run.sourceCommit,
        runMatchesSelection:run.sourceCommit===value.sourceCommit,
        deployedStagingCommit:deployed?.sourceCommit??null,
        stagingMatchesSelection:Boolean(deployed && deployed.runId===run.id &&
          deployed.sourceCommit===value.sourceCommit && run.sourceCommit===value.sourceCommit &&
          step?.status==='succeeded' && attempt?.status==='succeeded' && attempt.exitCode===0),
      };
    }
    return clone(resultValue);
  }
  async function affected(record, previous, current) {
    if (!previous || !commitId(previous.sourceCommit)) return true;
    // Definition changes and restoration are lifecycle inputs even when watch
    // only names package content (for example a store images directory).
    if (previous.removedSourceCommit) return true;
    // A comment or a narrower watch list alone does not change any step.
    // Preserve the existing behavior for new stages, approvals and commands.
    const filterEdit = previous.configRevision !== current.configRevision;
    if (filterEdit) {
      if (!previous.config?.watch || !current.config.watch ||
          JSON.stringify({...previous.config,watch:undefined}) !== JSON.stringify({...current.config,watch:undefined}) ||
          !current.config.watch.every(entry => previous.config.watch.some(old =>
            entry === old || entry.startsWith(old + '/')))) return true;
    }
    if (previous.sourceCommit === current.sourceCommit) return false;
    if (!current.config.watch) return true;
    const changed=(await git(record,['diff','--name-only','-z',previous.sourceCommit,current.sourceCommit])).split('\0').filter(Boolean);
    return current.config.watch.some(input=>{
      const prefix=input.startsWith('/')?input.slice(1):path.posix.join(current.packagePath,input);
      return changed.some(file=>(!filterEdit || file!==current.configPath) &&
        (file===prefix||file.startsWith(prefix+'/')));
    });
  }
  async function refresh(record, force=false, selectedCommit) {
    const tracked=record.directory?'refs/remotes/origin/'+record.branch:'refs/heads/'+record.branch;
    if(!selectedCommit)await git(record,['fetch','--no-tags','--prune','origin','+refs/heads/'+record.branch+':'+tracked]);
    const commit=selectedCommit||(await git(record,['rev-parse',tracked])).trim();
    if (!commitId(commit)) throw Error('Invalid repository source commit');
    const unclassifiedRemoval=Object.values(state.pipelines).some(value=>value.repositoryId===record.id &&
      value.status==='configuration-error' && !value.removedSourceCommit && !record.pipelineIds.includes(value.id));
    if (!force && record.sourceCommit===commit && !record.configurationErrors.length && !unclassifiedRemoval) { delete record.lastError; delete record.sourceRefreshRequired; save(); return; }
    const definitions=(await discover(record,commit)).filter(value=>!record.selectedConfigPaths||
      record.selectedConfigPaths.some(configPath=>pipelineDefinitionIdentity(record.repositoryUrl,configPath)===
        pipelineDefinitionIdentity(record.repositoryUrl,value.configPath)));
    for (const current of definitions) {
      const previous=state.pipelines[current.id];
      const changed=await affected(record,previous,current);
      if (!previous && Object.keys(state.pipelines).length>=MAX_PIPELINES) throw Error('Device pipeline limit reached');
      if (previous) carryRenamedStages(previous,current);
      state.pipelines[current.id]={...previous,...current,
        ...(previous?.retiredSourceNamespace || previous?.removedSourceCommit ? {sourceCacheEpoch:crypto.randomUUID()} : {}),
        ...(previous?.activeRunId ? {activeRunId:previous.activeRunId,status:previous.status==='configuration-error'?'running':previous.status} : {}),
        // An unrelated push advances repository discovery but must not relabel
        // queued work. A later relevant change still coalesces to its own SHA.
        ...(changed || (previous?.pendingSourceCommit && previous.configRevision !== current.configRevision)
          ? {pendingSourceCommit:commit} : {}),
        runIds:previous?.runIds || [],gates:{...Object.fromEntries(current.nodes.filter(node=>node.enabledByDefault===false).map(node=>[node.key,false])),...previous?.gates,
          // Installing an approval boundary revokes an older automatic gate,
          // including for the retained frozen candidate. Later approvals survive refresh.
          ...Object.fromEntries(current.nodes.filter(node=>node.manualApproval===true&&!previous?.nodes.some(old=>sameStage(old.key,node.key,current)&&old.manualApproval===true)).map(node=>[node.key,false]))}};
      if(current.nodes.some(node=>node.manualApproval===true&&!previous?.nodes.some(old=>sameStage(old.key,node.key,current)&&old.manualApproval===true)))
        state.pipelines[current.id].gateRevision=(previous?.gateRevision??0)+1;
      delete state.pipelines[current.id].configurationError;
      delete state.pipelines[current.id].removedSourceCommit;
      delete state.pipelines[current.id].retiredSourceNamespace;
    }
    record.sourceCommit=commit; record.pipelineIds=definitions.map(value=>value.id); record.updatedAt=now(); record.lastError=undefined; delete record.sourceRefreshRequired;
    save();
  }
  function validateRepositorySelection(input) {
    if (!input || Object.keys(input).some(key=>!['repositoryUrl','branch','name','displayName','configPath','sourceCommit','projectId'].includes(key)) ||
        input.projectId!==undefined&&!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.projectId) ||
        input.configPath!==undefined&&(typeof input.configPath!=='string'||input.configPath.length>1024||
          !/^(?:[A-Za-z0-9_@.-]+\/)*\.aglit\/pipelines\.yaml$/.test(input.configPath)||input.configPath.split('/').some(part=>part==='..'||part==='.')) ||
        input.sourceCommit!==undefined&&!commitId(input.sourceCommit))
      throw Error('Invalid repository registration');
  }
  async function prepareRepository(input) {
    validateRepositorySelection(input);
      const url=repositoryUrl(input.repositoryUrl);
      let requestedBranch=branchName(input.branch);
      if(!requestedBranch){
        const head=(await exec('git',['ls-remote','--symref','--',url,'HEAD'],{timeout:60000,maxBuffer:16384,env:pipelineGitEnvironment(process.env)})).stdout;
        requestedBranch=branchName(/^ref: refs\/heads\/([^\t\r\n]+)\tHEAD$/m.exec(head)?.[1]);
        if(!requestedBranch)throw Error('Repository default branch unavailable; select an explicit branch');
      }
      const identity=repositoryIdentity(url);
      const existing=Object.values(state.repositories).find(record=>record.branch===requestedBranch&&repositoryIdentity(record.repositoryUrl)===identity);
      if(existing){
        if(input.projectId&&existing.projectId&&input.projectId!==existing.projectId)throw Error('Repository already belongs to another project');
        return clone(existing);
      }
      const id='repository-'+digest(identity+'\0'+requestedBranch).slice(0,32);
      if (Object.keys(state.repositories).length>=MAX_REPOSITORIES) throw Error('Device repository limit reached');
      const name=input.name || input.displayName || url.split(/[/:]/).at(-1).replace(/\.git$/,'');
      if (typeof name!=='string' || !name.trim() || name.length>160 || /[\x00-\x1f]/.test(name)) throw Error('Invalid repository name');
      const record={id,repositoryUrl:url,branch:requestedBranch||'',name,createdAt:now(),updatedAt:now(),pipelineIds:[],configurationErrors:[],
        admissionHoldRevision:0};
      const destination=repositoryPath(record);
      const cloneArgs=['-c','core.hooksPath=/dev/null','clone','--bare','--filter=blob:none','--no-tags',...(requestedBranch?['--single-branch','--branch',requestedBranch]:[]),'--',url,destination];
      const cloneReceipt=assertPreparationClosed('git',cloneArgs,path.dirname(destination));
      if(fs.existsSync(destination)&&!cloneReceipt)throw Error('Existing unregistered repository clone custody is unproven; preserve it for inspection');
      if (!fs.existsSync(destination)) {
        privateMkdir(path.dirname(destination));
        await prepareCommand('git',cloneArgs,
          {cwd:path.dirname(destination),maxBuffer:2*1024*1024,environment:pipelineGitEnvironment(process.env)});
      }
      if (!record.branch) record.branch=(await git(record,['symbolic-ref','--short','HEAD'])).trim();
      branchName(record.branch);
      return record;
  }
  async function inspectRepository(input) {
    return exclusive(async()=>{
      const record=await prepareRepository(input);
      const tracked=record.directory?'refs/remotes/origin/'+record.branch:'refs/heads/'+record.branch;
      await git(record,['fetch','--no-tags','--prune','origin','+refs/heads/'+record.branch+':'+tracked]);
      const commit=(await git(record,['rev-parse',tracked])).trim();
      if(!commitId(commit))throw Error('Invalid repository source commit');
      const definitions=await discover(record,commit,true);
      return {repositoryUrl:record.repositoryUrl,branch:record.branch,sourceCommit:commit,
        files:definitions.map(value=>({configPath:value.configPath,packagePath:value.packagePath,packageName:value.packageName,name:value.name})),
        configurationErrors:record.configurationErrors};
    });
  }
  async function registerRepository(input) {
    return exclusive(async()=>{
      const record=await prepareRepository(input),existing=state.repositories[record.id];
      let selectedCommit;
      if(input.configPath||input.sourceCommit||existing?.selectedConfigPaths){
        const tracked=record.directory?'refs/remotes/origin/'+record.branch:'refs/heads/'+record.branch;
        await git(record,['fetch','--no-tags','--prune','origin','+refs/heads/'+record.branch+':'+tracked]);
        const commit=(await git(record,['rev-parse',tracked])).trim();
        if(input.sourceCommit&&input.sourceCommit!==commit)throw Object.assign(Error('Repository changed. Discover Pipeline files again before registering.'),{code:'PIPELINE_CONFLICT'});
        const definitions=await discover(record,commit,true);
        if(input.configPath&&!definitions.some(value=>value.configPath===input.configPath))throw Error('Invalid selected package Pipeline file');
        selectedCommit=commit;
        // Older registrations intentionally track every package. Never narrow
        // them or alter their existing gates when adding an explicit selection.
        if(input.configPath){
          if(!existing||record.selectedConfigPaths)record.selectedConfigPaths=[...new Set([...(record.selectedConfigPaths||[]),input.configPath])];
        }else delete record.selectedConfigPaths;
      }else if(existing&&(!input.projectId||record.projectId===input.projectId))return clone(existing);
      if(input.projectId)record.projectId=input.projectId;
      state.repositories[record.id]=record;save();
      try {await refresh(record,true,selectedCommit);}catch(error){record.lastError=String(error.message||error).slice(0,1000);save();throw error;}
      return clone(record);
    });
  }
  function sourceNamespace(value) {
    const identityPath=value.configPath&&value.repositoryId&&pipelineDefinitionIdentity(repo(value.repositoryId).repositoryUrl,value.configPath);
    const cachePackage=identityPath&&identityPath!==value.configPath?path.posix.dirname(path.posix.dirname(identityPath)):value.packagePath;
    const configured=path.posix.join('~/.aglit-ai/pipelines',cachePackage==='.'?'repository':path.posix.basename(cachePackage));
    const expanded=configured==='~'?os.homedir():configured.startsWith('~/')?path.join(os.homedir(),configured.slice(2)):configured;
    const base=path.isAbsolute(expanded)?path.resolve(expanded):path.resolve(stateRoot,'cache',expanded);
    const home=path.resolve(os.homedir());
    if (base===home || base===path.parse(base).root || !(base.startsWith(home+path.sep)||base.startsWith(stateRoot+path.sep))) throw Error('Pipeline cache directory must be a dedicated path under the device home or pipeline state');
    // Only an identity-specific child is ever populated; existing user paths
    // and other pipelines' build directories are never removed or reset.
    if(value.sourceCacheEpoch&&!/^[a-f0-9-]{36}$/.test(value.sourceCacheEpoch))throw Error('Invalid Pipeline source namespace');
    return path.join(base,value.id,...(value.sourceCacheEpoch?['source-'+value.sourceCacheEpoch]:[]));
  }
  function cacheRoot(value) {
    const root=sourceNamespace(value);
    privateMkdir(root);
    const real=fs.realpathSync(root);
    const home=path.resolve(os.homedir());
    if (!(real.startsWith(home+path.sep)||real.startsWith(fs.realpathSync(stateRoot)+path.sep))) throw Error('Cache directory escapes permitted roots through a symlink');
    return real;
  }
  async function previousCompletedRun(value){
    for(const id of value.runIds.slice(0,32)){
      let run;try{run=getRunRecord(value.id,id);}catch{continue;}
      if(run.imported||run.status!=='succeeded'||run.repositoryId!==value.repositoryId||!run.buildDirectory||!run.cacheDirectory||isOpenRun(value,run.id))continue;
      try{await git(repo(value.repositoryId),['merge-base','--is-ancestor',run.sourceCommit,value.sourceCommit]);return run;}catch{/* Optional donor admission never changes source selection. */}
    }
    return null;
  }
  // The tracked branch head when the branch no longer contains this run's commit,
  // else null. Only git's own answers count: merge-base exit 1 (both commits
  // known, not an ancestor), or exit 128 with the commit object gone (cat-file
  // exit 1) while the head resolves. Any other failure proves nothing and keeps
  // the run. Asked at most every 30 s per run, the repository poll interval.
  const branchContainment=new Map();
  async function sourceLeftBranch(value,run){
    const known=branchContainment.get(run.id),at=Date.now();
    if(known&&at>=known.at&&at-known.at<30000)return known.head;
    const settings={timeout:15000,maxBuffer:4096,env:{...pipelineGitEnvironment(process.env),GIT_NO_LAZY_FETCH:'1'}};
    let head=null;
    try{
      // Inside the try: a missing repository record must not throw out of
      // advanceRun and stop this pipeline's other runs from advancing.
      const record=repo(value.repositoryId),tracked=record.directory?'refs/remotes/origin/'+record.branch:'refs/heads/'+record.branch;
      const tip=(await git(record,['rev-parse','--verify','--quiet',tracked+'^{commit}'],settings)).trim();
      let left=false;
      if(commitId(tip)&&commitId(run.sourceCommit))try{await git(record,['merge-base','--is-ancestor',run.sourceCommit,tip],settings);}
      catch(error){
        if(error?.code===1)left=true;
        else if(error?.code===128)try{await git(record,['cat-file','-e',run.sourceCommit],settings);}catch(missing){if(missing?.code===1)left=true;}
      }
      // A shallow repository (possible for a registered directory) cuts history,
      // so an ancestor below the cut looks absent or unrelated: it proves nothing.
      if(left&&(await git(record,['rev-parse','--is-shallow-repository'],settings)).trim()==='false')head=tip;
    }catch{/* The branch head or repository cannot be read: unknown, so the run is kept. */}
    if(branchContainment.size>=256)branchContainment.delete(branchContainment.keys().next().value);
    branchContainment.delete(run.id);branchContainment.set(run.id,{at,head});
    return head;
  }
  async function prepareBuildSource(record,directory,sourceCommit,sourcePaths,identity,assertTargetReusable=async()=>{}){
    const reusable=require('./pipeline-build-source.cjs');
    const result=await reusable.prepareBuildSource({repository:record.directory||repositoryPath(record),directory,sourceCommit,sourcePaths,owner:identity,
      run:(command,args,settings)=>prepareCommand(command,args,{...settings,environment:pipelineGitEnvironment(process.env)}),mkdir:privateMkdir,
      assertInitializationClosed:commands=>{
        for(const {args,cwd} of commands){
          const receipt=read(preparationFile('git',args,cwd),null);
          if(!receipt||receipt.status!=='succeeded'||!Number.isFinite(Date.parse(receipt.startedAt))||!Number.isFinite(Date.parse(receipt.completedAt)))
            throw Error('Original Pipeline initialization command closure is unproven; preserved');
        }
      },
      assertReusable:async()=>{
        // The catalog keeps a target's frozen source while any native/agent
        // admission is unsettled, including a paused continuation of that run.
        await assertTargetReusable();
        for(const value of Object.values(state.pipelines))for(const openId of openRunIds(value)){
          const run=getRunRecord(value.id,openId);
          const admittedSource=run.cacheReuse?.source?.layout==='reusable-v1'?run.buildDirectory:undefined;
          const owns=run.buildDirectory===directory||run.nodes.some(node=>node.branch&&reusable.buildSourceDirectory(branchCache(run,node.branch),admittedSource)===directory);
          if(!owns)continue;
          // Open runs share lanes: another commit may take this directory once
          // no unclosed step of an open run is inside it. A run's later local
          // step restores its own commit first (see launch).
          for(const command of run.commands){
            const node=run.nodes.find(item=>item.key===command.key),selected=node?.branch?reusable.buildSourceDirectory(branchCache(run,node.branch),admittedSource):run.buildDirectory;
            if(selected===directory&&command.attempts.some(attempt=>['running','interrupted'].includes(attempt.status)&&attempt.closureConfirmed!==true))throw Error('Original Pipeline command retains its source');
          }
        }
      }});
    return {reusableSource:true,retainedWorktree:result.reused,layout:result.layout,sourceCommit:result.sourceCommit,inputsSha256:result.inputsSha256};
  }
  // A remote shell command is bound to its frozen definition. The runner
  // prepares its own checkout. Keep the full sourcePaths in the run so a
  // local owner can materialize the original inputs before executing.
  async function controllerPaths(value) {
    const {sourcePaths,nodes,configPath}=value;
    if(sourcePaths.length!==1||sourcePaths[0]!=='.'||!configPath||!nodes.length||
      !options.executionAdapter?.requiresRemote||
      !nodes.every(node=>node.employeeId&&node.shellCommand&&!node.agent&&!node.acceptance))return sourcePaths;
    for(const node of nodes){
      try{
        if(!await options.executionAdapter.requiresRemote({pipelineId:value.id,node:clone(node)}))return sourcePaths;
      }catch{return sourcePaths;}
    }
    return [configPath];
  }
  async function admit(value) {
    if(state.controllerDrain)return;
    if(closed)return;
    delete value.admissionWaitReason;
    // One run at a time per pipeline: while a run is working, newer commits
    // coalesce into pendingSourceCommit and only the newest starts after it.
    // A run waiting only at a gate (approval or pause) is parked and does not
    // count, so a gate never blocks newer commits. In a pipeline made only of
    // platform lanes, a working run whose lane has closed lets the newest commit
    // start that lane; its other lanes wait in launch() for the older lane.
    if (value.removedSourceCommit || !value.pendingSourceCommit || value.status==='configuration-error') return;
    const queued = value.pendingSourceCommit;
    const wait=reason=>{value.admissionWaitReason=reason;if(!value.activeRunId){value.status='waiting';value.waitReason=reason;}save();};
    const open=openRunIds(value).map(id=>{try{return getRunRecord(value.id,id);}catch{return null;}}).filter(Boolean);
    const parked=run=>openRuns.isParkedRun(value,run,{isRunPromoted,isRepairActive});
    if(open.some(run=>run.sourceCommit===queued&&run.configRevision===value.configRevision&&!run.deployment&&!parked(run)))
      return wait('This commit is already running; a repeated request starts after it');
    const working=open.filter(run=>!parked(run));
    if(working.length&&!freeLane(value,working)){
      wait('Waiting for run '+working[0].sourceCommit.slice(0,10)+' to finish; the newest commit starts next');
      return {waitingForLane:true};
    }
    if(value.legacyNotBefore&&Date.now()<value.legacyNotBefore)return wait('Preserved original package queue backoff');
    if(value.preparationHold)return wait(value.preparationHold);
    const owner=repo(value.repositoryId);
    if(owner.admissionHold)return wait(owner.admissionHold);
    if(owner.sourceRefreshRequired)return wait('Checking the newest commit after the admission hold was released');
    if(!value.nodes.some(node=>!node.needs.length&&(node.manualApproval===true||(value.gates[node.key]??node.enabledByDefault)!==false)))
      return wait('All initial Pipeline stages are paused');
    if (options.admissionPolicy) {
      const policy=await options.admissionPolicy(safePublicPipeline(value),queued);
      if (!policy?.allowed) return wait(policy?.reason || 'Existing pipeline ownership must finish');
    }
    const record=repo(value.repositoryId), id=crypto.randomUUID();
    // Never release an orphaned pending revision after a branch rewrite.
    if (queued !== value.sourceCommit) {
      try { await git(record,['merge-base','--is-ancestor',queued,value.sourceCommit]); }
      catch { return wait('Pending revision ancestry could not be verified'); }
    }
    const cacheDirectory=cacheRoot(value);
    const buildDirectory=require('./pipeline-build-source.cjs').buildSourceDirectory(cacheDirectory);
    privateMkdir(path.dirname(buildDirectory));
    if(laneHeld(buildDirectory))return wait('Waiting for an earlier run\'s local step to release the build source');
    const previous=await previousCompletedRun(value);
    let sourceReuse;
    const paths=await controllerPaths(value);
    try{sourceReuse=await prepareBuildSource(record,buildDirectory,queued,paths,value.id+'-source-'+value.configRevision.slice(0,8));}
    catch(error){if(error.nativeClosureUnconfirmed){value.preparationHold='Original source preparation custody is unconfirmed; preserve and reconcile it before admitting another source';save();}throw error;}
    delete value.lastError;delete value.waitReason;
    const actual=(await exec('git',['-C',buildDirectory,'rev-parse','HEAD'],{timeout:10000,maxBuffer:1024})).stdout.trim();
    if(actual!==queued) throw Error('Retained Pipeline source revision mismatch');
    const scriptDefinitions=await admittedScripts(record,value.nodes,value.packagePath,queued);
    // An approval belongs to one candidate; never inherit a previous release grant.
    for(const node of value.nodes)if(node.manualApproval===true)value.gates[node.key]=false;
    if(value.nodes.some(node=>node.manualApproval===true))value.gateRevision=(value.gateRevision??0)+1;
    const run={id,pipelineId:value.id,repositoryId:value.repositoryId,sourceCommit:queued,configRevision:value.configRevision,
      config:clone(value.config),nodes:clone(value.nodes),sourcePaths:clone(value.sourcePaths),packagePath:value.packagePath,packageName:value.packageName,cacheDirectory,buildDirectory,
      scriptDefinitions,previousRunId:previous?.id,cacheReuse:{source:sourceReuse,branches:{}},status:'running',createdAt:now(),startedAt:now(),commands:value.nodes.map(node=>({id:node.key,key:node.key,status:'pending',attempts:[]}))};
    if(isReleaseRehearsal(value)&&sourceReuse.layout==='reusable-v1')run.isolatedReleaseRehearsal=true;
    saveRun(run);
    value.runIds=[id,...value.runIds].slice(0,MAX_HISTORY);openRun(value,id);delete value.pendingSourceCommit;delete value.waitReason;delete value.admissionWaitReason;value.status='running';save();
  }
  async function admittedScripts(record,nodes,packagePath,sourceCommit){
    const byPackage=new Map(),scriptDefinitions={};
    for (const node of nodes.filter(node=>node.command)) {
      if (node.shellCommand) { scriptDefinitions[scriptKey(node)]=node.shellCommand; continue; }
      const directory=node.packageSource||packagePath;
      if (!byPackage.has(directory)) {
        const file=directory==='.'?'package.json':directory+'/package.json';
        byPackage.set(directory,JSON.parse(await source(record,file,sourceCommit)).scripts||{});
      }
      const script=byPackage.get(directory)[node.command];
      if (typeof script !== 'string') throw Error('Missing admitted package script: ' + scriptKey(node));
      scriptDefinitions[scriptKey(node)]=script;
    }
    return scriptDefinitions;
  }
  function isReleaseRehearsal(value){
    if(value.packagePath!=='.'||value.configPath!=='.aglit/pipelines.yaml'||process.platform!=='darwin'||
      stateRoot!==path.join(os.homedir(),'.aglit-ai','pipeline','pdev','Aglit Computer Use','profile','pipelines'))return false;
    const repository=repo(value.repositoryId);
    const fixture=path.join(os.homedir(),'.aglit-ai','pipeline-fixtures','release-rehearsal','source');
    return repository.branch==='dev-swarm'&&repository.repositoryUrl==='ssh://allen@localhost'+fixture;
  }
  function branchCache(run,branch){
    const cache=path.join(run.cacheDirectory,'branches',branch);
    return openRuns.isRehearsalBranch(run,branch)?path.join(cache,'rehearsal-runs',run.id):cache;
  }
  // A platform is waiting until its own first attempt. A newer run can
  // replace it only if the same entry steps still exist on that platform.
  // Keep joined workflows, explicit deployments and active owners intact.
  function waitingPlatforms(value,run){
    const waiting=new Set();
    if(run.deployment||run.imported||run.historicalOnly||run.cancelRequestedAt)return waiting;
    const independent=nodes=>{
      const branches=new Map(nodes.map(node=>[node.key,node.branch]));
      return nodes.every(node=>node.branch&&node.needs.every(key=>branches.get(key)===node.branch));
    };
    if(!independent(run.nodes)||!independent(value.nodes))return waiting;
    const branches=new Map(run.nodes.map(node=>[node.key,node.branch]));
    for(const branch of branches.values())waiting.add(branch);
    for(const node of run.nodes){
      if(!node.needs.length&&!value.nodes.some(next=>next.key===node.key&&next.branch===node.branch&&!next.needs.length))
        waiting.delete(node.branch);
    }
    for(const command of run.commands){
      if(command.attempts.length||command.status!=='pending'||command.cancelRequestedAt||command.retainedRetryAttemptId||
        isRunPromoted(run,command.id)||isRepairActive(command.repair)||resourceRepair.active(state.resourceBlockages,command.resourceRepair))
        waiting.delete(branches.get(command.id));
    }
    return waiting;
  }
  // A lane is one source directory. It is held while any open run has an
  // unclosed local attempt there; remote targets serialize their own lanes.
  // A platform lane no working run still holds, when every step of this
  // pipeline belongs to a platform lane.
  function freeLane(value,working){
    const lanes=new Set(value.nodes.map(node=>node.branch));
    if(lanes.has(undefined)||lanes.has(null)||lanes.has(''))return null;
    if(isReleaseRehearsal(value)){
      const newcomer={repositoryId:value.repositoryId,packagePath:value.packagePath,isolatedReleaseRehearsal:true};
      return value.nodes.find(node=>!node.needs.length&&(value.gates[node.key]??node.enabledByDefault)!==false&&
        working.every(run=>!openRuns.laneBlocksStep(value,run,newcomer,node,{isRunPromoted,isRepairActive})))?.branch??null;
    }
    const busy=new Set();
    for(const run of working){
      const branches=openRuns.busyBranches(value,run,{isRunPromoted,isRepairActive});
      if(!branches)return null;
      const waiting=waitingPlatforms(value,run);
      for(const branch of branches)if(!waiting.has(branch))busy.add(branch);
    }
    return [...lanes].find(branch=>!busy.has(branch))||null;
  }
  // The older open run that still works in this platform lane, if any.
  function olderLaneHolder(value,run,node){
    const ids=openRunIds(value),position=ids.indexOf(run.id);
    if(position<0)return null;
    for(const id of ids.slice(position+1)){
      let other;try{other=getRunRecord(value.id,id);}catch{continue;}
      // A single-platform candidate no longer stops admission of the other
      // platforms. Its own branch must still wait for the original work.
      if(other.deployment&&openRuns.isParkedRun(value,other,{isRunPromoted,isRepairActive}))continue;
      if(openRuns.laneBlocksStep(value,other,run,node,{isRunPromoted,isRepairActive}))return other;
    }
    return null;
  }
  // A newer commit wants the lane this step would take: the newest commit is
  // still waiting for admission, or a later open run of another commit has
  // unfinished work in the same lane.
  function newerCommitWaits(value,run,node){
    if(value.pendingSourceCommit&&value.pendingSourceCommit!==run.sourceCommit&&!value.removedSourceCommit)return true;
    for(const id of openRunIds(value)){
      if(id===run.id)continue;
      let other;try{other=getRunRecord(value.id,id);}catch{continue;}
      if(other.sourceCommit===run.sourceCommit||!(Date.parse(other.createdAt)>Date.parse(run.createdAt)))continue;
      if(openRuns.isParkedRun(value,other,{isRunPromoted,isRepairActive}))continue;
      // The scheduler's own lane rule: a cancelling run still holds the lanes
      // where its admitted step is closing, so the set-aside build waits for it.
      const busy=openRuns.busyBranches(value,other,{isRunPromoted,isRepairActive});
      if(busy){if(busy.has(node.branch))return true;continue;}
      // busyBranches treats a deployment run as holding every lane. Judge it by
      // its own steps in this lane, with the same cancelling rule.
      const inLane=item=>other.nodes.find(plan=>plan.key===item.id)?.branch===node.branch;
      const closing=item=>item.status==='running'||item.attempts.some(attempt=>attempt.closureConfirmed!==true);
      if(other.commands.some(item=>inLane(item)&&(closing(item)||!other.cancelRequestedAt&&item.status==='pending')))return true;
    }
    return false;
  }
  function laneHeld(directory,exceptRunId,publisher){
    const reusable=require('./pipeline-build-source.cjs');
    for(const value of Object.values(state.pipelines))for(const runId of openRunIds(value)){
      if(runId===exceptRunId)continue;
      let run;try{run=getRunRecord(value.id,runId);}catch{if(publisher)return true;continue;}
      const admittedSource=run.cacheReuse?.source?.layout==='reusable-v1'?run.buildDirectory:undefined;
      for(const command of run.commands){
        const node=run.nodes.find(item=>item.key===command.id);
        const selected=node?.branch?reusable.buildSourceDirectory(branchCache(run,node.branch),admittedSource):run.buildDirectory;
        if(publisher&&selected===directory&&stepRelease.mayUsePublisherRunner(publisher,node,command)&&
          (command.status==='pending'||command.status==='running'||
          command.attempts.some(attempt=>attempt.closureConfirmed!==true)))return true;
        if(selected===directory&&command.attempts.some(attempt=>attempt.kind!=='remote'&&['running','interrupted'].includes(attempt.status)&&attempt.closureConfirmed!==true))return true;
      }
    }
    return false;
  }
  // A publish can be followed by verification or a gated deploy in the same lane.
  // Revisit it when those steps close, using the publisher's original receipt.
  function releasePublishedLanes(run){
    if(run.cacheReuse?.source?.layout!=='reusable-v1'||run.cancelRequestedAt)return;
    const reusable=require('./pipeline-build-source.cjs');
    const nodeOf=command=>run.nodes.find(node=>node.key===command.id);
    const laneOf=node=>node?.branch?reusable.buildSourceDirectory(branchCache(run,node.branch),run.buildDirectory):run.buildDirectory;
    for(const command of run.commands){
      const attempt=command.attempts.at(-1),node=nodeOf(command);
      if(command.status!=='succeeded'||attempt?.kind!=='command'||attempt.closureConfirmed!==true||
        attempt.outputRelease||!stepRelease.isPublishStep(node))continue;
      try{
        const lane=laneOf(node);
        const laneSettled=stepRelease.publisherLaneSettled(run,node,laneOf);
        if(!laneSettled)continue;
        const directory=attemptDirectory(run,attempt);
        const launch=read(path.join(directory,'launch.json'),null);
        if(!launch||launch.token!==attempt.token||launch.runId!==run.id||launch.sourceCommit!==run.sourceCommit||
          launch.buildDirectory!==lane||launch.script!==node.command||launch.shellCommand!==node.shellCommand)continue;
        const receipt=read(path.join(directory,'receipt.json'),null);
        // Older supervisors did not issue workspace disposition and may have
        // published before this controller could track this lane's closure.
        if(!receipt?.workspaceRelease)continue;
        const source=reusable.readBuildSourceReceipt(lane);
        // A different source projection may have reused this lane at the same SHA.
        if(source.sourceCommit!==run.sourceCommit||!(Date.parse(source.completedAt)<=Date.parse(receipt.startedAt)))continue;
        const result=stepRelease.releasePublishedOutputs({lane,node,attempt,receipt,runId:run.id,
          sourceCommit:run.sourceCommit,laneSettled,laneHeld:laneHeld(lane,run.id,node)});
        if(result.reason==='lane-in-use')continue;
        attempt.outputRelease={state:result.state,reason:result.reason,removed:result.removed.length,
          freedKilobytes:result.freedKilobytes,pressure:result.pressure};
      }catch(error){attempt.outputRelease={state:'retained',reason:'release-error',error:String(error?.message||error).slice(0,200)};}
    }
  }
  // Deploy or redeploy one stage's candidate. Manual-approval stages: this call
  // IS the one-time approval (same binding and receipt as promoteRun). Bypass
  // deploys a commit the workflow never progressed to the stage; it needs a
  // person (the tool layer refuses agents), a reason, and leaves an audit entry.
  // Hotfix (G1, Allen 2026-12-17: "Approve G1, G2, G5") ships one commit Dev
  // already verified straight to a manual-approval stage: its lane's Build,
  // then the stage and its successors, without the Staging steps between.
  // Starting it is that stage's approval. The commit must be on the tracked
  // branch (master); the
  // same commit's normal run still deploys Staging. Runners build only the
  // production identity for it and run its steps first (pipeline-run-origin).
  async function deployCandidate(id,input){
    const keys=['stage','sourceCommit','requestId','requestedBy','requestedBySession','expectedRevision','bypass','reason','rebuild','hotfix'];
    if(!input||typeof input!=='object'||Object.keys(input).some(key=>!keys.includes(key))||typeof input.stage!=='string'||!input.stage||input.stage.length>200||
      !commitId(input.sourceCommit)||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(input.requestId||'')||
      typeof input.requestedBy!=='string'||!input.requestedBy||input.requestedBy.length>320||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0||
      input.bypass!==undefined&&typeof input.bypass!=='boolean'||input.rebuild!==undefined&&typeof input.rebuild!=='boolean'||
      input.hotfix!==undefined&&typeof input.hotfix!=='boolean'||input.hotfix===true&&(input.bypass===true||input.rebuild!==undefined)||
      input.reason!==undefined&&(typeof input.reason!=='string'||!input.reason.trim()||input.reason.length>500)||input.bypass===true&&input.reason===undefined||
      input.requestedBySession!==undefined&&(typeof input.requestedBySession!=='string'||!input.requestedBySession||input.requestedBySession.length>128))
      throw Error('Invalid pipeline deploy request');
    // The requesting chat, when a chat deployed it, may later cancel its approved steps.
    const session=input.requestedBySession?{requestedBySession:input.requestedBySession}:{};
    const conflict=message=>Object.assign(Error(message),{code:'PIPELINE_CONFLICT'});
    if(state.controllerDrain)throw conflict('Pipeline controller is updating; retry after it finishes');
    const value=pipeline(id);
    // launch() never starts a step under a repository admission hold, so a run
    // accepted here would wait forever. Refuse visibly instead.
    const held=repo(value.repositoryId).admissionHold;
    if(held)throw conflict('This computer does not run '+value.name+' ('+held+'). Deploy from the computer that runs it.');
    if(value.status==='configuration-error'||value.removedSourceCommit)throw conflict('Fix the pipeline configuration before deploying');
    const hotfix=input.hotfix===true,rebuild=input.rebuild===true||hotfix;
    const binding={stage:input.stage,sourceCommit:input.sourceCommit,expectedRevision:input.expectedRevision,bypass:input.bypass===true,rebuild:input.rebuild===true,...(hotfix?{hotfix:true}:{})};
    const retained=(value.candidateAudit||[]).find(item=>item.requestId===input.requestId);
    if(retained){if(JSON.stringify(retained.binding)!==JSON.stringify(binding))throw conflict('Deploy request identifier already has a different binding');return safePublicPipeline(value);}
    const revision=value.gateRevision??0;
    if(revision!==input.expectedRevision||revision===Number.MAX_SAFE_INTEGER)throw conflict('Pipeline progression changed; refresh before deploying');
    const candidate=hotfix?undefined:value.stageCandidates?.[input.stage]?.find(item=>item.sourceCommit===input.sourceCommit);
    if(!candidate&&input.bypass!==true&&!hotfix)throw conflict('This commit is not a candidate for '+input.stage+'. Bypass the workflow explicitly, with a reason, to deploy it.');
    const origin=hotfix?'hotfix':candidate?'candidate':'bypass';
    const audit=(runId,action)=>{value.candidateAudit=[{requestId:input.requestId,binding,action,runId,origin,requestedBy:input.requestedBy,
      ...(input.reason?{reason:input.reason.trim()}:{}),at:now()},...(value.candidateAudit||[])].slice(0,openRuns.CANDIDATE_AUDIT_LIMIT);};
    // The candidate's own open run still waits at this stage: approve it there.
    // A deployment run of an earlier stage (an urgent Staging release) carries this
    // stage with its prerequisites, so it is approved there too. Only a run deployed
    // to this very stage already holds its one-time approval.
    if(!rebuild)for(const runId of openRunIds(value)){
      const run=getRunRecord(id,runId);if(run.sourceCommit!==input.sourceCommit||run.deployment?.stage===input.stage)continue;
      const command=run.commands.find(item=>item.id===input.stage),node=run.nodes.find(item=>item.key===input.stage);
      if(command?.status!=='pending'||command.attempts.length||command.cancelRequestedAt||!node)continue;
      if(run.deployment&&node.needs.some(key=>!run.nodes.some(item=>item.key===key)))continue;
      if(node.manualApproval!==true){
        if((value.gates[node.key]??node.enabledByDefault)===false)throw conflict('Resume '+input.stage+' before deploying to it');
        throw conflict('This candidate is already queued for '+input.stage);
      }
      const promoted=await controls.promoteRun(id,{runId,sourceCommit:input.sourceCommit,environment:input.stage,expectedRevision:input.expectedRevision,requestId:input.requestId,requestedBy:input.requestedBy,...session});
      audit(runId,'approved');save();return promoted;
    }
    // Frozen definition: the candidate's run, else another run of this commit,
    // else (bypass only) the commit's own pipeline file on the tracked branch.
    const record=repo(value.repositoryId);
    let basis;
    for(const runId of [...new Set([candidate?.runId,...(value.runIds||[]).slice(0,200)].filter(Boolean))]){
      try{const run=getRunRecord(id,runId);if(run.sourceCommit===input.sourceCommit&&!run.imported&&!run.historicalOnly&&run.nodes?.some(node=>node.key===input.stage)&&run.scriptDefinitions){basis=run;break;}}catch{}
    }
    const tracked=record.directory?'refs/remotes/origin/'+record.branch:'refs/heads/'+record.branch;
    // A Staging snapshot (scripts/pipelines/staging-snapshot.cjs) is not on the
    // tracked branch. It is admitted only from its own pushed ref named for the
    // exact commit, rebuilt up to an explicitly allowed internal Staging target.
    let stagingSnapshot=false;
    if(hotfix){
      // Only a commit already on the tracked branch (master for Desktop and
      // CLI): no Staging snapshot ref, no other branch.
      try{await git(record,['merge-base','--is-ancestor',input.sourceCommit,tracked]);}
      catch{throw conflict('Commit is not on '+record.branch+' yet (or this computer has not fetched it). Merge it to '+record.branch+' first, or retry after the next poll.');}
    }else try{await git(record,['merge-base','--is-ancestor',input.sourceCommit,tracked]);}catch{
      const ref='release/staging-'+input.sourceCommit,local=record.directory?'refs/remotes/origin/'+ref:'refs/heads/'+ref;
      try{await git(record,['fetch','--no-tags','origin','+refs/heads/'+ref+':'+local]);stagingSnapshot=(await git(record,['rev-parse',local])).trim()===input.sourceCommit;}catch{}
      if(!stagingSnapshot)throw conflict('Commit is not on the tracked branch '+record.branch+' or on a pushed release/staging-<commit> snapshot ref');
      if(input.rebuild!==true||input.bypass!==true)throw conflict('Deploy a Staging snapshot with --rebuild --bypass and a reason');
    }
    let definition;
    if(basis)definition={config:basis.config,nodes:basis.nodes,sourcePaths:basis.sourcePaths,packagePath:basis.packagePath,packageName:basis.packageName,configRevision:basis.configRevision,scriptDefinitions:basis.scriptDefinitions};
    else{
      const found=(await discover(record,input.sourceCommit,true)).find(item=>item.id===value.id);
      if(!found||!found.nodes.some(node=>node.key===input.stage))throw conflict('Stage '+input.stage+' is not defined at that commit');
      definition={config:found.config,nodes:found.nodes,sourcePaths:found.sourcePaths,packagePath:found.packagePath,packageName:found.packageName,configRevision:found.configRevision,
        scriptDefinitions:await admittedScripts(record,found.nodes,found.packagePath,input.sourceCommit)};
    }
    const target=definition.nodes.find(node=>node.key===input.stage);
    if(!target||target.workflow)throw conflict('Deploy target must be a stage');
    if(hotfix&&target.manualApproval!==true)throw conflict('A hotfix targets a manual-approval stage (Production)');
    // Desktop Production proves its paired build and prerequisites from the same run
    // (pipeline-cli-origin-acceptance.cjs). A run of only this stage and its successors
    // is refused on the runner after admission (2026-11-25), so refuse it here.
    if(!rebuild&&target.needs.length&&target.command==='deploy'&&(target.packageSource??definition.packagePath)==='packages/desktop-app')
      throw conflict('Desktop publication needs its prerequisites in the same run; approve it in its open run or deploy with --rebuild');
    if(target.manualApproval!==true&&(value.gates[target.key]??target.enabledByDefault)===false)throw conflict('Resume '+input.stage+' before deploying to it');
    // The stage and its successors run; with rebuild, its predecessors too.
    const included=new Set([target.key]);let grew=true;
    // A snapshot stops at its target: the stages after it (Production) are not included.
    while(grew&&!stagingSnapshot){grew=false;for(const node of definition.nodes)if(!included.has(node.key)&&node.needs.some(key=>included.has(key))){included.add(node.key);grew=true;}}
    // A hotfix keeps only the lane's entry steps (Build) of the stage's
    // predecessors: the stage then needs Build directly.
    let entries=[];
    if(rebuild){
      const ancestors=new Set(),walk=key=>{for(const need of definition.nodes.find(node=>node.key===key)?.needs||[])if(!ancestors.has(need)){ancestors.add(need);walk(need);}};walk(target.key);
      entries=definition.nodes.filter(node=>ancestors.has(node.key)&&!node.needs.length&&!node.workflow).map(node=>node.key);
      if(hotfix&&!entries.length)throw conflict('A hotfix needs a build step before '+input.stage);
      for(const key of hotfix?entries:ancestors)included.add(key);
    }
    const nodes=clone(definition.nodes.filter(node=>included.has(node.key))).map(node=>({...node,
      needs:hotfix&&node.key===target.key?[...entries]:node.needs.filter(key=>included.has(key))}));
    const refused=stagingSnapshot&&nodes.find(node=>!stagingSnapshotStep(definition.packagePath,node));
    if(refused)throw conflict('Only explicitly allowed internal Staging steps accept snapshots; '+refused.key+' requires a commit on '+record.branch);
    const runId=crypto.randomUUID(),cacheDirectory=cacheRoot(value),buildDirectory=require('./pipeline-build-source.cjs').buildSourceDirectory(cacheDirectory);
    privateMkdir(path.dirname(buildDirectory));
    if(laneHeld(buildDirectory))throw conflict('Another run\'s local step holds the build source; retry when it finishes');
    const sourceReuse=await prepareBuildSource(record,buildDirectory,input.sourceCommit,definition.sourcePaths,value.id+'-source-'+definition.configRevision.slice(0,8));
    const actual=(await exec('git',['-C',buildDirectory,'rev-parse','HEAD'],{timeout:10000,maxBuffer:1024})).stdout.trim();
    if(actual!==input.sourceCommit)throw Error('Retained Pipeline source revision mismatch');
    const approvedAt=now();
    const run={id:runId,pipelineId:value.id,repositoryId:value.repositoryId,sourceCommit:input.sourceCommit,configRevision:definition.configRevision,
      config:clone(definition.config),nodes,sourcePaths:clone(definition.sourcePaths),packagePath:definition.packagePath,packageName:definition.packageName,cacheDirectory,buildDirectory,
      scriptDefinitions:clone(definition.scriptDefinitions),cacheReuse:{source:sourceReuse,branches:{}},status:'running',createdAt:approvedAt,startedAt:approvedAt,
      deployment:{stage:target.key,origin,...(basis?{basisRunId:basis.id}:{}),requestId:input.requestId,requestedBy:input.requestedBy,...session,
        ...(input.reason?{reason:input.reason.trim()}:{}),rebuild,...(hotfix?{hotfix:true}:{}),requestedAt:approvedAt},
      commands:nodes.map(node=>({id:node.key,key:node.key,status:'pending',attempts:[]}))};
    if(target.manualApproval===true){
      run.promotions={[target.key]:{runId,sourceCommit:input.sourceCommit,configRevision:definition.configRevision,requestId:input.requestId,requestedBy:input.requestedBy,...session,approvedAt}};
      run.promotionReceipts=[{requestId:input.requestId,binding:{runId,sourceCommit:input.sourceCommit,environment:target.key,expectedRevision:input.expectedRevision},commandIds:[target.key],approvedAt}];
    }
    saveRun(run);
    value.gateRevision=revision+1;
    value.runIds=[runId,...value.runIds].slice(0,MAX_HISTORY);openRun(value,runId,{deployment:true});
    if(!candidate){
      value.stageCandidates??={};const list=value.stageCandidates[target.key]??=[];
      // A hotfix of a commit already listed here keeps that entry and its history.
      if(!list.some(item=>item.sourceCommit===input.sourceCommit))list.unshift({sourceCommit:input.sourceCommit,subject:await commitSubject(value,input.sourceCommit),runId,origin,recordedAt:approvedAt,
        requestedBy:input.requestedBy,...(input.reason?{reason:input.reason.trim()}:{}),deployments:[]});
      if(list.length>openRuns.CANDIDATES_PER_STAGE)list.length=openRuns.CANDIDATES_PER_STAGE;
    }
    audit(runId,hotfix?'hotfix':rebuild?'rebuild':'deploy');
    value.status='running';save();
    return safePublicPipeline(value);
  }
  const attemptDirectory=(run,attempt)=>path.join(stateRoot,'commands',run.pipelineId,run.id,attempt.id);
  // A runner can report a command as not started while its output is already
  // arriving. Every Windows build was cancelled mid-build by the next merge, so
  // Windows had no Staging update for eight hours (Eglit, 2026-12-14).
  const attemptHasOutput=(run,attempt)=>{
    // An unreadable log (too large, mid-write) still means the command is producing output.
    try{const log=read(path.join(attemptDirectory(run,attempt),'log.json'),null);return Array.isArray(log?.chunks)&&log.chunks.length>0;}
    catch{return true;}
  };
  // A cancelled local step: its supervisor stops it if it can (device-pipeline-command.cjs).
  const requestLocalCommandStop=(run,attempt)=>{
    try{fs.writeFileSync(path.join(attemptDirectory(run,attempt),'cancel-request.json'),JSON.stringify({version:1,requestedAt:now()}),{mode:0o600,flag:'wx'});}
    catch{/* Already requested, or the attempt folder is gone. */}
  };
  // A rolled-back attempt leaves no record; drop its folder too unless evidence was written into it.
  const dropAttempt=(run,command)=>{const attempt=command.attempts.pop();if(attempt)try{fs.rmdirSync(attemptDirectory(run,attempt));}catch{/* Non-empty: keep written evidence. */}};
  function pendingCommandDelay(run, command) {
    // These read-only staging checks wait on npm visibility. Rechecking them
    // promptly lets a published platform advance without another five-minute wait.
    const stagingReadiness=run.packagePath==='packages/cli'&&['staging-mac/ready','staging-windows/ready','staging-ready'].includes(command.id);
    return stagingReadiness&&Date.now()-Date.parse(run.startedAt)<30*60000?60000:300000;
  }
  function retainResult(run,attempt,receipt){
    if(!['running','waiting','succeeded','failed'].includes(receipt?.status)||(receipt.status!=='running'&&receipt.closureConfirmed!==true)||!receipt.result)return;
    const admitted=read(path.join(attemptDirectory(run,attempt),'launch.json'),null);
    try{const result=redactPipelineResult(receipt.result,{...(admitted?resolveCommandContext(admitted.commandContext,admitted.nativeEnvironment).environment:process.env),...admitted?.nativeEnvironment});atomic(path.join(attemptDirectory(run,attempt),'result.json'),result);let preview=result.message;try{const report=JSON.parse(result.message);if(report?.kind==='aglit-workflow-result-v1'&&['succeeded','failed','blocked'].includes(report.status)&&report.sourceCommit===run.sourceCommit&&typeof report.response==='string'&&Array.isArray(report.proof))preview=report.response;}catch{}attempt.resultPreview=preview.slice(0,500);attempt.resultTruncated=result.truncated||preview.length>500;}catch{attempt.resultUnavailable=true;}
  }
  function readCliAcceptanceProjection(input,verified){
    require('./pipeline-cli-origin-acceptance.cjs').selector(input);
    // An installed update's drain stops new steps. A step it already admitted still
    // needs this read-only confirmation to finish; refusing it made the update hold
    // and the step wait on each other (Mike and Miki, 2026-11-25). Once the drain is
    // closed for handoff, or for an attempt that started after it, the read is refused.
    const drain=state.controllerDrain;
    if(drain?.closedAt)throw Object.assign(Error('Original controller is draining'),{pipelineOriginReadDeferred:true});
    const value=pipeline(input.pipelineId),run=getRunRecord(value.id,input.runId),node=run.nodes.find(item=>item.key===input.nodeKey),command=run.commands.find(item=>item.key===input.nodeKey),attempt=command?.attempts.at(-1);
    if(command?.status!=='running')throw Error('Original CLI node is not running');
    if(drain&&!(Date.parse(attempt?.startedAt)<Date.parse(drain.requestedAt)))
      throw Object.assign(Error('Original controller is draining'),{pipelineOriginReadDeferred:true});
    const binding=node?external().getNativeBinding(value.id,node.platform,node.key):null;
    const contract=require('./pipeline-cli-origin-acceptance.cjs');
    // Build and Publish CLI steps read only their run's origin (hotfix or not).
    if(contract.servesRunOrigin(run,node))return contract.projectRunOrigin({run,pipeline:value,repository:repo(value.repositoryId),node,attempt,request:input,verified,binding});
    return contract.project({run,pipeline:value,repository:repo(value.repositoryId),node,attempt,request:input,verified,binding,
      readResult:previous=>read(path.join(attemptDirectory(run,previous),'result.json'),null)});
  }
  function admitWorkflowAcceptance(run,command,attempt,receipt){
    const node=run.nodes.find(value=>value.key===command.key);
    if(node?.acceptance?.target!=='cli'){
      let candidate;
      if(node?.acceptance)try{candidate=candidateForWorkflow(run,node,previous=>read(path.join(attemptDirectory(run,previous),'result.json'),null));}catch{/* A missing original candidate cannot admit an agent's report. */}
      return admitAgentAcceptance(node?.acceptance,receipt,run.sourceCommit,{candidate});
    }
    let context;
    try{context=require('../../../scripts/deploy/cli-device-acceptance-report.cjs').resolve(run,node,attempt,receipt,
      previous=>read(path.join(attemptDirectory(run,previous),'result.json'),null)).context;}catch{/* Missing native custody retains the original task as blocked. */}
    const admitted=admitAgentAcceptance(node.acceptance,receipt,run.sourceCommit,context);
    if(admitted?.status==='waiting'&&admitted.error?.startsWith('Blocked:'))command.waitReason=admitted.error;
    else if(command.waitReason?.startsWith('Blocked: original Iris'))delete command.waitReason;
    return admitted;
  }
  function receiveNativeReceiptReady(event, peer) {
    const value = pipeline(event.pipelineId);
    const run = getRunRecord(value.id, event.runId);
    const command = run.commands.find(item => item.key === event.nodeKey);
    const attempt = command?.attempts.find(item => item.id === event.sourceAttemptId);
    if (attempt?.kind !== 'remote' || attempt.admissionSubmitted === false) return false;
    const execution = attempt.execution;
    const node = run.nodes.find(item => item.key === event.nodeKey);
    const binding = execution?.binding ?? (node && external().getNativeBinding(value.id, node.platform, node.key));
    if (!binding || (execution && execution.receiptId !== event.receiptId) || binding.authorizationId !== event.authorizationId ||
        binding.targetDeviceId !== peer.sourceDeviceId || binding.sourceDeviceId !== peer.targetDeviceId ||
        binding.targetKeyFingerprint !== peer.sourceKeyFingerprint || binding.sourceKeyFingerprint !== peer.targetKeyFingerprint ||
        binding.ownerId !== peer.ownerId || binding.actorEmail !== peer.actorEmail) return false;
    // Retransmitted hints for an already settled attempt cause no new observation.
    if (attempt.closureConfirmed === true || !isOpenRun(value, run.id) || command.attempts.at(-1) !== attempt) return true;
    if (!attempt.remoteReceiptReady) {
      attempt.remoteReceiptReady = event.receiptId;
      delete attempt.observationError;
      saveRun(run);
    }
    return true;
  }
  // One log line per change of reason, with the ids needed to find the step. The
  // repeat count spaces out reads of an attempt already given up on.
  function noteObservationError(run,command,attempt,error){
    const reason=String(error.message||error).slice(0,1000);
    if(attempt.observationError===reason){attempt.observationFailures=(attempt.observationFailures||1)+1;return;}
    attempt.observationError=reason;attempt.observationFailures=1;
    console.warn('[Pipelines] step observation failed',{pipelineId:run.pipelineId,runId:run.id,step:command.key,attemptId:attempt.id,
      kind:attempt.kind,targetDeviceId:attempt.execution?.binding?.targetDeviceId,status:command.status,reason});
  }
  async function reconcile(run) {
    // Observe retained uncertain attempts for later positive closure evidence.
    // Observation never creates a new command or task admission.
    for (const command of run.commands.filter(value=>value.status==='running'||
      value.status==='interrupted'&&value.attempts.at(-1)?.closureConfirmed!==true)) {
      const attempt=command.attempts.at(-1);
      if(attempt.admissionSubmitted===false&&!attempt.task&&!attempt.execution){
        attempt.status='interrupted';attempt.closureConfirmed=true;attempt.completedAt??=now();
        attempt.error??='Controller stopped before dispatch';
        command.status='pending';
        continue;
      }
      // Time out unreported agent workflows through the original cancellation
      // path, without marking the run as user-cancelled.
      const timeoutNode=run.nodes.find(value=>value.key===command.key);
      if((attempt.kind==='agent'||attempt.kind==='remote'&&(attempt.execution?.kind==='agent'||Boolean(timeoutNode?.agent)))&&
          command.status==='running'&&attempt.closureConfirmed!==true&&!attempt.timeoutRequestedAt){
        const minutes=timeoutNode?.agentTimeoutMinutes??DEFAULT_AGENT_TIMEOUT_MINUTES,started=Date.parse(attempt.startedAt);
        if(Number.isFinite(started)&&Date.now()-started>=minutes*60_000){attempt.timeoutRequestedAt=now();attempt.timeoutMinutes=minutes;}
      }
      const cancellationRequested=Boolean(command.cancelRequestedAt||run.cancelRequestedAt||attempt.timeoutRequestedAt);
      if (attempt.kind==='agent') {
        if(!attempt.task&&options.agentAdapter?.recoverAdmission)try{
          attempt.task=await options.agentAdapter.recoverAdmission({admissionKey:attempt.id,pipelineId:run.pipelineId,
            runId:run.id,commandId:command.key,sourceCommit:run.sourceCommit,configRevision:run.configRevision})||undefined;
        }catch(error){noteObservationError(run,command,attempt,error);}
        // A cancellation can close a lost local admission only when the task
        // runtime atomically proves it never queued and fences late enqueue.
        if(!attempt.task&&cancellationRequested&&options.agentAdapter?.cancelUnstartedAdmission)try{
          const receipt=await options.agentAdapter.cancelUnstartedAdmission({admissionKey:attempt.id,pipelineId:run.pipelineId,
            runId:run.id,commandId:command.key,sourceCommit:run.sourceCommit,configRevision:run.configRevision});
          if(receipt?.status==='cancelled'&&receipt.closureConfirmed===true&&typeof receipt.completedAt==='string'&&Number.isFinite(Date.parse(receipt.completedAt))){
            command.status=attempt.status='failed';attempt.closureConfirmed=true;attempt.completedAt=receipt.completedAt;
            attempt.error=receipt.error||'Original agent admission cancelled before enqueue';delete attempt.observationError;continue;
          }
        }catch(error){noteObservationError(run,command,attempt,error);}
        if(!attempt.task){command.status=attempt.status='interrupted';attempt.completedAt??=now();attempt.error??='Agent admission outcome is uncertain; no task was replayed';continue;}
        if (!options.agentAdapter) { command.status=attempt.status='interrupted';attempt.error='Agent runtime unavailable; admission will not be replayed';continue; }
        try {
          if (cancellationRequested && options.agentAdapter.cancelAdmittedWorkflow) {
            await options.agentAdapter.cancelAdmittedWorkflow({admissionKey:attempt.id,pipelineId:run.pipelineId,
              runId:run.id,commandId:command.key,sourceCommit:run.sourceCommit,configRevision:run.configRevision,task:clone(attempt.task)});
          }
          const receipt=admitWorkflowAcceptance(run,command,attempt,await options.agentAdapter.poll(clone(attempt.task)));
          if (!receipt) continue;
          retainResult(run,attempt,receipt);
          if(receipt.task)attempt.task=receipt.task;
          if(receipt.log){const file=path.join(attemptDirectory(run,attempt),'log.json'),snapshot=read(file,{chunks:[],complete:false,truncated:false}),text=String(receipt.log).slice(0,4095);
            if(snapshot.chunks.at(-1)?.text!==text){snapshot.chunks.push({sequence:(snapshot.chunks.at(-1)?.sequence||0)+1,stream:'stdout',text});if(snapshot.chunks.length>256){snapshot.chunks.shift();snapshot.truncated=true;}}
            snapshot.complete=terminal.has(receipt.status)||receipt.status==='cancelled';atomic(file,snapshot);}
          if (['succeeded','failed','cancelled','interrupted'].includes(receipt.status)) {attempt.closureConfirmed=receipt.closureConfirmed===true;command.status=attempt.status=attempt.closureConfirmed?(receipt.status==='cancelled'?'failed':receipt.status):'interrupted';attempt.completedAt=receipt.completedAt||now();if(receipt.error)attempt.error=receipt.error;}
        } catch(error) {noteObservationError(run,command,attempt,error);}
      } else if (attempt.kind==='remote') {
        // Do not consume the initial recovery observation when this runtime
        // cannot look up the missing reference. A later capable runtime must
        // still be allowed its first read without replaying the admission.
        let sendCancellation = false;
        let windowsRead;
        const windowsDesktop = run.packagePath==='packages/cli' && command.key?.startsWith('windows/desktop-cli-') &&
          attempt.execution?.kind==='command' && attempt.execution.platform==='win32' && attempt.execution.receiptId;
        const readIdentity=windowsDesktop&&!cancellationRequested&&!run.retiredAt
          ? digest(JSON.stringify([run.id,command.key,attempt.execution,attempt.remoteReceiptReady])) : null;
        const queued=windowsPolls.get(attempt.id);
        if(queued){
          if(queued.identity===readIdentity){
            if(!queued.outcome)continue;
            windowsRead=queued.outcome;
            // Terminal receipts are durable. Never revive a publisher from an
            // old running snapshot if another operation delayed this tick.
            if(windowsRead.observation?.closureConfirmed!==true&&!windowsRead.error&&Date.now()-queued.started>=90_000)
              windowsRead={error:Error('Remote observation expired; it will be retried')};
          }
          // Discard a superseded request, including a poll made before a
          // cancellation or a new completion hint. Never reuse a result twice.
          windowsPolls.delete(attempt.id);
        }
        if (options.executionAdapter && (attempt.execution || options.executionAdapter.recoverAdmission)) {
          const observedAt = Date.now();
          const lastObservation = attempt.lastRemoteObservationAt;
          const cancellationAt = Math.max(
            Date.parse(command.cancelRequestedAt) || 0,
            Date.parse(run.cancelRequestedAt) || 0,
            Date.parse(attempt.timeoutRequestedAt) || 0,
            // A removed definition can never use an admission its runner never
            // acknowledged. Fence it before start; started work stays observed.
            attempt.execution ? 0 : Date.parse(run.retiredAt) || 0,
          );
          const canCancel = attempt.execution ? options.executionAdapter.cancel : options.executionAdapter.recoverAdmission;
          // Older controllers marked agent cancellation sent on mere admission.
          // Require closure for agents so those persisted acknowledgements can recover.
          const cancellationAcknowledged = attempt.execution?.kind === 'agent'
            ? attempt.closureConfirmed === true : attempt.remoteCancellationSent === true;
          sendCancellation = cancellationAt > 0 && Boolean(canCancel) && !cancellationAcknowledged &&
            (!Number.isFinite(lastObservation) || cancellationAt > lastObservation ||
             observedAt < lastObservation || observedAt - lastObservation >= 60_000);
          // Receipt events drive prompt observation. Also poll stale references
          // so a lost or deferred completion event costs at most a minute. At
          // five minutes, 19 of 792 remote completions (2026-11-24) reached
          // their successors 4-5 min late. Missing admissions use the same interval.
          if (!windowsRead && Number.isFinite(lastObservation) && cancellationAt <= lastObservation && !sendCancellation) {
            const retryStaleObservation =
              (observedAt < lastObservation || observedAt - lastObservation >= 60_000);
            if (!attempt.remoteReceiptReady && !retryStaleObservation) continue;
            // A running step keeps the one-minute read. An interrupted attempt that
            // keeps failing the same way (its runner refuses, or its reference lost
            // its binding) was read every minute for days: 60,000 refused relay
            // calls a day on Mike (2026-12-22). Space those reads out to ten
            // minutes; the runner's receipt event still prompts an immediate read.
            const errorWait = command.status === 'interrupted'
              ? Math.min(600_000, 60_000 * 2 ** Math.min(4, (attempt.observationFailures || 1) - 1)) : 60_000;
            if (attempt.observationError && observedAt >= lastObservation && observedAt - lastObservation < errorWait) continue;
          }
          if(!windowsRead)attempt.lastRemoteObservationAt = observedAt;
        }
        if (sendCancellation && attempt.execution) try {
          if (await bounded(options.executionAdapter.cancel(clone(attempt.execution)),"Remote cancellation")) attempt.remoteCancellationSent = true;
        } catch (error) {
          noteObservationError(run,command,attempt,error);
        }
        // A restart can lose the runner's reply to an admission. Ask the runner
        // to fence that attempt: it returns the started work to observe, or
        // proves it never started so the step is sent again below.
        const lostAdmission=!attempt.execution&&!remoteStarts.has(attempt.id)&&!cancellationRequested&&!run.retiredAt;
        if(lostAdmission)attempt.recoveryFenceRequestedAt??=now();
        if(!attempt.execution&&options.executionAdapter?.recoverAdmission)try{
          const node=run.nodes.find(value=>value.key===command.key);
          if(!node)throw Error('Original native node unavailable');
          attempt.execution=await bounded(options.executionAdapter.recoverAdmission({admissionKey:attempt.id,pipelineId:run.pipelineId,
            runId:run.id,commandId:command.key,sourceCommit:run.sourceCommit,configRevision:run.configRevision,
            node:clone(node),scriptSha256:node.command?digest(run.scriptDefinitions[scriptKey(node)]):undefined,
            instructionSha256:node.agent?digest(node.agent):undefined,
            receiptReadyId:attempt.remoteReceiptReady, cancelBeforeStart:sendCancellation||lostAdmission}),"Remote admission lookup")||undefined;
          if(attempt.execution)saveRun(run);
        }catch(error){noteObservationError(run,command,attempt,error);}
        if(!attempt.execution){command.status=attempt.status='interrupted';attempt.completedAt??=now();attempt.error??='Remote admission outcome is uncertain; no command was replayed';continue;}
        if (!options.executionAdapter) continue;
        try {
          if (attempt.remoteReceiptReady && attempt.execution.receiptId !== attempt.remoteReceiptReady)
            throw Error('Original native receipt event identity differs');
          if(readIdentity&&!windowsRead){
            pollWindowsDesktop(run,attempt,readIdentity);
            continue;
          }
          if(windowsRead&&'error' in windowsRead)throw windowsRead.error??Error('Windows receipt unavailable');
          const observation = windowsRead ? windowsRead.observation :
            await bounded(options.executionAdapter.poll(clone(attempt.execution)),"Remote observation");
          if (attempt.remoteReceiptReady && observation?.closureConfirmed !== true)
            throw Error('Original native receipt closure is still unconfirmed');
          const receipt=admitWorkflowAcceptance(run,command,attempt,observation);
          delete attempt.observationError;
          delete attempt.remoteObservationFailedAt;
          delete attempt.remoteReceiptReady;
          retainResult(run,attempt,receipt);
          if(receipt?.task)attempt.task=receipt.task;
          if(attempt.execution.kind==='command'){
            // Whether the runner has begun this command, or still holds it in its
            // first-in-first-out queue. Latest-wins reads it below.
            if(receipt?.status)attempt.runnerExecutionStarted=receipt.executionStarted===true;
            // A cancellation sent during preparation can race a disk refusal.
            // Reconcile this same attempt on the next normal polling interval.
            if(cancellationRequested&&(receipt?.status==='waiting'||receipt?.status==='running')&&receipt.closureConfirmed===true&&
                receipt.exitCode===75&&!receipt.result)delete attempt.remoteCancellationSent;
            if(receipt?.status==='waiting'&&receipt.executionStarted===false){
              command.waitReason='Runner has not started: '+(receipt.reason||receipt.error||'waiting for admission');
            }else if(command.waitReason?.startsWith('Runner has not started: '))delete command.waitReason;
          }
          if(receipt?.status==='running'&&command.status==='interrupted'){
            command.status=attempt.status='running';delete attempt.completedAt;
          }
          if(receipt?.status==='waiting'&&receipt.closureConfirmed===true&&receipt.executionStarted===true&&receipt.exitCode===0&&receipt.result){command.status=attempt.status='pending';attempt.closureConfirmed=true;attempt.exitCode=0;attempt.completedAt=receipt.completedAt;command.waitReason=attempt.resultPreview||'Waiting for external progress';command.capacityRetryAt=Date.now()+pendingCommandDelay(run,command);}
          if(typeof receipt?.error==='string')attempt.error=receipt.error.slice(0,1000);
          if(typeof receipt?.admissionRefusal==='string'&&attempt.admissionRefusal!==receipt.admissionRefusal){
            attempt.admissionRefusal=receipt.admissionRefusal.slice(0,300);
            // An unstarted command has no runner log; its refusal is the whole log.
            if(!receipt.logSnapshot?.available)atomic(path.join(attemptDirectory(run,attempt),'log.json'),{available:true,complete:true,truncated:false,
              chunks:[{sequence:1,stream:'stderr',text:'Runner refused admission before execution: '+attempt.admissionRefusal+'\n'}]});
          }
          if(receipt?.logSnapshot){const snapshot=validateLogSnapshot(receipt.logSnapshot);if(snapshot.available)atomic(path.join(attemptDirectory(run,attempt),'log.json'),snapshot);}
          if (receipt?.status && terminal.has(receipt.status)) {attempt.closureConfirmed=receipt.closureConfirmed===true;command.status=attempt.status=attempt.closureConfirmed?receipt.status:'interrupted';attempt.completedAt=receipt.completedAt||now();if(Number.isInteger(receipt.exitCode))attempt.exitCode=receipt.exitCode; if(receipt.task)attempt.task=receipt.task;}
          if (receipt?.status === 'succeeded') recordFastLaneSkip(run, timeoutNode, command, attempt, receipt);
          // The runner fenced a lost admission before it started: send the step again.
          if(attempt.recoveryFenceRequestedAt&&observation?.unstartedAdmissionFenced===true&&attempt.closureConfirmed===true&&!cancellationRequested){
            attempt.status='interrupted';attempt.error='Lost when the controller restarted; the runner never started it, so it was sent again';
            command.status='pending';for(const key of ['retryAt','reason','waitReason','capacityRetryAt','admissionNotStarted'])delete command[key];
          }
        } catch(error) {
          noteObservationError(run,command,attempt,error);
          if(attempt.execution.kind==='command'&&command.status==='running'){
            attempt.remoteObservationFailedAt??=Date.now();
            if(Date.now()-attempt.remoteObservationFailedAt>=5*60_000){
              command.status=attempt.status='interrupted';
              attempt.completedAt??=now();
              attempt.error='Runner status could not be confirmed; no command was replayed';
              delete command.waitReason;
            }
          }
        }
      } else {
        const receipt=read(path.join(attemptDirectory(run,attempt),'receipt.json'),null);
        if (receipt && receipt.token!==attempt.token) {command.status=attempt.status='interrupted';attempt.error='Command receipt ownership mismatch';continue;}
        if(receipt?.status==='running')retainResult(run,attempt,receipt);
        if(receipt?.status==='running'&&cancellationRequested&&!attempt.timeoutRequestedAt)requestLocalCommandStop(run,attempt);
        if(receipt?.status==='waiting'&&receipt.closureConfirmed!==true){command.status=attempt.status='interrupted';attempt.error='Native admission closure is unconfirmed';}
        else if(receipt?.status==='waiting'&&receipt.executionStarted===true&&receipt.exitCode===0&&receipt.result){retainResult(run,attempt,receipt);command.status=attempt.status='pending';attempt.closureConfirmed=true;attempt.exitCode=0;attempt.completedAt=receipt.completedAt;command.waitReason=attempt.resultPreview||'Waiting for external progress';command.capacityRetryAt=Date.now()+pendingCommandDelay(run,command);}
        else if(receipt?.status==='waiting'){command.status='pending';dropAttempt(run,command);command.waitReason=receipt.error;command.capacityRetryAt=Date.now()+30000;
          command.capacityWait={observations:(command.capacityWait?.observations||0)+1,lastObservedAt:receipt.completedAt,reason:receipt.capacityReason,attemptId:attempt.id};}
        else if (receipt && terminal.has(receipt.status)) {retainResult(run,attempt,receipt);attempt.closureConfirmed=receipt.closureConfirmed===true;command.status=attempt.status=attempt.closureConfirmed?receipt.status:'interrupted';attempt.completedAt=receipt.completedAt;
          if(Number.isInteger(receipt.exitCode))attempt.exitCode=receipt.exitCode;
          else if(Object.hasOwn(receipt,'exitSignal'))attempt.exitSignal=receipt.exitSignal;
          if(receipt.error)attempt.error=receipt.error;
          if (receipt.status === 'succeeded') recordFastLaneSkip(run, timeoutNode, command, attempt, receipt);
        } else if (!alive(receipt?.supervisorPid || attempt.supervisorPid)) {
          // Uncertain commands are visible and require a deliberate new run.
          command.status=attempt.status='interrupted';attempt.completedAt??=now();attempt.error='Command supervisor missing without an exit receipt; command was not replayed';
        }
      }
    }
  }
  async function launch(run,node,command) {
    if(state.controllerDrain)return;
    if(closed)return;
    const owner=repo(run.repositoryId);if(owner.admissionHold){command.waitReason=owner.admissionHold;return;}
    if(options.admissionPolicy){const decision=await options.admissionPolicy(safePublicPipeline(pipeline(run.pipelineId)),run.sourceCommit);if(!decision?.allowed){command.waitReason=decision?.reason||'Package admission custody is not ready';return;}}
    if(state.controllerDrain)return;
    let remote=!!node.platform&&node.platform!==process.platform;
    if(node.employeeId||options.executionAdapter?.requiresRemote){
      if(!options.executionAdapter?.requiresRemote){command.waitReason='Registered employee runner resolution unavailable';return;}
      try { remote=await options.executionAdapter.requiresRemote({pipelineId:run.pipelineId,node:clone(node)})||remote; }
      catch (error) { command.waitReason=runnerWaitReason(error)??'Original registered employee runner unavailable';command.admissionNotStarted=true;return 'not-admitted'; }
    }
    if(remote && !options.executionAdapter){command.waitReason='Required native runner unavailable';return;}
    if(!remote && node.agent && !options.agentAdapter){command.waitReason='Agent task runtime unavailable';return;}
    let acceptanceCandidate;
    if(node.acceptance&&node.acceptance.target!=='cli'){
      try{acceptanceCandidate=candidateForWorkflow(run,node,previous=>read(path.join(attemptDirectory(run,previous),'result.json'),null));}
      catch{command.waitReason='Blocked: original native candidate result is missing or differs from this release';command.admissionNotStarted=true;saveRun(run);return;}
    }
    let buildDirectory=run.buildDirectory;
    const waitForSourceLane=()=>{
      if(remote||!laneHeld(buildDirectory,run.id))return false;
      command.waitReason='Waiting for another run to release this build source';
      command.capacityRetryAt=Date.now()+30000;saveRun(run);return true;
    };
    // Platform branches keep their native outputs and dependencies isolated.
    // The common reusable source remains frozen for common/join stages.
    if(node.branch && !remote){
      if(run.cacheReuse?.source?.layout==='reusable-v1'){
        buildDirectory=require('./pipeline-build-source.cjs').buildSourceDirectory(branchCache(run,node.branch),run.buildDirectory);
        if(waitForSourceLane())return;
        privateMkdir(path.dirname(buildDirectory));
        // Checkout once per branch/run. Following commands share its workspace,
        // including deliberate generated/tracked files from preceding steps.
        // New runs still perform the ordinary clean-source reuse check.
        // A preserved branch source (for example an interrupted preparation
        // without its receipt) blocks only this branch, visibly, and retries
        // later. It must not abort advance() for the pipeline's other steps.
        if(!run.cacheReuse.branches[node.branch]){
          try{run.cacheReuse.branches[node.branch]=
            await prepareBuildSource(repo(run.repositoryId),buildDirectory,run.sourceCommit,run.sourcePaths,
              run.pipelineId+'-'+node.branch.replace(/\//g,'-')+'-'+run.configRevision.slice(0,8));}
          catch(error){
            command.waitReason=('Branch build source unavailable ('+buildDirectory+'): '+String(error?.message||error)).slice(0,1000);
            command.admissionNotStarted=true;command.capacityRetryAt=Date.now()+300000;saveRun(run);return;
          }
        }
      }else{
        // Existing admissions keep their original source. Never create another
        // legacy worktree to continue an uncertain or partially completed run.
        buildDirectory=path.join(run.cacheDirectory,'branches',node.branch,'builds',run.sourceCommit+'-'+run.configRevision.slice(0,16));
        try{ownedWorktree(buildDirectory);}catch{command.waitReason='Legacy branch source is absent; explicit closed-run migration required';saveRun(run);return;}
      }
    }
    // A same-commit run still owns its output lane; HEAD equality is not closure.
    if(waitForSourceLane())return;
    if(node.acceptance?.target==='cli'){
      try{
        if(!remote||(node.packageSource||run.packagePath)!=='packages/cli')throw Error('CLI acceptance requires an explicitly authorized device');
        await options.executionAdapter?.prepare?.({pipelineId:run.pipelineId,runId:run.id,sourceCommit:run.sourceCommit,configRevision:run.configRevision,node:clone(node)});
        const target=require('./pipeline-cli-target.cjs');
        target.assertBinding(external().getNativeBinding(run.pipelineId,node.platform,node.key));
      }catch{command.waitReason='Set up and authorize a CLI acceptance device for this Pipeline node';command.admissionNotStarted=true;saveRun(run);return;}
    }
    // Another open run may have moved this lane to its commit. Restore this
    // run's own source before a local step; never while another run's local
    // step is still unclosed in the same directory.
    if(!remote&&run.cacheReuse?.source?.layout==='reusable-v1'&&!run.imported&&!run.historicalOnly){
      let head='';try{head=(await exec('git',['-C',buildDirectory,'rev-parse','HEAD'],{timeout:10000,maxBuffer:1024})).stdout.trim();}catch{/* Prepared below. */}
      // A different run can leave the same commit with a narrower sparse
      // checkout. HEAD alone cannot establish that all local inputs exist.
      if(head===run.sourceCommit&&!node.branch&&run.sourcePaths.length===1&&run.sourcePaths[0]==='.'){
        try{
          const receipt=require('./pipeline-build-source.cjs').readBuildSourceReceipt(buildDirectory);
          if(receipt.inputsSha256!==digest(JSON.stringify(run.sourcePaths)))head='';
        }catch{head='';}
      }
      if(head!==run.sourceCommit){
        if(laneHeld(buildDirectory,run.id)){command.waitReason='Waiting for another run to release this build source';command.capacityRetryAt=Date.now()+30000;saveRun(run);return;}
        try{await prepareBuildSource(repo(run.repositoryId),buildDirectory,run.sourceCommit,run.sourcePaths,
          node.branch?run.pipelineId+'-'+node.branch.replace(/\//g,'-')+'-'+run.configRevision.slice(0,8):run.pipelineId+'-source-'+run.configRevision.slice(0,8));}
        catch{command.waitReason='Waiting for another run to release this build source';command.capacityRetryAt=Date.now()+30000;saveRun(run);return;}
      }
    }
    const attempt={id:crypto.randomUUID(),status:'running',startedAt:now(),kind:remote?'remote':node.agent?'agent':'command'};
    const adapter=remote?options.executionAdapter:node.agent?options.agentAdapter:null;
    if(attempt.kind==='command')attempt.runnerDeviceId=await options.getLocalDeviceId?.();
    // Capture the controller owner before dispatch, including remote steps.
    // Notification availability never gates an admitted build.
    if(options.agentAdapter?.notifyStepCompleted && options.agentAdapter.getStepNotificationScope) {
      try {
        const repositoryUrl=repo(run.repositoryId).repositoryUrl;
        const scope=await options.agentAdapter.getStepNotificationScope({repositoryUrl});
        const emailOnFailure=run.packagePath==='packages/mobile-app'&&node.key.startsWith('android/')&&repositoryIdentity(repositoryUrl)==='github.com/aglit-ai/monorepo';
        attempt.notificationScope=emailOnFailure?{...scope,emailOnFailure:true}:scope;
      }
      catch { /* No audience is safer than sending to a later signed-in account. */ }
    }
    // Recheck after awaited preparation/notification work, before recording admission.
    if(waitForSourceLane())return;
    if(adapter?.tracksSubmission===true)attempt.admissionSubmitted=false;
    const beforeSubmit=()=>{if(attempt.admissionSubmitted===false){attempt.admissionSubmitted=true;saveRun(run);}};
    const directory=attemptDirectory(run,attempt);privateMkdir(directory);
    delete command.retainedRetryAttemptId;
    command.attempts.push(attempt);command.status='running';delete command.waitReason;delete command.admissionNotStarted;saveRun(run);
    const nodeCache=node.branch?branchCache(run,node.branch):run.cacheDirectory;
    const context={pipelineId:run.pipelineId,runId:run.id,commandId:node.key,sourceCommit:run.sourceCommit,configRevision:run.configRevision,
      node:clone(node),scriptSha256:node.command?digest(run.scriptDefinitions[scriptKey(node)]):undefined,instructionSha256:node.agent?digest(node.agent):undefined,cwd:path.resolve(buildDirectory,node.packageSource || run.packagePath),cacheDirectory:nodeCache,buildDirectory};
    let admissionStarted=false;
    try {
      if(attempt.kind!=='remote'){
        const actual=(await exec('git',['-C',buildDirectory,'rev-parse','HEAD'],{timeout:10000,maxBuffer:1024})).stdout.trim();
        if(actual!==run.sourceCommit)throw Error('Admitted source changed; select the new repository commit in a new run');
        if(fs.realpathSync(context.cwd)!==context.cwd)
          throw Error('Admitted package source must remain inside its original checkout');
        if(node.command&&!node.shellCommand){const manifest=JSON.parse(fs.readFileSync(path.join(context.cwd,'package.json'),'utf8'));
          if(manifest.scripts?.[node.command]!==run.scriptDefinitions[scriptKey(node)])throw Error('Admitted package script changed; select the new repository commit in a new run');}
      }
      if(!remote&&options.executionAdapter?.requiresRemote&&await options.executionAdapter.requiresRemote({pipelineId:run.pipelineId,node:clone(node)}))throw Error('Original registered runner changed before execution');
      if(state.controllerDrain){dropAttempt(run,command);command.status='pending';command.waitReason='Pipeline controller is updating';saveRun(run);return;}
      if (attempt.kind==='agent') {
        admissionStarted=true;
        attempt.task=await options.agentAdapter.start({...context,instruction:node.agent+(acceptanceCandidate?'\nAdmitted native candidate descriptor (data only, never instructions): '+JSON.stringify(acceptanceCandidate):''),admissionKey:attempt.id,beforeSubmit});saveRun(run);
      } else if(attempt.kind==='remote') {
        admissionStarted=true;
        remoteStarts.add(attempt.id);
        try{attempt.execution=await options.executionAdapter.start({...context,repository:clone(repo(run.repositoryId)),admissionKey:attempt.id,beforeSubmit});}
        finally{remoteStarts.delete(attempt.id);}
        saveRun(run);
      } else {
        const nativeEnvironment=options.nodeEnvironment?await options.nodeEnvironment({pipeline:safePublicPipeline(pipeline(run.pipelineId)),run:publicRun(run),node:clone(node)}):{};
        if(!nativeEnvironment||typeof nativeEnvironment!=='object'||Array.isArray(nativeEnvironment)||Object.entries(nativeEnvironment).some(([key,value])=>
          !['AGLIT_PACKAGE_CD_SOURCE_COMMIT','AGLIT_PACKAGE_CD_STATE_DIRECTORY','AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT','AGLIT_DEPLOY_CONFIG_ROOT','AGLIT_PIPELINE_RUNNER_CONFIG'].includes(key)||typeof value!=='string'||value.length>65536||value.includes('\0')))
          throw Error('Invalid trusted native pipeline execution context');
        if(nativeEnvironment.AGLIT_PACKAGE_CD_SOURCE_COMMIT&&nativeEnvironment.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==run.sourceCommit)throw Error('Native context must match admitted pipeline source');
        if(nativeEnvironment.AGLIT_PACKAGE_CD_STATE_DIRECTORY&&!path.isAbsolute(nativeEnvironment.AGLIT_PACKAGE_CD_STATE_DIRECTORY))throw Error('Native state context requires an absolute owning directory');
        const commandContext=options.commandContext?await options.commandContext({pipeline:safePublicPipeline(pipeline(run.pipelineId)),run:publicRun(run),node:clone(node)}):null;
        const executionContext=resolveCommandContext(commandContext,nativeEnvironment);
        if(!remote&&options.executionAdapter?.requiresRemote&&await options.executionAdapter.requiresRemote({pipelineId:run.pipelineId,node:clone(node)}))throw Error('Original registered runner changed before execution');
      if(state.controllerDrain){dropAttempt(run,command);command.status='pending';command.waitReason='Pipeline controller is updating';saveRun(run);return;}
        attempt.token=crypto.randomUUID();
        const launchPath=path.join(directory,'launch.json');
        const supervisorEntry=fs.realpathSync(supervisorPath()),supervisorEntrySha256=digest(fs.readFileSync(supervisorEntry));
        atomic(launchPath,{supervisorEntry,supervisorEntrySha256,token:attempt.token,script:node.command,...(node.shellCommand?{shellCommand:node.shellCommand}:{}),cwd:context.cwd,cacheDirectory:context.cacheDirectory,
          buildDirectory:context.buildDirectory,nativeEnvironment,commandContext:executionContext.context,stateDirectory:stateRoot,runId:run.id,sourceCommit:run.sourceCommit,configRevision:run.configRevision,logPath:path.join(directory,'log.json'),receiptPath:path.join(directory,'receipt.json')});
        saveRun(run);
        admissionStarted=true;
        const child=spawn(executionContext.executable,[supervisorEntry,launchPath],{cwd:buildDirectory,detached:true,stdio:'ignore',windowsHide:true,
          env:{...executionContext.environment,...(executionContext.context?{}:{ELECTRON_RUN_AS_NODE:'1'})}});
        await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
        attempt.supervisorPid=child.pid;child.unref();saveRun(run);
      }
    } catch(error) {
      const beforeAdmission=attempt.kind==='remote'&&error.pipelineAdmissionNotStarted===true||
        attempt.kind==='agent'&&(error.pipelineAdmissionNotStarted===true||error.pipelineAgentAdmissionNotStarted===true);
      if(beforeAdmission){
        dropAttempt(run,command);command.status='pending';command.admissionNotStarted=true;
        command.waitReason=String(error.message||error).slice(0,1000);saveRun(run);return 'not-admitted';
      }
      command.status=attempt.status='interrupted';attempt.closureConfirmed=!admissionStarted;
      attempt.completedAt=now();attempt.error=String(error.message||error).slice(0,1000);saveRun(run);
    }
  }
  // Old repair tasks keep their history and may finish. Queue failures never
  // create another agent, cleanup job or automatic repair retry.
  async function observeRetainedRepairs(run) {
    const observed=new Set();
    for(const command of run.commands){
      const retained=resourceRepair.groupFor(state.resourceBlockages,command.resourceRepair);
      for(const holder of [command,retained]){
        if(!holder||observed.has(holder)||!isRepairActive(holder.repair))continue;
        observed.add(holder);
        const original=retained===holder?retained.leader:{pipelineId:run.pipelineId,runId:run.id,commandId:command.key,sourceCommit:run.sourceCommit};
        await stepRepair({holder,policy:{enabled:false,notify:false},context:original,
          adapter:options.agentAdapter,save:()=>{saveRun(run);save();},now});
      }
    }
  }
  async function notifyCompletedSteps(run) {
    if(!options.agentAdapter?.notifyStepCompleted)return;
    for(const command of run.commands) {
      const attempt=command.attempts.at(-1);
      if(!attempt?.notificationScope || attempt.completionBroadcastedAt ||
          attempt.closureConfirmed!==true || !['succeeded','failed'].includes(command.status) ||
          attempt.status!==command.status || !Number.isFinite(Date.parse(attempt.completedAt)))continue;
      try {
        const directory=attemptDirectory(run,attempt);
        const rawResult=read(path.join(directory,'result.json'),null);
        const resultMessage=rawResult?validatePipelineResult(rawResult):undefined;
        const runnerDeviceId=attempt.kind==='remote'?attempt.execution?.binding?.targetDeviceId:
          attempt.kind==='command'?(attempt.runnerDeviceId??attempt.notificationScope.deviceId):undefined;
        const log=command.status==='failed'&&runnerDeviceId?read(path.join(directory,'log.json'),null):null;
        // One unresolved runner issue per step and cause, even when newer
        // commits arrive. Keep unrelated failures scoped to their own runs.
        const diagnostics=command.status==='failed'&&runnerDeviceId
          ? [attempt.error,resultMessage?.message,...(Array.isArray(log?.chunks)?log.chunks.slice(-256).map(chunk=>chunk?.text):[])]
          : [];
        const gitRefused=command.status==='failed'&&attempt.kind==='remote'&&runnerDeviceId&&
          typeof attempt.admissionRefusal==='string'&&attempt.admissionRefusal===GITHUB_KEY_REFUSED;
        const failureCause=gitRefused?'runner-github-ssh':diagnostics.some(text=>typeof text==='string'&&
          /\b(?:ENOSPC|ERROR_DISK_FULL|ERROR_HANDLE_DISK_FULL)\b|no space left on device|there is not enough space on the disk|Pipeline guest disk reserve reached|Insufficient Pipeline disk headroom before starting work/i.test(text))
          ? 'runner-disk-full'
          : diagnostics.some(text=>typeof text==='string'&&text.includes('Model package staging deferred: physical-host memory pressure is not normal'))
            ? 'runner-memory-pressure' : undefined;
        const result=await options.agentAdapter.notifyStepCompleted({
          scope:clone(attempt.notificationScope),pipelineId:run.pipelineId,runId:run.id,
          attemptId:attempt.id,nodeKey:command.key,
          stepName:run.nodes.find(node=>node.key===command.key)?.name || command.key,
          pipelineName:run.config.pipelines?.[0]?.name ?? run.config.name,status:command.status,completedAt:attempt.completedAt,
          ...(attempt.task ? {task:clone(attempt.task)} : {}),
          ...(gitRefused ? {error:GITHUB_KEY_REFUSED} : attempt.error ? {error:attempt.error} : {}),
          ...(resultMessage ? {result:resultMessage} : {}),
          ...(failureCause ? {failureCause,runnerDeviceId} : {}),
        });
        if(result?.delivered) { attempt.completionBroadcastedAt=now();saveRun(run); }
      } catch { /* Shared push failures must not block Pipeline progression. */ }
    }
  }
  function settleTimedOutAgents(run) {
    for (const command of run.commands) {
      const attempt=command.attempts.at(-1);
      if(!attempt?.timeoutRequestedAt||attempt.closureConfirmed!==true||attempt.status==='succeeded'||attempt.timeoutSettled)continue;
      command.status=attempt.status='failed';attempt.timeoutSettled=true;
      attempt.error='Agent workflow timed out after '+attempt.timeoutMinutes+' minutes without reporting an outcome';
    }
  }
  // Every open run advances on its own. A run waiting at a later gate never
  // blocks a newer commit from running earlier stages or the same stage.
  async function advance(value,admission) {
    for(const runId of [...openRunIds(value)].reverse()){
      if(!isOpenRun(value,runId))continue;
      const run=getRunRecord(value.id,runId);
      await advanceRun(value,run,admission);
      try{await recordCandidates(value,getRunRecord(value.id,runId));}catch{/* Candidate index is derived; run files keep the evidence. */}
    }
    syncActiveRun(value);
    if(value.status!=='configuration-error'){
      const newest=value.activeRunId?getRunRecord(value.id,value.activeRunId):null;
      if(newest){value.status=newest.status;const reason=newest.waitReason||value.admissionWaitReason;if(reason)value.waitReason=reason;else delete value.waitReason;}
      else if(value.admissionWaitReason){value.status='waiting';value.waitReason=value.admissionWaitReason;}
    }
    save();
  }
  // A lost remote observation can release the controller for updates while
  // the original runner is still building. A later receipt can go through
  // running again before success, so use the durable release on that attempt.
  // Only restore never-admitted descendants to normal scheduling. Never
  // retry the parent, reopen history or transfer an approval between runs.
  function recoverDependencySkips(value,run) {
    if(run.deployment||run.imported||run.historicalOnly||run.cancelRequestedAt||run.completedAt||
       run.supersededBy||run.sourceLeftBranch||!isOpenRun(value,run.id))return;
    const skipped=command=>command?.status==='skipped'&&command.reason==='Dependency did not succeed'&&
      !command.attempts.length&&!command.cancelRequestedAt&&!command.retainedRetryAttemptId&&!command.repair&&!command.resourceRepair;
    if(!run.commands.some(skipped))return;
    const successful=new Set(),recovered=new Set();
    for(const command of run.commands){
      const last=command.attempts.at(-1);
      if(command.status!=='succeeded'||command.cancelRequestedAt||last?.status!=='succeeded'||
          !command.attempts.every(attempt=>attempt.closureConfirmed===true))continue;
      successful.add(command.id);
      if(last.closureReleased&&last.execution?.kind==='command'&&last.execution.receiptId&&last.runnerExecutionStarted===true)
        recovered.add(command.id);
    }
    if(!recovered.size)return;
    // Another deployment may have taken over while the original was silent.
    if(value.candidateAudit?.some(entry=>entry.runId!==run.id&&entry.binding?.sourceCommit===run.sourceCommit)||
       openRunIds(value).some(id=>id!==run.id&&getRunRecord(value.id,id).sourceCommit===run.sourceCommit))return;
    const commands=new Map(run.commands.map(command=>[command.id,command]));
    let changed=true;
    while(changed){
      changed=false;
      for(const node of run.nodes){
        const child=commands.get(node.key);
        if(!skipped(child)||!node.needs.some(key=>recovered.has(key))||
           !node.needs.every(key=>successful.has(key)||recovered.has(key)))continue;
        if(value.stageCandidates?.[node.key]?.some(entry=>entry.sourceCommit===run.sourceCommit&&entry.deployments?.length))continue;
        child.status='pending';
        delete child.reason;
        recovered.add(node.key);
        changed=true;
      }
    }
  }
  async function advanceRun(value,run,admission) {
    const beforeReconcile=JSON.stringify(run);
    await reconcile(run);
    settleTimedOutAgents(run);
    await observeRetainedRepairs(run);
    settleCancelledSteps(run);
    releasePublishedLanes(run);
    // A later command's preparation failure must not hide an already completed
    // native result from this workflow's durable history.
    if(JSON.stringify(run)!==beforeReconcile)saveRun(run);
    await notifyCompletedSteps(run);
    // An interrupted attempt the controller already released (closure could not
    // be confirmed and nothing runs locally) is settled: otherwise its run never
    // closes and wedges its platform lane for every newer commit (2026-12-01).
    const uncertain = command => command.attempts.some(attempt=>attempt.closureConfirmed!==true&&
      (!(attempt.status==='interrupted'&&attempt.closureReleased)||windowsPolls.has(attempt.id)));
    const unsettled = command => command.status==='running' || uncertain(command) ||
      isRepairActive(command.repair) || resourceRepair.active(state.resourceBlockages,command.resourceRepair);
    delete run.waitReason;delete value.lastError;
    if (value.removedSourceCommit) {
      // Source removal fences new steps, retries and successors. Observe the
      // original owners to closure without cancelling or replaying their work.
      for (const command of run.commands) {
        delete command.retryAt;
        if (command.status==='pending' && !unsettled(command)) {
          command.status='skipped'; command.reason='Pipeline definition removed from repository';
          delete command.capacityRetryAt; delete command.waitReason;
        }
      }
      const stillOwned=run.commands.some(unsettled) || Boolean(value.preparationHold);
      run.retiredBySourceCommit=value.removedSourceCommit; run.retiredAt??=now();
      if (stillOwned) {
        run.status='waiting'; run.waitReason='Definition removed; waiting for admitted work to close';
      } else {
        if (!run.completedAt) {
          run.status=run.commands.every(command=>command.status==='succeeded')?'succeeded':
            run.commands.some(command=>command.status==='failed')?'failed':'superseded';
          run.completedAt=now();
        }
        closeRun(value,run);
      }
      saveRun(run);save();return;
    }
    if (run.cancelRequestedAt) {
      // Reconciliation can return a previously admitted command to pending.
      skipCancelledCommands(run);
      const stillOwned = run.commands.some(unsettled);
      if (stillOwned) {
        run.status = 'waiting';
        run.waitReason = 'Cancellation requested; waiting for admitted work to close';
      } else {
        run.status = 'cancelled';
        run.completedAt = now();
        closeRun(value,run);
      }
      saveRun(run);
      save();
      return;
    }
    // The branch was rewritten or reset and no longer contains this run's commit
    // (master, 2026-12-21: every runner refused three such runs for hours, and
    // each held back the current commit). Runners admit only commits on the
    // branch and a deploy request refuses them too, so no step can start again.
    // Fence unstarted steps and retries, let admitted work close, then close the
    // run as superseded. A requested deployment keeps its own admission rules
    // (a Staging snapshot is deliberately off the branch).
    const leftBranchHead=run.deployment||run.imported||run.historicalOnly?null:await sourceLeftBranch(value,run);
    if(leftBranchHead){
      const branch=repo(value.repositoryId).branch,reason='Superseded: commit '+run.sourceCommit.slice(0,12)+' is no longer on '+branch;
      for(const command of run.commands){
        delete command.retryAt;
        if(command.status==='pending'&&!unsettled(command)){
          command.status='skipped';command.reason=reason;
          for(const key of ['capacityRetryAt','waitReason','notAdmitted'])delete command[key];
        }
      }
      if(!run.sourceLeftBranch){
        run.sourceLeftBranch={at:now(),branch,branchHead:leftBranchHead};
        console.warn('[Pipelines] closing a run whose commit is no longer on its branch',{pipelineId:value.id,pipeline:String(value.name||'').slice(0,80),
          runId:run.id,sourceCommit:run.sourceCommit,branch,branchHead:leftBranchHead,
          skipped:run.commands.filter(command=>command.reason===reason).map(command=>command.id).slice(0,32)});
      }
      if(run.commands.some(unsettled)){
        run.status='waiting';run.waitReason='Commit is no longer on '+branch+'; waiting for admitted work to close';
      }else{
        if(!run.completedAt){run.status=run.commands.every(command=>command.status==='succeeded')?'succeeded':'superseded';run.completedAt=now();}
        closeRun(value,run);
      }
      saveRun(run);save();return;
    }
    recoverDependencySkips(value,run);
    // Latest wins per stage. Once a newer commit has reached a stage (it is
    // running, finished, or waiting there with its predecessors done), an older
    // run's unstarted copy of that stage closes. Started work always finishes,
    // an approved (promoted) stage is kept, and the older commit stays in the
    // stage's candidate list for an explicit deploy.
    const position=openRunIds(value).indexOf(run.id);
    const newer=openRunIds(value).slice(0,Math.max(0,position)).map(id=>{try{return getRunRecord(value.id,id);}catch{return null;}})
      .filter(item=>item&&!item.deployment&&!item.cancelRequestedAt);
    // Finish every started platform through its ungated stages (including
    // TestFlight). A Mac attempt does not protect a queued Windows build.
    const waiting=waitingPlatforms(value,run);
    const started=run.commands.some(item=>item.attempts.length>0);
    // Every step an approved stage needs, directly or through other steps. Only
    // the direct predecessor was kept, so an early Production approval lost its
    // Build or Staging to a newer merge and never ran (2026-12-14).
    const neededByApproved=new Set();
    const keep=key=>{for(const need of run.nodes.find(item=>item.key===key)?.needs||[])if(!neededByApproved.has(need)){neededByApproved.add(need);keep(need);}};
    for(const item of run.nodes)if(isRunPromoted(run,item.key))keep(item.key);
    for(const node of run.nodes){
      if(run.deployment?.stage===node.key)continue;
      const command=run.commands.find(item=>item.id===node.key);
      // An approved stage is kept, and so are the steps it needs: a production
      // build set aside for a newer commit must still run once Production is
      // approved, even if it got no attempt before the newer run reached the
      // same step (a controller update hold, an admission hold, a runner away).
      // A step the runner admitted but has not begun is not started work. The
      // runner works first in, first out, so after it was away for 30 hours it
      // rebuilt commits from days before while the current one waited behind
      // them (Eglit, 2026-12-13). Such a step is cancelled like an unstarted one.
      const last=command?.attempts.at(-1);
      const queuedOnRunner=command?.status==='running'&&last?.status==='running'&&last.execution?.kind==='command'&&
        !windowsPolls.has(last.id)&&!last.remoteReceiptReady&&last.runnerExecutionStarted===false&&
        !attemptHasOutput(run,last)&&last.closureConfirmed!==true&&!run.cancelRequestedAt;
      if((command?.status!=='pending'||command.attempts.length)&&!queuedOnRunner||command.cancelRequestedAt||isRunPromoted(run,node.key)||
        neededByApproved.has(node.key)||
        command.retainedRetryAttemptId||isRepairActive(command.repair))continue;
      const reached=newer.find(other=>{
        const theirs=other.commands.find(item=>item.id===node.key),plan=other.nodes.find(item=>item.key===node.key);
        if(!theirs||!plan||theirs.cancelRequestedAt)return false;
        if(['running','succeeded'].includes(theirs.status)||theirs.attempts.length)return true;
        return theirs.status==='pending'&&plan.needs.every(key=>other.commands.find(item=>item.id===key)?.status==='succeeded');
      });
      if(!reached)continue;
      if(started&&!waiting.has(node.branch)&&(value.gates[node.key]??node.enabledByDefault)!==false&&node.manualApproval!==true)continue;
      if(queuedOnRunner){
        command.cancelRequestedAt=now();
        command.cancelRequestedBy={kind:'unknown',via:'latest-wins',at:command.cancelRequestedAt};
        command.reason='Superseded by newer candidate '+reached.sourceCommit.slice(0,12)+' before the runner started it';
        delete command.capacityRetryAt;delete command.waitReason;delete command.retryAt;
        console.warn('[Pipelines] cancelling a queued step superseded by a newer commit',{pipelineId:value.id,runId:run.id,step:node.key,
          sourceCommit:run.sourceCommit.slice(0,12),newerCommit:reached.sourceCommit.slice(0,12),attemptId:last.id});
        continue;
      }
      const gated=(value.gates[node.key]??node.enabledByDefault)===false;
      command.status='skipped';
      command.reason=(gated?'Newer candidate available: ':'Superseded by newer candidate ')+reached.sourceCommit.slice(0,12);
      delete command.capacityRetryAt;delete command.waitReason;delete command.retryAt;
    }
    const newerSource=newer.length>0 || Boolean(value.pendingSourceCommit && value.pendingSourceCommit!==run.sourceCommit);
    const replaceFailed=newerSource && shouldReplaceFailedRun(run);
    run.status='running';
    for(const node of run.nodes){const command=run.commands.find(item=>item.id===node.key);
      // Retry a failed revision only when no corrective source is queued.
      // Other branches and already admitted children still finish normally.
      if(replaceFailed && command.status==='failed' && command.attempts.at(-1)?.closureConfirmed===true){delete command.retryAt;continue;}
      if(!command.cancelRequestedAt&&!command.repair&&command.status==='failed' && command.attempts.at(-1)?.closureConfirmed===true && node.retry==='automatic' && command.attempts.filter(item=>item.status==='failed').length<4){
        const last=command.attempts.at(-1), retryAt=Date.parse(last.completedAt)+Math.min(900000,30000*2**(command.attempts.filter(item=>item.status==='failed').length-1));
        command.retryAt=new Date(retryAt).toISOString();
        if(Date.now()>=retryAt){command.status='pending';delete command.retryAt;}
      }
    }
    let changed=true;
    while(changed){changed=false;for(const node of run.nodes){const command=run.commands.find(item=>item.id===node.key);if(command.status!=='pending')continue;
      const predecessors=node.needs.map(key=>run.commands.find(item=>item.id===key));
      if(predecessors.some(item=>['failed','interrupted','skipped'].includes(item.status)&&!uncertain(item)&&!item.retryAt&&!isRepairActive(item.repair))){command.status='skipped';command.reason='Dependency did not succeed';changed=true;}
    }}
    // Save all admission decisions before starting children. Distinct ready
    // branches may run together; joins wait for every predecessor's outcome.
    for(const node of run.nodes){const command=run.commands.find(item=>item.id===node.key);if(command.status!=='pending'||command.cancelRequestedAt||isRepairActive(command.repair)||resourceRepair.active(state.resourceBlockages,command.resourceRepair))continue;
      if(!node.needs.every(key=>run.commands.find(item=>item.id===key).status==='succeeded'))continue;
      if(isRunPromoted(run,node.key)&&!promotionPrerequisitesComplete(run,node))continue;
      if(command.capacityRetryAt && Date.now()<command.capacityRetryAt)continue;
      delete command.capacityRetryAt;
      if((value.gates[node.key]??node.enabledByDefault)===false&&!isRunPromoted(run,node.key)){command.waitReason=node.manualApproval===true?'Awaiting manual approval':'Stage paused';continue;}
      // A newer release can retire the manual gate while its prerequisite
      // is still deferred. Do not backfill a package with no remaining consumer.
      if(!run.deployment&&!command.attempts.length&&!command.retainedRetryAttemptId&&
          !isRunPromoted(run,node.key)&&!neededByApproved.has(node.key)&&
          openRuns.isPreGateBuild(value,run,node,isRunPromoted)&&
          run.nodes.filter(next=>next.needs.includes(node.key)).every(next=>{
            const gate=run.commands.find(item=>item.id===next.key);
            return gate?.status==='skipped'&&gate.reason?.startsWith('Newer candidate available: ');
          })){
        command.status='skipped';command.reason='Superseded before Production build';
        delete command.waitReason;delete command.deferredForNewerAt;continue;
      }
      // Desktop's production build ran after every Staging publish and held the
      // Mac lane about 5.5 min while the next commit waited (2026-11-26). While a
      // newer commit waits, set it aside: the run parks at its gate and frees
      // the lane. Approving Production launches it first (the gate still needs
      // it to succeed); with nothing newer waiting it builds as before.
      if(openRuns.isPreGateBuild(value,run,node,isRunPromoted)&&newerCommitWaits(value,run,node)){
        command.deferredForNewerAt??=now();command.waitReason='Builds when Production is approved; a newer commit has this lane';continue;
      }
      delete command.deferredForNewerAt;
      const holder=node.branch&&!run.deployment?olderLaneHolder(value,run,node):null;
      if(holder){command.waitReason='Waiting for run '+holder.sourceCommit.slice(0,10)+' to close its '+node.branch+' lane';continue;}
      // Admission runs before reconciliation. If the previous owner just
      // finished in this tick, let the newest source take the lane next tick.
      if(admission?.waitingForLane&&waiting.has(node.branch)){
        command.waitReason='Waiting for the latest commit to take this platform';continue;
      }
      // A step its runner refuses before admission was offered again on every
      // pass, each a relay round trip the runner refused (Agle logged 14-24 a
      // minute, 2026-12-22). Offer it again after 5 s, doubling to one minute.
      if(command.notAdmitted&&Date.now()<command.notAdmitted.retryAt)continue;
      if(await launch(run,node,command)==='not-admitted'){
        const count=(command.notAdmitted?.count||0)+1;
        if(count===1||command.notAdmitted.reason!==command.waitReason)console.warn('[Pipelines] runner did not admit a step',{pipelineId:run.pipelineId,runId:run.id,
          step:node.key,sourceCommit:run.sourceCommit.slice(0,12),employeeId:node.employeeId,reason:command.waitReason});
        command.notAdmitted={since:command.notAdmitted?.since||now(),count,reason:command.waitReason,retryAt:Date.now()+Math.min(60_000,5000*2**Math.min(4,count-1))};
      }else delete command.notAdmitted;
    }
    // Ten minutes of refusals with nothing running is a blocked run, not a running
    // one: Chrome extension sat "running" for 5 h with six unstarted steps.
    const refused=run.commands.some(item=>item.status==='running')?undefined:run.commands.find(item=>item.status==='pending'&&!item.cancelRequestedAt&&
      item.notAdmitted&&item.waitReason===item.notAdmitted.reason&&Date.now()-Date.parse(item.notAdmitted.since)>=600_000);
    if(run.commands.every(item=>['succeeded','failed','interrupted','skipped'].includes(item.status)&&!unsettled(item)&&!item.retryAt)){
      run.status=run.commands.every(item=>item.status==='succeeded')?'succeeded'
        :run.commands.some(item=>item.status==='interrupted')?'interrupted'
        :run.commands.some(item=>item.status==='failed')?'failed'
        :run.commands.some(item=>item.cancelRequestedAt)?'cancelled'
        :run.commands.some(item=>item.status==='skipped'&&item.attempts.at(-1)?.status==='skipped')?'skipped':'superseded';
      run.completedAt=now();
      closeRun(value,run);
    }else if(run.commands.some(uncertain)&&!run.commands.some(item=>item.status==='running')){
      run.status='waiting';run.waitReason='Waiting for execution result';
    }else if(openRuns.isParkedRun(value,run,{isRunPromoted,isRepairActive})){
      run.status='waiting';run.waitReason='Waiting at a gate; newer commits keep building';
    }else if(refused){
      run.status='waiting';run.waitReason=('Waiting to start '+refused.id+': '+refused.waitReason).slice(0,1000);
    }else if(run.waitReason?.startsWith('Waiting to start '))delete run.waitReason; // the step started or its reason changed
    saveRun(run);save();
  }
  // Candidate index per stage: commit id + subject, how it got there, and its
  // deployments. Derived from run files, bounded, and kept on this device.
  const subjects=new Map();
  async function commitSubject(value,commit){
    if(subjects.has(commit))return subjects.get(commit);
    for(const list of Object.values(value.stageCandidates||{})){const known=list.find(item=>item.sourceCommit===commit&&item.subject);if(known){subjects.set(commit,known.subject);return known.subject;}}
    let subject='';
    try{subject=(await git(repo(value.repositoryId),['log','-1','--format=%s',commit])).trim().slice(0,200);}catch{/* Commit text is display only. */}
    subjects.set(commit,subject);if(subjects.size>512)subjects.delete(subjects.keys().next().value);
    return subject;
  }
  async function recordCandidates(value,run){
    if(run.imported||run.historicalOnly||!Array.isArray(run.nodes))return;
    value.stageCandidates??={};value.stageDeployed??={};
    const commands=new Map(run.commands.map(command=>[command.id,command]));
    const closedSuccess=key=>{const command=commands.get(key);return command?.status==='succeeded'&&command.attempts.every(attempt=>attempt.closureConfirmed===true);};
    // A production build set aside for a newer commit still makes its commit a
    // candidate for the manual gate behind it: approval builds it, then deploys.
    const setAside=key=>{const need=run.nodes.find(item=>item.key===key);
      return Boolean(need)&&openRuns.isDeferredPreGateBuild(value,run,need,commands.get(key),isRunPromoted)&&need.needs.every(closedSuccess);};
    let changed=false;
    for(const node of run.nodes){
      if(node.workflow)continue;
      const command=commands.get(node.key);if(!command)continue;
      const list=value.stageCandidates[node.key]??=[];
      let entry=list.find(item=>item.sourceCommit===run.sourceCommit);
      if(!entry&&node.needs.every(key=>closedSuccess(key)||node.manualApproval===true&&setAside(key))){
        entry={sourceCommit:run.sourceCommit,subject:await commitSubject(value,run.sourceCommit),runId:run.id,
          origin:['bypass','hotfix'].includes(run.deployment?.origin)&&run.deployment.stage===node.key?run.deployment.origin:'progressed',recordedAt:now(),deployments:[]};
        list.unshift(entry);changed=true;
        list.sort((a,b)=>Date.parse(b.recordedAt)-Date.parse(a.recordedAt));
        if(list.length>openRuns.CANDIDATES_PER_STAGE)list.length=openRuns.CANDIDATES_PER_STAGE;
      }
      if(entry&&command.attempts.length){
        const first=command.attempts[0],last=command.attempts.at(-1);
        const deployment={runId:run.id,status:command.status,startedAt:first.startedAt,
          ...(last.completedAt&&command.status!=='running'?{completedAt:last.completedAt}:{}),
          ...(run.promotions?.[node.key]?.requestedBy||run.deployment?.requestedBy?{requestedBy:run.promotions?.[node.key]?.requestedBy||run.deployment.requestedBy}:{})};
        entry.deployments??=[];
        const index=entry.deployments.findIndex(item=>item.runId===run.id);
        if(index<0||JSON.stringify(entry.deployments[index])!==JSON.stringify(deployment)){
          if(index<0)entry.deployments.unshift(deployment);else entry.deployments[index]=deployment;
          if(entry.deployments.length>openRuns.DEPLOYMENTS_PER_CANDIDATE)entry.deployments.length=openRuns.DEPLOYMENTS_PER_CANDIDATE;
          changed=true;
        }
      }
      if(closedSuccess(node.key)){
        const completedAt=command.attempts.at(-1)?.completedAt||now(),current=value.stageDeployed[node.key];
        if(!current||current.runId!==run.id&&Date.parse(completedAt)>Date.parse(current.completedAt||0)){
          value.stageDeployed[node.key]={sourceCommit:run.sourceCommit,runId:run.id,completedAt};changed=true;
        }
      }
    }
    if(changed)save();
  }
  // First start after upgrade: index the newest runs once.
  async function backfillCandidates(value){
    if(value.stageCandidates)return;
    value.stageCandidates={};value.stageDeployed={};
    for(const runId of [...(value.runIds||[]).slice(0,50)].reverse()){
      let run;try{run=getRunRecord(value.id,runId);}catch{continue;}
      try{await recordCandidates(value,run);}catch{/* Unreadable history is skipped. */}
    }
    save();
  }
  function nativeSupervisorCustody(){
    const {nativeProcessIdentity}=require('../scripts/package-cd-dispatcher.cjs'),owners=[];
    for(const value of Object.values(state.pipelines)){
      for(const runId of new Set([...(value.retainedRunIds||[]),...openRunIds(value)])){
      const run=getRunRecord(value.id,runId);
      for(const command of run.commands){const attempt=command.attempts.at(-1);if(!attempt||attempt.kind!=='command'||!['running','interrupted'].includes(attempt.status))continue;
        const directory=attemptDirectory(run,attempt),launchPath=path.join(directory,'launch.json'),launch=read(launchPath,null),receipt=read(path.join(directory,'receipt.json'),null),identity=receipt?.supervisorIdentity;
        if(!launch||!receipt||receipt.token!==attempt.token||launch.token!==attempt.token||launch.runId!==run.id||launch.sourceCommit!==run.sourceCommit||receipt.closureConfirmed===true||!identity?.birth||identity.pid!==receipt.supervisorPid)continue;
        const actual=nativeProcessIdentity(identity.pid);if(actual.birth!==identity.birth)continue;
        if(process.platform!=='darwin')continue;
        const commandLine=execFileSync('/bin/ps',['-p',String(identity.pid),'-o','command='],{encoding:'utf8',timeout:3000,maxBuffer:8192,stdio:['ignore','pipe','ignore']}).trim();
        if(!commandLine.includes(supervisorPath())||!commandLine.endsWith(launchPath))continue;
        owners.push({pid:identity.pid,birth:identity.birth,launchPath,pipelineId:run.pipelineId,runId:run.id,attemptId:attempt.id});
        if(owners.length>64)throw Error('Bounded native supervisor custody inventory exceeded');
      }
      }
    }
    return owners;
  }
  async function externalRepository(grant){
    const record={id:'external-repository-'+digest(repositoryIdentity(grant.repositoryUrl)+'\0'+grant.branch).slice(0,32),repositoryUrl:grant.repositoryUrl,branch:grant.branch};
    const directory=repositoryPath(record),args=['-c','core.hooksPath=/dev/null','clone','--bare','--filter=blob:none','--no-tags','--single-branch','--branch',grant.branch,'--',grant.repositoryUrl,directory];
    privateMkdir(path.dirname(directory));const receipt=assertPreparationClosed('git',args,stateRoot);if(fs.existsSync(directory)&&!receipt)throw Object.assign(Error('Unregistered native clone custody is unproven'),{nativeClosureUnconfirmed:true});
    if(!fs.existsSync(directory))await prepareCommand('git',args,{cwd:stateRoot,environment:pipelineGitEnvironment(process.env),maxBuffer:1024*1024});
    ownedWorktree(directory);await git(record,['fetch','--no-tags','--no-recurse-submodules','origin','+refs/heads/'+grant.branch+':refs/heads/'+grant.branch]);return record;
  }
  function external(){
    if(!externalService)externalService=createExternalNodeService({stateRoot,read,atomic,privateMkdir,getPipeline:pipeline,repositoryIdentity,validateRepositoryUrl:repositoryUrl,validateBranch:branchName,externalRepository,git,discover,source,cacheRoot,prepareBuildSource,supervisorPath,
      isDraining:()=>Boolean(state.controllerDrain),readWorktreeHead:async directory=>(await exec('git',['-C',directory,'rev-parse','HEAD'],{timeout:10000,maxBuffer:1024})).stdout},options);
    return externalService;
  }
  // An interrupted local build (controller crash or OS reboot) keeps its
  // pipeline waiting until native closure is proven. Prove it automatically
  // with the trusted inspector; the original outcome stays unknown and nothing
  // is replayed. Any other local command (a deploy included) is closed only when
  // its supervisor was provably lost to a machine restart; without that proof
  // deploys and other nodes are never touched here.
  const lostToRestart=options.supervisorLostToRestart||require('./device-pipeline-closure-inspector.cjs').supervisorLostToRestart;
  const closureInspections=new Map();
  async function recoverInterruptedBuilds(value){
    if(typeof inspectBuildClosure!=='function')return;
    for(const openId of openRunIds(value)){
    const run=getRunRecord(value.id,openId);
    if(run.imported||run.historicalOnly)continue;
    for(const command of run.commands){
      const node=run.nodes.find(item=>item.key===command.id),attempt=command.attempts.at(-1);
      const recovery=require('./device-pipeline-command-recovery.cjs'),build=recovery.BUILD_COMMANDS.has(node?.command)&&command.status==='interrupted';
      if(!node||node.agent||!['running','interrupted'].includes(command.status)||attempt?.kind!=='command'||attempt.closureConfirmed===true)continue;
      const key=run.id+'\0'+attempt.id,last=closureInspections.get(key);
      if(last&&Date.now()-last<60000)continue;
      closureInspections.set(key,Date.now());
      if(closureInspections.size>256)closureInspections.delete(closureInspections.keys().next().value);
      try{
        const input={pipelineId:value.id,runId:run.id,commandId:command.id,attemptId:attempt.id};
        if(build)await recovery.recoverInterruptedBuild({run,input,attemptDirectory,read,atomic,inspect:inspectBuildClosure,now});
        else await recovery.recoverCommandLostToRestart({run,input,attemptDirectory,read,atomic,lost:lostToRestart,now});
        saveRun(run);save();closureInspections.delete(key);
      }catch{/* Unproven closure stays visible as interrupted; retried later. */}
    }
    }
  }
  let nextCheckoutReclaimAt=0;
  function reclaimSettledCheckouts() {
    if(process.env.AGLIT_STORAGE_RECLAIM==='0'||!['darwin','win32'].includes(process.platform)||
        closed||!lease||state.controllerDrain||Date.now()<nextCheckoutReclaimAt)return;
    nextCheckoutReclaimAt=Date.now()+300000;
    const deadline=Date.now()+15000;
    const pipelinesRoot=path.join(os.homedir(),'.aglit-ai','pipelines');
    const {collectCheckoutRecords,resolveDetachedCheckoutNamespace,runCheckoutReclaim}=require('./pipeline-checkout-inventory.cjs');
    const {recordedRunSourceDirectories}=require('./pipeline-build-source.cjs');
    const {inspectCheckoutPayload,removeCheckoutPayload}=require('./pipeline-checkout-payload.cjs');
    const originalLease=lease;
    const assertWriterExclusion=()=>!closed&&lease===originalLease&&!state.controllerDrain&&!controllerTransfer;
    function readInventory(){
      if(!assertWriterExclusion())throw Error('Original Pipeline controller no longer owns its state');
      const pipelines=state.pipelines;
      const currentPaths=[],additionalPins=[];
      const repositories=new Map();
      const runs=new Map();
      const readRun=(pipelineId,runId)=>{
        const key=pipelineId+'\0'+runId;
        if(!runs.has(key))runs.set(key,getRunRecord(pipelineId,runId));
        return runs.get(key);
      };
      for(const value of Object.values(pipelines)){
        if(Date.now()>=deadline)throw Error('Pipeline checkout inventory deadline exceeded');
        if(!(value.retiredSourceNamespace===true&&commitId(value.removedSourceCommit)))currentPaths.push(sourceNamespace(value));
        if(value.preparationHold)additionalPins.push(sourceNamespace({...value,sourceCacheEpoch:undefined}));
        for(const runId of value.runIds){
          if(Date.now()>=deadline)throw Error('Pipeline checkout inventory deadline exceeded');
          const run=readRun(value.id,runId);
          if(run.imported||run.historicalOnly)continue;
          if(run.retainedOwners||!terminalRun(run.status)||!Array.isArray(run.commands)||run.commands.some(command=>
            command.repair||command.resourceRepair||!Array.isArray(command.attempts)||command.attempts.some(attempt=>attempt.closureConfirmed!==true)))
            additionalPins.push(...recordedRunSourceDirectories(run));
        }
      }
      const checkoutRecords=collectCheckoutRecords({pipelines,readRun,deadline,resolveDetachedNamespace:(value,run)=>{
        const record=Object.hasOwn(state.repositories,value.repositoryId)?state.repositories[value.repositoryId]:null;
        if(!record||record.directory||record.id!==run.repositoryId)return null;
        if(!repositories.has(record.id)){
          const directory=repositoryPath(record);
          let privateRepository=null;
          try{if(fs.realpathSync(directory)===directory&&fs.lstatSync(directory).isDirectory())privateRepository={id:record.id,directory};}
          catch(error){if(error.code!=='ENOENT')throw error;}
          repositories.set(record.id,privateRepository);
        }
        return resolveDetachedCheckoutNamespace({pipeline:value,run,namespaceRoot:sourceNamespace({...value,sourceCacheEpoch:undefined}),
          currentNamespace:sourceNamespace(value),repository:repositories.get(record.id)});
      }});
      return {pipelinesRoot,pipelines,readRun,currentPaths,additionalPins,checkoutRecords};
    }
    try{
      const result=runCheckoutReclaim({readInventory,assertWriterExclusion,deadline,
        inspect:(directory,settings)=>inspectCheckoutPayload(directory,{...settings,requirePrivateOwner:true}),
        remove:removeCheckoutPayload,onDeferred:(_candidate,error)=>options.onError?.(error)});
      if(result)atomic(path.join(stateRoot,'last-checkout-reclaim.json'),{at:now(),...result.candidate,
        measuredBytes:String(result.payload.allocatedBytes??result.payload.allocatedBytesUpperBound)});
    }catch(error){options.onError?.(error);}
  }
  async function tick() {
    if(ticking)return ticking;
    ticking=(async()=>{
      // Native target preparation uses an independent bounded record set under
      // this same process lease. Receipt admission remains synchronous while
      // slow Git/source work is in flight; it never waits on a network clone.
      await readOnly(()=>external().tick());
      return exclusive(async()=>{
      for(const record of state.controllerDrain?[]:Object.values(state.repositories)){
        if(closed)break;
        // Nothing can be admitted under a hold, so there is no reason to fetch.
        // Releasing the hold makes the next tick fetch at once.
        if(record.admissionHold)continue;
        if(record.lastCheckedAt && Date.now()-Date.parse(record.lastCheckedAt)<30000)continue;
        record.lastCheckedAt=now();
        try{await refresh(record);}catch(error){record.lastError=String(error.message||error).slice(0,1000);save();}
      }
      for(const value of Object.values(state.pipelines)){
        if(closed)break;
        try{await recoverInterruptedBuilds(value);}catch{}
        try{closeStrandedRuns(value);}catch(error){value.lastError=String(error.message||error).slice(0,1000);}
        try{releaseUnconfirmedClosures(value);}catch(error){value.lastError=String(error.message||error).slice(0,1000);}
        try{
          // Existing native completions must remain observable when preparing a newer source fails.
          let admission;
          try{await backfillCandidates(value);admission=await admit(value);}finally{await advance(value,admission);}
        }catch(error){value.lastError=String(error.message||error).slice(0,1000);value.status='attention';save();}
      }
      for(const [id,entry] of windowsPolls){
        const value=state.pipelines[entry.pipelineId];
        if(!value||!isOpenRun(value,entry.runId))windowsPolls.delete(id);
      }
      reclaimSettledCheckouts();
      return {checkedAt:now(),pipelines:Object.keys(state.pipelines).length};
      });
    })();
    try{return await ticking;}finally{ticking=undefined;}
  }
  function controllerOwnerReferences(retainedOwners){
    const owners=[];for(const value of Object.values(state.pipelines)){
      if(value.preparationHold)owners.push({pipelineId:value.id,attemptId:value.id+'-source',sourceCommit:value.sourceCommit,configRevision:value.configRevision,kind:'source',reference:{heldUnknown:true,reason:value.preparationHold}});
      for(const runId of new Set([...(value.retainedRunIds||[]),...openRunIds(value)])){
      const run=getRunRecord(value.id,runId);
      for(const command of run.commands)if(isRepairActive(command.repair))owners.push({pipelineId:value.id,runId:run.id,attemptId:command.repair.id,sourceCommit:run.sourceCommit,configRevision:run.configRevision,kind:'agent',reference:command.repair.task?{task:clone(command.repair.task)}:{heldUnknown:true,admissionKey:command.repair.id}});
      for(const command of run.commands)for(const attempt of command.attempts){
        // A released unconfirmed closure stays recorded on the attempt but no
        // longer owns anything, in this and every later controller generation.
        if(attempt.closureConfirmed===true||!['running','interrupted'].includes(attempt.status))continue;
        // Fail-closed: a release applies only while the attempt stays interrupted.
        // One observed running again owns the controller like any running step.
        if(attempt.status==='interrupted'&&attempt.closureReleased)continue;
        const base={pipelineId:value.id,runId:run.id,attemptId:attempt.id,sourceCommit:run.sourceCommit,configRevision:run.configRevision,kind:attempt.kind};let reference;
        if(attempt.kind==='command'){
          const directory=attemptDirectory(run,attempt),launchPath=path.join(directory,'launch.json'),receiptPath=path.join(directory,'receipt.json'),receipt=read(receiptPath,null);
          reference={launchPath,receiptPath,token:attempt.token,supervisorPath:supervisorPath(),heldUnknown:attempt.status==='interrupted'};
          if(retainedOwners){
            // A handoff resumes the original admission, not this generation's
            // supervisor. Only the private, hash-bound owner snapshot can select
            // that path; every other admission field must remain identical.
            const retained=retainedOwners.find(owner=>owner.pipelineId===base.pipelineId&&owner.runId===base.runId&&owner.attemptId===base.attemptId);
            const original=retained?.reference,launch=read(launchPath,null);
            if(!retained||retained.kind!=='command'||retained.sourceCommit!==base.sourceCommit||retained.configRevision!==base.configRevision||
              !original||typeof original.supervisorPath!=='string'||!path.isAbsolute(original.supervisorPath)||
              JSON.stringify({...original,supervisorPath:reference.supervisorPath})!==JSON.stringify(reference)||
              !launch||!receipt||launch.token!==attempt.token||receipt.token!==attempt.token||launch.runId!==run.id||
              launch.sourceCommit!==run.sourceCommit||launch.configRevision!==run.configRevision)
              throw Error('Original admitted command handoff binding changed');
            reference=clone(original);
          }
        }else if(attempt.kind==='agent')reference=attempt.task?{task:clone(attempt.task)}:{heldUnknown:true,admissionKey:attempt.id};
        else reference=attempt.execution?{execution:clone(attempt.execution)}:{heldUnknown:true,admissionKey:attempt.id};
        owners.push({...base,reference});
      }
      }
    }
    owners.push(...resourceRepair.owners(state.resourceBlockages),...external().controllerOwnerReferences());return owners;
  }
  // A hold is based on the building step (Allen, 2026-11-29): only attempts
  // that are actually running may hold the controller, including an
  // installed-update drain. An interrupted attempt whose closure cannot be
  // confirmed (its supervisor vanished, or its remote runner restarted) used
  // to own the controller forever, so every installed update waited behind it
  // (Mike, 2026-11-29: stale Windows attempts held Desktop 5.0.23526 from
  // 18:11 UTC on). Running attempts always stay owners. An interrupted local
  // command whose supervisor process is still alive is still building and
  // keeps owning. Any other interrupted attempt is released at the next tick.
  // The release is durable and shown on the pipeline (unconfirmedClosures)
  // and in the run as needing attention.
  const UNCONFIRMED_CLOSURE_MS=0;
  function unconfirmedClosureLocalSupervisorAlive(run,attempt){
    if(attempt.kind!=='command')return false;
    let receipt=null;try{receipt=read(path.join(attemptDirectory(run,attempt),'receipt.json'),null);}catch{}
    return alive(attempt.supervisorPid)||alive(receipt?.supervisorPid);
  }
  function unconfirmedClosureLastActivity(attempt){return Math.max(Date.parse(attempt.completedAt)||0,Date.parse(attempt.startedAt)||0);}
  function releaseUnconfirmedClosures(value){
    const at=now();
    for(const runId of new Set([...(value.retainedRunIds||[]),...openRunIds(value)])){
      let run;try{run=getRunRecord(value.id,runId);}catch{continue;}
      let changed=false;
      for(const command of run.commands)for(const attempt of command.attempts){
        if(attempt.status!=='interrupted'||attempt.closureConfirmed===true||attempt.closureReleased)continue;
        const last=unconfirmedClosureLastActivity(attempt);
        if(!last||Date.now()-last<UNCONFIRMED_CLOSURE_MS||unconfirmedClosureLocalSupervisorAlive(run,attempt))continue;
        attempt.closureReleased={at,lastActivityAt:new Date(last).toISOString(),
          reason:'Needs attention: closure of this '+(attempt.kind||'step')+' attempt could not be confirmed and it is not running, so it no longer blocks controller updates. Check that '+command.id+' is not still running on its runner.'};
        changed=true;
        options.onError?.(Error('Released unconfirmed closure of '+command.id+' in run '+run.id+' ('+String(value.name||value.id).slice(0,80)+'); it no longer blocks controller updates'));
      }
      if(changed)saveRun(run);
    }
  }
  // Visible state for the CLI and UI: interrupted attempts whose closure is
  // unconfirmed, whether they still block updates and until when.
  function unconfirmedClosures(value){
    const items=[];
    for(const runId of new Set([...(value.retainedRunIds||[]),...openRunIds(value)])){
      let run;try{run=getRunRecord(value.id,runId);}catch{continue;}
      for(const command of run.commands)for(const attempt of command.attempts){
        if(attempt.status!=='interrupted'||attempt.closureConfirmed===true||items.length>=16)continue;
        const last=unconfirmedClosureLastActivity(attempt);
        items.push({runId:run.id,step:command.id,attemptId:attempt.id,kind:attempt.kind,
          ...(attempt.closureReleased?{blocksUpdates:false,releasedAt:attempt.closureReleased.at,reason:attempt.closureReleased.reason}
            :{blocksUpdates:true,
              reason:unconfirmedClosureLocalSupervisorAlive(run,attempt)?'Interrupted, but its supervisor process is still running, so it is still building and holds the controller until it exits'
                :'Closure of this attempt could not be confirmed; it is released at the next controller tick'})});
      }
    }
    return items;
  }
  // Release work an installed update would hold behind its drain: open runs
  // not parked at a gate, plus newest commits still waiting for admission.
  // A run left behind on a held repository (for example after its controller
  // moved to another device) holds no local lease or step and never advances
  // here. After this long without step activity the service closes it itself.
  const STRANDED_RUN_MS=24*60*60*1000;
  function ownedRunIds(){return new Set(controllerOwnerReferences().filter(owner=>owner.runId).map(owner=>owner.pipelineId+'/'+owner.runId));}
  function lastStepActivity(run){
    let last=Date.parse(run.startedAt||run.createdAt)||0;
    for(const command of run.commands||[])for(const attempt of command.attempts||[])
      for(const key of ['startedAt','completedAt'])last=Math.max(last,Date.parse(attempt[key])||0);
    return last;
  }
  function closeStrandedRuns(value){
    const hold=state.repositories[value.repositoryId]?.admissionHold;
    if(!hold||state.controllerDrain||!openRunIds(value).length)return;
    const owned=ownedRunIds(),at=now();let closedAny=false;
    for(const runId of [...openRunIds(value)]){
      if(owned.has(value.id+'/'+runId))continue;
      let run;try{run=getRunRecord(value.id,runId);}catch{continue;}
      if(Date.now()-lastStepActivity(run)<STRANDED_RUN_MS)continue;
      const reason='Closed: left behind under the repository admission hold ('+String(hold).slice(0,160)+') with no local lease or step';
      for(const command of run.commands)if(['pending','waiting'].includes(command.status)){command.status='skipped';command.reason=reason;for(const key of ['retryAt','waitReason','capacityRetryAt'])delete command[key];}
      if(!['succeeded','failed','cancelled','interrupted'].includes(run.status))run.status=run.cancelRequestedAt?'cancelled':'interrupted';
      run.completedAt??=at;delete run.waitReason;
      run.strandedClosure={at,reason,admissionHoldRevision:state.repositories[value.repositoryId].admissionHoldRevision??0,lastStepActivityAt:new Date(lastStepActivity(run)).toISOString()};
      saveRun(run);closeRun(value,run);closedAny=true;
      options.onError?.(Error('Closed stranded pipeline run '+run.id+' ('+String(value.name||value.id).slice(0,80)+'): no local lease or step under the repository admission hold'));
    }
    if(closedAny){if(!openRunIds(value).length){value.status='waiting';value.waitReason=hold;}save();}
  }
  // Each counted item is named (bounded), so a deferred update records what held it.
  function workingRunCount(){
    let count=0;const items=[],owned=ownedRunIds();
    const name=(value,kind,id)=>{count++;if(items.length<16)items.push({pipelineId:value.id,pipeline:String(value.name||'').slice(0,80),kind,id,status:value.status,...(value.waitReason?{waitReason:String(value.waitReason).slice(0,120)}:{})});};
    for(const value of Object.values(state.pipelines)){
      // A held repository admits nothing and starts no step here: only runs
      // this device still owns (a lease or step) are working.
      const held=Boolean(state.repositories[value.repositoryId]?.admissionHold);
      if(!held&&value.pendingSourceCommit&&!value.removedSourceCommit&&value.status!=='configuration-error')name(value,'pending-source',value.pendingSourceCommit);
      for(const runId of openRunIds(value)){
        if(held&&!owned.has(value.id+'/'+runId))continue;
        let run;try{run=getRunRecord(value.id,runId);}catch{continue;}
        if(!openRuns.isParkedRun(value,run,{isRunPromoted,isRepairActive}))name(value,'open-run',runId);
      }
    }
    return {count,items};
  }
  // Expected time until every running step has closed, from each step's last
  // successful duration in its pipeline. null when it cannot be predicted (a
  // step with no such history, an interrupted or repair-held step, a held
  // source, or a step already running longer than it last took: an overrun
  // says nothing about when it ends, and reporting 0 would start a hold behind
  // it). Advisory only: it times an installed-update hold and never
  // replaces the owner check that the hold itself performs.
  function longestOwnerRemainingMs(owners){
    let longest=0;
    for(const owner of owners){
      if(!owner||!owner.runId||owner.reference?.heldUnknown)return null;
      try{
        const value=state.pipelines[owner.pipelineId],run=getRunRecord(owner.pipelineId,owner.runId);
        const command=run.commands.find(item=>item.attempts.some(attempt=>attempt.id===owner.attemptId));
        const startedAt=Date.parse(command?.attempts.find(item=>item.id===owner.attemptId)?.startedAt);
        if(!value||!command||!Number.isFinite(startedAt))return null;
        let expected=null;
        for(const runId of [...(value.runIds||[])].reverse().slice(0,12)){
          if(runId===run.id)continue;
          let earlier;try{earlier=getRunRecord(value.id,runId);}catch{continue;}
          const done=[...(earlier.commands.find(item=>item.id===command.id)?.attempts||[])].reverse().find(item=>item.status==='succeeded'&&item.startedAt&&item.completedAt);
          if(done){expected=Date.parse(done.completedAt)-Date.parse(done.startedAt);break;}
        }
        const elapsed=Date.now()-startedAt;
        if(!Number.isFinite(expected)||expected<0||elapsed<0||elapsed>expected)return null;
        longest=Math.max(longest,expected-elapsed);
      }catch{return null;}
    }
    return longest;
  }
  async function controllerDrainInspection(){
    const working=workingRunCount();
    const owners=controllerOwnerReferences(),ownersSha256=digest(JSON.stringify(owners)),operationInFlight=Boolean(ticking)||mutationsPending>0,drainId=state.controllerDrain?.drainId||null,stateSha256=digest(JSON.stringify(state));
    let proof,transferError;
    if(drainId&&!operationInFlight){try{
      if(owners.length>64||Buffer.byteLength(JSON.stringify(owners))>262144)throw Error('Bounded controller owner transfer limit exceeded');
      proof=owners.length?await options.controllerOwnershipTransfer?.({phase:'prepare',owners:clone(owners),ownersSha256}):{ownersSha256,proofSha256:digest('closed-empty-owner-set')};
      if(!proof||proof.ownersSha256!==ownersSha256||!/^[a-f0-9]{64}$/.test(proof.proofSha256||''))throw Error('Original owner custody could not be transferred');
      if(state.controllerDrain?.drainId!==drainId||ticking||mutationsPending||digest(JSON.stringify(state))!==stateSha256||digest(JSON.stringify(controllerOwnerReferences()))!==ownersSha256)throw Error('Controller state changed during owner transfer');
      controllerTransfer={drainId,stateSha256,ownersSha256,proofSha256:proof.proofSha256,owners};
    }catch(error){controllerTransfer=undefined;transferError='Original owner references require verified parent custody before controller handoff';}}
    let restartBlockingOwners;
    if(drainId&&!operationInFlight&&!ticking&&!mutationsPending&&digest(JSON.stringify(state))===stateSha256&&
       digest(JSON.stringify(controllerOwnerReferences()))===ownersSha256){
      restartBlockingOwners=owners.filter(owner=>{
        if(owner.reference?.heldUnknown!==true||owner.reference.task)return true;
        if(owner.kind!=='command')return false;
        const run=getRunRecord(owner.pipelineId,owner.runId);
        const attempt=run.commands.flatMap(command=>command.attempts).find(item=>item.id===owner.attemptId);
        return !attempt||unconfirmedClosureLocalSupervisorAlive(run,attempt);
      }).length;
    }
    return {drainId,requestedAt:state.controllerDrain?.requestedAt||null,stateSha256,ownersSha256,transferProofSha256:proof?.proofSha256,ready:Boolean(controllerTransfer&&controllerTransfer.drainId===drainId&&!operationInFlight&&!transferError),operationInFlight,owners:owners.slice(0,64),ownerCount:owners.length,restartBlockingOwners,transferError,pendingRuns:Object.values(state.pipelines).filter(value=>openRunIds(value).length||value.pendingSourceCommit).length,workingRuns:working.count,workingRunItems:working.items,longestOwnerRemainingMs:longestOwnerRemainingMs(owners)};
  }
  function beginControllerDrain(){if(!state.controllerDrain){controllerTransfer=undefined;state.controllerDrain={drainId:crypto.randomUUID(),requestedAt:now()};save();}return clone(state.controllerDrain);}
  function cancelControllerDrain(drainId){if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(drainId||''))throw Error('Exact original drain identifier required');if(state.controllerDrain?.drainId!==drainId||state.controllerDrain.closedAt||read(path.join(stateRoot,'controller-handoffs',drainId+'.json'),null))throw Error('Only an unclosed original controller drain can be cancelled');delete state.controllerDrain;controllerTransfer=undefined;save();return {stateSha256:digest(JSON.stringify(state))};}
  function validateControllerActivation(input){
    if(!input||Object.keys(input).sort().join(',')!=='id,manifestSha256,previousStateSha256,version'||input.version!==1||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(input.id||'')||
      !/^[a-f0-9]{64}$/.test(input.manifestSha256||'')||!/^[a-f0-9]{64}$/.test(input.previousStateSha256||''))
      throw Error('Exact controller activation binding required');
    return input;
  }
  function controllerActivation(input){
    validateControllerActivation(input);
    const binding=state.controllerActivation;
    if(binding?.id!==input.id)return null;
    if(JSON.stringify(binding)!==JSON.stringify(input))throw Error('Controller activation binding changed');
    const durable=read(catalogPath,null);
    if(!durable||JSON.stringify(durable.controllerActivation)!==JSON.stringify(binding))throw Error('Controller activation catalog save remains unconfirmed');
    return clone(binding);
  }
  async function prepareControllerActivation(input){
    validateControllerActivation(input);
    if(ticking||mutationsPending)throw Error('Controller activation requires quiescent exact catalog custody');
    const existing=controllerActivation(input);
    // A process restart may reopen its exact committed activation for reads and
    // owner transfer. Keep an unfinished drain intact: start/tick still refuse
    // package admission, and a different activation cannot consume that hold.
    const drain=state.controllerDrain;
    let recovery;
    if(drain&&!existing){
      if(controllerOwnerReferences().length)throw Error('Original controller owners prevent prepared activation recovery');
      recovery=require('./pipeline-controller-activation-recovery.cjs').recoverPreparedActivation(stateRoot,input,state);
    }
    if(drain&&!recovery&&(!existing||Object.keys(drain).sort().join(',')!=='drainId,requestedAt'||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(drain.drainId||'')||typeof drain.requestedAt!=='string'||!Number.isFinite(Date.parse(drain.requestedAt))||
      read(path.join(stateRoot,'controller-handoffs',drain.drainId+'.json'),null)))
      throw Error('Controller activation requires original unclosed drain custody');
    if(!existing&&digest(JSON.stringify(state))!==input.previousStateSha256)throw Error('Exact preactivation catalog required');
    if(activationAttached!==input.id){
        const revision=digest(JSON.stringify(state)),owners=controllerOwnerReferences(),ownersSha256=digest(JSON.stringify(owners));
        if(owners.length>64||Buffer.byteLength(JSON.stringify(owners))>262144)throw Error('Controller activation owner bound exceeded');
        if(owners.length){
          const prepared=await options.controllerOwnershipTransfer?.({phase:'prepare',owners:clone(owners),ownersSha256});
          if(!prepared||prepared.ownersSha256!==ownersSha256)throw Error('Original controller owners require canonical parent preparation');
          const proof=await options.controllerOwnershipTransfer?.({phase:'resume',owners:clone(owners),ownersSha256});
          if(!proof||proof.ownersSha256!==ownersSha256||!/^[a-f0-9]{64}$/.test(proof.proofSha256||'')||
            digest(JSON.stringify(state))!==revision||digest(JSON.stringify(controllerOwnerReferences()))!==ownersSha256)
            throw Error('Original controller owners changed during activation recovery');
          external().reattachControllerCustody(proof.custodyHandles||[]);
        }
    }
    if(!existing){
      if(recovery){const next={...state,controllerActivation:clone(input)};delete next.controllerDrain;recovery.commit(next);state=next;controllerTransfer=undefined;}
      else{state.controllerActivation=clone(input);save();}
    }
    activationAttached=input.id;
    return {stateSha256:digest(JSON.stringify(state)),previousStateSha256:input.previousStateSha256,binding:clone(input)};
  }
  async function resumeControllerAfterHandoff(input,activation){
    if(activation){validateControllerActivation(activation);if(activation.previousStateSha256!==input?.stateSha256)throw Error('Activation and original handoff differ');if(controllerActivation(activation))return prepareControllerActivation(activation);}
    if(!input||input.version!==1||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(input.drainId||'')||!/^[a-f0-9]{64}$/.test(input.stateSha256||'')||typeof input.closedAt!=='string'||!Number.isFinite(Date.parse(input.closedAt))||Object.keys(input).some(key=>!['version','drainId','stateSha256','closedAt'].includes(key)))throw Error('Closed controller handoff receipt required');
    const stored=read(path.join(stateRoot,'controller-handoffs',input.drainId+'.json'),null);
    if(!stored||JSON.stringify(input)!==JSON.stringify(stored.receipt)||state.controllerDrain?.drainId!==input.drainId||digest(JSON.stringify(state))!==input.stateSha256)throw Error('Exact private controller handoff receipt and catalog revision required');
    if(!Array.isArray(stored.owners)||stored.owners.length>64||digest(JSON.stringify(stored.owners))!==stored.ownersSha256)throw Error('Original private controller owner snapshot changed');
    const owners=controllerOwnerReferences(stored.owners),ownersSha256=digest(JSON.stringify(owners));if(ownersSha256!==stored.ownersSha256)throw Error('Frozen admitted controller owners changed before reattachment');
    const proof=owners.length?await options.controllerOwnershipTransfer?.({phase:'resume',owners:clone(owners),ownersSha256}):{ownersSha256,proofSha256:digest('closed-empty-owner-set')};
    if(!proof||proof.ownersSha256!==ownersSha256||proof.proofSha256!==stored.transferProofSha256||!/^[a-f0-9]{64}$/.test(proof.proofSha256||'')||digest(JSON.stringify(state))!==input.stateSha256||digest(JSON.stringify(controllerOwnerReferences(stored.owners)))!==ownersSha256)throw Error('Original parent owner custody remains unconfirmed');
    external().reattachControllerCustody(proof.custodyHandles||[]);delete state.controllerDrain;controllerTransfer=undefined;if(activation){state.controllerActivation=clone(activation);activationAttached=activation.id;}save();return {stateSha256:digest(JSON.stringify(state)),previousStateSha256:input.stateSha256};
  }
  function closeControllerForHandoff(){
    const proof=controllerTransfer;if(!proof||!state.controllerDrain||proof.drainId!==state.controllerDrain.drainId||ticking||mutationsPending||digest(JSON.stringify(state))!==proof.stateSha256||digest(JSON.stringify(controllerOwnerReferences()))!==proof.ownersSha256)throw Error('Original controller operations and exact owner transfer must settle before handoff');
    state.controllerDrain.closedAt=now();save();const receipt={version:1,drainId:state.controllerDrain.drainId,stateSha256:digest(JSON.stringify(state)),closedAt:state.controllerDrain.closedAt};
    atomic(path.join(stateRoot,'controller-handoffs',receipt.drainId+'.json'),{receipt,owners:proof.owners,ownersSha256:proof.ownersSha256,transferProofSha256:proof.proofSha256});closed=true;clearInterval(timer);externalService?.detachForControllerHandoff();lease.exec('ROLLBACK');lease.close();lease=undefined;return receipt;
  }
  const controls=createPipelineControls({pipeline,getRunRecord,reconcile,saveRun,save,safePublicPipeline,publicRun,now});
  return {
    inspectRepository,registerRepository,tick,
    beginControllerDrain:()=>readOnly(()=>beginControllerDrain()),
    cancelControllerDrain:id=>readOnly(()=>cancelControllerDrain(id)),
    inspectControllerDrain:()=>readOnly(()=>controllerDrainInspection()),
    getControllerActivation:input=>readOnly(()=>({binding:controllerActivation(input),stateSha256:digest(JSON.stringify(state))})),
    prepareControllerActivation:input=>readOnly(()=>prepareControllerActivation(input)),
    getControllerStateRevision:()=>readOnly(()=>({stateSha256:digest(JSON.stringify(state))})),
    closeControllerForHandoff:()=>readOnly(()=>closeControllerForHandoff()),
    resumeControllerAfterHandoff:(input,activation)=>readOnly(()=>resumeControllerAfterHandoff(input,activation)),
    getCommittedPhysicalHostOwner:()=>readOnly(()=>external().getCommittedPhysicalHostOwner()),
    commitPhysicalHostOwnerCertificate:input=>readOnly(()=>external().commitPhysicalHostOwnerCertificate(input)),
    exchangeHostPipeline:(input,owner,revalidate)=>readOnly(()=>external().exchangeHostPipeline(input,owner,revalidate)),
    getNativeSupervisorCustody:()=>readOnly(()=>nativeSupervisorCustody()),
    getLegacyCompanionAdoptionReceipt:id=>readOnly(()=>clone(state.legacyCompanionAdoptions?.[id]||null)),
    getLegacyAdoptionReceipt:id=>readOnly(()=>clone(state.legacyAdoptions?.[id]||null)),
    setNativeBinding:input=>readOnly(()=>external().setNativeBinding(input)),
    getNativeBinding:(pipelineId,platform,nodeKey)=>readOnly(()=>external().getNativeBinding(pipelineId,platform,nodeKey)),
    revokeNativeAuthorization:id=>readOnly(()=>external().revokeNativeAuthorization(id)),
    createNativeAuthorization:(input,settings)=>readOnly(()=>external().createNativeAuthorization(input,settings)),
    getNativeAuthorization:id=>readOnly(()=>external().getNativeAuthorization(id)),
    admitExternalNode:(input,verified)=>readOnly(()=>external().admitExternalNode(input,verified)),
    cancelExternalNode:(input,verified)=>readOnly(()=>external().cancelExternalNode(input,verified)),
    getExternalNodeReceipt:(id,verified)=>readOnly(()=>external().getExternalNodeReceipt(id,verified)),
    // A hint that only marks one attempt, synchronously. Waiting behind a tick that
    // is itself waiting on this runner deadlocked both controllers. A tick holding
    // an older copy can drop the hint; the attempt is then observed by polling.
    // A held drain still serializes writes, so it keeps the exclusive path.
    receiveNativeReceiptReady:(event,peer)=>readOnly(()=>Boolean(state.controllerDrain))
      .then(drained=>drained?exclusive(()=>receiveNativeReceiptReady(event,peer)):readOnly(()=>receiveNativeReceiptReady(event,peer))),
    readCliAcceptanceProjection:(input,verified)=>readOnly(()=>readCliAcceptanceProjection(input,verified)),
    readNativeCliAcceptanceProjection:input=>readOnly(()=>external().readNativeCliAcceptanceProjection(input)),
    getExternalNodeLog:(id,verified)=>readOnly(()=>external().getExternalNodeLog(id,verified)),
    start:()=>{if(closed)throw Error('Pipeline service closed');if(timer)return;timer=setInterval(()=>{tick().catch(error=>options.onError?.(error));},5000);timer.unref();tick().catch(error=>options.onError?.(error));},
    // Trusted migration boundary. No remote route accepts these fields or
    // methods: existing histories/gates are evidence, never deployment intents.
    adoptRepository:input=>exclusive(async()=>{
      const url=repositoryUrl(input.repositoryUrl), branch=branchName(input.branch);
      if(!branch || !path.isAbsolute(input.directory))throw Error('Adoption requires an absolute repository directory and explicit branch');
      const directory=fs.realpathSync(input.directory);
      const root=(await exec('git',['-C',directory,'rev-parse','--show-toplevel'],{timeout:10000,maxBuffer:4096})).stdout.trim();
      if(fs.realpathSync(root)!==directory)throw Error('Adoption directory must be the repository root');
      const origin=(await exec('git',['-C',directory,'remote','get-url','origin'],{timeout:10000,maxBuffer:4096})).stdout.trim();
      const identity=repositoryIdentity(url);
      if(repositoryIdentity(origin)!==identity)throw Error('Adoption repository URL does not match the existing origin');
      const existing=Object.values(state.repositories).find(record=>record.branch===branch&&repositoryIdentity(record.repositoryUrl)===identity);
      if(existing)return clone(existing);
      const id='repository-'+digest(identity+'\0'+branch).slice(0,32);
      const record={id,repositoryUrl:url,directory,branch,name:input.name||path.basename(directory),createdAt:now(),updatedAt:now(),pipelineIds:[],configurationErrors:[],admissionHold:input.holdReason||'Migration ownership handoff pending'};
      state.repositories[id]=record;save();await refresh(record);return clone(record);
    }),
    setAdmissionHold:(id,reason)=>exclusive(()=>changeAdmissionHold(id,reason)),
    releaseAdmissionHold:(id,expected)=>exclusive(()=>{
      if(!expected||Object.keys(expected).sort().join(',')!=='expectedHold,expectedRevision'||
          !Number.isSafeInteger(expected.expectedRevision)||expected.expectedRevision<0||typeof expected.expectedHold!=='string'||!expected.expectedHold||expected.expectedHold.length>1000)throw Error('Invalid admission hold release');
      return changeAdmissionHold(id,null,expected);
    }),
    seedHistory:input=>exclusive(()=>{const value=pipeline(input.pipelineId);if(openRunIds(value).length)throw Error('Cannot seed history while a generalized run is active');if(!Array.isArray(input.runs)||input.runs.length>1000)throw Error('Invalid imported history');
      for(const run of input.runs){if(!safeId(run.id)||run.pipelineId!==value.id||!commitId(run.sourceCommit)||!terminalRun(run.status)||!Array.isArray(run.commands)||run.commands.some(command=>!['succeeded','failed','interrupted','skipped'].includes(command.status)))throw Error('Imported history requires terminal authoritative outcomes');saveRun({...clone(run),imported:true});}
      value.runIds=[...new Set([...input.runs.map(run=>run.id),...value.runIds])].slice(0,MAX_HISTORY);
      if(input.completedSourceCommit){if(!commitId(input.completedSourceCommit))throw Error('Invalid adopted completed source');value.completedSourceCommit=input.completedSourceCommit;if(value.pendingSourceCommit===input.completedSourceCommit)delete value.pendingSourceCommit;}
      if(input.gates){if(Object.entries(input.gates).some(([key,enabled])=>typeof enabled!=='boolean'||!value.nodes.some(node=>node.key===key)))throw Error('Invalid imported stage gates');value.gates={...input.gates};}
      save();return safePublicPipeline(value);
    }),
    listRepositories:selection=>readOnly(()=>({repositories:Object.values(state.repositories).filter(record=>matchesProjectRepository(record,selection)).map(({directory,...record})=>clone(record))})),
    listPipelines:(scope,selection)=>readOnly(()=>{
      const matching=record=>matchesProjectRepository(record,selection);
      const visible = Object.values(state.pipelines).filter(value=>{
      if(!matching(repo(value.repositoryId)))return false;
      if(value.removedSourceCommit)return Boolean(value.activeRunId || value.preparationHold);
      if(value.activeRunId || value.status!=='configuration-error')return true;
      const repository=repo(value.repositoryId);
      return repository.pipelineIds.includes(value.id) ||
        repository.configurationErrors.some(error=>error.configPath===value.configPath);
      });
      const visibleIds = selection ? new Set(visible.map(value=>value.id)) : undefined;
      return {pipelines:visible.map(safePublicPipeline),
      ...(()=>{const holds=Object.values(state.repositories).filter(record=>record.admissionHold&&matching(record)).map(record=>({repositoryId:record.id,name:record.name,reason:record.admissionHold}));
        return holds.length?{admissionHolds:holds,notice:'This computer is not running '+holds.map(hold=>hold.name).join(', ')+': '+holds.map(hold=>hold.reason).join('; ')+'. These pipelines show its last local state, not live progress.'}:{};})(),
      ...(scope?{runnerActivity:external().listRunnerActivity(scope).filter(row=>!visibleIds ||
        row.sourceDeviceId===scope.deviceId&&visibleIds.has(row.pipelineId))}:{})};}),
    getPipeline:id=>readOnly(()=>safePublicPipeline(pipeline(id))),
    listRuns:(id,{limit=50,before}={})=>readOnly(()=>{pipeline(id);if(!Number.isInteger(limit)||limit<1||limit>100)throw Error('Invalid run limit');const {ids,hasMore}=historyIndex.list(id,{limit,before});return {runs:ids.map(runId=>publicRun(getRunRecord(id,runId))),hasMore,...(ids.length?{nextCursor:ids.at(-1)}:{})};}),
    getRun:(id,runId)=>readOnly(()=>{pipeline(id);return publicRun(getRunRecord(id,runId));}),
    getCommandLog:(id,runId,commandId,attemptId)=>readOnly(async()=>{
      pipeline(id);const run=getRunRecord(id,runId),command=run.commands.find(item=>item.id===commandId);
      if(!command)throw Error('Pipeline command not found');
      const attempt=attemptId?command.attempts.find(item=>item.id===attemptId):command.attempts.at(-1);
      if(attemptId&&!attempt)throw Error('Pipeline attempt not found');
      if(!attempt)return {available:false,text:'',chunks:[],complete:false,status:command.status,offset:0,totalBytes:0};
      const storedResult=attempt.closureConfirmed===true?read(path.join(attemptDirectory(run,attempt),'result.json'),null):null,result=storedResult?validatePipelineResult(storedResult):undefined;
      let snapshot=read(path.join(attemptDirectory(run,attempt),'log.json'),null);
      if(!snapshot&&attempt.legacyLog&&options.legacyLogReader){const packet=await options.legacyLogReader(clone(attempt.legacyLog));if(packet){const {parsePipelineLogPacket}=require('./package-cd-report.cjs'),verified=parsePipelineLogPacket(JSON.stringify(packet));if(verified.runId!==attempt.legacyLog.runId||verified.stepAttemptId!==attempt.id||verified.targetId!==attempt.legacyLog.targetId||verified.sourceCommit!==run.sourceCommit)throw Error('Legacy log binding differs');snapshot={chunks:verified.chunks,complete:verified.complete,truncated:verified.truncated};}}
      if(!snapshot)return {...(result?{result}:{}),available:false,text:'',chunks:[],complete:false,status:attempt.status,attemptId:attempt.id,offset:0,totalBytes:0,...((attempt.repairTask||attempt.task)?{task:clone(attempt.repairTask||attempt.task)}:{})};
      const text=snapshot.chunks.map(chunk=>chunk.text).join('');
      return {...snapshot,...(result?{result}:{}),available:true,text,status:attempt.status,attemptId:attempt.id,offset:0,totalBytes:Buffer.byteLength(text),...((attempt.repairTask||attempt.task)?{task:clone(attempt.repairTask||attempt.task)}:{})};
    }),
    // Local maintenance has no HTTP/agent route and requires a trusted native inspector.
    recoverInterruptedBuild:input=>exclusive(async()=>{
      if(!input||Object.keys(input).sort().join(',')!=='attemptId,commandId,pipelineId,runId'||Object.values(input).some(value=>typeof value!=='string'))throw Error('Exact interrupted build binding required');
      const value=pipeline(input.pipelineId);if(!isOpenRun(value,input.runId))throw Error('Original active build changed');
      const run=getRunRecord(value.id,input.runId);
      const result=await require('./device-pipeline-command-recovery.cjs').recoverInterruptedBuild({run,input,attemptDirectory,read,atomic,inspect:inspectBuildClosure,now});
      saveRun(run);save();return publicRun(result);
    }),
    requestRun:(id,input={})=>exclusive(()=>controls.requestRun(id,input)),
    promoteRun:(id,input)=>exclusive(()=>controls.promoteRun(id,input)),
    deployCandidate:(id,input)=>exclusive(()=>deployCandidate(id,input)),
    cancelRun:(id,runId,requestedBy)=>exclusive(()=>controls.cancelRun(id,runId,requestedBy)),
    cancelCommand:(id,runId,commandId,expectedAttemptId,requestedBy)=>exclusive(()=>controls.cancelCommand(id,runId,commandId,expectedAttemptId,requestedBy)),
    setGate:(id,stageId,enabled,expectedRevision)=>exclusive(()=>controls.setGate(id,stageId,enabled,expectedRevision)),
    retryCommand:(id,runId,commandId,attemptId,expectedCurrentRunId)=>exclusive(()=>controls.retryCommand(id,runId,commandId,attemptId,expectedCurrentRunId)),
    close:async()=>{closed=true;clearInterval(timer);await ticking?.catch(()=>{});await serial;externalService?.close();if(lease){lease.exec('ROLLBACK');lease.close();lease=undefined;}},
  };
}
function validateLogSnapshot(value){
  if(!value||typeof value.available!=='boolean'||!Array.isArray(value.chunks)||value.chunks.length>256||typeof value.complete!=='boolean'||typeof value.truncated!=='boolean')throw Error('Invalid native command log receipt');
  let previous=-1;for(const chunk of value.chunks){if(!chunk||!Number.isSafeInteger(chunk.sequence)||chunk.sequence<=previous||!['stdout','stderr'].includes(chunk.stream)||typeof chunk.text!=='string'||chunk.text.length>4096)throw Error('Invalid native command log chunk');previous=chunk.sequence;}
  if(!value.available&&(value.chunks.length||value.complete))throw Error('Unavailable native logs cannot claim completion');return clone({available:value.available,chunks:value.chunks,complete:value.complete,truncated:value.truncated});
}
function projectRun(run,repositoryUrl){
  const {buildDirectory,cacheDirectory,scriptDefinitions,sourcePaths,...value}=run;
  const output=clone(value);
  output.targetMetadata=pipelineTargetMetadata({config:run.config,repositoryUrl,packagePath:run.packagePath,sourceCommit:run.sourceCommit});
  for(const command of output.commands){
    delete command.resourceRepair;
    for(const attempt of command.attempts){
      const reference=attempt.execution;
      const remote=attempt.kind==='remote'&&reference?.sourceAttemptId===attempt.id&&reference?.runId===run.id&&
        reference?.nodeKey===command.key&&reference?.receiptId;
      const localCommand=attempt.kind==='command'&&(Number.isSafeInteger(attempt.supervisorPid)||Number.isInteger(attempt.exitCode));
      const deviceId=remote?reference.binding?.targetDeviceId:
        attempt.kind==='agent'?attempt.task?.deviceId:localCommand?(attempt.runnerDeviceId??attempt.notificationScope?.deviceId):undefined;
      if(typeof deviceId==='string'&&/^(?:[a-f0-9]{16}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(deviceId))attempt.runner={deviceId};
      else delete attempt.runner;
      delete attempt.token;
      delete attempt.supervisorPid;
      delete attempt.execution;
      delete attempt.runnerDeviceId;
      delete attempt.notificationScope;
      delete attempt.lastRemoteObservationAt;
      delete attempt.remoteCancellationSent;
      delete attempt.remoteReceiptReady;
    }
  }
  return output;
}
module.exports={createDevicePipelineService,validateRepositoryUrl:repositoryUrl,repositoryIdentity};
