'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const {canonicalPackageOwner}=require('./package-cd-dispatcher.cjs');
const {parsePackageCdRecoveryStatus,parsePipelineExecution}=require('../src/package-cd-report.cjs');
const {readNativeCommandClosure}=require('./package-cd-native-command-closure.cjs');
const {legacySpawnFailure,admitLegacySpawnFailure}=require('./package-cd-spawn-failure.cjs');

const commit=/^[a-f0-9]{40}$/;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const instant=value=>typeof value==='string' && Number.isFinite(Date.parse(value));
const samePath=(a,b)=>process.platform==='win32'?path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase():a===b;
const git=(directory,args)=>execFileSync('git',['--no-optional-locks','-c','core.fsmonitor=false','-c','core.untrackedCache=false','-c','diff.autoRefreshIndex=false','-c','maintenance.auto=false','-c','gc.auto=0',...args],{
  cwd:directory,encoding:'utf8',timeout:15000,maxBuffer:65536,stdio:['ignore','pipe','pipe'],
  env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'},
}).trim();
function releaseSignature(config,target) {
  return require('./package-cd.cjs').releaseSignature(config,target);
}
// Parse the old configured plan without authorizing its resumption. A NEW
// source may use a changed current plan only within the same package/root/branch.
function targetForSignature(config,target,signature) {
  let value;try{value=JSON.parse(signature);}catch{throw Error('Original failed command signature unavailable');}
  if(!Array.isArray(value)||value.length<5||value.length>11||value[0]!==target.package||value[1]!==path.resolve(target.directory)||value[2]!==config.branch||
      !Array.isArray(value[3])||!value[3].length||value[3].length>16||new Set(value[3]).size!==value[3].length||value[3].some(stage=>typeof stage!=='string'||stage==='build'||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(stage))||
      !Array.isArray(value[4])||value[4].some(input=>typeof input!=='string'||!/^[A-Za-z0-9._/-]+$/.test(input)||input.startsWith('/')||input.split('/').includes('..')))throw Error('Original failed command plan identity changed');
  const previous={...target,stages:value[3],inputs:value[4]};
  for(const key of ['buildScript','rootScriptScope','nativeBuildInput','macNotaryProfile','pipelinePlan'])delete previous[key];
  let index=5;
  if(typeof value[index]==='string'){
    if(!/^[a-z0-9][a-z0-9:-]*$/.test(value[index]))throw Error('Original build script invalid');
    previous.buildScript=value[index++];
  }
  for(const key of ['rootScriptScope','nativeBuildInput','macNotaryProfile']){
    const item=value[index];
    if(!item||typeof item!=='object'||Array.isArray(item)||!Object.hasOwn(item,key))continue;
    if(Object.keys(item).length!==1)throw Error('Original command plan metadata invalid');
    const field=item[key];
    if(key==='rootScriptScope'&&!['all','inputs'].includes(field)||key==='nativeBuildInput'&&(typeof field!=='string'||!path.isAbsolute(field)||path.resolve(field)!==field||/[\x00-\x1f\x7f]/.test(field)))throw Error('Original command plan metadata invalid');
    if(key==='macNotaryProfile'&&(previous.package!=='packages/desktop-app'||previous.platform!=='darwin'||typeof field!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(field)))throw Error('Original Mac Desktop notarization profile invalid');
    previous[key]=field;index++;
  }
  const policy=value[index];
  if(policy&&typeof policy==='object'&&!Array.isArray(policy)&&['macPublicationSourcePolicy','windowsPublicationSourcePolicy'].some(key=>Object.hasOwn(policy,key))){
    const key=process.platform==='darwin'?'macPublicationSourcePolicy':process.platform==='win32'?'windowsPublicationSourcePolicy':null;
    if(Object.keys(policy).length!==1||key===null||policy[key]!=='finish-admitted'||
       !['packages/desktop-app','packages/host-app'].includes(previous.package))throw Error('Original native source policy invalid');
    previous.pipelinePlan={sourcePolicy:'finish-admitted',steps:[]};index++;
  }
  const commands=value[index];
  if(commands&&typeof commands==='object'&&!Array.isArray(commands)&&Object.hasOwn(commands,'pipelineCommands')){
    const steps=commands.pipelineCommands,ids=['build',...previous.stages];
    if(Object.keys(commands).length!==1||!Array.isArray(steps)||steps.length!==ids.length)throw Error('Original pipeline command plan invalid');
    for(let i=0;i<steps.length;i++){
      const step=steps[i];
      if(!step||typeof step!=='object'||Array.isArray(step)||Object.keys(step).some(key=>!['id','name','script','employeeId','platform'].includes(key))||
         step.id!==ids[i]||typeof step.name!=='string'||!step.name.trim()||step.name.length>160||/[\x00-\x1f\x7f]/.test(step.name)||
         typeof step.script!=='string'||!/^[a-z0-9][a-z0-9:-]{0,127}$/.test(step.script)||i===0&&step.script!==(previous.buildScript??'build'))throw Error('Original pipeline command metadata invalid');
      if(Object.hasOwn(step,'employeeId')||Object.hasOwn(step,'platform')){
        if(previous.package!=='packages/host-app'||!['darwin','win32'].includes(step.platform)||step.platform!==process.platform||
           !['verify-canary','verify-production'].includes(step.id)||step.script!=='deploy:'+step.id||
           typeof step.employeeId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(step.employeeId))throw Error('Original selected employee command invalid');
      }
    }
    previous.pipelinePlan={...previous.pipelinePlan,steps};index++;
  }
  if(index!==value.length||releaseSignature(config,previous)!==signature)throw Error('Original failed command signature is not canonical');
  return previous;
}
// A disabled gate can pause an already failed Host command without erasing its
// failure. This classification grants no succession: all native predecessor,
// original state/signature, recovery and new-source checks still run below.
function pausedClosedCommandFailure(config,target,state) {
  if(!state||typeof state!=='object'||Array.isArray(state)||!config||!target||process.platform!=='darwin'||target.package!=='packages/host-app'||target.platform&&target.platform!=='darwin'||
      state.id!==target.id||state.package!==target.package||state.phase!=='paused'||state.failureCommandClosed!==true||
      state.nativeClosureUnconfirmed!==undefined&&state.nativeClosureUnconfirmed!==false||
      typeof state.error!=='string'||!state.error||!instant(state.failedAt)||!instant(state.startedAt)||
      !commit.test(state.sha||'')||typeof state.stage!=='string'||state.stage==='build')return false;
  try {
    const execution=parsePipelineExecution(state.execution),latest=execution.attempts.at(-1);
    return execution.run.sourceCommit===state.sha&&execution.run.pipelineId===(config.report?.runner||'agle')+':'+target.id&&
      execution.run.status==='paused'&&execution.attemptsTruncated===false&&
      latest?.stepId===state.stage&&latest.status==='blocked'&&latest.signal===null&&
      Number.isInteger(latest.exitCode)&&latest.exitCode>0&&latest.exitCode<=255&&
      instant(latest.startedAt)&&instant(latest.completedAt)&&
      Date.parse(state.startedAt)<=Date.parse(latest.startedAt)&&Date.parse(latest.completedAt)<=Date.parse(state.failedAt)&&
      execution.attempts.slice(0,-1).every(attempt=>['succeeded','blocked'].includes(attempt.status)&&
        instant(attempt.completedAt)&&Date.parse(attempt.completedAt)<=Date.parse(latest.startedAt));
  } catch { return false; }
}

