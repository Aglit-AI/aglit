const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createRequire}=require('node:module');
const root=require('node:path').resolve(__dirname,'../../../../..');
const requireRepo=createRequire(root+'/package.json');
const ts=requireRepo('typescript');
const filename=root+'/packages/desktop-app/api/src/middleware/local-sdk-request-scope.ts';
const source=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true},reportDiagnostics:true});
assert.equal((source.diagnostics??[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);
function fixture(){
 let token=true,device='device',installed={employeeId:'employee',key:'original'},bound;
 class EmployeeManagementService{};class RemoteDesktopWebRtcService{};
 const storage={userDataPath:'/owned'};
 const imports={
 '../services/agent/employee-management-service':{EmployeeManagementService},
 '@aglit-ai/runtime-api/node/identity/installed-employee-identity':{employeeStoragePath:(r,e,...parts)=>[r,'agents',e,...parts].join('/')},
 '../../source-development-sdk-operator':{isSourceDevelopmentSdkOperator:()=>false},
 '../services/devices/customer-phone-scope':{customerPhoneScope:async()=>null},
 './canonical-tool-result-read-scope':{isOwnedToolResult:()=>true},
 '../services/sdk/customer-guest-console-principal':{bindCustomerGuestConsoleReceipt:(r,p)=>{bound=p;},customerGuestConsoleReceipt:()=>bound},
 '../runtime/desktop-approvals':{},
 '../services/task/task-definition-contract':{getTaskDefinitionEmployeeId:t=>t.employeeId},
 'node:fs':{realpathSync:p=>p},'node:path':require('node:path'),
 tsyringe:{container:{resolve:k=>k==='StorageManager'?storage:k===EmployeeManagementService?
  {getInstalledEmployeeScope:async()=>installed}:k===RemoteDesktopWebRtcService?{getSession:()=>null}:(()=>{throw Error('Unexpected service')})()}},
 '../services/core/file-storage-manager':{},
 '../services/user/customer-guest-local-owner':{readCustomerGuestLocalOwner:()=>null},
 '../services/sdk/local-sdk-authorization':{isAuthenticatedLocalSdkRequest:()=>token,hasValidLocalSdkHttpAuthorization:()=>token},
 '@aglit-ai/runtime-api/node/conversations/canonical-chat-scope':{assertCanonicalChatScope:({sessionId,authorizedEmployeeId,authorizedDeviceId})=>{
   assert.equal(authorizedEmployeeId,'employee');assert.equal(authorizedDeviceId,'device');
   if(sessionId!=='chat')throw Error('Canonical owner access denied');}},
 '../services/core/camera/remote-camera-service':{},
 '../services/core/desktop/remote-desktop-webrtc-service':{RemoteDesktopWebRtcService},
 '../services/core/desktop/remote-desktop-host-service':{nativeDesktopSessionId:()=> 'desktop'},
 '@aglit-ai/runtime-api/node/conversations/session-config-utils':{getLocalSessionDeviceId:()=>device},
 '@aglit-ai/types':{RUNTIME_API_ROUTE_DEFS:{},parseSessionAssetReference:()=>{throw Error('Unexpected asset')}}
 };
 const mod={exports:{}};
 vm.runInNewContext(source.outputText,{module:mod,exports:mod.exports,process:{env:{}},
  setInterval:()=>({unref(){}}),clearInterval(){},require:id=>{
    if(!(id in imports))throw Error('Unexpected import '+id);return imports[id];
  }});
 const req=new EventEmitter();Object.assign(req,{socket:{remoteAddress:'127.0.0.1'},headers:{},query:{},
 body:{jsonrpc:'2.0',id:'id',method:'tools/call',params:{name:'p1_pipeline',arguments:{action:'list'}},
 context:{employeeId:'employee',sessionId:'chat'},_meta:{sessionId:'chat',conversationSessionId:'chat',source:'mcp_stdio',useDesktopApprovals:true}}});
 const res=new EventEmitter();Object.assign(res,{destroy(){}});
 return {req,run:()=>mod.exports.admitLocalSdkRequestScope(req,res,'executeAgentTool',{employeeId:'employee'}),
  receipt:()=>bound,revokeToken:()=>{token=false;},revokeDevice:()=>{device='other-device';},
  revokeOwner:()=>{installed={employeeId:'employee',key:'replacement'};}};
}
require('node:test')('native SDK shares tool dispatch while retaining request custody',async()=>{
 let count=0;
 for(const name of ['p1_pipeline','p1_employee','p1_file','p1_system','p1_future_tool','custom_company_tool']){
 const f=fixture();f.req.body.params.name=name;await f.run();
 assert.equal(f.receipt().employeeId,'employee');assert.equal(f.receipt().deviceId,'device');count++;
 }
 for(const action of ['list','get','list_runs','get_run','log','register_repository','set_gate','request_run']){
 const f=fixture();f.req.body.params.arguments={action};await f.run();count++;
 }
 for(const change of [
 f=>f.revokeToken(),
 f=>{f.req.body.context.employeeId='foreign';},
 f=>{f.req.body.context.sessionId='foreign-chat';f.req.body._meta.sessionId='foreign-chat';f.req.body._meta.conversationSessionId='foreign-chat';},
 f=>{f.req.body._meta.sessionId='different-chat';},
 f=>{f.req.body._meta.sessionPath='/foreign/path';},
 f=>{f.req.body.params.name='p1_system';f.req.body.params.arguments={action:'view_tool_result',sessionId:'foreign-chat',toolExecutionId:'id'};}
 ]){
 const f=fixture();change(f);await assert.rejects(f.run());count++;
 }
 for(const revoke of ['revokeToken','revokeDevice','revokeOwner']){
 const f=fixture();await f.run();f[revoke]();await assert.rejects(f.receipt().assertCurrent());count++;
 }
 console.log('PASS: '+count+' native SDK admission regressions; tools/actions reach shared executor, identity/chat/custody remain enforced.');
});
