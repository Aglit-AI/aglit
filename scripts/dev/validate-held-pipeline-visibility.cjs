'use strict';
// Real Git/SQLite/service exercise. A computer whose repository carries an
// admission hold (for example after the controller moved to another device)
// must say so in every listing, and must refuse a deploy instead of accepting
// a run whose steps can never start. No employee, grant or product command runs.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const assert=require('node:assert/strict'),cp=require('node:child_process');
const {createDevicePipelineService}=require('../../packages/pipeline-app/src/device-pipeline-service.cjs');
async function main(){
 const parent=path.join(os.homedir(),'.aglit-ai/pipelines/validation');fs.mkdirSync(parent,{recursive:true,mode:0o700});
 const root=fs.mkdtempSync(path.join(parent,'held-visibility-')),source=path.join(root,'source'),origin=path.join(root,'origin.git'),stateRoot=path.join(root,'state'),bin=path.join(root,'bin');
 for(const directory of [source,stateRoot,bin])fs.mkdirSync(directory,{mode:0o700});
 const git=args=>cp.execFileSync('/usr/bin/git',args,{cwd:source,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const url='https://pipeline-fixture.invalid/visibility.git',priorPath=process.env.PATH;
 let service;
 try{
  git(['init','-b','master']);git(['config','user.name','Pipeline fixture']);git(['config','user.email','fixture@example.test']);
  const packageRoot=path.join(source,'packages/fixture');fs.mkdirSync(path.join(packageRoot,'.aglit'),{recursive:true,mode:0o700});
  fs.writeFileSync(path.join(source,'package.json'),JSON.stringify({name:'held-visibility-root',private:true}));
  fs.writeFileSync(path.join(packageRoot,'package.json'),JSON.stringify({name:'held-visibility-fixture',private:true,scripts:{build:'node -e "process.exit(0)"'}}));
  fs.writeFileSync(path.join(packageRoot,'.aglit/pipelines.yaml'),'version: 1\nname: Held fixture\nstages:\n  - id: build\n    command: node --version\n');
  git(['add','.']);git(['commit','-m','Held visibility fixture']);git(['clone','--bare',source,origin]);
  // Task-only Git launcher maps the fake HTTPS origin to the local bare fixture.
  fs.writeFileSync(path.join(bin,'git'),`#!${process.execPath}\nconst cp=require('child_process');const result=cp.spawnSync('/usr/bin/git',['-c',${JSON.stringify('url.file://'+origin+'.insteadOf='+url)},...process.argv.slice(2)],{stdio:'inherit'});process.exitCode=result.status??1;\n`,{mode:0o700});
  process.env.PATH=bin+path.delimiter+priorPath;
  let starts=0;
  service=createDevicePipelineService({stateRoot,agentAdapter:{start:async()=>{starts++;throw Error('No task may start');},poll:async()=>{throw Error('No task exists');}}});
  const record=await service.registerRepository({repositoryUrl:url,branch:'master'});
  const hold='Controller moved to the fixture peer; this device no longer admits runs or steps';
  await service.setAdmissionHold(record.id,hold);
  await service.tick();
  const listing=await service.listPipelines(),pipeline=listing.pipelines.find(item=>item.name==='Held fixture');
  assert(pipeline,'fixture pipeline listed: '+JSON.stringify(listing).slice(0,400));
  assert.equal(pipeline.configurationError,undefined);
  assert.equal(pipeline.admissionHold,hold);
  assert.deepEqual(listing.admissionHolds,[{repositoryId:record.id,name:record.name,reason:hold}]);
  assert.match(listing.notice,/^This computer is not running .*Controller moved to the fixture peer.*not live progress\.$/);
  assert.equal((await service.getPipeline(pipeline.id)).admissionHold,hold);
  const commit=pipeline.pendingSourceCommit||pipeline.sourceCommit;assert.match(commit,/^[a-f0-9]{40}$/);
  let refusal;
  await assert.rejects(service.deployCandidate(pipeline.id,{stage:'build',sourceCommit:commit,requestId:'5c1e7a52-6d2b-4c1e-9f3a-2b7d4e8a1c60',
    requestedBy:'fixture@example.test',expectedRevision:pipeline.gateRevision??0,bypass:true,reason:'Held deploy fixture'}),
    error=>{refusal=error;return error.code==='PIPELINE_CONFLICT'&&error.message.startsWith('This computer does not run Held fixture (Controller moved to the fixture peer');});
  const after=(await service.listPipelines()).pipelines.find(item=>item.id===pipeline.id);
  assert.equal(after.activeRunId,undefined);assert.deepEqual(after.openRunIds||[],[]);assert.equal(starts,0);
  // Releasing the hold removes the notice.
  const current=(await service.listRepositories()).repositories[0];
  await service.setAdmissionHold(record.id,null,{expectedRevision:current.admissionHoldRevision,expectedHold:hold});
  const released=await service.listPipelines();
  assert.equal(released.admissionHolds,undefined);assert.equal(released.notice,undefined);
  assert.equal(released.pipelines.find(item=>item.id===pipeline.id).admissionHold,undefined);
  console.log(JSON.stringify({heldPipelineFlagged:true,heldNotice:listing.notice,deployRefusal:refusal.message,runsCreatedWhileHeld:0,taskStarts:starts,noticeClearedAfterRelease:true}));
 }finally{await service?.close();process.env.PATH=priorPath;fs.rmSync(root,{recursive:true,force:true});}
}
if(require.main===module)main().catch(error=>{console.error(error.stack);process.exitCode=1;});