function recoveryClosed(state, assertRecoveryClosed) {
  if (state.recovery===undefined) return true;
  const recovery=parsePackageCdRecoveryStatus(state.recovery);
  const terminal=recovery.status==='completed' || recovery.status==='blocked';
  if(terminal && Date.parse(recovery.completedAt)>=Date.parse(state.failedAt))return true;
  // A completed Retry can precede a later command's independent failure. Its
  // report remains historical; only the original journal may discharge it.
  if(recovery.status!=='completed' || typeof assertRecoveryClosed!=='function')return false;
  assertRecoveryClosed(recovery,state.sha);
  return true;
}
// A partial or foreign file is preserved. Only a byte-identical, privately held
// archive is idempotent; no rewrite, rename, unlink or repair is authorized here.
function exclusiveOrSame(file,bytes) {
  const existing=files.read(file);
  if (existing) {
    if (!existing.bytes.equals(bytes)) throw Error('Closed command archive differs; preserve the original evidence');
    return existing;
  }
  let descriptor;
  try { descriptor=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),0o600); }
  catch(error) {
    if (error.code!=='EEXIST') throw error;
    const raced=files.read(file);
    if (!raced?.bytes.equals(bytes)) throw Error('Closed command archive ownership changed');
    return raced;
  }
  try { fs.writeFileSync(descriptor,bytes);fs.fsyncSync(descriptor); }
  finally { fs.closeSync(descriptor); }
  files.syncDirectory(path.dirname(file));
  const saved=files.read(file);
  if (!saved?.bytes.equals(bytes)) throw Error('Closed command archive bytes changed');
  return saved;
}

