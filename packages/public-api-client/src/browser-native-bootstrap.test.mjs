import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
const source = fs.readFileSync(new URL('./browser-native-bootstrap.ts', import.meta.url), 'utf8');
const api = (window) => {
  const context = vm.createContext({ window });
  vm.runInContext(stripTypeScriptTypes(source).replace(/\bexport\s+/g, ''), context);
  return context;
};
const nativeWindow = () => ({
  ReactNativeWebView: { postMessage() {} },
  __AGLIT_NATIVE_SESSION_SCOPE__: 'native-scope',
  __AGLIT_REMOTE_DEVICE_ID__: 'device-a',
  __AGLIT_RESTORED_SIGNING_KEYS__: {
    publicKeyBase64: 'public-signing',
    algorithm: 'Ed25519',
    privateKeyBase64: 'synthetic-secret-must-not-export',
  },
});
const bootstrap = {
  authenticatedEmail: 'account@example.invalid',
  sessionId: 'new-session',
  sessionToken: 'synthetic-token',
  serverEncryptionPublicKey: 'public-server',
  deviceIdentityProof: { version: 2 },
  verifiedIdentityFingerprint: 'f'.repeat(64),
  identityVerifiedByUser: true,
};

test('native web bootstrap uses public vault identity and never falls back when native bridge is missing', async () => {
  assert.equal(await api({}).getNativeRemoteBootstrapKeys(), null);
  const window = nativeWindow();
  await assert.rejects(() => api(window).getNativeRemoteBootstrapKeys(), /bridge is unavailable/);
  window.__AGLIT_MOBILE_CRYPTO_REQUEST__ = async (request) => {
    assert.equal(request.operation, 'getKeyInfo');
    return { publicKeyBase64: 'public-ecdh', algorithm: 'ECDH-P256' };
  };
  const keys = await api(window).getNativeRemoteBootstrapKeys();
  assert.equal(keys.encryptionKeyPair.privateKey, null);
  assert.equal(keys.signingKeyInfo.privateKey, undefined);
  assert.equal(JSON.stringify(keys).includes('synthetic-secret'), false);
});

test('native web bootstrap awaits verification and checks account, device and stale scope before publication', async () => {
  const window = nativeWindow();
  let resolve;
  window.__AGLIT_MOBILE_CRYPTO_REQUEST__ = (request) => {
    assert.equal(request.operation, 'commitBootstrap');
    assert.equal(request.payload.scopeId, 'native-scope');
    assert.equal(request.payload.clientEncryptionPublicKey, 'public-ecdh');
    assert.equal(request.payload.verifiedIdentityFingerprint, 'f'.repeat(64));
    return new Promise((r) => {
      resolve = r;
    });
  };
  const adapter = api(window);
  const expected = { accountId: 'account@example.invalid', deviceId: 'device-a' };
  const pending = adapter.commitNativeRemoteBootstrap(bootstrap, 'public-ecdh', expected);
  assert.equal(window.__AGLIT_REMOTE_SESSION_ID__, undefined);
  resolve(true);
  await pending;
  assert.equal(window.__AGLIT_REMOTE_SESSION_ID__, 'new-session');
  await assert.rejects(
    () =>
      adapter.commitNativeRemoteBootstrap(bootstrap, 'public-ecdh', {
        ...expected,
        accountId: 'other-account',
      }),
    /mismatch/
  );
  await assert.rejects(
    () =>
      adapter.commitNativeRemoteBootstrap(bootstrap, 'public-ecdh', {
        ...expected,
        deviceId: 'other-device',
      }),
    /mismatch/
  );
  const stale = adapter.commitNativeRemoteBootstrap(
    { ...bootstrap, sessionId: 'stale' },
    'public-ecdh',
    expected
  );
  window.__AGLIT_NATIVE_SESSION_SCOPE__ = 'new-scope';
  resolve(true);
  await assert.rejects(() => stale, /scope changed/);
  assert.equal(window.__AGLIT_REMOTE_SESSION_ID__, 'new-session');
});
