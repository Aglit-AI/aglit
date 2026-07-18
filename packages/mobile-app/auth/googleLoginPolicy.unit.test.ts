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

test('mobile Google login rejects a Workspace tools OAuth client', () => {
  assert.throws(
    () =>
      resolveGoogleLoginPolicy('ios', {
        ...clients,
        loginIosClientId: clients.workspaceIosClientId,
      }),
    /dedicated login-only OAuth client ID/
  );
  assert.throws(
    () =>
      resolveGoogleLoginPolicy('android', {
        ...clients,
        loginWebClientId: clients.workspaceWebClientId,
      }),
    /dedicated login-only OAuth client ID/
  );
});
