'use strict';
// Real Git/SQLite/service/router exercise; no employee catalog, native grant,
// provider or product command is used. Only the fixture's adapter records start.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const assert=require('node:assert/strict'),cp=require('node:child_process');
const {createDevicePipelineService}=require('../../packages/pipeline-app/src/device-pipeline-service.cjs');
async function assertLegacyControlRefusal(){
 const worker=fs.readFileSync(path.resolve(__dirname,'../../packages/pipeline-app/src/pipeline-controller-worker.ts'),'utf8');
 const begin=worker.indexOf(" if(!service||!initialized)"),end=worker.indexOf(" if(method==='closeControllerForHandoff')",begin);
 let writes=0;
 const scope={service:{setAdmissionHold:()=>{writes++;}},initialized:true,closed:false,
  methods:require('../../packages/pipeline-app/src/pipeline-controller-protocol.cjs').methods.filter(method=>method!=='releaseAdmissionHold')};
 vm.runInNewContext(require('esbuild').transformSync('this.dispatch=async(method,args)=>{'+worker.slice(begin,end)+'return result;};',{loader:'ts'}).code,scope);
 await assert.rejects(scope.dispatch('releaseAdmissionHold',['fixture-repository',{expectedRevision:1,expectedHold:'Repository setup pending'}]),/Controller method unavailable/);
 assert.equal(writes,0);
}
async function main(){
 await assertLegacyControlRefusal();
 const parent=path.join(os.homedir(),'.aglit-ai/pipelines/validation');fs.mkdirSync(parent,{recursive:true,mode:0o700});
 const root=fs.mkdtempSync(path.join(parent,'held-repository-')),source=path.join(root,'source'),origin=path.join(root,'origin.git'),stateRoot=path.join(root,'state'),bin=path.join(root,'bin');
 for(const directory of [source,stateRoot,bin])fs.mkdirSync(directory,{mode:0o700});
 const git=args=>cp.execFileSync('/usr/bin/git',args,{cwd:source,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const url='https://pipeline-fixture.invalid/repository.git',priorPath=process.env.PATH;
 let service,server;
 try{
  git(['init','-b','master']);git(['config','user.name','Pipeline fixture']);git(['config','user.email','fixture@example.test']);
  const packageRoot=path.join(source,'packages/fixture');fs.mkdirSync(path.join(packageRoot,'.aglit'),{recursive:true,mode:0o700});
  fs.writeFileSync(path.join(source,'package.json'),JSON.stringify({name:'held-fixture-root',private:true}));
  fs.writeFileSync(path.join(packageRoot,'package.json'),JSON.stringify({name:'held-pipeline-fixture',private:true,scripts:{build:'node -e \"throw new Error(\'Bound runner required\')\"'}}));
  fs.writeFileSync(path.join(packageRoot,'.aglit/pipelines.yaml'),`version: 1\nname: Held fixture\ncache:\n  directory: ${JSON.stringify(path.join(root,'cache'))}\nrepair:\n  enabled: false\nstages:\n  - id: build\n    command: build\n    runner:\n      platform: ${process.platform}\n`);
  git(['add','.']);git(['commit','-m','Isolated held Pipeline fixture']);git(['clone','--bare',source,origin]);
  // A task-only Git launcher maps this one fake HTTPS origin to the local bare
  // fixture. It changes no global Git, host, SSH, account or credential setting.
  fs.writeFileSync(path.join(bin,'git'),`#!${process.execPath}\nconst cp=require('child_process');const result=cp.spawnSync('/usr/bin/git',['-c',${JSON.stringify('url.file://'+origin+'.insteadOf='+url)},...process.argv.slice(2)],{stdio:'inherit'});process.exitCode=result.status??1;\n`,{mode:0o700});
  process.env.PATH=bin+path.delimiter+priorPath;
  let remoteStarts=0,localStarts=0,resolutions=0;
  service=createDevicePipelineService({stateRoot,executionAdapter:{requiresRemote:async()=>{resolutions++;return true;},start:async()=>{remoteStarts++;return {id:'isolated-remote'};},poll:async()=>({status:'succeeded',exitCode:0,closureConfirmed:true,completedAt:new Date().toISOString()})},
    agentAdapter:{start:async()=>{localStarts++;throw Error('Explicit node binding fell back to local execution');},poll:async()=>{throw Error('No local task exists');}}});
  const express=require('express'),app=express();app.use(express.json());
  app.use((req,_res,next)=>{if(req.headers['x-fixture-actor'])req.authorizedPipelineScope={deviceId:'fixture-device',actorEmail:'fixture@example.test',canManage:req.headers['x-fixture-actor']==='owner'};next();});
  const module={exports:{}},routerFile=path.resolve(__dirname,'../../packages/desktop-app/api/src/routers/remote-pipelines-router.ts');
  vm.runInNewContext(require('esbuild').transformSync(fs.readFileSync(routerFile,'utf8'),{loader:'ts',format:'cjs'}).code,{module,exports:module.exports,console,Set,Promise,require:name=>{
    if(name==='express')return express;if(name==='../services/core/device-pipeline-runtime')return {getDevicePipelineRuntime:()=>service,waitForDevicePipelineStartup:async()=>{}};
    if(name==='@aglit-ai/runtime-api/node/conversations/session-config-utils')return {getLocalSessionDeviceId:()=> 'fixture-device'};throw Error('Unexpected router dependency '+name);
  }});
  app.use('/pipelines',module.exports.createRemotePipelinesRouter());server=await new Promise(resolve=>{const value=app.listen(0,'127.0.0.1',()=>resolve(value));});
  const base='http://127.0.0.1:'+server.address().port+'/pipelines';
  const request=async(route,body,actor='owner')=>{const response=await fetch(base+route,{method:'POST',headers:{'content-type':'application/json',...(actor?{'x-fixture-actor':actor}:{})},body:JSON.stringify(body)});return {status:response.status,body:await response.json()};};
  assert.equal((await request('/repositories',{repositoryUrl:url,branch:'master',held:true},null)).status,403);
  assert.equal((await request('/repositories',{repositoryUrl:url,branch:'master',held:true},'viewer')).status,403);
  assert.equal((await request('/repositories',{repositoryUrl:url,branch:'master',held:true,unknown:true})).status,400);
  assert.equal((await request('/repositories',{repositoryUrl:url,branch:'master',held:'true'})).status,400);
  assert.equal((await service.listRepositories()).repositories.length,0);
  assert.equal((await request('/repositories',{repositoryUrl:url,branch:'master',held:true})).status,400);
  const registered=await request('/repositories',{repositoryUrl:url,branch:'master'});assert.equal(registered.status,201);
  assert.equal(registered.body.admissionHold,undefined);assert.equal(registered.body.admissionHoldRevision,0);
  const record=await service.setAdmissionHold(registered.body.id,'Repository setup pending');
  assert.equal(record.admissionHoldRevision,1);
  assert.deepEqual(record.configurationErrors,[]);
  const before=fs.readdirSync(path.join(stateRoot,'preparations')).sort();
  await service.tick();let pipeline=(await service.listPipelines()).pipelines[0];
  assert(pipeline.pendingSourceCommit);assert.equal(pipeline.activeRunId,undefined);assert.equal(fs.existsSync(path.join(root,'cache')),false);assert.equal(remoteStarts+localStarts,0);
  assert.deepEqual(fs.readdirSync(path.join(stateRoot,'preparations')).sort(),before);
  const releaseRoute='/repositories/'+record.id+'/admission-hold/release';
  assert.equal((await request(releaseRoute,{expectedRevision:1,expectedHold:record.admissionHold},'viewer')).status,403);
  assert.equal((await request(releaseRoute,{expectedRevision:1,expectedHold:record.admissionHold,force:true})).status,400);
  const unrelated=await service.setAdmissionHold(record.id,'Unrelated operator hold');
  const duplicate=await request('/repositories',{repositoryUrl:url,branch:'master'});assert.equal(duplicate.body.admissionHold,unrelated.admissionHold);
  assert.equal((await request(releaseRoute,{expectedRevision:1,expectedHold:record.admissionHold})).status,409);
  assert.equal((await request(releaseRoute,{expectedRevision:unrelated.admissionHoldRevision,expectedHold:record.admissionHold})).status,409);
  assert.equal((await service.listRepositories()).repositories[0].admissionHold,unrelated.admissionHold);
  const held=await service.setAdmissionHold(record.id,record.admissionHold);
  pipeline=await service.setGate(pipeline.id,'build',false,pipeline.gateRevision??0);
  const released=await request(releaseRoute,{expectedRevision:held.admissionHoldRevision,expectedHold:held.admissionHold});assert.equal(released.status,200);assert.equal(released.body.admissionHold,undefined);
  await service.tick();pipeline=(await service.listPipelines()).pipelines[0];
  assert.equal(pipeline.activeRunId,undefined);assert.equal(fs.existsSync(path.join(root,'cache')),false);assert.equal(remoteStarts+localStarts,0);assert.deepEqual(fs.readdirSync(path.join(stateRoot,'preparations')).sort(),before);
  assert.equal((await request('/repositories',{repositoryUrl:url,branch:'master',held:true})).status,400);
  await service.setGate(pipeline.id,'build',true,pipeline.gateRevision??0);await service.tick();await service.tick();
  const final=(await service.listPipelines()).pipelines[0];assert.equal(final.currentRun.status,'succeeded');assert.equal(remoteStarts,1);assert.equal(localStarts,0);assert(resolutions>0);
  assert.equal(final.currentRun.commands[0].attempts[0].kind,'remote');assert(fs.existsSync(path.join(root,'cache')));
  console.log(JSON.stringify({unheldRegistration:true,ownerOnlyCASRelease:true,staleAndUnknownReleaseRejected:true,unrelatedHoldPreserved:true,heldBuildPreparations:0,fullyDisabledBuildPreparations:0,commandsBeforeReleaseAndGate:0,explicitBindingWithoutEmployeeRouted:true,remoteFixtureStarts:remoteStarts,localFallbacks:localStarts,liveDeviceOrGrantChanges:0}));
 }finally{if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}await service?.close();process.env.PATH=priorPath;fs.rmSync(root,{recursive:true,force:true});}
}
if(require.main===module)main().catch(error=>{console.error(error.stack);process.exitCode=1;});
module.exports={assertLegacyControlRefusal};
