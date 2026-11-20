const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {transformSync}=require('esbuild');
const moduleFixture={exports:{}};
vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname,'model-connection-service.ts'),'utf8'),{loader:'ts',format:'cjs'}).code,
 {module:moduleFixture,exports:moduleFixture.exports,Buffer,Date,Response,AbortSignal,require(id){return require(id)}});
const {ModelConnectionService}=moduleFixture.exports;
function fixture(){
 let allowed=true,peers=[{id:'remote:peer',device_id:'peer',identity_fingerprint:'a'.repeat(64),name:'Peer'}];
 const calls=[],credential={ownerId:'owner',accountId:'account',provider:'codex',baseUrl:'https://chatgpt.com/backend-api/codex',apiKey:'fixture-access',upstreamAccountId:'upstream',models:[{id:'gpt-test',gatewayModel:'gpt-test'}]};
 const model={id:'gpt-test',name:'Test',provider:'codex',transport:'provider-credential'};
 const state={revision:0,preferred_connection_id:'remote:peer',endpoints:[],pools:[],published_models:[]};
 const service=new ModelConnectionService({ownerId:'owner',scopeId:'session',assertOwner:async()=>{if(!allowed)throw Error('Owner denied')},state:async()=>state,local:async()=>[],endpoints:async()=>peers,
 catalogFolder:{peers:async()=>peers,read:async()=>({object:'list',data:[model],accounts:[{id:'local:account',name:'Account',kind:'local',available:true,models:[model]}]})},
 grantModels:async()=>new Map([['local:account',['gpt-test']]]),
 readGrant:async()=>{if(credential.ownerId!=='owner'||credential.expiresAt<=Date.now())throw Error('Grant unavailable');return credential},
 remote:async(peer,route,body)=>{calls.push({route,body});throw Error('Offline')},
 dispatchCredential:async(body,signal,read)=>{const binding=await read();assert.equal(binding.apiKey,'fixture-access');assert.equal(body.input,'private history stays local');return {response:Response.json({ok:true}),release:async()=>{}}}});
 return {service,calls,credential,revoke(){allowed=false},remove(){peers=[]}};
}
test('remote model shares access tokens without sending input, tools or inference to its owner',async()=>{
 const f=fixture();const r=await f.service.dispatch({model:'gpt-test',input:'private history stays local'},new AbortController().signal);
 assert.equal(r.response.status,200);await r.release();assert.deepEqual(f.calls,[]);
});
test('revoked or removed account endpoints cannot transfer credentials',async()=>{
 const f=fixture();f.revoke();await assert.rejects(f.service.accessCredential('gpt-test','remote:peer','a'.repeat(36)),/Owner denied/);
 const g=fixture();g.remove();await assert.rejects(g.service.accessCredential('gpt-test','remote:peer','a'.repeat(36)),/unavailable/);
});
test('foreign and expired credentials fail closed before local inference',async()=>{
 for(const bad of [{ownerId:'other'},{expiresAt:1}]){const f=fixture();Object.assign(f.credential,bad);await assert.rejects(f.service.accessCredential('gpt-test','remote:peer','a'.repeat(36)),/unavailable/)}
});
test('explicit local account remains selected instead of the default account',async()=>{
 const seen=[],state={revision:0,preferred_connection_id:'local:a',endpoints:[],pools:[],published_models:[]};
 const accounts=['a','b'].map(id=>({id:'local:'+id,name:id,kind:'local',available:true,models:[{id:'gpt-test',name:'Test',provider:'codex'}],readCredential:async()=>{seen.push(id);return {ownerId:'owner',accountId:id,models:[],apiKey:'fixture'}}}));
 const service=new ModelConnectionService({ownerId:'owner',scopeId:'session',assertOwner:async()=>{},state:async()=>state,local:async()=>accounts,remote:async()=>{throw Error('Remote not expected')}});
 await service.accessCredential('gpt-test','local:b','a'.repeat(36));assert.deepEqual(seen,['b']);
});
