const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
function fixture(file){const profile={id:'employee',name:'Original employee',providerSettings:{chatProvider:'grok',chatModel:'grok-model',voiceGender:'female'}};
 const resolved=[],service={getAgent:async id=>{assert.equal(id,'employee');return profile;},getInstalledEmployeeScope:async device=>{assert.equal(device,'device');return {employeeId:'employee'};},updateAgent:async(_id,input)=>Object.assign(profile,input)};
 const imports={
 'tsyringe':{container:{resolve:token=>{resolved.push(token);assert.equal(token,'EmployeeManagementService');return service;}}},
 '../user/account-server-service':{currentApplicationAuthorization:async()=>({session:{sessionId:'fixture-session',user:{id:'owner',email:'fixture@example.invalid'},tokens:{accessToken:'fixture-token'}},token:'fixture-token'})},
 './model-connection-broker':{prepareSelectedUserModelConnection:async()=>{},hasUserModelConnectionBroker:()=>false},
 './customer-model-catalog':{readCustomerModelCatalog:async()=>({models:[{id:'grok-model',provider:'grok',name:'Grok'}],defaultModel:'grok-model'})},
 '../../routers/model-connections-router':{validateModelOperation:()=>{}},
 '@aglit-ai/runtime-api/node/conversations/session-config-utils':{getLocalSessionDeviceId:()=> 'device'},
 '@aglit-ai/runtime-api/node/providers/model-connection-service':{ModelConnectionService:class {constructor(deps){this.deps=deps;}}},
 './codex-memory-backend-server':{ensureCodexNativeMemoryBackend:async()=>{}}};
 const module={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module,exports:module.exports,require:id=>imports[id]??{}});
 return {api:module.exports,resolved,profile};
}
test('canonical settings tools reuse the runtime-owned employee instance after module reload',async()=>{
 const f=fixture('agent-settings.ts');const result=await f.api.agentSettings({}, {action:'get_agent_settings',section:'overview',employee_id:'employee'},async()=>{});
 assert.equal(result.agent.providerSettings.chatProvider,'grok');assert.deepEqual(f.resolved,['EmployeeManagementService']);
});
test('model catalog and selection share the runtime employee instead of constructing a cold service',async()=>{
 const f=fixture('agent-model-settings.ts');const result=await f.api.readAgentModelCatalog({},'employee',{},async()=>{});assert.equal(result.settings.provider,'grok');
 await f.api.saveAgentModelSelection({},'employee',{provider:'grok',model:'grok-model',useModelProxy:true},async()=>{},true);assert.ok(f.resolved.every(x=>x==='EmployeeManagementService'));
});
test('model proxy discovery reads the same installed employee metadata',async()=>{
 const f=fixture('user-model-connections.ts');const result=await f.api.userModelConnections({});assert.equal(result.deps.employee.name,'Original employee');assert.deepEqual(f.resolved,['EmployeeManagementService']);
});
