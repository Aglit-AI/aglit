const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function policy(env) {
  const exports = {};
  const source = fs.readFileSync(path.join(__dirname, 'codex-resident-policy.ts'), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, { exports, process: { env } });
  return exports.usesResidentCodexOwner;
}

test('an explicit installed Desktop voice call retains its admitted native owner', () => {
  const usesResidentCodexOwner = policy({ NODE_ENV: 'production' });
  assert.equal(usesResidentCodexOwner(), false);
  const handler = fs.readFileSync(path.join(__dirname, 'provider-request-handler.ts'), 'utf8');
  const residentOwnerAllowed = vm.runInNewContext(
    handler.match(/const residentOwnerAllowed = ([^\n]+);/)[1],
    { usesResidentCodexOwner, nativeVoicePreparation: true });
  assert.equal(vm.runInNewContext(handler.match(/const residentOwnerAllowed = ([^\n]+);/)[1],
    { usesResidentCodexOwner, nativeVoicePreparation: false }), false);
  const expression = handler.match(/retainCodexProcess: ([^\n]+),/)[1];
  const context = { effectiveProviderForAgent: 'codex', residentOwnerAllowed,
    hiddenInvocation: false, isSubInvocation: false, isPrewarmInvocation: false };
  assert.equal(vm.runInNewContext(expression, context), true);
  for (const restriction of [{ hiddenInvocation: true }, { isSubInvocation: true },
    { isPrewarmInvocation: true }, { effectiveProviderForAgent: 'other' }, { residentOwnerAllowed: false }]) {
    assert.equal(vm.runInNewContext(expression, { ...context, ...restriction }), false);
  }
});

test('existing Dev and enrolled guest lifetime policy is preserved', () => {
  assert.equal(policy({ AGLIT_LOCAL_GUEST: '1' })(), true);
  assert.equal(policy({ NODE_ENV: 'development', AGLIT_DEV_COMPUTER_USE_ROOT: '/original/dev' })(), true);
  assert.equal(policy({ NODE_ENV: 'development' })(), false);
});
