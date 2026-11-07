const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const esbuild = require('esbuild');
function source(relative) {
  const entry = path.resolve(__dirname, relative);
  const result = esbuild.buildSync({ entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', write: false });
  const module = { exports: {} };
  vm.runInNewContext(result.outputFiles[0].text, { module, exports: module.exports, require: createRequire(entry), structuredClone, console }, { filename: entry });
  return module.exports;
}
const persona = source('./employee-persona-defaults.ts');
const avatar = source('./storybook-avatar.ts');
const voice = source('./realtime-voice-selection.ts');
const names = source('../../host-setup-shared/src/contracts/customer-employee-name.ts');
test('generated masculine and feminine names select matching default avatars and Codex voices', () => {
  for (const gender of ['masculine', 'feminine']) {
    for (let index = 0; index < 100; index++) {
      const name = names.createCustomerEmployeeName(gender);
      assert.equal(persona.generatedEmployeeVoiceGender(name), gender);
      const settings = avatar.defaultStorybookForEmployee(name);
      assert.equal(settings.avatar.url, gender === 'feminine' ? '/models/lucas-female-idle-v1.gif' : '/models/lucas-transparent-idle-v2.gif');
      assert.equal(voice.selectEmployeeRealtimeVoice({voiceGender: gender}, voice.OPENAI_CODEX_REALTIME_VOICE_CATALOG).voice, gender === 'feminine' ? 'juniper' : 'cove');
      assert.ok(settings.avatar.mouth);
    }
  }
});
test('explicit voice gender wins over a generated name', () => {
  assert.equal(avatar.defaultStorybookForEmployee('Lucas', 'feminine').avatar.url, '/models/lucas-female-idle-v1.gif');
  assert.equal(voice.selectEmployeeRealtimeVoice({voiceGender:'feminine', realtimeVoice:'cove'}, voice.OPENAI_CODEX_REALTIME_VOICE_CATALOG).voice, 'cove');
});
test('custom names are not assigned a gender', () => {
  assert.equal(persona.generatedEmployeeVoiceGender('Custom Developer'), undefined);
  assert.equal(persona.generatedEmployeeVoiceGender(''), undefined);
});
test('default settings are independent and include a Happy motion', () => {
  const first = avatar.defaultStorybookForEmployee('Luna');
  const second = avatar.defaultStorybookForEmployee('Luna');
  first.background.color = '#000000'; first.actions.length = 0;
  assert.equal(second.background.url, '/models/lucas-office-v1.png');
  assert.equal(second.actions[0].name, 'Happy');
  assert.equal(second.actions[0].motion, 'bounce');
});
test('speech mouth moves over time and closes when output stops', () => {
  const frames = Array.from({length:60}, (_, i) => avatar.mouthEnvelope(true, null, i / 60));
  assert.ok(Math.max(...frames) > .5);
  assert.ok(Math.min(...frames) < .05);
  assert.ok(new Set(frames).size > 20);
  for (const level of [null, 0, .2, 1]) assert.equal(avatar.mouthEnvelope(false, level, 1), 0);
});
test('mouth follows output amplitude, clamps levels, and remains silent at zero output', () => {
  assert.equal(avatar.mouthEnvelope(true, 0, 1), 0);
  assert.ok(avatar.mouthEnvelope(true, .2, 1) >= 0 && avatar.mouthEnvelope(true, .2, 1) <= .6 + 1e-9);
  assert.ok(avatar.mouthEnvelope(true, 1, 1) >= 0 && avatar.mouthEnvelope(true, 1, 1) <= 1);
  assert.equal(avatar.mouthEnvelope(true, -1, 1), 0);
});


test('new profile defaults persist name-aligned voice and preserve explicit overrides', () => {
  assert.equal(persona.withEmployeeVoiceDefaults('Lucas', {}).voiceGender, 'masculine');
  assert.equal(persona.withEmployeeVoiceDefaults('Lucas', {}).realtimeVoice, 'cove');
  assert.equal(persona.withEmployeeVoiceDefaults('Luna', {}).voiceGender, 'feminine');
  assert.equal(persona.withEmployeeVoiceDefaults('Luna', {}).realtimeVoice, 'juniper');
  assert.equal(persona.withEmployeeVoiceDefaults('Lucas', {realtimeVoice:'juniper'}).realtimeVoice, 'juniper');
  assert.equal(persona.withEmployeeVoiceDefaults('Lucas', {ttsVoice:'explicit-legacy'}).ttsVoice, 'explicit-legacy');
  assert.equal(persona.withEmployeeVoiceDefaults('Custom name', {}).voiceGender, undefined);
});
test('ordinary new-agent names come from the same persona catalog', () => {
  for(const gender of ['masculine','feminine'])for(let i=0;i<100;i++)
    assert.equal(persona.generatedEmployeeVoiceGender(persona.generateEmployeeName(gender)),gender);
});


test('steady speech amplitude articulates and smoothing is stable across frame rates', () => {
  const frames=Array.from({length:120},(_,i)=>avatar.mouthEnvelope(true,.2,i/60));
  assert.ok(Math.max(...frames)-Math.min(...frames)>.4);
  let fast=0,slow=0;
  for(let i=0;i<60;i++)fast=avatar.smoothMouthOpening(fast,1,1/60);
  for(let i=0;i<30;i++)slow=avatar.smoothMouthOpening(slow,1,1/30);
  assert.ok(Math.abs(fast-slow)<1e-6);
  let closing=1;
  for(let i=0;i<24;i++)closing=avatar.smoothMouthOpening(closing,0,1/60);
  assert.equal(closing,0);
  assert.equal(avatar.mouthEnvelope(false,1,1),0);
});

test('untouched custom-name voice matches male storybook fallback; saved choices remain authoritative',()=>{
 for(const [name,expected] of [['Agle','cove'],['Lucas','cove'],['Luna','juniper']]){
  const settings=avatar.withStorybookVoiceDefaults(name,{});
  assert.equal(voice.selectEmployeeRealtimeVoice(settings,voice.OPENAI_CODEX_REALTIME_VOICE_CATALOG).voice,expected);
 }
 for(const saved of [{realtimeVoice:'juniper'},{voiceGender:'feminine'},{ttsVoice:voice.CARTESIA_VOICE_AGENT_VOICE_IDS.feminine}]){
  const settings=avatar.withStorybookVoiceDefaults('Lucas',saved);
  assert.equal(voice.selectEmployeeRealtimeVoice(settings,voice.OPENAI_CODEX_REALTIME_VOICE_CATALOG).voice,'juniper');
 }
});
