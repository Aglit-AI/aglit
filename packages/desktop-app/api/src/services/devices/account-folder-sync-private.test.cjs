const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{transformSync}=require('esbuild');
function fixture(){
 const calls=[],module={exports:{}},fingerprint='a'.repeat(64);
 const deps={
  '../remote/private-account-device-channel':{privateAccountDeviceChannel:(storage,endpoint,routeParameters)=>({endpoint,routeParameters})},
  '../provider/remote-model-connection-client':{requestPrivateDevice:async(...args)=>{calls.push(args);return Response.json(args[1]==='listAgents'?{installedEmployeeId:'current-peer-employee',agents:[{id:'current-peer-employee'}]}:{data:'',complete:true,idle:true})}},
  './folder-sync-management.cjs':{},
  '../provider/user-model-connections':{},
 };
 vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname,'account-folder-sync.ts'),'utf8'),{loader:'ts',format:'cjs'}).code,
  {module,exports:module.exports,Buffer,AbortSignal,require:id=>deps[id]??{}});
 const service=new module.exports.AccountFolderSync({userDataPath:'fixture'},{},async()=>{});
 const record={scope:{ownerId:'owner',deviceId:'local',employeeId:'local-employee'},folder:{account_group_id:'group',source:{device_id:'peer',identity_fingerprint:fingerprint,employee_id:'peer-employee',folder_id:'peer-folder'}}};
 service.admission=async()=>({registry:{groups:[],teams:[],devices:[{device_id:'peer',identity_fingerprint:fingerprint,public_key:'fixture-key'}]}});
 return {service,record,calls};
}
test('account folder bytes use the enrolled private tunnel and explicit peer employee',async()=>{
 const f=fixture(),input={folder_id:'peer-folder',session_id:'fixture',data:'',complete:true};
 const authentication={challenge_id:'pending',code:'fixture-code'};
 const result=await f.service.request(f.record,input,authentication);
 assert.equal(result.idle,true);assert.equal(f.calls.length,2);
 assert.equal(f.calls[0][1],'listAgents');
 const [channel,operation,body,signal,auth]=f.calls[1];
 assert.equal(operation,'exchangeFolderSync');assert.equal(channel.endpoint.device_id,'peer');
 assert.equal(channel.routeParameters.employeeId,'current-peer-employee');assert.equal(body.folder_id,input.folder_id);assert.equal(body.account_group_id,'group');
 assert.equal(auth,authentication);assert.equal(signal.aborted,false);
});

test('retired device memberships cannot block an enrolled account replica or silently replace its source',async()=>{
 const f=fixture(),primary=f.record.folder.source;
 const peers=[primary,{...primary,employee_id:'obsolete-employee',folder_id:'obsolete-folder'},
  {device_id:'retired',identity_fingerprint:'b'.repeat(64),employee_id:'retired',folder_id:'retired'}];
 const selected=await f.service.peers(f.record,peers);
 assert.equal(selected.length,1);assert.equal(selected[0],primary);
 f.record.folder.source={...primary,identity_fingerprint:'c'.repeat(64)};
 await assert.rejects(f.service.peers(f.record,peers),/Configured source identity is no longer enrolled/);
});
test('account admission and the exact enrolled peer pin are required before transfer',async()=>{
 const f=fixture();f.record.folder.source.identity_fingerprint='b'.repeat(64);
 await assert.rejects(f.service.request(f.record,{}),/peer is unavailable/);assert.equal(f.calls.length,0);
 f.service.admission=async()=>{throw Error('Group access denied')};
 await assert.rejects(f.service.request(f.record,{}),/Group access denied/);assert.equal(f.calls.length,0);
});
