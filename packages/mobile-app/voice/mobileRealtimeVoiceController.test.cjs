const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, 'mobileRealtimeVoiceController.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const moduleExports = {};
vm.runInNewContext(outputText, { exports: moduleExports, require, AbortController });

test('native Voice starts with a stalled history reader and releases the call on End', async () => {
  const stages = [];
  const controller = new moduleExports.MobileRealtimeVoiceController({
    nativeConversation: true,
    createCall: () => ({
      start: async () => { stages.push('connect'); },
      stop: () => { stages.push('disconnect'); },
    }),
    readConversation: () => {
      assert.fail('Native Voice must start without a chat-history request');
    },
    startAudioSession: async scope => { stages.push(scope.title); },
    stopAudioSession: async () => { stages.push('release audio'); },
  });

  await controller.start({ employeeId: 'employee', sessionId: 'chat', deviceId: 'device', title: 'Agent' });
  await controller.stop();
  assert.deepEqual(stages, ['release audio', 'Agent', 'connect', 'disconnect', 'release audio']);
});
