'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),vm=require('vm'),esbuild=require('esbuild');
const root=path.resolve(__dirname,'../../..');
function load(file,imports={}){const module={exports:{}};vm.runInNewContext(esbuild.transformSync(fs.readFileSync(file,'utf8'),{loader:'ts',format:'cjs'}).code,{module,exports:module.exports,require:n=>imports[n]??{},console,AbortController,TextEncoder,Uint8Array,setTimeout,clearTimeout},{filename:file});return module.exports;}
const defs=load(path.join(root,'packages/types/src/generated/runtime-api-types.ts'));
const {validateNativeInput}=load(path.join(__dirname,'schemaValidation.ts'),{'@aglit-ai/types/generated/runtime-api-types':defs,'@aglit-ai/runtime-api/provider/input-schema':require(path.join(root,'packages/runtime-api/provider/input-schema.cjs'))});
const {OnDeviceComputer}=load(path.join(__dirname,'runtime.ts'),{'@aglit-ai/types/generated/runtime-api-types':defs,'./schemaValidation':{validateNativeInput}});
const {createMobileNativeRuntime}=load(path.join(__dirname,'nativeRuntime.ts'),{'@aglit-ai/types/generated/runtime-api-types':defs,'@aglit-ai/types':{DEFAULT_AGENT_EXAMPLE_PHRASES:[]}});
function fixture(){let saved={provider:'codex',name:'Existing phone',assistant_name:'Existing employee',model:'old',system_prompt:'Preserve instructions'},writes=0;
 const computer=Object.create(OnDeviceComputer.prototype);Object.assign(computer,{configuration:{...saved},selectedProvider:'codex',providerConnected:true,adapter:{models:async()=>[{id:'old',name:'Old'},{id:'new',name:'New'}],clear(){}},storage:{deviceId:'phone-device',platform:'ios',saveConfiguration:async value=>{saved={...value};writes++;}}});
 const bridge=createMobileNativeRuntime({sessions:{employeeId:'phone-agent',deviceId:'phone-device'},state:()=>computer.state(),settings:()=>computer.agentSettings(),updateName:(name,gender)=>computer.updateName(name,gender),models:()=>computer.providerModels(),updateModelSelection:(p,m)=>computer.updateModelSelection(p,m),validate:validateNativeInput});
 const request=async(operationId,body,employeeId='phone-agent',query={})=>{const r=await bridge.request({version:1,operationId,pathParams:{employeeId},query,...(body===undefined?{}:{body})});return {status:r.status,data:JSON.parse(Buffer.from(r.bodyBase64,'base64').toString('utf8'))};};
 return {computer,bridge,request,get saved(){return saved},get writes(){return writes}};}
test('mobile model settings load, save, and reopen persisted configuration without changing identity or instructions',async()=>{const f=fixture();const catalog=await f.request('getAgentModelCatalog');assert.equal(catalog.status,200);assert.equal(catalog.data.settings.model,'old');assert.equal(catalog.data.catalog.models[1].id,'new');assert.equal((await f.request('updateAgentModelSelection',{provider:'codex',model:'new',useModelProxy:false})).status,200);assert.equal(f.saved.model,'new');assert.equal(f.saved.assistant_name,'Existing employee');assert.equal(f.saved.system_prompt,'Preserve instructions');f.computer.configuration={...f.saved};assert.equal((await f.request('getAgentModelCatalog')).data.settings.model,'new');assert.equal(f.writes,1);});
test('foreign selectors, unknown input, proxy use, unsupported provider/model, and busy inference cannot write settings',async()=>{const f=fixture();for(const [op,body,agent,query]of [['getAgentModelCatalog',undefined,'foreign'],['getAgentModelCatalog',undefined,'phone-agent',{unknown:'1'}],['updateAgentModelSelection',{provider:'codex',model:'new',unexpected:true}],['updateAgentModelSelection',{provider:'codex',model:'new',useModelProxy:true}],['updateAgentModelSelection',{provider:'grok',model:'new'}],['updateAgentModelSelection',{provider:'codex',model:'missing'}]])assert.equal((await f.request(op,body,agent,query)).status,400);f.computer.activeTurn=new AbortController();assert.equal((await f.request('updateAgentModelSelection',{provider:'codex',model:'new'})).status,400);assert.equal(f.writes,0);assert.equal(f.saved.model,'old');});
test('agent metadata exposes actual manual instructions without inventing learned memories or admitting unsupported memory writes',async()=>{const f=fixture();const agent=await f.request('getAgent');assert.equal(agent.status,200);assert.equal(agent.data.agent.systemPrompt,'Preserve instructions');assert.equal(agent.data.agent.memoryEnabled,false);const overview=await f.request('getAgentMemoryOverview');assert.equal(overview.status,200);assert.equal(overview.data.memories.overall,null);assert.equal(Object.keys(overview.data.memories.apps).length,0);assert.equal((await f.request('getAgentSkillOverview')).status,200);assert.equal((await f.request('updateAgentOverallMemory',{text:'Replace instructions'})).status,400);assert.equal((await f.request('deleteAgentOverallMemory')).status,400);assert.equal((await f.request('getAgentMemoryOverview',undefined,'foreign')).status,400);assert.equal(f.writes,0);assert.equal(f.saved.system_prompt,'Preserve instructions');});
test('Name stores male or female, survives reopen, and rejects provider voice IDs',async()=>{
 const f=fixture();
 for(const gender of ['male','female']){
  const result=await f.request('updateAgentName',{name:'Existing employee',voiceGender:gender});
  assert.equal(result.status,200);
  assert.equal(f.saved.voice_gender,gender);
  f.computer.configuration={...f.saved};
  const reopened=await f.request('getAgent');
  assert.equal(reopened.data.agent.providerSettings.voiceGender,gender);
  assert.equal(f.saved.model,'old');
  assert.equal(f.saved.system_prompt,'Preserve instructions');
 }
 const writes=f.writes;
 for(const invalid of ['rex','eve','masculine','feminine']){
  assert.equal((await f.request('updateAgentName',{name:'Existing employee',voiceGender:invalid})).status,400);
 }
 assert.equal(f.writes,writes);
});
