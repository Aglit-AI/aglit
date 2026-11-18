'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),Module=require('node:module');
const {createDevicePipelineService}=require('./device-pipeline-service.cjs');
const {createControllerParentBridge}=require('./pipeline-controller-parent-bridge.cjs');
const hash=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
function write(file,value){fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});}
function fixture(){
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'pipeline-command-handoff-'));fs.chmodSync(root,0o700);
 const pipelineId='pipeline-fixture',runId='run-fixture',attemptId='attempt-fixture',sourceCommit='a'.repeat(40),configRevision='b'.repeat(64),token=crypto.randomUUID();
 const directory=path.join(root,'commands',pipelineId,runId,attemptId),launchPath=path.join(directory,'launch.json'),receiptPath=path.join(directory,'receipt.json');
 const run={id:runId,pipelineId,sourceCommit,configRevision,createdAt:new Date().toISOString(),commands:[{id:'check',attempts:[{id:attemptId,kind:'command',token,status:'running'}]}]};
 const oldSupervisor=path.join(root,'original-signed-generation','device-pipeline-command.js');
 const owners=[{pipelineId,runId,attemptId,sourceCommit,configRevision,kind:'command',reference:{launchPath,receiptPath,token,supervisorPath:oldSupervisor,heldUnknown:false}}];
 const closedAt=new Date().toISOString(),drainId=crypto.randomUUID();
 const state={version:1,repositories:{},pipelines:{[pipelineId]:{id:pipelineId,activeRunId:runId,runIds:[runId]}},controllerDrain:{drainId,requestedAt:closedAt,closedAt}};
 const receipt={version:1,drainId,stateSha256:hash(state),closedAt};
 const proof={ownersSha256:hash(owners),proofSha256:hash('original-native-transfer')};
 const handoff={receipt,owners,ownersSha256:hash(owners),transferProofSha256:proof.proofSha256};
 write(path.join(root,'state.json'),state);write(path.join(root,'runs',pipelineId,runId+'.json'),run);
 write(launchPath,{token,runId,sourceCommit,configRevision});write(receiptPath,{token,closureConfirmed:true,status:'failed',exitCode:1});
 write(path.join(root,'controller-handoffs',drainId+'.json'),handoff);write(path.join(root,'controller-parent-transfers',proof.ownersSha256+'.json'),proof);
 const binding={version:1,id:crypto.randomUUID(),manifestSha256:'c'.repeat(64),previousStateSha256:receipt.stateSha256};
 return {root,receipt,binding,handoff,run,launchPath,receiptPath,oldSupervisor,cleanup(){fs.rmSync(root,{recursive:true,force:true});}};
}
function legacyEngine(){
 const filename=require.resolve('./device-pipeline-service.cjs'),m=new Module(filename,module);m.filename=filename;m.paths=module.paths;
 let source=fs.readFileSync(filename,'utf8');source=source.replace('const owners=controllerOwnerReferences(stored.owners),ownersSha256=', 'const owners=controllerOwnerReferences(),ownersSha256=');
 m._compile(source,filename);return m.exports.createDevicePipelineService;
}
test('real SQLite engine reproduces old-generation path mismatch, then resumes exact original native closed owner',async()=>{
 const f=fixture();let service;
 try{
  const bridge=createControllerParentBridge({stateRoot:f.root});
  service=legacyEngine()(bridge.options);await assert.rejects(service.resumeControllerAfterHandoff(f.receipt,f.binding),/Frozen admitted controller owners changed/);await service.close();
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.root,'state.json'))).controllerDrain.drainId,f.receipt.drainId);
  let transferred;const original=bridge.options.controllerOwnershipTransfer;
  service=createDevicePipelineService({...bridge.options,controllerOwnershipTransfer:async input=>{transferred=input;return original(input);}});
  await service.resumeControllerAfterHandoff(f.receipt,f.binding);
  assert.deepEqual(transferred.owners,f.handoff.owners);assert.equal(transferred.owners[0].reference.supervisorPath,f.oldSupervisor);
  const state=JSON.parse(fs.readFileSync(path.join(f.root,'state.json')));assert.equal(state.controllerDrain,undefined);assert.deepEqual(state.controllerActivation,f.binding);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.root,'controller-handoffs',f.receipt.drainId+'.json'))),f.handoff);
  await service.resumeControllerAfterHandoff(f.receipt,f.binding);assert.deepEqual((await service.getControllerActivation(f.binding)).binding,f.binding);
 }finally{await service?.close();f.cleanup();}
});
for(const [name,mutate] of [
 ['changed launch token',f=>{const x=JSON.parse(fs.readFileSync(f.launchPath));x.token=crypto.randomUUID();write(f.launchPath,x);} ],
 ['changed receipt token',f=>write(f.receiptPath,{token:crypto.randomUUID(),closureConfirmed:true})],
 ['changed source',f=>{const x=JSON.parse(fs.readFileSync(f.launchPath));x.sourceCommit='d'.repeat(40);write(f.launchPath,x);}],
 ['changed configuration',f=>{const x=JSON.parse(fs.readFileSync(f.launchPath));x.configRevision='d'.repeat(64);write(f.launchPath,x);}],
 ['tampered owner snapshot',f=>{f.handoff.owners[0].reference.supervisorPath='/claimed.js';write(path.join(f.root,'controller-handoffs',f.receipt.drainId+'.json'),f.handoff);} ],
 ['missing original transfer proof',f=>fs.unlinkSync(path.join(f.root,'controller-parent-transfers',f.handoff.ownersSha256+'.json'))],
 ['different original transfer proof',f=>write(path.join(f.root,'controller-parent-transfers',f.handoff.ownersSha256+'.json'),{ownersSha256:f.handoff.ownersSha256,proofSha256:'f'.repeat(64)})],
])test(name+' denies activation without catalog rewrite',async()=>{
 const f=fixture();let service;try{mutate(f);let calls=0;const bridge=createControllerParentBridge({stateRoot:f.root});service=createDevicePipelineService({...bridge.options,controllerOwnershipTransfer:async input=>{calls++;return bridge.options.controllerOwnershipTransfer(input);}});await assert.rejects(service.resumeControllerAfterHandoff(f.receipt,f.binding));assert.equal(JSON.parse(fs.readFileSync(path.join(f.root,'state.json'))).controllerDrain.drainId,f.receipt.drainId);if(!name.includes('transfer proof'))assert.equal(calls,0);}finally{await service?.close();f.cleanup();}
});
test('unknown original command remains held; reattachment does not fabricate closure',async()=>{
 const f=fixture();let service;try{write(f.receiptPath,{token:f.handoff.owners[0].reference.token,status:'running',closureConfirmed:false});const bridge=createControllerParentBridge({stateRoot:f.root});service=createDevicePipelineService(bridge.options);await service.resumeControllerAfterHandoff(f.receipt,f.binding);assert.equal(JSON.parse(fs.readFileSync(f.receiptPath)).closureConfirmed,false);assert.equal(JSON.parse(fs.readFileSync(path.join(f.root,'runs','pipeline-fixture','run-fixture.json'))).commands[0].attempts[0].status,'running');}finally{await service?.close();f.cleanup();}
});

