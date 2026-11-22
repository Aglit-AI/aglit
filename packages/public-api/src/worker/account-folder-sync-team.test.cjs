'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),esbuild=require('esbuild');
function load(file,dependencies,globals={}){
 const module={exports:{}},code=esbuild.transformSync(fs.readFileSync(file,'utf8'),{loader:'ts',format:'cjs'}).code;
 vm.runInNewContext(code,{module,exports:module.exports,require:name=>dependencies[name]??{},Symbol,Request,TextDecoder,Uint8Array,Buffer,URL,setInterval,clearInterval,AbortSignal,process:{env:{}},...globals},{filename:file});
 return module.exports;
}
const owner='original-owner',device='source-device',employee='33333333-3333-4333-8333-333333333333',fingerprint='a'.repeat(64),groupId='77777777-7777-4777-8777-777777777777';
const teams=[{teamId:'team-a',ownerUserId:owner,deviceIds:[device,'foreign-owner-device'],workspaceId:'different-private-workspace'}, {teamId:'team-b',ownerUserId:'another-owner',deviceIds:['foreign-team-device']}];
const identities={[device]:{ownerUserId:owner,deviceId:device,publicKey:'public',publicKeyFingerprint:fingerprint},'foreign-owner-device':{ownerUserId:'another-owner',deviceId:'foreign-owner-device',publicKey:'foreign',publicKeyFingerprint:'b'.repeat(64)}};
const registry=load(path.join(__dirname,'account-folder-sync-registry.ts'),{'./computer-identity':{enrolledComputerIdentity:async(_env,id)=>identities[id]},'./team-access-catalog':{accountTeams:async()=>teams}});
const source=()=>({device_id:device,employee_id:employee,folder_id:'original-folder',identity_fingerprint:fingerprint});
const input=()=>({name:'Original project',employee_id:employee,enabled:false,deleted:false,source:source(),excludes:[],team_id:'team-a'});
test('Folder Sync relay denies a moved device in both directions before private transport',async()=>{
 const peer='peer-device', sameTeam={teamId:'team-a',ownerUserId:owner,deviceIds:[device,peer]};
 const assignments=new Map([[device,sameTeam],[peer,sameTeam]]);
 const catalog={'./team-access-catalog':{teamsForDevice:async(_env,id)=>[assignments.get(id)].filter(Boolean)}};
 const access=load(path.join(__dirname,'remote-access/team-device-access.ts'),{'../team-access-catalog':catalog['./team-access-catalog']});
 let forwarded=0,groupTeam='team-a';
 const {proxyAccountFolderExchange}=load(path.join(__dirname,'remote-access/account-folder-sync-proxy.ts'),{
  'node:crypto':require('node:crypto'),
  '@aglit-ai/crypto/managed-device-request':{parseManagedDeviceEnvelope:value=>value},
  '../third-party-api/device-signature-auth':{verifyThirdPartyDeviceRequest:async({request})=>({ok:true,deviceId:request.headers.get('x-fixture-source')})},
  '../computer-identity':{enrolledComputerIdentity:async(_env,id)=>({deviceId:id,ownerUserId:owner})},
  '../account-folder-sync-registry':{...registry,accountFolderDeviceIds:async()=>[device,peer]},
  './team-device-access':access,
  './private-device-transport':{permitsPrivateSshTransport:()=>true,fetchDeviceRequest:async()=>{forwarded++;return {status:204};}},
 },{console:{warn(){}}});
 const request=(sourceDeviceId,targetDeviceId)=>{
  const route='/remote-access/api/folder-sync/groups/'+groupId+'/exchange';
  const raw=new Request('https://fixture.invalid'+route,{method:'POST',headers:{'x-fixture-source':sourceDeviceId},
   body:JSON.stringify({path:route,method:'POST',employeeId:'folder-sync:'+groupId,sourceDeviceId,targetDeviceId})});
  return proxyAccountFolderExchange({req:{url:raw.url,method:raw.method,raw},json:(_data,status)=>({status}),
   env:{USER_TUNNELS:{get:async key=>key===owner?{devices:[{deviceId:device},{deviceId:peer}]}:
    {id:groupId,enabled:true,team_id:groupTeam,source:{device_id:device}}}}});
 };
 assert.equal((await request(device,peer)).status,204);
 assert.equal((await request(peer,device)).status,204);
 assignments.set(device,{...sameTeam,deviceIds:[device]});
 assignments.set(peer,{...sameTeam,teamId:'demo',deviceIds:[peer]});
 for(const scope of ['team-a',undefined]){
  groupTeam=scope;
  assert.equal((await request(device,peer)).status,403);
  assert.equal((await request(peer,device)).status,403);
 }
 const demo={...sameTeam,teamId:'demo'};
 assignments.set(device,demo);assignments.set(peer,demo);
 groupTeam='team-a';
 assert.equal((await request(device,peer)).status,403);
 groupTeam='demo';
 assert.equal((await request(device,peer)).status,204);
 assert.equal(forwarded,3);
});
function context(body,previous){
 let writes=0,stored=previous;
 return {get writes(){return writes;},get stored(){return stored;},req:{param:()=>groupId,query:()=>({}),raw:new Request('https://fixture.invalid',{method:'PUT',body:JSON.stringify(body)})},
  env:{USER_TUNNELS:{get:async()=>stored,put:async(_key,value)=>{writes++;stored=JSON.parse(value);},list:async()=>({keys:[],list_complete:true})}},json:(data,status=200)=>({data,status})};
}
test('team ownership is top-level project metadata; workspace is forbidden in source identity',()=>{
 assert(registry.validAccountFolderGroup(input()));
 assert.equal(registry.validAccountFolderGroup({...input(),source:{...source(),workspace_id:'team-a'}}),false);
 assert.equal(registry.validAccountFolderGroup({...input(),source:{...source(),team_id:'team-a'}}),false);
});
test('membership in someone else team never enrolls its devices',async()=>{
 const ids=await registry.accountFolderDeviceIds({},owner,'owner@example.invalid',[]);
 assert(ids.includes(device));assert(!ids.includes('foreign-team-device'));
});
test('owned team metadata includes only original same-account enrolled device identities',async()=>{
 const c=context(input());const result=await registry.listAccountFolders(c,owner,[device,'foreign-owner-device'],'owner@example.invalid');
 assert.equal(result.status,200);assert.equal(result.data.teams.length,1);
 assert.equal(result.data.teams[0].team_id,'team-a');assert.deepEqual(Array.from(result.data.teams[0].device_ids),[device]);
});
test('unowned team and source outside selected owned team are rejected before KV writes',async()=>{
 for(const team_id of ['team-b','missing-team']){
  const c=context({...input(),team_id});const result=await registry.saveAccountFolder(c,owner,[device],'owner@example.invalid');
  assert.equal(result.status,403);assert.equal(c.writes,0);
 }
});
test('a different account owner device cannot become the original source',async()=>{
 const c=context({...input(),source:{...source(),device_id:'foreign-owner-device',identity_fingerprint:'b'.repeat(64)}});
 const result=await registry.saveAccountFolder(c,owner,[device,'foreign-owner-device'],'owner@example.invalid');
 assert.equal(result.status,403);assert.equal(c.writes,0);
});
test('existing project team cannot be reassigned by dropping top-level metadata',async()=>{
 const c=context({...input(),team_id:undefined},{...input(),id:groupId});
 const result=await registry.saveAccountFolder(c,owner,[device],'owner@example.invalid');
 assert.equal(result.status,409);assert.equal(c.writes,0);
});
test('original authorized owned-team source saves with no workspace wire field',async()=>{
 const c=context(input());const result=await registry.saveAccountFolder(c,owner,[device],'owner@example.invalid');
 assert.equal(result.status,200);assert.equal(c.writes,1);assert.equal(c.stored.team_id,'team-a');
 assert.equal(Object.hasOwn(c.stored.source,'workspace_id'),false);assert.equal(c.stored.source.employee_id,employee);
});
test('synchronization admits only original installed employee UUID and canonical device/account',async()=>{
 let installed={employeeId:employee,deviceId:device,deviceIdentityFingerprint:fingerprint},admitted=0;
 const service=load(path.resolve(__dirname,'../../../desktop-app/api/src/services/devices/folder-sync-service.ts'),{
  tsyringe:{container:{resolve:()=>({admitLocalExecution:async()=>{admitted++;},getInstalledEmployeeScope:async()=>installed})}},
  '@aglit-ai/runtime-api/node/conversations/session-config-utils':{getLocalSessionDeviceId:()=>device},
  '../provider/user-model-connections':{currentModelOwner:async()=>({ownerId:owner})},
  '../agent/employee-management-service':{EmployeeManagementService:class{}},
 });
 const instance=Object.create(service.FolderSyncService.prototype);instance.storage={userDataPath:'fixture-original'};
 const scope={ownerId:owner,deviceId:device,employeeId:employee};
 await instance.authorize(scope);assert.equal(admitted,1);
 installed=null;await assert.rejects(instance.authorize(scope),/installed employee/);
 installed={employeeId:'44444444-4444-4444-8444-444444444444'};await assert.rejects(instance.authorize(scope),/installed employee/);
 await assert.rejects(instance.authorize({...scope,deviceId:'other-device'}),/original device/);
 await assert.rejects(instance.authorize({...scope,ownerId:'other-owner'}),/owner/);
});

