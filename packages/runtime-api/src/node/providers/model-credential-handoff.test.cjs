const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {transformSync}=require('esbuild');
const moduleFixture={exports:{}};
vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname,'model-connection-service.ts'),'utf8'),{loader:'ts',format:'cjs'}).code,
 {module:moduleFixture,exports:moduleFixture.exports,Buffer,Date,Response,AbortSignal,require(id){return id==='./local-model-pools'?{localModelPools:()=>[]}:require(id)}});
const {ModelConnectionService}=moduleFixture.exports;
const credentialPath=fs.readFileSync(path.join(__dirname,'../../../../types/schema/runtime-api.openapi.yaml'),'utf8')
 .split('\n').find(line=>line.startsWith('  /models/credentials: '));
const credentialSchema=JSON.parse(credentialPath.slice(credentialPath.indexOf('{'))).post.requestBody.content['application/json'].schema;
const validateCredentialRequest=new (require('ajv'))({strict:false}).compile(credentialSchema);
function fixture(){
 let allowed=true,peers=[{id:'remote:peer',device_id:'peer',identity_fingerprint:'a'.repeat(64),name:'Peer'}];
 const calls=[],credential={ownerId:'owner',accountId:'account',provider:'codex',baseUrl:'https://chatgpt.com/backend-api/codex',apiKey:'fixture-access',upstreamAccountId:'upstream',models:[{id:'gpt-test',gatewayModel:'gpt-test'}]};
 const model={id:'gpt-test',name:'Test',provider:'codex',transport:'provider-credential'};
 const state={revision:0,preferred_connection_id:'remote:peer',endpoints:[],pools:[],published_models:[]};
 const service=new ModelConnectionService({ownerId:'owner',scopeId:'session',assertOwner:async()=>{if(!allowed)throw Error('Owner denied')},state:async()=>state,local:async()=>[],endpoints:async()=>peers,
 remote:async(peer,route,body)=>{calls.push({route,body});if(route==='catalog')return Response.json({object:'list',data:[model]});assert.equal(route,'credentials');assert.ok(validateCredentialRequest(body),JSON.stringify(validateCredentialRequest.errors));assert.deepEqual(Object.keys(body).sort(),['model','request_id']);return Response.json(credential)},
 dispatchCredential:async(body,signal,read)=>{const binding=await read();assert.equal(binding.apiKey,'fixture-access');assert.equal(body.input,'private history stays local');return {response:Response.json({ok:true}),release:async()=>{}}}});
 return {service,calls,credential,revoke(){allowed=false},remove(){peers=[]}};
}
test('remote model shares access tokens without sending input, tools or inference to its owner',async()=>{
 const f=fixture();const r=await f.service.dispatch({model:'gpt-test',input:'private history stays local'},new AbortController().signal);
 assert.equal(r.response.status,200);await r.release();assert.ok(f.calls.some(v=>v.route==='credentials'));assert.ok(!f.calls.some(v=>v.route==='responses'));
 assert.ok(f.calls.every(v=>!JSON.stringify(v.body).includes('private history')));
});
test('native chat credential requests carry the existing chat ID for pool affinity',async()=>{
 const f=fixture(), sessionId='403dffa3-0353-4d2f-a214-d0870b9b519d';
 await f.service.accessCredential('gpt-test','remote:peer',sessionId,true);
 assert.equal(f.calls.find(v=>v.route==='credentials').body.request_id,sessionId);
});
test('task chat IDs retain stable pool affinity through the UUID-only credential endpoint',async()=>{
 const sessionId='task-19b19fa8-7813-454b-b770-5e487e85f947-c8453ce8-f169-4fbb-a6f6-e5f97b0a0d74';
 assert.equal(validateCredentialRequest({model:'gpt-test',request_id:sessionId}),false);
 const f=fixture();
 await f.service.accessCredential('gpt-test','remote:peer',sessionId,true);
 await f.service.accessCredential('gpt-test','remote:peer',sessionId,true);
 await f.service.accessCredential('gpt-test','remote:peer',sessionId+'-other',true);
 const ids=f.calls.filter(v=>v.route==='credentials').map(v=>v.body.request_id);
 assert.equal(ids[0],ids[1]);assert.notEqual(ids[0],ids[2]);
 assert.match(ids[0],/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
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
