const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const ts = require('typescript');
require.extensions['.tsx'] = (m, filename) =>
  m._compile(
    ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText,
    filename
  );
const payload = {
  authenticated: true,
  authenticatedEmail: 'user@example.test',
  sessionToken: 'synthetic-token',
  sessionId: 'synthetic-session',
  serverEncryptionPublicKey: 'synthetic-key',
};
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function mount(overrides = {}) {
  const calls = [],
    state = [],
    callbacks = [];
  global.window = { location: { origin: 'https://console.aglit.ai' } };
  const runtime = {
    getSecurityEncryptionKeyInfo: async () => ({ publicKeyBase64: 'client-key' }),
    hasSecuritySigningKey: async () => true,
    applySecurityBootstrapPayload: async () => {},
    waitForSecurityCredentialUpdate: async () => {
      calls.push('stored');
    },
    ...overrides,
  };
  const originalLoad = Module._load;
  Module._load = function (id, parent, main) {
    if (parent?.filename.endsWith('/RemoteTwoFactorPage.tsx')) {
      if (id === 'react')
        return {
          useCallback: (fn) => {
            callbacks.push(fn);
            return fn;
          },
          useEffect: () => {},
          useId: () => 'synthetic-input',
          useRef: (value) => ({ current: value }),
          useState: (initial) => {
            const index = state.length;
            state.push(typeof initial === 'function' ? initial() : initial);
            return [
              state[index],
              (value) => {
                state[index] = typeof value === 'function' ? value(state[index]) : value;
              },
            ];
          },
        };
      if (id === 'react/jsx-runtime')
        return {
          jsx: (type, props) => ({ type, props }),
          jsxs: (type, props) => ({ type, props }),
        };
      if (id === '@/i18n') return { useTypedTranslation: () => ({ t: (key) => key }) };
      if (id === 'lucide-react') return {};
      if (id === '../components/shared/OneTimeCodeField') return {};
      if (id === '../api/runtime-api') return { runtimeAPI: runtime };
      if (id === '../config/api')
        return {
          getRemoteDeviceId: () => 'device-a',
          getRemoteSessionClientId: () => 'client-a',
          isRemoteUserChat: () => false,
        };
      if (id === '../utils/remoteAuthenticatedAccount')
        return {
          fetchRemoteAuthenticatedAccountEmail: async () => {
            calls.push('account');
            return 'user@example.test';
          },
        };
      if (id === '../utils/remoteSurfaceAuthApi')
        return {
          checkRemoteSurfaceAuth: async () => {
            calls.push('check');
            return { ok: true, payload };
          },
          authenticateRemoteSurface: async () => ({ ok: true, payload }),
        };
    }
    return originalLoad.call(this, id, parent, main);
  };
  const filename = require.resolve('./RemoteTwoFactorPage.tsx');
  delete require.cache[filename];
  try {
    require(filename).RemoteTwoFactorPage({ onComplete: () => calls.push('complete') });
  } finally {
    Module._load = originalLoad;
  }
  return { calls, state, validate: callbacks[0] };
}
test('two-factor completion waits for verified key application and credential storage', async () => {
  const gate = deferred(),
    started = deferred();
  const f = mount({
    applySecurityBootstrapPayload: () => {
      started.resolve();
      return gate.promise;
    },
  });
  const pending = f.validate();
  await started.promise;
  assert.equal(f.calls.includes('complete'), false);
  assert.equal(f.state[6], false);
  gate.resolve();
  await pending;
  assert.deepEqual(f.calls, ['account', 'check', 'stored', 'complete']);
  assert.equal(f.state[6], true);
});
test('failed key verification never acknowledges completion or enables protected requests', async () => {
  const f = mount({
    applySecurityBootstrapPayload: async () => {
      throw Error('identity rejected');
    },
  });
  await f.validate();
  assert.equal(f.calls.includes('complete'), false);
  assert.equal(f.calls.includes('stored'), false);
  assert.equal(f.state[6], false);
  assert.equal(f.state[3], 'security.twoFactor.connectionFailed');
});
test('an old cookie session without local keys uses the shared fresh bootstrap before completion', async () => {
  let applied = false,
    fresh = false;
  const f = mount({
    getSecurityEncryptionKeyInfo: async () => null,
    applySecurityBootstrapPayload: async () => {
      applied = true;
    },
    authenticateAndCommitSecurityBootstrap: async () => {
      fresh = true;
      return { bootstrap: { sessionId: payload.sessionId, sessionToken: payload.sessionToken } };
    },
  });
  await f.validate();
  assert.equal(applied, false);
  assert.equal(fresh, true);
  assert.equal(f.calls.includes('complete'), true);
  assert.equal(f.state[6], true);
});
