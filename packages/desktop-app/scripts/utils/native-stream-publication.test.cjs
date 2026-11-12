const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const esbuild = require('esbuild');

const source = fs.readFileSync(path.resolve(__dirname,
  '../../api/src/services/live-stream/live-stream-controller-service.ts'), 'utf8');
const compiled = esbuild.transformSync(source, { loader: 'ts', format: 'cjs',
  target: 'node22', tsconfigRaw: { compilerOptions: { experimentalDecorators: true } } });
const moduleFixture = { exports: {} };
vm.runInNewContext(compiled.code, { module: moduleFixture, exports: moduleFixture.exports,
  process, console, Buffer, setTimeout, clearTimeout,
  require: name => {
    if (['fs', 'os', 'path'].includes(name)) return require(name);
    if (name === 'tsyringe') return { singleton: () => value => value, inject: () => () => {},
      container: { resolve: () => ({}), isRegistered: () => true } };
    if (name === '@aglit-ai/types') return { COMPUTER_APP_ICONS: {}, WELL_KNOWN_APP_IDS: {},
      getStreamTypeFromAppId: () => 'browser' };
    return {};
  },
});

for (const native of [true, false]) {
  test(`snapshot persistence ${native ? 'preserves native focus receipt' : 'retains legacy tab'} identity`, async () => {
    const service = Object.create(moduleFixture.exports.LiveStreamControllerService.prototype);
    const calls = [];
    service.populateEventIdentity = async () => {};
    service.controllers = new Map([['browser', { persistSnapshot: async (...args) => calls.push(args) }]]);
    await service.persistStreamSnapshot({ employeeId: 'owner', sessionId: 'chat',
      streamId: 'open-automation-original', streamType: 'browser', snapshot: {
        streamId: 'open-automation-original', appId: 'com.google.Chrome', appName: 'Chrome',
        type: 'browser', tabId: '123', windowId: 'snapshot-original', windowName: 'Original',
        ...(native ? { captureTransport: 'native-screenshot-frames' } : {}),
      } });
    assert.equal(calls.length, 1);
    const expectedId = native ? 'open-automation-original' : '123';
    assert.equal(calls[0][0].streamId, expectedId);
    assert.equal(calls[0][1].streamId, expectedId);
    assert.equal(calls[0][1].tabId, '123');
    assert.equal(calls[0][1].employeeId, 'owner');
    assert.equal(calls[0][1].sessionId, 'chat');
  });
}
