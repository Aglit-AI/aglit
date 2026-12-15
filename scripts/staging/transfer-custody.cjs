'use strict';
// Private device-owned transfer protocol. Recovery consumes native producer exit
// evidence over the existing authorized SSH path; it never accepts a candidate.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/,hex=/^[a-f0-9]{64}$/;
const need=(value,message='Staging transfer custody differs')=>{if(!value)throw Error(message);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
// Self-contained: deploy.cjs inlines this file on the Staging host, so these helpers
// may not require sibling modules. macOS reads the board UUID; Linux (including
// WSL2) reads the install's systemd machine id, shown in the same uppercase UUID form.
function hostHardwareUuid(){
 const child=require('node:child_process');
 if(process.platform==='darwin')return child.execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8',timeout:10000}).match(/"IOPlatformUUID"\s*=\s*"([A-F0-9-]+)"/)?.[1];
 if(process.platform==='linux'){
  const id=fs.readFileSync('/etc/machine-id','utf8').trim().toUpperCase();
  if(!/^[A-F0-9]{32}$/.test(id))throw Error('Linux Staging host requires a systemd machine id');
  return [id.slice(0,8),id.slice(8,12),id.slice(12,16),id.slice(16,20),id.slice(20)].join('-');
 }
 throw Error('Staging host requires macOS or Linux');
}
const userHome=()=>require('node:os').homedir();
// True when the named Staging service is not loaded (launchd) or not active (systemd).
function stagingServiceAbsent(label){
 const child=require('node:child_process');
 if(process.platform==='darwin'){
  const service=child.spawnSync('/bin/launchctl',['print','gui/'+process.getuid()+'/'+label],{encoding:'utf8',timeout:5000});
  return !service.error&&service.status===113&&service.stderr.includes('Could not find service "'+label+'"');
 }
 const service=child.spawnSync('/usr/bin/systemctl',['--user','show','-p','ActiveState','--value',label+'.service'],
  {encoding:'utf8',timeout:5000,env:{...process.env,XDG_RUNTIME_DIR:process.env.XDG_RUNTIME_DIR||'/run/user/'+process.getuid()}});
 return !service.error&&service.status===0&&['inactive','failed'].includes(service.stdout.trim());
}
// The Staging TLS gateway's service definition file and its {label, programArguments}.
function ingressDefinitionFile(){
 return process.platform==='darwin'
  ?path.join(userHome(),'Library/LaunchAgents/ai.aglit.staging.tls-gateway.plist')
  :path.join(userHome(),'.config/systemd/user/ai.aglit.staging.tls-gateway.service');
}
function readIngressDefinition(file){
 if(process.platform==='darwin'){
  const service=JSON.parse(require('node:child_process').execFileSync('/usr/bin/plutil',['-convert','json','-o','-',file],{encoding:'utf8'}));
  return {label:service.Label,programArguments:service.ProgramArguments};
 }
 const text=fs.readFileSync(file,'utf8');
 const label=[...text.matchAll(/^Description=(.*)$/gm)],exec=[...text.matchAll(/^ExecStart=(.*)$/gm)];
 if(label.length!==1||exec.length!==1)return {label:null,programArguments:null};
 const args=[],pattern=/"((?:[^"\\]|\\.)*)"/g;let match;
 while((match=pattern.exec(exec[0][1])))args.push(match[1].replace(/\\(.)/g,'$1').replaceAll('$$','$').replaceAll('%%','%'));
 return {label:label[0][1],programArguments:args};
}
const stagingCli='node ../cli/bin/aglit.cjs server deploy staging --apply';
function canonical(file){
 need(path.isAbsolute(file));for(let p=file;;p=path.dirname(p)){
  try{const s=fs.lstatSync(p);need(!s.isSymbolicLink());}catch(e){if(e.code!=='ENOENT')throw e;}
  if(p===path.dirname(p))break;
 }
}
// Release slots: blue/green Staging uses a, b and c; the single service used a and b.
const releaseSlots=['a','b','c'];
function read(file,{publishedManifest=false}={}){
 canonical(file);const s=fs.lstatSync(file);
 need(s.isFile()&&s.nlink===1&&s.uid===process.getuid()&&!(s.mode&(publishedManifest?0o022:0o077))&&s.size<=8*1024*1024);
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
 return attestProducer({pipelineId,runId,attemptId,deviceId:attempt.notificationScope?.deviceId},attempt,launch,receipt,closed,{localStagingCommand:command.key==='staging'});
}