test('native binding changes during parent observation deny commit',async()=>{
 const f=fixture();let service;try{const bridge=createControllerParentBridge({stateRoot:f.root});service=createDevicePipelineService({...bridge.options,controllerOwnershipTransfer:async input=>{const proof=await bridge.options.controllerOwnershipTransfer(input);const launch=JSON.parse(fs.readFileSync(f.launchPath));launch.configRevision='e'.repeat(64);write(f.launchPath,launch);return proof;}});await assert.rejects(service.resumeControllerAfterHandoff(f.receipt,f.binding),/Original admitted command handoff binding changed/);assert.equal(JSON.parse(fs.readFileSync(path.join(f.root,'state.json'))).controllerDrain.drainId,f.receipt.drainId);}finally{await service?.close();f.cleanup();}
});

test('restart recovers a closed command while preserving an interrupted external agent', {
 skip:process.platform!=='darwin',
}, async () => {
 const f=fixture();
 const pipelineId='pipeline-external',runId=crypto.randomUUID(),id=crypto.randomUUID();
 const authorizationId=crypto.randomUUID(),sourceCommit='a'.repeat(40),configRevision='b'.repeat(64);
 const token=crypto.randomUUID(),parentCustodyReference=crypto.randomUUID();
 const external=path.join(f.root,'external');
 const attemptDirectory=path.join(external,'commands',id,crypto.randomUUID());
 const receiptPath=path.join(attemptDirectory,'receipt.json'),launchPath=path.join(attemptDirectory,'launch.json');
 const rowFile=path.join(external,'receipts',id+'.json');
 const authorization={id:authorizationId,scopeKind:'owner-account',targetKeyFingerprint:'c'.repeat(64),ownerId:'fixture'};
 const verified={fixture:'verified'},request={pipelineId,runId,sourceCommit,configRevision};
 const row={id,authorizationId,verified,request,pipelineId,runId,sourceCommit,configRevision,
  kind:'command',command:'build',executionStarted:true,status:'running',closureConfirmed:false,
  token,parentCustodyReference,attemptDirectory};
 const agentId=crypto.randomUUID(),agentFile=path.join(external,'receipts',agentId+'.json');
 const agent={...row,id:agentId,kind:'agent',command:undefined,nodeKey:'staging-acceptance',status:'interrupted',
  request:{...request,kind:'agent'},token:crypto.randomUUID(),parentCustodyReference:crypto.randomUUID(),
  attemptDirectory:path.join(external,'commands',agentId,crypto.randomUUID())};
 const agentTask={taskId:crypto.randomUUID(),runId:agentId};
 let recovered=null,agentClosed=false;
 const receipt={token,executionStarted:true,status:'failed',exitCode:1,closureConfirmed:true,completedAt:new Date().toISOString()};
 const launch={token,runId,sourceCommit,configRevision,script:'build',receiptPath,stateDirectory:f.root};
 const state={version:1,repositories:{},pipelines:{},controllerActivation:f.binding};
 let service;
 try{
  write(path.join(f.root,'state.json'),state);
  write(path.join(external,'index.json'),{version:1,authorizations:{[authorizationId]:authorization},requests:{},active:[id,agentId]});
  write(rowFile,row);write(agentFile,agent);write(launchPath,launch);
  const bridge=createControllerParentBridge({stateRoot:f.root,agentAdapter:{
   start:async()=>assert.fail('An uncertain admission must never launch a fresh task'),
   recoverAdmission:async input=>{
    assert.deepEqual(input,{admissionKey:agentId,pipelineId,runId,commandId:agent.nodeKey,sourceCommit,configRevision});
    return recovered;
   },
   poll:async reference=>{
    assert.deepEqual(reference,agentTask);
    return agentClosed?{status:'succeeded',closureConfirmed:true,completedAt:receipt.completedAt}:{status:'running'};
   },
  }});
  service=createDevicePipelineService(bridge.options);
  write(receiptPath,{...receipt,status:'running',closureConfirmed:false});
  await assert.rejects(service.prepareControllerActivation(f.binding),/Original parent native lease/);
  write(receiptPath,{...receipt,token:crypto.randomUUID()});
  await assert.rejects(service.prepareControllerActivation(f.binding),/Original parent native lease/);
  write(receiptPath,receipt);write(rowFile,{...row,custodyReleasePending:true});
  await assert.rejects(service.prepareControllerActivation(f.binding),/Original parent native lease/);
  write(rowFile,row);write(launchPath,{...launch,configRevision:'d'.repeat(64)});
  await assert.rejects(service.prepareControllerActivation(f.binding),/Original parent native lease/);
  write(launchPath,launch);
  await service.prepareControllerActivation(f.binding);
  assert.deepEqual((await service.getControllerActivation(f.binding)).binding,f.binding);
  const result=await service.getExternalNodeReceipt(id,{...verified,authorizationId,
   scopeKind:authorization.scopeKind,targetKeyFingerprint:authorization.targetKeyFingerprint,ownerId:authorization.ownerId});
  assert.equal(result.status,'failed');
  assert.equal(result.exitCode,1);
  assert.equal(result.closureConfirmed,true);
  const active=()=>JSON.parse(fs.readFileSync(path.join(external,'index.json'))).active;
  const peer={...verified,authorizationId,scopeKind:authorization.scopeKind,
   targetKeyFingerprint:authorization.targetKeyFingerprint,ownerId:authorization.ownerId};
  const readAgent=()=>service.getExternalNodeReceipt(agentId,peer);
  assert.deepEqual(active(),[agentId]);
  assert.equal((await readAgent()).closureConfirmed,false);
  recovered={...agentTask,runId:crypto.randomUUID()};
  assert.equal((await readAgent()).closureConfirmed,false);
  recovered=agentTask;
  assert.equal((await readAgent()).closureConfirmed,false);
  assert.deepEqual(active(),[agentId]);
  agentClosed=true;
  assert.equal((await readAgent()).status,'succeeded');
  assert.deepEqual(active(),[]);
 }finally{await service?.close();f.cleanup();}
});

