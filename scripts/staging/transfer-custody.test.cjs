'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {createCustody,nativeProducer,currentProducer,supersededCandidate,sha}=require('./transfer-custody.cjs');
const uuid=()=>crypto.randomUUID(),copy=v=>JSON.parse(JSON.stringify(v));
function json(file,value){fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});}
function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'staging-custody-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const state=path.join(root,'.aglit-ai/staging');fs.mkdirSync(state,{recursive:true,mode:0o700});json(path.join(state,'host.json'),{hardwareUuid:'ABC-123'});
 const receiver={pid:1234,birth:'Fri Nov 13 08:41:40 2026'},custody=createCustody({hardwareUuid:()=>'ABC-123',processIdentity:()=>receiver});
 const producer={pipelineId:'pipeline-'+'a'.repeat(32),runId:uuid(),attemptId:uuid(),deviceId:uuid(),sourceSha:'2'.repeat(40),configRevision:'3'.repeat(64),script:'deploy',launchSha256:'4'.repeat(64),tokenSha256:sha(uuid()),supervisorIdentity:{pid:61563,birth:'Fri Nov 13 08:41:00 2026'}};
 const binding={version:1,owner:uuid(),receiverHardwareUuid:'ABC-123',sourceSha:producer.sourceSha,artifactSha256:'5'.repeat(64),producer},hash=sha(JSON.stringify(binding));
 const proof={kind:'staging-native-exit-v1',producer,receiptSha256:'6'.repeat(64),exitCode:1,completedAt:'2026-11-13T16:42:54.504Z'};
 const candidate={version:1,sourceSha:'0'.repeat(40),artifactSha256:'7'.repeat(64),createdAt:'2026-11-13T16:10:00Z'};
 json(path.join(state,'candidate.lock/owner.json'),candidate);
 fs.mkdirSync(path.join(state,'releases'),{mode:0o700});fs.mkdirSync(path.join(state,'releases/b'),{mode:0o700});fs.symlinkSync(path.join(state,'releases/b'),path.join(state,'current'));
 function reserve(){custody.reserve(state,binding);}
 function block(){reserve();custody.claim(state,binding.owner,hash,binding.sourceSha,binding.artifactSha256);assert.throws(()=>custody.candidate(state,binding.owner,hash),e=>e.code==='EEXIST');}
 return {root,state,custody,binding,hash,proof,candidate,receiver,reserve,block};
}
test('original EEXIST sequence is recoverable only with bound native and receiver exits; idempotent and late-admission fenced',t=>{
 const f=fixture(t);f.block();const candidateBytes=fs.readFileSync(path.join(f.state,'candidate.lock/owner.json')),link=fs.readlinkSync(path.join(f.state,'current'));
 const result=f.custody.recover(f.state,f.binding.owner,f.hash,f.proof);assert.equal(result.status,'failed-transfer-closed');
 assert.ok(!fs.existsSync(path.join(f.state,'transfer.lock')));assert.deepEqual(f.custody.recover(f.state,f.binding.owner,f.hash,f.proof),result);
 assert.throws(()=>f.custody.claim(f.state,f.binding.owner,f.hash,f.binding.sourceSha,f.binding.artifactSha256));
 assert.deepEqual(fs.readFileSync(path.join(f.state,'candidate.lock/owner.json')),candidateBytes);assert.equal(fs.readlinkSync(path.join(f.state,'current')),link);
 const next={...copy(f.binding),owner:uuid()};f.custody.reserve(f.state,next);
 assert.deepEqual(f.custody.recover(f.state,f.binding.owner,f.hash,f.proof),result);
 assert.equal(f.custody.inspect(f.state).binding.owner,next.owner);
 assert.throws(()=>f.custody.claim(f.state,f.binding.owner,f.hash,f.binding.sourceSha,f.binding.artifactSha256));
});
test('legacy253 source/owner and positive producer exit alone cannot recover or mutate receiver',t=>{
 const f=fixture(t),lock=path.join(f.state,'transfer.lock');fs.mkdirSync(lock,{mode:0o700});
 fs.writeFileSync(path.join(lock,'source'),'2534119894841e27b7fa8b5ec0bc453f9e779970',{mode:0o600});fs.writeFileSync(path.join(lock,'owner'),'55532f08-da14-4fdb-95c0-fdaf99ff425d',{mode:0o600});
 assert.throws(()=>f.custody.inspect(f.state),/Legacy transfer lacks immutable/);
 assert.throws(()=>f.custody.recover(f.state,f.binding.owner,f.hash,f.proof),/Legacy transfer lacks immutable/);
 assert.deepEqual(fs.readdirSync(lock).sort(),['owner','source']);assert.ok(!fs.existsSync(path.join(f.state,'closed-transfers')));
});
test('missing receiver result, started slot writes, wrong tuple, owner, target or changed candidate stay fenced',t=>{
 for(const mode of ['missing-result','slot-started','wrong-tuple','wrong-owner','wrong-hash','wrong-target','changed-candidate']){
  const f=fixture(t);if(mode==='slot-started')fs.rmSync(path.join(f.state,'candidate.lock'),{recursive:true});
  f.reserve();f.custody.claim(f.state,f.binding.owner,f.hash,f.binding.sourceSha,f.binding.artifactSha256);
  if(mode!=='missing-result'){try{f.custody.candidate(f.state,f.binding.owner,f.hash);}catch(e){assert.equal(e.code,'EEXIST');}}
  const proof=copy(f.proof);let owner=f.binding.owner,hash=f.hash;
  if(mode==='wrong-tuple')proof.producer.attemptId=uuid();if(mode==='wrong-owner')owner=uuid();if(mode==='wrong-hash')hash='9'.repeat(64);
  if(mode==='wrong-target')json(path.join(f.state,'host.json'),{hardwareUuid:'OTHER'});
  if(mode==='changed-candidate')json(path.join(f.state,'candidate.lock/owner.json'),{...f.candidate,sourceSha:'9'.repeat(40)});
  assert.throws(()=>f.custody.recover(f.state,owner,hash,proof));assert.ok(fs.existsSync(path.join(f.state,'transfer.lock')));
 }
});
test('upload-abort fences late installer but local exit cannot attest remote upload writer closure',t=>{
 const f=fixture(t);f.reserve();f.custody.abortUpload(f.state,f.binding.owner,f.hash);
 assert.throws(()=>f.custody.claim(f.state,f.binding.owner,f.hash,f.binding.sourceSha,f.binding.artifactSha256));
 assert.throws(()=>f.custody.recover(f.state,f.binding.owner,f.hash,f.proof));
 assert.ok(fs.existsSync(path.join(f.state,'transfer.lock')));
 assert.ok(!fs.existsSync(path.join(f.state,'transfer.lock/receiver-exit.json')));
});
test('an admitted successor isolates its upload from a fenced writer still using the old intake',t=>{
 const f=fixture(t);f.reserve();f.custody.abortUpload(f.state,f.binding.owner,f.hash);
 const legacy=path.join(f.state,'incoming','artifact'),old=path.join(f.state,'incoming','transfers',f.binding.owner,'artifact');
 fs.mkdirSync(legacy,{mode:0o700});fs.mkdirSync(old,{mode:0o700});
 const next={...f.binding.producer,attemptId:uuid()},recover=(proof,replacement)=>f.custody.recover(f.state,f.binding.owner,f.hash,proof,replacement);
 assert.throws(()=>recover(f.proof,{...next,deviceId:uuid()}));
 assert.throws(()=>recover({...f.proof,exitCode:0},next));
 assert.equal(recover(f.proof,next).status,'failed-transfer-closed');
 assert.equal(recover(f.proof,next).status,'failed-transfer-closed');
 const binding={...f.binding,owner:uuid(),producer:next};f.custody.reserve(f.state,binding);
 const intake=path.join(f.state,'incoming','transfers',binding.owner);
 fs.writeFileSync(path.join(legacy,'late'),'old legacy bytes');fs.writeFileSync(path.join(old,'late'),'old scoped bytes');
 assert.deepEqual(fs.readdirSync(intake),[]);
 assert.throws(()=>f.custody.claim(f.state,f.binding.owner,f.hash,f.binding.sourceSha,f.binding.artifactSha256));
 f.custody.claim(f.state,binding.owner,sha(JSON.stringify(binding)),binding.sourceSha,binding.artifactSha256);
});
test('duplicate installer claims, links and changed bindings are rejected',t=>{
 const f=fixture(t);f.block();
 assert.throws(()=>f.custody.claim(f.state,f.binding.owner,f.hash,f.binding.sourceSha,f.binding.artifactSha256),e=>e.code==='EEXIST');
 const bindingPath=path.join(f.state,'transfer.lock/reservation/binding.json');fs.renameSync(bindingPath,bindingPath+'.original');fs.symlinkSync(bindingPath+'.original',bindingPath);
 assert.throws(()=>f.custody.recover(f.state,f.binding.owner,f.hash,f.proof));fs.unlinkSync(bindingPath);fs.renameSync(bindingPath+'.original',bindingPath);
 json(bindingPath,{...f.binding,producer:{...f.binding.producer,attemptId:uuid()}});
 assert.throws(()=>f.custody.recover(f.state,f.binding.owner,f.hash,f.proof));
});
test('transfer moved to another provisioned host is rejected even when its host configuration matches',t=>{
 const f=fixture(t);f.block();json(path.join(f.state,'host.json'),{hardwareUuid:'OTHER'});
 const other=createCustody({hardwareUuid:()=>'OTHER',processIdentity:()=>f.receiver});
 assert.throws(()=>other.recover(f.state,f.binding.owner,f.hash,f.proof));
 assert.ok(fs.existsSync(path.join(f.state,'transfer.lock')));
});
test('existing deploy transport executes receiver inspection and explicit command dispatch is bounded',t=>{
 const f=fixture(t);f.reserve();const {receiverScript}=require('./deploy.cjs'),vm=require('node:vm'),logs=[];
 const context={process,console:{log:value=>logs.push(value)},require(name){
  if(name==='os')return {homedir:()=>f.root};
  if(name==='node:child_process')return {execFileSync:()=> '\"IOPlatformUUID\" = \"ABC-123\"'};
  return require(name);
 }};
 for(const operation of ['identity','inspect'])vm.runInNewContext(receiverScript(operation,operation==='inspect'?[f.binding.owner]:[]),{...context});
 assert.equal(JSON.parse(logs[0]).hardwareUuid,'ABC-123');assert.equal(JSON.parse(logs[1]).bindingSha256,f.hash);
 assert.throws(()=>receiverScript('delete',[]));
 const {spawnSync}=require('node:child_process');
 for(const args of [['--recover-transfer','bad','bad'],['--invalid']]){
  const result=spawnSync(process.execPath,[path.join(__dirname,'deploy.cjs'),...args],{encoding:'utf8'});
  assert.equal(result.status,1);assert.match(result.stderr,/Exact original transfer|Use deploy/);
 }
});
test('successful transfer closure archives custody without releasing candidate acceptance',t=>{
 const f=fixture(t);f.reserve();f.custody.claim(f.state,f.binding.owner,f.hash,f.binding.sourceSha,f.binding.artifactSha256);
 const before=fs.readFileSync(path.join(f.state,'candidate.lock/owner.json'));
 assert.throws(()=>f.custody.complete(f.state,f.binding.owner,f.hash,'9'.repeat(40),f.binding.artifactSha256));
 f.custody.complete(f.state,f.binding.owner,f.hash,f.binding.sourceSha,f.binding.artifactSha256);
 assert.ok(!fs.existsSync(path.join(f.state,'transfer.lock')));
 assert.equal(JSON.parse(fs.readFileSync(path.join(f.state,'closed-transfers',f.binding.owner,'recovery.json'))).status,'installed-transfer-closed');
 assert.deepEqual(fs.readFileSync(path.join(f.state,'candidate.lock/owner.json')),before);
 assert.throws(()=>f.custody.recover(f.state,f.binding.owner,f.hash,f.proof));
});
test('unrecognized candidate stays blocked without manufacturing receiver exit evidence',t=>{
 const f=fixture(t);fs.writeFileSync(path.join(f.state,'candidate.lock/owner.json'),'unrecognized owner');
 f.block();assert.ok(!fs.existsSync(path.join(f.state,'transfer.lock/receiver-exit.json')));
 assert.throws(()=>f.custody.recover(f.state,f.binding.owner,f.hash,f.proof));
});
test('native attestation reads canonical original launch/run/receipt and rejects uncertain or changed producer',t=>{
 const f=fixture(t),state=path.join(f.root,'origin');fs.mkdirSync(state,{mode:0o700});
 const p=f.binding.producer,at=path.join(state,'commands',p.pipelineId,p.runId,p.attemptId),receiptPath=path.join(at,'receipt.json');
 const privateToken=uuid();
 const plan={script:p.script,runId:p.runId,sourceCommit:p.sourceSha,configRevision:p.configRevision,token:privateToken,stateDirectory:state,receiptPath};
 const receipt={token:privateToken,supervisorPid:p.supervisorIdentity.pid,supervisorIdentity:p.supervisorIdentity,startedAt:'2026-11-13T16:41:00.370Z',status:'failed',executionStarted:true,exitCode:1,closureConfirmed:true,completedAt:f.proof.completedAt};
 const attempt={id:p.attemptId,kind:'command',status:'failed',token:privateToken,supervisorPid:p.supervisorIdentity.pid,notificationScope:{deviceId:p.deviceId},closureConfirmed:true,exitCode:1,completedAt:receipt.completedAt};
 const run={id:p.runId,pipelineId:p.pipelineId,sourceCommit:p.sourceSha,configRevision:p.configRevision,nodes:[{key:'staging',command:'deploy'}],commands:[{key:'staging',attempts:[attempt]}]};
 json(path.join(at,'launch.json'),plan);json(receiptPath,receipt);json(path.join(state,'runs',p.pipelineId,p.runId+'.json'),run);
 const proof=nativeProducer(state,p.pipelineId,p.runId,p.attemptId,true);assert.equal(proof.producer.launchSha256,sha(JSON.stringify(plan)));assert.equal(proof.exitCode,1);assert.equal(proof.producer.tokenSha256,sha(privateToken));assert.ok(!JSON.stringify(proof).includes(privateToken));
 for(const patch of [{closureConfirmed:false},{status:'running'},{exitCode:0},{supervisorIdentity:{...p.supervisorIdentity,pid:12345}}]){
  json(receiptPath,{...receipt,...patch});assert.throws(()=>nativeProducer(state,p.pipelineId,p.runId,p.attemptId,true));
 }
 json(receiptPath,{...receipt,status:'running'});attempt.status='running';json(path.join(state,'runs',p.pipelineId,p.runId+'.json'),run);
 const env={AGLIT_PACKAGE_CD_STATE_DIRECTORY:state,AGLIT_PIPELINE_RESULT_FILE:path.join(at,'command-result.json'),AGLIT_PIPELINE_RUN_ID:p.runId,AGLIT_PIPELINE_SOURCE_COMMIT:p.sourceSha,AGLIT_PIPELINE_CONFIG_REVISION:p.configRevision};
 assert.equal(currentProducer(p.sourceSha,env).attemptId,p.attemptId);
 assert.throws(()=>currentProducer('9'.repeat(40),env));assert.throws(()=>currentProducer(p.sourceSha,{}));
});

