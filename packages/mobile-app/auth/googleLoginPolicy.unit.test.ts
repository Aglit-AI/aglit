import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GOOGLE_LOGIN_SCOPES,
  resolveGoogleLoginPolicy,
  type GoogleLoginClientConfig,
} from './googleLoginPolicy';

const clients: GoogleLoginClientConfig = {
  loginWebClientId: 'login-web.apps.googleusercontent.com',
  loginIosClientId: 'login-ios.apps.googleusercontent.com',
  loginAndroidClientId: 'login-android.apps.googleusercontent.com',
  workspaceWebClientId: 'workspace-web.apps.googleusercontent.com',
  workspaceIosClientId: 'workspace-ios.apps.googleusercontent.com',
  workspaceAndroidClientId: 'workspace-android.apps.googleusercontent.com',
};

test('mobile Google login requests identity scopes only', () => {
  assert.deepEqual(GOOGLE_LOGIN_SCOPES, ['openid', 'email']);
  assert.deepEqual(resolveGoogleLoginPolicy('ios', clients).configure.scopes, ['openid', 'email']);
  assert.deepEqual(resolveGoogleLoginPolicy('android', clients).configure.scopes, [
    'openid',
    'email',
  ]);
});

test('native Google login disables offline access and uses dedicated platform clients', () => {
  const ios = resolveGoogleLoginPolicy('ios', clients);
  assert.equal(ios.configure.offlineAccess, false);
  assert.equal(ios.configure.iosClientId, clients.loginIosClientId);

  const android = resolveGoogleLoginPolicy('android', clients);
  assert.equal(android.loginClientId, clients.loginAndroidClientId);
  assert.equal(android.configure.webClientId, clients.loginWebClientId);
});

test('mobile Google login falls back to configured native clients when dedicated clients are absent', () => {
  const fallbackClients = {
    ...clients,
    loginWebClientId: '',
    loginIosClientId: '',
    loginAndroidClientId: '',
  };

  const ios = resolveGoogleLoginPolicy('ios', fallbackClients);
  assert.equal(ios.loginClientId, clients.workspaceIosClientId);
  assert.equal(ios.configure.iosClientId, clients.workspaceIosClientId);

  const android = resolveGoogleLoginPolicy('android', fallbackClients);
  assert.equal(android.loginClientId, clients.workspaceAndroidClientId);
  assert.equal(android.configure.webClientId, clients.workspaceWebClientId);
  assert.deepEqual(android.configure.scopes, ['openid', 'email']);
  assert.equal(android.configure.offlineAccess, false);
});

test('mobile Google login accepts a platform client supplied through the optional login override', () => {
  const ios = resolveGoogleLoginPolicy('ios', {
    ...clients,
    loginIosClientId: clients.workspaceIosClientId,
  });

  assert.equal(ios.loginClientId, clients.workspaceIosClientId);
  assert.equal(ios.configure.iosClientId, clients.workspaceIosClientId);
  assert.deepEqual(ios.configure.scopes, ['openid', 'email']);
  assert.equal(ios.configure.offlineAccess, false);
});

test('mobile Google login still fails when neither an override nor a platform client exists', () => {
  assert.throws(
    () =>
      resolveGoogleLoginPolicy('ios', {
        ...clients,
        loginIosClientId: '',
        workspaceIosClientId: '',
      }),
    /missing an iOS OAuth client ID/
  );
});
