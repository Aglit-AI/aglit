const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { transformSync } = require('esbuild');
function load(file, imports) {
  const module = { exports: {} };
  vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname, file), 'utf8'), { loader: 'ts', format: 'cjs' }).code,
    { module, exports: module.exports, Buffer, Date, Math, process, console,
      require(id) { return id in imports ? imports[id] : require(id); } });
  return module.exports;
}
const endpoint = { id: 'local', name: 'Local', capabilities: ['tts', 'stt'], endpointUrl: 'http://127.0.0.1:8123', models: { stt: [{ id: 'whisper' }] } };
function recognizer(settings, transcribe) {
  return load('voice-stt-service.ts', {
    tsyringe: { container: { resolve: () => ({ getSettings: async () => ({ providerSettings: settings }) }) } },
    '../../utils/path-manager': { PathManager: { getUserDataPath: () => __dirname } },
    '../tool/first-party-providers/system/tools/custom-stt-bridge': {
      findCustomEndpoint: (endpoints, id) => endpoints?.find(e => e.id === id),
      endpointSupportsSTT: e => e.capabilities.includes('stt'), transcribeWithCustomEndpoint: transcribe,
    },
    './cartesia-speech-service': { CARTESIA_STT_MODEL: 'cloud', transcribeWithCartesia: () => { throw Error('cloud must not run'); } },
    './gibberish-filter': { filterGibberish: () => ({ isGibberish: false }) },
    './voice-utterance-completeness': { checkCompleteness: () => 'complete' },
  });
}
function speech() { const pcm = Buffer.alloc(32000); for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 10) * 10000), i * 2); return pcm; }
test('custom STT receives a valid WAV and its configured model instead of the cloud model', async () => {
  let request;
  const { voiceSTTService } = recognizer({ sttProvider: 'custom', sttEndpointId: 'local', sttModel: 'local-whisper', customEndpoints: [endpoint] },
    async (_endpoint, audio, options) => { request = { audio, options }; return { text: 'Hello' }; });
  assert.equal((await voiceSTTService.transcribe(speech(), { model: 'cloud-model' })).text, 'Hello');
  assert.equal(request.audio.toString('ascii', 0, 4), 'RIFF');
  assert.equal(request.audio.readUInt32LE(24), 16000);
  assert.equal(request.audio.readUInt32LE(40), request.audio.length - 44);
  assert.equal(request.options.modelId, 'local-whisper');
});
test('custom STT failures or missing configuration are returned without cloud fallback', async () => {
  for (const customEndpoints of [[endpoint], []]) {
    const { voiceSTTService } = recognizer({ sttProvider: 'custom', sttEndpointId: 'local', customEndpoints }, async () => ({ error: 'local unavailable' }));
    const result = await voiceSTTService.transcribe(speech());
    assert.equal(result.text, ''); assert.match(result.error, /local unavailable|custom STT endpoint/);
  }
});
