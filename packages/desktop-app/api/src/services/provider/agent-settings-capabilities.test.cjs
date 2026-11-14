const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ts=require('typescript');

function load(agent) {
 const exports={};
 const code=ts.transpileModule(fs.readFileSync(path.join(__dirname,'agent-settings.ts'),'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
 }).outputText;
 vm.runInNewContext(code,{exports,require:id=>{
  if(id==='tsyringe')return {container:{resolve:()=>({getAgent:async()=>agent})}};
  return {};
 }});
 return exports.agentSettings;
}

test('overview preserves effective tool IDs without exporting tool context or credentials',async()=>{
 const agent={id:'fixture-agent',name:'Test',toolIds:['p1_passwords','p1_file'],
  toolIdToAgentSpecificToolContext:{p1_passwords:{private:'not-for-settings'}},
  credentials:{private:'not-for-settings'}};
 let checks=0;
 const result=await load(agent)({}, {action:'get_agent_settings',employee_id:agent.id,section:'overview'},async()=>{checks++});
 assert.deepEqual(result.agent.toolIds,agent.toolIds);
 assert.ok(checks>=2);
 assert.ok(!JSON.stringify(result).includes('not-for-settings'));
});

test('overview does not infer capability grants for empty or absent tool IDs',async()=>{
 for(const toolIds of [[],undefined]){
  const agent={id:'fixture-agent',name:'Test',toolIds};
  const result=await load(agent)({}, {action:'get_agent_settings',employee_id:agent.id,section:'overview'},async()=>{});
  assert.deepEqual(result.agent.toolIds,toolIds);
 }
});

test('overview still requires the original authorization check',async()=>{
 const agent={id:'fixture-agent',toolIds:['p1_passwords']};
 await assert.rejects(load(agent)({}, {action:'get_agent_settings',employee_id:agent.id,section:'overview'},async()=>{throw Error('Denied')}),/Denied/);
});