test('restart reconciles joined external source preparation without a native launch', {skip:process.platform!=='darwin'}, async()=>{
 const f=fixture(),id=crypto.randomUUID(),authorizationId=crypto.randomUUID(),sourceCommit='a'.repeat(40),configRevision='b'.repeat(64);
 const external=path.join(f.root,'external'),rowFile=path.join(external,'receipts',id+'.json');
 const verified={scopeKind:'owner-account',targetKeyFingerprint:'c'.repeat(64),ownerId:'fixture'};
 const authorization={id:authorizationId,...verified};
 const request={pipelineId:'pipeline-external',runId:crypto.randomUUID(),sourceCommit,configRevision};
 const row={id,authorizationId,verified,request,sourceCommit,configRevision,kind:'command',command:'build',
  executionStarted:false,status:'interrupted',closureConfirmed:false,parentCustodyReference:crypto.randomUUID(),
  reason:'Original external target source custody changed',preparationStartedAt:'2026-11-11T22:42:16Z',completedAt:'2026-11-11T22:42:19Z'};
 let service;
 try{
  write(path.join(f.root,'state.json'),{version:1,repositories:{},pipelines:{},controllerActivation:f.binding});
  write(path.join(external,'index.json'),{version:1,authorizations:{[authorizationId]:authorization},requests:{},active:[id]});
  const bridge=createControllerParentBridge({stateRoot:f.root});
  service=createDevicePipelineService(bridge.options);
  write(rowFile,{...row,reason:'Native preparation generation ended without a positive closure receipt'});
  await assert.rejects(service.prepareControllerActivation(f.binding),/Original parent native lease/);
  write(rowFile,row);
  fs.mkdirSync(path.join(external,'commands',id),{recursive:true,mode:0o700});
  await assert.rejects(service.prepareControllerActivation(f.binding),/Original parent native lease/);
  fs.rmdirSync(path.join(external,'commands',id));
  await service.prepareControllerActivation(f.binding);
  const result=await service.getExternalNodeReceipt(id,{...verified,authorizationId});
  assert.equal(result.status,'failed');
  assert.equal(result.closureConfirmed,true);
  assert.equal(result.executionStarted,false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(external,'index.json'))).active,[]);
 }finally{await service?.close();f.cleanup();}
});

