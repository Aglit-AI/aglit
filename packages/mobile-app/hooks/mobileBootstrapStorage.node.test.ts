import assert from 'node:assert/strict';
import test from 'node:test';

import { readMobileBootstrapStorage } from './mobileBootstrapStorage';

test('starts all independent secure-storage reads concurrently', async () => {
  const pendingReads = new Map<string, (value: string | null) => void>();
  const readKeys: string[] = [];
  const readItem = (key: string) => {
    readKeys.push(key);
    return new Promise<string | null>(resolve => {
      pendingReads.set(key, resolve);
    });
  };
  const resultPromise = readMobileBootstrapStorage(
    {
      refreshToken: 'refresh',
      userEmail: 'email',
      oauthProvider: 'provider',
      csrfToken: 'csrf',
      remoteSessionToken: 'remote-token',
      remoteSessionId: 'remote-id',
      remoteSessionMap: 'remote-map',
      activeRemoteDevice: 'active-device',
      ...{ activeRemoteWorkspace: 'aglit_active_remote_workspace_id' },
      clientInstance: 'client',
      signingKeys: 'signing',
      encryptionKeys: 'encryption',
    },
    readItem
  );

  assert.equal(readKeys.length, 12);
  assert.equal(readKeys.includes('aglit_active_remote_workspace_id'), false);
  for (const [key, resolve] of pendingReads) {
    resolve(`stored:${key}`);
  }

  assert.deepEqual(await resultPromise, {
    storedRefreshToken: 'stored:refresh',
    storedEmail: 'stored:email',
    storedProvider: 'stored:provider',
    storedPublicSessionId: 'stored:aglit_public_session_id',
    storedCsrfToken: 'stored:csrf',
    storedRemoteSessionToken: 'stored:remote-token',
    storedRemoteSessionId: 'stored:remote-id',
    storedSessionMap: 'stored:remote-map',
    storedActiveDeviceId: 'stored:active-device',
    storedClientInstanceId: 'stored:client',
    storedSigningKeys: 'stored:signing',
    storedEncryptionKeys: 'stored:encryption',
  });
});