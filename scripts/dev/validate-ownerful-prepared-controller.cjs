'use strict';
// Lightweight source-worker/legacy-protocol exercise. No product build or live
// employee catalog/profile is opened; only the public legacy worker bytes copy.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),cp=require('node:child_process'),assert=require('node:assert/strict');
const Module=require('node:module');
const source=path.resolve(__dirname,'../..'),sha=v=>crypto.createHash('sha256').update(v).digest('hex');
const write=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});};
async function exercise(){
 const home=fs.realpathSync(os.homedir());assert.equal(process.env.AGLIT_RECOVERY_EXERCISE_HOME,home);
 const root=path.join(home,'.aglit-ai/pipelines/device');fs.mkdirSync(root,{recursive:true,mode:0o700});
 const {build}=require(path.join(source,'node_modules/esbuild')),{createManifest}=require(path.join(source,'packages/pipeline-app/src/pipeline-controller-manifest.cjs'));
 const buildOptions={platform:'node',format:'cjs',target:'node22',bundle:true,write:false,logLevel:'silent',plugins:[{name:'source-development-cjs',setup(b){b.onResolve({filter:/\.cjs$/},a=>({path:path.resolve(a.resolveDir,a.path),external:true}));}}]};
 const current=await build({entryPoints:[path.join(source,'packages/pipeline-app/src/pipeline-controller-worker.ts')],platform:'node',format:'cjs',target:'node22',bundle:true,write:false,logLevel:'silent',plugins:[{name:'source-development-cjs',setup(b){b.onResolve({filter:/\.cjs$/},a=>({path:path.resolve(a.resolveDir,a.path),external:true}));}}]});
 const legacyFile=process.env.AGLIT_EXERCISE_LEGACY_WORKER,legacy=fs.readFileSync(legacyFile),legacySha=sha(legacy);
 assert(legacy.toString().includes('Frozen admitted controller owners changed before reattachment'));
 // This exact installed 17622 worker has the old status/abort protocol. It does
 // not expose activationInFlight; the supervisor must use its own provenance.
 assert(!legacy.toString().includes('Activated or unresolved controller cannot use unstarted abort'));
 const commit=cp.execFileSync('git',['rev-parse','HEAD'],{cwd:source,encoding:'utf8'}).trim();
 const candidate=(name,bytes)=>{const directory=path.join(home,name);fs.mkdirSync(directory,{mode:0o700});fs.writeFileSync(path.join(directory,'worker.cjs'),bytes,{mode:0o600});fs.writeFileSync(path.join(directory,'device-pipeline-command.js'),'// inert source-worker fixture supervisor resource\n',{mode:0o600});return {root:directory,manifest:createManifest({root:directory,sourceCommit:commit,entry:'worker.cjs',files:['worker.cjs','device-pipeline-command.js']})};};
 const mode=process.env.AGLIT_EXERCISE_CASE||'direct';
 const workerSource=fs.readFileSync(path.join(source,'packages/pipeline-app/src/pipeline-controller-worker.ts'),'utf8');
 const variant=async(name,edit)=>candidate(name,(await build({...buildOptions,stdin:{loader:'ts',contents:edit(workerSource),resolveDir:path.join(source,'packages/pipeline-app/src'),sourcefile:'pipeline-controller-worker.ts'}})).outputFiles[0].contents);
 let old=candidate('original-17622',legacy);const next=candidate('fixed-source-worker',current.outputFiles[0].contents);
 if(mode==='callback-started')old=await variant('callback-started-worker',text=>text.replace('const operation=(async()=>{',`const operation=(async()=>{try{await current.inspectControllerDrain();throw Error('Fixture refuses after transfer callback');}finally{setTimeout(()=>process.disconnect(),300);}`));
 if(mode==='inflight-guard')old=await variant('inflight-guard-worker',text=>text.replace('const operation=(async()=>{',`const operation=(async()=>{await new Promise(resolve=>setTimeout(resolve,400));throw Error('Fixture activation refuses after delay');`));
 if(mode==='unknown')old=await variant('unknown-worker',text=>text.replace('const operation=(async()=>{',`const operation=(async()=>{await new Promise(resolve=>setTimeout(resolve,800));setTimeout(()=>process.disconnect(),200);throw Error('Fixture eventually refuses without transfer');`));
 const broken=mode==='candidate-failure'?await variant('unstarted-broken-candidate',text=>text.replace("if(method==='initialize'){","if(method==='initialize'){throw Error('Fixture candidate initialization fails');")):undefined;
 const pipelineId='fixture-pipeline',runId='fixture-run',attemptId='fixture-attempt',sourceCommit='a'.repeat(40),configRevision='b'.repeat(64),token=crypto.randomUUID();
 const attempt={id:attemptId,kind:'command',status:'running',token},directory=path.join(root,'commands',pipelineId,runId,attemptId),launchPath=path.join(directory,'launch.json'),receiptPath=path.join(directory,'receipt.json');
 const owners=[{pipelineId,runId,attemptId,sourceCommit,configRevision,kind:'command',reference:{launchPath,receiptPath,token,supervisorPath:path.join(home,'original-17256','device-pipeline-command.js'),heldUnknown:false}}];
 const closedAt=new Date().toISOString(),drainId=crypto.randomUUID(),state={version:1,repositories:{},pipelines:{[pipelineId]:{id:pipelineId,activeRunId:runId,runIds:[runId],nodes:[],gates:{default:false}}},controllerDrain:{drainId,requestedAt:closedAt,closedAt}};
 const receipt={version:1,drainId,stateSha256:sha(JSON.stringify(state)),closedAt},proof={ownersSha256:sha(JSON.stringify(owners)),proofSha256:sha('original-parent-proof')},handoff={receipt,owners,ownersSha256:proof.ownersSha256,transferProofSha256:proof.proofSha256};
 const run={id:runId,pipelineId,sourceCommit,configRevision,createdAt:closedAt,status:'running',config:{repair:{enabled:false}},nodes:[],commands:[{id:'default',status:'running',attempts:[attempt]}]};
 const runFile=path.join(root,'runs',pipelineId,runId+'.json');write(runFile,run);write(launchPath,{token,runId,sourceCommit,configRevision});write(receiptPath,{token,closureConfirmed:true,status:'failed',exitCode:1,completedAt:closedAt});write(path.join(root,'state.json'),state);write(path.join(root,'controller-handoffs',drainId+'.json'),handoff);write(path.join(root,'controller-parent-transfers',proof.ownersSha256+'.json'),proof);
 const selected={version:1,phase:'prepared',candidate:old,handoff:receipt,activation:{version:1,id:crypto.randomUUID(),manifestSha256:sha(JSON.stringify(old.manifest)),previousStateSha256:receipt.stateSha256},stateSha256:receipt.stateSha256};write(path.join(root,'controller-selection.json'),selected);
 if(mode==='inflight-guard'){
  const {createControllerPeer,isControllerReturnedError}=require(path.join(source,'packages/pipeline-app/src/pipeline-controller-peer.cjs'));
  assert.equal(isControllerReturnedError(Object.assign(Error('forged'),{controllerOperationSettled:true})),false);
  const channel=crypto.randomUUID(),child=cp.fork(path.join(old.root,'worker.cjs'),[],{execPath:process.execPath,env:{...process.env,AGLIT_PIPELINE_CONTROLLER_CHANNEL:channel},stdio:['ignore','ignore','ignore','ipc']});
  const exit=new Promise(resolve=>child.once('close',resolve));const peer=createControllerPeer({endpoint:child,channel,dispatch:async()=>{throw Error('No callbacks expected');}});
  await peer.call('initialize',[{stateRoot:root}]);const activating=peer.call('activate',[{binding:selected.activation,receipt}]),activationRejected=assert.rejects(activating);const status=await peer.call('activationStatus',[selected.activation]);assert.equal(status.activated,false);assert.equal(status.binding,null);
  await assert.rejects(peer.call('abortUnactivated'),error=>{assert.equal(isControllerReturnedError(error),true);assert.equal(isControllerReturnedError(Object.assign(Error(error.message),error)),false);return true;});
  const {DatabaseSync}=require('node:sqlite'),other=new DatabaseSync(path.join(root,'owner.sqlite'));try{assert.throws(()=>other.exec('BEGIN EXCLUSIVE'),/locked/);}finally{other.close();}
  await activationRejected;const aborted=await peer.call('abortUnactivated');assert.deepEqual(aborted,{neverActivated:true,leaseClosed:true});await peer.call('shutdown');await exit;peer.close();assert.throws(()=>process.kill(child.pid,0),{code:'ESRCH'});
  console.log(JSON.stringify({case:mode,concurrentAbortDenied:true,sqliteLeaseRemainsHeld:true,returnedErrorProvenanceUnforgeable:true,settledAbortClosed:true,workerExitConfirmed:true}));return;
 }
 let {createControllerSupervisor}=require(path.join(source,'packages/pipeline-app/src/pipeline-controller-supervisor.cjs'));
 if(mode==='unknown'){
  // Exercise unknown-outcome handling without waiting the production 180sec.
  // Only this isolated source-module copy changes its IPC transport timeout.
  const filename=path.join(source,'packages/pipeline-app/src/pipeline-controller-supervisor.cjs'),moduleCopy=new Module(filename,module);moduleCopy.filename=filename;moduleCopy.paths=module.paths;
  const text=fs.readFileSync(filename,'utf8').replace("const {createControllerPeer,isControllerReturnedError}=require('./pipeline-controller-peer.cjs');","const {createControllerPeer:basePeer,isControllerReturnedError}=require('./pipeline-controller-peer.cjs');const createControllerPeer=options=>basePeer({...options,timeoutMs:250});");moduleCopy._compile(text,filename);createControllerSupervisor=moduleCopy.exports.createControllerSupervisor;
 }
 if(mode==='selection-failure'){
  const filename=path.join(source,'packages/pipeline-app/src/pipeline-controller-supervisor.cjs'),moduleCopy=new Module(filename,module);moduleCopy.filename=filename;moduleCopy.paths=module.paths;
  const text=fs.readFileSync(filename,'utf8').replace('const persist=(value,expected)=>selection.write(value,expected);',"let failClosedOnce=true;const persist=(value,expected)=>{if(value.phase==='closed'&&failClosedOnce){failClosedOnce=false;throw Error('Fixture closed-selection IO failure');}return selection.write(value,expected);};");moduleCopy._compile(text,filename);createControllerSupervisor=moduleCopy.exports.createControllerSupervisor;
 }
 const supervisor=createControllerSupervisor({stateRoot:root,selectionFile:path.join(root,'controller-selection.json'),workerExecPath:process.execPath});
 let adopted=false,oldPid;
 try{
  await assert.rejects(supervisor.restore(),mode==='unknown'?/outcome is unknown/:/Controller operation could not be confirmed/);
  const parents=fs.readdirSync(path.join(root,'controller-parents')).map(n=>JSON.parse(fs.readFileSync(path.join(root,'controller-parents',n))));oldPid=parents.find(x=>x.worker)?.worker.pid;assert(oldPid);assert.doesNotThrow(()=>process.kill(oldPid,0));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'controller-selection.json'))),selected);
  if(['callback-started','unknown'].includes(mode)){
   await assert.rejects(supervisor.adopt(next),/activation outcome or owner transfer remains unknown/);
   assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'controller-selection.json'))),selected);
   assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'state.json'))),state);
   await new Promise(resolve=>setTimeout(resolve,mode==='unknown'?1200:500));assert.throws(()=>process.kill(oldPid,0),{code:'ESRCH'});
   console.log(JSON.stringify({case:mode,abortDenied:true,selectionUnchanged:true,catalogUnchanged:true,commandsReplayed:0,fixtureWorkerGracefulExit:true}));return;
  }
  if(mode==='foreign-parent'){
   const retentionModule=path.join(source,'packages/pipeline-app/src/pipeline-controller-custody.cjs');
   const foreign=cp.fork('-e',[`const {createControllerParentRetention}=require(${JSON.stringify(retentionModule)});const retained=createControllerParentRetention();retained.retain().then(()=>process.send({ready:true}));process.on('message',async message=>{if(message.close===true){await retained.close();process.disconnect();process.exitCode=0;}});`],{execPath:process.execPath,env:process.env,stdio:['ignore','ignore','ignore','ipc']});
   const foreignExit=new Promise(resolve=>foreign.once('close',resolve));await new Promise(resolve=>foreign.once('message',resolve));
   await assert.rejects(supervisor.adopt(next),/custody unavailable/);assert.doesNotThrow(()=>process.kill(oldPid,0));assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'controller-selection.json'))),selected);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'state.json'))),state);
   foreign.send({close:true});await foreignExit;assert.throws(()=>process.kill(foreign.pid,0),{code:'ESRCH'});
  }
  if(mode==='selection-failure'){
   await assert.rejects(supervisor.adopt(next),/Fixture closed-selection IO failure/);assert.throws(()=>process.kill(oldPid,0),{code:'ESRCH'});assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'controller-selection.json'))),selected);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'state.json'))),state);
  }
  if(broken){
   await assert.rejects(supervisor.adopt(broken),/Unactivated controller candidate closed without admission/);
   const closed=JSON.parse(fs.readFileSync(path.join(root,'controller-selection.json')));assert.equal(closed.phase,'closed');assert.deepEqual(closed.handoff,receipt);assert.deepEqual(closed.candidate,old);assert.throws(()=>process.kill(oldPid,0),{code:'ESRCH'});assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'state.json'))),state);
  }
  await supervisor.adopt(next);adopted=true;assert.equal(supervisor.inspect().ready,true);assert.throws(()=>process.kill(oldPid,0),{code:'ESRCH'});
  const ready=JSON.parse(fs.readFileSync(path.join(root,'controller-selection.json')));assert.equal(ready.phase,'ready');assert.equal(ready.candidate.root,next.root);assert.notEqual(ready.occurrence.pid,oldPid);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'controller-handoffs',drainId+'.json'))),handoff);
  // The actual closed command receipt is reconciled by the engine, not replayed.
  await supervisor.service.tick();const savedRun=JSON.parse(fs.readFileSync(runFile));assert.equal(savedRun.commands[0].attempts.length,1);assert.equal(savedRun.commands[0].attempts[0].closureConfirmed,true);
  await supervisor.service.close();adopted=false;assert.throws(()=>process.kill(ready.occurrence.pid,0),{code:'ESRCH'});
  console.log(JSON.stringify({case:mode,closedSelectionCrashBoundary:!!broken,selectionCommitFailureRecovered:mode==='selection-failure',liveForeignParentBlockedThenClosed:mode==='foreign-parent',legacyWorkerSha256:legacySha,actualOld17622Protocol:true,oldErrorReproduced:true,oldUnactivatedLeaseClosed:true,oldWorkerExitConfirmed:true,sameOriginalOwnerfulHandoff:true,successorReady:true,attempts:1,commandsReplayed:0,successorExitConfirmed:true}));
 }finally{if(adopted)await supervisor.service.close();}
}
if(process.argv[2]==='--exercise')exercise().catch(e=>{console.error(e);process.exitCode=1;});
else{
 const legacy=process.argv[2];if(!legacy||!path.isAbsolute(legacy))throw Error('Pass the exact retained 17622 public pipeline-controller-worker.js');
 const base=path.join(os.homedir(),'.aglit-ai/pipelines/maintenance/ownerful-controller-recovery');fs.mkdirSync(base,{recursive:true,mode:0o700});const home=fs.mkdtempSync(path.join(base,'development-'));fs.chmodSync(home,0o700);
 for(const mode of ['direct','candidate-failure','selection-failure','foreign-parent','callback-started','unknown','inflight-guard']){
 const caseHome=path.join(home,mode);fs.mkdirSync(caseHome,{mode:0o700});
 const result=cp.spawnSync(process.execPath,[__filename,'--exercise'],{env:{...process.env,HOME:caseHome,AGLIT_RECOVERY_EXERCISE_HOME:caseHome,AGLIT_EXERCISE_LEGACY_WORKER:legacy,AGLIT_EXERCISE_CASE:mode},encoding:'utf8',timeout:45000});process.stdout.write(result.stdout||'');process.stderr.write(result.stderr||'');if(result.error)console.error(result.error.message);
 if(result.status!==0){process.exitCode=result.status??1;console.error('Retained isolated failure fixture:',home);break;}
 }
 if(!process.exitCode)fs.rmSync(home,{recursive:true,force:true});
}
