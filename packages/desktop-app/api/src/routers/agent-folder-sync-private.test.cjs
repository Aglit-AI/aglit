const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module');
const {transformSync}=require('esbuild');
function fixture(){
 const module={exports:{}},calls=[],group='11111111-1111-4111-8111-111111111111';
 let authorized=true,member=true;
 const scope={ownerId:'owner',deviceId:'local',employeeId:'installed-peer'};
 const record={scope,folder:{id:'current-replica',account_group_id:group}};
 const service={list:async()=>({folders:[]}),scope:async employee=>{assert.equal(employee,'installed-peer');return scope},
  authorize:async value=>{assert.equal(value,scope)},
  account:{admission:async id=>{assert.equal(id,group);if(!member)throw Error('Group denied');return{record}}},
  engine:{exchange:async(s,body)=>{calls.push(body);return{complete:true}}}};
 const localRequire=createRequire(__filename);
 const imports={
  '../middleware/remote-channel-principal':{getAuthenticatedRemoteChannel:()=>null},
  '../services/provider/installed-desktop-owner':{},'tsyringe':{},'../services/system-settings-service':{},
  '../services/provider/computer-use-history-owner':{},express:{},
  '@aglit-ai/runtime-api/node/conversations/session-config-utils':{getLocalSessionDeviceId:()=> 'local'},
  '../middleware/customer-guest-console-authorization':{customerGuestConsoleReceipt:()=>null},
  '../services/devices/folder-sync-service':{folderSync:()=>service},
 };
 const code=transformSync(fs.readFileSync(path.join(__dirname,'agent-folder-sync-handlers.ts'),'utf8'),{loader:'ts',format:'cjs'}).code;
 vm.runInNewContext(code,{module,exports:module.exports,process:{env:{}},console:{warn(){}},require:id=>id in imports?imports[id]:localRequire(id)});
 const handlers=module.exports.createAgentFolderSyncHandlers({},()=>authorized?async()=>{}:null);
 const request=()=>({params:{employeeId:'installed-peer'},query:{},body:{account_group_id:group,folder_id:'obsolete-replica',
  session_id:'22222222-2222-4222-8222-222222222222',offset:0,data:'',complete:true}});
 const response=()=>({code:200,status(code){this.code=code;return this},setHeader(){},json(value){this.value=value;return this}});
 return{handlers,request,response,calls,deny(){member=false},unauthenticate(){authorized=false}};
}
test('private group exchange resolves only the admitted local replica, not historical routing IDs',async()=>{
 const f=fixture(),res=f.response();await f.handlers.exchange(f.request(),res);
 assert.equal(res.code,200);assert.equal(f.calls.length,1);assert.equal(f.calls[0].folder_id,'current-replica');
 assert.equal(f.calls[0].account_group_id,undefined);
});
test('private group exchange denies missing membership and unauthenticated callers before filesystem access',async()=>{
 const f=fixture();f.deny();let res=f.response();await f.handlers.exchange(f.request(),res);
 assert.equal(res.code,409);assert.equal(f.calls.length,0);
 f.unauthenticate();res=f.response();await f.handlers.exchange(f.request(),res);
 assert.equal(res.code,403);assert.equal(f.calls.length,0);
});
test('folder settings use device routing and reject retired workspace selectors',async()=>{
 const f=fixture(),req=f.request();req.body=undefined;req.query={deviceId:'local'};
 let res=f.response();await f.handlers.get(req,res);
 assert.equal(res.code,200);assert.equal(res.value.folders.length,0);
 req.query.workspaceId='retired';res=f.response();await f.handlers.get(req,res);
 assert.equal(res.code,400);
 delete req.query.workspaceId;f.unauthenticate();res=f.response();await f.handlers.get(req,res);
 assert.equal(res.code,403);
});
