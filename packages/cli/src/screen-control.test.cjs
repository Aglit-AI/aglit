'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {descriptor}=require('./screen-control-identity.cjs');
const {inspectScreenControl,screenControlCommand}=require('./screen-control.cjs');
function state(overrides={}) {
 const identity=descriptor('staging');
 return {running:true,pid:101,deviceId:'original-device',email:'owner@example.test',permissions:{supported:true,screenRecording:'granted',accessibility:'granted',permissionOwner:{...identity,bundlePath:'/Applications/'+identity.productName+'.app',servicePid:202}},...overrides};
}
test('standalone CLI identity is an exact copy of canonical descriptor',()=>{
 assert.deepEqual(fs.readFileSync(path.resolve(__dirname,'../../desktop-app/shared/screen-control-identity.cjs')),fs.readFileSync(path.join(__dirname,'screen-control-identity.cjs')));
 assert.equal(descriptor('production').productName,'Aglit Screen Control');
 assert.throws(()=>inspectScreenControl(state(),undefined,'darwin'));
});
test('only the expected native owner with both actual grants is ready',()=>{
 assert.equal(inspectScreenControl(state(),'staging','darwin').ready,true);
 for(const owner of [undefined,{...state().permissions.permissionOwner,appId:'com.ifuryst.opencomputeruse'},{...state().permissions.permissionOwner,...descriptor('dev')},{...state().permissions.permissionOwner,bundlePath:'relative.app'},{...state().permissions.permissionOwner,servicePid:0}]) {
  const result=inspectScreenControl(state({permissions:{...state().permissions,permissionOwner:owner}}),'staging','darwin');
  assert.equal(result.ready,false); assert.equal(result.requiresUpdate,true);
 }
 for(const permission of ['screenRecording','accessibility'])assert.equal(inspectScreenControl(state({permissions:{...state().permissions,[permission]:'unknown'}}),'staging','darwin').ready,false);
});
test('status never requests permissions or starts a runtime',async()=>{
 const calls=[];const result=await screenControlCommand(async action=>{calls.push(action);return state();},'status',{environment:'staging',platform:'darwin'});
 assert.equal(result.ready,true);assert.deepEqual(calls,['status']);
 await assert.rejects(screenControlCommand(async()=>({running:false}),'setup',{environment:'staging',platform:'darwin'}),/not running/);
});
test('legacy grants and unsupported platforms cannot request a misleading guide',async()=>{
 for(const [platform,value] of [['darwin',state({permissions:{supported:true,screenRecording:'granted',accessibility:'granted'}})],['win32',state()]]) {
  const calls=[];const result=await screenControlCommand(async action=>{calls.push(action);return value;},'setup',{environment:'staging',platform});
  assert.equal(result.ready,false);assert.deepEqual(calls,['status']);
 }
});
test('setup uses the existing guide then rechecks actual owner grants',async()=>{
 const calls=[];let reads=0;const result=await screenControlCommand(async action=>{calls.push(action);return action==='status'?(++reads===1?state({permissions:{...state().permissions,accessibility:'denied'}}):state()):{success:true};},'setup',{environment:'staging',platform:'darwin'});
 assert.equal(result.ready,true);assert.deepEqual(calls,['status','permissions','status']);
});
test('guide success cannot substitute for missing grants',async()=>{
 const value=state({permissions:{...state().permissions,screenRecording:'denied'}});
 const result=await screenControlCommand(async action=>action==='status'?value:{success:true},'setup',{environment:'staging',platform:'darwin'});
 assert.equal(result.ready,false);
});
test('setup rejects runtime, device or account changes across the guide',async()=>{
 for(const changes of [{pid:303},{deviceId:'different-device'},{email:'different@example.test'}]){
  let reads=0;
  await assert.rejects(screenControlCommand(async action=>action==='status'?(++reads===1?state({permissions:{...state().permissions,accessibility:'denied'}}):state(changes)):{success:true},'setup',{environment:'staging',platform:'darwin'}),/changed during permission setup/);
 }
});
test('invalid action fails before any runtime request',async()=>{
 let called=false;await assert.rejects(screenControlCommand(async()=>{called=true;},'grant',{environment:'staging'}),/status\|setup/);assert.equal(called,false);
});

function entryFixture(action, development=false) {
 const vm=require('node:vm'),calls=[],results=[];
 const installation={root:'/original/root',profile:'/original/profile',environment:{name:'staging'},development,readInstallation:()=>({})};
 const processFixture={argv:['node','aglit','screen-control',action,'--json'],stdin:{isTTY:false},stderr:{isTTY:false,write(){}},stdout:{write(){}},env:{},platform:'darwin'};
 const imports={
  '../src/installation.cjs':installation,
  '../src/updates.cjs':{delegate:()=>null},
  '../src/ui.cjs':{createUi:async()=>({result:value=>results.push(value),finish(){}})},
  '../src/control.cjs':{control:async(file,operation)=>{assert.equal(file,'/original/profile/ipc/sdk-ipc.json');calls.push(operation);return state();}},
  '../src/screen-control.cjs':{screenControlCommand:(control,operation,options)=>screenControlCommand(control,operation,{...options,platform:'darwin'})},
 };
 const moduleFixture={exports:{}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../bin/aglit.cjs'),'utf8')+'\nmodule.exports.main=main;',{
  URL,module:moduleFixture,exports:moduleFixture.exports,__filename:path.join(__dirname,'../bin/aglit.cjs'),setTimeout,process:processFixture,
  require(id){if(id in imports)return imports[id];if(id==='node:fs')return{existsSync:()=>true};if(id.startsWith('node:'))return require(id);return require(path.resolve(__dirname,'../bin',id));},
 });
 return {run:()=>moduleFixture.exports.main(),calls,results,process:processFixture};
}
test('actual CLI entry routes status without updater, start or window operations',async()=>{
 const fixture=entryFixture('status');await fixture.run();assert.deepEqual(fixture.calls,['status']);assert.equal(fixture.results[0].ready,true);
});
test('actual CLI entry rejects unknown actions before contacting the runtime',async()=>{
 const fixture=entryFixture('grant');await assert.rejects(fixture.run(),/status\|setup/);assert.deepEqual(fixture.calls,[]);
});
test('original source Dev CLI selects Dev and rejects another environment owner',async()=>{
 const fixture=entryFixture('status',true);await fixture.run();assert.deepEqual(fixture.calls,['status']);assert.equal(fixture.results[0].environment,'dev');assert.equal(fixture.results[0].ready,false);assert.equal(fixture.process.exitCode,1);
});