function remoteRequest(row){
 const request=row.request;
 return row.verified?.targetDeviceId===row.targetDeviceId&&row.verified?.sourceDeviceId===row.sourceDeviceId&&
  request&&row.requestSha256===sha(JSON.stringify(request))&&Object.keys(request).every(key=>row[key]===request[key])&&
  ['authorizationId','pipelineId','runId','sourceAttemptId','nodeKey','sourceCommit','configRevision','kind'].every(key=>Object.hasOwn(request,key));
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
 need(row.id===attemptId&&row.kind==='command'&&row.runId===runId&&
  (!expectedPipelineId||row.pipelineId===expectedPipelineId)&&uuid.test(row.sourceAttemptId)&&
  remoteRequest(row)&&Object.hasOwn(row.request,'command')&&Object.hasOwn(row.request,'scriptSha256')&&
  plan.stateDirectory===stateRoot&&plan.receiptPath===path.join(at,'receipt.json')&&plan.runId===runId&&
  plan.sourceCommit===row.sourceCommit&&plan.configRevision===row.configRevision&&plan.script===row.command&&
  (plan.script!=='exec'||typeof plan.shellCommand==='string'&&sha(plan.shellCommand)===row.scriptSha256)&&
  uuid.test(row.token)&&plan.token===row.token&&exit.token===row.token&&row.executionStarted===true&&
  exit.supervisorIdentity?.pid===exit.supervisorPid,'Original remote Pipeline producer binding differs');
 return attestProducer({pipelineId:row.pipelineId,runId,attemptId,deviceId:row.targetDeviceId},row,launch,receipt,closed);
}

