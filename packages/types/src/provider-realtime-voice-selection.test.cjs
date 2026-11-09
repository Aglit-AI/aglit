const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const { transformSync } = require('esbuild');
const output = { exports: {} };
vm.runInNewContext(transformSync(fs.readFileSync(require('node:path').join(__dirname, 'realtime-voice-selection.ts'), 'utf8'),
  { loader: 'ts', format: 'cjs' }).code, { module: output, exports: output.exports });
const { selectProviderRealtimeVoice: select, GROK_REALTIME_VOICES: voices } = output.exports;
for (const [provider, female, male] of [['grok','eve','rex'],['xai','eve','rex'],['codex','maple','breeze'],['gemini','Kore','Puck']]) {
  test(provider + ' uses its fixed pair from the gender flag', () => {
    for (const realtimeVoice of [...voices, 'juniper', 'unsupported']) {
      assert.equal(select({chatProvider:provider,voiceGender:'female',realtimeVoice}).voice,female);
      assert.equal(select({chatProvider:provider,voiceGender:'male',realtimeVoice}).voice,male);
    }
    assert.equal(select({chatProvider:provider}).voice,female);
  });
}
test('invalid gender is rejected before voice starts', () => {
  assert.throws(() => select({chatProvider:'grok',voiceGender:'unknown'}),/gender is invalid/);
});
test('profile persistence stores only canonical gender and removes vendor IDs', () => {
  const { normalizeEmployeeVoiceSettings: normalize } = output.exports;
  for (const [old, canonical] of [['feminine','female'],['masculine','male'],['female','female'],['male','male']]) {
    const result = normalize({voiceGender:old,realtimeVoice:'leo',ttsVoice:'custom-id',chatProvider:'grok'});
    assert.equal(result.voiceGender,canonical);
    assert.equal(result.chatProvider,'grok');
    assert.equal(Object.hasOwn(result,'realtimeVoice'),false);
    assert.equal(Object.hasOwn(result,'ttsVoice'),false);
    assert.equal(normalize(result).voiceGender,canonical);
  }
  assert.equal(normalize({realtimeVoice:'rex'}).voiceGender,'male');
  assert.equal(normalize({realtimeVoice:'eve'}).voiceGender,'female');
});
test('legacy gender flags still resolve to the matching provider pair', () => {
  assert.equal(select({chatProvider:'grok',voiceGender:'masculine'}).voice,'rex');
  assert.equal(select({chatProvider:'grok',voiceGender:'feminine'}).voice,'eve');
});
