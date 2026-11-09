const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),vm=require('vm'),{transformSync}=require('esbuild');
function fixture(){
 const reads=[],writes=[],module={exports:{}};
 const imports={
 'tsyringe':{container:{resolve:()=>({})}},
 '../../../../provider/agent-model-settings':{
  readAgentModelCatalog:()=>new Promise(resolve=>reads.push(resolve)),
  saveAgentModelSelection:()=>new Promise(resolve=>writes.push(resolve))},
 '../../../../provider/user-model-connections':{currentModelOwner:async()=>({ownerId:'original',sessionId:'session'})},
 'node:crypto':require('node:crypto')};
 vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname,'model-proxy-tool.ts'),'utf8'),{loader:'ts',format:'cjs'}).code,{module,exports:module.exports,require:name=>imports[name]??{},URL,AbortSignal,Buffer,Error,Promise,console});
 return {run:module.exports.manageModelProxy,reads,writes};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));
test('read-only catalog requests can progress while registry writes remain serialized',async()=>{
 const f=fixture(),read={action:'model_proxy_read',model_action:'catalog',employee_id:'agent'},write={action:'model_proxy',model_action:'select',employee_id:'agent',provider:'grok',model_id:'grok'};
 const firstRead=f.run(read);await settle();assert.equal(f.reads.length,1);
 const firstWrite=f.run(write),secondWrite=f.run(write);await settle();assert.equal(f.writes.length,1);
 const secondRead=f.run(read);await settle();assert.equal(f.reads.length,2);
 f.reads[0]({success:true});f.reads[1]({success:true});await Promise.all([firstRead,secondRead]);
 f.writes[0]({success:true});await firstWrite;await settle();assert.equal(f.writes.length,2);
 f.writes[1]({success:true});await secondWrite;
});
test('the read lane still rejects mutation actions and unknown arguments',async()=>{
 const f=fixture();
 await assert.rejects(f.run({action:'model_proxy_read',model_action:'select',employee_id:'agent'}),/Read-only model action required/);
 await assert.rejects(f.run({action:'model_proxy_read',model_action:'catalog',employee_id:'agent',foreign_scope:'other'}),/Invalid or unknown/);
 assert.equal(f.reads.length,0);assert.equal(f.writes.length,0);
});