// Current-source custody for a NEW Host cycle, not proof of how an older
// failed checkout advanced. Ordinary release still fetches/FFs the exact head.
function currentHostSource(directory) {
  const directoryIdentity=file=>{
    files.directory(file);const s=fs.lstatSync(file,{bigint:true});
    return[s.dev,s.ino,s.mode,s.uid,s.gid,s.birthtimeNs].map(String);
  };
  const gitDirectory=git(directory,['rev-parse','--absolute-git-dir']);
  const root=directoryIdentity(directory),repository=directoryIdentity(gitDirectory);
  const control=name=>{
    const file=path.join(gitDirectory,name);files.canonical(file);
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    try{
      const before=fs.fstatSync(fd,{bigint:true}),stamp=s=>[s.dev,s.ino,s.mode,s.uid,s.gid,s.nlink,s.size,s.birthtimeNs,s.mtimeNs,s.ctimeNs].map(String).join(':');
      if(!before.isFile()||before.nlink!==1n||before.uid!==BigInt(process.getuid())||before.mode&0o022n||before.size<=0n||before.size>32n*1024n*1024n)throw Error('Owned current Host Git control required');
      const hash=require('node:crypto').createHash('sha256'),buffer=Buffer.alloc(1024*1024),deadline=Date.now()+5000;let size=0,count;
      while((count=fs.readSync(fd,buffer,0,buffer.length,null))){if(Date.now()>deadline)throw Error('Current Host Git control budget exceeded');hash.update(buffer.subarray(0,count));size+=count;}
      if(BigInt(size)!==before.size||stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(before)||stamp(fs.lstatSync(file,{bigint:true}))!==stamp(before))throw Error('Current Host Git control changed');
      return{name,stamp:stamp(before),sha256:hash.digest('hex')};
    }finally{fs.closeSync(fd);}
  };
  const controls=['HEAD','index'].map(control);
  if(JSON.stringify(root)!==JSON.stringify(directoryIdentity(directory))||JSON.stringify(repository)!==JSON.stringify(directoryIdentity(gitDirectory)))throw Error('Current Host source owner changed');
  return{directory,root,gitDirectory,repository,controls};
}

/** Preserve a target's closed command failure before a NEW source cycle.
 * Call only after fresh build-gate/capacity and matching-Retry checks. Native
 * callbacks close over the actual held package lane/serial runner and recovery
 * journal; caller-supplied IDs, a missing PID or a state marker alone grant none.
 * nextSource is a candidate from native integrated-head admission. This archive
 * is NOT ancestry or publication proof: the ordinary release must still perform
 * its exact watched fetch/fast-forward and verify the resulting admitted SHA. */
