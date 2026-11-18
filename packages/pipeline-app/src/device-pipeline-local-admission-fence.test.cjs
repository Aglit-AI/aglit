'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {createDevicePipelineService}=require('./device-pipeline-service.cjs');
const {createTaskAdmissionFence}=require('../../desktop-app/api/src/services/core/sqlite-task-admission-fence.cjs');

for(const queued of [false,true])test(`local unknown QA cancellation preserves the enqueue race: queued=${queued}`,async t=>{
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'pipeline-local-fence-'));
 const attemptId=crypto.randomUUID(),runId=crypto.randomUUID(),sourceCommit='a'.repeat(40),configRevision='b'.repeat(64);
 const database=new DatabaseSync(path.join(root,'task-runtime.sqlite'));
 database.exec('CREATE TABLE task_runtime_runs(id TEXT PRIMARY KEY)');
 const fences=createTaskAdmissionFence(database,fn=>(...args)=>{database.exec('BEGIN IMMEDIATE');try{const value=fn(...args);database.exec('COMMIT');return value;}catch(error){database.exec('ROLLBACK');throw error;}});
 if(queued)database.prepare('INSERT INTO task_runtime_runs(id) VALUES (?)').run(attemptId);
 const nodes=[{key:'qa',agent:'Verify the frozen candidate',needs:[],workflow:true},{key:'production',command:'publish',needs:['qa'],manualApproval:true,enabledByDefault:false}];
 const run={id:runId,pipelineId:'mobile',repositoryId:'repo',sourceCommit,configRevision,createdAt:new Date().toISOString(),status:'running',packagePath:'packages/mobile-app',nodes,config:{version:1,name:'Mobile',stages:[]},commands:[
  {id:'qa',key:'qa',status:'interrupted',attempts:[{id:attemptId,kind:'agent',status:'interrupted',admissionSubmitted:true,closureConfirmed:false}]},
  {id:'production',key:'production',status:'pending',attempts:[]},
 ]};
 const runFile=path.join(root,'runs','mobile',runId+'.json');
 fs.mkdirSync(path.dirname(runFile),{recursive:true,mode:0o700});
 fs.writeFileSync(runFile,JSON.stringify(run),{mode:0o600});
 fs.writeFileSync(path.join(root,'state.json'),JSON.stringify({version:1,repositories:{repo:{id:'repo',pipelineIds:['mobile'],lastCheckedAt:'2099-01-01T00:00:00.000Z'}},pipelines:{mobile:{id:'mobile',repositoryId:'repo',status:'running',activeRunId:runId,runIds:[runId],sourceCommit,nodes,gates:{production:false}}}}),{mode:0o600});
 const identity={admissionKey:attemptId,pipelineId:'mobile',runId,commandId:'qa',sourceCommit,configRevision};
 let fenceCalls=0;
 const service=createDevicePipelineService({stateRoot:root,agentAdapter:{
  recoverAdmission:async()=>null,
  cancelUnstartedAdmission:async input=>{assert.deepEqual(input,identity);fenceCalls++;const row=fences.fence({runId:attemptId,binding:JSON.stringify(identity)});return row?{status:'cancelled',closureConfirmed:true,completedAt:new Date(row.createdAt).toISOString(),error:'Original agent admission cancelled before enqueue; late enqueue is fenced'}:null;},
  start:async()=>assert.fail('No replacement task may be launched'),
  poll:async()=>assert.fail('No task reference is available'),
 }});
 t.after(async()=>{await service.close();database.close();fs.rmSync(root,{recursive:true,force:true});});
 const read=()=>JSON.parse(fs.readFileSync(runFile));
 await service.tick();
 assert.equal(fenceCalls,0,'Observation alone must not cancel an unknown admission');
 assert.equal(read().commands[0].attempts[0].closureConfirmed,false);
 service.cancelCommand('mobile',runId,'qa',attemptId);
 await service.tick();
 assert.equal(fenceCalls,1,'Explicit command cancellation must consult the atomic local fence');
 const attempt=read().commands[0].attempts[0];
 assert.equal(attempt.closureConfirmed,!queued);
 assert.equal(attempt.task,undefined);
 if(queued){
  assert.equal(database.prepare('SELECT count(*) AS count FROM task_runtime_runs').get().count,1);
  assert.equal(database.prepare('SELECT count(*) AS count FROM task_runtime_admission_fences').get().count,0);
 }else{
  assert.equal(attempt.status,'failed');
  assert.match(attempt.error,/cancelled before enqueue/);
  assert.throws(()=>database.prepare('INSERT INTO task_runtime_runs(id) VALUES (?)').run(attemptId),/cancelled before enqueue/);
 }
});