test('remote staging worker attests the installed supervisor and recovers only its confirmed exit',t=>{
 const f=fixture(t),state=path.join(f.root,'runner');fs.mkdirSync(state,{mode:0o700});
 const p=f.binding.producer,at=path.join(state,'external','commands',p.attemptId,uuid()),receiptPath=path.join(at,'receipt.json');
 const token=uuid(),sourceDeviceId=uuid();
 const request={authorizationId:uuid(),pipelineId:p.pipelineId,runId:p.runId,sourceAttemptId:uuid(),
  nodeKey:'staging',sourceCommit:p.sourceSha,configRevision:p.configRevision,kind:'command',
  command:'deploy:staging:artifact',scriptSha256:'9'.repeat(64)};
 const row={...request,id:p.attemptId,request,requestSha256:sha(JSON.stringify(request)),token,
  attemptDirectory:at,sourceDeviceId,targetDeviceId:p.deviceId,verified:{sourceDeviceId,targetDeviceId:p.deviceId},
  executionStarted:true,status:'running'};
 const plan={script:request.command,runId:p.runId,sourceCommit:p.sourceSha,configRevision:p.configRevision,token,stateDirectory:state,receiptPath};
 const receipt={token,supervisorPid:p.supervisorIdentity.pid,supervisorIdentity:p.supervisorIdentity,status:'running',executionStarted:true};
 const rowPath=path.join(state,'external','receipts',p.attemptId+'.json');
 json(path.join(at,'launch.json'),plan);json(receiptPath,receipt);json(rowPath,row);
 const env={AGLIT_PACKAGE_CD_STATE_DIRECTORY:state,AGLIT_PIPELINE_RESULT_FILE:path.join(at,'command-result.json'),
  AGLIT_PIPELINE_RUN_ID:p.runId,AGLIT_PIPELINE_SOURCE_COMMIT:p.sourceSha,AGLIT_PIPELINE_CONFIG_REVISION:p.configRevision};
 const producer=currentProducer(p.sourceSha,env);
 assert.equal(producer.deviceId,p.deviceId);assert.equal(producer.attemptId,p.attemptId);
 assert.equal(producer.launchSha256,sha(JSON.stringify(plan)));
 assert.throws(()=>currentProducer(p.sourceSha,{...env,AGLIT_PIPELINE_RESULT_FILE:path.join(path.dirname(at),uuid(),'command-result.json')}));
 assert.throws(()=>nativeProducer(state,p.pipelineId,p.runId,p.attemptId,true));
 json(rowPath,{...row,sourceAttemptId:uuid()});assert.throws(()=>currentProducer(p.sourceSha,env),/binding differs/);
 const closure={status:'failed',closureConfirmed:true,exitCode:1,completedAt:f.proof.completedAt};
 json(receiptPath,{...receipt,...closure});
 json(rowPath,{...row,...closure,closureConfirmed:false});assert.throws(()=>nativeProducer(state,p.pipelineId,p.runId,p.attemptId,true));
 json(rowPath,{...row,...closure});const proof=nativeProducer(state,p.pipelineId,p.runId,p.attemptId,true);
 assert.deepEqual(proof.producer,producer);assert.equal(proof.exitCode,1);assert.ok(!JSON.stringify(proof).includes(token));
});

