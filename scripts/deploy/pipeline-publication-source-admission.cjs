'use strict';
// A current native command can finish its admitted immutable source while a
// newer Git observation queues. This confers no artifact or signing proof.
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {setTimeout:pause}=require('node:timers/promises');
const files=require('./package-receipt-files.cjs');
const local=require('../../packages/pipeline-app/src/device-pipeline-local-execution.cjs');
const {repositoryIdentity}=require('../../packages/pipeline-app/src/device-pipeline-repository.cjs');
const {nativeProcessIdentity}=require('../../packages/pipeline-app/scripts/package-cd-dispatcher.cjs');
const capabilities=new WeakMap();
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const admissionUnavailable='NPM_RUNTIME_PIPELINE_SOURCE_ADMISSION_UNAVAILABLE';
// Callers match the code above exactly, so every refusal still throws it. The
// reason goes to the step log in plain words. A reason never holds a path, a
// token or file contents. muted covers the two places that forward or replace it.
let muted=0;
function refused(reason){
  const error=Error(admissionUnavailable);error.reason=reason||'an admission check failed';
  if(!muted)console.error('Publication admission refused: '+error.reason+'.');
  return error;
}
const need=(value,reason)=>{if(!value)throw refused(reason);};
const stages=new Set(['deploy:canary','deploy','deploy:verify-canary','deploy:verify-production']);
const stagingStages=new Set(['deploy:staging','deploy:staging-check','deploy:staging-verify']);
const pipelineMarkers=['AGLIT_PIPELINE_RUN_ID','AGLIT_PIPELINE_SOURCE_COMMIT','AGLIT_PIPELINE_CONFIG_REVISION','AGLIT_PIPELINE_RELEASE_AUTHORIZATION'];
// The child has the same total budget as before. Reserve time for a full final
// SDK read (75s in cli/src/control.cjs) and for child startup/serialization.
const nativePublicationReadTimeoutMs=160_000;
const nativePublicationLastReadBudgetMs=75_000+5_000;
const nativePublicationReadFailures=new Set(['transport-unavailable','control-rejected','invalid-projection','origin-busy']);
// The origin refuses this read while its controller drains or restarts, which an
// installed Desktop update holds for up to 45 minutes. A step that has already
// uploaded waits that out instead of failing; a real denial still ends it after
// this bound, exactly as before.
const nativePublicationOriginBusyMs=55*60_000;
const originDraining='Original controller is draining';
function hasPipelineContext(){return pipelineMarkers.some(key=>process.env[key]!==undefined);}
function record(file,maximum=16*1024**2,privateOnly=true){
  files.canonical(file);
  for(let retry=0;retry<3;retry++){
    const before=fs.lstatSync(file,{bigint:true});
    need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1n&&(typeof process.getuid!=='function'||before.uid===BigInt(process.getuid()))&&
      before.size>0n&&before.size<=BigInt(maximum)&&(process.platform==='win32'||!(before.mode&BigInt(privateOnly?0o077:0o022)),'a Pipeline record file is empty, too large, not a plain file, not owned by this user, or open to other users'));
    const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
    try{
      const stamp=s=>[s.dev,s.ino,s.size,s.mode,s.uid,s.nlink,s.mtimeNs,s.ctimeNs].map(String).join(':');
      if(stamp(before)!==stamp(fs.fstatSync(fd,{bigint:true})))continue;
      const body=process.platform==='win32'&&privateOnly?require('./pipeline-windows-private.cjs').heldPrivateBytes(file,maximum):fs.readFileSync(fd);
      if(stamp(before)===stamp(fs.fstatSync(fd,{bigint:true}))&&stamp(before)===stamp(fs.lstatSync(file,{bigint:true})))return JSON.parse(body);
    }finally{fs.closeSync(fd);}
  }
  throw refused('a Pipeline record file kept changing while it was read');
}
function ps(pid,field){return execFileSync('/bin/ps',['-p',String(pid),'-o',field+'='],{encoding:'utf8',timeout:3000,maxBuffer:8192,stdio:['ignore','pipe','ignore']}).trim();}
function ancestor(pid){
  let current=process.pid;
  for(let count=0;count<64&&current>1;count++){
    if(current===pid)return true;
    const value=ps(current,'ppid');if(!/^[1-9][0-9]*$/.test(value))return false;
    const parent=Number(value);if(parent===current)return false;current=parent;
  }
  return false;
}
function observe(binding){
  const {root,source,runId,revision,stateRoot,configurationSha256}=binding;
  const packagePath='packages/'+binding.packageName;
  files.directory(root);files.directory(stateRoot,true);
  const registered=binding.supervisedStaging?local.resolvePipelineRunState({commandContext:binding.registeredContext,runId,configRevision:revision,pipelineId:binding.registeredPipelineId}):null;
  if(binding.supervisedStaging)need(registered&&registered.stateRoot===stateRoot,'this computer has no registered state for the run');
  const state=registered?.state??record(path.join(stateRoot,'state.json'));
  need(state.version===1&&state.pipelines&&state.repositories,'the Pipeline state file has an unexpected shape');
  const entries=Object.entries(state.pipelines);need(entries.length<=4096,'the Pipeline state lists too many pipelines');
  const selected=entries.filter(([,value])=>(Array.isArray(value.openRunIds)?value.openRunIds:value.activeRunId?[value.activeRunId]:[]).includes(runId));need(selected.length===1,'the run is not open in exactly one pipeline on this computer; it may have closed, failed or been cancelled');
  const [pipelineId,pipeline]=selected[0];
  need(/^pipeline-[a-f0-9]{32}$/.test(pipelineId)&&pipeline.id===pipelineId,'the pipeline id recorded for the run is malformed');
  const repository=state.repositories[pipeline.repositoryId];
  need(repository&&repository.branch==='master'&&
    repositoryIdentity(repository.repositoryUrl)==='github.com/aglit-ai/monorepo','the repository of the pipeline is not the monorepo master branch');
  const run=record(path.join(stateRoot,'runs',pipelineId,runId+'.json'));
  need(run.id===runId&&run.pipelineId===pipelineId&&run.repositoryId===pipeline.repositoryId&&
    run.sourceCommit===source&&run.configRevision===revision&&run.packagePath===pipeline.packagePath&&
    run.status==='running'&&!run.imported&&!run.historicalOnly&&Array.isArray(run.commands)&&run.commands.length<=4096&&Array.isArray(run.nodes)&&run.nodes.length<=4096,'the run record does not match this step (run, source commit or config revision differ) or the run is no longer running');
  const manifest=record(path.join(root,packagePath,'package.json'),1024*1024,false);
  for(const command of run.commands){
    const attempt=command.attempts?.at(-1),node=run.nodes.find(value=>value.key===command.id);
    if(command.status!=='running'||attempt?.status!=='running'||attempt.kind!=='command'||
      attempt.closureConfirmed===true||!uuid(attempt.id)||!node||(node.packageSource||run.packagePath)!==packagePath||node.platform!==undefined&&node.platform!==process.platform||!(binding.supervisedStaging?stagingStages:stages).has(node.command))continue;
    if(!node.needs.every(key=>{const previous=run.commands.find(value=>value.id===key);return previous?.status==='succeeded'&&previous.attempts.length>0&&previous.attempts.every(value=>value.closureConfirmed===true);}))continue;
    const directory=path.join(stateRoot,'commands',pipelineId,runId,attempt.id);
    const launchPath=path.join(directory,'launch.json');
    if(binding.supervisedStaging&&!fs.existsSync(launchPath))continue;
    files.directory(directory,true);
    const launchHeld=files.read(launchPath);need(launchHeld,'the launch plan of the running attempt is missing');
    const plan=JSON.parse(launchHeld.bytes);
    if(binding.supervisedStaging&&plan.buildDirectory!==root)continue;
    const receipt=record(path.join(directory,'receipt.json'),65536);
    const identity=receipt.supervisorIdentity;
    if(!identity?.birth||identity.pid!==receipt.supervisorPid)continue;
    if(binding.supervisedStaging){
      local.assertPipelineRunLaunch(registered,plan);
      need(typeof plan.supervisorEntry==='string'&&path.isAbsolute(plan.supervisorEntry)&&/^[a-f0-9]{64}$/.test(plan.supervisorEntrySha256||''),'the launch plan does not name a supervisor program and its checksum');
      files.canonical(plan.supervisorEntry);
      need(require('node:crypto').createHash('sha256').update(fs.readFileSync(plan.supervisorEntry)).digest('hex')===plan.supervisorEntrySha256,'the supervisor program on disk differs from the one the launch plan recorded');
      const observed=require('./package-publication-owner.cjs').assertPipelineSupervisorRole(identity.pid,{executable:process.execPath,entry:plan.supervisorEntry,launchPath});
      need(observed.birth===identity.birth,'the supervisor process of the attempt was replaced by another process');
    }else if(!ancestor(identity.pid))continue;
    need((binding.supervisedStaging||Number(ps(identity.pid,'uid'))===process.getuid())&&nativeProcessIdentity(identity.pid).birth===identity.birth&&
      receipt.status==='running'&&receipt.closureConfirmed!==true&&receipt.token===attempt.token&&plan.token===attempt.token&&
      plan.runId===runId&&plan.sourceCommit===source&&plan.configRevision===revision&&plan.buildDirectory===root&&
      plan.cwd===path.join(root,packagePath)&&plan.script===node.command&&
      plan.receiptPath===path.join(directory,'receipt.json')&&plan.logPath===path.join(directory,'log.json')&&
      typeof manifest.scripts?.[plan.script]==='string'&&manifest.scripts[plan.script]===run.scriptDefinitions?.[node.packageSource?node.packageSource+'/'+plan.script:plan.script],'the attempt receipt, launch plan and run record disagree (token, run, commit, config revision, folders, script or script definition), the receipt is no longer running, or the supervisor process is gone');
    if(!binding.supervisedStaging){const commandLine=ps(identity.pid,'command');
      need(/device-pipeline-command\.(?:cjs|js)\s/.test(commandLine)&&commandLine.endsWith(launchPath),'the supervisor process is not the Pipeline command runner for this launch plan');}
    need(plan.commandContext?.kind==='local-pipeline'&&plan.commandContext.reference.sha256===configurationSha256&&
      plan.commandContext.sourceCommit===source&&plan.commandContext.packagePath===packagePath&&(!binding.supervisedStaging||plan.commandContext.branch===(node.branch||''))&&
      repositoryIdentity(plan.commandContext.repositoryUrl)==='github.com/aglit-ai/monorepo','the launch plan was made for a different pipeline configuration, commit, package, branch or repository');
    const resolved=local.resolveLocalPipelineContext(plan.commandContext,plan.nativeEnvironment);
    need(fs.realpathSync(process.execPath)===resolved.executable&&
      plan.nativeEnvironment.AGLIT_PACKAGE_CD_STATE_DIRECTORY===(binding.supervisedStaging?binding.configuredStateDirectory:path.dirname(stateRoot)),'this step runs under a different Node program or state folder than its launch plan names');
    files.unchanged(launchPath,launchHeld);
    return {pipelineId,attemptId:attempt.id,supervisorPid:identity.pid,birth:identity.birth,launchSha256:launchHeld.sha256,launchStamp:launchHeld.stamp,pairedDesktop:require('../../packages/pipeline-app/src/pipeline-cli-origin-acceptance.cjs').isPairedDesktopRun(run),branch:node.branch||''};
  }
  throw refused('this computer holds no running attempt of this step for the run');
}
function admitPipelinePublication(input){
  need(input&&Object.keys(input).sort().join(',')==='packageName,platform,root,source'&&
    typeof input.root==='string'&&path.isAbsolute(input.root)&&path.resolve(input.root)===input.root&&/^[a-f0-9]{40}$/.test(input.source),'the admission request is malformed (package, platform, source folder or commit)');
  const supervisedStaging=arguments[1]===true;
  if(!supervisedStaging && input.packageName==='desktop-app' && process.env.AGLIT_SDK_IPC_CONFIG_PATH){
    need((typeof process.getuid!=='function'||process.getuid()!==0) &&
      ((input.platform==='mac'&&process.platform==='darwin'&&process.arch==='arm64')||(input.platform==='win'&&process.platform==='win32'&&process.arch==='x64')) &&
      uuid(process.env.AGLIT_PIPELINE_RUN_ID) && process.env.AGLIT_PIPELINE_SOURCE_COMMIT===input.source &&
      process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===input.source && /^[a-f0-9]{64}$/.test(process.env.AGLIT_PIPELINE_CONFIG_REVISION||''),'this step is not a native Pipeline run for this commit on a supported computer (run id, commit or config revision missing or different, or it runs as root)');
    return remotePublication(input,()=>assertCleanPublicationSource(input),true);
  }
  if(supervisedStaging){
    need(['desktop-app','cli'].includes(input.packageName)&&((input.platform==='mac'&&process.platform==='darwin'&&process.arch==='arm64')||(input.platform==='win'&&process.platform==='win32'&&process.arch==='x64')),'this package or platform cannot publish from this computer');
  }else if(input.packageName!=='desktop-app'||input.platform!=='mac'||process.platform!=='darwin'||process.arch!=='arm64'||process.env.AGLIT_PIPELINE_RUN_ID===undefined)return undefined;
  need((typeof process.getuid!=='function'||process.getuid()!==0)&&uuid(process.env.AGLIT_PIPELINE_RUN_ID)&&process.env.AGLIT_PIPELINE_SOURCE_COMMIT===input.source&&/^[a-f0-9]{64}$/.test(process.env.AGLIT_PIPELINE_CONFIG_REVISION||''),'the step has no valid Pipeline run id, commit or config revision, or it runs as root');
  const configured=local.readLocalPipelineExecution({repositoryUrl:'https://github.com/Aglit-AI/monorepo.git',packagePath:'packages/'+input.packageName,branch:'',sourceCommit:input.source});
  if(!configured)return undefined;
  const resolveRunState=()=>local.resolvePipelineRunState({commandContext:configured.commandContext,runId:process.env.AGLIT_PIPELINE_RUN_ID,configRevision:process.env.AGLIT_PIPELINE_CONFIG_REVISION});
  // A Staging-profile runner keeps run state in its state directory; only the legacy
  // production layout nests it under device/. Production publication reads the same run.
  const registered=supervisedStaging?resolveRunState():(()=>{try{return resolveRunState();}catch{return null;}})();
  if(supervisedStaging&&!registered)return undefined;
  const binding={...input,supervisedStaging,registeredContext:configured.commandContext,registeredPipelineId:registered?.pipelineId,configuredStateDirectory:configured.nativeEnvironment.AGLIT_PACKAGE_CD_STATE_DIRECTORY,runId:process.env.AGLIT_PIPELINE_RUN_ID,revision:process.env.AGLIT_PIPELINE_CONFIG_REVISION,
    configurationSha256:configured.commandContext.reference.sha256,stateRoot:registered?.stateRoot??path.join(configured.nativeEnvironment.AGLIT_PACKAGE_CD_STATE_DIRECTORY,'device')};
  const original=observe(binding);
  const capability=Object.freeze({branch:original.branch,pairedDesktop:original.pairedDesktop,assertUnchanged(){binding.assertSource?.();const current=observe(binding);need(JSON.stringify(current)===JSON.stringify(original),'the running attempt changed after it was admitted');}});
  capabilities.set(capability,binding);return capability;
}
function closedPublisherAttempts(binding,pipelineId,script,attempts){
  need(Array.isArray(attempts)&&attempts.length>0&&attempts.length<=64,'the step has no earlier attempts to check, or too many');
  for(const attempt of attempts){
    need(uuid(attempt.id)&&attempt.kind==='command'&&attempt.closureConfirmed===true&&['failed','interrupted'].includes(attempt.status),'an earlier attempt of this step is not confirmed closed as failed or interrupted');
    const directory=path.join(binding.stateRoot,'commands',pipelineId,binding.runId,attempt.id);
    const launchPath=path.join(directory,'launch.json'),receiptPath=path.join(directory,'receipt.json');
    const launchHeld=files.read(launchPath),receiptHeld=files.read(receiptPath);need(launchHeld&&receiptHeld,'an earlier attempt is missing its launch plan or receipt');
    const launch=JSON.parse(launchHeld.bytes),receipt=JSON.parse(receiptHeld.bytes),identity=receipt.supervisorIdentity;
    need(launch.runId===binding.runId&&launch.sourceCommit===binding.source&&launch.configRevision===binding.revision&&launch.buildDirectory===binding.root&&launch.cwd===path.join(binding.root,'packages/'+binding.packageName)&&launch.script===script&&launch.receiptPath===receiptPath&&launch.logPath===path.join(directory,'log.json')&&launch.commandContext?.kind==='local-pipeline'&&launch.commandContext.reference?.sha256===binding.configurationSha256&&launch.token===attempt.token&&receipt.token===attempt.token&&receipt.status===attempt.status&&receipt.closureConfirmed===true&&receipt.supervisorPid===attempt.supervisorPid&&Number.isSafeInteger(receipt.supervisorPid)&&receipt.supervisorPid>1&&identity?.pid===receipt.supervisorPid&&Number.isFinite(Date.parse(identity.birth))&&receipt.completedAt===attempt.completedAt,'the launch plan or receipt of an earlier attempt does not match the run record');
    let birth;if(process.platform==='win32'){need(require('./pipeline-resource-windows-occurrence.cjs').jobProcessesAbsent([launchPath]),'processes of an earlier attempt are still running');}else{try{birth=ps(identity.pid,'lstart');}catch(error){need(error.status===1,'the supervisor process of an earlier attempt could not be inspected');}need(birth!==identity.birth,'the supervisor process of an earlier attempt is still running');}files.unchanged(launchPath,launchHeld);files.unchanged(receiptPath,receiptHeld);
  }
  return attempts.length;
}
function assertClosedPublisherAttempts(capability){
  const binding=capabilities.get(capability);need(binding,'this publication was not admitted by the admission script');
  // Unknown prior remote publisher closure retains payloads; never infer absence.
  if(binding.remote){binding.read();need(false,'an earlier attempt of this step left an upload that npm never acknowledged, and the run belongs to another computer, so this computer cannot prove that the earlier attempt has stopped publishing. Retrying this run cannot succeed; the next commit starts a new run that publishes from a clean state');}
  const current=observe(binding),run=record(path.join(binding.stateRoot,'runs',current.pipelineId,binding.runId+'.json'));
  const command=run.commands.find(value=>value.attempts?.at(-1)?.id===current.attemptId),node=run.nodes.find(value=>value.key===command?.id);
  need(command&&node&&(binding.supervisedStaging?stagingStages:stages).has(node.command),'the running attempt is not a publishing step');
  const count=closedPublisherAttempts(binding,current.pipelineId,node.command,command.attempts.slice(0,-1));
  need(JSON.stringify(observe(binding))===JSON.stringify(current),'the running attempt changed while earlier attempts were checked');return count;
}
function isAdmittedPipelinePublication(capability,packageName,platform,source){
  const binding=capabilities.get(capability);if(!binding)return false;need(binding.packageName===packageName&&binding.platform===platform&&binding.source===source,'the admitted publication is for a different package, platform or commit');
  capability.assertUnchanged();return true;
}
function pairedDesktopFromFrozenGraph(input, projection) {
 if (projection.pairedDesktop === true) return true;
 // A still-installed origin can omit the flag. The admitted config digest
 // binds the exact graph, and the graph must contain this bound command.
 let text;
 try {
  text = execFileSync('git', ['show', input.source + ':packages/cli/.aglit/pipelines.yaml'], {
   cwd: input.root, encoding: 'utf8', timeout: 15000, maxBuffer: 1024**2,
   stdio: ['ignore', 'pipe', 'ignore'],
  });
 } catch { return false; }
 if (require('node:crypto').createHash('sha256').update(text).digest('hex') !== projection.workflow.configRevision) return false;
 const document = require('yaml').parseDocument(text, {uniqueKeys: true, maxAliasCount: 0});
 need(document.errors.length === 0,'the pipeline definition of this commit does not parse');
 const plans = require('../../packages/pipeline-app/scripts/package-pipeline-definition.cjs')
  .compilePipelineFile(document.toJS({maxAliasCount: 0}));
 const matches = plans.filter(plan => plan.nodes.some(node => node.key === projection.workflow.nodeKey));
 need(matches.length === 1,'the step is not defined in exactly one pipeline of this commit');
 const [{config, nodes}] = matches;
 const node = nodes.find(value => value.key === projection.workflow.nodeKey);
 need(node?.command === projection.command && (node.branch || '') === projection.graphBranch &&
  (node.packageSource || 'packages/cli') === projection.packagePath,'the step in the pipeline definition differs from what the origin computer admitted (command, branch or package)');
 return require('../../packages/pipeline-app/src/pipeline-cli-origin-acceptance.cjs')
  .isPairedDesktopRun({packagePath: 'packages/cli', config, nodes});
}
function remotePublication(input,assertSource,production=false){
 const hostReview=production==='host-store-review';
 need(production===false||production===true||hostReview,'the kind of publication requested is not known');
 const config=process.env.AGLIT_SDK_IPC_CONFIG_PATH;
 need(typeof config==='string'&&path.isAbsolute(config)&&path.basename(config)==='sdk-ipc.json'&&path.basename(path.dirname(config))==='ipc','the step has no control connection to the origin computer');
 const heldConfig=files.read(config);need(heldConfig,'the control connection file of the step is missing');
 let original,heldLaunch,launchPath,busyUntil;
 const read=()=>{
  let value;
  // Keep the supervised command and its upload receipts while the owner reconnects.
  for (;;) {
   assertSource();files.unchanged(config,heldConfig);
   try{
    value=JSON.parse(execFileSync(process.execPath,[__filename,'--read-native-publication'],{input:JSON.stringify({configPath:config,runId:process.env.AGLIT_PIPELINE_RUN_ID,source:input.source}),encoding:'utf8',timeout:nativePublicationReadTimeoutMs,maxBuffer:65536,windowsHide:true,stdio:['pipe','pipe','pipe']}));
    break;
   }catch(error){
    const reported=error.stderr?.split(/\r?\n/).find(line=>nativePublicationReadFailures.has(line.trim()))?.trim();
    const reason=error.code==='ETIMEDOUT'?'read-timeout':
      nativePublicationReadFailures.has(reported)?reported:'read-failed';
    const detail=error.stderr?.split(/\r?\n/).find(line=>line.startsWith('detail: '))?.slice(8);
    if(reason==='origin-busy')busyUntil??=Date.now()+nativePublicationOriginBusyMs;
    const waiting=reason==='origin-busy'&&Date.now()<busyUntil;
    console.warn(JSON.stringify({phase:'npm-runtime-origin-publication-read',reason,...(detail?{detail}:{}),
     ...(waiting?{waiting:'The origin Pipeline controller is draining or restarting; asking again until '+new Date(busyUntil).toISOString()}:{})}));
    // Only an explicitly classified transport outage, or a busy origin within its bound, can start another read.
    if(reason!=='transport-unavailable'&&!waiting)need(false,'the origin computer did not confirm this step ('+reason+(detail?': '+detail:'')+')'+(reason==='origin-busy'?'; its Pipeline controller stayed busy, draining or restarting, for the whole wait':''));
   }
  }
  need(value&&Object.keys(value).sort().join(',')==='launchPath,projection,sourceRoot'&&value.sourceRoot===input.root&&typeof value.launchPath==='string','the origin computer answered for a different source folder or in an unexpected shape');
  const held=files.read(value.launchPath);need(held,'the launch plan the origin computer named is missing on this computer');const plan=JSON.parse(held.bytes),projection=value.projection;
  require('../../packages/pipeline-app/src/pipeline-cli-origin-acceptance.cjs').validatePublication(projection,projection.workflow);
  need(projection.workflow.runId===process.env.AGLIT_PIPELINE_RUN_ID&&projection.workflow.sourceCommit===input.source&&projection.workflow.configRevision===process.env.AGLIT_PIPELINE_CONFIG_REVISION&&projection.packagePath==='packages/'+input.packageName&&projection.platform===process.platform&&projection.branch==='master'&&(production?(hostReview?
    projection.graphBranch==='mac-store'&&projection.workflow.nodeKey==='mac-store/production'&&
      (input.packageName==='host-app'?projection.command==='deploy':projection.command==='store:mac:release'):
    projection.command==='deploy'&&projection.pairedDesktop===true):stagingStages.has(projection.command)),'the origin computer admitted a different run, commit, config revision, package, platform, branch or command than this step');
  need(plan.cliAcceptanceControlPath===config&&plan.runId===projection.workflow.runId&&plan.sourceCommit===input.source&&plan.configRevision===projection.workflow.configRevision&&plan.script===projection.command&&plan.buildDirectory===input.root&&plan.cwd===path.join(input.root,projection.packagePath)&&JSON.stringify(plan.originPublication)===JSON.stringify(projection)&&plan.commandContext?.branch===projection.graphBranch,'the launch plan on this computer does not match what the origin computer admitted');
  const manifest=record(path.join(plan.cwd,'package.json'),1024*1024,false);need(require('node:crypto').createHash('sha256').update(manifest.scripts[plan.script]).digest('hex')===projection.scriptSha256,'the package script on disk differs from the one the origin computer admitted');
  const resolved=local.resolveLocalPipelineContext(plan.commandContext,plan.nativeEnvironment);need(fs.realpathSync(process.execPath)===resolved.executable,'this step runs under a different Node program than its launch plan names');
  need(typeof plan.supervisorEntry==='string'&&path.isAbsolute(plan.supervisorEntry)&&/^[a-f0-9]{64}$/.test(plan.supervisorEntrySha256||''),'the launch plan does not name a supervisor program and its checksum');
  files.canonical(plan.supervisorEntry);
  const receipt=record(plan.receiptPath,65536),identity=receipt.supervisorIdentity;
  need(receipt.status==='running'&&receipt.closureConfirmed!==true&&receipt.token===plan.token&&identity?.pid===receipt.supervisorPid&&identity.birth&&require('node:crypto').createHash('sha256').update(fs.readFileSync(plan.supervisorEntry)).digest('hex')===plan.supervisorEntrySha256,'the attempt receipt is no longer running, has a different token or supervisor, or the supervisor program on disk changed');
  need(require('./package-publication-owner.cjs').assertPipelineSupervisorRole(identity.pid,{executable:process.execPath,entry:plan.supervisorEntry,launchPath:value.launchPath}).birth===identity.birth,'the supervisor process of the attempt is gone or was replaced');
  if(original){need(value.launchPath===launchPath&&JSON.stringify(value.projection)===JSON.stringify(original),'the origin computer now reports a different admission for this step than when the step started');files.unchanged(launchPath,heldLaunch);}else{original=value.projection;launchPath=value.launchPath;heldLaunch=held;}
  files.unchanged(config,heldConfig);files.unchanged(value.launchPath,held);return value.projection;
 };
 read();
 const pairedDesktop = hostReview?false:pairedDesktopFromFrozenGraph(input, original);
 const capability=Object.freeze({branch:original.graphBranch,pairedDesktop,assertUnchanged(){read();}});capabilities.set(capability,{...input,remote:true,read});return capability;
}
async function readNativePublication(){
 let body='';for await(const chunk of process.stdin){body+=chunk;need(body.length<=16384,'the request to the origin reader is too large');}const input=JSON.parse(body);
 need(input&&Object.keys(input).sort().join(',')==='configPath,runId,source'&&typeof input.configPath==='string'&&path.isAbsolute(input.configPath)&&uuid(input.runId)&&/^[a-f0-9]{40}$/.test(input.source),'the request to the origin reader is malformed');
 const held=files.read(input.configPath);need(held,'the control connection file of the step is missing');
 const control=require('../../packages/cli/src/control.cjs').control;
 const read=()=>control(input.configPath,'pipelines-cli-acceptance',{run_id:input.runId,source:input.source});
 const lastReadAt=Date.now()+nativePublicationReadTimeoutMs-nativePublicationLastReadBudgetMs;
 let value,delay=1000;
 for(;;){
  try{value=await read();break;}catch(error){
   // Older controllers mask transient inventory failures behind this exact
   // acknowledgement. A definitive denial or invalid projection never proceeds.
   // The origin controller refuses a call it has not sent while it is stopped
   // (handoff, restart) or already holds its pending-call limit: busy, not a denial.
   const uncertain=error?.message==='Controller operation could not be confirmed; inspect saved execution evidence'||error?.message===originDraining||
     error?.message==='Controller IPC unavailable or busy';
   // The Desktop updater can temporarily remove this profile's SDK socket.
   const endpoint = JSON.parse(held.bytes).endpoint;
   const missingSocket = typeof endpoint === 'string' && error?.code === 'ENOENT' &&
    ['lstat', 'connect'].includes(error.syscall) &&
    (error.path === endpoint || (error.syscall === 'connect' && error.address === endpoint));
   const unavailable=missingSocket || publicationTransportUnavailable(error);
   if(!uncertain&&!unavailable)throw controlRejected(error);
   if(Date.now()+delay>lastReadAt)throw unavailable?Error('transport-unavailable'):Object.assign(Error('origin-busy'),{detail:controlRejected(error).detail});
   await pause(delay);
   files.unchanged(input.configPath,held);
   delay=Math.min(delay*2,15000);
  }
 }
 files.unchanged(input.configPath,held);
 try{
  need(value&&Object.keys(value).sort().join(',')==='launchPath,projection,sourceRoot','the origin computer answered in an unexpected shape');
  require('../../packages/pipeline-app/src/pipeline-cli-origin-acceptance.cjs').validatePublication(value.projection,value.projection.workflow);
 }catch{throw Error('invalid-projection');}
 process.stdout.write(JSON.stringify(value));
}
function controlRejected(error){
 const rejected=Error('control-rejected');
 rejected.detail=String(error?.message??error).replace(/[\r\n]+/g,' ').slice(0,300);
 return rejected;
}
function publicationTransportUnavailable(error){
 const message=error?.message??'';
 // Set only by the local timer after this fixed read's native handshake.
 return error?.authenticatedPublicationReadTimeout === true ||
   ['ECONNRESET','ECONNREFUSED','EPIPE'].includes(error?.code)||message==='fetch failed'||
   message==='Waiting for the enrolled Pipeline owner inventory'||
   message==='Native connection closed before command acknowledgement'||
   /^Managed-device Realtime request timed out after \d+ms$/.test(message)||
   /^Managed-device (?:transport rejected encrypted request|Realtime request failed) \((?:408|429|5\d\d)\)(?::|$)/.test(message);
}
function assertCleanPublicationSource(input){
  const git=args=>execFileSync('git',args,{cwd:input.root,encoding:'utf8',timeout:15000,maxBuffer:1024**2,stdio:['ignore','pipe','ignore']}).trim();
  need(git(['rev-parse','HEAD'])===input.source&&!git(['status','--porcelain','--untracked-files=normal']),'the build source is not exactly the admitted commit, or it has uncommitted or untracked files');
}
function admitHostStoreReview(input){
 // Reuse the enrolled origin projection, not a legacy grant inferred from
 // environment markers. Every mutation rechecks its live command and approval.
 need(input&&Object.keys(input).sort().join(',')==='packageName,platform,root,source'&&['host-app','desktop-app'].includes(input.packageName)&&input.platform==='mac'&&typeof input.root==='string'&&path.isAbsolute(input.root)&&path.resolve(input.root)===input.root&&/^[a-f0-9]{40}$/.test(input.source),'the Store review request is malformed');
 need(process.platform==='darwin'&&process.arch==='arm64'&&(typeof process.getuid!=='function'||process.getuid()!==0)&&uuid(process.env.AGLIT_PIPELINE_RUN_ID)&&process.env.AGLIT_PIPELINE_SOURCE_COMMIT===input.source&&process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===input.source&&/^[a-f0-9]{64}$/.test(process.env.AGLIT_PIPELINE_CONFIG_REVISION||'')&&process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID===undefined&&process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION===undefined,'this step is not a native Mac Pipeline run for this commit, or it carries release variables it must not');
 const assertSource=()=>assertCleanPublicationSource(input);
 assertSource();
 return remotePublication(input,assertSource,'host-store-review');
}
function supervisedStaging(input){
  need(input&&Object.keys(input).sort().join(',')==='packageName,platform,root,source'&&typeof input.root==='string'&&path.isAbsolute(input.root)&&path.resolve(input.root)===input.root&&/^[a-f0-9]{40}$/.test(input.source)&&['desktop-app','cli'].includes(input.packageName)&&((input.platform==='mac'&&process.platform==='darwin'&&process.arch==='arm64')||(input.platform==='win'&&process.platform==='win32'&&process.arch==='x64')),'the admission request is malformed, or this package or platform cannot publish from this computer');
  need(hasPipelineContext()&&uuid(process.env.AGLIT_PIPELINE_RUN_ID)&&process.env.AGLIT_PIPELINE_SOURCE_COMMIT===input.source&&/^[a-f0-9]{64}$/.test(process.env.AGLIT_PIPELINE_CONFIG_REVISION||'')&&process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===input.source,'the step has no Pipeline run id, commit or config revision for this commit');
  need(process.env.AGLIT_CLI_STAGING_OWNER===undefined&&process.env.AGLIT_CLI_STAGING_PLATFORM===undefined&&process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION===undefined&&(process.env.AGLIT_CLI_STAGING_SOURCE_COMMIT===undefined||process.env.AGLIT_CLI_STAGING_SOURCE_COMMIT===input.source),'the step carries Staging owner, platform or release-authorization variables it must not');
  const assertSource=()=>assertCleanPublicationSource(input);
  assertSource();
  // A runner does not hold the run itself, so this first check is expected to
  // refuse there. Its reason is only printed if asking the origin fails as well.
  let capability,localReason;muted++;
  try{capability=admitPipelinePublication(input,true);}catch(error){if(error.message!==admissionUnavailable)throw error;localReason=error.reason;}finally{muted--;}
  if(!capability){
    try{return remotePublication(input,assertSource);}
    catch(error){if(localReason&&error.message===admissionUnavailable)console.error('Publication admission: this computer does not hold the run itself ('+localReason+'), so the origin computer was asked.');throw error;}
  }
  // Keep the original WeakMap identity used by publisher closure checks.
  const binding=capabilities.get(capability);binding.assertSource=assertSource;
  capability.assertUnchanged();return capability;
}
module.exports={hasPipelineContext,supervisedStaging,admitPipelinePublication,isAdmittedPipelinePublication,assertClosedPublisherAttempts,admitHostStoreReview};

if(require.main===module&&process.argv[2]==='--read-native-publication'){
 // The parent step prints one line per read; a refusal here reaches it as the detail.
 muted++;
 readNativePublication().catch(error=>{
  if(nativePublicationReadFailures.has(error.message))process.stderr.write(error.message+'\n'+(error.detail?'detail: '+error.detail+'\n':''));
  else if(typeof error?.reason==='string')process.stderr.write('detail: '+error.reason+'\n');
  process.exitCode=1;
 });
}