test('migration startup pause creates no engine/account and rejects registry entry',()=>{
 let allocations=0;
 const file=path.resolve(__dirname,'../../../desktop-app/api/src/services/devices/folder-sync-service.ts');
 const service=load(file,{'./project-share-registry.cjs':{ProjectShareRegistry:class{constructor(){allocations++;}}},'./account-folder-sync':{AccountFolderSync:class{constructor(){allocations++;}}}},{process:{env:{AGLIT_FOLDER_SYNC_PAUSED:'1'}}});
 assert.throws(()=>new service.FolderSyncService({userDataPath:'original-profile'}),/paused for migration/);
 assert.throws(()=>service.folderSync({userDataPath:'original-profile'}),/paused for migration/);
 assert.equal(allocations,0);
});

test('replica management uses its own installed UUID and never enrolls an off-team computer',async()=>{
 const Account=load(path.resolve(__dirname,'../../../desktop-app/api/src/services/devices/account-folder-sync.ts'),{}).AccountFolderSync;
 const local={ownerId:owner,deviceId:'replica-device',employeeId:'55555555-5555-4555-8555-555555555555'};
 const group={...input(),id:groupId,enabled:true};
 for(const enrolled of [true,false]){
  const calls=[],engine={records:async()=>[],configure:async(scope,folders)=>calls.push({scope,folders})};
  const instance=new Account({},engine,async()=>local);
  instance.snapshot=async()=>({groups:[group],devices:[{device_id:device,identity_fingerprint:fingerprint}],teams:[{team_id:'team-a',device_ids:enrolled?[device,local.deviceId]:[device]}]});
  await instance.reconcile();
  assert.equal(calls.length,enrolled?1:0);
  if(enrolled){assert.equal(calls[0].scope.employeeId,local.employeeId);assert.equal(calls[0].folders[0].team_id,'team-a');assert.equal(calls[0].folders[0].source.employee_id,employee);}
 }
});
test('lost team enrollment disables retained configuration and rejects exchange without deleting it',async()=>{
 const Account=load(path.resolve(__dirname,'../../../desktop-app/api/src/services/devices/account-folder-sync.ts'),{}).AccountFolderSync;
 const local={ownerId:owner,deviceId:'replica-device',employeeId:'55555555-5555-4555-8555-555555555555'};
 const retained={employeeId:local.employeeId,scope:local,folder:{id:'retained-local',account_group_id:groupId,team_id:'team-a',name:'Original project',role:'follow',enabled:true,source:source(),excludes:[]}};
 const calls=[],engine={records:async()=>[retained],configure:async(scope,folders)=>calls.push({scope,folders})},instance=new Account({},engine,async()=>local);
 instance.snapshot=async()=>({groups:[{...input(),id:groupId,enabled:true}],devices:[{device_id:device,identity_fingerprint:fingerprint}],teams:[{team_id:'team-a',device_ids:[device]}]});
 await instance.reconcile();assert.equal(calls.length,1);assert.equal(calls[0].folders[0].enabled,false);assert.equal(calls[0].folders[0].id,retained.folder.id);assert.equal(calls[0].folders[0].source.identity_fingerprint,fingerprint);
 await assert.rejects(instance.admission(groupId),/not enrolled/);assert.equal(retained.folder.enabled,true);
});
