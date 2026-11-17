'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {createDevicePipelineService}=require('./device-pipeline-service.cjs');
const {promotionNodes,isRunPromoted}=require('./pipeline-promotion.cjs');

function fixture(t) {
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'pipeline-promotion-intent-'));
  const config={version:1,name:'Promotion fixture',stages:[{parallel:Object.fromEntries(['ios','android'].map(platform=>[platform,[
    {id:'qa',task:{employeeId:'runner',message:'Fixture QA'}},
    {id:'production',command:'pnpm run publish',manualApproval:true},
  ]]))}]};
  const {nodes}=require('./pipeline-config.cjs').compilePipelineConfig(config);
  const run={id:'candidate',pipelineId:'mobile',repositoryId:'repo',sourceCommit:'a'.repeat(40),configRevision:'b'.repeat(64),
    status:'running',createdAt:new Date().toISOString(),config,nodes,
    commands:nodes.map(node=>({id:node.key,key:node.key,status:node.agent?'running':'pending',attempts:node.agent?[{id:crypto.randomUUID(),kind:'agent',status:'running',task:{id:node.key}}]:[]}))};
  const pipeline={id:'mobile',repositoryId:'repo',activeRunId:run.id,runIds:[run.id],sourceCommit:run.sourceCommit,
    configRevision:run.configRevision,config,status:'running',nodes,gates:{},gateRevision:0};
  const runPath=path.join(root,'runs','mobile',run.id+'.json'),statePath=path.join(root,'state.json');
  fs.mkdirSync(path.dirname(runPath),{recursive:true,mode:0o700});
  fs.writeFileSync(runPath,JSON.stringify(run),{mode:0o600});
  fs.writeFileSync(statePath,JSON.stringify({version:1,repositories:{repo:{id:'repo',pipelineIds:['mobile'],lastCheckedAt:'2099-01-01T00:00:00Z'}},pipelines:{mobile:pipeline}}),{mode:0o600});
  let service,qaReceipt={status:'running'};const launches=[];
  const open=()=>service=createDevicePipelineService({stateRoot:root,agentAdapter:{poll:async()=>qaReceipt},admissionPolicy:async()=>{launches.push('eligible');return {allowed:false,reason:'Fixture stops before native dispatch'};}});
  const close=async()=>{await service?.close();service=undefined;};
  t.after(async()=>{await close();fs.rmSync(root,{recursive:true,force:true});});
  const read=()=>JSON.parse(fs.readFileSync(runPath));
  const request={runId:run.id,sourceCommit:run.sourceCommit,environment:'production',expectedRevision:0,requestId:crypto.randomUUID(),requestedBy:'owner@example.test'};
  return {open,close,read,request,launches,runPath,statePath,completeQa:()=>qaReceipt={status:'succeeded',closureConfirmed:true}};
}
test('one early promotion survives restart and automatically reaches both production admissions after QA',async t=>{
  const f=fixture(t);let service=f.open();
  await service.promoteRun('mobile',f.request);
  assert.deepEqual(Object.keys(f.read().promotions),['ios/production','android/production']);
  await service.tick();assert.equal(f.launches.length,0,'QA must finish before admission');
  await f.close();
  f.completeQa();
  service=f.open();await service.tick();
  assert.equal(f.launches.length,2,'Both branches reach native admission without a second promote');
  await service.promoteRun('mobile',f.request);
  assert.equal(f.read().promotionReceipts.length,1,'Retrying the original request must be idempotent');
  await assert.rejects(service.promoteRun('mobile',{...f.request,environment:'ios/production'}),/different binding/);
  await service.setGate('mobile','ios/production',false,1);
  assert.equal(isRunPromoted(f.read(),'ios/production'),false,'An explicit later pause revokes the saved approval');
  f.launches.length=0;await service.tick();assert.equal(f.launches.length,1);
  const changed=f.read();changed.sourceCommit='c'.repeat(40);
  assert.equal(isRunPromoted(changed,'android/production'),false);
  changed.sourceCommit=f.request.sourceCommit;changed.id='another-run';
  assert.equal(isRunPromoted(changed,'android/production'),false);
});
test('an early grant does not bypass failed or uncertain QA',async t=>{
  const f=fixture(t),service=f.open();await service.promoteRun('mobile',f.request);await f.close();
  const saved=f.read();saved.commands[0].status='interrupted';saved.commands[0].attempts=[{id:'unknown',kind:'agent',status:'interrupted',closureConfirmed:false}];
  saved.commands[2].status='failed';fs.writeFileSync(f.runPath,JSON.stringify(saved),{mode:0o600});
  await f.open().tick();assert.equal(f.launches.length,0);assert.equal(f.read().commands[1].status,'pending');
});
test('a success label alone cannot bypass unresolved native closure',async t=>{
  const f=fixture(t),service=f.open();await service.promoteRun('mobile',f.request);await f.close();
  const saved=f.read();
  for(const command of saved.commands.filter(c=>c.id.endsWith('/qa')))command.status='succeeded';
  fs.writeFileSync(f.runPath,JSON.stringify(saved),{mode:0o600});
  await f.open().tick();assert.equal(f.launches.length,0);
});
test('stale candidate and progression bindings cannot receive an early promotion',async t=>{
  const f=fixture(t),service=f.open();
  await assert.rejects(service.promoteRun('mobile',{...f.request,sourceCommit:'c'.repeat(40)}),/candidate changed/);
  await assert.rejects(service.promoteRun('mobile',{...f.request,expectedRevision:1}),/progression changed/);
  assert.equal(f.read().promotions,undefined);
});
test('production resolves Host manual review and publication boundaries without enabling unrelated paused stages',()=>{
  const hostConfig=require('yaml').parse(fs.readFileSync(path.resolve(__dirname,'../../host-app/.aglit/pipelines.yaml'),'utf8'));
  const host=require('./pipeline-config.cjs').compilePipelineConfig(hostConfig);
  assert.deepEqual(promotionNodes(host,'production').map(n=>n.key),['mac-store/review','windows/publish']);
  const nodes=[{key:'mac-store/build',stageId:'build',enabledByDefault:false},{key:'mac-store/review',stageId:'review',manualApproval:true},
    {key:'windows/certify',stageId:'certify'},{key:'windows/publish',stageId:'publish',manualApproval:true}];
  assert.deepEqual(promotionNodes({nodes},'prod').map(n=>n.key),['mac-store/review','windows/publish']);
  assert.deepEqual(promotionNodes({nodes},'mac-store/review').map(n=>n.key),['mac-store/review']);
});