function attestProducer(identity,attempt,launch,receipt,closed,{localStagingCommand=false}={}){
 const plan=launch.value,exit=receipt.value;
 if(plan.script==='exec')need(plan.shellCommand===stagingCli,'Exact staging CLI command required');
 const producer=producerShape({...identity,sourceSha:plan.sourceCommit,configRevision:plan.configRevision,
  script:plan.script==='exec'?plan.shellCommand:plan.script,launchSha256:launch.sha256,tokenSha256:sha(exit.token),supervisorIdentity:exit.supervisorIdentity});
 if(closed){
  const succeeded=closed==='succeeded',status=succeeded?'succeeded':'failed';
  need(attempt.closureConfirmed===true&&exit.closureConfirmed===true&&attempt.status===status&&exit.status===status&&
   typeof exit.completedAt==='string'&&Number.isFinite(Date.parse(exit.completedAt))&&attempt.completedAt===exit.completedAt,
   'Original '+status+' native producer exit is not confirmed');
  const evidence={producer,receiptSha256:receipt.sha256,completedAt:exit.completedAt};
  if(Number.isInteger(exit.exitCode)&&(exit.exitCode===0)===succeeded&&attempt.exitCode===exit.exitCode){
   return {kind:'staging-native-exit-v1',producer,receiptSha256:receipt.sha256,exitCode:exit.exitCode,completedAt:exit.completedAt};
  }
  // A disk-reserve stop can terminate the owned group by signal. Older
  // supervisors recorded the confirmed closure and reason but omitted the signal.
  const legacy=!Object.hasOwn(exit,'exitSignal')&&!Object.hasOwn(attempt,'exitSignal');
  need(closed===true&&localStagingCommand&&producer.script===stagingCli&&
   exit.executionStarted===true&&exit.capacityReason==='guest-reserve'&&
   !Object.hasOwn(exit,'exitCode')&&!Object.hasOwn(attempt,'exitCode')&&
   (legacy||exit.exitSignal==='SIGTERM'&&attempt.exitSignal===exit.exitSignal),
   'Original '+status+' native producer exit is not confirmed');
  return {kind:'staging-native-reserve-stop-v1',...evidence,capacityReason:'guest-reserve',
   exitSignal:legacy?null:exit.exitSignal};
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
function requireReplacement(previous,next){
 producerShape(previous);producerShape(next);
 need(previous.pipelineId===next.pipelineId&&previous.deviceId===next.deviceId&&previous.attemptId!==next.attemptId,
  'A new attempt on the original Staging Pipeline runner is required');
}
function candidateReplacementProof(state,previous,next){
 producerShape(previous);producerShape(next);
 const proof={kind:'staging-candidate-replaced-v1',producer:previous,completedAt:new Date().toISOString()};
 if(previous.deviceId===next.deviceId)return proof;
 need(previous.pipelineId===next.pipelineId&&previous.runId!==next.runId,'Same Staging Pipeline with a new run required');
 const run=read(path.join(state,'runs',previous.pipelineId,previous.runId+'.json')).value;
 const step=run.commands.find(c=>c.key==='staging');
 const attempt=step?.attempts.find(a=>a.execution?.receiptId===previous.attemptId);
 const e=attempt?.execution, binding=e?.binding;
 need(run.id===previous.runId&&run.pipelineId===previous.pipelineId&&run.sourceCommit===previous.sourceSha&&
  run.configRevision===previous.configRevision&&step?.status==='succeeded'&&attempt?.kind==='remote'&&
  attempt.status==='succeeded'&&attempt.closureConfirmed===true&&attempt.exitCode===0&&
  e.pipelineId===run.pipelineId&&e.runId===run.id&&e.nodeKey===step.key&&e.sourceAttemptId===attempt.id&&
  e.sourceCommit===previous.sourceSha&&e.configRevision===previous.configRevision&&
  binding?.sourcePipelineId===run.pipelineId&&binding.sourceDeviceId===next.deviceId&&
  binding.targetDeviceId===previous.deviceId&&binding.authorizationId===e.authorizationId&&uuid.test(e.authorizationId),
  'Original controller must confirm the closed remote Staging deployment');
 return {...proof,controllerHandover:{controllerDeviceId:next.deviceId,authorizationId:e.authorizationId,
  sourceAttemptId:attempt.id,receiptId:e.receiptId,completedAt:attempt.completedAt}};
}
function createCustody({hardwareUuid,processIdentity}={}){
 hardwareUuid??=hostHardwareUuid;
 // Linux ps converts start ticks into wall time using the current boot time.
 // On WSL that conversion can change while the same installer is running.
 if(!processIdentity&&process.platform==='linux')processIdentity=()=>{
  const boot=fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim();
  const stat=fs.readFileSync('/proc/self/stat','utf8');
  // After the parenthesized command, field 3 is state and field 22 is starttime.
  const end=stat.lastIndexOf(')');
  const ticks=stat.slice(end+1).trim().split(/\s+/)[19];
  need(uuid.test(boot)&&stat.startsWith(process.pid+' (')&&end>0&&/^[0-9]+$/.test(ticks),
   'Linux Staging installer identity unavailable');
  return {pid:process.pid,birth:boot+':'+ticks};
 };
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
 function pending(state){
  host(state);
  if(fs.existsSync(path.join(state,'transfer.lock')))return {transfer:inspect(state)};
  if(!fs.existsSync(path.join(state,'candidate.lock')))return null;
  return {candidate:installedCandidate(state)};
 }
 function installedCandidate(state){
  const lease=path.join(state,'candidate.lock');directory(lease);
  const owner=read(path.join(lease,'owner.json')),value=owner.value;
  const {sourceSha,artifactSha256,transferOwner}=value;
  need(value.version===1&&/^[a-f0-9]{40}$/.test(sourceSha)&&hex.test(artifactSha256)&&Number.isFinite(Date.parse(value.createdAt)));
  const live=fs.realpathSync(path.join(state,'current'));
  need(releaseSlots.some(slot=>live===path.join(state,'releases',slot)),'Original live Staging slot required');
  const manifest=path.join(live,'manifest.json');canonical(manifest);
  const stat=fs.lstatSync(manifest);
  need(stat.isFile()&&stat.size<=8*1024*1024&&sha(fs.readFileSync(manifest))===artifactSha256,'Live Staging artifact differs');
  const archive=path.join(state,'closed-transfers');directory(archive);
  if(transferOwner!==undefined)need(uuid.test(transferOwner));
  // Older candidates recorded source and artifact but did not store the transfer owner.
  const ids=transferOwner?[transferOwner]:fs.readdirSync(archive).filter(id=>uuid.test(id));
  const matches=[];
  for(const id of ids){
   const root=path.join(archive,id);
   const exit=read(path.join(root,'recovery.json')).value;
   if(exit.status!=='installed-transfer-closed'||exit.sourceSha!==sourceSha||exit.artifactSha256!==artifactSha256)continue;
   need(installed(state,id,exit.bindingSha256),'Original installed transfer receipt differs');
   matches.push({binding:load(state,id,exit.bindingSha256,root).value,leaseSha256:owner.sha256,slot:path.basename(live)});
  }
  need(matches.length===1,'Exactly one original installed Staging transfer is required');
  return matches[0];
 }
 function recoverCandidate(state,leaseSha256,next,proof){
  host(state);
  need(hex.test(leaseSha256)&&!fs.existsSync(path.join(state,'transfer.lock')),'Transfer custody must close before candidate recovery');
  const candidate=installedCandidate(state),previous=candidate.binding.producer;
  if(previous.deviceId===next.deviceId)requireReplacement(previous,next);
  else {
   producerShape(next);
   const handover=proof?.controllerHandover;
   need(previous.pipelineId===next.pipelineId&&previous.attemptId!==next.attemptId&&
    handover?.controllerDeviceId===next.deviceId&&handover.receiptId===previous.attemptId&&
    uuid.test(handover.authorizationId)&&uuid.test(handover.sourceAttemptId)&&Number.isFinite(Date.parse(handover.completedAt)),
    'Matching original controller handover required');
  }
  // A newer Staging deploy always replaces the previous candidate. Pipeline
  // workflows and checks never hold Staging.
  need(previous.runId!==next.runId&&candidate.leaseSha256===leaseSha256&&proof?.kind==='staging-candidate-replaced-v1'&&
   same(proof.producer,previous)&&Number.isFinite(Date.parse(proof.completedAt)),
   'Matching original Staging candidate required');
  const archive=path.join(state,'closed-candidates');directory(archive,true);
  const lease=path.join(state,'candidate.lock'),closed=path.join(archive,leaseSha256);
 directory(closed,true);syncDirectory(archive);
 const journal=path.join(closed,'disposition.json');
  const result={version:1,disposition:'replaced-by-next-deploy',leaseSha256,
   artifactSha256:candidate.binding.artifactSha256,liveSlot:candidate.slot,transferOwner:candidate.binding.owner,proof};
  try{exclusive(journal,result);}catch(e){if(e.code!=='EEXIST'||!same(read(journal).value,result))throw e;}
  need(candidateHash(state)===leaseSha256&&!fs.existsSync(path.join(state,'transfer.lock')),'Staging custody changed before recovery');
  fs.renameSync(lease,path.join(closed,'lease'));syncDirectory(closed);syncDirectory(state);
  return {leaseSha256,status:'replaced-candidate-closed'};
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
   const incoming=directory(path.join(state,'incoming'),true);
   const uploads=directory(path.join(incoming,'transfers'),true);
   // Each producer writes only into its own intake, including after an SSH disconnect.
   fs.mkdirSync(path.join(uploads,value.owner),{mode:0o700});syncDirectory(uploads);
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
 function cutoverCustody(state,owner,hash,sourceSha,artifactSha256){
  const saved=load(state,owner,hash).value,root=path.join(state,'transfer.lock');
  const decision=read(path.join(root,'decision.json'));
  need(decision.value.version===1&&decision.value.phase==='install-started'&&decision.value.bindingSha256===hash,'Original Staging installer decision required');
  directory(path.join(state,'candidate.lock'));
  const candidate=read(path.join(state,'candidate.lock/owner.json')).value;
  need(saved.owner===owner&&saved.sourceSha===sourceSha&&saved.artifactSha256===artifactSha256&&
       candidate.version===1&&candidate.transferOwner===owner&&candidate.sourceSha===sourceSha&&candidate.artifactSha256===artifactSha256,'Exact Staging cutover candidate custody differs');
  return {root,decision};
 }
 function requireInstallerExited(receiver){
  need(Number.isSafeInteger(receiver?.pid)&&receiver.pid>1&&typeof receiver.birth==='string','Exact original installer occurrence required');
  try{process.kill(receiver.pid,0);throw Error('Original Staging installer still owns the transfer');}
  catch(error){if(error.code!=='ESRCH')throw error;}
 }
 function claimCutoverRecovery(state,binding){
  const {owner,bindingSha256:hash,candidateSourceSha:sourceSha,candidateArtifactSha256:artifactSha256}=binding;
  const {root,decision}=cutoverCustody(state,owner,hash,sourceSha,artifactSha256);
  const journal=require('./cutover-journal.cjs').readCutoverJournal(state,binding);
  need(journal.phases.length>0,'No interrupted Staging cutover was recorded');
  requireInstallerExited(decision.value.receiver);
  exclusive(path.join(root,'cutover-recovery-owner.json'),{version:1,bindingSha256:hash,
   decisionSha256:decision.sha256,receiver:processIdentity()});
 }
 function assertInstaller(state,owner,hash,sourceSha,artifactSha256){
  const {root,decision}=cutoverCustody(state,owner,hash,sourceSha,artifactSha256);
  const current=processIdentity();
  if(same(decision.value.receiver,current))return;
  requireInstallerExited(decision.value.receiver);
  const recovery=read(path.join(root,'cutover-recovery-owner.json')).value;
  need(recovery.version===1&&recovery.bindingSha256===hash&&recovery.decisionSha256===decision.sha256&&
    same(recovery.receiver,current),'Original Staging cutover recovery claim required');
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
  closeInstalled(state,root,owner,hash,sourceSha,artifactSha256);
 }
 function completeCutover(state,binding){
  const {owner,bindingSha256:hash,candidateSourceSha:sourceSha,candidateArtifactSha256:artifactSha256}=binding;
  assertInstaller(state,owner,hash,sourceSha,artifactSha256);
  const journal=require('./cutover-journal.cjs').readCutoverJournal(state,binding);
  need(journal.phases.at(-1)==='public-open-orange-verified','Public OpenOrange cutover must be verified before closing custody');
  const live=fs.realpathSync(path.join(state,'current'));
  const slot=path.basename(live);
  need(releaseSlots.includes(slot)&&path.dirname(live)===path.join(state,'releases'),'Original installed Staging slot required');
  const manifest=read(path.join(live,'manifest.json'),{publishedManifest:true});
  const receipt=read(path.join(state,'server-install-'+slot,'installation.json')).value;
  need(manifest.sha256===artifactSha256&&manifest.value.sourceSha===sourceSha&&
   receipt.artifactSha256===artifactSha256&&receipt.sourceSha===sourceSha&&receipt.serverRuntime==='open-orange'&&
   hex.test(receipt.sharedEngineSha256),'Original installed OpenOrange candidate must remain active');
  closeInstalled(state,path.join(state,'transfer.lock'),owner,hash,sourceSha,artifactSha256,true);
 }
 function closeInstalled(state,root,owner,hash,sourceSha,artifactSha256,resumable=false){
  const archive=path.join(state,'closed-transfers');directory(archive,true);
  const file=path.join(root,'recovery.json');
  const result={version:1,owner,bindingSha256:hash,status:'installed-transfer-closed',sourceSha,artifactSha256};
  if(resumable&&fs.existsSync(file))need(same(read(file).value,result),'Original installed receipt differs');
  else exclusive(file,result);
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
 function rolledBackLease(state,root,saved,decision,hash){
  need(decision.value.version===1&&decision.value.phase==='install-started'&&decision.value.bindingSha256===hash,'Exact original installer decision required');
  requireInstallerExited(decision.value.receiver);
  // An ordinary replacement cannot consume a migration lease. A registered
  // cutover recovery must finish and verify its own journal first.
  for(const file of [path.join(root,'cutover-recovery-owner.json'),path.join(state,'candidate.lock/open-orange-cutover.json')]){
   try{fs.lstatSync(file);throw Error('Interrupted Staging cutover needs its original recovery path');}
   catch(error){if(error.code!=='ENOENT')throw error;}
  }
  const live=fs.realpathSync(path.join(state,'current'));
  need(releaseSlots.some(slot=>live===path.join(state,'releases',slot))&&!fs.existsSync(path.join(state,'current.next')),'Original restored Staging slot required');
  const current=read(path.join(live,'manifest.json'),{publishedManifest:true});
  need(current.value.sourceSha!==saved.value.sourceSha&&current.sha256!==saved.value.artifactSha256,'Previous Staging revision must be restored');
  const expected=path.join(state,'candidate.lock'),archived=path.join(root,'candidate-lease');
  const lease=directory(fs.existsSync(archived)?archived:expected);
  const owner=read(path.join(lease,'owner.json')).value;
  need(owner.version===1&&owner.transferOwner===saved.value.owner&&owner.sourceSha===saved.value.sourceSha&&owner.artifactSha256===saved.value.artifactSha256,'Original rolled-back candidate binding differs');
  // Blue/green installers record the slot they prepared. That slot's service must be
  // gone (failure unloads it) before the transfer can close.
  need(owner.slot===undefined||releaseSlots.includes(owner.slot)&&owner.slot!==path.basename(live),'Original rolled-back candidate slot differs');
  if(owner.slot!==undefined){
   const label='ai.aglit.staging.api.'+owner.slot;
   need(stagingServiceAbsent(label),'Failed Staging candidate slot must be unloaded');
  }
  const previous=path.join(lease,'ingress.previous.plist');
  const plist=ingressDefinitionFile();
  const early=!fs.existsSync(previous);
  let earlyRuntime;
  for(const file of early?[plist]:[previous,plist]){
   canonical(file);const stat=fs.lstatSync(file);
   need(stat.isFile()&&stat.uid===process.getuid()&&stat.nlink===1&&stat.size<=65536,'Original ingress configuration required');
  }
  if(early){
   // Package installation can fail in the inactive slot before ingressRelease
   // snapshots its plist. Verify the still-serving original package directly.
   const slot=path.basename(live), inactive=owner.slot??(slot==='a'?'b':'a');
   const prior=read(path.join(state,'server-install-'+slot,'installation.json')).value;
   const inactiveInstall=path.join(state,'server-install-'+inactive,'installation.json');
   earlyRuntime=prior.serverRuntime;
   need(prior.sourceSha===current.value.sourceSha&&prior.artifactSha256===current.sha256&&
     !fs.existsSync(path.join(lease,'primary-activation.json'))&&!fs.existsSync(path.join(state,'ingress-maintenance')),
     'Original release and unactivated failed package required');
   let ingressInstall=path.join(state,'server-install-'+slot);
   if(owner.slot!==undefined){
    // A blue/green failure before the ingress snapshot can stop anywhere while
    // preparing its slot (retiring a draining slot, copying, npm, sealing). Its slot
    // service is unloaded (checked above); the serving revision is probed below.
    need(earlyRuntime==='open-orange','Original OpenOrange release required');
   }else if(earlyRuntime==='open-orange'){
    const candidate=read(path.join(state,'releases',inactive,'manifest.json'),{publishedManifest:true});
    need(candidate.value.sourceSha===saved.value.sourceSha&&candidate.sha256===saved.value.artifactSha256,
     'Original unactivated failed package required');
    const failed=read(inactiveInstall).value;
    need(failed.serverRuntime===earlyRuntime&&failed.sourceSha===candidate.value.sourceSha&&
      failed.artifactSha256===candidate.sha256&&hex.test(prior.sharedEngineSha256)&&
      failed.sharedEngineSha256===prior.sharedEngineSha256,'Original OpenOrange installation receipts required');
    need(stagingServiceAbsent('ai.aglit.staging.api.'+inactive),'Failed OpenOrange slot must be unloaded');
   }else{
    const candidate=read(path.join(state,'releases',inactive,'manifest.json'),{publishedManifest:true});
    need(candidate.value.sourceSha===saved.value.sourceSha&&candidate.sha256===saved.value.artifactSha256,
     'Original unactivated failed package required');
    const plan=read(path.join(state,'open-orange-cutover.json')).value;
    need(earlyRuntime==='miniflare'&&plan.previousSourceSha===prior.sourceSha&&
      plan.previousArtifactSha256===prior.artifactSha256&&!fs.existsSync(inactiveInstall),
      'Original Miniflare cutover plan and uninstalled candidate required');
   }
   // OpenOrange releases run the ingress from install.cjs's content-addressed copy.
   const cli=earlyRuntime==='open-orange'&&/^[0-9a-f]{64}$/.test(prior.packageFiles['dist/cli.cjs'])
    ?path.join(state,'ingress','cli-'+prior.packageFiles['dist/cli.cjs']+'.cjs')
    :path.join(ingressInstall,'node_modules/@aglit-ai/server/dist/cli.cjs');
   const service=readIngressDefinition(plist);
   const args=[process.execPath,cli,'ingress','--config',path.join(require('node:os').homedir(),'.aglit-ai/development/private-dev-access/gateway.json'),'--drain-file',path.join(state,'ingress-maintenance')];
   need(service.label==='ai.aglit.staging.tls-gateway'&&same(service.programArguments,args)&&
     sha(fs.readFileSync(cli))===prior.packageFiles['dist/cli.cjs'],'Original packaged Staging ingress required');
  }else need(fs.readFileSync(previous).equals(fs.readFileSync(plist)),'Previous ingress configuration must be restored');
  const probe=require('node:child_process').execFileSync('/usr/bin/curl',['--fail','--silent','--max-time','6','https://staging.aglit.ai/__aglit_staging_revision'],{encoding:'utf8',maxBuffer:8192,timeout:8000});
  const served=JSON.parse(probe);
  need(served.sourceSha===current.value.sourceSha&&served.artifactSha256===current.sha256&&
    (earlyRuntime!=='open-orange'||served.serverRuntime===earlyRuntime),'Restored Staging revision is not yet serving');
  need(read(path.join(root,'decision.json')).sha256===decision.sha256&&fs.realpathSync(path.join(state,'current'))===live&&
    read(path.join(live,'manifest.json'),{publishedManifest:true}).sha256===current.sha256,'Staging rollback evidence changed');
  if(lease===expected){fs.renameSync(lease,archived);syncDirectory(root);syncDirectory(state);}
  else need(!fs.existsSync(expected),'Unexpected replacement candidate lease');
  return {sourceSha:served.sourceSha,artifactSha256:served.artifactSha256,receiver:decision.value.receiver};
 }
 function recover(state,owner,hash,proof,replacement){
  host(state);need(uuid.test(owner)&&hex.test(hash));
  const archive=path.join(state,'closed-transfers'),closed=path.join(archive,owner);if(fs.existsSync(archive))directory(archive);
  if(fs.existsSync(closed)){load(state,owner,hash,closed);const prior=read(path.join(closed,'recovery.json')).value;need(same(prior.proof,proof));return publicResult(prior);}
  const saved=load(state,owner,hash),root=path.join(state,'transfer.lock');
  const numericFailure=proof?.kind==='staging-native-exit-v1'&&Number.isInteger(proof.exitCode)&&proof.exitCode!==0;
  const reserveStop=proof?.kind==='staging-native-reserve-stop-v1'&&proof.capacityReason==='guest-reserve'&&
   (proof.exitSignal===null||proof.exitSignal==='SIGTERM')&&!Object.hasOwn(proof,'exitCode')&&saved.value.producer.script===stagingCli;
  need((numericFailure||reserveStop)&&same(proof.producer,saved.value.producer)&&hex.test(proof.receiptSha256)&&
   Number.isFinite(Date.parse(proof.completedAt)),'Matching original failed native exit attestation required');
  if(reserveStop)requireReplacement(saved.value.producer,replacement);
  // A producer that lost its SSH session after the upload was permitted exits
  // before it can record its abort. Its attested failed exit lets recovery place
  // the same exclusive fence; a concurrent installer claim wins with EEXIST.
  if(!fs.existsSync(path.join(root,'decision.json')))try{abortUpload(state,owner,hash);}catch(e){if(e.code!=='EEXIST')throw e;}
  const decision=read(path.join(root,'decision.json'));
  let rolledBack;
  if(decision.value.phase==='install-started'&&!fs.existsSync(path.join(root,'receiver-exit.json'))){
   requireReplacement(saved.value.producer,replacement);
   rolledBack=rolledBackLease(state,root,saved,decision,hash);
  }else if(decision.value.phase==='upload-aborted'){
   // Only the normal successor uses a different intake. The old writer may
   // still hold its original path, and the exclusive decision fences its installer.
   requireReplacement(saved.value.producer,replacement);
   const ready=read(path.join(root,'reservation-ready.json')).value;
   need(decision.value.version===1&&decision.value.bindingSha256===hash&&
    ready.version===1&&ready.phase==='upload-permitted'&&ready.bindingSha256===hash,
    'Original upload fence differs');
  }else{
   const exit=read(path.join(root,'receiver-exit.json')).value;
   need(exit.version===1&&exit.phase==='failed-before-slot-write'&&exit.exitCode===1&&
    (exit.errorCode==='EEXIST'&&decision.value.phase==='install-started'||exit.errorCode==='PRE_UPLOAD_FAILED'&&decision.value.phase==='pre-upload-failed')&&
    exit.bindingSha256===hash&&exit.decisionSha256===decision.sha256&&decision.value.bindingSha256===hash&&
    same(exit.receiver,decision.value.receiver)&&exit.candidateOwnerSha256===candidateHash(state),
    'Original receiver failure before slot writes is not confirmed');
  }
  directory(archive,true);
  const result={version:1,owner,bindingSha256:hash,status:'failed-transfer-closed',proof,...(rolledBack?{rolledBack}:{})};
  const journal=path.join(root,'recovery.json');if(fs.existsSync(journal))need(same(read(journal).value,result));else exclusive(journal,result);
  // Keep the complete small custody bundle as a replay fence. Candidate and
  // incoming artifact are untouched; a new deployment still needs admission.
  fs.renameSync(root,closed);syncDirectory(archive);syncDirectory(state);
  return publicResult(result);
 }
 return {identity,inspect,pending,reserve,claim,candidate,assertInstaller,claimCutoverRecovery,abortUpload,complete,completeCutover,recover,recoverCandidate,installed};
}
module.exports={createCustody,currentProducer,nativeProducer,requireReplacement,candidateReplacementProof,sha,hostHardwareUuid,stagingServiceAbsent,ingressDefinitionFile,readIngressDefinition};
