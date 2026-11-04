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
