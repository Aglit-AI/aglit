'use strict';
// A current native command can finish its admitted immutable source while a
// newer Git observation queues. This confers no artifact or signing proof.
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const files=require('./package-receipt-files.cjs');
const local=require('../../packages/pipeline-app/src/device-pipeline-local-execution.cjs');
const {repositoryIdentity}=require('../../packages/pipeline-app/src/device-pipeline-repository.cjs');
const {nativeProcessIdentity}=require('../../packages/pipeline-app/scripts/package-cd-dispatcher.cjs');
const capabilities=new WeakMap();
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const need=value=>{if(!value)throw Error('NPM_RUNTIME_PIPELINE_SOURCE_ADMISSION_UNAVAILABLE');};
const stages=new Set(['deploy:canary','deploy','deploy:verify-canary','deploy:verify-production']);
const stagingStages=new Set(['deploy:staging','deploy:staging-check','deploy:staging-verify']);
const pipelineMarkers=['AGLIT_PIPELINE_RUN_ID','AGLIT_PIPELINE_SOURCE_COMMIT','AGLIT_PIPELINE_CONFIG_REVISION','AGLIT_PIPELINE_RELEASE_AUTHORIZATION'];
function hasPipelineContext(){return pipelineMarkers.some(key=>process.env[key]!==undefined);}
function record(file,maximum=16*1024**2,privateOnly=true){
  files.canonical(file);
  for(let retry=0;retry<3;retry++){
    const before=fs.lstatSync(file,{bigint:true});
    need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1n&&(typeof process.getuid!=='function'||before.uid===BigInt(process.getuid()))&&
      before.size>0n&&before.size<=BigInt(maximum)&&(process.platform==='win32'||!(before.mode&BigInt(privateOnly?0o077:0o022))));
    const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
    try{
      const stamp=s=>[s.dev,s.ino,s.size,s.mode,s.uid,s.nlink,s.mtimeNs,s.ctimeNs].map(String).join(':');
      if(stamp(before)!==stamp(fs.fstatSync(fd,{bigint:true})))continue;
      const body=process.platform==='win32'&&privateOnly?require('./pipeline-windows-private.cjs').heldPrivateBytes(file,maximum):fs.readFileSync(fd);
      if(stamp(before)===stamp(fs.fstatSync(fd,{bigint:true}))&&stamp(before)===stamp(fs.lstatSync(file,{bigint:true})))return JSON.parse(body);
    }finally{fs.closeSync(fd);}
  }
  throw Error('NPM_RUNTIME_PIPELINE_SOURCE_ADMISSION_UNAVAILABLE');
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
  const state=record(path.join(stateRoot,'state.json'));
  need(state.version===1&&state.pipelines&&state.repositories);
  const entries=Object.entries(state.pipelines);need(entries.length<=4096);
  const selected=entries.filter(([,value])=>value.activeRunId===runId);need(selected.length===1);
  const [pipelineId,pipeline]=selected[0];
  need(/^pipeline-[a-f0-9]{32}$/.test(pipelineId)&&pipeline.id===pipelineId&&pipeline.packagePath===packagePath);
  const repository=state.repositories[pipeline.repositoryId];
  need(repository&&repository.branch==='master'&&
    repositoryIdentity(repository.repositoryUrl)==='github.com/aglit-ai/monorepo');
  const run=record(path.join(stateRoot,'runs',pipelineId,runId+'.json'));
  need(run.id===runId&&run.pipelineId===pipelineId&&run.repositoryId===pipeline.repositoryId&&
    run.sourceCommit===source&&run.configRevision===revision&&run.packagePath===packagePath&&
    run.status==='running'&&!run.imported&&!run.historicalOnly&&Array.isArray(run.commands)&&run.commands.length<=4096&&Array.isArray(run.nodes)&&run.nodes.length<=4096);
  const manifest=record(path.join(root,packagePath,'package.json'),1024*1024,false);
  for(const command of run.commands){
    const attempt=command.attempts?.at(-1),node=run.nodes.find(value=>value.key===command.id);
    if(command.status!=='running'||attempt?.status!=='running'||attempt.kind!=='command'||
      attempt.closureConfirmed===true||!uuid(attempt.id)||!node||node.platform!==undefined&&node.platform!==process.platform||!(binding.supervisedStaging?stagingStages:stages).has(node.command))continue;
    if(!node.needs.every(key=>{const previous=run.commands.find(value=>value.id===key);return previous?.status==='succeeded'&&previous.attempts.length>0&&previous.attempts.every(value=>value.closureConfirmed===true);}))continue;
    const directory=path.join(stateRoot,'commands',pipelineId,runId,attempt.id);files.directory(directory,true);
    const launchPath=path.join(directory,'launch.json'),plan=record(launchPath,65536),receipt=record(path.join(directory,'receipt.json'),65536);
    const identity=receipt.supervisorIdentity;
    if(!identity?.birth||identity.pid!==receipt.supervisorPid)continue;
    if(binding.supervisedStaging){
      need(typeof plan.supervisorEntry==='string'&&path.isAbsolute(plan.supervisorEntry)&&/^[a-f0-9]{64}$/.test(plan.supervisorEntrySha256||''));
      files.canonical(plan.supervisorEntry);
      need(require('node:crypto').createHash('sha256').update(fs.readFileSync(plan.supervisorEntry)).digest('hex')===plan.supervisorEntrySha256);
      const observed=require('./package-publication-owner.cjs').assertPipelineSupervisorRole(identity.pid,{executable:process.execPath,entry:plan.supervisorEntry,launchPath});
      need(observed.birth===identity.birth);
    }else if(!ancestor(identity.pid))continue;
    need((binding.supervisedStaging||Number(ps(identity.pid,'uid'))===process.getuid())&&nativeProcessIdentity(identity.pid).birth===identity.birth&&
      receipt.status==='running'&&receipt.closureConfirmed!==true&&receipt.token===attempt.token&&plan.token===attempt.token&&
      plan.runId===runId&&plan.sourceCommit===source&&plan.configRevision===revision&&plan.buildDirectory===root&&
      plan.cwd===path.join(root,packagePath)&&plan.script===node.command&&
      plan.receiptPath===path.join(directory,'receipt.json')&&plan.logPath===path.join(directory,'log.json')&&
      typeof manifest.scripts?.[plan.script]==='string'&&manifest.scripts[plan.script]===run.scriptDefinitions?.[plan.script]);
    if(!binding.supervisedStaging){const commandLine=ps(identity.pid,'command');
      need(/device-pipeline-command\.(?:cjs|js)\s/.test(commandLine)&&commandLine.endsWith(launchPath));}
    need(plan.commandContext?.kind==='local-pipeline'&&plan.commandContext.reference.sha256===configurationSha256&&
      plan.commandContext.sourceCommit===source&&plan.commandContext.packagePath===packagePath&&
      repositoryIdentity(plan.commandContext.repositoryUrl)==='github.com/aglit-ai/monorepo');
    const resolved=local.resolveLocalPipelineContext(plan.commandContext,plan.nativeEnvironment);
    need(fs.realpathSync(process.execPath)===resolved.executable&&
      plan.nativeEnvironment.AGLIT_PACKAGE_CD_STATE_DIRECTORY===path.dirname(stateRoot));
    return {pipelineId,attemptId:attempt.id,supervisorPid:identity.pid,birth:identity.birth};
  }
  throw Error('NPM_RUNTIME_PIPELINE_SOURCE_ADMISSION_UNAVAILABLE');
}
function admitPipelinePublication(input){
  need(input&&Object.keys(input).sort().join(',')==='packageName,platform,root,source'&&
    typeof input.root==='string'&&path.isAbsolute(input.root)&&path.resolve(input.root)===input.root&&/^[a-f0-9]{40}$/.test(input.source));
  const supervisedStaging=arguments[1]===true;
  if(supervisedStaging){
    need(['desktop-app','cli'].includes(input.packageName)&&((input.platform==='mac'&&process.platform==='darwin'&&process.arch==='arm64')||(input.packageName==='desktop-app'&&input.platform==='win'&&process.platform==='win32'&&process.arch==='x64')));
  }else if(input.packageName!=='desktop-app'||input.platform!=='mac'||process.platform!=='darwin'||process.arch!=='arm64'||process.env.AGLIT_PIPELINE_RUN_ID===undefined)return undefined;
  need((typeof process.getuid!=='function'||process.getuid()!==0)&&uuid(process.env.AGLIT_PIPELINE_RUN_ID)&&process.env.AGLIT_PIPELINE_SOURCE_COMMIT===input.source&&/^[a-f0-9]{64}$/.test(process.env.AGLIT_PIPELINE_CONFIG_REVISION||''));
  const configured=local.readLocalPipelineExecution({repositoryUrl:'https://github.com/Aglit-AI/monorepo.git',packagePath:'packages/'+input.packageName,branch:supervisedStaging?'master':'',sourceCommit:input.source});
  if(!configured)return undefined;
  const binding={...input,supervisedStaging,runId:process.env.AGLIT_PIPELINE_RUN_ID,revision:process.env.AGLIT_PIPELINE_CONFIG_REVISION,
    configurationSha256:configured.commandContext.reference.sha256,stateRoot:path.join(configured.nativeEnvironment.AGLIT_PACKAGE_CD_STATE_DIRECTORY,'device')};
  const original=observe(binding);
  const capability=Object.freeze({assertUnchanged(){binding.assertSource?.();const current=observe(binding);need(JSON.stringify(current)===JSON.stringify(original));}});
  capabilities.set(capability,binding);return capability;
}
function closedPublisherAttempts(binding,pipelineId,script,attempts){
  need(Array.isArray(attempts)&&attempts.length>0&&attempts.length<=64);
  for(const attempt of attempts){
    need(uuid(attempt.id)&&attempt.kind==='command'&&attempt.closureConfirmed===true&&['failed','interrupted'].includes(attempt.status));
    const directory=path.join(binding.stateRoot,'commands',pipelineId,binding.runId,attempt.id);
    const launchPath=path.join(directory,'launch.json'),receiptPath=path.join(directory,'receipt.json');
    const launchHeld=files.read(launchPath),receiptHeld=files.read(receiptPath);need(launchHeld&&receiptHeld);
    const launch=JSON.parse(launchHeld.bytes),receipt=JSON.parse(receiptHeld.bytes),identity=receipt.supervisorIdentity;
    need(launch.runId===binding.runId&&launch.sourceCommit===binding.source&&launch.configRevision===binding.revision&&launch.buildDirectory===binding.root&&launch.cwd===path.join(binding.root,'packages/'+binding.packageName)&&launch.script===script&&launch.receiptPath===receiptPath&&launch.logPath===path.join(directory,'log.json')&&launch.commandContext?.kind==='local-pipeline'&&launch.commandContext.reference?.sha256===binding.configurationSha256&&launch.token===attempt.token&&receipt.token===attempt.token&&receipt.status===attempt.status&&receipt.closureConfirmed===true&&receipt.supervisorPid===attempt.supervisorPid&&Number.isSafeInteger(receipt.supervisorPid)&&receipt.supervisorPid>1&&identity?.pid===receipt.supervisorPid&&Number.isFinite(Date.parse(identity.birth))&&receipt.completedAt===attempt.completedAt);
    let birth;if(process.platform==='win32'){need(require('./pipeline-resource-windows-occurrence.cjs').jobProcessesAbsent([launchPath]));}else{try{birth=ps(identity.pid,'lstart');}catch(error){need(error.status===1);}need(birth!==identity.birth);}files.unchanged(launchPath,launchHeld);files.unchanged(receiptPath,receiptHeld);
  }
  return attempts.length;
}
function assertClosedPublisherAttempts(capability){
  const binding=capabilities.get(capability);need(binding);
  const current=observe(binding),run=record(path.join(binding.stateRoot,'runs',current.pipelineId,binding.runId+'.json'));
  const command=run.commands.find(value=>value.attempts?.at(-1)?.id===current.attemptId),node=run.nodes.find(value=>value.key===command?.id);
  need(command&&node&&(binding.supervisedStaging?stagingStages:stages).has(node.command));
  const count=closedPublisherAttempts(binding,current.pipelineId,node.command,command.attempts.slice(0,-1));
  need(JSON.stringify(observe(binding))===JSON.stringify(current));return count;
}
function isAdmittedPipelinePublication(capability,packageName,platform,source){
  const binding=capabilities.get(capability);if(!binding)return false;need(binding.packageName===packageName&&binding.platform===platform&&binding.source===source);
  capability.assertUnchanged();return true;
}
function supervisedStaging(input){
  need(hasPipelineContext()&&uuid(process.env.AGLIT_PIPELINE_RUN_ID)&&process.env.AGLIT_PIPELINE_SOURCE_COMMIT===input.source&&/^[a-f0-9]{64}$/.test(process.env.AGLIT_PIPELINE_CONFIG_REVISION||'')&&process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===input.source);
  need(process.env.AGLIT_CLI_STAGING_OWNER===undefined&&process.env.AGLIT_CLI_STAGING_PLATFORM===undefined&&process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION===undefined&&(process.env.AGLIT_CLI_STAGING_SOURCE_COMMIT===undefined||process.env.AGLIT_CLI_STAGING_SOURCE_COMMIT===input.source));
  const git=args=>execFileSync('git',args,{cwd:input.root,encoding:'utf8',timeout:15000,maxBuffer:1024**2,stdio:['ignore','pipe','ignore']}).trim();
  const assertSource=()=>need(git(['rev-parse','HEAD'])===input.source&&!git(['status','--porcelain','--untracked-files=normal']));
  assertSource();
  const capability=admitPipelinePublication(input,true);need(capability);
  // Keep the original WeakMap identity used by publisher closure checks.
  const binding=capabilities.get(capability);binding.assertSource=assertSource;
  capability.assertUnchanged();return capability;
}
module.exports={hasPipelineContext,supervisedStaging,admitPipelinePublication,isAdmittedPipelinePublication,assertClosedPublisherAttempts};
