import type { RemoteSessionRecord } from '../remote-access/deviceSessionSelection';

export type MobileBootstrapStorageKeys = {
  refreshToken: string;
  userEmail: string;
  oauthProvider: string;
  publicSessionId: string;
  csrfToken: string;
  remoteSessionToken: string;
  remoteSessionId: string;
  remoteSessionMap: string;
  activeRemoteDevice: string;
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
    storedClientInstanceId,
    storedSigningKeys,
    storedEncryptionKeys,
  ] = await Promise.all([
    readItem(keys.refreshToken),
    readItem(keys.userEmail),
    readItem(keys.oauthProvider),
    readItem(keys.publicSessionId),
    readItem(keys.csrfToken),
    readItem(keys.remoteSessionToken),
    readItem(keys.remoteSessionId),
    readItem(keys.remoteSessionMap),
    readItem(keys.activeRemoteDevice),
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
    storedClientInstanceId,
    storedSigningKeys,
    storedEncryptionKeys,
  };
};

/** Cached routing never grants access. Restore only this account's locally pinned material. */
export async function readVerifiedStoredRemoteSessions(
  stored: unknown,
  accountId: string,
  readPin: (deviceId: string) => Promise<string | null>
): Promise<{ sessions: Record<string, RemoteSessionRecord>; readCount: number }> {
  if (!accountId || !stored || typeof stored !== 'object' || Array.isArray(stored)) {
    return { sessions: {}, readCount: 0 };
  }
  const candidates = Object.entries(stored).filter(([, value]) => {
    const session = value as Partial<RemoteSessionRecord> | null;
    return session?.verifiedAccountId === accountId &&
      /^[0-9a-f]{64}$/.test(session.verifiedIdentityFingerprint ?? '');
  });
  const verified: Array<[string, RemoteSessionRecord]> = [];
  // Bound native bridge work rather than serializing every known employee's pin.
  for (let offset = 0; offset < candidates.length; offset += 4) {
    const batch = await Promise.all(candidates.slice(offset, offset + 4).map(async ([deviceId, value]) => {
      const session = value as RemoteSessionRecord;
      return await readPin(deviceId) === session.verifiedIdentityFingerprint
        ? [deviceId, session] as [string, RemoteSessionRecord] : null;
    }));
    for (const entry of batch) if (entry) verified.push(entry);
  }
  return { sessions: Object.fromEntries(verified), readCount: candidates.length };
}