async function preserveClosedCommandFailure({config,target,stateFile,nextSource,assertClosedCommandPredecessor,assertCurrentTargetPreparation,serialOwner,assertRecoveryClosed,nativeInputCycle}) {
  if (!['darwin','win32'].includes(process.platform) || config.branch!=='master' || target.platform && target.platform!==process.platform ||
      !commit.test(nextSource||'')) return false;
  if (typeof target.id!=='string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(target.id) || !path.isAbsolute(config.stateDirectory) ||
      !path.isAbsolute(target.directory) || typeof stateFile!=='string' || !path.isAbsolute(stateFile)) throw Error('Original ordinary target state required');
  const sourceLayout=require('./package-cd-build-source.cjs'),attempt=path.dirname(stateFile),occurrence=path.basename(attempt);
  const originalAttempt=uuid.test(occurrence)&&samePath(attempt,sourceLayout.attemptRoot(config.stateDirectory,target.id,occurrence));
  const reusable=originalAttempt?sourceLayout.readSourceLayout(config.stateDirectory,target.id,occurrence):undefined;
  const completedAttempt=process.platform==='darwin' && originalAttempt && path.basename(stateFile)==='state.json' &&
    (samePath(target.directory,path.join(attempt,'source')) || reusable && samePath(target.directory,reusable.directory));
  // A completed first recovery intent later runs ordinary CD in its own source.
  // Its caller must first verify that completed record's retained bindings.
  if (!samePath(stateFile,path.join(config.stateDirectory,target.id+'.json')) && !completedAttempt) throw Error('Original ordinary target state path required');
  files.directory(config.stateDirectory,true);
  files.directory(target.directory);
  const original=files.read(stateFile);
  if (!original) throw Error('Original failed command state unavailable');
  const state=JSON.parse(original.bytes);
  if(typeof state.signature!=='string')return false;
  const inputCycle=nativeInputCycle?require('./package-cd-host-native-input-cycle.cjs').admission(nativeInputCycle,{config,target,stateFile,nextSource}):null;
  const previousTarget=inputCycle?inputCycle.previousTarget:targetForSignature(config,target,state.signature);
  const stageIndex=previousTarget.stages.indexOf(state.stage);
  const completed=state.stage==='build'?[]:stageIndex>=0?previousTarget.stages.slice(0,stageIndex):undefined;
  const historicalHost=process.platform==='darwin'&&target.package==='packages/host-app'&&state.failureCommandClosed===false;
  const historicalSpawn=process.platform==='darwin'&&legacySpawnFailure(state);
  const reconciledNativeClosure=readNativeCommandClosure(config,target,state,original);
  if (!(['build-failed','attention','waiting'].includes(state.phase)||pausedClosedCommandFailure(config,previousTarget,state)) || !completed ||
      JSON.stringify(state.completedStages)!==JSON.stringify(completed) || typeof state.error!=='string' || !state.error ||
      state.failureCommandClosed!==true&&!historicalHost&&!historicalSpawn&&!reconciledNativeClosure || state.nativeClosureUnconfirmed===true || state.id!==target.id || state.package!==target.package ||
      !commit.test(state.sha||'') || state.sha===nextSource&&!inputCycle || !instant(state.startedAt) || !instant(state.failedAt) ||
      Date.parse(state.startedAt)>Date.parse(state.failedAt) || state.capacityBeforeFetch===true ||
      state.legacyPublicationSettlement!==undefined || state.legacyStageMigrationRequired===true || !recoveryClosed(state,assertRecoveryClosed)) return false;
  const signature=releaseSignature(config,target);
  if (typeof assertRecoveryClosed!=='function') throw Error('Original failed command configuration and recovery custody required');
  const owner=canonicalPackageOwner(target);
  let originalPredecessor;
  function nativeClosure() {
    assertRecoveryClosed();
    if(!recoveryClosed(state,assertRecoveryClosed))throw Error('Original recovery custody changed');
    if (process.platform==='win32') {
      if (typeof serialOwner!=='function' || serialOwner()!==true) throw Error('Original exclusive Windows runner required');
      return {kind:'original-exclusive-serial-runner-v1',platform:'win32',sourceCommit:state.sha,failedAt:state.failedAt,failureCommandClosed:true};
    }
    if (typeof assertClosedCommandPredecessor!=='function') throw Error('Original package lane predecessor required');
    const previous=assertClosedCommandPredecessor(state.sha,target.id,state.failedAt);
    const admittedSource=previous?.target_source_commit??previous?.source_commit;
    if (!previous || previous.owner!==owner || previous.target_id!==target.id || previous.status!=='closed' || admittedSource!==state.sha || previous.successor_source!==nextSource ||
        previous.exit_signal!==null || !Number.isSafeInteger(previous.worker_pid) || previous.worker_pid<2 || typeof previous.worker_birth!=='string' || !previous.worker_birth ||
        !previous.closed_predecessors || typeof previous.closed_predecessors!=='object' || Array.isArray(previous.closed_predecessors) ||
        Object.keys(previous.closed_predecessors).sort().join(',')!=='count,sha256' || !Number.isSafeInteger(previous.closed_predecessors.count) || previous.closed_predecessors.count<0 ||
        !/^[a-f0-9]{64}$/.test(previous.closed_predecessors.sha256||'') || !instant(previous.created_at) || !instant(previous.finished_at) ||
        Date.parse(previous.created_at)>Date.parse(state.failedAt) || Date.parse(state.failedAt)>Date.parse(previous.finished_at)) throw Error('Exact failed command closure required');
    originalPredecessor=previous;
    reconciledNativeClosure?.(previous);
    return {kind:'package-dispatch-closed-v1',id:previous.id,owner,targetId:target.id,sourceCommit:admittedSource,packageSourceCommit:previous.source_commit,
      sourceEvidence:previous.target_source_evidence,sourceObservedAt:previous.target_source_observed_at,createdAt:previous.created_at,finishedAt:previous.finished_at,
      worker:{pid:previous.worker_pid,birth:previous.worker_birth,exitCode:previous.exit_code},closedPredecessors:previous.closed_predecessors};
  }
  function sourceUnchanged(inspectSource=true) {
    inputCycle?.assertUnchanged();
    if (inspectSource && (!samePath(git(target.directory,['rev-parse','--show-toplevel']),target.directory) || git(target.directory,['rev-parse','HEAD'])!==preparedSourceCommit ||
        git(target.directory,['status','--porcelain','--untracked-files=normal']))) throw Error('Closed failed command source changed');
    if(currentSourcePreparation){
      if(JSON.stringify(assertCurrentTargetPreparation(target.id,nextSource))!==JSON.stringify(currentSourcePreparation.worker))throw Error('Current Host native preparation changed');
      if(inspectSource&&JSON.stringify(currentHostSource(target.directory))!==JSON.stringify(currentSourcePreparation.source))throw Error('Current Host source preparation changed');
    }
    files.unchanged(stateFile,original);
    for(const row of sourceCustodyFiles)files.unchanged(row.file,row.original);
  }
  const predecessor=nativeClosure();
  const preparationProof=()=>historicalSpawn?admitLegacySpawnFailure({config,target:previousTarget,state,predecessor:originalPredecessor}):historicalHost?require('./package-cd-host-prepackage-failure.cjs').admitHostPrePackageFailure({config,target:previousTarget,state,predecessor:originalPredecessor}):null;
  const prePackageFailure=preparationProof();
  if(historicalHost&&!prePackageFailure)return false;
  let preparedSourceCommit=state.sha,sourceCustody,currentSourcePreparation;
  const sourceCustodyFiles=[];
  const receiptValue=(stateSha256,candidate,custody,prepared)=>({kind:inputCycle?'aglit-closed-host-native-input-successor-v1':currentSourcePreparation?'aglit-closed-host-current-source-successor-v1':custody?'aglit-closed-windows-integrated-command-successor-v1':historicalSpawn?'aglit-closed-spawn-failure-successor-v1':prePackageFailure?'aglit-closed-host-prepackage-successor-v1':'aglit-closed-command-successor-v1',targetId:target.id,package:target.package,sourceCommit:state.sha,
    stage:state.stage,failedAt:state.failedAt,previousSignature:state.signature,signature,stateFile,stateSha256,nextSource:candidate,integration:inputCycle?'same-source-new-native-input-build-cycle':currentSourcePreparation?'new-cycle-normal-exact-fetch-and-fast-forward':'requires-normal-exact-fetch-and-fast-forward',predecessor,...(inputCycle?{nativeInputCycle:inputCycle.proof}:{}),...(prePackageFailure?{prePackageFailure}:{}),...(custody?{preparedSourceCommit:prepared,sourceCustody:custody}:{}),...(currentSourcePreparation?{preparedSourceCommit,currentSourcePreparation}:{})});
  // A closed serial tick can FF and then fail before saving the new occurrence.
  // Only its existing private pre-FF admission can witness that later HEAD.
  if(process.platform==='win32'&&samePath(stateFile,path.join(config.stateDirectory,target.id+'.json'))&&git(target.directory,['rev-parse','HEAD'])!==state.sha){
    const integrated=git(target.directory,['rev-parse','HEAD']),parent=path.join(config.stateDirectory,'recovery','closed-commands',target.id);
    const sameFailure=archived=>{
      const keys=value=>Object.keys(value).filter(key=>key!=='gateObservations').sort();
      return JSON.stringify(keys(archived))===JSON.stringify(keys(state))&&keys(state).every(key=>JSON.stringify(archived[key])===JSON.stringify(state[key]));
    };
    const readPair=(archiveFile,admissionFile,otherOccurrence=false)=>{
      if(path.dirname(archiveFile)!==path.dirname(admissionFile)||path.basename(archiveFile)!=='failed-state.json'||path.dirname(path.dirname(archiveFile))!==parent)throw Error('Original integrated source archive path changed');
      const archived=files.read(archiveFile),admitted=files.read(admissionFile);if(!archived||!admitted)throw Error('Original integrated source archive missing');
      const saved=JSON.parse(archived.bytes),record=JSON.parse(admitted.bytes),fingerprint=files.hash(Buffer.from(JSON.stringify([target.id,state.sha,state.stage,state.failedAt,archived.sha256,signature])));
      if(otherOccurrence&&typeof saved.id==='string'&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(saved.id)&&commit.test(saved.sha||'')&&typeof saved.stage==='string'&&instant(saved.failedAt)&&['id','sha','stage','failedAt'].some(key=>saved[key]!==state[key]))return undefined;
      if(!sameFailure(saved)||path.basename(path.dirname(archiveFile))!==fingerprint||!commit.test(record.nextSource||'')||path.basename(admissionFile)!==record.nextSource+'.'+admitted.sha256+'.json')throw Error('Original integrated source archive changed');
      return{archiveFile,admissionFile,archived,admitted,record};
    };
    files.directory(parent,true);
    const directories=fs.readdirSync(parent);if(directories.length>256)throw Error('Bounded closed-command archive lookup required');
    for(const name of directories.sort()){
      if(!/^[a-f0-9]{64}$/.test(name))throw Error('Unknown closed-command archive directory');
      const directory=path.join(parent,name);files.directory(directory,true);
      const names=fs.readdirSync(directory);if(names.length>256)throw Error('Bounded closed-command admission lookup required');
      for(const leaf of names.filter(name=>name.startsWith(integrated+'.')&&/^[a-f0-9]{40}\.[a-f0-9]{64}\.json$/.test(name)).sort()){
        const pair=readPair(path.join(directory,'failed-state.json'),path.join(directory,leaf),true);if(!pair)continue;
        let witness=pair;
        if(pair.record.kind==='aglit-closed-windows-integrated-command-successor-v1'){
          const proof=pair.record.sourceCustody;
          if(!proof||Object.keys(proof).sort().join(',')!=='admissionFile,admissionSha256,archiveFile,archiveSha256,integratedSource'||!commit.test(proof.integratedSource||'')||!commit.test(pair.record.preparedSourceCommit||''))throw Error('Original integrated source witness invalid');
          witness=readPair(proof.archiveFile,proof.admissionFile);
          if(witness.archived.sha256!==proof.archiveSha256||witness.admitted.sha256!==proof.admissionSha256||witness.record.nextSource!==proof.integratedSource)throw Error('Original integrated source witness changed');
          git(target.directory,['merge-base','--is-ancestor',proof.integratedSource,pair.record.preparedSourceCommit]);
          git(target.directory,['merge-base','--is-ancestor',pair.record.preparedSourceCommit,integrated]);
          if(!pair.admitted.bytes.equals(Buffer.from(JSON.stringify(receiptValue(pair.archived.sha256,integrated,proof,pair.record.preparedSourceCommit))+'\n')))throw Error('Original integrated source admission changed');
        }
        if(!witness.admitted.bytes.equals(Buffer.from(JSON.stringify(receiptValue(witness.archived.sha256,witness.record.nextSource))+'\n')))throw Error('Original pre-FF source admission changed');
        git(target.directory,['merge-base','--is-ancestor',state.sha,witness.record.nextSource]);
        git(target.directory,['merge-base','--is-ancestor',witness.record.nextSource,integrated]);
        git(target.directory,['merge-base','--is-ancestor',integrated,nextSource]);
        sourceCustody={archiveFile:witness.archiveFile,archiveSha256:witness.archived.sha256,admissionFile:witness.admissionFile,admissionSha256:witness.admitted.sha256,integratedSource:witness.record.nextSource};
        for(const value of new Set([pair,witness]))sourceCustodyFiles.push({file:value.archiveFile,original:value.archived},{file:value.admissionFile,original:value.admitted});
        preparedSourceCommit=integrated;break;
      }
      if(sourceCustody)break;
    }
    if(!sourceCustody)throw Error('Original pre-FF source custody unavailable');
  }
  // Installed Host/controller sources can advance under their own custody
  // before this target runs again. Preserve the real old failure, then admit
  // the CURRENT clean source under a new worker; never invent the missing FF.
  if(process.platform==='darwin'&&target.package==='packages/host-app'&&state.failureCommandClosed===true&&!historicalSpawn&&!prePackageFailure&&
      samePath(stateFile,path.join(config.stateDirectory,target.id+'.json'))&&git(target.directory,['rev-parse','HEAD'])!==state.sha){
    if(typeof assertCurrentTargetPreparation!=='function')throw Error('Current native Host source custody required');
    preparedSourceCommit=git(target.directory,['rev-parse','HEAD']);
    if(!commit.test(preparedSourceCommit))throw Error('Complete current Host source required');
    // This ancestry authorizes only the FUTURE normal FF, never an old one.
    git(target.directory,['merge-base','--is-ancestor',preparedSourceCommit,nextSource]);
    const worker=assertCurrentTargetPreparation(target.id,nextSource);
    if(worker?.kind!=='package-dispatch-current-host-preparation-v1'||worker.owner!==owner||worker.targetId!==target.id||worker.sourceCommit!==nextSource||
        !uuid.test(worker.attemptId||'')||worker.worker?.pid!==process.pid||typeof worker.worker.birth!=='string'||!worker.worker.birth||!instant(worker.createdAt))throw Error('Exact current Host worker required');
    currentSourcePreparation={worker,source:currentHostSource(target.directory)};
  }
  sourceUnchanged();
  const fingerprint=files.hash(Buffer.from(JSON.stringify([target.id,state.sha,state.stage,state.failedAt,original.sha256,signature])));
  const root=path.join(config.stateDirectory,'recovery','closed-commands',target.id,fingerprint);
  for (const directory of [path.dirname(path.dirname(path.dirname(root))),path.dirname(path.dirname(root)),path.dirname(root),root]) {
    if(directory===path.join(config.stateDirectory,'recovery')){
      // Existing recovery consumers share this owned parent. Its children and
      // receipts remain private inside the already-private state directory.
      try{fs.mkdirSync(directory,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
      files.directory(directory);
    }else await files.privateDirectory(directory);
    files.syncDirectory(path.dirname(directory));
  }
  // Different newer candidates retain separate admissions of the SAME exact
  // archived failure. Stable predecessor fields permit byte-identical restarts.
  const receipt=Buffer.from(JSON.stringify(receiptValue(original.sha256,nextSource,sourceCustody,preparedSourceCommit))+'\n');
  if (receipt.length>65536) throw Error('Bounded closed command archive required');
  const stateArchive=path.join(root,'failed-state.json'),admissionArchive=path.join(root,nextSource+'.'+files.hash(receipt)+'.json');
  let archivedState,archivedAdmission;
  const assertUnchanged=(inspectSource=true)=>{
    if (JSON.stringify(nativeClosure())!==JSON.stringify(predecessor)) throw Error('Closed command predecessor changed');
    // The original-source proof is archived before the authorized fast-forward.
    // Afterwards the caller checks the exact newly admitted SHA, while native
    // lane/predecessor and immutable original state/archive custody stay live.
    if(inspectSource&&prePackageFailure&&JSON.stringify(preparationProof())!==JSON.stringify(prePackageFailure))throw Error('Historical Host pre-package proof changed');
    sourceUnchanged(inspectSource);
    if(archivedState)files.unchanged(stateArchive,archivedState);
    if(archivedAdmission)files.unchanged(admissionArchive,archivedAdmission);
  };
  assertUnchanged();
  archivedState=exclusiveOrSame(stateArchive,original.bytes);
  archivedAdmission=exclusiveOrSame(admissionArchive,receipt);
  assertUnchanged();
  files.unchanged(stateArchive,archivedState);files.unchanged(admissionArchive,archivedAdmission);
  return {nextSource,stateFile,stateSha256:original.sha256,signature,previousSignature:state.signature,sourceCommit:state.sha,stage:state.stage,failedAt:state.failedAt,
    archiveFile:stateArchive,archiveSha256:archivedState.sha256,admissionFile:admissionArchive,admissionSha256:archivedAdmission.sha256,nativeClosure:predecessor,...(sourceCustody?{preparedSourceCommit,sourceCustody}:{}),...(currentSourcePreparation?{preparedSourceCommit,currentSourcePreparation}:{}),assertUnchanged};
}
module.exports={preserveClosedCommandFailure,targetForSignature,pausedClosedCommandFailure};