test('the next deployment archives the failed candidate and preserves the live release',t=>{
 const f=fixture(t),lease=path.join(f.state,'candidate.lock'),current=path.join(f.state,'current');
 const manifest=path.join(fs.realpathSync(current),'manifest.json');
 fs.writeFileSync(manifest,JSON.stringify({sourceSha:f.binding.sourceSha}),{mode:0o644});
 const installed={...f.binding,artifactSha256:sha(fs.readFileSync(manifest))};
 const hash=sha(JSON.stringify(installed));
 json(path.join(lease,'owner.json'),{...f.candidate,sourceSha:installed.sourceSha,artifactSha256:installed.artifactSha256});
 f.custody.reserve(f.state,installed);
 f.custody.claim(f.state,installed.owner,hash,installed.sourceSha,installed.artifactSha256);
 f.custody.complete(f.state,installed.owner,hash,installed.sourceSha,installed.artifactSha256);
 const next={...installed.producer,runId:uuid(),attemptId:uuid()};
 const pending={...installed,owner:uuid(),producer:next},pendingHash=sha(JSON.stringify(pending));
 f.custody.reserve(f.state,pending);
 f.custody.claim(f.state,pending.owner,pendingHash,pending.sourceSha,pending.artifactSha256);
 assert.throws(()=>f.custody.candidate(f.state,pending.owner,pendingHash),{code:'EEXIST'});
 const proof={kind:'staging-candidate-failure-v1',producer:installed.producer,receiptId:uuid(),
  nodeKey:'staging-acceptance',receiptSha256:f.proof.receiptSha256,completedAt:f.proof.completedAt};
 const bytes=fs.readFileSync(path.join(lease,'owner.json')),leaseHash=sha(bytes),link=fs.readlinkSync(current);
 assert.throws(()=>f.custody.recoverCandidate(f.state,leaseHash,next,proof),/Transfer custody must close/);
 f.custody.recover(f.state,pending.owner,pendingHash,{...f.proof,producer:next});
 assert.deepEqual(f.custody.pending(f.state).candidate,{binding:installed,leaseSha256:leaseHash,slot:'b'});
 assert.throws(()=>f.custody.recoverCandidate(f.state,leaseHash,next,{...proof,producer:next}));
 assert.throws(()=>f.custody.recoverCandidate(f.state,leaseHash,{...next,runId:installed.producer.runId},proof));
 const rename=fs.renameSync;
 const interrupted=t.mock.method(fs,'renameSync',(from,to)=>{
  if(from===lease)throw Error('simulated interruption before lease move');
  return rename(from,to);
 });
 assert.throws(()=>f.custody.recoverCandidate(f.state,leaseHash,next,proof),/simulated interruption/);
 interrupted.mock.restore();
 assert.deepEqual(fs.readdirSync(lease),['owner.json']);
 f.custody.recoverCandidate(f.state,leaseHash,next,proof);
 const archive=path.join(f.state,'closed-candidates',leaseHash);
 assert.deepEqual(fs.readFileSync(path.join(archive,'lease/owner.json')),bytes);
 assert.equal(JSON.parse(fs.readFileSync(path.join(archive,'disposition.json'))).proof.receiptId,proof.receiptId);
 assert.equal(fs.readlinkSync(current),link);
 assert.equal(f.custody.pending(f.state),null);
 const later={...pending,owner:uuid()};f.custody.reserve(f.state,later);
 assert.equal(f.custody.pending(f.state).transfer.binding.owner,later.owner);
});

