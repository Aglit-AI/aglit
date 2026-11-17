const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {transformSync}=require('esbuild');
function load(file,imports={}){
 const module={exports:{}};
 vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname,file),'utf8'),{loader:'ts',format:'cjs'}).code,
  {module,exports:module.exports,Buffer,Date,Response,AbortSignal,require(id){return id in imports?imports[id]:require(id)}});
 return module.exports;
}
const {ModelConnectionService}=load('model-connection-service.ts',{'./local-model-pools':{localModelPools:()=>[]}});
function fixture(){
 let authorized=true,remoteCalls=0;const dispatched=[];
 const accounts=['a','b'].map(id=>({id:'local:'+id,name:id,kind:'local',available:true,
  credentialInfo:{email:id+'@example.com',location:'/private/'+id+'/auth.json'},
  models:[{id:'model-'+id,name:id,provider:'codex'}],
  async readCredential(){throw Error('Credentials must remain on the host')},
  async dispatch(body){dispatched.push([id,body.model]);return{response:Response.json({ok:true}),release:async()=>{}}}}));
 const state={revision:0,proxying_enabled:false,serving_enabled:false,preferred_connection_id:null,endpoints:[],pools:[],published_models:[]};
 const service=new ModelConnectionService({ownerId:'owner',scopeId:'session',
  async assertOwner(){if(!authorized)throw Error('Owner denied')},
  async state(){return structuredClone(state)},async local(){return accounts},
  async dispatchCredential(){throw Error('No credential export expected')},
  async remote(){remoteCalls++;throw Error('Remote catalog unavailable')}});
 return{service,accounts,dispatched,state,remoteCalls:()=>remoteCalls,revoke(){authorized=false}};
}
test('local reply selection, catalog and dispatch skip unrelated remote catalogs',async()=>{
 const f=fixture();
 f.state.endpoints.push({id:'remote:offline',device_id:'offline',name:'Offline',identity_fingerprint:'a'.repeat(64)});
 const signal=new AbortController().signal;
 assert.equal((await f.service.snapshot(undefined,{provider:'codex'})).selection.connection_id,'local:a');
 assert.equal((await f.service.snapshot(undefined,{connectionId:'local:b'})).connections[1].id,'local:b');
 await f.service.dispatch({model:'model-a'},signal);
 f.state.preferred_connection_id='local:b';
 assert.equal((await f.service.snapshot(undefined,{provider:'codex'})).selection.connection_id,'local:b');
 await f.service.dispatch({model:'model-b'},signal);
 await f.service.dispatch({model:'model-a',connection_id:'local:a'},signal);
 f.accounts[0].expiresAt=Date.now()-1;
 await assert.rejects(f.service.dispatch({model:'model-a',connection_id:'local:a'},signal),/preferred-unavailable/);
 assert.deepEqual(f.dispatched,[['a','model-a'],['b','model-b'],['a','model-a']]);
 assert.equal(f.remoteCalls(),0);
 await f.service.snapshot();
 assert.equal(f.remoteCalls(),1);
 f.state.preferred_connection_id='remote:offline';
 await f.service.snapshot(undefined,{connectionId:'',provider:'codex'});
 assert.equal(f.remoteCalls(),2);
 await assert.rejects(f.service.dispatch({model:'model-b'},signal),/preferred-unavailable/);
 assert.equal(f.remoteCalls(),3);
});
test('all current accounts are proxyable without setup, including newly detected accounts',async()=>{
 const f=fixture(),view=await f.service.snapshot();
 assert.equal(view.proxying_enabled,true);assert.equal(view.serving_enabled,true);
 assert.equal(view.published_models.length,2);
 assert.equal((await f.service.catalog()).data.length,2);
 assert.equal(view.connections[0].models[0].transport,'provider-credential');
 assert.ok(!JSON.stringify(view).includes('/private/'));
 const extra={...f.accounts[0],id:'local:c',models:[{id:'new-model',name:'new',provider:'codex'}]};
 f.accounts.push(extra);assert.ok((await f.service.catalog()).data.some(m=>m.id==='new-model'));
});
test('device-side serving dispatches the selected account without reading its token',async()=>{
 const f=fixture();
 await f.service.dispatch({model:'model-b',connection_id:'local:b'},new AbortController().signal,true);
 assert.deepEqual(f.dispatched,[['b','model-b']]);
 await assert.rejects(f.service.dispatch({model:'model-b',connection_id:'local:a'},new AbortController().signal,true),/unavailable/);
});
test('credential listing is an explicit metadata projection and account loss revokes serving',async()=>{
 const f=fixture(),info=await f.service.credentials();
 assert.deepEqual(Object.keys(info[0]).sort(),['available','connection_id','email','kind','location','name','providers']);
 assert.equal(info[0].email,'a@example.com');assert.equal(info[0].location,'/private/a/auth.json');
 f.accounts[0].available=false;
 await assert.rejects(f.service.assertPublished('model-a','local:a'),/unavailable/);
 f.accounts[1].expiresAt=Date.now()-1;
 assert.equal((await f.service.catalog()).data.length,0);
 assert.equal((await f.service.snapshot()).serving_enabled,false);
 f.revoke();
 await assert.rejects(f.service.credentials(),/Owner denied/);
 await assert.rejects(f.service.catalog(),/Owner denied/);
});

