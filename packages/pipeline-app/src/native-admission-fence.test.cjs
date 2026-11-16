'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {createExternalNodeService}=require('./device-pipeline-external.cjs');
const clone=value=>JSON.parse(JSON.stringify(value));
async function fixture(){
 const records=new Map(),root='/owned/external';
 const deps={stateRoot:'/owned',read:(file,fallback)=>records.has(file)?clone(records.get(file)):fallback,atomic:(file,value)=>records.set(file,clone(value)),validateRepositoryUrl:()=>{},validateBranch:()=>true,repositoryIdentity:value=>value,isDraining:()=>false};
 const service=createExternalNodeService(deps,{});
 const peer={scopeKind:'owner-account',ownerId:'owner',sourceDeviceId:crypto.randomUUID(),targetDeviceId:crypto.randomUUID(),sourceKeyFingerprint:'a'.repeat(64),targetKeyFingerprint:'b'.repeat(64)};
 const grant=await service.createNativeAuthorization({...peer,actorEmail:'owner@example.com',sourcePipelineId:'pipeline-mobile',repositoryUrl:'https://github.com/example/repo.git',branch:'master',configPath:'packages/mobile-app/.aglit/pipelines.yaml'});
 const input={authorizationId:grant.id,pipelineId:grant.sourcePipelineId,runId:crypto.randomUUID(),sourceAttemptId:crypto.randomUUID(),nodeKey:'android/build',sourceCommit:'c'.repeat(40),configRevision:'d'.repeat(64),kind:'command',command:'build:android',scriptSha256:'e'.repeat(64)};
 return {service,records,root,peer,input,deps};
}
test('missing receipt cancellation fences late admission and survives restart',async()=>{
 const f=await fixture(),receipt=await f.service.cancelExternalNode(f.input,f.peer);
 assert.equal(receipt.status,'failed');assert.equal(receipt.closureConfirmed,true);assert.equal(receipt.executionStarted,false);
 assert.ok(receipt.completedAt);assert.equal(receipt.exitCode,undefined);
 assert.deepEqual(await f.service.cancelExternalNode(Object.fromEntries(Object.entries(f.input).reverse()),f.peer),receipt);
 assert.deepEqual(await f.service.admitExternalNode(f.input,f.peer),receipt);
 const restarted=createExternalNodeService(f.deps,{});
 assert.deepEqual(await restarted.admitExternalNode(f.input,f.peer),receipt);
 assert.deepEqual(f.records.get(f.root+'/index.json').active,[]);
 await assert.rejects(restarted.admitExternalNode({...f.input,scriptSha256:'f'.repeat(64)},f.peer),/different plan/);
});
test('cancel wins while queued tick observation yields; no preparation is started',async()=>{
 const f=await fixture(),queued=await f.service.admitExternalNode(f.input,f.peer);
 const ticking=f.service.tick();
 const cancelled=await f.service.cancelExternalNode(f.input,f.peer);await ticking;
 assert.equal(cancelled.id,queued.id);assert.equal(cancelled.closureConfirmed,true);
 assert.equal(f.records.get(f.root+'/receipts/'+queued.id+'.json').preparationStartedAt,undefined);
 assert.deepEqual(f.records.get(f.root+'/index.json').active,[]);
});
test('preparation, native writer, host and retained custody never get synthetic closure',async()=>{
 for(const ownership of [{preparationStartedAt:new Date().toISOString()},{executionStarted:true},{attemptDirectory:'/owned/command'},{task:{taskId:'task'}},{hostExecution:{}},{parentCustodyReference:'lease'},{custodyReleasePending:true},{repair:{status:'running'}}]){
  const f=await fixture(),receipt=await f.service.admitExternalNode(f.input,f.peer),file=f.root+'/receipts/'+receipt.id+'.json';
  const row={...f.records.get(file),...ownership};f.records.set(file,row);
  await f.service.cancelExternalNode(f.input,f.peer);
  assert.deepEqual(f.records.get(file),row);assert.deepEqual(f.records.get(f.root+'/index.json').active,[receipt.id]);
 }
});
test('changed owner, target, source, grant or immutable tuple cannot fence',async()=>{
 const f=await fixture();
 for(const peer of [{...f.peer,ownerId:'other'},{...f.peer,targetDeviceId:crypto.randomUUID()},{...f.peer,sourceDeviceId:crypto.randomUUID()}])await assert.rejects(f.service.cancelExternalNode(f.input,peer));
 await assert.rejects(f.service.cancelExternalNode({...f.input,authorizationId:crypto.randomUUID()},f.peer));
 const queued=await f.service.admitExternalNode(f.input,f.peer);
 await assert.rejects(f.service.cancelExternalNode({...f.input,sourceCommit:'f'.repeat(40)},f.peer),/different plan/);
 assert.deepEqual(f.records.get(f.root+'/index.json').active,[queued.id]);
});

test('a legacy revoked route continues to bind receipts through Anywhere Access',async()=>{
 const {records,root,peer,input,deps}=await fixture();
 const index=records.get(root+'/index.json');
 const old=index.authorizations[input.authorizationId];
 old.revokedAt=new Date().toISOString();
 const service=createExternalNodeService(deps,{});
 const {id,createdAt,revokedAt,...scope}=old;
 const route=await service.createNativeAuthorization(scope);
 assert.equal(route.id,id);
 assert.equal(route.revokedAt,undefined);
 const receipt=await service.admitExternalNode(input,peer);
 assert.ok(receipt.id);
 await assert.rejects(service.admitExternalNode(input,{...peer,targetKeyFingerprint:'f'.repeat(64)}),/binding differs/);
});

test('closed runner work sends a receipt hint and ignores the legacy push outbox', async () => {
 const {records,root,peer,input,deps}=await fixture();
 const outbox=root+'/notifications.json', legacy={'old:closed':{event:'failed'}};
 records.set(outbox,legacy);
 let outboxReads=0,outboxWrites=0,pushes=0;
 const read=deps.read,atomic=deps.atomic;
 deps.read=(file,fallback)=>{if(file===outbox)outboxReads++;return read(file,fallback);};
 deps.atomic=(file,value)=>{if(file===outbox)outboxWrites++;return atomic(file,value);};
 const settlements=[];
 const service=createExternalNodeService(deps,{
  agentAdapter:{notifyExecution:async()=>{pushes++;return {delivered:false};}},
  executionAdapter:{publishReceiptReady:async(grant,event)=>{settlements.push({grant,event});return true;}},
 });
 const queued=await service.admitExternalNode(input,peer);
 const receipt=await service.cancelExternalNode(input,peer);
 assert.equal(receipt.id,queued.id);
 assert.equal(receipt.closureConfirmed,true);
 await service.tick();
 await service.tick();
 assert.equal(settlements.length,1);
 assert.equal(settlements[0].grant.id,input.authorizationId);
 assert.equal(settlements[0].event.receiptId,receipt.id);
 assert.deepEqual({outboxReads,outboxWrites,pushes},{outboxReads:0,outboxWrites:0,pushes:0});
 assert.deepEqual(records.get(outbox),legacy);
 assert.deepEqual(records.get(root+'/index.json').receiptReady,{});
});
