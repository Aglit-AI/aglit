'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{transformSync}=require('esbuild');
function load(name,overrides={}) {
 const filename=path.join(__dirname,name),module={exports:{}};
 const code=transformSync(fs.readFileSync(filename,'utf8'),{loader:'ts',format:'cjs',target:'node20'}).code;
 new Function('require','module','exports',code)(name=>Object.hasOwn(overrides,name)?overrides[name]:require(name),module,module.exports);
 return module.exports;
}
const protocol=load('screen-control-audio-protocol.ts');
const {validateSystemAudioStart:start,validateSystemAudioRead:read,validateSystemAudioResponse:response}=protocol;
const target={sessionKey:'owned-session',displayId:23};
function packet(frames=960) {return {type:'audio',...target,format:'pcm_f32le',sampleRate:48000,channels:2,
 frames,data:Buffer.alloc(frames*8).toString('base64'),sequence:1,timestampUs:100000,droppedFrames:0};}

test('audio requests require an exact display and bounded owner/frame/time fields',()=>{
 start(target);assert.deepEqual(read({sessionKey:target.sessionKey}),{maxFrames:960,timeoutMs:100});
 for(const invalid of [{...target,target:'window'},{...target,displayId:0},{...target,displayId:2**32},
   {...target,sessionKey:''},{...target,sessionKey:'x'.repeat(129)}])assert.throws(()=>start(invalid));
 for(const invalid of [{sessionKey:'owned-session',maxFrames:4801},{sessionKey:'owned-session',maxFrames:0},
   {sessionKey:'owned-session',timeoutMs:1001},{sessionKey:'owned-session',maxFrames:1.2},
   {sessionKey:'owned-session',target:'window'}])assert.throws(()=>read(invalid));
});

test('audio packets bind exact owner/display, PCM byte counts and monotonic diagnostics',()=>{
 assert.equal(response(packet(4800),{...target,maxFrames:4800}).data.length,51200);
 assert.equal(response(packet(0),{...target,maxFrames:4800}).frames,0);
 for(const changed of [{sessionKey:'another'},{displayId:24},{format:'wav'},{sampleRate:44100},{channels:1},
   {frames:4801},{frames:960,data:'AAAA'},{data:'!'.repeat(51200)},{data:'A'.repeat(51201)},
   {sequence:0},{timestampUs:0},{droppedFrames:-1}])
   assert.throws(()=>response({...packet(),...changed},{...target,maxFrames:4800}));
 for(const previous of [{lastSequence:1},{lastTimestampUs:100001},{lastDroppedFrames:1}])
   assert.throws(()=>response(packet(),{...target,maxFrames:4800,...previous}));
});

function worker() {
 const {ScreenCaptureKitWorker}=load('screen-capture-kit-worker.ts',{
  sharp:()=>{throw Error('not used');},'../../utils/path-manager':{PathManager:{}},
  './screen-control-native':{verifyScreenControlExecutable:()=>{throw Error('native launch forbidden in protocol test');}},
  './screen-control-audio-protocol':protocol
 });
 const value=new ScreenCaptureKitWorker();
 value.ensureProcess=async()=>{};
 return value;
}
test('worker rejects legacy capability and never broadens an active audio target',async()=>{
 const value=worker(),commands=[];
 value.audioCommand=async command=>{commands.push(command);};
 await assert.rejects(()=>value.startSystemAudio(target),/unavailable/);
 assert.equal(commands.length,0);
 value.systemAudioVersion=1;
 await value.startSystemAudio(target);
 await assert.rejects(()=>value.startSystemAudio({...target,displayId:24}),/changing its target/);
 assert.equal(commands.length,1);
 await assert.rejects(()=>value.stopSystemAudio('another'),/owner differs/);
 await value.stopSystemAudio(target.sessionKey);
 assert.equal(commands[1].type,'audio_stop');
});

test('worker permits one pull and drops stale audio after native disconnect',async()=>{
 const value=worker();
 let deliver;
 value.systemAudioVersion=1;
 value.audioCommand=async command=>command.type==='audio_read'?new Promise(resolve=>{deliver=resolve;}):undefined;
 await value.startSystemAudio(target);
 const pending=value.readSystemAudio({sessionKey:target.sessionKey});
 await assert.rejects(()=>value.readSystemAudio({sessionKey:target.sessionKey}),/one system audio pull/);
 value.handleProcessExit();
 deliver(packet());
 await assert.rejects(()=>pending,/revoked/);
 await assert.rejects(()=>value.readSystemAudio({sessionKey:target.sessionKey}),/Owned system audio session/);
});

test('malformed native audio stops its owned session without replay',async()=>{
 const value=worker(),commands=[];
 value.systemAudioVersion=1;
 value.audioCommand=async command=>{commands.push(command.type);return command.type==='audio_read'?{...packet(),data:'AAAA'}:undefined;};
 await value.startSystemAudio(target);
 await assert.rejects(()=>value.readSystemAudio({sessionKey:target.sessionKey}),/PCM payload/);
 assert.deepEqual(commands,['audio_start','audio_read','audio_stop']);
 assert.equal(value.systemAudioSession,null);
});
