const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),ts=require('typescript');
const source=ts.transpileModule(fs.readFileSync(path.join(__dirname,'realtime-voice-session.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
for (const nativeConversation of [false,true]) test(`voice negotiation is bounded and releases capture (native=${nativeConversation})`,async()=>{
 const timers=[],events=[];let stopped=0;const module={exports:{}};
 vm.runInNewContext(source,{module,exports:module.exports,AbortController,console,setTimeout:(fn,ms)=>{const timer={fn,ms};timers.push(timer);return timer;},clearTimeout:()=>{},setInterval:()=>0,clearInterval:()=>{}});
 const peer={addTrack(){},createDataChannel:()=>({readyState:'connecting',close(){},send(){}}),createOffer:()=>new Promise(()=>{}),close(){},getReceivers:()=>[]};
 const session=new module.exports.RealtimeVoiceSession(event=>events.push(event),{nativeConversation,capture:async()=>({getTracks:()=>[{stop(){stopped++;}}]}),createPeer:()=>peer,createOutput:()=>({pause(){},remove(){},setStream(){},play:async()=>{}})});
 void session.start();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(timers[0].ms,nativeConversation?60000:20000);timers[0].fn();
 assert.equal(stopped,1);assert.equal(events.filter(e=>e.type==='error').length,1);
 session.stop();assert.equal(stopped,1);
});
