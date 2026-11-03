import {
  startDevicePairingClient, verifyDevicePairingConfirmation,
  type DevicePairingBinding, type DevicePairingRequest,
} from '@aglit-ai/crypto/remote-device-pairing';
import {
  verifyDeviceIdentityProof,
  deviceIdentityFingerprint,
  getManagedDeviceIdentityFingerprint,
  type DeviceIdentityProof,
  type ExpectedDeviceIdentity,
} from '@aglit-ai/crypto/device-identity';

// A response field alone is never a trust grant. Only the local PAKE caller
// can associate an authenticated exchange key with this exact response object.
const pairedBootstraps = new WeakMap<object, {
  sessionKey: string; exchangeId: string; binding: DevicePairingBinding;
}>();

export async function authenticateRemoteDevicePairing<T extends {
  authenticated?: unknown; pairing?: unknown;
}>(options: {
  code: string; binding: DevicePairingBinding;
  request: (pairing: DevicePairingRequest) => Promise<T | null>;
}): Promise<T | null> {
  const binding = { ...options.binding };
  const client = await startDevicePairingClient(options.code, binding);
  const response = await options.request({ version: 1, stage: 'start', message: client.message });
  const pairing = response?.pairing as { version?: unknown; exchangeId?: unknown; message?: unknown } | undefined;
  if (!pairing) {
    if (response?.authenticated === true) throw new Error('Device pairing cannot fall back to an unverified bootstrap.');
    return response;
  }
  if (response?.authenticated === true) throw new Error('Device pairing completed before mutual verification.');
  if (pairing.version !== 1 || typeof pairing.exchangeId !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(pairing.exchangeId) || typeof pairing.message !== 'string') {
    throw new Error('Device pairing response is invalid.');
  }
  const proof = client.finish(pairing.message);
  const payload = await options.request({ version: 1, stage: 'finish',
    exchangeId: pairing.exchangeId, message: proof.message });
  if (payload?.authenticated === true) {
    pairedBootstraps.set(payload, { sessionKey: proof.sessionKey, exchangeId: pairing.exchangeId, binding });
  }
  return payload;
}

const PIN_PREFIX = 'aglit.verified-device-identity.v2:';
export const pinKey = (deviceId: string, identityScope: string) => {
  if (!identityScope.trim() || !deviceId.trim())
    throw new Error('Account-scoped device identity is required');
  return PIN_PREFIX + encodeURIComponent(JSON.stringify([identityScope, deviceId]));
};
export const readVerifiedDeviceFingerprint = (
  deviceId: string,
  identityScope: string
): string | null => {
  const fingerprint = localStorage.getItem(pinKey(deviceId, identityScope));
  return fingerprint && /^[0-9a-f]{64}$/.test(fingerprint) ? fingerprint : null;
};

/** Request pairing until this account has independently verified the target. */
export function requiresRemoteDevicePairing(deviceId: string, account: string | null | undefined): boolean {
  return !getManagedDeviceIdentityFingerprint(deviceId) &&
    (!account || !readVerifiedDeviceFingerprint(deviceId, JSON.stringify([account.trim().toLowerCase(), deviceId])));
}

export async function verifyRemoteBootstrapIdentity(
  payload: { deviceIdentityProof?: unknown; devicePairingProof?: unknown },
  expected: ExpectedDeviceIdentity,
  registeredFingerprint?: string | null
): Promise<{ verifiedIdentityFingerprint: string; identityVerifiedByUser: boolean }> {
  const proof = payload.deviceIdentityProof as DeviceIdentityProof;
  if (!proof)
    throw new Error(
      'Remote device did not provide an identity proof. Update that computer before connecting.'
    );
  const scopeKey = pinKey(expected.deviceId, expected.identityScope ?? '');
  const stored = readVerifiedDeviceFingerprint(expected.deviceId, expected.identityScope ?? '');
  // Only callers holding the authenticated employee catalog supply this anchor;
  // never accept a fingerprint claimed by the remote bootstrap itself.
  if (registeredFingerprint != null && !/^[a-f0-9]{64}$/.test(registeredFingerprint))
    throw new Error('Registered computer identity is invalid.');
  const bundledFingerprint = getManagedDeviceIdentityFingerprint(expected.deviceId);
  if (bundledFingerprint && registeredFingerprint && bundledFingerprint !== registeredFingerprint)
    throw new Error('Registered computer identity changed. Connection refused.');
  const managedFingerprint = bundledFingerprint || registeredFingerprint || null;
  const pairing = pairedBootstraps.get(payload);
  if (pairing) {
    pairedBootstraps.delete(payload);
    const confirmation = payload.devicePairingProof as { version?: unknown; exchangeId?: unknown; confirmation?: unknown } | undefined;
    if (pairing.binding.deviceId !== expected.deviceId || pairing.binding.authenticatedEmail !== expected.authenticatedEmail ||
        pairing.binding.clientEncryptionPublicKey !== expected.clientEncryptionPublicKey ||
        pairing.binding.clientSigningPublicKey !== expected.clientSigningPublicKey ||
        confirmation?.version !== 1 || confirmation.exchangeId !== pairing.exchangeId) {
      throw new Error('Device pairing scope does not match this connection.');
    }
    verifyDevicePairingConfirmation(pairing.sessionKey, pairing.exchangeId, proof, confirmation.confirmation);
    const fingerprint = await deviceIdentityFingerprint(proof.identityPublicKey);
    if (stored && stored !== fingerprint || managedFingerprint && managedFingerprint !== fingerprint) {
      throw new Error('Computer identity changed. Connection refused; verify the replacement on the original computer.');
    }
    await verifyDeviceIdentityProof(proof, expected, fingerprint);
    // Store only after PAKE, the session/key binding and identity signature pass.
    if (!stored) localStorage.setItem(scopeKey, fingerprint);
    return { verifiedIdentityFingerprint: fingerprint, identityVerifiedByUser: !stored };
  }
  if (managedFingerprint) {
    if (stored && stored !== managedFingerprint)
      throw new Error('Managed computer identity changed. Connection refused.');
    await verifyDeviceIdentityProof(proof, expected, managedFingerprint);
    if (!stored) localStorage.setItem(scopeKey, managedFingerprint);
    return { verifiedIdentityFingerprint: managedFingerprint, identityVerifiedByUser: false };
  }
  if (!stored) {
    throw Object.assign(new Error('Pair this computer using the code shown on the target computer.'), {
      code: 'device_pairing_required', reason: 'device_pairing_required', status: 401,
    });
  }
  await verifyDeviceIdentityProof(proof, expected, stored);
  return { verifiedIdentityFingerprint: stored, identityVerifiedByUser: false };
}
