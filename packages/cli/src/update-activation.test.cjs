'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Execute real activation code; unexpected native commands fail the test.
function fixture(active, pending=false, unavailable=false, restart=false) {
  const source=fs.readFileSync(path.join(__dirname,'updates.cjs'),'utf8');
  const start=source.indexOf('async function activatePreparedUpdate(');
  const end=source.indexOf('async function localBuildBundle(',start);
  assert.ok(start>=0 && end>start);
  const installed={executable:'/fixture/old',version:'5.0.1'}, runtime={executable:'/fixture/runtimes/new',version:'5.0.2'};
  const records=new Map(), actions=[];
  let oldStopped=false;
  let pointer={current:{directory:'/fixture/cli/current'},previous:null};
  const activate=vm.runInNewContext(source.slice(start,end)+'\nactivatePreparedUpdate',{
    path,Error,Number,Date,
    fs:{unlinkSync:file=>records.delete(path.basename(file)),existsSync:file=>records.has(path.basename(file))},
    live:()=>false,delay:async()=>{},activationHold:()=>({}),
    continuity:()=>true,acceptCandidate:async()=>{},collectSoftwareRetention:()=>({}),
    installation:{root:'/fixture',profile:'/fixture/profile',canonical(){},verifyRuntime(){},readInstallation:()=>installed,start:()=>({pid:456})},
    validatePointer(){},rememberStatus:value=>value,state:()=>pointer,
    savePointer:value=>{pointer=value;},writeStartup(){},
    runtimeStopped:value=>value===runtime || oldStopped,
    need:(value,message)=>{if(!value) throw Error(message);},
    writeJson:(file,value)=>records.set(path.basename(file),value),
    control:async(_config,action)=>{
      actions.push(action);
      if(action==='status' && !unavailable) return {pid:oldStopped?456:123,version:installed.version,enabled:false,activeProviderInvocations:active};
      if(action==='update-status') return {pid:123,restartOnUpdate:restart};
      if(action==='update-prepare') {
        oldStopped=restart;
        return {pid:123,supported:true,quitting:restart,activation:'next-launch'};
      }
      throw Error('Unexpected native action: '+action);
    },
  });
  return {records,actions,pointer:()=>pointer,run:()=>activate({
    prepared:{candidate:{directory:'/fixture/cli/candidate'},runtime,...(pending?{activation:'next-launch'}:{})},
    installed,cli:{version:'1.0.2'},cancelled(){},selected:'staging',policy:{revision:2,automatic:true},
  })};
}
for(const active of [0,1,12]) test('install preserves host with '+active+' active providers',async()=>{
  const f=fixture(active),result=await f.run();
  assert.equal(result.updated,true);
  assert.equal(result.runtimeUpdated,false);
  assert.equal(result.runtimeStaged,true);
  assert.equal(result.activation,'next-launch');
  assert.equal(result.runtimePid,123);
  assert.deepEqual(f.actions,['status','update-status']);
  assert.equal(f.records.get('pending-update.json').activation,'next-launch');
  assert.equal(f.pointer().current.directory,'/fixture/cli/candidate');
  for(const file of ['installation.json','update-transaction.json','update-activation.json']) assert.equal(f.records.has(file),false);
});
test('staged update recheck avoids updater restart loop',async()=>{
  const f=fixture(1,true);
  assert.equal((await f.run()).updated,false);
  assert.deepEqual(f.actions,['status','update-status']);
});
test('checkpoint-capable host restarts immediately with active providers',async()=>{
  const f=fixture(12,false,false,true);
  const result=await f.run();
  assert.equal(result.runtimeUpdated,true);
  assert.equal(result.runtimePid,456);
  assert.deepEqual(f.actions,['status','update-status','update-prepare','status']);
  assert.equal(f.records.get('installation.json').version,'5.0.2');
  assert.equal(f.records.has('update-transaction.json'),false);
});
test('unavailable running host is never replaced or signalled',async()=>{
  const f=fixture(1,false,true);
  await assert.rejects(f.run(),/Desktop is running but unavailable/);
  assert.deepEqual(f.actions,['status']);
  assert.equal(f.records.size,0);
});
for (const mode of ['stopped','running','policy-changed']) test('next launch recovery: '+mode,async()=>{
  const source=fs.readFileSync(path.join(__dirname,'updates.cjs'),'utf8');
  const start=source.indexOf('async function recoverActivation('),end=source.indexOf('function collectSoftwareRetention(',start);
  const installed={sha256:'original'},pending={kind:'aglit-cli-pending-update-v1',activation:'next-launch',previousArchive:'original',cliVersion:'1.0.2',policy:{channel:'staging',revision:2}};
  let activated=0,locked=0,released=0;
  const recover=vm.runInNewContext(source.slice(start,end)+'\nrecoverActivation',{
    path,fs:{existsSync:file=>file.endsWith('pending-update.json')},
    installation:{root:'/fixture',readInstallation:()=>installed},
    privateJson:()=>pending,runtimeStopped:()=>mode!=='running',
    lock:()=>{locked++;return ()=>released++;},
    settings:()=>({channel:mode==='policy-changed'?'latest':'staging',revision:2,automatic:true}),
    activatePreparedUpdate:async args=>{activated++;assert.equal(args.installed,installed);return {updated:true};},
  });
  await recover();
  assert.equal(activated,mode==='stopped'?1:0);
  assert.equal(locked,mode==='running'?0:1);
  assert.equal(released,locked);
});
