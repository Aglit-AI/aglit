const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm'),path=require('path');
const {transformSync}=require('esbuild');
function fixture(){
 let state={cacheEpoch:1,deviceId:'original',apiBasePath:'/scope',activeContext:{authenticatedEmail:'owner'}};
 const calls=[];const module={exports:{}};
 vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname,'model-proxy-action.ts'),'utf8'),{loader:'ts',format:'cjs'}).code,{
 module,exports:module.exports,require(name){if(name.includes('remoteScopeStore'))return {useRemoteScopeStore:{getState:()=>state}};
 if(name.includes('tool-client'))return {p1_systemTools:{system:args=>new Promise(resolve=>calls.push({args,resolve}))}};throw Error(name);},Map,JSON,Error});
 return {run:module.exports.modelProxyAction,calls,setScope(){state={...state,cacheEpoch:state.cacheEpoch+1};},finish(i=0){calls[i].resolve({success:true,data:{success:true,catalog_result:{success:true}}});}};
}
test('simultaneous catalog reads share one tool call, completed reads are refreshed',async()=>{
 const f=fixture(),args={model_action:'catalog',employee_id:'agent'};
 const first=f.run(args,'device'),second=f.run(args,'device');assert.equal(f.calls.length,1);f.finish();await Promise.all([first,second]);
 const next=f.run(args,'device');assert.equal(f.calls.length,2);f.finish(1);await next;
});
test('device and account scope never reuse or deliver another scope catalog',async()=>{
 const f=fixture(),args={model_action:'catalog',employee_id:'agent'};
 const old=f.run(args,'device');f.setScope();const current=f.run(args,'device');
 assert.equal(f.calls.length,2);f.finish();await assert.rejects(old,/Account or selected device changed/);f.finish(1);await current;
 const other=f.run(args,'other-device');assert.equal(f.calls.length,3);f.finish(2);await other;
});
test('model selection writes are never coalesced',async()=>{
 const f=fixture(),args={model_action:'select',employee_id:'agent',provider:'grok',model_id:'grok'};
 const first=f.run(args),second=f.run(args);assert.equal(f.calls.length,2);f.finish();f.finish(1);await Promise.all([first,second]);
});
