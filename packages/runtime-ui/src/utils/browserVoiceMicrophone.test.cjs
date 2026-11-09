const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const moduleUnderTest = {exports:{}};
vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname,'browserVoiceMicrophone.ts'),'utf8'),{loader:'ts',format:'cjs',target:'es2022'}).code,{module:moduleUnderTest,exports:moduleUnderTest.exports,setTimeout,clearTimeout});
const {captureVoiceMicrophone,VoiceMicrophoneError} = moduleUnderTest.exports;
test('page policy failure is detected before capture without weakening that policy', async () => {
 let captures=0;
 await assert.rejects(captureVoiceMicrophone({audio:true},{secureContext:true,microphoneAllowed:()=>false,capture:async()=>{captures++}}), e=>e instanceof VoiceMicrophoneError&&e.code==='page-policy');
 assert.equal(captures,0);
});
test('insecure and unsupported contexts fail before touching microphone hardware', async () => {
 await assert.rejects(captureVoiceMicrophone({audio:true},{secureContext:false}),e=>e.code==='insecure-context');
 await assert.rejects(captureVoiceMicrophone({audio:true},{secureContext:true}),e=>e.code==='unsupported-browser');
});
test('successful capture preserves requested device and invokes capture before any async boundary', async () => {
 const constraints={audio:{deviceId:{ideal:'chosen-mic'},echoCancellation:true}}, stream={getTracks:()=>[]}; let called=false;
 const pending=captureVoiceMicrophone(constraints,{secureContext:true,capture:async actual=>{called=true;assert.equal(actual,constraints);return stream}});
 assert.equal(called,true);
 assert.equal(await pending,stream);
});
test('denied access is not retried or mislabeled as an authentication failure', async () => {
 let calls=0;const denied=Object.assign(new Error('Permission denied'),{name:'NotAllowedError'});
 await assert.rejects(captureVoiceMicrophone({audio:true},{secureContext:true,capture:async()=>{calls++;throw denied}}),e=>e.code==='access-denied'&&e.cause===denied&&/browser or operating system/.test(e.message));
 assert.equal(calls,1);
});
test('missing or busy hardware has a distinct actionable error', async () => {
 for(const [name,code] of [['NotFoundError','no-device'],['NotReadableError','device-unavailable']]){
  await assert.rejects(captureVoiceMicrophone({audio:true},{secureContext:true,capture:async()=>{throw {name}}}),e=>e.code===code);
 }
});
test('unknown capture failures are preserved', async () => {
 const cause=new Error('Unexpected capture failure');
 await assert.rejects(captureVoiceMicrophone({audio:true},{secureContext:true,capture:async()=>{throw cause}}),e=>e===cause);
});

test('an unresolved browser permission request times out without retrying capture',async()=>{
 let calls=0;
 await assert.rejects(captureVoiceMicrophone({audio:true},{secureContext:true,captureTimeoutMs:5,capture:()=>{calls++;return new Promise(()=>{});}}),e=>e.code==='access-pending');
 assert.equal(calls,1);
});
test('a microphone granted after timeout is immediately released',async()=>{
 let resolve,stops=0;const pending=captureVoiceMicrophone({audio:true},{secureContext:true,captureTimeoutMs:5,capture:()=>new Promise(done=>{resolve=done;})});
 await assert.rejects(pending,e=>e.code==='access-pending');resolve({getTracks:()=>[{stop:()=>stops++}]});await Promise.resolve();await Promise.resolve();assert.equal(stops,1);
});
