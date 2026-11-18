'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createDevicePipelineService}=require('./device-pipeline-service.cjs');
const scope={deviceId:'device',employeeId:'employee',ownerEmail:'owner@example.test',ownerId:'owner'};
const cases=['command','remote','agent'].flatMap(kind=>['succeeded','failed'].map(status=>({kind,status,closure:true,delivered:true,hasScope:true}))).concat([
 {kind:'remote',status:'succeeded',closure:false,delivered:true,hasScope:true},
 {kind:'agent',status:'interrupted',closure:true,delivered:true,hasScope:true},
 {kind:'command',status:'succeeded',closure:true,delivered:false,hasScope:true},
 {kind:'command',status:'succeeded',closure:true,delivered:true,hasScope:false},
]);
for(const {kind,status,closure,delivered,hasScope} of cases)test(`${kind} ${status}, closure=${closure}, delivered=${delivered}, scope=${hasScope}`,async t=>{
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'pipeline-notification-'));
 const nodes=[{key:'build',name:'Build',command:'build',needs:[]}],attempt={id:'attempt',kind,status:'running',token:'token',notificationScope:hasScope?scope:undefined,execution:{id:'execution'},task:{id:'task'}};
 const run={id:'run',pipelineId:'pipeline',repositoryId:'repo',sourceCommit:'a'.repeat(40),configRevision:'b'.repeat(64),createdAt:new Date().toISOString(),status:'running',packagePath:'packages/sdk',nodes,config:{version:1,name:'SDK',stages:[]},commands:[{id:'build',key:'build',status:'running',attempts:[attempt]}]};
 const file=path.join(root,'runs/pipeline/run.json');fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,JSON.stringify(run),{mode:0o600});
 fs.writeFileSync(path.join(root,'state.json'),JSON.stringify({version:1,repositories:{repo:{id:'repo',pipelineIds:['pipeline'],lastCheckedAt:'2099-01-01T00:00:00Z'}},pipelines:{pipeline:{id:'pipeline',repositoryId:'repo',status:'running',activeRunId:'run',runIds:['run'],sourceCommit:run.sourceCommit,nodes,gates:{}}}}),{mode:0o600});
 const receipt={token:'token',status,closureConfirmed:closure,completedAt:new Date().toISOString(),exitCode:status==='succeeded'?0:1};
 const dir=path.join(root,'commands/pipeline/run/attempt');fs.mkdirSync(dir,{recursive:true,mode:0o700});fs.writeFileSync(path.join(dir,'receipt.json'),JSON.stringify(receipt),{mode:0o600});
 const sent=[];const options={stateRoot:root,agentAdapter:{start:async()=>assert.fail('must not launch'),poll:async()=>receipt,notifyStepCompleted:async input=>{assert.equal(JSON.parse(fs.readFileSync(file)).commands[0].status,status);sent.push(input);return {delivered};}},executionAdapter:{poll:async()=>receipt}};
 let service=createDevicePipelineService(options);
 t.after(async()=>{await service.close();fs.rmSync(root,{recursive:true,force:true});});
 await service.tick();await service.tick();await service.close();service=createDevicePipelineService(options);await service.tick();
 const expected=closure&&hasScope&&['succeeded','failed'].includes(status);
 assert.equal(sent.length,expected?1:0);if(expected){assert.equal(sent[0].status,status);assert.deepEqual(sent[0].scope,scope);assert.equal(sent[0].attemptId,'attempt');}
 assert.equal(Boolean(JSON.parse(fs.readFileSync(file)).commands[0].attempts[0].completionBroadcastedAt),expected&&delivered);
});
