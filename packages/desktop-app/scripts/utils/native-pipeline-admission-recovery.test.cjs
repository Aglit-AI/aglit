'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),crypto=require('node:crypto'),ts=require('typescript');
const root=path.resolve(__dirname,'../../../..');
function load(relative,mocks={}) {
 const filename=path.join(root,relative),module={exports:{}};
 const compiled=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true},reportDiagnostics:true});
 assert.deepEqual(compiled.diagnostics,[]);
 vm.runInNewContext(compiled.outputText,{require:name=>Object.hasOwn(mocks,name)?mocks[name]:require(name),module,exports:module.exports,Buffer,process,console},{filename});
 return module.exports;
}
const parser=load('packages/types/src/pipeline-native-execution.ts');
const source=crypto.randomUUID(),target=crypto.randomUUID(),pipelineId='pipeline-fixture',runId=crypto.randomUUID(),attemptId=crypto.randomUUID();
const script='fixture-native-build',hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const pairs=[0,1].map(()=>crypto.generateKeyPairSync('rsa',{modulusLength:2048}));
const fp=key=>hash(key.export({type:'spki',format:'der'})),pub=key=>key.export({type:'spki',format:'pem'});
const peer={sourceDeviceId:source,targetDeviceId:target,scopeKind:'owner-account',ownerId:'owner',sourceKeyFingerprint:fp(pairs[0].publicKey),targetKeyFingerprint:fp(pairs[1].publicKey)};
async function destination(kind='command',agentAdapter) {
 const files=new Map();let writes=0;
 const {createExternalNodeService}=require('../../../pipeline-app/src/device-pipeline-external.cjs');
 const service=createExternalNodeService({stateRoot:'/fixture',read:(f,fallback)=>files.get(f)??fallback,atomic:(f,v)=>{writes++;files.set(f,structuredClone(v));},
  getPipeline:()=>({nodes:[]}),validateRepositoryUrl(){},validateBranch:()=>true,repositoryIdentity:v=>v},{agentAdapter});
 const grant=await service.createNativeAuthorization({...peer,sourcePipelineId:pipelineId,actorEmail:'owner@example.invalid',repositoryUrl:'https://example.invalid/repo.git',branch:'master',configPath:'packages/host-app/.aglit/pipelines.yaml'});
 const admission={authorizationId:grant.id,pipelineId,runId,nodeKey:'mac-store/build',sourceCommit:'a'.repeat(40),configRevision:'b'.repeat(64),kind,...(kind==='agent'?{instructionSha256:hash('browser acceptance')}:{command:'build:mac-app-store',scriptSha256:hash(script)}),sourceAttemptId:attemptId};
 const receipt=await service.admitExternalNode(admission,peer);
 return {service,admission,receipt,files,writes:()=>writes,selector:{authorizationId:grant.id,runId,nodeKey:admission.nodeKey,sourceAttemptId:attemptId}};
}
test('original admission lookup is read-only, exact, and cannot replay missing or changed attempts',async()=>{
 const f=await destination(),verified={...peer,authorizationId:f.admission.authorizationId},before=f.writes();
 assert.equal((await f.service.getExternalNodeReceipt(f.selector,verified)).id,f.receipt.id);
 assert.equal(f.writes(),before);
 for(const selector of [{...f.selector,sourceAttemptId:crypto.randomUUID()},{...f.selector,runId:crypto.randomUUID()},{...f.selector,nodeKey:'windows/build'},{...f.selector,receiptId:f.receipt.id}])
  await assert.rejects(f.service.getExternalNodeReceipt(selector,verified));
 for(const changed of [{...verified,ownerId:'other'},{...verified,sourceKeyFingerprint:'0'.repeat(64)},{...verified,targetDeviceId:source},{...verified,authorizationId:crypto.randomUUID()}])
  await assert.rejects(f.service.getExternalNodeReceipt(f.selector,changed));
 assert.equal(f.writes(),before);
 assert.equal(f.files.get('/fixture/external/index.json').active.length,1);
});
test('strict receipt parser rejects mixed selectors and untrusted extra scope',()=>{
 const selector={authorizationId:crypto.randomUUID(),runId,nodeKey:'mac-store/build',sourceAttemptId:attemptId};
 assert.equal(parser.parsePipelineNativeReceiptRead(selector),selector);
 for(const extra of [{receiptId:crypto.randomUUID()},{ownerId:'claimed'},{nodeKey:'../build'},{sourceAttemptId:'invalid'}])
  assert.throws(()=>parser.parsePipelineNativeReceiptRead({...selector,...extra}));
 assert.throws(()=>parser.parsePipelineNativeReceiptRead({authorizationId:selector.authorizationId,runId}));
});
test('adapter recovers the exact receipt using only reads and rejects a changed frozen plan',async()=>{
 const f=await destination(),calls=[];
 let binding={...peer,authorizationId:f.admission.authorizationId,sourcePipelineId:pipelineId,nodeKey:f.admission.nodeKey,actorEmail:'owner@example.invalid'};
 let tamper=false;
 const mocks={'../devices/installed-device-employee':{},'../devices/private-employee-tools':{},'../../config/remote-config':{getPublicApiBaseUrl:()=> 'https://example.invalid'},
  tsyringe:{container:{resolve:()=>({})}},'@aglit-ai/types/pipeline-native-execution':parser,'./file-storage-manager':{},
  '@aglit-ai/runtime-api/node/conversations/session-config-utils':{getLocalSessionDeviceId:()=>source},'../remote/notification-session-scope':{},
  './native-pipeline-owner-scope':{ownerPipelineEmployeeId:()=> 'fixture',resolveOwnerPipelineEndpoints:async()=>({ownerId:'owner',email:'owner@example.invalid',keys:new Map([[source,pub(pairs[0].publicKey)],[target,pub(pairs[1].publicKey)]])})},
  '@aglit-ai/crypto/managed-device-request':{readManagedDeviceIdentity:()=>({keyFingerprint:peer.sourceKeyFingerprint}),signedManagedDeviceRequest:async({path,body})=>{
   calls.push(path);assert.ok(path.endsWith('/receipts'),'recovery must never submit an admission');
   const value=await f.service.getExternalNodeReceipt(parser.parsePipelineNativeReceiptRead(body),{...peer,authorizationId:body.authorizationId});
   return tamper?{...value,sourceCommit:'c'.repeat(40)}:value;
  }}};
 const {createNativePipelineExecutionAdapter}=load('packages/desktop-app/api/src/services/core/native-pipeline-execution-adapter.ts',mocks);
 const adapter=createNativePipelineExecutionAdapter({resolveBinding:async()=>binding});
 const input={pipelineId,runId,sourceCommit:f.admission.sourceCommit,configRevision:f.admission.configRevision,admissionKey:attemptId,node:{key:f.admission.nodeKey,command:f.admission.command,platform:'darwin'},scriptSha256:hash(script)};
 const reference=await adapter.recoverAdmission(input);
 assert.equal(reference.receiptId,f.receipt.id);assert.equal(reference.sourceAttemptId,attemptId);
 await assert.rejects(adapter.recoverAdmission({...input,scriptSha256:'0'.repeat(64)}),/admission changed/);
 tamper=true;await assert.rejects(adapter.recoverAdmission(input),/admission changed/);tamper=false;
 binding={...binding,targetKeyFingerprint:'0'.repeat(64)};await assert.rejects(adapter.recoverAdmission(input),/registration changed/);
 assert.equal(calls.length,3);
});
for(const recovered of [true,false])test('persisted controller '+(recovered?'recovers and closes':'retains uncertainty for')+' an admission with no reference, with zero starts',async()=>{
 const {createDevicePipelineService}=require('../../../pipeline-app/src/device-pipeline-service.cjs');
 const directory=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'pipeline-admission-recovery-'));fs.chmodSync(directory,0o700);
 const write=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});};
 const node={key:'mac-store/build',command:'build:mac-app-store',platform:'darwin',needs:[],retry:'manual'};
 const attempt={id:attemptId,kind:'remote',status:'interrupted',admissionSubmitted:true,closureConfirmed:false,error:'Controller operation could not be confirmed; inspect saved execution evidence'};
 const run={id:runId,pipelineId,sourceCommit:'a'.repeat(40),configRevision:'b'.repeat(64),createdAt:new Date().toISOString(),status:'waiting',packagePath:'packages/host-app',nodes:[node],config:{repair:{enabled:false}},scriptDefinitions:{[node.command]:script},commands:[{id:node.key,key:node.key,status:'interrupted',attempts:[attempt]}]};
 const runFile=path.join(directory,'runs',pipelineId,runId+'.json');
 write(runFile,run);write(path.join(directory,'state.json'),{version:1,repositories:{},pipelines:{[pipelineId]:{id:pipelineId,activeRunId:runId,runIds:[runId],gates:{}}}});
 let starts=0,reads=0,polls=0,service;
 try{
  // Reproduce the original product behavior against the same durable run:
  // no observation capability leaves the admitted command held indefinitely.
  service=createDevicePipelineService({stateRoot:directory,executionAdapter:{start:async()=>{starts++;throw Error('must not replay');},poll:async()=>{throw Error('missing reference must not poll');}}});
  await service.tick();
  const unsupported=JSON.parse(fs.readFileSync(runFile)).commands[0];
  assert.equal(unsupported.status,'interrupted');
  assert.equal(unsupported.attempts[0].lastRemoteObservationAt,undefined,'no lookup capability must not consume a recovery observation');
  await service.close();
  service=createDevicePipelineService({stateRoot:directory,executionAdapter:{
   start:async()=>{starts++;throw Error('must not replay');},
   recoverAdmission:async input=>{reads++;assert.equal(input.admissionKey,attemptId);assert.equal(input.scriptSha256,hash(script));if(!recovered)throw Error('Original native admission receipt unavailable');return {receiptId:'original'};},
   poll:async reference=>{polls++;assert.equal(reference.receiptId,'original');return {status:'succeeded',closureConfirmed:true,exitCode:0,completedAt:new Date().toISOString()};}
  }});
  await service.tick();
  const actual=JSON.parse(fs.readFileSync(runFile));
  assert.equal(starts,0);assert.equal(reads,1);assert.equal(polls,recovered?1:0);
  assert.equal(actual.commands[0].attempts.length,1);
  assert.equal(actual.commands[0].attempts[0].id,attemptId);
  assert.equal(actual.commands[0].status,recovered?'succeeded':'interrupted');
  assert.equal(actual.commands[0].attempts[0].closureConfirmed,recovered);
  assert.equal(actual.status,recovered?'succeeded':'waiting');
 }finally{await service?.close();fs.rmSync(directory,{recursive:true,force:true});}
});

