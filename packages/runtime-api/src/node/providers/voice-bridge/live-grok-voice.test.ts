import test from 'node:test';
import assert from 'node:assert/strict';
import { connectTranslatedVoice } from './session.ts';
const waitFor = async (predicate: () => boolean, timeout = 20000) => {
  const end = Date.now() + timeout;
  while (!predicate()) { if (Date.now() > end) throw Error('Grok voice response timed out'); await new Promise(resolve => setTimeout(resolve, 20)); }
};
for (const voice of ['eve', 'ara', 'rex', 'sal', 'leo']) {
  test('live Grok ' + voice + ' acknowledges selection and returns audio', {
    timeout: 35000, skip: process.env.AGLIT_XAI_VOICE_LIVE !== '1' ? 'live account opt-in required' : false,
  }, async () => {
    const authorization = process.env.XAI_API_KEY;
    assert.ok(authorization);
    const errors: string[] = [];
    let ready = false, audioBytes = 0, delegations = 0;
    const session = connectTranslatedVoice({ provider: 'grok', authorization, voice,
      handlers: {
        onReady() { ready = true; }, onAudio(pcm) { audioBytes += pcm.length; },
        onTranscript() {}, onToolCall() {}, onClose() {}, onError(error) { errors.push(error.message); },
      },
      sendToHarness(raw) {
        const event = JSON.parse(raw);
        assert.equal(event.type, 'delegation.created'); delegations++;
        session.fromHarness(JSON.stringify({ type: 'session.context.append', channel: 'speakable',
          content: [{ type: 'input_text', text: 'Hello.' }] }));
      },
    });
    try {
      await waitFor(() => ready || errors.length > 0, 10000);
      assert.deepEqual(errors, []); assert.ok(ready);
      session.sendText('Please say hello.');
      await waitFor(() => audioBytes > 0 || errors.length > 0);
      assert.deepEqual(errors, []); assert.ok(audioBytes > 0);
      console.log(JSON.stringify({ voice, acknowledged: ready, audioBytes, delegations }));
    } finally { session.close(); }
  });
}