test('account-enrolled devices are discovered automatically and a removed peer cannot serve',async()=>{
 let peers=[{id:'remote:peer',device_id:'peer',identity_fingerprint:'a'.repeat(64),name:'Hardware'}],calls=0;
 const state={revision:0,preferred_connection_id:null,endpoints:[],pools:[],published_models:[]};
 const service=new ModelConnectionService({ownerId:'owner',scopeId:'session',assertOwner:async()=>{},state:async()=>state,
  local:async()=>[],endpoints:async()=>peers,remote:async(endpoint,route)=>{calls++;
   if(route==='catalog')return Response.json({object:'list',name:"Agle's (owner@example.com)",data:[{id:'model',name:'Model',provider:'codex',transport:'private-endpoint'}]});
   return Response.json({ok:true});}});
 const view=await service.snapshot();
 assert.equal(view.connections[0].id,'remote:peer');assert.equal(view.connections[0].name,"Agle's (owner@example.com)");
 assert.equal(view.selection.connection_id,'remote:peer');
 peers=[];const before=calls;
 await assert.rejects(service.dispatch({model:'model',connection_id:'remote:peer'},new AbortController().signal),/preferred-unavailable|unavailable/);
 assert.equal(calls,before);
});
test('existing compatible accounts are defaulted deterministically and explicit choices remain pinned',async()=>{
 const f=fixture();assert.equal((await f.service.snapshot()).selection.connection_id,'local:a');
 f.accounts.reverse();assert.equal((await f.service.snapshot()).selection.connection_id,'local:a');
 const selected=await f.service.snapshot('model-b');assert.equal(selected.selection.connection_id,'local:b');
 await assert.rejects(f.service.dispatch({model:'model-a',connection_id:'local:b'},new AbortController().signal),/preferred-unavailable/);
});


test('each remote OAuth or API-key account remains individually selectable through credential transfer',async()=>{
 const endpoint={id:'remote:peer',device_id:'peer',identity_fingerprint:'a'.repeat(64),name:'Hardware'};
 const model={id:'model',name:'Model',provider:'codex',transport:'private-endpoint'};
 const rows=[{id:'local:oauth',kind:'local',name:"Agle's (oauth@example.com)",available:true,models:[model]},
  {id:'local:custom:key',kind:'local',name:"Agle's (owner@example.com) · OpenAI API key",available:true,models:[model]}];
 const sent=[],state={revision:0,preferred_connection_id:null,endpoints:[],pools:[],published_models:[]};
 const service=new ModelConnectionService({ownerId:'owner',scopeId:'session',assertOwner:async()=>{},state:async()=>state,
  local:async()=>[],endpoints:async()=>[endpoint],dispatchCredential:async(body,signal,read)=>{await read();return {response:Response.json({ok:true}),release:async()=>{}}},remote:async(peer,route,body)=>{
   if(route==='catalog')return Response.json({object:'list',data:[model],accounts:rows});
   assert.equal(route,'credentials');sent.push(body);return Response.json({ownerId:'owner',accountId:'key',models:[]});}});
 const snapshot=await service.snapshot();
 assert.equal(snapshot.connections.length,2);
 const key=snapshot.connections.find(value=>value.source_connection_id==='local:custom:key');
 assert.ok(key.name.includes('API key'));
 const response=await service.dispatch({model:'model',connection_id:key.id},new AbortController().signal);
 await response.release();assert.equal(sent[0].connection_id,'local:custom:key');
});

