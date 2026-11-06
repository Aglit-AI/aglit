'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),Module=require('node:module');
const repair=require('./device-pipeline-resource-repair.cjs'),storage=require('../scripts/package-cd-storage.cjs');
const scope={deviceId:'aaaaaaaaaaaaaaaa',employeeId:'root-agent',ownerEmail:'owner@example.test'};
const write=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});};
function fixture({uncertain=false,unknown=false}={}){
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'resource-repair-'));fs.chmodSync(root,0o700);
 const state={version:1,repositories:{repo:{id:'repo',repositoryUrl:'git@github.com:Aglit-AI/monorepo.git',branch:'master',pipelineIds:[],lastCheckedAt:'2099-01-01T00:00:00.000Z'}},pipelines:{}};
 const runs=[],starts=[],notifications=[],samples=[];let currentScope={...scope},outcome={status:'running'},capacity=false,service;
 const configFile=path.join(root,'native-config.json');write(configFile,{releasePipelineDirectory:root,artifactDirectory:root,minimumBuildFreeBytes:10000000000});
 for(let index=0;index<2;index++){
  const pipelineId='pipeline-'+index,runId='run-'+index,attemptId=crypto.randomUUID(),commandId='build/default',sourceCommit=String(index+1).repeat(40),configRevision=String(index+1).repeat(64),token=crypto.randomUUID(),buildDirectory=path.join(root,'source-'+index);
  fs.mkdirSync(buildDirectory,{mode:0o700});const node={key:commandId,command:'build',needs:[],enabledByDefault:true};
  const command={id:commandId,key:commandId,status:'pending',waitReason:'Native disk admission is waiting',capacityWait:{attemptId,reason:'low-space'},capacityRetryAt:Date.now()+3600000,attempts:[]};
  const config={version:1,name:'Fixture',cache:{directory:path.join(root,'cache')},repair:{enabled:true,notify:true},stages:[{id:'build',command:'build'}]};
  const run={id:runId,pipelineId,repositoryId:'repo',sourceCommit,configRevision,createdAt:new Date().toISOString(),config,packagePath:'',nodes:[node],commands:[command],buildDirectory,cacheDirectory:path.join(root,'cache'),status:'running'};
  state.repositories.repo.pipelineIds.push(pipelineId);state.pipelines[pipelineId]={id:pipelineId,repositoryId:'repo',activeRunId:runId,runIds:[runId],nodes:[node],gates:{},config,sourceCommit,configRevision};
  const directory=path.join(root,'commands',pipelineId,runId,attemptId);write(path.join(directory,'launch.json'),{token,runId,sourceCommit,configRevision,script:'build',stateDirectory:root,nativeEnvironment:{AGLIT_PIPELINE_RUNNER_CONFIG:configFile}});write(path.join(directory,'receipt.json'),{token,status:'waiting',closureConfirmed:!unknown,executionStarted:false,capacityReason:'low-space',completedAt:new Date().toISOString()});
  write(path.join(root,'runs',pipelineId,runId+'.json'),run);runs.push(run);
 }
 write(path.join(root,'state.json'),state);
 const adapter={getRepairScope:async()=>({...currentScope}),start:async input=>{starts.push(input);if(uncertain)throw Error('Connection ended after task admission');return {taskId:'task-'+starts.length,runId:'repair-'+starts.length,...currentScope};},poll:async()=>outcome,notifyRepair:async input=>{notifications.push(input);return {delivered:true};}};
 const filename=require.resolve('./device-pipeline-service.cjs'),loaded=new Module(filename,module);loaded.filename=filename;loaded.paths=module.paths;const originalRequire=loaded.require.bind(loaded);
 // Only native free-space observations are controlled: no filling a real disk.
 // Actual config custody, private files, SQLite, service and repair engine run.
 loaded.require=name=>name==='../scripts/package-cd-storage.cjs'?{...storage,assertCapacity:config=>{samples.push(config);if(!capacity)throw Object.assign(Error('Fixture disk below unchanged normal floor'),{capacityReason:'low-space'});return {admitted:true};}}:originalRequire(name);
 loaded._compile(fs.readFileSync(filename,'utf8'),filename);
 const create=()=>loaded.exports.createDevicePipelineService({stateRoot:root,agentAdapter:adapter});service=create();
 return {root,runs,starts,notifications,samples,adapter,get service(){return service;},catalog:()=>JSON.parse(fs.readFileSync(path.join(root,'state.json'))),run:i=>JSON.parse(fs.readFileSync(path.join(root,'runs',runs[i].pipelineId,runs[i].id+'.json'))),setCapacity:value=>capacity=value,setScope:value=>currentScope=value,setOutcome:value=>outcome=value,
  succeed(){outcome={status:'succeeded',closureConfirmed:true,result:{message:JSON.stringify({kind:'aglit-pipeline-repair-v1',sourceCommit:runs[0].sourceCommit,commandId:runs[0].commands[0].key,outcome:'repaired',retrySafe:true,summary:'Original capacity cleanup verified',evidence:['fixture://original-cleanup']}),truncated:false}};},
  async restart(){await service.close();service=create();},async close(){await service.close();fs.rmSync(root,{recursive:true,force:true});}};
}
test('real SQLite two source-bound commands share one repair through polls and restart; follower gets no retry proof',async()=>{
 const f=fixture();try{
  await f.service.tick();await f.service.tick();assert.equal(f.starts.length,1);const groups=Object.values(f.catalog().resourceBlockages);assert.equal(groups.length,1);assert.equal(groups[0].members.length,2);assert.notEqual(groups[0].members[0].sourceCommit,groups[0].members[1].sourceCommit);assert.equal(repair.owners(f.catalog().resourceBlockages).length,1);
  await f.restart();await f.service.tick();assert.equal(f.starts.length,1);const follower=f.run(1);assert.equal(follower.commands[0].repair,undefined);assert.equal(follower.commands[0].status,'pending');assert.equal(follower.commands[0].attempts.length,0);
  f.succeed();await f.service.tick();assert.equal(f.starts.length,1);assert.equal(f.run(1).commands[0].repair,undefined);assert.equal(f.run(1).commands[0].retrySafe,undefined);assert.equal(Object.values(f.catalog().resourceBlockages)[0].clearedAt,undefined);assert(f.samples.length>0);assert(f.samples.every(sample=>sample.minimumBuildFreeBytes===10000000000));
  f.setCapacity(true);await f.service.tick();const group=Object.values(f.catalog().resourceBlockages)[0];assert(group.clearedAt);await f.restart();await f.service.tick();assert.equal(f.starts.length,1,'Old receipts must not create a new episode');
  const output=await f.service.getRun(f.runs[1].pipelineId,f.runs[1].id);assert.equal(output.commands[0].resourceBlockage.id,group.id);assert.equal(output.commands[0].resourceRepair,undefined);
 }finally{await f.close();}
});
test('uncertain group admission persists and never starts another agent after restart',async()=>{
 const f=fixture({uncertain:true});try{await f.service.tick();await f.restart();await f.service.tick();await f.service.tick();assert.equal(f.starts.length,1);const group=Object.values(f.catalog().resourceBlockages)[0];assert.equal(group.repair.phase,'interrupted');assert.equal(group.repair.task,undefined);assert.equal(repair.owners(f.catalog().resourceBlockages).length,1);}finally{await f.close();}
});
test('unknown original closure cannot join a cleanup group',async()=>{
 const f=fixture({unknown:true});try{await f.service.tick();assert.equal(Object.keys(f.catalog().resourceBlockages||{}).length,0);assert(f.starts.length>0);assert(f.starts.every(input=>input.readOnly===true));assert(f.starts.every(input=>/Do not delete files or perform cleanup/.test(input.instruction)));}finally{await f.close();}
});
test('different authenticated owners and devices never share an existing task',async()=>{
 const f=fixture();try{await f.service.tick();assert.equal(f.starts.length,1);f.setScope({...scope,ownerEmail:'other@example.test'});await f.service.tick();assert.equal(f.starts.length,2);f.setScope({...scope,deviceId:'bbbbbbbbbbbbbbbb'});await f.service.tick();assert.equal(f.starts.length,3);assert.equal(Object.keys(f.catalog().resourceBlockages).length,3);}finally{await f.close();}
});
test('missing authenticated scope fails closed without a cleanup task',async()=>{
 const f=fixture();try{delete f.adapter.getRepairScope;await f.service.tick();assert.equal(f.starts.length,0);assert.equal(Object.keys(f.catalog().resourceBlockages||{}).length,0);}finally{await f.close();}
});

