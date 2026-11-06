const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),Module=require('node:module'),{build}=require('esbuild');
async function load(){
 const source=path.join(__dirname,'useProviderInvocationStream.ts');
 const result=await build({stdin:{contents:`export {streamProviderInvocation} from ${JSON.stringify(source)}; export {setResponse,calls} from 'fixture-runtime';`,resolveDir:__dirname,loader:'ts'},bundle:true,platform:'node',format:'cjs',write:false,plugins:[{name:'stream-transport-fixtures',setup(b){
 b.onResolve({filter:/api\/runtime-api$|^fixture-runtime$/},()=>({path:'runtime',namespace:'fixture'}));
 b.onResolve({filter:/private-native-runtime$|config\/api$|symmetricCrypto$/},a=>({path:a.path,namespace:'fixture'}));
 b.onLoad({filter:/.*/,namespace:'fixture'},a=>({loader:'js',contents:a.path==='runtime'?`let response;export let calls=0;export const setResponse=r=>{response=r;calls=0};export const runtimeAPI={getContext:()=> 'remote',fetchRaw:async()=>{calls++;return response},tryGetSecurityDerivedAesKeyBase64:async()=>null,isSecurityEncryptedEnvelope:()=>false};`:a.path.includes('private-native')?`export const mobileNativeRuntimeBridge=()=>null;export const isPrivateNativeRuntimeView=()=>false;`:a.path.includes('symmetricCrypto')?`export const decryptBody=async x=>x,encryptBody=async x=>x,hasCryptoKey=async()=>false,isEncryptedPayload=()=>false;`:`export const getPublicChatAuthSessionId=()=>null;`}));
 }}]});
 const m=new Module(source,module);m.filename=source;m.paths=module.paths;m._compile(result.outputFiles[0].text,source);return m.exports;
}
test('empty or heartbeat-only model streams produce one visible terminal event without resending',async()=>{
 const api=await load();
 for(const body of ['',': heartbeat\n\n']){api.setResponse(new Response(body,{headers:{'content-type':'text/event-stream'}}));const events=[];await api.streamProviderInvocation({employeeId:'root-agent',deviceId:'agle',body:{query:'Hi'},onEvent:e=>events.push(e)});assert.equal(api.calls,1);assert.equal(events.length,1);assert.equal(events[0].type,'error');assert.match(events[0].error,/ended without returning a response/);}
});
test('valid model events pass through and user cancellation is not reported as failure',async()=>{
 const api=await load(),events=[];api.setResponse(new Response('data: {"type":"text_delta","delta":"Hi"}\n\n'));
 await api.streamProviderInvocation({employeeId:'root-agent',body:{query:'Hi'},onEvent:e=>events.push(e)});assert.deepEqual(events,[{type:'text_delta',delta:'Hi'}]);
 const controller=new AbortController();controller.abort();api.setResponse(new Response(''));const cancelled=[];
 await api.streamProviderInvocation({employeeId:'root-agent',body:{query:'Hi'},signal:controller.signal,onEvent:e=>cancelled.push(e)});assert.equal(cancelled.length,0);
});
