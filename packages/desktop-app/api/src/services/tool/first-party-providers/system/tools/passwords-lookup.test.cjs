const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const ts=require('typescript'),yaml=require('yaml'),Ajv=require('ajv');
const root=process.env.AGLIT_LOOKUP_SOURCE_ROOT||path.resolve(__dirname,'../../../../../../../../..');
const toolPath=path.join(root,'packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/passwords-tool.ts');
const schemaPath=path.join(root,'packages/types/schema/tool-schemas/passwords/p1_passwords.yaml');
const original={...process.env};let io=0;
class Storage {}
class Base {get name(){return 'p1_passwords';} createErrorResult(text){return {isError:true,content:[{type:'text',text}]};}}
let scope={workspaceId:'workspace',workspaceIdSource:'session'},assignments=[{agentId:'agent',primaryLaptopDeviceId:'device'}];
const catalog={devices:[{descriptor:{deviceId:'device',platform:process.platform==='win32'?'win':'mac'},workspaceIds:['workspace']}],runtimeRegistrations:[]};
const deps={
tsyringe:{container:{resolve:()=>new Storage()}},
'@aglit-ai/types/device-registration':{normalizeRegisteredDeviceCatalog:()=>catalog},
'../../../../core/file-storage-manager':{FileStorageManager:Storage},
'../../../../workspace/workspace-service':{getManagedWorkspaceDeviceAssignments:async()=>assignments},
'../../../../devices/registered-device-service':{resolveEmployeeDeviceInventory:()=>({devices:[]}),selectEmployeeInventoryAssignments:()=>[]},
'./workspace-scope':{resolveWorkspaceScope:async()=>scope},
'../../../../../../../../public-api/src/worker/registered-device-catalog.json':catalog,
'../../base-tool':{BaseTool:Base},
'../../../../../utils/path-manager':{},
'../../../../core/browser/browser-automation-service':{},
'../../../../core/browser/chrome-extension-service':{},
'./managed-autologin':{},
fs:new Proxy(fs,{get:(target,key)=>key==='readFileSync'? (...args)=>{io++;return target.readFileSync(...args);}:target[key]})
};
const exportsObject={};vm.runInNewContext(ts.transpileModule(fs.readFileSync(toolPath,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:exportsObject,process,URL,Buffer,console,require:id=>deps[id]??require(id)});
const tool=new exportsObject.PasswordsTool(),context={agentId:'agent',sessionId:'session'};
const fixture=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-lookup-contract-'));
process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID='device';process.env.AGLIT_MANAGED_DEVICE_ACCOUNT_ROOT=fixture;
delete process.env.AGLIT_MANAGED_DEVICE_ACCOUNTS_FILE;delete process.env.AGLIT_E2E_GOOGLE_EMAIL;delete process.env.GOOGLE_EMAIL;delete process.env.AGLIT_E2E_GOOGLE_PASSWORD;delete process.env.GOOGLE_PASSWORD;
for(const [device,email] of [['device','assigned@example.test'],['other','other@example.test']]){
fs.mkdirSync(path.join(fixture,device),{recursive:true});fs.writeFileSync(path.join(fixture,device,'accounts.json'),JSON.stringify({deviceId:device,accounts:[{email,providers:{google:{password:'synthetic-value'}}},{username:os.userInfo().username,providers:{system:{password:'synthetic-local'}}}]}));
}
const result=async args=>(await tool.execute(args,context))._meta.result;
test('explicit get and omitted action retrieve only configured intended account with sensitive metadata',async()=>{
for(const action of ['get',undefined]){const response=await tool.execute({action,website:'accounts.google.com',username:'assigned@example.test'},context);assert.equal(response._meta.result.success,true);assert.equal(response._meta.result.password,'synthetic-value');assert.equal(response._meta.sensitive,true);}
});
test('omitted account selects configured account email and aliases normalize',async()=>{
process.env.AGLIT_E2E_GOOGLE_EMAIL='assigned@example.test';
try{assert.equal((await result({website:'gmail'})).username,'assigned@example.test');}finally{delete process.env.AGLIT_E2E_GOOGLE_EMAIL;}
});
test('missing credential and account on another device return credential_not_configured',async()=>{
for(const username of ['missing@example.test','other@example.test']){const r=await result({website:'google',username});assert.equal(r.success,false);assert.equal(r.reason,'credential_not_configured');assert.equal(r.password,undefined);}
});
test('removed actions and target fields reject before credential IO',async()=>{
for(const args of [{action:'autofill'},{action:'login'},{action:'transfer_google_app_password'},{action:'set'},{tab_id:42},{source_tab_id:10},{sender_email:'alias@example.test'},{device_id:'other'},{website:3},{username:{email:'assigned@example.test'}},null,[]]){
io=0;const response=await tool.execute(args,context);assert.equal(response.isError,true);assert.equal(io,0);
}
});
test('local system lookup preserves persisted workspace and assigned employee restriction',async()=>{
assert.equal((await result({website:'system'})).success,true);
for(const ctx of [undefined,{agentId:'other-agent',sessionId:'session'}])assert.equal((await tool.execute({website:'system'},ctx))._meta.result.success,false);
scope.workspaceIdSource='default';assert.equal((await result({website:'system'})).success,false);scope.workspaceIdSource='session';
assignments=[];assert.equal((await result({website:'system'})).success,false);assignments=[{agentId:'agent',primaryLaptopDeviceId:'device'}];
assert.equal((await result({website:'system',username:'other-user'})).success,false);
});
test('metadata-free default never returns an unassigned iPhone credential',async()=>{
assert.equal((await result({})).success,false);assert.equal((await tool.execute({}))._meta.result.success,false);
});
test('canonical schema accepts get/default lookup and rejects former actions/unknown inputs',()=>{
const schema=yaml.parse(fs.readFileSync(schemaPath,'utf8')).p1_passwords;const validate=new Ajv({strict:false}).compile(schema.inputSchema);
for(const args of [{},{action:'get'},{website:'google',username:'assigned@example.test'}])assert.equal(validate(args),true);
for(const args of [{action:'login'},{action:'autofill'},{action:'transfer_google_app_password'},{tab_id:42},{source_tab_id:1},{sender_email:'alias@example.test'},{device_id:'other'},{website:3}])assert.equal(validate(args),false);
});
test('generated runtime contract executes the same lookup-only validation',()=>{
const generated=path.join(root,'packages/types/src/generated/tool-schemas.ts');if(!fs.existsSync(generated))return;
const out={};vm.runInNewContext(ts.transpileModule(fs.readFileSync(generated,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:out});
const validate=new Ajv({strict:false}).compile(out.TOOL_SCHEMAS.p1_passwords.inputSchema);
assert.equal(validate({action:'get',website:'google'}),true);assert.equal(validate({action:'login',tab_id:42}),false);
});
test.after(()=>{process.env=original;fs.rmSync(fixture,{recursive:true,force:true});});
