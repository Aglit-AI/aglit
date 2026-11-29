'use strict';
// Real Git/SQLite/service exercise. An interrupted attempt whose closure can't
// be confirmed must stop owning the controller (and so stop blocking installed
// updates) after a bounded wait, visibly, while running attempts and recent
// interruptions stay owners (fail-closed). No employee, grant or product
// command runs: the repository stays held, so nothing is admitted or launched.
// Developer validation only: scripts/dev ships with Host, but nothing there runs
// this file, so the controller service it imports stays out of the release inputs.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const assert=require('node:assert/strict'),cp=require('node:child_process');
const {createDevicePipelineService}=require('../../packages/pipeline-app/src/device-pipeline-service.cjs');
async function main(){
 const parent=path.join(os.homedir(),'.aglit-ai/pipelines/validation');fs.mkdirSync(parent,{recursive:true,mode:0o700});
 const root=fs.mkdtempSync(path.join(parent,'unconfirmed-closure-')),source=path.join(root,'source'),origin=path.join(root,'origin.git'),stateRoot=path.join(root,'state'),bin=path.join(root,'bin');
 for(const directory of [source,stateRoot,bin])fs.mkdirSync(directory,{mode:0o700});
 const git=args=>cp.execFileSync('/usr/bin/git',args,{cwd:source,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const url='https://pipeline-fixture.invalid/closure.git',priorPath=process.env.PATH;
 const adapters={executionAdapter:{requiresRemote:async()=>true,start:async()=>{throw Error('No remote step may start');},poll:async()=>{throw Error('Fixture runner unreachable: closure cannot be confirmed');}},
  agentAdapter:{start:async()=>{throw Error('No task may start');},poll:async()=>{throw Error('No task exists');}}};
 let service;
 try{
  git(['init','-b','master']);git(['config','user.name','Pipeline fixture']);git(['config','user.email','fixture@example.test']);
  const packageRoot=path.join(source,'packages/fixture');fs.mkdirSync(path.join(packageRoot,'.aglit'),{recursive:true,mode:0o700});
  fs.writeFileSync(path.join(source,'package.json'),JSON.stringify({name:'closure-root',private:true}));
  fs.writeFileSync(path.join(packageRoot,'package.json'),JSON.stringify({name:'closure-fixture',private:true}));
  fs.writeFileSync(path.join(packageRoot,'.aglit/pipelines.yaml'),'version: 1\nname: Closure fixture\nstages:\n  - id: build\n    command: node --version\n  - id: verify\n    command: node --version\n  - id: ship\n    command: node --version\n');
  git(['add','.']);git(['commit','-m','Closure fixture']);git(['clone','--bare',source,origin]);
  fs.writeFileSync(path.join(bin,'git'),`#!${process.execPath}\nconst cp=require('child_process');const result=cp.spawnSync('/usr/bin/git',['-c',${JSON.stringify('url.file://'+origin+'.insteadOf='+url)},...process.argv.slice(2)],{stdio:'inherit'});process.exitCode=result.status??1;\n`,{mode:0o700});
  process.env.PATH=bin+path.delimiter+priorPath;
  service=createDevicePipelineService({stateRoot,...adapters});
  const record=await service.registerRepository({repositoryUrl:url,branch:'master'});
  await service.setAdmissionHold(record.id,'Closure fixture hold');
  await service.tick();
  const pipeline=(await service.listPipelines()).pipelines.find(item=>item.name==='Closure fixture');
  assert(pipeline,'fixture pipeline listed');
  await service.close();service=undefined;
  // Seed one open run. Only actually building attempts may hold (Allen,
  // 2026-11-29): interrupted remote attempts, old or recent, are released at
  // the next tick; a running attempt and an interrupted local command whose
  // supervisor process is still alive keep holding.
  const catalog=path.join(stateRoot,'state.json'),state=JSON.parse(fs.readFileSync(catalog,'utf8')),value=state.pipelines[pipeline.id];
  const runId=crypto.randomUUID(),hoursAgo=hours=>new Date(Date.now()-hours*3600000).toISOString();
  const attempt=(status,started,ended)=>({id:crypto.randomUUID(),status,kind:'remote',startedAt:started,...(ended?{completedAt:ended}:{}),execution:{id:'fixture-'+crypto.randomUUID()}});
  const stale=attempt('interrupted',hoursAgo(3),hoursAgo(2.9)),running=attempt('running',hoursAgo(3)),recent=attempt('interrupted',hoursAgo(0.05),hoursAgo(0.02));
  // This validator process stands in for a still-running local supervisor.
  const live={id:crypto.randomUUID(),status:'interrupted',kind:'command',startedAt:hoursAgo(3),completedAt:hoursAgo(2.9),token:crypto.randomUUID(),supervisorPid:process.pid};
  const keys=['build','verify','ship','hold'];
  const nodes=keys.map((key,index)=>({key,branch:'',stageId:key,name:key,command:'exec',shellCommand:'node --version',needs:index?[keys[index-1]]:[]}));
  const run={id:runId,pipelineId:value.id,repositoryId:value.repositoryId,sourceCommit:value.pendingSourceCommit||value.sourceCommit,configRevision:value.configRevision,config:value.config,nodes,
   packagePath:value.packagePath,packageName:value.packageName,status:'running',createdAt:hoursAgo(3),startedAt:hoursAgo(3),
   commands:[{id:'build',key:'build',status:'interrupted',attempts:[stale]},{id:'verify',key:'verify',status:'running',attempts:[running]},{id:'ship',key:'ship',status:'interrupted',attempts:[recent]},{id:'hold',key:'hold',status:'interrupted',attempts:[live]}]};
  fs.mkdirSync(path.join(stateRoot,'runs',value.id),{recursive:true,mode:0o700});
  fs.writeFileSync(path.join(stateRoot,'runs',value.id,runId+'.json'),JSON.stringify(run),{mode:0o600});
  value.openRunIds=[runId];value.runIds=[runId,...(value.runIds||[])];value.activeRunId=runId;
  fs.writeFileSync(catalog,JSON.stringify(state),{mode:0o600});
  service=createDevicePipelineService({stateRoot,...adapters});
  const owners=async()=>(await service.inspectControllerDrain()).owners.filter(owner=>owner.runId===runId).map(owner=>owner.attemptId).sort();
  assert.deepEqual(await owners(),[stale.id,running.id,recent.id,live.id].sort(),'all four attempts own the controller before the first tick');
  let listed=(await service.getPipeline(value.id)).unconfirmedClosures;
  assert.equal(listed.length,3);assert(listed.every(item=>item.blocksUpdates===true));
  await service.tick();
  assert.deepEqual(await owners(),[running.id,live.id].sort(),'interrupted remote attempts are released at once; running and live-supervisor attempts keep holding');
  listed=(await service.getPipeline(value.id)).unconfirmedClosures;
  const released=listed.find(item=>item.attemptId===stale.id),releasedRecent=listed.find(item=>item.attemptId===recent.id),held=listed.find(item=>item.attemptId===live.id);
  assert.equal(released.blocksUpdates,false);assert.match(released.reason,/no longer blocks controller updates/);assert(released.releasedAt);
  assert.equal(releasedRecent.blocksUpdates,false,'a recent interruption with no running supervisor does not hold');
  assert.equal(held.blocksUpdates,true);assert.match(held.reason,/supervisor process is still running/);
  assert(!listed.some(item=>item.attemptId===running.id),'a running attempt is never reported as an unconfirmed closure');
  // Durable across a restart (a later controller generation).
  await service.close();service=createDevicePipelineService({stateRoot,...adapters});
  assert.deepEqual(await owners(),[running.id,live.id].sort());
  // Fail-closed: a released attempt observed running again owns the controller.
  await service.close();service=undefined;
  const runFile=path.join(stateRoot,'runs',value.id,runId+'.json'),stored=JSON.parse(fs.readFileSync(runFile,'utf8'));
  const revived=stored.commands[0].attempts[0];assert(revived.closureReleased);revived.status='running';stored.commands[0].status='running';
  fs.writeFileSync(runFile,JSON.stringify(stored),{mode:0o600});
  service=createDevicePipelineService({stateRoot,...adapters});
  assert.deepEqual(await owners(),[stale.id,running.id,live.id].sort(),'a released attempt that runs again owns the controller');
  console.log(JSON.stringify({releasedStaleInterrupted:true,releasedRecentInterrupted:true,runningStillOwner:true,liveSupervisorStillOwner:true,durableAcrossRestart:true,revivedAttemptOwnsAgain:true,released:released.reason,held:held.reason}));
 }finally{await service?.close();process.env.PATH=priorPath;fs.rmSync(root,{recursive:true,force:true});}
}
if(require.main===module)main().catch(error=>{console.error(error.stack);process.exitCode=1;});
