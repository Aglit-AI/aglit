const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module');
const {transformSync}=require('esbuild');
function load(file,imports={}){
 const module={exports:{}},localRequire=createRequire(file);
 vm.runInNewContext(transformSync(fs.readFileSync(file,'utf8'),{loader:'ts',format:'cjs'}).code,
  {module,exports:module.exports,Buffer,Date,Response,Headers,URL,AbortController,AbortSignal,setInterval,clearInterval,
   fetch:(...args)=>globalThis.fetch(...args),require:id=>id in imports?imports[id]:localRequire(id)});
 return module.exports;
}
const {customModelConnections}=load(path.join(__dirname,'custom-model-connections.ts'));
const serviceFile=path.resolve(__dirname,'../../../../../runtime-api/src/node/providers/model-connection-service.ts');
const {ModelConnectionService}=load(serviceFile,{'./local-model-pools':{localModelPools:()=>[]}});
test('API-key accounts expose employee/email labels and metadata while the host authenticates traffic',async()=>{
 let authorized=true;const secret='fixture-private-api-key';
 let endpoints=[{id:'fixture',name:'OpenAI',endpointUrl:'https://api.openai.com/v1',capabilities:['chat'],
  headers:[{name:'Authorization',value:'Bearer '+secret,isSecret:true}],models:{chat:[{id:'gpt-test',displayName:'Test'}]}}];
 const assertOwner=async()=>{if(!authorized)throw Error('Owner denied')};
 const local=()=>customModelConnections({assertOwner,ownerEmail:'owner@example.com',readEndpoints:async()=>endpoints});
 const state={revision:0,preferred_connection_id:null,endpoints:[],pools:[],published_models:[]};
 const service=new ModelConnectionService({ownerId:'owner',scopeId:'session',employee:{name:'Agle',email:'owner@example.com'},
  assertOwner,state:async()=>state,local,remote:async()=>{throw Error('No remote fixture')},dispatchCredential:async()=>{throw Error('No token export')}});
 const info=await service.credentials(),snapshot=await service.snapshot(),catalog=await service.catalog();
 assert.equal(info[0].kind,'api_key');assert.equal(info[0].email,'owner@example.com');
 assert.equal(snapshot.connections[0].name,"Agle's (owner@example.com) · OpenAI API key");
 assert.equal(catalog.name,"Agle's (owner@example.com)");
 assert.equal(catalog.data[0].provider,'codex');
 assert.ok(!JSON.stringify([info,snapshot,catalog]).includes(secret));
 assert.ok(!JSON.stringify([info,snapshot,catalog]).includes('https://api.openai.com'));
 const original=globalThis.fetch;let requests=0;
 globalThis.fetch=async(url,init)=>{requests++;assert.equal(String(url),'https://api.openai.com/v1/responses');
  assert.equal(new Headers(init.headers).get('authorization'),'Bearer '+secret);return Response.json({ok:true})};
 try{
  const result=await service.dispatch({model:'gpt-test'},new AbortController().signal,true);await result.release();
  assert.equal(requests,1);endpoints=[];
  await assert.rejects(service.dispatch({model:'gpt-test'},new AbortController().signal,true),/setup-required|unavailable/);
  authorized=false;await assert.rejects(service.credentials(),/Owner denied/);
 }finally{globalThis.fetch=original}
});
