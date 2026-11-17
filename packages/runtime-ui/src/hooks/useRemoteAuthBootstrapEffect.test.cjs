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
let renderEffects;
const exportsObject = {};
vm.runInNewContext(compiled, {
  exports: exportsObject,
  window: { addEventListener() {}, removeEventListener() {} },
  require: id => (id === 'react' ? {
    useCallback: callback => callback,
    useEffect: (callback, deps) => renderEffects(callback, deps),
  } : {}),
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

test('canonicalizing to an employee on the same device reruns auth', () => {
  const checked = [];
  const previous = [];
  const runAuthCheckRef = { current: null };
  const render = routeEmployeeId => {
    let index = 0;
    renderEffects = (callback, deps) => {
      const old = previous[index];
      previous[index++] = deps;
      if (!old || old.some((value, i) => !Object.is(value, deps[i])) || old.length !== deps.length) callback();
    };
    runAuthCheckRef.current = async () => { checked.push(routeEmployeeId); };
    exportsObject.useRemoteAuthBootstrapEffect({
      deviceId: 'staging-device',
      routeKey: JSON.stringify(['staging-device', routeEmployeeId, null, 'new-chat']),
      isOAuthCallbackPending: false,
      hasOAuthCallbackFailed: false,
      isMobileEmbed: false,
      mobileBridgeReady: false,
      runAuthCheckRef,
    });
  };
  render(null);
  render('staging-employee');
  assert.deepEqual(checked, [null, 'staging-employee']);
});
