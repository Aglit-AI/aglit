#!/usr/bin/env node
'use strict';
// Exercises the real controller source transition with local Git and native
// package leases; no network service, package build, signing, or publication.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {execFileSync}=require('node:child_process'),{createRequire}=require('node:module');
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const sourcePolicy=process.argv[2]==='--source-policy';
if(process.argv.length>3||process.argv[2]&&!sourcePolicy)throw Error('Closed local check options required');
const root=path.resolve(__dirname,'../..'),base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'aglit-unstarted-build-')));
fs.chmodSync(base,0o700);
const git=(directory,...args)=>execFileSync('git',args,{cwd:directory,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const source=path.join(base,'source'),origin=path.join(base,'origin.git'),stateDirectory=path.join(base,'state');
for(const p of [source,stateDirectory])fs.mkdirSync(p,{mode:0o700});
git(base,'init','--bare',origin);git(source,'init','-b','master');git(source,'config','user.name','Local validation');git(source,'config','user.email','validation@invalid.example');
fs.mkdirSync(path.join(source,'packages/host-app'),{recursive:true});
fs.writeFileSync(path.join(source,'packages/host-app/package.json'),JSON.stringify({name:'@aglit-ai/host-app',scripts:{'deploy:canary':'node -e "throw Error(\'unexpected publish\')"',build:'node -e "throw Error(\'unexpected build\')"',deploy:'node -e "throw Error(\'unexpected publish\')"'}}));
git(source,'add','.');git(source,'commit','-m','initial');const previous=git(source,'rev-parse','HEAD');
git(source,'remote','add','origin',origin);git(source,'push','-u','origin','master');
fs.writeFileSync(path.join(source,'version.txt'),'next source\n');git(source,'add','.');git(source,'commit','-m','next');const next=git(source,'rev-parse','HEAD');git(source,'push','origin','master');git(source,'switch','--detach',previous);
const modulePath=path.join(root,'packages/pipeline-app/scripts/package-cd.cjs'),load=createRequire(modulePath);
const native=load('./package-cd-dispatcher.cjs'),{executionRecorder}=load('./package-cd-executions.cjs');
const unstarted=load('./package-cd-unstarted-build.cjs'),files=load('../../../scripts/deploy/package-receipt-files.cjs');
const nativeInput=path.join(base,'input.json');fs.writeFileSync(nativeInput,'{}\n',{mode:0o600});
const target={id:'fixture-mac',directory:source,package:'packages/host-app',platform:'darwin',stages:['default'],nativeBuildInput:nativeInput};
const config={branch:'master',stateDirectory,intervalSeconds:60,targets:[target]};
const previousPlan=sourcePolicy?{sourcePolicy:'finish-admitted',steps:[{id:'build',name:'Build',script:'build'},{id:'default',name:'Publish',script:'deploy:canary'}]}:undefined;
const signature=t=>load('./package-cd.cjs').releaseSignature(config,t);
const stateFile=path.join(stateDirectory,target.id+'.json'),state={id:target.id,package:target.package,sha:previous,phase:'paused',stage:'build',startedAt:new Date().toISOString(),completedStages:[],signature:signature({...target,nativeBuildInput:undefined,pipelinePlan:previousPlan})};
const recorder=executionRecorder({state,target,runnerId:'agle',persist(){},publishRun(){},publishLog(){}});recorder.syncStatus();
const saveState=()=>fs.writeFileSync(stateFile,JSON.stringify(state)+'\n',{mode:0o600});saveState();
const lane=native.acquirePackageLane(stateDirectory,'host-app'),journal=native.createDispatchJournal(stateDirectory);
const priorEnv={attempt:process.env.AGLIT_PACKAGE_CD_DISPATCH_ATTEMPT,owner:process.env.AGLIT_PACKAGE_CD_PACKAGE_OWNER};
process.env.AGLIT_PACKAGE_CD_PACKAGE_OWNER='host-app';
journal.observe('host-app',{sourceCommit:previous});const predecessor=journal.begin('host-app');process.env.AGLIT_PACKAGE_CD_DISPATCH_ATTEMPT=predecessor.id;journal.attachWorker('host-app',predecessor.id);
journal.noteTargetSource('host-app',predecessor.id,target.id,previous);journal.noteSource('host-app',previous);journal.complete('host-app',predecessor.id,{outcome:'closed'});journal.recordExit('host-app',predecessor.id,{exitCode:0});
journal.observe('host-app',{sourceCommit:next});const attempt=journal.begin('host-app');
process.env.AGLIT_PACKAGE_CD_DISPATCH_ATTEMPT=attempt.id;process.env.AGLIT_PACKAGE_CD_PACKAGE_OWNER='host-app';journal.attachWorker('host-app',attempt.id);
const requestFile=path.join(base,'request.json'),request={kind:'aglit-package-cd-unstarted-build-v1',targetId:target.id,sourceCommit:previous,runId:state.execution.run.id,nextSourceCommit:next,nextSignatureSha256:files.hash(Buffer.from(signature(target))),expectedBuildRevision:7};
fs.writeFileSync(requestFile,JSON.stringify(request)+'\n',{mode:0o600});
let gateEnabled=false;
const input={config,target,stateFile,requestFile,nextSource:next,signature:signature(target),readBuildGate:async()=>({enabled:gateEnabled,revision:7}),assertNativeUnstarted:(createdAt,source)=>journal.assertUnstartedTarget('host-app',attempt.id,target.id,createdAt,source),assertRecoveryClosed(){}};
async function run(){
 await assert.rejects(()=>unstarted.preserveUnstartedBuild({...input,readBuildGate:async()=>({enabled:true,revision:7})}),/disabled Build/);
 await assert.rejects(()=>unstarted.preserveUnstartedBuild({...input,readBuildGate:async()=>({enabled:false,revision:8})}),/disabled Build/);
 state.execution.run.startedAt=new Date().toISOString();saveState();await assert.rejects(()=>unstarted.preserveUnstartedBuild(input),/no command/);state.execution.run.startedAt=null;saveState();
 await assert.rejects(()=>unstarted.preserveUnstartedBuild({...input,assertNativeUnstarted:()=>undefined}),/native package custody/);
 const {DatabaseSync}=require('node:sqlite'),inspection=new DatabaseSync(path.join(stateDirectory,'package-dispatch/journal.sqlite'));
 inspection.prepare('UPDATE attempts SET status=? WHERE id=?').run('held',predecessor.id);
 await assert.rejects(()=>unstarted.preserveUnstartedBuild(input),/native package work must close/);
 inspection.prepare('UPDATE attempts SET status=? WHERE id=?').run('closed',predecessor.id);inspection.close();
 const original=fs.readFileSync(stateFile),successor=await unstarted.preserveUnstartedBuild(input);
 assert.deepEqual(fs.readFileSync(successor.archiveFile),original);
 const storage=load('./package-cd-storage.cjs'),oldStorage={run:storage.run,assertCapacity:storage.assertCapacity,configuration:storage.configuration};
 storage.configuration=()=>({});storage.assertCapacity=()=>({});
 let gitCommands=0,packageCommands=0,changeGateDuringFetch=true;
 storage.run=async(command,args,options,_capacity,before)=>{if(command!=='git'){packageCommands++;throw Error('Package command forbidden in preparation');}gitCommands++;before?.();execFileSync(command,args,{...options,stdio:['ignore','pipe','pipe']});if(changeGateDuringFetch&&args[0]==='fetch')gateEnabled=true;return{exitCode:0,signal:null};};
 const context={require:load,module:{exports:{}},__filename:modulePath,__dirname:path.dirname(modulePath),process,console,Buffer,setTimeout,clearTimeout,setInterval,clearInterval,URL,URLSearchParams,AbortSignal,fetch};
 vm.runInNewContext(fs.readFileSync(modulePath,'utf8')+'\nreadGate=async()=>({stage:"build",enabled:false,revision:7});publishReport=async()=>{};module.exports.release=release;',context,{filename:modulePath});
 const release=()=>context.module.exports.release(config,target,false,()=>false,{packageSourceCommit:next,commandSuccessor:successor,onSource:sha=>journal.noteTargetSource('host-app',attempt.id,target.id,sha)});
 try{
  await assert.rejects(release,/disabled Build/);assert.deepEqual(fs.readFileSync(stateFile),original);assert.deepEqual(fs.readFileSync(successor.archiveFile),original);assert.equal(git(source,'rev-parse','HEAD'),next);
  // Only this disposable fixture checkout is returned to its prior detached ref.
  // Production retains the advanced checkout for explicit reconciliation.
  git(source,'switch','--detach',previous);gateEnabled=false;changeGateDuringFetch=false;gitCommands=0;
  await release();
 }finally{Object.assign(storage,oldStorage);}
 const prepared=JSON.parse(fs.readFileSync(stateFile));
 assert.equal(git(source,'rev-parse','HEAD'),next);assert.equal(prepared.sha,next);assert.equal(prepared.signature,signature(target));assert.equal(prepared.phase,'paused');assert.equal(prepared.stage,'build');
 assert.notEqual(prepared.execution.run.id,request.runId);assert.equal(prepared.execution.run.startedAt,null);assert.equal(prepared.execution.attempts.length,0);assert.equal(packageCommands,0);assert.equal(gitCommands,2);
 assert.deepEqual(fs.readFileSync(successor.archiveFile),original);
 await assert.rejects(()=>unstarted.preserveUnstartedBuild(input),/no command/);
 journal.complete('host-app',attempt.id,{outcome:'closed'});journal.recordExit('host-app',attempt.id,{exitCode:0});
 const dispatcher=native.createPackageDispatcher({configPath:path.join(base,'config.json'),scriptPath:modulePath,stateDirectory,targets:[target],workerArgs:['--target',target.id,'--prepare-unstarted-build',requestFile]});await dispatcher.close();
 console.log(JSON.stringify({kind:'unstarted-build-controller-validation',sourcePolicy,oldSource:previous,newSource:next,actualGitFetchAndFastForward:true,oldRunPreserved:true,newRunPaused:true,gateChangeDuringFetchRejected:true,advancedCheckoutPreservedOnRejection:true,closedNativePredecessors:1,packageCommands,negativeChecks:7,directory:base}));
}
run().finally(async()=>{await recorder.close();journal.close();lane.close();for(const [name,value]of [['AGLIT_PACKAGE_CD_DISPATCH_ATTEMPT',priorEnv.attempt],['AGLIT_PACKAGE_CD_PACKAGE_OWNER',priorEnv.owner]])if(value===undefined)delete process.env[name];else process.env[name]=value;}).catch(error=>{console.error(error);process.exitCode=1;});
