'use strict';
// Bounded local controller exercise. Runs real worker processes and SQLite in a
// task-owned HOME; never opens or changes the employee's controller catalog.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const assert=require('node:assert/strict'),cp=require('node:child_process');
const source=path.resolve(__dirname,'../..'),sha=value=>crypto.createHash('sha256').update(value).digest('hex');
const write=(file,value)=>fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});
async function exercise(){
 const home=fs.realpathSync(os.homedir()),root=path.join(home,'.aglit-ai/pipelines/device');
 assert.equal(process.env.AGLIT_RECOVERY_EXERCISE_HOME,home);
 fs.mkdirSync(path.join(root,'controller-parents'),{recursive:true,mode:0o700});
 const {build}=require(path.join(source,'node_modules/esbuild'));
 const {createManifest}=require(path.join(source,'packages/pipeline-app/src/pipeline-controller-manifest.cjs'));
 const code=await build({entryPoints:[path.join(source,'packages/pipeline-app/src/pipeline-controller-worker.ts')],platform:'node',format:'cjs',target:'node22',bundle:true,write:false,logLevel:'silent',plugins:[{name:'source-development-cjs',setup(builder){builder.onResolve({filter:/\.cjs$/},args=>({path:path.resolve(args.resolveDir,args.path),external:true}));}}]});
 const commit=cp.execFileSync('git',['rev-parse','HEAD'],{cwd:source,encoding:'utf8'}).trim();
 const candidates=['original','successor'].map(name=>{
  const directory=path.join(home,name);fs.mkdirSync(directory,{mode:0o700});
  fs.writeFileSync(path.join(directory,'worker.cjs'),Buffer.concat([code.outputFiles[0].contents,Buffer.from('\n// '+name+' development occurrence\n')]),{mode:0o600});
  return {root:directory,manifest:createManifest({root:directory,sourceCommit:commit,entry:'worker.cjs',files:['worker.cjs']})};
 });
 const activation={version:1,id:crypto.randomUUID(),manifestSha256:sha(JSON.stringify(candidates[0].manifest)),previousStateSha256:sha('earlier committed catalog')};
 const drain={drainId:crypto.randomUUID(),requestedAt:new Date().toISOString()};
 const repository={id:'development-repository',name:'Development',admissionHold:'Preserved operator hold',lastCheckedAt:'2099-01-01T00:00:00.000Z'};
 const pipeline={id:'development-pipeline',repositoryId:repository.id,name:'Development',packageName:'development',packagePath:'packages/development',sourceCommit:commit,configRevision:sha('development config'),nodes:[],config:{version:1,name:'Development',stages:[]},runIds:[],gates:{default:false},pendingSourceCommit:commit,status:'waiting'};
 const state={version:1,repositories:{[repository.id]:repository},pipelines:{[pipeline.id]:pipeline},controllerActivation:activation,controllerDrain:drain};
 write(path.join(root,'state.json'),state);
 const selected={version:1,phase:'prepared',candidate:candidates[0],handoff:null,activation:{...activation,id:crypto.randomUUID(),previousStateSha256:sha(JSON.stringify(state))},stateSha256:sha(JSON.stringify(state))};
 write(path.join(root,'controller-selection.json'),selected);
 const recovery=require(path.join(source,'packages/pipeline-app/src/pipeline-controller-activation-recovery.cjs'));
 // Reproduce the predecessor's refusal of the exact nonempty catalog.
 assert.throws(()=>recovery.prepareReplacement(root,selected,candidates[1]),/custody unavailable/);
 const observed=recovery.committedPreparedActivation(root,selected);observed.assertCurrent();assert.deepEqual(observed.binding,activation);
 assert.equal(recovery.committedPreparedActivation(root,{...selected,handoff:{version:1}}),undefined);
 const before=fs.readFileSync(path.join(root,'state.json'));
 assert.throws(()=>recovery.committedPreparedActivation(root,{...selected,stateSha256:sha('changed selection')}));
 assert(before.equals(fs.readFileSync(path.join(root,'state.json'))));
 const wrongGeneration={...state,controllerActivation:{...activation,manifestSha256:sha('another generation')}};
 write(path.join(root,'state.json'),wrongGeneration);
 const wrongSelection={...selected,activation:{...selected.activation,previousStateSha256:sha(JSON.stringify(wrongGeneration))},stateSha256:sha(JSON.stringify(wrongGeneration))};
 write(path.join(root,'controller-selection.json'),wrongSelection);
 assert.throws(()=>recovery.committedPreparedActivation(root,wrongSelection));
 write(path.join(root,'state.json'),state);write(path.join(root,'controller-selection.json'),selected);
 const {createControllerSupervisor}=require(path.join(source,'packages/pipeline-app/src/pipeline-controller-supervisor.cjs'));
 const supervisor=createControllerSupervisor({stateRoot:root,selectionFile:path.join(root,'controller-selection.json'),workerExecPath:process.execPath});
 let adopted=false;
 try{
  await supervisor.adopt(candidates[1]);adopted=true;assert.equal(supervisor.inspect().ready,true);
  const saved=JSON.parse(fs.readFileSync(path.join(root,'state.json'))),selection=JSON.parse(fs.readFileSync(path.join(root,'controller-selection.json')));
  assert.deepEqual(saved.repositories[repository.id],repository);assert.deepEqual(saved.pipelines[pipeline.id].gates,pipeline.gates);
  assert.equal(saved.pipelines[pipeline.id].pendingSourceCommit,commit);assert.equal(saved.pipelines[pipeline.id].runIds.length,0);
  assert.equal(selection.phase,'ready');assert.equal(selection.candidate.root,candidates[1].root);
  const receipt=JSON.parse(fs.readFileSync(path.join(root,'controller-handoffs',drain.drainId+'.json')));
  assert.equal(receipt.receipt.drainId,drain.drainId);assert.deepEqual(receipt.owners,[]);
  const workerPid=selection.occurrence.pid;
  await supervisor.service.close();adopted=false;
  assert.throws(()=>process.kill(workerPid,0),{code:'ESRCH'});
  console.log(JSON.stringify({predecessorRejectedNonemptyCatalog:true,successorReady:true,originalDrainClosedByWorker:true,operatorHoldPreserved:true,pendingSourceAndGatesPreserved:true,commandsAdmitted:0,workerExitConfirmed:true}));
 }finally{if(adopted)await supervisor.service.close();}
}
if(process.argv[2]==='--exercise')exercise().catch(error=>{console.error(error);process.exitCode=1;});
else{
 const base=path.join(os.homedir(),'.aglit-ai/pipelines/maintenance/prepared-controller-recovery');fs.mkdirSync(base,{recursive:true,mode:0o700});
 const home=fs.mkdtempSync(path.join(base,'development-'));fs.chmodSync(home,0o700);
 const result=cp.spawnSync(process.execPath,[__filename,'--exercise'],{env:{...process.env,HOME:home,AGLIT_RECOVERY_EXERCISE_HOME:home},encoding:'utf8',timeout:45000});
 process.stdout.write(result.stdout||'');process.stderr.write(result.stderr||'');if(result.error)console.error(result.error.message);process.exitCode=result.status??1;
}
