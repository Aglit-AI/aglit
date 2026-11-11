const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),Module=require('node:module'),{build,transformSync}=require('esbuild'),fs=require('node:fs'),{EventEmitter}=require('node:events');
async function load(){
 const source=path.join(__dirname,'useProviderInvocationStream.ts');
 const result=await build({stdin:{contents:`export {streamProviderInvocation,ProviderInvocationHttpError} from ${JSON.stringify(source)}; export {setResponse,setContext,calls} from 'fixture-runtime';`,resolveDir:__dirname,loader:'ts'},bundle:true,platform:'node',format:'cjs',write:false,plugins:[{name:'stream-transport-fixtures',setup(b){
 b.onResolve({filter:/api\/runtime-api$|^fixture-runtime$/},()=>({path:'runtime',namespace:'fixture'}));
 b.onResolve({filter:/private-native-runtime$|config\/api$|symmetricCrypto$/},a=>({path:a.path,namespace:'fixture'}));
 b.onLoad({filter:/.*/,namespace:'fixture'},a=>({loader:'js',contents:a.path==='runtime'?`let response,context='remote';export let calls=0;export const setResponse=r=>{response=r;calls=0};export const setContext=c=>context=c;export const runtimeAPI={getContext:()=>context,fetchRaw:async()=>{calls++;return response},tryGetSecurityDerivedAesKeyBase64:async()=>null,isSecurityEncryptedEnvelope:()=>false};`:a.path.includes('private-native')?`export const mobileNativeRuntimeBridge=()=>null;export const isPrivateNativeRuntimeView=()=>false;`:a.path.includes('symmetricCrypto')?`export const decryptBody=async x=>x,encryptBody=async x=>x,hasCryptoKey=async()=>false,isEncryptedPayload=()=>false;`:`export const getPublicChatAuthSessionId=()=>null;`}));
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

test('desktop follow-up negotiates SSE and delivers events through the actual native bridge', async t => {
 const desktop=path.resolve(__dirname,'../../../desktop-app');
 const main=fs.readFileSync(path.join(desktop,'electron/main.ts'),'utf8');
 const router=fs.readFileSync(path.join(desktop,'api/src/routers/chats-router.ts'),'utf8');
 const bridgeStart=main.indexOf("ipcMain.removeHandler('provider-invocations:stream');");
 const bridgeEnd=main.indexOf('// Renderer receives SSE bytes',bridgeStart);
 const routeStart=router.indexOf('const providerStreamAliasHandler =');
 const routeEnd=router.indexOf('// Register all routes',routeStart);
 assert.ok(bridgeStart>=0&&bridgeEnd>bridgeStart&&routeStart>=0&&routeEnd>routeStart);
 const compile=(source,...parameters)=>new Function(...parameters,transformSync(source,{loader:'ts'}).code);
 const accepted=[];
 const route=compile(router.slice(routeStart,routeEnd)+'\nreturn providerStreamAliasHandler;',
  'decryptRemoteAccessBodyIfNeeded','applyRemoteSseHeaders','wrapRemoteSseWrite','executeInvocationHandler','BaseRouter'
 )(()=>true,()=>{},()=>{},async(req,res)=>{
  accepted.push({sessionId:req.body.sessionId,turnId:req.body.queuedMessageId});
  res.write('data: {"type":"text_delta","delta":"hello"}\n');
  res.end();
 },{createStaticMockResponse(){throw Error('Native chat selected the asynchronous JSON route');}});
 const handlers=new Map(),listeners=new Map(),frame={send:(id,event)=>listeners.get(id)?.(event)};
 let routeResult=route,cleanup=0;
 compile(main.slice(bridgeStart,bridgeEnd),
  'ipcMain','RouteRegistry','EventEmitter','isOwnedLocalProductFrame','activeProviderInvocationStreams',
  'ensureProviderInvocationDestroyHandler','getLocalSdkAuthorizationHeaders','hasValidLocalSdkHttpAuthorization',
  'markAuthenticatedLocalSdkRequest','console'
 )({removeHandler:id=>handlers.delete(id),handle:(id,fn)=>handlers.set(id,fn)},
   {getInstance:()=>({getRouteWithParams:()=>({route:{handler:(req,res)=>routeResult(req,res)}})})},
   EventEmitter,()=>true,new Map(),()=>{},()=>({authorization:'test'}),()=>true,()=>{},{log(){},warn(){},error(){}});
 const originalWindow=global.window;
 t.after(()=>{if(originalWindow===undefined)delete global.window;else global.window=originalWindow;});
 global.window={electronAPI:{agentSessions:{
  onExecuteOneShotStream(id,cb){listeners.set(id,cb);return()=>listeners.delete(id);},
  executeOneShot:body=>handlers.get('provider-invocations:stream')({sender:{id:1},senderFrame:frame},body),
  removeExecuteOneShotListeners(id){listeners.delete(id);cleanup++;},
  cancelExecuteOneShot(){},
 }}};
 const api=await load();
 api.setContext('desktop');
 const events=[],options={employeeId:'employee',body:{query:'Hi',sessionId:'existing',queuedMessageId:'original-turn'},onEvent:event=>events.push(event)};
 await api.streamProviderInvocation(options);
 assert.deepEqual(accepted,[{sessionId:'existing',turnId:'original-turn'}]);
 assert.deepEqual(events,[{type:'text_delta',delta:'hello'}]);

 routeResult=async(_req,res)=>res.status(400).json({error:'Rejected request'});
 await assert.rejects(api.streamProviderInvocation(options),error=>error instanceof api.ProviderInvocationHttpError&&error.status===400);
 assert.equal(events.length,1);

 routeResult=async(_req,res)=>res.end();
 await api.streamProviderInvocation(options);
 assert.equal(events.length,2);
 assert.match(events[1].error,/ended without returning a response/);
 assert.equal(cleanup,3);
 assert.equal(listeners.size,0);
});
