const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { transformSync } = require('esbuild');
function load(file) {
  const module = { exports: {} };
  vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname, file), 'utf8'), { loader: 'ts', format: 'cjs' }).code,
    { module, exports: module.exports, AbortController });
  return module.exports;
}
const { LocalSpeechPlayback, hasCustomSpeechEndpoints } = load('localSpeechVoice.ts');

test('custom speech requires both selected endpoints with the right capabilities', () => {
  const settings = { sttProvider: 'custom', ttsProvider: 'custom', sttEndpointId: 'speech', ttsEndpointId: 'speech',
    customEndpoints: [{ id: 'speech', capabilities: ['stt', 'tts'] }] };
  assert.equal(hasCustomSpeechEndpoints(settings), true);
  assert.equal(hasCustomSpeechEndpoints({ ...settings, sttProvider: 'cartesia' }), false);
  assert.equal(hasCustomSpeechEndpoints({ ...settings, ttsEndpointId: 'missing' }), false);
  assert.equal(hasCustomSpeechEndpoints({ ...settings, customEndpoints: [{ id: 'speech', capabilities: ['tts'] }] }), false);
});

test('cancellation drops delayed synthesis and queued speech; new speech can start immediately', async () => {
  let complete; const played = [], requested = [], errors = [];
  const queue = new LocalSpeechPlayback({
    synthesize: (text, signal) => { requested.push({ text, signal }); return text === 'old' ? new Promise(r => complete = r) : Promise.resolve(text); },
    play: async audio => { played.push(audio); }, stop() {}, error: error => errors.push(error),
  });
  queue.speak('old'); queue.speak('obsolete');
  await new Promise(setImmediate);
  queue.stop(); queue.speak('new');
  await new Promise(setImmediate);
  complete('late audio');
  await new Promise(setImmediate);
  assert.equal(requested[0].signal.aborted, true);
  assert.deepEqual(requested.map(r => r.text), ['old', 'new']);
  assert.deepEqual(played, ['new']);
  assert.deepEqual(errors, []);
});

test('speech playback is serial and synthesis failures are reported without killing the queue', async () => {
  const events = [];
  const queue = new LocalSpeechPlayback({
    synthesize: async text => { events.push(`synthesize:${text}`); if (text === 'bad') throw Error('offline'); return text; },
    play: async text => { events.push(`play:${text}`); }, stop() {}, error: error => events.push(error.message),
  });
  queue.speak('first'); queue.speak('bad'); queue.speak('last');
  await new Promise(setImmediate);
  assert.deepEqual(events, ['synthesize:first', 'play:first', 'synthesize:bad', 'offline', 'synthesize:last', 'play:last']);
});

test('native and local capture transfer ownership without stale cleanup stopping the new owner', () => {
  const { claimVoiceCapture, releaseVoiceCapture } = load('voiceCaptureOwner.ts');
  const stopped = [];
  const first = () => stopped.push('native'), second = () => stopped.push('local');
  claimVoiceCapture(first); claimVoiceCapture(second); releaseVoiceCapture(first);
  claimVoiceCapture(first);
  assert.deepEqual(stopped, ['native', 'local']);
  releaseVoiceCapture(first);
});
