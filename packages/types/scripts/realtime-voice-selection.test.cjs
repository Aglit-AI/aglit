const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  selectEmployeeRealtimeVoice,
  CARTESIA_VOICE_AGENT_VOICE_IDS,
} = require('../src/realtime-voice-selection.ts');

// Capability fixtures exercise selection without claiming a private protocol voice works.
const catalog = {
  supported: ['verified-neutral', 'verified-feminine', 'verified-masculine', 'verified-override'],
  neutral: 'verified-neutral',
  feminine: 'verified-feminine',
  masculine: 'verified-masculine',
};

test('configured genders select their verified voices; unset settings use neutral', () => {
  for (const gender of ['feminine', 'masculine']) {
    assert.deepEqual(selectEmployeeRealtimeVoice({ voiceGender: gender }, catalog), {
      voice: catalog[gender],
      source: 'configured-gender',
    });
  }
  for (const settings of [undefined, null, {}, { ttsVoice: '' }]) {
    assert.deepEqual(selectEmployeeRealtimeVoice(settings, catalog), {
      voice: catalog.neutral,
      source: 'neutral',
    });
  }
});

test('explicit supported preferences win over configured gender without mutating settings', () => {
  const settings = Object.freeze({
    voiceGender: 'masculine',
    realtimeVoice: ' verified-override ',
  });
  assert.deepEqual(selectEmployeeRealtimeVoice(settings, catalog), {
    voice: 'verified-override',
    source: 'explicit',
  });
  assert.equal(
    selectEmployeeRealtimeVoice({ voiceGender: 'feminine', ttsVoice: 'verified-override' }, catalog)
      .voice,
    'verified-override'
  );
});

test('legacy code-owned presets migrate by their declared mapping; canonical gender takes precedence', () => {
  for (const gender of ['feminine', 'masculine']) {
    assert.deepEqual(
      selectEmployeeRealtimeVoice({ ttsVoice: CARTESIA_VOICE_AGENT_VOICE_IDS[gender] }, catalog),
      {
        voice: catalog[gender],
        source: 'legacy-default',
      }
    );
  }
  assert.deepEqual(
    selectEmployeeRealtimeVoice(
      { voiceGender: 'masculine', ttsVoice: CARTESIA_VOICE_AGENT_VOICE_IDS.feminine },
      catalog
    ),
    {
      voice: catalog.masculine,
      source: 'configured-gender',
    }
  );
});

test('unsupported overrides and unverified defaults fail instead of silently changing preference', () => {
  for (const settings of [{ realtimeVoice: 'unsupported' }, { ttsVoice: 'custom-legacy-id' }]) {
    assert.throws(() => selectEmployeeRealtimeVoice(settings, catalog), /not supported/);
  }
  assert.throws(
    () =>
      selectEmployeeRealtimeVoice(
        { voiceGender: 'feminine' },
        {
          ...catalog,
          supported: [catalog.neutral],
        }
      ),
    /not supported/
  );
  assert.throws(
    () => selectEmployeeRealtimeVoice({}, { ...catalog, neutral: 'unverified' }),
    /not supported/
  );
  assert.throws(
    () => selectEmployeeRealtimeVoice({ voiceGender: 'claimed-name' }, catalog),
    /invalid/
  );
});
