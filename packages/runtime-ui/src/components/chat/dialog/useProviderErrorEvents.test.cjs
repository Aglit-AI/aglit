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
