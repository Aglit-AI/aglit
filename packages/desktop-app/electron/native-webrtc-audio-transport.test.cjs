const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events'),ts=require('typescript');
function load(file, globals={}) {
  const exports={};
  const result=ts.transpileModule(fs.readFileSync(file,'utf8'),{reportDiagnostics:true,
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
  assert.equal((result.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);
  vm.runInNewContext(result.outputText,{exports,require,setTimeout,clearTimeout,console,...globals});
  return exports;
}
const target={sessionId:'rtc',chatSessionId:'chat',employeeId:'employee',streamId:'display-1',
  streamType:'desktop',displayId:1,captureSpeakerAudio:true};
const data=Buffer.alloc(8); data.writeFloatLE(.25,0);data.writeFloatLE(-.5,4);
const chunk={format:'pcm_f32le',sampleRate:48000,channels:2,frames:1,data:data.toString('base64'),sequence:1,timestampUs:1000,droppedFrames:0};
const audio=load(path.join(__dirname,'../../runtime-ui/src/components/chat/nativeScreenControlAudio.ts'),{atob});
assert.deepEqual(Array.from(audio.decodeScreenControlAudioChunk(chunk).samples),[.25,-.5]);
for(const bad of [{format:'pcm_s16le'},{sampleRate:44100},{channels:1},{frames:4801},{frames:-1},
  {data:'%'},{data:'AAAA'},{data:'A'.repeat(51204)},{sequence:-1},{timestampUs:NaN},{droppedFrames:-1}])
  assert.throws(()=>audio.decodeScreenControlAudioChunk({...chunk,...bad}));
assert.throws(()=>audio.decodeScreenControlAudioChunk(chunk,{sequence:1,timestampUs:1000}));
assert.throws(()=>audio.decodeScreenControlAudioChunk(chunk,{sequence:0,timestampUs:2000}));
const nan=Buffer.alloc(8);nan.writeFloatLE(NaN,0);
assert.throws(()=>audio.decodeScreenControlAudioChunk({...chunk,data:nan.toString('base64')}));
(async()=>{
  const {createNativeWebRtcAudioTransport}=load(path.join(__dirname,'native-webrtc-audio-transport.ts'));
  const transport=createNativeWebRtcAudioTransport(),sender=new EventEmitter(),frame={};
  const event={sender,senderFrame:frame},calls=[];
  const service={
    async startWebRtcSystemAudio(input){calls.push(['start',input]);},
    async readWebRtcSystemAudio(input){calls.push(['read',input]);return chunk;},
    async stopWebRtcSystemAudio(key){calls.push(['stop',key]);},
  };
  let checks=0;
  const authorize=()=>{checks++;};
  const started=await transport('audio-start',target,event,service,authorize);
  assert.equal(checks,2);
  await assert.rejects(transport('audio-start',target,event,service,()=>{}),/already in use/);
  assert.equal(calls.filter(x=>x[0]==='start').length,1,'second viewer cannot replace the active native audio owner');
  const leased={...target,audioCaptureId:started.audioCaptureId};
  await assert.rejects(transport('audio-read',leased,{sender,senderFrame:{}},service,authorize),/lease/);
  const result=await transport('audio-read',leased,event,service,authorize);
  assert.equal(result.audio,chunk);assert.equal(checks,4);
  assert.deepEqual({...calls.find(x=>x[0]==='read')[1]},{sessionKey:calls[0][1].sessionKey,maxFrames:4800,timeoutMs:1000});
  await assert.rejects(transport('audio-read',leased,event,service,()=>{throw Error('revoked');}),/revoked/);
  assert.equal(calls.at(-1)[0],'stop');
  await assert.rejects(transport('audio-read',leased,event,service,authorize),/lease/);
  const count=calls.length;
  await assert.rejects(transport('audio-start',{...target,streamType:'app'},event,service,authorize),/display/);
  assert.equal(calls.length,count,'window audio cannot widen to whole display');
  const next=await transport('audio-start',target,event,service,authorize);
  await transport('audio-stop',{...target,audioCaptureId:next.audioCaptureId},event,service,()=>{throw Error('must allow owned cleanup');});
  const oldService={...service,startWebRtcSystemAudio:async()=>{throw Error('System audio capability unavailable');}};
  await assert.rejects(transport('audio-start',target,event,oldService,authorize),/capability/);
  assert.equal(calls.at(-1)[0],'stop');
  let finishStart;
  const late=transport('audio-start',target,event,{...service,startWebRtcSystemAudio:()=>new Promise(r=>{finishStart=r;})},authorize);
  sender.emit('destroyed');finishStart();
  await assert.rejects(late,/closed/);
  assert.equal(sender.listenerCount('destroyed'),0);
  // A cold native start may outlive the 15s idle period; it is not idle yet.
  let clockMs=0, timerId=0;
  const timers=new Map();
  const fakeSetTimeout=(callback, delay)=>{
    const timer={id:++timerId,at:clockMs+delay,callback,unref(){}};
    timers.set(timer.id,timer);return timer;
  };
  const fakeClearTimeout=timer=>{if(timer)timers.delete(timer.id);};
  const advance=milliseconds=>{
    clockMs+=milliseconds;
    for(const timer of [...timers.values()])if(timer.at<=clockMs){
      timers.delete(timer.id);timer.callback();
    }
  };
  const delayedTransport=load(path.join(__dirname,'native-webrtc-audio-transport.ts'),{
    setTimeout:fakeSetTimeout,clearTimeout:fakeClearTimeout,
  }).createNativeWebRtcAudioTransport();
  let resolveColdStart, coldStops=0;
  const coldService={...service,
    startWebRtcSystemAudio:()=>new Promise(resolve=>{resolveColdStart=resolve;}),
    stopWebRtcSystemAudio:async()=>{coldStops++;},
  };
  const coldStart=delayedTransport('audio-start',target,event,coldService,authorize);
  advance(20000);
  assert.equal(coldStops,0,'startup beyond idle interval must retain the capture owner');
  assert.equal(timers.size,0,'idle expiry must not be armed before native startup completes');
  resolveColdStart();
  const coldLease=await coldStart;
  assert.equal(timers.size,1,'successful retained owner now starts idle expiry');
  advance(14999);assert.equal(coldStops,0);
  advance(1);assert.equal(coldStops,1);
  await assert.rejects(delayedTransport('audio-read',{...target,audioCaptureId:coldLease.audioCaptureId},event,coldService,authorize),/lease/);
  let stopCount=0,closed=0;
  const channelData=[],scheduled=[];
  class AudioContext {
    constructor(){this.currentTime=0;this.state='running';}
    async resume(){}
    async close(){closed++;}
    createMediaStreamDestination(){const track={readyState:'live',stop(){stopCount++;this.readyState='ended';}};
      return{stream:{getAudioTracks:()=>[track]}};}
    createBuffer(channels,frames){const arrays=[new Float32Array(frames),new Float32Array(frames)];channelData.push(arrays);
      return{getChannelData:i=>arrays[i],duration:frames/48000};}
    createBufferSource(){return{connect(){},disconnect(){},start(time){scheduled.push(time);},stop(){}};}
  }
  const playback=load(path.join(__dirname,'../../runtime-ui/src/components/chat/nativeScreenControlAudio.ts'),{atob,AudioContext,window:{setTimeout}});
  let reads=0, lateRead, unavailable=0;const operations=[];
  const capture=await playback.createScreenControlAudioTrack(async(channel,p)=>{
    operations.push(p.operation);
    if(p.operation==='audio-start')return{success:true,audioCaptureId:'capture'};
    if(p.operation==='audio-stop')return{success:true};
    if(++reads===1)return{success:true,audio:chunk};
    return new Promise(resolve=>{lateRead=resolve;});
  },target,()=>{unavailable++;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(channelData[0][0][0],.25);assert.equal(channelData[0][1][0],-.5);
  assert.equal(scheduled.length,1);
  capture.cleanup();capture.cleanup();
  lateRead({success:false,error:'lease closed'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(unavailable,0,'intentional teardown must not report an audio failure');
  assert.equal(closed,1);assert.equal(operations.filter(x=>x==='audio-stop').length,1);
  await assert.rejects(playback.createScreenControlAudioTrack(()=>{throw Error('must not invoke');},{...target,streamType:'app'},()=>{}),/display/);
  // A valid admitted display returns a live track without waiting for samples.
  let silentNow=0, resolveFirstSilentRead, silentReads=0, silentUnavailable=0;
  const silentTimers=[];
  class SilentDate extends Date {static now(){return silentNow;}}
  const silentPlayback=load(path.join(__dirname,'../../runtime-ui/src/components/chat/nativeScreenControlAudio.ts'),{
    atob,AudioContext,Date:SilentDate,window:{setTimeout:callback=>{silentTimers.push(callback);}},
  });
  const silentOperations=[];
  let startupDeadline;
  const silentCapture=await Promise.race([
    silentPlayback.createScreenControlAudioTrack(async(channel,p)=>{
      silentOperations.push(p.operation);
      if(p.operation==='audio-start')return{success:true,audioCaptureId:'silent'};
      if(p.operation==='audio-stop')return{success:true};
      if(++silentReads===1)return new Promise(resolve=>{resolveFirstSilentRead=resolve;});
      return{success:true,audio:{...chunk,frames:0,data:'',sequence:silentReads,timestampUs:1000+silentReads}};
    },target,()=>{silentUnavailable++;}),
    new Promise((resolve,reject)=>{startupDeadline=setTimeout(()=>reject(Error('silent startup waited for PCM')),1000);}),
  ]);
  clearTimeout(startupDeadline);
  assert.equal(silentCapture.track.readyState,'live');
  assert.equal(silentReads,1,'first pull can remain pending while the track is returned');
  const scheduledBeforeSilence=scheduled.length;
  resolveFirstSilentRead({success:true,audio:{...chunk,frames:0,data:''}});
  await new Promise(resolve=>setImmediate(resolve));
  for(let i=0;i<8;i++){
    silentNow+=10000;
    assert.equal(silentTimers.length,1,'silent pulls remain paced and bounded');
    silentTimers.shift()();
    await new Promise(resolve=>setImmediate(resolve));
  }
  assert.equal(silentCapture.track.readyState,'live','80 seconds of authorized silence is valid');
  assert.equal(silentUnavailable,0);
  assert.equal(silentOperations.includes('audio-stop'),false);
  assert.equal(scheduled.length,scheduledBeforeSilence,'zero frames must not allocate or schedule PCM nodes');
  silentCapture.cleanup();
  assert.equal(silentCapture.track.readyState,'ended');
  assert.equal(silentOperations.filter(x=>x==='audio-stop').length,1);
  for(const callback of silentTimers.splice(0))callback();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(silentUnavailable,0);
  console.log('PASS cold start beyond idle interval; post-start idle expiry; immediate silent track and paced zero-frame silence beyond 4 seconds');
  console.log('PASS native PCM: format/size/base64/finite samples/sequence/time validation; exact lease/frame admission, before-after pull checks, revocation, old helper, display-only scope, interrupted startup cleanup, stereo assembly and idempotent teardown');
})().catch(e=>{console.error(e);process.exitCode=1;});
