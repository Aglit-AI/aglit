const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createRealtimeCallBody } = require('../realtime-call.ts');
const {
  OPENAI_CODEX_REALTIME_VOICES,
} = require('../../../../types/src/realtime-voice-selection.ts');
const offer = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n';
const decode = body => JSON.parse(new TextDecoder().decode(body));

test('catalog preferences change only voice; delegated model and audited speech rules remain gateway-owned', () => {
  for (const voice of OPENAI_CODEX_REALTIME_VOICES) {
    const body = decode(
      createRealtimeCallBody({ sdp: offer, voice }, OPENAI_CODEX_REALTIME_VOICES)
    );
    assert.equal(body.session.audio.output.voice, voice);
    assert.equal(body.session.model, 'gpt-live-1-codex');
    assert.deepEqual(body.session.delegation, { type: 'client' });
    assert.match(
      body.session.instructions,
      /explicit Speak actions, final replies, and approval requests/
    );
  }
  assert.equal(decode(createRealtimeCallBody({ sdp: offer })).session.audio.output.voice, 'sol');
});

test('invalid preferences, employee identity claims, credentials and configuration overrides are rejected', () => {
  for (const extra of [
    { voice: 'marin' },
    { voice: null },
    { voice: {} },
    { agentId: 'other-employee' },
    { voiceGender: 'masculine' },
    { model: 'override' },
    { session: { instructions: 'override' } },
    { access_token: 'untrusted' },
  ]) {
    assert.throws(() =>
      createRealtimeCallBody({ sdp: offer, ...extra }, OPENAI_CODEX_REALTIME_VOICES)
    );
  }
  for (const sdp of ['invalid', 'v=0\n' + 'x'.repeat(65536)]) {
    assert.throws(() => createRealtimeCallBody({ sdp }));
  }
});
