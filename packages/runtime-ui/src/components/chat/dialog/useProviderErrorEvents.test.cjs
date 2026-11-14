const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),Module=require('node:module');
const {build}=require('esbuild'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
const source=path.join(__dirname,'useProviderErrorEvents.ts');
async function loadHook(){
 const result=await build({entryPoints:[source],bundle:true,platform:'node',format:'cjs',write:false,external:['react'],plugins:[{name:'bounded-store-fixtures',setup(b){
  b.onResolve({filter:/sessionConversationStore$|voiceSessionStore$|^@aglit-ai\/types$/},a=>({path:a.path,namespace:'fixture'}));
  b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:a.path==='@aglit-ai/types'?`exports.normalizeProviderInput=x=>x||null;exports.providerDisplayLabel=x=>x;`:`const state={messages:[],appendMessage:(id,m)=>state.messages.push(m),updateLastAssistantMessage:()=>{},setLastDialogContent:()=>{},setVoiceError:()=>{}};exports.${a.path.includes('voiceSession')?'useVoiceSessionStore':'useSessionConversationStore'}={getState:()=>state};`,loader:'js'}));
 }}]});
 const m=new Module(source,module);m.filename=source;m.paths=module.paths;m._compile(result.outputFiles[0].text,source);return m.exports.useProviderErrorEvents;
}
test('terminal SSE errors appear as assistant messages and stop waiting',async()=>{
 const useProviderErrorEvents=await loadHook();let session={id:'chat',messages:[{id:'user',role:'user',content:'Hi',timestamp:new Date(0)}]},loading=true,streaming=true;
 function Harness(){const refs={sessionEndedRef:{current:false},lastProviderErrorSignatureRef:{current:{}},streamingBufferRef:{current:''},syntheticFillerTextRef:{current:null}};
  const {handleProviderErrorEvent}=useProviderErrorEvents({currentSession:session,resolvedAgent:null,setCurrentSession:update=>{session=update(session)},setSlowTextFillerPending:()=>{},setSlowTextFillerText:()=>{},setStreamingOutput:()=>{},setLoading:x=>{loading=x},markSessionActive:(_,s)=>{streaming=s.isStreaming},info:()=>{},...refs});
  const event={type:'error',error:'Model gateway rejected the request',timestamp:new Date().toISOString()};
  assert.equal(handleProviderErrorEvent(event,'chat'),true);assert.equal(handleProviderErrorEvent(event,'chat'),true);
  return React.createElement('main',null,session.messages.filter(m=>m.role==='assistant').map(m=>React.createElement('p',{key:m.id},m.content)));
 }
 const html=renderToStaticMarkup(React.createElement(Harness));assert.match(html,/Model gateway rejected the request/);assert.equal(session.messages.filter(m=>m.role==='assistant').length,1);assert.equal(loading,false);assert.equal(streaming,false);
});

for (const event of [
 {type:'provider_error',message:'HTTP 503: Model connection unavailable'},
 {type:'provider_quota_exceeded',message:'HTTP 429: too many requests'},
]) test(`${event.type}: errors remain visible and stop streaming`,async()=>{
 const hook=await loadHook();let session={id:'chat',messages:[{id:'u',role:'user',content:'Continue',timestamp:new Date(0)}]},streaming=true,loading=true;
 const refs={sessionEndedRef:{current:false},lastProviderErrorSignatureRef:{current:{}},streamingBufferRef:{current:'partial'},syntheticFillerTextRef:{current:null}};
 function Harness(){const {handleProviderErrorEvent}=hook({currentSession:session,resolvedAgent:null,setCurrentSession:update=>session=update(session),setSlowTextFillerPending:()=>{},setSlowTextFillerText:()=>{},setStreamingOutput:()=>{},setLoading:v=>loading=v,markSessionActive:(_,s)=>streaming=s.isStreaming,info:()=>{},...refs});
  const error={...event,timestamp:new Date().toISOString()};handleProviderErrorEvent(error,'chat');handleProviderErrorEvent(error,'chat');return null;}
 renderToStaticMarkup(React.createElement(Harness));
 const errors=session.messages.filter(m=>m.metadata?.providerEventType);
 assert.equal(errors.length,1);assert.match(errors[0].content,/503|429/);assert.notEqual(errors[0].metadata.hiddenFromMainChat,true);
 assert.equal(streaming,false);assert.equal(loading,false);assert.equal(refs.sessionEndedRef.current,true);
});

for (const message of [undefined, '']) test('structured provider error remains actionable with '+JSON.stringify(message)+' message',async()=>{
 const hook=await loadHook();let session={id:'chat',messages:[{id:'u',role:'user',content:'Continue',timestamp:new Date(0)}]};
 function Harness(){const {handleProviderErrorEvent}=hook({currentSession:session,resolvedAgent:null,setCurrentSession:update=>session=update(session),setSlowTextFillerPending:()=>{},setSlowTextFillerText:()=>{},setStreamingOutput:()=>{},setLoading:()=>{},markSessionActive:()=>{},info:()=>{},sessionEndedRef:{current:false},lastProviderErrorSignatureRef:{current:{}},streamingBufferRef:{current:''},syntheticFillerTextRef:{current:null}});
  handleProviderErrorEvent({type:'error',provider:'codex',message,error:{message:'Selected model connection is unavailable. Reconnect the selected provider.'},timestamp:new Date().toISOString()},'chat');return null;}
 renderToStaticMarkup(React.createElement(Harness));
 assert.equal(session.messages.filter(m=>m.role==='assistant').length,1);
 assert.match(session.messages.at(-1).content,/Selected model connection is unavailable/);
 assert.doesNotMatch(session.messages.at(-1).content,/stopped responding/);
});

test('structured authentication status reaches the existing account recovery handoff',async()=>{
 const hook=await loadHook();let session={id:'chat',messages:[{id:'u',role:'user',content:'Continue',timestamp:new Date(0)}]},handoff;
 function Harness(){const {handleProviderErrorEvent}=hook({currentSession:session,resolvedAgent:null,onProviderAuthRequired:value=>handoff=value,setCurrentSession:update=>session=update(session),setSlowTextFillerPending:()=>{},setSlowTextFillerText:()=>{},setStreamingOutput:()=>{},setLoading:()=>{},markSessionActive:()=>{},info:()=>{},sessionEndedRef:{current:false},lastProviderErrorSignatureRef:{current:{}},streamingBufferRef:{current:''},syntheticFillerTextRef:{current:null}});
  handleProviderErrorEvent({type:'error',provider:'codex',error:{status:401,message:'The selected account session is not valid.'},timestamp:new Date().toISOString()},'chat');return null;}
 renderToStaticMarkup(React.createElement(Harness));
 assert.equal(handoff.sessionId,'chat');assert.equal(handoff.retryMessage,'Continue');
 assert.match(session.messages.at(-1).content,/Account verification required/);
});
