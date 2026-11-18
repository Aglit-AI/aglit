const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const path = join(__dirname, 'runtime-api.ts');
const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.ESNext, true);
const declaration = source.statements.find(statement =>
  ts.isVariableStatement(statement) &&
  statement.declarationList.declarations.some(item => item.name.getText(source) === 'repairRemoteSessionAuth')
);
assert.ok(declaration);
const compiled = ts.transpileModule(
  declaration.getText(source) + '\nrepairRemoteSessionAuth;',
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } }
).outputText;

function fixture(reinjectedToken, nextDeviceId = 'test-device') {
  let deviceId = 'test-device';
  let token = 'rejected-token';
  let bootstrapCalls = 0;
  const repair = runInNewContext(compiled, {
    window: {},
    isMobileRemoteEmbedContext: () => true,
    requestMobileRemoteSessionMaterial: async requestedDeviceId => {
      assert.equal(requestedDeviceId, deviceId);
      deviceId = nextDeviceId;
      token = reinjectedToken;
    },
    clearDerivedKeyCache: () => {},
    getRemoteDeviceId: () => deviceId,
    getRemoteSessionClientId: () => 'test-client',
    getRemoteSessionId: () => 'test-session',
    getRemoteSessionToken: () => token,
    remoteSessionRepairFailure: null,
    remoteSessionRepairInflight: null,
    remoteSessionRepairInflightBindingKey: null,
    // The shared, signed bootstrap boundary is reached under its existing lock.
    runWithRemoteSessionRepairLock: async () => { bootstrapCalls++; return true; },
  });
  return { repair: reason => repair('remote', reason, '/auth/session'), calls: () => bootstrapCalls };
}

test('a rejected session bootstraps when native restores the same token or no token', async () => {
  for (const reinjectedToken of ['rejected-token', null]) {
    const state = fixture(reinjectedToken);
    assert.equal(await state.repair('invalid_session'), true);
    assert.equal(state.calls(), 1);
  }
});
test('a replacement token from the same device is reused', async () => {
  const state = fixture('replacement-token');
  assert.equal(await state.repair('invalid_session'), true);
  assert.equal(state.calls(), 0);
});
test('a repair cannot adopt credentials from another device', async () => {
  const state = fixture('different-device-token', 'other-device');
  assert.equal(await state.repair('invalid_session'), false);
  assert.equal(state.calls(), 0);
});
