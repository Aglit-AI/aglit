import type { RemoteSessionRecord } from './deviceSessionSelection';
import type { DeviceIdentityProof } from '@aglit-ai/public-api-client/mobile-remote-session-client';
import type { RemoteClientEnrollment } from '@aglit-ai/public-api-client/mobile-remote-session-client';

export type MobileWebSessionSnapshot = RemoteSessionRecord & {
  serverPublicKey: string;
  version: 1;
  scopeId: string;
  deviceId: string;
  authenticatedEmail: string;
  clientEncryptionPublicKey: string;
  deviceIdentityProof: DeviceIdentityProof;
  clientEnrollment?: RemoteClientEnrollment;
  verifiedIdentityFingerprint?: string;
  identityVerifiedByUser?: boolean;
};

export function readMobileWebSessionSnapshot(
  value: unknown,
  scope: {
    scopeId: string;
    deviceId: string | null;
    accountId: string | null;
    clientEncryptionPublicKey: string | null;
  }
): MobileWebSessionSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const snapshot = value as Record<string, unknown>;
  if (
    snapshot.version !== 1 ||
    !scope.deviceId ||
    !scope.accountId ||
    !scope.clientEncryptionPublicKey
  )
    return null;
  const fields = [
    'deviceId',
    'authenticatedEmail',
    'clientEncryptionPublicKey',
    'sessionId',
    'sessionToken',
    'serverPublicKey',
  ] as const;
  if (
    fields.some(field => typeof snapshot[field] !== 'string' || !(snapshot[field] as string).trim())
  )
    return null;
  if (
    snapshot.scopeId !== scope.scopeId ||
    snapshot.deviceId !== scope.deviceId ||
    (snapshot.authenticatedEmail as string).trim().toLowerCase() !== scope.accountId ||
    snapshot.clientEncryptionPublicKey !== scope.clientEncryptionPublicKey
  )
    return null;
  return snapshot as MobileWebSessionSnapshot;
}

/** Tokens this phone has already replaced, per computer, newest last. Never log or store them. */
export type ReplacedRemoteTokens = Map<string, string[]>;

// The computer remembers at most this many replaced tokens for one session.
const REPLACED_TOKENS_PER_COMPUTER = 8;

/**
 * The issue time of a token the computer returned with this proof. Checking or resuming a known
 * token returns it again with a new proof, so a known token keeps its first issue time.
 */
export function readTokenIssuedAt(
  known: RemoteSessionRecord | undefined,
  sessionToken: string,
  proof: DeviceIdentityProof | undefined
): number | undefined {
  return known?.sessionToken === sessionToken ? known.tokenIssuedAt : proof?.transcript?.issuedAt;
}

/**
 * Whether storing `next` would bring back an older token. The computer accepts a replaced token
 * for another minute, so a slow writer can finish with one that still looks valid.
 */
export function isOlderRemoteSession(
  deviceId: string,
  current: RemoteSessionRecord | undefined,
  next: Pick<
    RemoteSessionRecord,
    'sessionId' | 'sessionToken' | 'tokenIssuedAt' | 'verifiedAccountId'
  >,
  replaced: ReplacedRemoteTokens
): boolean {
  if (
    !current?.sessionToken ||
    !current.serverPublicKey ||
    current.sessionToken === next.sessionToken ||
    current.verifiedAccountId !== next.verifiedAccountId
  )
    return false;
  // Two renewals can arrive out of order, so also compare issue times. Only a token stored
  // before issue times were recorded has none, and it is older than any that has one.
  return (
    replaced.get(deviceId)?.includes(next.sessionToken) === true ||
    (current.sessionId === next.sessionId &&
      (next.tokenIssuedAt ?? 0) < (current.tokenIssuedAt ?? 0))
  );
}

/** The map to store for a writer: its own, except where it would bring back an older token. */
export function keepNewestRemoteSessions(
  current: Record<string, RemoteSessionRecord>,
  next: Record<string, RemoteSessionRecord>,
  replaced: ReplacedRemoteTokens
): Record<string, RemoteSessionRecord> {
  const kept = { ...next };
  for (const [deviceId, session] of Object.entries(next)) {
    const previous = current[deviceId];
    if (isOlderRemoteSession(deviceId, previous, session, replaced)) {
      kept[deviceId] = previous;
    } else if (
      previous?.sessionToken &&
      previous.sessionToken !== session.sessionToken &&
      previous.verifiedAccountId === session.verifiedAccountId
    ) {
      const older = (replaced.get(deviceId) ?? []).filter(token => token !== previous.sessionToken);
      replaced.set(deviceId, [...older, previous.sessionToken].slice(-REPLACED_TOKENS_PER_COMPUTER));
    }
  }
  return kept;
}

/** Persist WebView-authenticated material only for the still-mounted native device. */
export function mergeMobileWebSessionMaterial(
  sessions: Record<string, RemoteSessionRecord>,
  mountedDeviceId: string | null | undefined,
  activeDeviceId: string | null | undefined,
  material: RemoteSessionRecord
): Record<string, RemoteSessionRecord> | null {
  const deviceId = mountedDeviceId?.trim();
  if (!deviceId || deviceId !== activeDeviceId?.trim()) return null;
  const previous = sessions[deviceId];
  const next = material;
  if (!next.sessionId?.trim() || !next.sessionToken?.trim() || !next.serverPublicKey?.trim()) {
    return null;
  }
  if (
    previous?.sessionId === next.sessionId &&
    previous.sessionToken === next.sessionToken &&
    previous.serverPublicKey === next.serverPublicKey &&
    previous.verifiedIdentityPublicKey === next.verifiedIdentityPublicKey &&
    previous.verifiedIdentityFingerprint === next.verifiedIdentityFingerprint &&
    previous.verifiedAccountId === next.verifiedAccountId
  )
    return null;
  return { ...sessions, [deviceId]: next as RemoteSessionRecord };
}
