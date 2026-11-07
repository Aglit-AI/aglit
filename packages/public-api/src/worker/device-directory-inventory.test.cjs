'use strict';
const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),ts=require('typescript');
const {DatabaseSync}=require('node:sqlite');
const cache=new Map();
function load(file){
 file=path.resolve(__dirname,file);if(cache.has(file))return cache.get(file).exports;
 const mod=new Module(file,module);mod.filename=file;mod.paths=module.paths;cache.set(file,mod);
 mod.require=name=>{
  if(name==='@aglit-ai/types/device-registration')return load('../../../types/src/device-registration.ts');
  if(name.startsWith('.')){
   const target=path.resolve(path.dirname(file),name)+'.ts';
   if(fs.existsSync(target))return load(target);
  }
  return require(name);
 };
 mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
 return mod.exports;
}
const {isDeviceDirectoryInventory,remoteDeviceRegistrationSignature}=load('../../../types/src/device-registration.ts');
const {isDeviceHeartbeat,mergeDeviceTelemetry}=load('./device-telemetry.ts');
const {handleDeviceTelemetryState}=load('./device-telemetry-state.ts');
const labels=[{deviceId:'simulator-a',displayName:'iPhone simulator',platform:'ios'},{deviceId:'printer-a',displayName:'Bambu',platform:'other'}];
test('directory labels reject routing, owner and credential fields',()=>{
 assert.equal(isDeviceDirectoryInventory(labels),true);
 for(const extra of [{connection:{transport:'app'}},{ownerUserId:'foreign'},{token:'private'},{capabilities:['pointer_input']}]){
  assert.equal(isDeviceDirectoryInventory([{...labels[0],...extra}]),false);
 }
 assert.equal(isDeviceDirectoryInventory([labels[0],labels[0]]),false);
 assert.equal(isDeviceDirectoryInventory([{...labels[0],displayName:'bad'+String.fromCharCode(10)+'name'}]),false);
});
test('old heartbeat clients remain valid and cannot claim a different identity',()=>{
 assert.equal(isDeviceHeartbeat({platform:'mac',specs:{}}),true);
 assert.equal(isDeviceHeartbeat({platform:'mac',specs:{},attachedDevices:labels}),true);
 assert.equal(isDeviceHeartbeat({platform:'mac',specs:{},deviceId:'foreign'}),false);
});
test('registration changes when attachments change but ignores changing battery values',()=>{
 const original={deviceId:'host',deviceName:'Mac',specs:{battery:{percentage:50}}};
 assert.notEqual(remoteDeviceRegistrationSignature(original),remoteDeviceRegistrationSignature({...original,attachedDevices:labels}));
 assert.equal(remoteDeviceRegistrationSignature(original),remoteDeviceRegistrationSignature({...original,specs:{battery:{percentage:30}}}));
});
function fixture(){
 const db=new DatabaseSync(':memory:');const kv=new Map();const storage={sql:{exec(sql,...args){
  const statement=db.prepare(sql);
  const rows=statement.columns().length?statement.all(...args):(statement.run(...args),[]);
  return {toArray:()=>rows};
 }},setAlarm:async()=>{}};
 const env={SCOPED_REMOTE_DEVICES:{get:async key=>kv.get(key)??null,put:async(key,value)=>kv.set(key,value)}};
 const request=async(value,read=false)=>handleDeviceTelemetryState({storage},env,new Request('https://private/telemetry/'+(read?'read':'sample'),{method:read?'POST':'PUT',body:JSON.stringify(value)}));
 const read=async()=>{const response=await request({deviceIds:['host']},true);assert.equal(response.status,200);return (await response.json()).samples[0]};
 const sample=(time,extra={})=>({deviceId:'host',platform:'mac',specs:{},lastSeen:new Date(Date.now()+time).toISOString(),...extra});
 return {db,kv,storage,env,request,read,sample};
}
test('saved names survive storage readback, legacy heartbeats and an explicit detach',async()=>{
 const f=fixture();try{
  assert.equal((await f.request(f.sample(0,{attachedDevices:labels}))).status,204);
  assert.deepEqual((await f.read()).attachedDevices,labels);
  assert.equal((await f.request(f.sample(1000))).status,204);
  assert.deepEqual((await f.read()).attachedDevices,labels);
  assert.equal((await f.request(f.sample(2000,{attachedDevices:[]}))).status,204);
  assert.deepEqual((await f.read()).attachedDevices,[]);
 }finally{f.db.close();}
});
test('an older signed sample cannot replace a newer saved inventory',async()=>{
 const f=fixture();try{
  await f.request(f.sample(2000,{attachedDevices:labels}));
  await f.request(f.sample(0,{attachedDevices:[]}));
  assert.deepEqual((await f.read()).attachedDevices,labels);
 }finally{f.db.close();}
});
test('the account directory projection retains offline labels without granting new scope',()=>{
 const device={deviceId:'host',deviceName:'Mac',enabled:true,lastSeen:'2026-11-01T00:00:00Z'};
 const merged=mergeDeviceTelemetry(device,[{platform:'mac',specs:{},attachedDevices:labels,lastSeen:'2026-11-02T00:00:00Z'}]);
 assert.deepEqual(merged.attachedDevices,labels);assert.equal(merged.deviceId,'host');assert.equal(merged.enabled,true);
 const legacy=mergeDeviceTelemetry(merged,[{platform:'mac',specs:{},lastSeen:'2026-11-03T00:00:00Z'}]);
 assert.deepEqual(legacy.attachedDevices,labels);
});