test('a fresh native low-space episode only follows positive normal reobservation; old audit is preserved',async()=>{
 const f=fixture();try{await f.service.tick();f.succeed();await f.service.tick();assert.equal(f.starts.length,1);f.setCapacity(true);await f.service.tick();const group=Object.values(f.catalog().resourceBlockages)[0];assert(group.clearedAt);await new Promise(resolve=>setTimeout(resolve,5));
  const run=f.run(0),command=run.commands[0],old=path.join(f.root,'commands',run.pipelineId,run.id,command.capacityWait.attemptId),attemptId=crypto.randomUUID(),directory=path.join(f.root,'commands',run.pipelineId,run.id,attemptId),launch=JSON.parse(fs.readFileSync(path.join(old,'launch.json'))),token=crypto.randomUUID();
  write(path.join(directory,'launch.json'),{...launch,token});write(path.join(directory,'receipt.json'),{token,status:'waiting',closureConfirmed:true,executionStarted:false,capacityReason:'low-space',completedAt:new Date().toISOString()});command.capacityWait.attemptId=attemptId;write(path.join(f.root,'runs',run.pipelineId,run.id+'.json'),run);
  // A stale shortage report alone cannot create another task while normal
  // capacity still passes. Only a new actual low-space observation may do so.
  await f.service.tick();assert.equal(f.starts.length,1);f.setCapacity(false);f.setOutcome({status:'running'});await f.service.tick();assert.equal(f.starts.length,2);const next=Object.values(f.catalog().resourceBlockages)[0];assert.notEqual(next.id,group.id);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.root,'resource-blockages',group.id+'.json'))),group);
 }finally{await f.close();}
});
test('claimed scope fields and wrong-source model output cannot authorize a shared recovery',async()=>{
 const f=fixture();try{f.setScope({...scope,claimedRole:'owner'});await f.service.tick();assert.equal(f.starts.length,0);assert.equal(Object.keys(f.catalog().resourceBlockages||{}).length,0);f.setScope({...scope});await f.service.tick();assert.equal(f.starts.length,1);f.setOutcome({status:'succeeded',closureConfirmed:true,result:{message:JSON.stringify({kind:'aglit-pipeline-repair-v1',sourceCommit:f.runs[1].sourceCommit,commandId:'build/default',outcome:'repaired',retrySafe:true,summary:'Claimed success for follower',evidence:['fixture://claim']}),truncated:false}});await f.service.tick();const group=Object.values(f.catalog().resourceBlockages)[0];assert.equal(group.repair.phase,'failed');assert.equal(group.clearedAt,undefined);assert.equal(f.run(1).commands[0].repair,undefined);const output=await f.service.getRun(f.runs[1].pipelineId,f.runs[1].id);assert.equal(output.commands[0].resourceBlockage.phase,'blocked');
 }finally{await f.close();}
});
test('normal native capacity reader uses the exact private original config pointer without changing floors',()=>{
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'resource-capacity-probe-'));fs.chmodSync(root,0o700);
 try{const configFile=path.join(root,'native.json');write(configFile,{releasePipelineDirectory:root,artifactDirectory:root,minimumBuildFreeBytes:10000000000});const config=storage.configuration(root,root,configFile),before=fs.readFileSync(configFile);const observation=storage.assertCapacity(config);assert.equal(observation.admitted,true);assert.equal(observation.requiredBytes,10000000000);assert(before.equals(fs.readFileSync(configFile)));assert.throws(()=>storage.configuration(root,root,'relative-native-config'),/absolute/);}finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('actual source worker IPC retains one authenticated parent scope and one shared task',async()=>{
 const f=fixture();let child,peer,exit;
 try{
  await f.service.close();
  const cp=require('node:child_process'),{build}=require('esbuild'),{createControllerPeer}=require('./pipeline-controller-peer.cjs');
  const entry=path.join(__dirname,'pipeline-controller-worker.ts'),compiled=await build({entryPoints:[entry],platform:'node',format:'cjs',target:'node22',bundle:true,write:false,logLevel:'silent',plugins:[{name:'isolated-source-cjs',setup(b){b.onResolve({filter:/\.cjs$/},a=>({path:path.resolve(a.resolveDir,a.path),external:true}));}}]});
  const worker=path.join(f.root,'worker.cjs');fs.writeFileSync(worker,compiled.outputFiles[0].contents,{mode:0o600});const channel=crypto.randomUUID();
  child=cp.fork(worker,[],{execPath:process.execPath,env:{...process.env,AGLIT_PIPELINE_CONTROLLER_CHANNEL:channel},stdio:['ignore','ignore','ignore','ipc']});exit=new Promise(resolve=>child.once('close',resolve));
  peer=createControllerPeer({endpoint:child,channel,dispatch:async()=>{throw Error('Unissued callback refused');}});
  const initial=await peer.call('initialize',[{stateRoot:f.root,agentAdapter:f.adapter}]);
  const binding={version:1,id:crypto.randomUUID(),manifestSha256:crypto.createHash('sha256').update(compiled.outputFiles[0].contents).digest('hex'),previousStateSha256:initial.stateSha256};
  await peer.call('activate',[{binding,receipt:null}]);await peer.call('tick');await peer.call('tick');assert.equal(f.starts.length,1);const group=Object.values(f.catalog().resourceBlockages)[0];assert.deepEqual(group.scope,scope);assert.equal(group.members.length,2);
  f.succeed();await peer.call('tick');await peer.call('beginControllerDrain');const drain=await peer.call('inspectControllerDrain');assert.equal(drain.ready,true);assert.equal(drain.owners.length,0);await peer.call('closeControllerForHandoff');await peer.call('shutdown');await exit;assert.throws(()=>process.kill(child.pid,0),{code:'ESRCH'});
 }finally{if(child?.connected)child.disconnect();if(exit)await exit;peer?.close();await f.close();}
});
test('missing captured original config cannot clear an epoch through the controller environment',async()=>{
 const f=fixture();try{for(let index=0;index<2;index++){const run=f.run(index),file=path.join(f.root,'commands',run.pipelineId,run.id,run.commands[0].capacityWait.attemptId,'launch.json'),launch=JSON.parse(fs.readFileSync(file));delete launch.nativeEnvironment.AGLIT_PIPELINE_RUNNER_CONFIG;write(file,launch);}await f.service.tick();assert.equal(f.starts.length,1);f.succeed();f.setCapacity(true);await f.service.tick();assert.equal(Object.values(f.catalog().resourceBlockages)[0].clearedAt,undefined);assert.equal(f.samples.length,0,'No parent/default capacity fallback may run');await f.restart();await f.service.tick();assert.equal(f.starts.length,1);}finally{await f.close();}
});
test('actual original 14GB floor overrides a different parent 10GB runner context',()=>{
 const cp=require('node:child_process'),root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'original-resource-floor-'));fs.chmodSync(root,0o700);
 try{const original=path.join(root,'original.json'),parent=path.join(root,'parent.json');write(original,{releasePipelineDirectory:root,artifactDirectory:root,minimumBuildFreeBytes:14000000000});write(parent,{releasePipelineDirectory:root,artifactDirectory:root,minimumBuildFreeBytes:10000000000});const code=`const assert=require('node:assert/strict'),storage=require(${JSON.stringify(require.resolve('../scripts/package-cd-storage.cjs'))});const [root,original]=process.argv.slice(1);const selected=storage.configuration(root,root,original),fallback=storage.configuration(root,root);assert.equal(selected.minimumBuildFreeBytes,14000000000);assert.equal(fallback.minimumBuildFreeBytes,10000000000);try{assert.equal(storage.assertCapacity(selected).requiredBytes,14000000000);}catch(error){assert.equal(error.capacityReason,'low-space');assert.match(error.message,/requiredBytes=14000000000/);}console.log('ORIGINAL_14GB_NORMAL_NATIVE_READER_VERIFIED');`;const output=cp.execFileSync(process.execPath,['-e',code,root,original],{env:{...process.env,AGLIT_PIPELINE_RUNNER_CONFIG:parent},encoding:'utf8',timeout:15000,maxBuffer:4096});assert.match(output,/ORIGINAL_14GB_NORMAL_NATIVE_READER_VERIFIED/);}finally{fs.rmSync(root,{recursive:true,force:true});}
});
