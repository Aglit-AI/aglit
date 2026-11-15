'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createDevicePipelineService}=require('./device-pipeline-service.cjs');

async function fixture(t,{running=false,approved=false,unknown=false,readiness=false}={}){
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'pipeline-source-drain-'));
  const old='a'.repeat(40),latest='c'.repeat(40);
  const nodes=[{key:'build',command:'build',needs:[]},{key:'publish',command:'publish',needs:['build'],...(approved?{manualApproval:true,enabledByDefault:false}:{})}];
  const attempt={id:'original',kind:'remote',status:running?'running':readiness?'pending':'succeeded',closureConfirmed:!running&&!unknown,...(running?{execution:{id:'original'}}:{})};
  const config={version:1,name:'Fixture',cache:{directory:'~/.aglit-ai/pipelines/source-drain-fixture'},stages:[{id:'build',command:'build'},{id:'publish',command:'publish',manualApproval:approved}]};
  const run={config,id:'old-run',pipelineId:'package',repositoryId:'repo',sourceCommit:old,configRevision:'d'.repeat(64),status:'running',createdAt:new Date().toISOString(),nodes,commands:[{id:'build',status:running?'running':readiness?'pending':'succeeded',attempts:[attempt],...(readiness?{capacityRetryAt:Date.now()+60000,waitReason:'Runtime unavailable'}:{})},{id:'publish',status:'pending',attempts:[]}]};
  const runPath=path.join(root,'runs/package/old-run.json'),statePath=path.join(root,'state.json');
  fs.mkdirSync(path.dirname(runPath),{recursive:true,mode:0o700});
  fs.writeFileSync(runPath,JSON.stringify(run),{mode:0o600});
  fs.writeFileSync(statePath,JSON.stringify({version:1,repositories:{repo:{id:'repo',repositoryUrl:'https://github.com/fixture/project.git',pipelineIds:['package'],lastCheckedAt:'2099-01-01T00:00:00Z'}},pipelines:{package:{id:'package',repositoryId:'repo',status:'running',activeRunId:run.id,runIds:[run.id],sourceCommit:latest,configRevision:run.configRevision,pendingSourceCommit:latest,nodes,gates:{publish:false}}}}),{mode:0o600});
  let closed=false,dispatches=0;
  const service=createDevicePipelineService({stateRoot:root,executionAdapter:{poll:async()=>closed?{status:'succeeded',closureConfirmed:true,exitCode:0}:{status:'running'},start:async()=>{dispatches++;throw Object.assign(Error('No runner'),{pipelineAdmissionNotStarted:true});}}});
  t.after(async()=>{await service.close();fs.rmSync(root,{recursive:true,force:true});});
  return {service,old,latest,close:()=>{closed=true;},read:()=>({run:JSON.parse(fs.readFileSync(runPath)),pipeline:JSON.parse(fs.readFileSync(statePath)).pipelines.package,dispatches})};
}
test('new source drains a healthy active build without publishing its obsolete output',async t=>{
  const f=await fixture(t,{running:true});await f.service.tick();let s=f.read();assert.equal(s.run.status,'waiting');assert.equal(s.pipeline.activeRunId,'old-run');assert.equal(s.run.commands[1].status,'skipped');assert.equal(s.dispatches,0);
  f.close();await f.service.tick();s=f.read();assert.equal(s.pipeline.activeRunId,undefined);assert.equal(s.pipeline.pendingSourceCommit,f.latest);assert.equal(s.run.commands[0].status,'succeeded');assert.equal(s.dispatches,0);
});
test('closed readiness backoff yields immediately to newest source',async t=>{
  const f=await fixture(t,{readiness:true});await f.service.tick();const s=f.read();assert.equal(s.pipeline.activeRunId,undefined);assert.equal(s.pipeline.pendingSourceCommit,f.latest);assert.equal(s.run.commands[0].capacityRetryAt,undefined);assert.equal(s.dispatches,0);
});
test('unknown native closure retains the original active slot',async t=>{
  const f=await fixture(t,{unknown:true,readiness:true});await f.service.tick();const s=f.read();assert.equal(s.pipeline.activeRunId,'old-run');assert.equal(s.run.status,'waiting');assert.equal(s.run.commands[0].attempts[0].closureConfirmed,false);assert.equal(s.dispatches,0);
});
test('an approved publication stays pinned to its original candidate',async t=>{
  const f=await fixture(t,{approved:true});
  await assert.rejects(f.service.setGate('package','publish',true,0),/Use aglit pipelines promote/);
  await f.service.promoteRun('package',{runId:'old-run',sourceCommit:f.old,environment:'publish',expectedRevision:0,requestId:require('node:crypto').randomUUID(),requestedBy:'fixture'});
  await f.service.tick();
  const s=f.read();
  assert.equal(s.pipeline.activeRunId,'old-run');
  assert.equal(s.run.supersededBy,undefined);
  assert.equal(s.run.promotions.publish.sourceCommit,f.old);
  assert.notEqual(s.run.commands[1].reason,'Superseded by latest queued source');
});