for(const fenced of [true,false])test('native cancellation '+(fenced?'closes only positively fenced':'preserves an existing')+' agent admission',async()=>{
 let calls=0;
 const f=await destination('agent',{cancelUnstartedAdmission:async input=>{
  calls++;assert.equal(input.pipelineId,pipelineId);assert.equal(input.runId,runId);
  assert.equal(input.sourceCommit,f.admission.sourceCommit);assert.equal(input.configRevision,f.admission.configRevision);
  assert.equal(input.admissionKey,f.receipt.id);
  return fenced?{status:'cancelled',closureConfirmed:true,completedAt:new Date().toISOString(),error:'late enqueue fenced'}:null;
 }});
 const file='/fixture/external/receipts/'+f.receipt.id+'.json';
 const row=f.files.get(file);Object.assign(row,{status:'interrupted',closureConfirmed:false,executionStarted:true,attemptDirectory:'/fixture/original-attempt',preparationStartedAt:new Date().toISOString()});
 const verified={...peer,authorizationId:f.admission.authorizationId};
 await assert.rejects(f.service.cancelExternalNode(f.admission,{...verified,ownerId:'other'}));
 assert.equal(calls,0,'wrong owner cannot request a fence');
 const receipt=await f.service.cancelExternalNode(f.admission,verified);
 assert.equal(calls,1);assert.equal(receipt.closureConfirmed,fenced);
 assert.equal(receipt.status,fenced?'failed':'interrupted');
 assert.equal(receipt.executionStarted,!fenced,'a positive fence proves no agent started');
 assert.equal(receipt.task,undefined,'cancellation must not manufacture a task reference');
 assert.equal(f.files.get('/fixture/external/index.json').active.includes(f.receipt.id),!fenced);
});

