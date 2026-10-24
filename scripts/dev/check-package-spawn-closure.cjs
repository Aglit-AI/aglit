#!/usr/bin/env node
'use strict';
// Real spawn events, SQLite package lanes/journal, Git recipes and immutable
// archive files. Only original-Agle identity is adapted on this local machine.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const cp=require('node:child_process'),Module=require('node:module');
const root=path.resolve(__dirname,'../..'),scripts=path.join(root,'packages/pipeline-app/scripts');
if(process.argv.slice(2).some(arg=>arg!=='--native-original-agle')||process.argv.length>3)throw Error('Closed local check options required');
const nativeOriginal=process.argv[2]==='--native-original-agle';
const {createDispatchJournal,acquirePackageLane}=require(path.join(scripts,'package-cd-dispatcher.cjs'));
const scratch=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'aglit-spawn-closure-')));
const source=path.join(scratch,'source'),stateDirectory=path.join(scratch,'state');
const target={id:'desktop-mac',package:'packages/desktop-app',directory:source,platform:'darwin',stages:['canary']};
const config={branch:'master',stateDirectory,report:{key:'package-cd:agle'}};
const run=(args,cwd=source)=>cp.execFileSync('/usr/bin/git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
let journal,lane;
(async()=>{
 try{
  assert.equal(process.platform,'darwin');
  for(const dir of [source,stateDirectory])fs.mkdirSync(dir,{mode:0o700});
  run(['init','-q']);run(['config','user.name','Aglit local validation']);run(['config','user.email','validation@aglit.ai']);
  const recipes=['packages/pipeline-app/scripts/package-cd-storage.cjs','packages/pipeline-app/scripts/package-cd.cjs',
   'packages/pipeline-app/scripts/package-cd-executions.cjs','scripts/deploy/native-package-manager.cjs'];
  for(const file of recipes){fs.mkdirSync(path.dirname(path.join(source,file)),{recursive:true});
   fs.writeFileSync(path.join(source,file),cp.execFileSync('/usr/bin/git',['show','82f143c976abb23043b46aeb5bae3c900eb4d378:'+file],{cwd:root}));}
  run(['add','.']);run(['commit','-qm','Known spawn recipe fixture']);const old=run(['rev-parse','HEAD']);
  run(['commit','--allow-empty','-qm','Successor fixture']);const next=run(['rev-parse','HEAD']);run(['checkout','-q',old]);
  const worker=path.join(scratch,'worker.cjs');
  fs.writeFileSync(worker,`const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const root=${JSON.stringify(root)},scripts=${JSON.stringify(scripts)},source=${JSON.stringify(source)},stateDirectory=${JSON.stringify(stateDirectory)},target=${JSON.stringify(target)};
const d=require(path.join(scripts,'package-cd-dispatcher.cjs')),lane=d.acquirePackageLane(stateDirectory,'desktop-app'),j=d.createDispatchJournal(stateDirectory);
j.attachWorker('desktop-app',process.env.AGLIT_PACKAGE_CD_DISPATCH_ATTEMPT);j.noteTargetSource('desktop-app',process.env.AGLIT_PACKAGE_CD_DISPATCH_ATTEMPT,target.id,${JSON.stringify(old)});j.noteSource('desktop-app',${JSON.stringify(old)});
const original=path.join(scripts,'package-cd-storage.cjs'),m=new Module(original);m.filename=original;m.paths=Module._nodeModulePaths(path.dirname(original));m._compile(fs.readFileSync(path.join(source,'packages/pipeline-app/scripts/package-cd-storage.cjs'),'utf8'),original);
const state={id:target.id,package:target.package,packageName:'@aglit-ai/desktop-app',sha:${JSON.stringify(old)},signature:JSON.stringify([target.package,source,'master',target.stages,[]]),completedStages:[],phase:'building',stage:'build',startedAt:new Date().toISOString()};
const file=path.join(stateDirectory,'desktop-mac.json'),persist=()=>fs.writeFileSync(file,JSON.stringify(state),{mode:0o600});
const recorder=require(path.join(scripts,'package-cd-executions.cjs')).executionRecorder({state,target,runnerId:'agle',persist,publishRun:async()=>{},publishLog:async()=>{}});
(async()=>{try{await recorder.run('build',{PATH:'/usr/bin:/bin'},(begin,output)=>m.exports.run('pnpm',['--version'],{cwd:source,stdio:'inherit',env:{PATH:'/usr/bin:/bin'}},{stateDirectory,releasePipelineDirectory:source,artifactDirectory:stateDirectory},()=>{state.failureCommandClosed=false;persist();begin()},output,false));throw Error('Expected missing pnpm');}catch(e){state.error=e.message;state.phase='build-failed';state.failedAt=new Date().toISOString();state.failureCommandClosed=e.packageCommandClosed===true;await recorder.close();persist();j.complete('desktop-app',process.env.AGLIT_PACKAGE_CD_DISPATCH_ATTEMPT);process.exitCode=1;}finally{j.close();lane.close();}})();`);
  journal=createDispatchJournal(stateDirectory);journal.observe('desktop-app',{sourceCommit:old});const first=journal.begin('desktop-app');
  const child=cp.spawnSync(process.execPath,[worker],{env:{...process.env,AGLIT_PACKAGE_CD_DISPATCH_ATTEMPT:first.id,AGLIT_PACKAGE_CD_PACKAGE_OWNER:'desktop-app'},encoding:'utf8',timeout:20000});
  assert.equal(child.status,1,child.stderr);journal.recordExit('desktop-app',first.id,{exitCode:child.status,signal:child.signal,delayMs:0});
  const stateFile=path.join(stateDirectory,'desktop-mac.json'),before=fs.readFileSync(stateFile),state=JSON.parse(before);
  assert.equal(state.error,'spawn pnpm ENOENT');assert.equal(state.failureCommandClosed,false);assert.equal(state.execution.attempts.at(-1).status,'unknown');
  journal.observe('desktop-app',{sourceCommit:next});const second=journal.begin('desktop-app');
  process.env.AGLIT_PACKAGE_CD_DISPATCH_ATTEMPT=second.id;process.env.AGLIT_PACKAGE_CD_PACKAGE_OWNER='desktop-app';
  lane=acquirePackageLane(stateDirectory,'desktop-app');assert.equal(lane.busy,false);journal.attachWorker('desktop-app',second.id);
  const identity=require(path.join(scripts,'package-cd-native-identity.cjs')),originalIdentity=identity.assertOriginalAglePipelineIdentity;
  if(nativeOriginal)originalIdentity();else identity.assertOriginalAglePipelineIdentity=()=>{};
  try{
   const options={config,target,stateFile,nextSource:next,assertRecoveryClosed:()=>{},
    assertClosedCommandPredecessor:(sha,id,at)=>journal.assertClosedCommandPredecessor('desktop-app',second.id,sha,id,at)};
   const {preserveClosedCommandFailure}=require(path.join(scripts,'package-cd-failed-build.cjs'));
   const receipt=await preserveClosedCommandFailure(options);assert.ok(receipt);receipt.assertUnchanged();
   assert.deepEqual(fs.readFileSync(stateFile),before);assert.deepEqual(fs.readFileSync(receipt.archiveFile),before);
   const admitted=JSON.parse(fs.readFileSync(receipt.admissionFile));assert.equal(admitted.kind,'aglit-closed-spawn-failure-successor-v1');
   assert.equal(admitted.prePackageFailure.packageCommandStarted,false);
   const proof=require(path.join(scripts,'package-cd-spawn-failure.cjs'));
   assert.throws(()=>proof.admitLegacySpawnFailure({config,target,state,predecessor:{...receipt.nativeClosure,exit_code:0}}));
   assert.throws(()=>proof.admitLegacySpawnFailure({config,target,state,predecessor:{...receipt.nativeClosure,worker_pid:process.pid}}));
   fs.appendFileSync(path.join(source,recipes[0]),'\n');assert.throws(()=>receipt.assertUnchanged());run(['restore',recipes[0]]);
   fs.writeFileSync(receipt.admissionFile,'{}');assert.throws(()=>receipt.assertUnchanged());
  }finally{identity.assertOriginalAglePipelineIdentity=originalIdentity;}
  journal.complete('desktop-app',second.id);journal.recordExit('desktop-app',second.id,{exitCode:0,delayMs:0});
  // The corrected real command runner observes native close, without fabricating
  // a child PID or converting a command failure into success.
  const storage=require(path.join(scripts,'package-cd-storage.cjs')),capacity={stateDirectory,releasePipelineDirectory:source,artifactDirectory:stateDirectory};
  await assert.rejects(storage.run(path.join(scratch,'missing'),[],{cwd:source,stdio:'inherit'},capacity),e=>e.code==='ENOENT'&&e.packageCommandStarted===false&&e.packageCommandClosed===true&&e.packageCommandExitCode===-2);
  await assert.rejects(storage.run(process.execPath,['-e','process.exit(7)'],{cwd:source,stdio:'inherit'},capacity),e=>e.packageCommandStarted===true&&e.packageCommandClosed===true&&e.packageCommandExitCode===7);
  const noClose=path.join(scratch,'no-close.cjs');
  fs.writeFileSync(noClose,`const fs=require('node:fs'),Module=require('node:module'),cp=require('node:child_process'),{EventEmitter}=require('node:events');
const file=${JSON.stringify(path.join(scripts,'package-cd-storage.cjs'))},m=new Module(file);m.filename=file;m.paths=Module._nodeModulePaths(${JSON.stringify(scripts)});
const originalRequire=m.require.bind(m);m.require=name=>name==='node:child_process'?{...cp,spawn(){const child=new EventEmitter();queueMicrotask(()=>child.emit('error',Object.assign(Error('native spawn never closed'),{code:'ENOENT'})));return child;}}:originalRequire(name);
m._compile(fs.readFileSync(file,'utf8'),file);
m.exports.run('missing',[],{cwd:${JSON.stringify(source)},stdio:'ignore'},${JSON.stringify(capacity)}).then(()=>{process.exitCode=2},error=>{console.log(JSON.stringify({unconfirmed:error.nativeClosureUnconfirmed,closed:error.packageCommandClosed,started:error.packageCommandStarted}));process.exitCode=1});`);
  const started=Date.now(),bounded=cp.spawnSync(process.execPath,[noClose],{encoding:'utf8',timeout:30000});
  assert.equal(bounded.status,1,bounded.stderr);assert.ok(Date.now()-started>=24500);
  assert.ok(bounded.stdout.includes('"unconfirmed":true,"closed":false,"started":false'));
  console.log(JSON.stringify({passed:true,checks:['real legacy spawn failure retained','actual closed dispatcher predecessor and held package lane','source-bound immutable successor archive','changed predecessor/live worker/source/archive rejected','real missing executable closed without PID','real child exit7 preserved','missing close stays alive until actual 25-second unconfirmed deadline'],nativeIdentity:nativeOriginal?'actual original Agle identity':'explicit local adapter; original Agle proof separate'}));
 }finally{lane?.close();journal?.close();fs.rmSync(scratch,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1});