test('a superseded candidate requires the original controller to close both unstarted checks',t=>{
 const f=fixture(t),previous=f.binding.producer,state=f.state;
 const next={...previous,runId:uuid(),attemptId:uuid(),sourceSha:'3'.repeat(40)};
 const base=(p,createdAt)=>({id:p.runId,pipelineId:p.pipelineId,sourceCommit:p.sourceSha,configRevision:p.configRevision,createdAt});
 const installedAttemptId=uuid(),nextAttemptId=uuid();
 const stage={key:'staging',status:'succeeded',attempts:[{id:installedAttemptId,closureConfirmed:true,execution:{receiptId:previous.attemptId}}]};
 const skipped=key=>({key,status:'skipped',reason:'Superseded by latest queued source',attempts:[]});
 const old={...base(previous,'2026-11-13T16:30:00Z'),status:'interrupted',supersededBy:next.sourceSha,completedAt:f.proof.completedAt,
  commands:[stage,skipped('staging-readiness'),skipped('staging-acceptance')]};
 const replacement={...base(next,'2026-11-13T16:45:00Z'),commands:[{key:'staging',
  attempts:[{id:nextAttemptId,kind:'remote',admissionSubmitted:true}]}]};
 const file=id=>path.join(state,'runs',previous.pipelineId,id+'.json');
 json(file(previous.runId),old);json(file(next.runId),replacement);
 json(path.join(state,'state.json'),{pipelines:{[previous.pipelineId]:{id:previous.pipelineId,activeRunId:next.runId}}});
 const check=()=>supersededCandidate(state,previous,next,installedAttemptId,nextAttemptId);
 assert.equal(check().kind,'staging-candidate-superseded-v1');
 const open=copy(old);open.commands[0].attempts[0].closureConfirmed=false;
 json(file(previous.runId),open);assert.throws(check,/no confirmed closure/);
 const attempted=copy(old);attempted.commands[2].attempts.push({id:uuid(),closureConfirmed:true});
 json(file(previous.runId),attempted);assert.throws(check,/not skipped before admission/);
 json(file(previous.runId),old);
 assert.throws(()=>supersededCandidate(state,previous,next,installedAttemptId,uuid()),/not admitted/);
});
