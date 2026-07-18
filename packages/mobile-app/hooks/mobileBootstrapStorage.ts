export type MobileBootstrapStorageKeys = {
  refreshToken: string;
  userEmail: string;
  oauthProvider: string;
  csrfToken: string;
  remoteSessionToken: string;
  remoteSessionId: string;
  remoteSessionMap: string;
  activeRemoteDevice: string;
  activeRemoteWorkspace?: string | null;
  clientInstance: string;
  signingKeys: string;
  encryptionKeys: string;
};

export const readMobileBootstrapStorage = async (
  keys: MobileBootstrapStorageKeys,
  readItem: (key: string) => Promise<string | null>
) => {
  const [
    storedRefreshToken,
    storedEmail,
    storedProvider,
    storedPublicSessionId,
    storedCsrfToken,
    storedRemoteSessionToken,
    storedRemoteSessionId,
    storedSessionMap,
    storedActiveDeviceId,
    storedActiveWorkspaceId,
    storedClientInstanceId,
    storedSigningKeys,
    storedEncryptionKeys,
  ] = await Promise.all([
    readItem(keys.refreshToken),
    readItem(keys.userEmail),
    readItem(keys.oauthProvider),
    readItem('aglit_public_session_id'),
    readItem(keys.csrfToken),
    readItem(keys.remoteSessionToken),
    readItem(keys.remoteSessionId),
    readItem(keys.remoteSessionMap),
    readItem(keys.activeRemoteDevice),
    keys.activeRemoteWorkspace ? readItem(keys.activeRemoteWorkspace) : Promise.resolve(null),
    readItem(keys.clientInstance),
    readItem(keys.signingKeys),
    readItem(keys.encryptionKeys),
  ]);

  return {
    storedRefreshToken,
    storedEmail,
    storedProvider,
    storedPublicSessionId,
    storedCsrfToken,
    storedRemoteSessionToken,
    storedRemoteSessionId,
    storedSessionMap,
    storedActiveDeviceId,
    storedActiveWorkspaceId,
    storedClientInstanceId,
    storedSigningKeys,
    storedEncryptionKeys,
  };
};