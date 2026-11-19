'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {fork,spawn}=require('node:child_process'),{once}=require('node:events');
const ts=require('typescript'),owner=require('./computer-use-scheduler-owner.cjs');
const desktopEnvironment=require('../../../../shared/desktop-environment.cjs');
function fixture(scope){
 const temporary=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'aglit-scheduler-owner-')));
 const root=path.join(temporary,scope?.productName??'Aglit Computer Use'),profile=path.join(root,scope?.profileName??'profile');
 fs.mkdirSync(profile,{recursive:true,mode:0o700});fs.chmodSync(root,0o700);
 const file=path.join(root,'installation.json'),selection={kind:'aglit-computer-use-installation-v1',root,profile,executable:process.execPath,
  ...(scope?{environment:scope.environment}:{})};
 const select=value=>fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});select(selection);
 return {temporary,root,profile,file,selection,select,close:()=>fs.rmSync(temporary,{recursive:true,force:true})};
}
test('real private native occurrence and selection change; Node/env claims cannot mint capability',async()=>{
 const f=fixture();try{
  const before=await owner.inspect(f.profile,process.execPath);assert.equal(before.pid,process.pid);assert(before.birth);
  globalThis.__aglitComputerUseSchedulerOwnerV1={profile:f.profile,pid:process.pid,role:'primary'};
  assert.equal(await owner.qualifies(f.profile),false);await assert.rejects(()=>owner.mount(f.profile,{isPackaged:true,hasSingleInstanceLock:()=>true}));
  delete globalThis.__aglitComputerUseSchedulerOwnerV1;
  f.select({...f.selection,version:'changed'});assert.notDeepEqual(await owner.inspect(f.profile,process.execPath),before);
  await assert.rejects(()=>owner.inspect(f.profile,process.execPath+'-foreign'));
  await assert.rejects(()=>owner.inspect(path.join(f.root,'foreign-profile'),process.execPath));
  fs.writeFileSync(path.join(f.root,'uninstalling.json'),'{}');await assert.rejects(()=>owner.inspect(f.profile,process.execPath));
 }finally{f.close();}
});
test('scoped scheduler matches the packaged staging profile and private receipt',async t=>{
 const scope=desktopEnvironment.descriptor('staging'),staging=fixture(scope),production=fixture();
 try{
  await assert.rejects(()=>owner.inspect(staging.profile,process.execPath),/Dedicated installed profile required/);
  t.mock.method(desktopEnvironment,'packagedDescriptor',()=>scope);
  assert.equal((await owner.inspect(staging.profile,process.execPath)).profile,staging.profile);
  await assert.rejects(()=>owner.inspect(production.profile,process.execPath),/Dedicated installed profile required/);
  staging.select({...staging.selection,environment:'dev'});
  await assert.rejects(()=>owner.inspect(staging.profile,process.execPath),/Current installed scheduler executable required/);
 }finally{staging.close();production.close();}
});
test('closed real child occurrence cannot qualify from retained PID',async()=>{
 const f=fixture(),child=spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:'ignore'});
 try{await once(child,'spawn');const before=await owner.inspect(f.profile,process.execPath,child.pid);assert.equal(before.pid,child.pid);child.kill();await once(child,'exit');await assert.rejects(()=>owner.inspect(f.profile,process.execPath,before.pid));}finally{if(child.exitCode===null&&child.signalCode===null)child.kill();f.close();}
});
async function store(file){
 const child=fork(path.join(__dirname,'durable-task-runtime-store.process-harness.cjs'),[file],{silent:true});let id=0;const pending=new Map();
 const ready=new Promise((resolve,reject)=>{child.on('message',m=>{if(m.ready)resolve();if(m.fatal)reject(Error(m.fatal));if(m.requestId){const p=pending.get(m.requestId);if(p){pending.delete(m.requestId);m.error?p.reject(Error(m.error)):p.resolve(m.result);}}});child.once('error',reject);});await ready;
 const send=(action,payload={})=>new Promise((resolve,reject)=>{const requestId=++id;pending.set(requestId,{resolve,reject});child.send({requestId,action,payload});});
 return {send,close:async()=>{const closed=once(child,'close');child.send({close:true});await closed;}};
}
function scheduler(context){
 const text=fs.readFileSync(path.join(__dirname,'task-execution-service.ts'),'utf8'),parsed=ts.createSourceFile('scheduler.ts',text,ts.ScriptTarget.Latest,true);
 const cls=parsed.statements.find(x=>ts.isClassDeclaration(x)&&x.name?.text==='TaskExecutionService');assert(cls);
 const methods=['claimDurableRun','tryOwnSchedulerLease'].map(name=>cls.members.find(x=>x.name?.getText(parsed)===name).getText(parsed));
 const js=ts.transpileModule('class Scheduler{'+methods.join('\n')+'}\nthis.Scheduler=Scheduler;',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 vm.runInNewContext(js,context);return context.Scheduler;
}
test('actual scheduler claim methods use real SQLite lease/resource/paused guards and revoke only own lease',async()=>{
 const f=fixture(),db=path.join(f.temporary,'task.sqlite'),a=await store(db),b=await store(db);let capability=true;
 const stamp=await owner.inspect(f.profile,process.execPath),qualifies=async profile=>{try{return profile===f.profile&&capability&&JSON.stringify(await owner.inspect(f.profile,process.execPath))===JSON.stringify(stamp);}catch{return false;}};
 const context={process:{env:{NODE_ENV:'production',AGLIT_RUNTIME_MODE:'bundled'},pid:process.pid},path,PathManager:{getUserDataPath:()=>f.profile},computerUseSchedulerOwner:{qualifies},DEFAULT_TASK_SCHEDULER_SKIP_LOG_INTERVAL_MS:60000,appendTaskSchedulerDebugLog(){}};
 const Scheduler=scheduler(context),current=new Scheduler();let revokeAfterAcquire=false;
 const runtime={acquireLease:async(key,id,ms)=>{const value=await a.send('lease.acquire',{resourceKey:key,ownerId:id,now:Date.now(),expiresAt:Date.now()+ms});if(revokeAfterAcquire)capability=false;return value!==null;},releaseLease:(key,id)=>a.send('lease.release',{resourceKey:key,ownerId:id}),claim:(runId,id,ms)=>a.send('run.claim-id',{runId,ownerId:id,now:Date.now(),expiresAt:Date.now()+ms})};
 Object.assign(current,{durableRuntime:runtime,leaseKey:'scheduler',leaseOwnerId:'primary',leaseStaleMs:60000,inactiveGenerationLogAt:0,resolveActiveRuntimeGenerationIdentity:async()=>null});
 const enqueue=async(id,resourceKey)=>a.send('run.enqueue',{id,taskId:'task-'+id,triggerKind:'manual',triggerKey:id,priority:2,resourceKey});
 try{
  await enqueue('first','exclusive');assert(await current.claimDurableRun('first','primary',60000));
  await enqueue('second','exclusive');assert.equal(await current.claimDurableRun('second','primary',60000),null);
  await enqueue('paused');await a.send('run.set-state',{runId:'paused',state:'paused'});assert.equal(await current.claimDurableRun('paused','primary',60000),null);
  const duplicate=new Scheduler();Object.assign(duplicate,{...current,leaseOwnerId:'duplicate-primary'});assert.equal(await duplicate.tryOwnSchedulerLease('Duplicate',{runRecovery:false}),false);
  context.process.env.AGLIT_DEPLOY_GENERATION_ID='old';current.resolveActiveRuntimeGenerationIdentity=async()=>({generationId:'selected',pid:process.pid});
  assert.equal(await current.tryOwnSchedulerLease('Old generation',{runRecovery:false}),false);
  context.process.env.AGLIT_DEPLOY_GENERATION_ID='selected';current.resolveActiveRuntimeGenerationIdentity=async()=>({generationId:'selected',pid:process.pid+100000});
  assert.equal(await current.tryOwnSchedulerLease('Foreign generation PID',{runRecovery:false}),false);
  delete context.process.env.AGLIT_DEPLOY_GENERATION_ID;context.process.env.AGLIT_RUNTIME_SUPERVISOR_PORT='9123';current.resolveActiveRuntimeGenerationIdentity=async()=>null;
  assert.equal(await current.tryOwnSchedulerLease('Supervisor present',{runRecovery:false}),false);delete context.process.env.AGLIT_RUNTIME_SUPERVISOR_PORT;
  context.PathManager.getUserDataPath=()=>path.join(f.root,'foreign-profile');assert.equal(await current.tryOwnSchedulerLease('Foreign profile',{runRecovery:false}),false);context.PathManager.getUserDataPath=()=>f.profile;
  capability=false;context.process.env.AGLIT_COMPUTER_USE_PRIMARY='1';assert.equal(await current.tryOwnSchedulerLease('Forged env role',{runRecovery:false}),false);delete context.process.env.AGLIT_COMPUTER_USE_PRIMARY;capability=true;
  assert.equal(await current.tryOwnSchedulerLease('Current primary',{runRecovery:false}),true);

  await runtime.releaseLease('scheduler','primary');await b.send('lease.acquire',{resourceKey:'scheduler',ownerId:'other',now:Date.now(),expiresAt:Date.now()+60000});
  capability=false;assert.equal(await current.tryOwnSchedulerLease('Denied',{runRecovery:false}),false);assert.equal(await a.send('lease.acquire',{resourceKey:'scheduler',ownerId:'third',now:Date.now(),expiresAt:Date.now()+60000}),null);
  assert.equal((await a.send('run.get',{runId:'first'})).owner_id,'primary');assert.equal((await a.send('run.get',{runId:'paused'})).state,'paused');
  await b.send('lease.release',{resourceKey:'scheduler',ownerId:'other'});capability=true;revokeAfterAcquire=true;
  assert.equal(await current.tryOwnSchedulerLease('Revoked',{runRecovery:false}),false);assert(await b.send('lease.acquire',{resourceKey:'scheduler',ownerId:'other',now:Date.now(),expiresAt:Date.now()+60000}));
 }finally{await a.close();await b.close();f.close();}
});

test('chat dispatch accepts the verified standalone owner despite a stale deployment', async () => {
 const source=fs.readFileSync(path.join(__dirname,'../chat/chat-orchestrator-service.ts'),'utf8');
 const parsed=ts.createSourceFile('chat.ts',source,ts.ScriptTarget.Latest,true);
 const declaration=parsed.statements.filter(ts.isVariableStatement)
   .flatMap(statement=>Array.from(statement.declarationList.declarations))
   .find(item=>item.name.getText(parsed)==='isCurrentManagedGenerationProcess');
 const code=ts.transpileModule(declaration.getText(parsed),{
   compilerOptions:{target:ts.ScriptTarget.ES2022},
 }).outputText;
 const context={
   process:{env:{}},PathManager:{getUserDataPath:()=>'/installed/profile'},
   require:()=>({qualifies:profile=>profile==='/installed/profile'}),
   getCurrentManagedGenerationAppPaths:async()=>new Set(['/retired.app']),
   getCurrentProcessAppPath:()=>'/installed.app',
   isProcessCurrentDeployGeneration:async()=>false,
 };
 vm.runInNewContext('this.canDispatch = '+code,context);
 assert.equal(await context.canDispatch(),true);
 context.require=()=>({qualifies:()=>false});
 assert.equal(await context.canDispatch(),false);
 context.require=()=>({qualifies:()=>true});
 context.process.env.AGLIT_SUPERVISED_GENERATION='1';
 assert.equal(await context.canDispatch(),false);
});
