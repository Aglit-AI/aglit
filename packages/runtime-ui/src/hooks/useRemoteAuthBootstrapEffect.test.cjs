const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

// Exercise the returned UI action; effects and unrelated native transport are
// outside this test's boundary. useCallback retains the callback unchanged.
const compiled = ts.transpileModule(
  readFileSync(`${__dirname}/useRemoteAuthBootstrapEffect.ts`, 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  },
).outputText;
const exportsObject = {};
vm.runInNewContext(compiled, {
  exports: exportsObject,
  require: id => (id === 'react' ? { useCallback: callback => callback } : {}),
});

test('Retry connection checks the server again after a cached missing-auth failure', async () => {
  let missingAuth = true;
  let authenticated = false;
  let serverChecks = 0;
  const runAuthCheck = async () => {
    if (missingAuth) return;
    serverChecks += 1;
    authenticated = true;
  };
  await runAuthCheck();
  assert.equal(serverChecks, 0);
  const action = exportsObject.useRemoteAuthRecoveryAction({
    hasOAuthCallbackFailed: false,
    openNormalSignIn: () => assert.fail('unexpected sign-in redirect'),
    runAuthCheck,
    resetAuthFailure: () => {
      missingAuth = false;
    },
    setIsInitializing: () => {},
    setIsRemoteScopeSwitching: () => {},
  });
  action.onRetry();
  assert.equal(serverChecks, 1);
  assert.equal(authenticated, true);
});

test('a failed OAuth callback still requires normal sign-in', () => {
  let signIns = 0;
  const action = exportsObject.useRemoteAuthRecoveryAction({
    hasOAuthCallbackFailed: true,
    openNormalSignIn: () => {
      signIns += 1;
    },
    runAuthCheck: () => assert.fail('must not retry failed OAuth'),
    resetAuthFailure: () => assert.fail('must not clear failed OAuth'),
    setIsInitializing: () => {},
    setIsRemoteScopeSwitching: () => {},
  });
  action.onRetry();
  assert.equal(signIns, 1);
  assert.equal(action.retryLabel, 'Sign in again');
});