test('cancel step sends the signed request for an already-bound agent and waits for fenced closure',async context=>{
 const {createDevicePipelineService}=require('../../../pipeline-app/src/device-pipeline-service.cjs');
 const directory=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'pipeline-bound-cancel-'));fs.chmodSync(directory,0o700);
 const write=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});};
 context.mock.timers.enable({apis:['Date'],now:Date.parse('2026-11-17T12:00:00Z')});
 const f=await destination('agent',{cancelUnstartedAdmission:async input=>{
  assert.equal(input.admissionKey,f.receipt.id);
  return {status:'cancelled',closureConfirmed:true,completedAt:new Date().toISOString(),error:'late enqueue fenced'};
 }});
 const {authorizationId,sourceCommit,configRevision,nodeKey}=f.admission;
 const verified={...peer,authorizationId};
 const reference={...f.admission,receiptId:f.receipt.id,platform:'darwin',binding:{
  ...verified,platform:'darwin',sourcePipelineId:pipelineId,nodeKey,actorEmail:'owner@example.invalid',
 }};
 const targetRow=f.files.get('/fixture/external/receipts/'+f.receipt.id+'.json');
 Object.assign(targetRow,{status:'interrupted',closureConfirmed:false,executionStarted:true,attemptDirectory:'/fixture/original-attempt'});
 let cancellationCalls=0;
 const mocks={
  '../../config/remote-config':{getPublicApiBaseUrl:()=> 'https://example.invalid'},
  tsyringe:{container:{resolve:()=>({})}},'@aglit-ai/types/pipeline-native-execution':parser,'./file-storage-manager':{},
  '../devices/installed-device-employee':{},'../devices/private-employee-tools':{},
  '../remote/notification-session-scope':{},
  '@aglit-ai/runtime-api/node/conversations/session-config-utils':{getLocalSessionDeviceId:()=>source},
  './native-pipeline-owner-scope':{ownerPipelineEmployeeId:()=> 'fixture',resolveOwnerPipelineEndpoints:async()=>({
   ownerId:'owner',email:'owner@example.invalid',keys:new Map([[source,pub(pairs[0].publicKey)],[target,pub(pairs[1].publicKey)]])
  })},
  '@aglit-ai/crypto/managed-device-request':{
   readManagedDeviceIdentity:()=>({keyFingerprint:peer.sourceKeyFingerprint}),
   signedManagedDeviceRequest:async({path,body,targetDeviceId})=>{
    assert.equal(targetDeviceId,target);
    if(path.endsWith('/cancellations')){
     assert.deepEqual({...body},f.admission);
     if(++cancellationCalls===1)throw Error('original runner temporarily unavailable');
     return f.service.cancelExternalNode(body,verified);
    }
    if(path.endsWith('/receipts'))return f.service.getExternalNodeReceipt(body.receiptId,verified);
    if(path.endsWith('/logs'))return {available:false,complete:false,truncated:false,chunks:[]};
    assert.fail('A cancellation must never send a new admission');
   }
  }
 };
 const {createNativePipelineExecutionAdapter}=load('packages/desktop-app/api/src/services/core/native-pipeline-execution-adapter.ts',mocks);
 const adapter=createNativePipelineExecutionAdapter({resolveBinding:async()=>assert.fail('Cancellation must use the frozen runner')});
 const node={key:nodeKey,agent:'browser acceptance',needs:[],retry:'manual'};
 const production={key:'production',needs:[],manualApproval:true,enabledByDefault:false};
 const attempt={id:attemptId,kind:'remote',status:'interrupted',admissionSubmitted:true,closureConfirmed:false,
  execution:reference,lastRemoteObservationAt:Date.now()-120_000};
 const productionCommand={id:production.key,key:production.key,status:'pending',attempts:[]};
 const run={id:runId,pipelineId,repositoryId:'repo',sourceCommit,configRevision,createdAt:new Date().toISOString(),status:'waiting',
  packagePath:'packages/host-app',config:{version:1,name:'Fixture',stages:[{id:'acceptance',task:{employeeId:'fixture',message:node.agent}},{id:production.key,command:'echo Production',manualApproval:true,enabledByDefault:false}]},nodes:[node,production],
  commands:[{id:nodeKey,key:nodeKey,status:'interrupted',attempts:[attempt]},productionCommand]};
 const runFile=path.join(directory,'runs',pipelineId,runId+'.json');
 write(runFile,run);write(path.join(directory,'state.json'),{version:1,repositories:{repo:{id:'repo',repositoryUrl:'https://example.invalid/repo.git',lastCheckedAt:new Date().toISOString()}},
  pipelines:{[pipelineId]:{id:pipelineId,activeRunId:runId,runIds:[runId],gates:{}}}});
 const readRun=()=>JSON.parse(fs.readFileSync(runFile));
 const service=createDevicePipelineService({stateRoot:directory,executionAdapter:adapter});
 try{
  await service.tick();
  assert.equal(cancellationCalls,0,'ordinary reconciliation only observes the bound receipt');
  await service.cancelCommand(pipelineId,runId,nodeKey,attemptId);
  await service.tick();
  assert.equal(cancellationCalls,1);
  assert.equal(readRun().commands[0].attempts[0].closureConfirmed,false);
  await service.tick();
  assert.equal(cancellationCalls,1,'transient errors must not cause a tight retry loop');
  context.mock.timers.tick(60_000);
  await service.tick();
  const [step,heldProduction]=readRun().commands;
  assert.equal(cancellationCalls,2);
  assert.equal(step.status,'skipped',step.attempts[0].observationError);
  assert.equal(step.attempts.length,1);
  assert.equal(step.attempts[0].closureConfirmed,true);
  assert.deepEqual(step.attempts[0].execution,reference);
  assert.equal(heldProduction.status,'pending');
  assert.deepEqual(heldProduction.attempts,[]);
  assert.equal(f.files.get('/fixture/external/index.json').active.includes(f.receipt.id),false);
 }finally{await service.close();fs.rmSync(directory,{recursive:true,force:true});}
});
