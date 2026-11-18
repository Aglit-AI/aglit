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

test('native speaking follows received audio through transcript completion and silence',async()=>{
 const events=[],intervals=[];let now=1000,level=0;
 const module={exports:{}};
 vm.runInNewContext(source,{module,exports:module.exports,AbortController,console,Date:{now:()=>now},setTimeout:()=>0,clearTimeout:()=>{},setInterval:fn=>{intervals.push(fn);return 1;},clearInterval:()=>{}});
 const channel={readyState:'open',close(){},send(){}};
 const peer={addTrack(){},createDataChannel:()=>channel,createOffer:async()=>({type:'offer',sdp:'offer'}),setLocalDescription:async()=>{},setRemoteDescription:async()=>{},close(){},getReceivers:()=>[],getStats:async()=>({forEach:fn=>fn({type:'inbound-rtp',kind:'audio',audioLevel:level})})};
 const session=new module.exports.RealtimeVoiceSession(event=>events.push(event),{nativeConversation:true,capture:async()=>({getTracks:()=>[{stop(){}}]}),createPeer:()=>peer,createOutput:()=>({pause(){},remove(){},setStream(){},play:async()=>{}}),answerOffer:async()=>({sdp:'answer'})});
 await session.start();
 const sample=async()=>{intervals[0]();await new Promise(resolve=>setImmediate(resolve));};
 const speaking=()=>events.filter(event=>event.type==='speaking').map(event=>event.active);
 await sample();assert.deepEqual(speaking(),[]);
 level=.1;await sample();assert.deepEqual(speaking(),[true]);
 channel.onmessage({data:JSON.stringify({type:'turn.done',turn:{role:'assistant'}})});
 assert.deepEqual(speaking(),[true]);
 level=0;now+=200;await sample();assert.deepEqual(speaking(),[true]);
 now+=300;await sample();assert.deepEqual(speaking(),[true,false]);
 level=.2;await sample();session.stop();assert.deepEqual(speaking(),[true,false,true,false]);
});


test('voice sends the gathered SDP in the one-shot offer', async () => {
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module, exports: module.exports, AbortController, console,
    setTimeout, clearTimeout, setInterval, clearInterval,
  });
  const peer = {
    iceGatheringState: 'gathering',
    localDescription: { type: 'offer', sdp: 'initial offer' },
    addTrack() {},
    createDataChannel: () => ({ readyState: 'connecting', close() {}, send() {} }),
    createOffer: async () => ({ type: 'offer', sdp: 'initial offer' }),
    setLocalDescription: async () => {},
    setRemoteDescription: async () => {},
    getReceivers: () => [],
    getStats: async () => new Map(),
    close() {},
  };
  const offers = [];
  const session = new module.exports.RealtimeVoiceSession(() => {}, {
    nativeConversation: true,
    capture: async () => ({ getTracks: () => [{ stop() {} }] }),
    createPeer: () => peer,
    createOutput: () => ({ pause() {}, remove() {}, setStream() {}, play: async () => {} }),
    answerOffer: async sdp => { offers.push(sdp); return { sdp: 'answer' }; },
  });
  try {
    const started = session.start();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(offers, []);
    peer.localDescription = { type: 'offer', sdp: 'offer with ICE candidates' };
    peer.iceGatheringState = 'complete';
    peer.onicegatheringstatechange();
    await started;
    assert.deepEqual(offers, ['offer with ICE candidates']);
  } finally {
    session.stop();
  }
});
