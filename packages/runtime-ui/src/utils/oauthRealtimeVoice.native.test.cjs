const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const { transformSync } = require('esbuild');
const selection = { exports: {} };
vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname, '../../../types/src/realtime-voice-selection.ts'), 'utf8'), { loader: 'ts', format: 'cjs' }).code,
  { module: selection, exports: selection.exports });
function fixture(native, settings) {
  const calls = [];
  class Session {
    constructor(_emit, environment) { this.environment = environment; this.abort = new AbortController(); }
    async start() { await this.environment.capture({ audio: {} }); return this.environment.answerOffer('v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111', this.abort.signal); }
    stop() { this.abort.abort(); }
  }
  const module = { exports: {} };
  const imports = {
    '@aglit-ai/types': { ...selection.exports, RealtimeVoiceSession: Session },
    '@aglit-ai/public-api-client': { createPublicApiClient: () => ({ invoke: async () => { calls.push('public-gateway'); return { sdp: 'public-answer' }; } }) },
    '../config/api-auth-storage': { getRemotePublicApiAuthHeaders: () => ({}) },
    './devVoiceDiagnostics': { reportDevVoice: () => {} },
  };
  const browserGlobals = {
    window: { isSecureContext: true, aglitNativeRuntime: native, location: { origin: 'https://console.example' } },
    document: {},
    navigator: { mediaDevices: { getUserMedia: async () => ({}) } },
  };
  const microphone = { exports: {} };
  vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname, 'browserVoiceMicrophone.ts'), 'utf8'), { loader: 'ts', format: 'cjs' }).code,
    { module: microphone, exports: microphone.exports, setTimeout, clearTimeout, ...browserGlobals });
  imports['./browserVoiceMicrophone'] = microphone.exports;
  vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname, 'oauthRealtimeVoice.ts'), 'utf8'), { loader: 'ts', format: 'cjs' }).code,
    { module, exports: module.exports, require: name => imports[name], ...browserGlobals, crypto: { randomUUID: () => 'owned-call' } });
  return { voice: new module.exports.OAuthRealtimeVoice(() => {}, settings,
    native?.voice ? { employeeId: 'agent', sessionId: 'chat' } : undefined), calls };
}
test('on-device voice negotiates through its native Codex account without a public gateway session', async () => {
  const nativeCalls = [];
  const h = fixture({ voice: {
    answerOffer: async input => { nativeCalls.push(input); return { sdp: 'native-answer' }; },
    stop: async id => nativeCalls.push({ stopped: id }),
  } });
  assert.equal((await h.voice.start()).sdp, 'native-answer');
  assert.equal(nativeCalls[0].callId, 'owned-call');
  assert.equal(nativeCalls[0].voice, 'maple');
  assert.equal(nativeCalls[0].employeeId, 'agent');
  assert.equal(nativeCalls[0].sessionId, 'chat');
  assert.equal(h.calls.length, 0);
  h.voice.stop(); h.voice.stop();
  assert.equal(nativeCalls.filter(call => call.stopped).length, 1);
});
test('older mobile clients fail with an actionable update error rather than a public 401', async () => {
  const h = fixture({});
  await assert.rejects(h.voice.start(), /mobile update/);
  assert.equal(h.calls.length, 0);
  h.voice.stop();
});
test('browser voice retains its existing authenticated gateway', async () => {
  const h = fixture(undefined);
  assert.equal((await h.voice.start()).sdp, 'public-answer');
  assert.deepEqual(h.calls, ['public-gateway']);
  h.voice.stop();
});

test('native Grok negotiation uses Eve or Rex from the stored gender and ignores custom voice IDs', async () => {
  for (const [voiceGender, expected] of [['female','eve'],['male','rex']]) {
    const calls=[];
    const h=fixture({voice:{answerOffer:async input=>{calls.push(input);return {sdp:'answer'};},stop:async()=>{}}},
      {chatProvider:'grok',voiceGender,realtimeVoice:'cove'});
    await h.voice.start();assert.equal(calls[0].voice,expected);assert.equal(h.calls.length,0);h.voice.stop();
  }
});