test('remote accounts supply credentials while the requesting device owns inference',async()=>{
 const state={revision:1,preferred_connection_id:'remote:device',endpoints:[{id:'remote:device',device_id:'device',name:'Device',identity_fingerprint:'a'.repeat(64)}],pools:[],published_models:[]};
 const calls=[];
 const service=new ModelConnectionService({ownerId:'owner',scopeId:'session',assertOwner:async()=>{},
  state:async()=>state,local:async()=>[],dispatchCredential:async(body,signal,read)=>{await read();return {response:Response.json({ok:true}),release:async()=>{}}},
  remote:async(endpoint,route,body)=>{calls.push(route);return Response.json(route==='catalog'
   ?{object:'list',data:[{id:'model',name:'Model',provider:'codex',transport:'private-endpoint'}]}:{ownerId:'owner',accountId:'fixture',models:[]})}});
 const result=await service.dispatch({model:'model'},new AbortController().signal);
 assert.equal(result.response.status,200);assert.ok(!calls.includes('responses'));assert.ok(calls.includes('credentials'));
});






















test('logical account selection follows authorized copies before dispatch without copying credentials',async()=>{
 const key='d'.repeat(64),endpoint={id:'remote:peer',device_id:'peer',name:'Peer',identity_fingerprint:'a'.repeat(64)};
 const model={id:'model',name:'Model',provider:'codex',transport:'provider-credential'};
 let online=true,localReady=true;const calls=[];
 const state={revision:0,preferred_connection_id:'account:'+key,endpoints:[],pools:[],published_models:[]};
 const service=new ModelConnectionService({ownerId:'owner',scopeId:'session',assertOwner:async()=>{},state:async()=>state,
  local:async()=>[{id:'local:original',name:'Account',kind:'local',account_key:key,available:localReady,models:[model],
   dispatch:async()=>{calls.push('local');return{response:Response.json({ok:true}),release:async()=>{}}}}],
  endpoints:async()=>online?[endpoint]:[],dispatchCredential:async(body,signal,read)=>{await read();calls.push('inference');return{response:Response.json({ok:true}),release:async()=>{}}},
  remote:async(peer,route,body)=>{if(route==='catalog')return Response.json({object:'list',data:[model],accounts:[
   {id:'local:copy',name:'Account',kind:'local',account_key:key,available:true,models:[model]}]});
   calls.push(body.connection_id);return Response.json({ownerId:'owner',accountId:'same-provider-account',models:[]})}});
 let view=await service.snapshot();assert.equal(view.connections.length,1);assert.equal(view.selection.connection_id,state.preferred_connection_id);
 await service.dispatch({model:'model'},new AbortController().signal);
 localReady=false;view=await service.snapshot();assert.equal(view.connections[0].id,state.preferred_connection_id);
 await service.dispatch({model:'model',connection_id:state.preferred_connection_id},new AbortController().signal);
 assert.deepEqual(calls,['local','local:copy','inference']);
 online=false;
 await assert.rejects(service.dispatch({model:'model',connection_id:state.preferred_connection_id},new AbortController().signal),/unavailable/);
 assert.equal(calls.length,3);
});

test('an explicit remote model route only discovers its pinned device', async () => {
 const endpoints=['selected','unrelated'].map(id=>({id:'remote:'+id,device_id:id,name:id,identity_fingerprint:'a'.repeat(64)}));
 const calls=[];
 const service=new ModelConnectionService({ownerId:'owner',scopeId:'session',assertOwner:async()=>{},
  state:async()=>({revision:0,endpoints,pools:[],published_models:[],preferred_connection_id:null}),
  local:async()=>assert.fail('a remote route must not discover local accounts'),
  remote:async endpoint=>{calls.push(endpoint.device_id);return Response.json({object:'list',data:[
    {id:'model',name:'Model',provider:'codex',transport:'provider-credential'}]});}});
 const view=await service.snapshot('model',{connectionId:'remote:selected',provider:'codex'});
 assert.equal(view.selection.connection_id,'remote:selected');
 assert.deepEqual(calls,['selected']);
});