test('controller restarts release fenced external agent custody, with no fabricated task', {
 skip:process.platform!=='darwin',
}, async t=>{
 const {DatabaseSync}=require('node:sqlite');
 const {createTaskAdmissionFence}=require('../../desktop-app/api/src/services/core/sqlite-task-admission-fence.cjs');
 for(const when of ['before','after']) await t.test('restart '+when+' cancellation',async()=>{
  const f=fixture(),id=crypto.randomUUID(),authorizationId=crypto.randomUUID();
  const sourceDeviceId=crypto.randomUUID(),targetDeviceId=crypto.randomUUID();
  const verified={scopeKind:'owner-account',targetKeyFingerprint:'c'.repeat(64),sourceKeyFingerprint:'d'.repeat(64),
   ownerId:'fixture',sourceDeviceId,targetDeviceId};
  const authorization={id:authorizationId,sourcePipelineId:'pipeline-external',...verified};
  const request={authorizationId,pipelineId:authorization.sourcePipelineId,runId:crypto.randomUUID(),
   sourceAttemptId:crypto.randomUUID(),nodeKey:'staging-acceptance',sourceCommit:'a'.repeat(40),
   configRevision:'b'.repeat(64),kind:'agent',instructionSha256:'e'.repeat(64)};
  const external=path.join(f.root,'external'),indexFile=path.join(external,'index.json');
  const rowFile=path.join(external,'receipts',id+'.json');
  const row={...request,id,request,requestSha256:hash(request),verified,sourceDeviceId,targetDeviceId,
   status:'interrupted',executionStarted:true,closureConfirmed:false,parentCustodyReference:crypto.randomUUID(),
   attemptDirectory:path.join(external,'commands',id,crypto.randomUUID())};
  const attemptKey=hash([authorizationId,request.runId,request.nodeKey,request.sourceAttemptId]);
  const database=new DatabaseSync(path.join(f.root,'task-runtime.sqlite'));
  database.exec('CREATE TABLE task_runtime_runs(id TEXT PRIMARY KEY)');
  const fences=createTaskAdmissionFence(database, fn=>(...args)=>{
   database.exec('BEGIN IMMEDIATE');
   try{const result=fn(...args);database.exec('COMMIT');return result;}
   catch(error){database.exec('ROLLBACK');throw error;}
  });
  const selector={runId:id,binding:JSON.stringify([request.pipelineId,request.runId,request.nodeKey,
   request.sourceCommit,request.configRevision,targetDeviceId,'employee','owner@example.test'])};
  const identity={admissionKey:id,pipelineId:request.pipelineId,runId:request.runId,
   commandId:request.nodeKey,sourceCommit:request.sourceCommit,configRevision:request.configRevision};
  const cancelled=fence=>({status:'cancelled',closureConfirmed:true,completedAt:new Date(fence.createdAt).toISOString()});
  const adapter={
   start:async()=>assert.fail('No new task can execute after fencing'),
   poll:async()=>assert.fail('There is no durable task to poll'),
   cancelUnstartedAdmission:async input=>{
    assert.deepEqual(input,identity);
    return cancelled(fences.fence(selector));
   },
   readUnstartedAdmissionFence:async input=>{
    assert.deepEqual(input,identity);
    const fence=fences.read(selector);
    return fence ? cancelled(fence).completedAt : null;
   },
  };
  let service;
  try{
   write(path.join(f.root,'state.json'),{version:1,repositories:{},pipelines:{},controllerActivation:f.binding});
   write(indexFile,{version:1,authorizations:{[authorizationId]:authorization},requests:{[attemptKey]:id},active:[id]});
   write(rowFile,row);
   const bridge=createControllerParentBridge({stateRoot:f.root,agentAdapter:adapter});
   service=createDevicePipelineService(bridge.options);
   const peer={...verified,authorizationId};
   let result;
   if(when==='before'){
    await service.prepareControllerActivation(f.binding);
    result=await service.cancelExternalNode(request,peer);
   }else{
    const closed={...row,status:'failed',executionStarted:false,closureConfirmed:true,
     custodyReleasePending:true,completedAt:new Date().toISOString()};
    write(rowFile,closed);
    await assert.rejects(service.prepareControllerActivation(f.binding),/Original parent native lease/);
    assert.equal(database.prepare('SELECT count(*) AS count FROM task_runtime_admission_fences').get().count,0);
    const expected=cancelled(fences.fence(selector)).completedAt;
    write(rowFile,{...closed,completedAt:new Date(Date.parse(expected)+1).toISOString()});
    await assert.rejects(service.prepareControllerActivation(f.binding),/Original parent native lease/);
    write(rowFile,{...closed,completedAt:expected,nodeKey:'different-step'});
    await assert.rejects(service.prepareControllerActivation(f.binding),/Original parent native lease/);
    write(rowFile,{...closed,completedAt:expected});
    await service.prepareControllerActivation(f.binding);
    result=await service.getExternalNodeReceipt(id,peer);
   }
   assert.equal(result.status,'failed');
   assert.equal(result.executionStarted,false);
   assert.equal(result.closureConfirmed,true);
   assert.equal(result.task,undefined);
   assert.deepEqual(JSON.parse(fs.readFileSync(indexFile)).active,[]);
   assert.equal(JSON.parse(fs.readFileSync(rowFile)).custodyReleasePending,undefined);
   assert.throws(()=>database.prepare('INSERT INTO task_runtime_runs (id) VALUES (?)').run(id),/cancelled before enqueue/);
  }finally{await service?.close();database.close();f.cleanup();}
 });
});
