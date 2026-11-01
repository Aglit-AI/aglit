'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {recoverInterruptedBuild}=require('./device-pipeline-command-recovery.cjs');
function fixture(){
 const attempt={id:'attempt',kind:'command',status:'interrupted',supervisorPid:123,token:'token',completedAt:'2026-10-31T00:00:00Z'};
 const run={id:'run',pipelineId:'pipeline',sourceCommit:'a'.repeat(40),packagePath:'packages/sdk',nodes:[{key:'build',command:'build'}],commands:[{id:'build',status:'interrupted',attempts:[attempt]}]};
 const records={'/owned/launch.json':{script:'build',runId:run.id,sourceCommit:run.sourceCommit,token:'token'},'/owned/receipt.json':{token:'token',status:'running',supervisorIdentity:{pid:123}}};
 const input={pipelineId:'pipeline',runId:'run',commandId:'build',attemptId:'attempt'};
 const options={run,input,attemptDirectory:()=>'/owned',read:file=>records[file]||null,atomic:(file,value)=>{records[file]=value;},inspect:async()=>({closed:true,evidenceSha256:'b'.repeat(64),observedAt:new Date().toISOString()}),now:()=>new Date().toISOString()};
 return {options,attempt,run,records};
}
test('positive native proof closes ownership, preserving interrupted status and unknown result',async()=>{
 const f=fixture();await recoverInterruptedBuild(f.options);assert.equal(f.attempt.closureConfirmed,true);assert.equal(f.attempt.status,'interrupted');assert.equal(f.attempt.exitCode,undefined);assert.equal(f.attempt.completedAt,'2026-10-31T00:00:00Z');assert.equal(f.records['/owned/receipt.json'].status,'running');assert.equal(f.records['/owned/native-build-closure.json'].proof.closed,true);
});
test('missing/partial/stale native proof cannot close an interrupted build',async()=>{
 for(const inspect of [undefined,async()=>null,async()=>({closed:false,evidenceSha256:'b'.repeat(64),observedAt:new Date().toISOString()}),async()=>({closed:true,evidenceSha256:'b'.repeat(64),observedAt:'2020-01-01T00:00:00Z'})]){
  const f=fixture();await assert.rejects(recoverInterruptedBuild({...f.options,inspect}));assert.equal(f.attempt.closureConfirmed,undefined);assert.equal(f.records['/owned/native-build-closure.json'],undefined);
 }
});
test('deployment, changed launch, stale attempt and nonlocal owners cannot use build recovery',async()=>{
 for(const mutate of [f=>{f.run.nodes[0].command='deploy';},f=>{f.records['/owned/launch.json'].token='different';},f=>{f.options.input.attemptId='other';},f=>{f.attempt.kind='remote';}]){
  const f=fixture();mutate(f);await assert.rejects(recoverInterruptedBuild(f.options));assert.equal(f.attempt.closureConfirmed,undefined);
 }
});
test('a supervisor receipt changed during inspection remains protected',async()=>{
 const f=fixture();const inspect=f.options.inspect;f.options.inspect=async()=>{f.records['/owned/receipt.json'].status='succeeded';return inspect();};await assert.rejects(recoverInterruptedBuild(f.options),/changed during native inspection/);assert.equal(f.attempt.closureConfirmed,undefined);
});
