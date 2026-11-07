'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),Module=require('node:module'),ts=require('typescript');
const app={employeeId:'retired',primaryLaptopDeviceId:'host',connection:{
 transport:'app',hostDeviceId:'host',appId:'com.bambulab.bambu-studio',windowId:'5520',
},device:{deviceId:'printer',displayName:'Bambu printer',kind:'printer',platform:'other',capabilities:['screen_view']}};
let stored,writes,assignments;
const current={employeeId:'current',primaryLaptopDeviceId:'host',additionalDeviceIds:[]};
const scope={...current,workspaceId:'private-owner',assertCurrent:async()=>{}};
const storage={get:async()=>stored,put:async(_ns,_key,value)=>{writes++;stored=value}};
const sourcePath=require.resolve('./agent-device-settings.ts');
const loaded=new Module(sourcePath,module);loaded.filename=sourcePath;loaded.paths=module.paths;
loaded.require=name=>{
 if(name==='@aglit-ai/types/device-registration')return {projectRegisteredDevice:value=>({...value})};
 if(name==='../core/managed-runtime-data')return {managedRuntimeCatalog:{}};
 if(name==='./device-attachment-ownership')return {canReplaceDeviceAttachment:(previous,original,roster)=>
  previous.primaryLaptopDeviceId===original.primaryLaptopDeviceId &&
  (previous.employeeId===original.employeeId || !roster.some(item=>item.employeeId===previous.employeeId))};
 if(name==='./app-device-surfaces')return {prepareAppDevice:()=>{throw Error('Must not launch or replace a window')}};
 if(name==='./agent-phone-discovery')return {discoverAgentPhones:async()=>({phones:[],connections:[]})};
 if(name==='./registered-device-service')return {resolveEmployeeDeviceInventory:()=>({assignment:current,devices:
  stored.phones.filter(item=>item.employeeId==='current').map(item=>item.device)})};
 return require(name);
};
loaded._compile(ts.transpileModule(fs.readFileSync(sourcePath,'utf8'),{compilerOptions:{
 module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,
}}).outputText,sourcePath);
const {attachAgentDevice,getAgentDeviceSettings}=loaded.exports;
function reset(value=app){stored={version:1,phones:[structuredClone(value)]};writes=0;assignments=[current]}
const attach=()=>attachAgentDevice(storage,scope,async()=>assignments,{device_id:'printer'},{});
test('explicitly restores a saved offline app surface without launching or changing its native route',async()=>{
 reset();const result=await attach();
 assert.equal(writes,1);assert.equal(stored.phones[0].employeeId,'current');
 assert.deepEqual(stored.phones[0].connection,app.connection);
 assert.equal(result.devices[0].displayName,'Bambu printer');
});
test('a current employee keeps its app device assignment',async()=>{
 reset();assignments=[current,{employeeId:'retired',primaryLaptopDeviceId:'host',additionalDeviceIds:['printer']}];
 await assert.rejects(attach,/assigned to another employee/);assert.equal(writes,0);
});
test('another original host cannot be restored through this profile',async()=>{
 reset({...app,connection:{...app.connection,hostDeviceId:'other-host'}});
 await assert.rejects(attach,/Reconnect/);assert.equal(writes,0);
});
test('malformed native window and app identities remain unavailable',async()=>{
 for(const connection of [{...app.connection,windowId:'not-a-window'},
  {...app.connection,appId:'bad'+String.fromCharCode(10)+'app'}]){
  reset({...app,connection});await assert.rejects(attach,/Reconnect/);assert.equal(writes,0);
 }
});

test('discovery offers an eligible retained app without assigning or opening it',async()=>{
 reset();
 const result=await getAgentDeviceSettings(storage,scope,assignments,{});
 assert.deepEqual(result.available,[{...app.device,availability:'offline'}]);
 assert.equal(writes,0);assert.equal(stored.phones[0].employeeId,'retired');
});
test('discovery hides an app retained by a current owner, another host or malformed route',async()=>{
 for(const value of [
  app,
  {...app,connection:{...app.connection,hostDeviceId:'other-host'}},
  {...app,connection:{...app.connection,windowId:'bad'}},
 ]){
  reset(value);
  if(value===app)assignments=[current,{employeeId:'retired',primaryLaptopDeviceId:'host',additionalDeviceIds:['printer']}];
  const result=await getAgentDeviceSettings(storage,scope,assignments,{});
  assert.deepEqual(result.available,[]);assert.equal(writes,0);
 }
});
