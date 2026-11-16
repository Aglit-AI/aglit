'use strict';
// Private device-owned transfer protocol. Recovery consumes native producer exit
// evidence over the existing authorized SSH path; it never accepts a candidate.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const stagingCli='node ../cli/bin/aglit.cjs server deploy staging --apply';
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/,hex=/^[a-f0-9]{64}$/;
const need=(value,message='Staging transfer custody differs')=>{if(!value)throw Error(message);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function canonical(file){
 need(path.isAbsolute(file));for(let p=file;;p=path.dirname(p)){
  try{const s=fs.lstatSync(p);need(!s.isSymbolicLink());}catch(e){if(e.code!=='ENOENT')throw e;}
  if(p===path.dirname(p))break;
 }
}
function read(file){
 canonical(file);const s=fs.lstatSync(file);
 need(s.isFile()&&s.nlink===1&&s.uid===process.getuid()&&!(s.mode&0o077)&&s.size<=8*1024*1024);
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const b=fs.readFileSync(fd),after=fs.fstatSync(fd),last=fs.lstatSync(file);
  need(s.ino===after.ino&&s.ino===last.ino&&s.size===b.length&&s.mtimeMs===after.mtimeMs&&s.mtimeMs===last.mtimeMs);
  return {bytes:b,value:JSON.parse(b),sha256:sha(b)};
 }finally{fs.closeSync(fd);}
}
function directory(dir,create=false){
 canonical(dir);if(create)try{fs.mkdirSync(dir,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
 const s=fs.lstatSync(dir);need(s.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o077));return dir;
}
function syncDirectory(dir){const fd=fs.openSync(dir,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function exclusive(file,value){
 canonical(file);const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
 try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 const parent=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}
}
function producerShape(p){
 need(p&&Object.keys(p).sort().join(',')==='attemptId,configRevision,deviceId,launchSha256,pipelineId,runId,script,sourceSha,supervisorIdentity,tokenSha256');
 need(uuid.test(p.attemptId)&&uuid.test(p.runId)&&uuid.test(p.deviceId)&&hex.test(p.tokenSha256)&&
  /^pipeline-[a-f0-9]{32}$/.test(p.pipelineId)&&/^[a-f0-9]{40}$/.test(p.sourceSha)&&hex.test(p.configRevision)&&hex.test(p.launchSha256)&&
  ['deploy','deploy:staging','deploy:staging:artifact',stagingCli].includes(p.script)&&Number.isSafeInteger(p.supervisorIdentity?.pid)&&p.supervisorIdentity.pid>1&&
  typeof p.supervisorIdentity.birth==='string'&&p.supervisorIdentity.birth.length>0&&p.supervisorIdentity.birth.length<100);
 return p;
}
function nativeProducer(stateRoot,pipelineId,runId,attemptId,closed=false){
 need(/^pipeline-[a-f0-9]{32}$/.test(pipelineId)&&uuid.test(runId)&&uuid.test(attemptId));
 directory(stateRoot);
 const at=path.join(stateRoot,'commands',pipelineId,runId,attemptId);
 if(!fs.existsSync(at))return externalProducer(stateRoot,attemptId,runId,closed,undefined,pipelineId);
 const launch=read(path.join(at,'launch.json')),receipt=read(path.join(at,'receipt.json'));
 const run=read(path.join(stateRoot,'runs',pipelineId,runId+'.json')).value,plan=launch.value,exit=receipt.value;
 const command=run.commands?.find(c=>c.attempts?.some(a=>a.id===attemptId)),attempt=command?.attempts.find(a=>a.id===attemptId);
 const node=run.nodes.find(n=>n.key===command?.key);
 need(run.id===runId&&run.pipelineId===pipelineId&&attempt&&attempt.kind==='command'&&plan.runId===runId&&
  plan.sourceCommit===run.sourceCommit&&plan.configRevision===run.configRevision&&plan.script===node?.command&&plan.shellCommand===node?.shellCommand&&
  plan.receiptPath===path.join(at,'receipt.json')&&plan.stateDirectory===stateRoot&&
  uuid.test(exit.token)&&plan.token===exit.token&&attempt.token===exit.token&&attempt.supervisorPid===exit.supervisorPid&&exit.supervisorIdentity?.pid===exit.supervisorPid);
 return attestProducer({pipelineId,runId,attemptId,deviceId:attempt.notificationScope?.deviceId},attempt,launch,receipt,closed);
}

function externalProducer(stateRoot,attemptId,runId,closed=false,expectedDirectory,expectedPipelineId){
 need(uuid.test(attemptId)&&uuid.test(runId),'Original remote Pipeline attempt required');
 directory(stateRoot);
 const row=read(path.join(stateRoot,'external','receipts',attemptId+'.json')).value;
 const parent=path.join(stateRoot,'external','commands',attemptId);
 const at=row.attemptDirectory;
 need(typeof at==='string'&&path.dirname(at)===parent&&uuid.test(path.basename(at))&&
  (!expectedDirectory||at===expectedDirectory),'Original remote Pipeline command directory differs');
 const launch=read(path.join(at,'launch.json')),receipt=read(path.join(at,'receipt.json'));
 const plan=launch.value,exit=receipt.value;
 const request=row.request;
 need(row.id===attemptId&&row.kind==='command'&&row.runId===runId&&
  (!expectedPipelineId||row.pipelineId===expectedPipelineId)&&uuid.test(row.sourceAttemptId)&&
  row.verified?.targetDeviceId===row.targetDeviceId&&row.verified?.sourceDeviceId===row.sourceDeviceId&&
  request&&row.requestSha256===sha(JSON.stringify(request))&&
  ['authorizationId','pipelineId','runId','sourceAttemptId','nodeKey','sourceCommit','configRevision','kind','command','scriptSha256'].every(key=>row[key]===request[key])&&
  plan.stateDirectory===stateRoot&&plan.receiptPath===path.join(at,'receipt.json')&&plan.runId===runId&&
  plan.sourceCommit===row.sourceCommit&&plan.configRevision===row.configRevision&&plan.script===row.command&&
  (plan.script!=='exec'||typeof plan.shellCommand==='string'&&sha(plan.shellCommand)===row.scriptSha256)&&
  uuid.test(row.token)&&plan.token===row.token&&exit.token===row.token&&row.executionStarted===true&&
  exit.supervisorIdentity?.pid===exit.supervisorPid,'Original remote Pipeline producer binding differs');
 return attestProducer({pipelineId:row.pipelineId,runId,attemptId,deviceId:row.targetDeviceId},row,launch,receipt,closed);
}

function attestProducer(identity,attempt,launch,receipt,closed){
 const plan=launch.value,exit=receipt.value;
 if(plan.script==='exec')need(plan.shellCommand===stagingCli,'Exact staging CLI command required');
 const producer=producerShape({...identity,sourceSha:plan.sourceCommit,configRevision:plan.configRevision,
  script:plan.script==='exec'?plan.shellCommand:plan.script,launchSha256:launch.sha256,tokenSha256:sha(exit.token),supervisorIdentity:exit.supervisorIdentity});
 if(closed){
  need(attempt.closureConfirmed===true&&exit.closureConfirmed===true&&attempt.status==='failed'&&exit.status==='failed'&&
   Number.isInteger(exit.exitCode)&&exit.exitCode!==0&&attempt.exitCode===exit.exitCode&&
   typeof exit.completedAt==='string'&&Number.isFinite(Date.parse(exit.completedAt))&&attempt.completedAt===exit.completedAt,
   'Original failed native producer exit is not confirmed');
  return {kind:'staging-native-exit-v1',producer,receiptSha256:receipt.sha256,exitCode:exit.exitCode,completedAt:exit.completedAt};
 }
 need(attempt.status==='running'&&exit.status==='running'&&exit.executionStarted===true,'Original running native producer required');
 return producer;
}
function currentProducer(sourceSha,env=process.env){
 const state=env.AGLIT_PACKAGE_CD_STATE_DIRECTORY,result=env.AGLIT_PIPELINE_RESULT_FILE;
 need(typeof state==='string'&&typeof result==='string'&&path.isAbsolute(state)&&path.isAbsolute(result),'Native Pipeline transfer context required');
 const at=path.dirname(result),runId=env.AGLIT_PIPELINE_RUN_ID;
 const parts=path.relative(state,at).split(path.sep);
 need(parts.length===4&&path.basename(result)==='command-result.json','Original Pipeline command result path required');
 let producer;
 if(parts[0]==='external'&&parts[1]==='commands'){
  producer=externalProducer(state,parts[2],runId,false,at);
 }else{
  need(parts[0]==='commands'&&parts[2]===runId&&fs.existsSync(at),'Original Pipeline command result path differs');
  producer=nativeProducer(state,...parts.slice(1));
 }
 need(producer.sourceSha===sourceSha&&producer.sourceSha===env.AGLIT_PIPELINE_SOURCE_COMMIT&&producer.configRevision===env.AGLIT_PIPELINE_CONFIG_REVISION);
 return producer;
}
function createCustody({hardwareUuid,processIdentity}={}){
 hardwareUuid??=()=>require('node:child_process').execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8'}).match(/"IOPlatformUUID" = "([A-F0-9-]+)"/)?.[1];
 processIdentity??=()=>({pid:process.pid,birth:require('node:child_process').execFileSync('/bin/ps',['-p',String(process.pid),'-o','lstart='],{encoding:'utf8'}).trim()});
 function host(state){directory(state);need(read(path.join(state,'host.json')).value.hardwareUuid===hardwareUuid(),'Original staging hardware identity differs');}
 function identity(state){host(state);return {hardwareUuid:hardwareUuid()};}
 function binding(value){
  need(value&&Object.keys(value).sort().join(',')==='artifactSha256,owner,producer,receiverHardwareUuid,sourceSha,version'&&value.version===1&&uuid.test(value.owner)&&hex.test(value.artifactSha256)&&typeof value.receiverHardwareUuid==='string'&&/^[A-Z0-9-]{1,100}$/.test(value.receiverHardwareUuid));
  producerShape(value.producer);need(value.sourceSha===value.producer.sourceSha);return value;
 }
 function load(state,owner,hash,root=path.join(state,'transfer.lock')){
  host(state);directory(root);let saved;
  try{saved=read(path.join(root,'reservation/binding.json'));}catch(e){if(e.code==='ENOENT')throw Error('Legacy transfer lacks immutable producer ownership attestation');throw e;}
  binding(saved.value);need(saved.value.receiverHardwareUuid===hardwareUuid()&&saved.value.owner===owner&&saved.sha256===hash);
  for(const [name,value] of [['source',saved.value.sourceSha],['owner',owner]]){
   need(read(path.join(root,'reservation',name)).value===value);
  }return saved;
 }
 function inspect(state,owner){
  host(state);if(owner)need(uuid.test(owner));const archived=owner&&path.join(state,'closed-transfers',owner);
  let saved;try{saved=read(path.join(archived&&fs.existsSync(archived)?archived:path.join(state,'transfer.lock'),'reservation/binding.json'));}catch(e){if(e.code==='ENOENT')throw Error('Legacy transfer lacks immutable producer ownership attestation');throw e;}
  return {binding:binding(saved.value),bindingSha256:saved.sha256};
 }
 function reserve(state,value){
  host(state);binding(value);need(value.receiverHardwareUuid===hardwareUuid());
  const hash=sha(JSON.stringify(value)),root=path.join(state,'transfer.lock'),intents=path.join(state,'transfer-intents');
  directory(intents,true);const intent=path.join(intents,value.owner);fs.mkdirSync(intent,{mode:0o700});
  // Prepare and fsync the complete private ownership intent BEFORE acquiring
  // the shared lock. A disk-full binding write cannot publish partial metadata.
  exclusive(path.join(intent,'intent.json'),{version:1,bindingSha256:hash,binding:value,phase:'prepared'});
  const staged=path.join(intent,'reservation');fs.mkdirSync(staged,{mode:0o700});
  exclusive(path.join(staged,'source'),value.sourceSha);exclusive(path.join(staged,'owner'),value.owner);
  exclusive(path.join(staged,'binding.json'),value);syncDirectory(intent);syncDirectory(intents);syncDirectory(state);
  let owned=false;
  try{
   fs.mkdirSync(root,{mode:0o700});owned=true;
   fs.renameSync(staged,path.join(root,'reservation'));syncDirectory(root);syncDirectory(intent);syncDirectory(state);
   const incoming=path.join(state,'incoming');directory(incoming,true);
   const artifact=path.join(incoming,'artifact');if(fs.existsSync(artifact)){
    canonical(artifact);need(fs.realpathSync(artifact)===artifact);fs.rmSync(artifact,{recursive:true});
   }
   exclusive(path.join(root,'reservation-ready.json'),{version:1,bindingSha256:hash,phase:'upload-permitted'});
   return {bindingSha256:hash};
  }catch(error){
   // Only a fully published binding can attest this exact pre-upload failure.
   // A crash/failed rename between mkdir and publication remains fenced; never
   // reinterpret an unbound directory or another owner's EEXIST as ours.
   if(owned)try{
    load(state,value.owner,hash);const receiver=processIdentity();
    exclusive(path.join(root,'decision.json'),{version:1,bindingSha256:hash,receiver,phase:'pre-upload-failed'});
    exclusive(path.join(root,'receiver-exit.json'),{version:1,bindingSha256:hash,
     decisionSha256:read(path.join(root,'decision.json')).sha256,phase:'failed-before-slot-write',
     errorCode:'PRE_UPLOAD_FAILED',candidateOwnerSha256:candidateHash(state),exitCode:1,receiver});
   }catch{/* Incomplete publication/receipt stays held for positively bound recovery. */}
   throw error;
  }
 }
 function claim(state,owner,hash,sourceSha,artifactSha256){
  const saved=load(state,owner,hash);need(saved.value.sourceSha===sourceSha&&saved.value.artifactSha256===artifactSha256);
  const ready=read(path.join(state,'transfer.lock/reservation-ready.json')).value;need(ready.version===1&&ready.bindingSha256===hash&&ready.phase==='upload-permitted');
  // Exclusive durable decision fences duplicate/late installer admission.
  exclusive(path.join(state,'transfer.lock/decision.json'),{version:1,bindingSha256:hash,receiver:processIdentity(),phase:'install-started'});
 }
 function candidate(state,owner,hash){
  load(state,owner,hash);const root=path.join(state,'transfer.lock'),decision=read(path.join(root,'decision.json'));
  need(decision.value.phase==='install-started'&&decision.value.bindingSha256===hash&&same(decision.value.receiver,processIdentity()));
  try{fs.mkdirSync(path.join(state,'candidate.lock'),{mode:0o700});}
  catch(error){
   if(error.code==='EEXIST'&&error.path===path.join(state,'candidate.lock')){
    try{const candidateOwner=read(path.join(state,'candidate.lock/owner.json'));
     exclusive(path.join(root,'receiver-exit.json'),{version:1,bindingSha256:hash,decisionSha256:decision.sha256,
      phase:'failed-before-slot-write',errorCode:'EEXIST',candidateOwnerSha256:candidateOwner.sha256,exitCode:1,receiver:decision.value.receiver});
    }catch{error.message+='; receiver custody evidence unavailable; recovery remains fenced';}
   }throw error;
  }
 }
 function candidateHash(state){const p=path.join(state,'candidate.lock');return fs.existsSync(p)?read(path.join(p,'owner.json')).sha256:null;}
 function abortUpload(state,owner,hash){
  load(state,owner,hash);const root=path.join(state,'transfer.lock'),receiver=processIdentity();
  exclusive(path.join(root,'decision.json'),{version:1,bindingSha256:hash,receiver,phase:'upload-aborted'});
  // A local copy failure does not attest remote writer closure. Keep custody;
  // this decision only prevents a late installer from starting.

 }
 function complete(state,owner,hash,sourceSha,artifactSha256){
  const saved=load(state,owner,hash),root=path.join(state,'transfer.lock'),decision=read(path.join(root,'decision.json'));
  need(saved.value.sourceSha===sourceSha&&saved.value.artifactSha256===artifactSha256&&decision.value.phase==='install-started'&&
   same(decision.value.receiver,processIdentity()));
  const archive=path.join(state,'closed-transfers');directory(archive,true);
  exclusive(path.join(root,'recovery.json'),{version:1,owner,bindingSha256:hash,status:'installed-transfer-closed',sourceSha,artifactSha256});
  fs.renameSync(root,path.join(archive,owner));syncDirectory(archive);syncDirectory(state);
 }
 function installed(state,owner,hash){
  host(state);need(uuid.test(owner)&&hex.test(hash));
  const archive=path.join(state,'closed-transfers',owner);
  if(!fs.existsSync(archive))return false;
  const saved=load(state,owner,hash,archive).value;
  const receipt=read(path.join(archive,'recovery.json')).value;
  return receipt.version===1&&receipt.owner===owner&&receipt.bindingSha256===hash&&
   receipt.status==='installed-transfer-closed'&&receipt.sourceSha===saved.sourceSha&&
   receipt.artifactSha256===saved.artifactSha256;
 }
 function publicResult(value){return {version:value.version,owner:value.owner,bindingSha256:value.bindingSha256,status:value.status,receiptSha256:value.proof?.receiptSha256};}
 function recover(state,owner,hash,proof){
  host(state);need(uuid.test(owner)&&hex.test(hash));
  const archive=path.join(state,'closed-transfers'),closed=path.join(archive,owner);if(fs.existsSync(archive))directory(archive);
  if(fs.existsSync(closed)){load(state,owner,hash,closed);const prior=read(path.join(closed,'recovery.json')).value;need(same(prior.proof,proof));return publicResult(prior);}
  const saved=load(state,owner,hash),root=path.join(state,'transfer.lock');
  need(proof?.kind==='staging-native-exit-v1'&&same(proof.producer,saved.value.producer)&&hex.test(proof.receiptSha256)&&
   Number.isInteger(proof.exitCode)&&proof.exitCode!==0&&Number.isFinite(Date.parse(proof.completedAt)),'Matching original failed native exit attestation required');
  const decision=read(path.join(root,'decision.json')),exit=read(path.join(root,'receiver-exit.json')).value;
  need(exit.version===1&&exit.phase==='failed-before-slot-write'&&exit.exitCode===1&&
   (exit.errorCode==='EEXIST'&&decision.value.phase==='install-started'||exit.errorCode==='PRE_UPLOAD_FAILED'&&decision.value.phase==='pre-upload-failed')&&
   exit.bindingSha256===hash&&exit.decisionSha256===decision.sha256&&decision.value.bindingSha256===hash&&
   same(exit.receiver,decision.value.receiver)&&exit.candidateOwnerSha256===candidateHash(state),
   'Original receiver failure before slot writes is not confirmed');
  directory(archive,true);
  const result={version:1,owner,bindingSha256:hash,status:'failed-transfer-closed',proof};
  const journal=path.join(root,'recovery.json');if(fs.existsSync(journal))need(same(read(journal).value,result));else exclusive(journal,result);
  // Keep the complete small custody bundle as a replay fence. Candidate and
  // incoming artifact are untouched; a new deployment still needs admission.
  fs.renameSync(root,closed);syncDirectory(archive);syncDirectory(state);
  return publicResult(result);
 }
 return {identity,inspect,reserve,claim,candidate,abortUpload,complete,recover,installed};
}
module.exports={createCustody,currentProducer,nativeProducer,sha};
