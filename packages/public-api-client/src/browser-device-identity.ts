import {
  startDevicePairingClient, verifyDevicePairingConfirmation, devicePairingContext,
  type DevicePairingBinding, type DevicePairingRequest,
} from '@aglit-ai/crypto/remote-device-pairing';
import {
  verifyDeviceIdentityProof,
  deviceIdentityFingerprint,
  type DeviceIdentityProof,
  type ExpectedDeviceIdentity,
} from '@aglit-ai/crypto/device-identity';
import { enrollmentData, verifyClientEnrollment,
  type RemoteClientEnrollment, type RemoteClientEnrollmentRequest } from '@aglit-ai/crypto/remote-client-enrollment';
import { deleteBrowserEnrollmentKeys, readBrowserEnrollmentKeys, type BrowserEnrollmentKeys } from './browser-enrollment-keys';
export { getOrCreateRemoteEnrollmentKeys, readBrowserEnrollmentKeys } from './browser-enrollment-keys';
import { getSigningHeaders, signRequestWithKey } from '@aglit-ai/crypto/request-signing';
import { isRemoteBootstrapEnvelope } from '@aglit-ai/crypto/remote-bootstrap-envelope';

import { logRemoteAuthDiagnostic } from './remote-auth-diagnostics';
export { logRemoteAuthDiagnostic, readRemoteAuthDiagnostics, remoteAuthDiagnosticReason } from './remote-auth-diagnostics';

const MAX_TEAM_ENROLLMENTS = 100;
const enrollmentKey = (account: string) => 'aglit.client-enrollment.v1:' + encodeURIComponent(account);
const pairingPreferencesKey = (account: string) => 'aglit.client-local-pairing.v1:' + encodeURIComponent(account);
type PairingPreference = { deviceId: string; clientInstanceId: string };
function readPairingPreferences(account: string): PairingPreference[] {
  try {
    const raw = localStorage.getItem(pairingPreferencesKey(account));
    if (!raw || raw.length > 32768) return [];
    const entries = JSON.parse(raw);
    return Array.isArray(entries) ? entries.filter(entry =>
      typeof entry?.deviceId === 'string' && typeof entry.clientInstanceId === 'string'
    ).slice(0, MAX_TEAM_ENROLLMENTS) : [];
  } catch { return []; }
}
// Viewer tabs consult grants on every render and bootstrap check. The stored
// roster can be hundreds of KB, so reuse the validated result while the exact
// stored text is unchanged and no certificate in it has expired yet.
const enrollmentReadCache = new Map<string, { raw: string; validUntil: number; valid: RemoteClientEnrollment[] }>();
function cachedEnrollments(account: string): RemoteClientEnrollment[] {
  let raw: string | null = null;
  try { raw = localStorage.getItem(enrollmentKey(account)); } catch { /* handled below */ }
  const memo = enrollmentReadCache.get(account);
  if (raw && memo && memo.raw === raw && Date.now() < memo.validUntil) return memo.valid.slice();
  enrollmentReadCache.delete(account);
  const valid = parseCachedEnrollments(account, raw);
  if (raw && valid.length) {
    const validUntil = Math.min(...valid.map(item => typeof item.expiresAt === 'number' ? item.expiresAt : 0));
    enrollmentReadCache.set(account, { raw, validUntil, valid });
  }
  return valid.slice();
}
function parseCachedEnrollments(account: string, raw: string | null): RemoteClientEnrollment[] {
  try {
    if (raw === null) raw = localStorage.getItem(enrollmentKey(account));
    if (!raw) return [];
    if (raw.length > 1500000) {
      logRemoteAuthDiagnostic('grant_cache_rejected', { reason: 'cache_oversized' });
      return [];
    }
    const values = JSON.parse(raw);
    if (!Array.isArray(values) || values.length > MAX_TEAM_ENROLLMENTS) {
      logRemoteAuthDiagnostic('grant_cache_rejected', { reason: 'cache_invalid_shape' });
      return [];
    }
    let expired = 0;
    const valid = values.filter(value => {
      try { enrollmentData(value); return value.account === account; } catch {
        if (typeof value?.expiresAt === 'number' && value.expiresAt <= Date.now()) expired += 1;
        return false;
      }
    });
    if (valid.length !== values.length) logRemoteAuthDiagnostic('grant_cache_rejected', {
      reason: 'cache_entries_rejected', candidates: values.length, rejected: values.length - valid.length, expired,
    });
    return valid;
  } catch {
    logRemoteAuthDiagnostic('grant_cache_rejected', { reason: 'cache_read_failed' });
    return [];
  }
}

export async function forgetSignedOutBrowserEnrollment(account: string, clientInstanceId: string): Promise<void> {
  const normalized = account.trim().toLowerCase();
  try {
    const retained = cachedEnrollments(normalized).filter(item => item.clientInstanceId !== clientInstanceId);
    if (retained.length) localStorage.setItem(enrollmentKey(normalized), JSON.stringify(retained));
    else localStorage.removeItem(enrollmentKey(normalized));
    const preferences = readPairingPreferences(normalized).filter(entry => entry.clientInstanceId !== clientInstanceId);
    if (preferences.length) localStorage.setItem(pairingPreferencesKey(normalized), JSON.stringify(preferences));
    else localStorage.removeItem(pairingPreferencesKey(normalized));
  } finally {
    // A failed localStorage write must not leave the private keys in IndexedDB.
    await deleteBrowserEnrollmentKeys(normalized, clientInstanceId);
  }
}

export function hasRemoteClientEnrollment(deviceId: string, account: string | null | undefined): boolean {
  return !!account && cachedEnrollments(account.trim().toLowerCase())
    .some(certificate => certificate.computers.some(computer => computer.deviceId === deviceId));
}

/** Recover the browser identity approved in another tab. This is only a key
 * selection hint: enrollment signatures, key possession and current server
 * authorization are still verified by the ordinary bootstrap. */
export function readRemoteEnrollmentClientId(account: string | null | undefined, preferred?: string | null): string | null {
  if (!account) return null;
  const normalizedAccount = account.trim().toLowerCase();
  const candidates = cachedEnrollments(normalizedAccount).filter(certificate =>
    certificate.expiresAt > Date.now() &&
    readVerifiedDeviceFingerprint(certificate.issuerDeviceId,
      JSON.stringify([normalizedAccount, certificate.issuerDeviceId])));
  // Keep a browser's selected identity stable when another approved tab refreshes
  // its certificate. A direct visit can recover the first existing approval.
  return (candidates.find(certificate => certificate.clientInstanceId === preferred) ?? candidates[0])?.clientInstanceId ?? null;
}

async function enrollmentFingerprint(certificate: RemoteClientEnrollment, expected: {
  account: string; signingPublicKey: string; encryptionPublicKey: string; targetDeviceId: string;
}) {
  const issuerFingerprint = readVerifiedDeviceFingerprint(certificate.issuerDeviceId,
    JSON.stringify([expected.account, certificate.issuerDeviceId]));
  if (!issuerFingerprint) throw new Error('Enrollment issuer has not been paired locally');
  return verifyClientEnrollment(certificate, { ...expected, issuerFingerprint });
}

/** Select shared client keys only from a locally verified, signed team grant. */
export async function getRemoteClientEnrollmentKeys(deviceId: string, account: string | null | undefined,
  clientInstanceId: string, options?: { reuseOtherTrustedClients: boolean }): Promise<BrowserEnrollmentKeys | null> {
  if (!account) return null;
  account = account.trim().toLowerCase();
  // A fresh code approval on this device takes precedence over the browser's
  // shared client ID, which can still name a different device's old grant.
  const pairedClientId = options?.reuseOtherTrustedClients
    ? readPairingPreferences(account).find(entry => entry.deviceId === deviceId)?.clientInstanceId
    : undefined;
  const priority = (certificate: RemoteClientEnrollment) => {
    if (certificate.clientInstanceId === pairedClientId && certificate.issuerDeviceId === deviceId) return 2;
    return Number(certificate.clientInstanceId === clientInstanceId);
  };
  const certificates = cachedEnrollments(account)
    .filter(certificate => certificate.computers.some(computer => computer.deviceId === deviceId))
    .sort((a, b) => priority(b) - priority(a));
  let matchingClients = 0, missingKeys = 0, missingPins = 0, invalidGrants = 0;
  for (const certificate of certificates) {
    const approvedClientId = certificate.clientInstanceId;
    if (approvedClientId !== clientInstanceId && !options?.reuseOtherTrustedClients) continue;
    matchingClients += 1;
    const keys: BrowserEnrollmentKeys | null = await readBrowserEnrollmentKeys(account, approvedClientId).catch(() => null);
    if (!keys || keys.account !== account || keys.clientInstanceId !== approvedClientId) { missingKeys += 1; continue; }
    if (!readVerifiedDeviceFingerprint(certificate.issuerDeviceId, JSON.stringify([account, certificate.issuerDeviceId]))) missingPins += 1;
    try {
      await enrollmentFingerprint(certificate, { account, targetDeviceId: deviceId,
        signingPublicKey: keys.signing.publicKeyBase64, encryptionPublicKey: keys.encryption.publicKeyBase64 });
      return keys;
    } catch { invalidGrants += 1; /* No provider claim may select a client identity. */ }
  }
  logRemoteAuthDiagnostic('grant_keys_unavailable', {
    reason: !certificates.length ? 'no_target_grant' : !matchingClients ? 'no_matching_client' :
      missingKeys === matchingClients ? 'keys_unavailable' : missingPins ? 'issuer_unpinned' : 'grant_verification_failed',
    candidates: certificates.length, missingKeys, missingPins, invalidGrants,
  });
  return null;
}

/** Match this team's grant to the viewer keys and every current destination. */
export async function hasVerifiedTeamEnrollment(account: string, teamId: string, deviceIds: readonly string[],
  keys: { clientInstanceId: string; signingPublicKey: string; encryptionPublicKey: string }): Promise<boolean> {
  for (const certificate of cachedEnrollments(account)) {
    if (certificate.teamId !== teamId || certificate.clientInstanceId !== keys.clientInstanceId) continue;
    try {
      for (const targetDeviceId of deviceIds) {
        await enrollmentFingerprint(certificate, { ...keys, account, targetDeviceId });
      }
      return true;
    } catch { /* Moved devices and expired grants require fresh verification. */ }
  }
  return false;
}

/** Find an existing trusted issuer to ask when its saved roster predates the target. */
export function getRemoteEnrollmentRefreshIssuer(deviceId: string, account: string): string | null {
  account = account.trim().toLowerCase();
  return cachedEnrollments(account).find(certificate =>
    !certificate.computers.some(computer => computer.deviceId === deviceId) &&
    readVerifiedDeviceFingerprint(certificate.issuerDeviceId,
      JSON.stringify([account, certificate.issuerDeviceId])))?.issuerDeviceId ?? null;
}

/** One proof per bootstrap, no fan-out, polling, or network key discovery. */
export async function prepareRemoteClientEnrollment(deviceId: string, account: string | null | undefined,
  body: { clientInstanceId: string; signingPublicKey: string; encryptionPublicKey: string },
  privateKey?: CryptoKey
): Promise<RemoteClientEnrollmentRequest | null> {
  if (!account) return null;
  account = account.trim().toLowerCase();
  // A computer that revoked this key may accept only its own later local approval.
  const certificates = cachedEnrollments(account)
    .filter(certificate => certificate.clientInstanceId === body.clientInstanceId)
    .sort((a, b) => Number(b.issuerDeviceId === deviceId) - Number(a.issuerDeviceId === deviceId));
  for (const certificate of certificates) {
    try {
      await enrollmentFingerprint(certificate, { account, targetDeviceId: deviceId,
        signingPublicKey: body.signingPublicKey, encryptionPublicKey: body.encryptionPublicKey });
      if (privateKey) {
        const nonce = crypto.randomUUID(), timestamp = String(Date.now());
        const signature = await signRequestWithKey(privateKey, { certificate, targetDeviceId: deviceId }, nonce,
          { version: '2', timestamp, method: 'POST', path: '/auth/enrollment', sessionToken: certificate.signature });
        return { certificate, proof: { timestamp, nonce, signature } };
      }
      const headers = await getSigningHeaders({ certificate, targetDeviceId: deviceId }, {
        method: 'POST', path: '/auth/enrollment', sessionToken: certificate.signature });
      if (headers) return { certificate, proof: { timestamp: headers['x-aglit-request-timestamp'],
        nonce: headers['x-aglit-request-nonce'], signature: headers['x-aglit-request-signature'] } };
    } catch { /* Changed keys or stale enrollment require ordinary local pairing. */ }
  }
  logRemoteAuthDiagnostic('grant_proof_unavailable', { reason: 'proof_unavailable' });
  return null;
}

// A response field alone is never a trust grant. Only the local PAKE caller
// can associate an authenticated exchange key with this exact response object.
const pairedBootstraps = new WeakMap<object, {
  sessionKey: string; exchangeId: string; binding: DevicePairingBinding;
}>();

export type PreparedRemoteDevicePairing = Readonly<{ deviceId: string }>;
type PairingPreparation = {
  binding: DevicePairingBinding; exchangeId: string; message: string; sessionKey: string; expiresAt: number;
};
const preparedPairings = new WeakMap<PreparedRemoteDevicePairing, PairingPreparation>();

/** Discover the code's issuer without minting a session or changing routing. */
export async function prepareRemoteDevicePairing(options: {
  code: string; binding: DevicePairingBinding;
  request(pairing: DevicePairingRequest): Promise<{ authenticated?: unknown; pairing?: unknown } | null>;
}): Promise<PreparedRemoteDevicePairing> {
  const binding = { ...options.binding };
  const client = await startDevicePairingClient(options.code, binding);
  const response = await options.request({ version: 1, stage: 'start', message: client.message });
  if (response?.authenticated === true) throw Error('Device pairing completed before mutual verification.');
  const pairing = response?.pairing as { version?: unknown; exchangeId?: unknown; message?: unknown } | undefined;
  if (!pairing || pairing.version !== 1 || typeof pairing.exchangeId !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(pairing.exchangeId) || typeof pairing.message !== 'string')
    throw Error('Device pairing response is unavailable.');
  const proof = client.finish(pairing.message);
  const token = Object.freeze({ deviceId: binding.deviceId });
  preparedPairings.set(token, { binding, exchangeId: pairing.exchangeId,
    message: proof.message, sessionKey: proof.sessionKey, expiresAt: Date.now() + 120000 });
  return token;
}

export async function authenticateRemoteDevicePairing<T extends {
  authenticated?: unknown; pairing?: unknown;
}>(options: {
  code: string; binding: DevicePairingBinding; prepared?: PreparedRemoteDevicePairing;
  request: (pairing: DevicePairingRequest) => Promise<T | null>;
}): Promise<T | null> {
  const binding = { ...options.binding };
  let exchangeId: string, message: string, sessionKey: string;
  if (options.prepared) {
    const prepared = preparedPairings.get(options.prepared);
    preparedPairings.delete(options.prepared);
    if (!prepared || prepared.expiresAt <= Date.now() ||
        devicePairingContext(prepared.binding) !== devicePairingContext(binding))
      throw Error('Prepared device approval expired or changed.');
    ({ exchangeId, message, sessionKey } = prepared);
  } else {
    const client = await startDevicePairingClient(options.code, binding);
    const response = await options.request({ version: 1, stage: 'start', message: client.message });
    const pairing = response?.pairing as { version?: unknown; exchangeId?: unknown; message?: unknown } | undefined;
    if (!pairing) {
      if (response?.authenticated === true) throw Error('Device pairing cannot fall back to an unverified bootstrap.');
      return response;
    }
    if (response?.authenticated === true) throw Error('Device pairing completed before mutual verification.');
    if (pairing.version !== 1 || typeof pairing.exchangeId !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(pairing.exchangeId) || typeof pairing.message !== 'string')
      throw Error('Device pairing response is invalid.');
    const proof = client.finish(pairing.message);
    exchangeId = pairing.exchangeId; message = proof.message; sessionKey = proof.sessionKey;
  }
  const payload = await options.request({ version: 1, stage: 'finish', exchangeId, message });
  if (payload && (payload.authenticated === true || isRemoteBootstrapEnvelope(payload)))
    pairedBootstraps.set(payload, { sessionKey, exchangeId, binding });
  return payload;
}

/** Preserve PAKE's local, one-response authority when the sealed outer response is opened. */
export function transferPairedBootstrapAssociation(outer: object, opened: object): void {
  const pairing = pairedBootstraps.get(outer);
  if (!pairing) return;
  pairedBootstraps.delete(outer);
  pairedBootstraps.set(opened, pairing);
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
  if (hasRemoteClientEnrollment(deviceId, account)) return false;
  return (!account || !readVerifiedDeviceFingerprint(deviceId, JSON.stringify([account.trim().toLowerCase(), deviceId])));
}

/** Optional public sharing follows identity verification; it never establishes
 * the issuer pin or changes the already admitted client's key pair. */
async function rememberClientEnrollment(value: unknown, expected: ExpectedDeviceIdentity,
  fingerprint: string, clientInstanceId?: string) {
  if (!value) return;
  try {
    const certificate = value as RemoteClientEnrollment;
    if (certificate.issuerDeviceId !== expected.deviceId ||
        clientInstanceId !== undefined && certificate.clientInstanceId !== clientInstanceId)
      throw new Error('Enrollment issuer mismatch');
    await verifyClientEnrollment(certificate, { account: expected.authenticatedEmail,
      signingPublicKey: expected.clientSigningPublicKey, encryptionPublicKey: expected.clientEncryptionPublicKey,
      targetDeviceId: expected.deviceId, issuerFingerprint: fingerprint });
    const previous = cachedEnrollments(expected.authenticatedEmail).filter(item =>
      item.teamId !== certificate.teamId || item.clientInstanceId !== certificate.clientInstanceId ||
      item.issuerDeviceId !== certificate.issuerDeviceId);
    const values = [certificate, ...previous].slice(0, MAX_TEAM_ENROLLMENTS);
    while (values.length > 1 && JSON.stringify(values).length > 1500000) values.pop();
    localStorage.setItem(enrollmentKey(expected.authenticatedEmail), JSON.stringify(values));
    // Only the completed, verified pairing path supplies a client ID here.
    // A regular session or roster refresh cannot change the device preference.
    if (clientInstanceId) {
      const account = expected.authenticatedEmail;
      const deviceId = expected.deviceId;
      const preferences = readPairingPreferences(account).filter(entry => entry.deviceId !== deviceId);
      preferences.unshift({ deviceId, clientInstanceId });
      localStorage.setItem(pairingPreferencesKey(account), JSON.stringify(preferences.slice(0, MAX_TEAM_ENROLLMENTS)));
    }
  } catch { /* Optional sharing cannot invalidate an existing verified connection. */ }
}

export async function verifyRemoteBootstrapIdentity(
  payload: { deviceIdentityProof?: unknown; devicePairingProof?: unknown; clientEnrollment?: unknown },
  expected: ExpectedDeviceIdentity,
  registeredFingerprint?: string | null,
  replacementFingerprint?: string
): Promise<{ verifiedIdentityFingerprint: string; identityVerifiedByUser: boolean; commitReplacement?: () => void }> {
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
  const enrolledFingerprint = registeredFingerprint || null;
  const pairing = pairedBootstraps.get(payload);
  if (replacementFingerprint !== undefined && (!pairing || !/^[a-f0-9]{64}$/.test(replacementFingerprint)))
    throw new Error('Replacing a computer identity requires a fresh approval code and its fingerprint.');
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
    if (enrolledFingerprint && enrolledFingerprint !== fingerprint)
      throw new Error('Registered computer identity changed. Connection refused.');
    if (replacementFingerprint !== undefined && replacementFingerprint !== fingerprint)
      throw new Error('The fingerprint does not match the approving computer. Request a new code and check its fingerprint.');
    await verifyDeviceIdentityProof(proof, expected, fingerprint);
    if (stored && stored !== fingerprint) {
      if (!replacementFingerprint) {
        throw Object.assign(new Error('Computer identity changed. Connection refused; verify the replacement on the original computer.'),
          { code: 'device_identity_replacement_required' });
      }
      return {
        verifiedIdentityFingerprint: fingerprint,
        identityVerifiedByUser: true,
        commitReplacement: () => {
          const current = readVerifiedDeviceFingerprint(expected.deviceId, expected.identityScope ?? '');
          if (current !== stored && current !== fingerprint) throw new Error('Computer verification changed. Try again.');
          localStorage.setItem(scopeKey, fingerprint);
          void rememberClientEnrollment(payload.clientEnrollment, expected, fingerprint, pairing.binding.clientInstanceId);
        },
      };
    }
    // Store only after PAKE, the session/key binding and identity signature pass.
    if (!stored) localStorage.setItem(scopeKey, fingerprint);
    await rememberClientEnrollment(payload.clientEnrollment, expected, fingerprint, pairing.binding.clientInstanceId);
    // The code exchange above is the user's confirmation of this exact computer.
    return { verifiedIdentityFingerprint: fingerprint, identityVerifiedByUser: true };
  }
  if (enrolledFingerprint) {
    if (stored && stored !== enrolledFingerprint)
      throw new Error('Managed computer identity changed. Connection refused.');
    await verifyDeviceIdentityProof(proof, expected, enrolledFingerprint);
    if (!stored) localStorage.setItem(scopeKey, enrolledFingerprint);
    await rememberClientEnrollment(payload.clientEnrollment, expected, enrolledFingerprint);
    return { verifiedIdentityFingerprint: enrolledFingerprint, identityVerifiedByUser: false };
  }
  if (!stored) {
    for (const certificate of cachedEnrollments(expected.authenticatedEmail)) {
      try {
        const fingerprint = await enrollmentFingerprint(certificate, { account: expected.authenticatedEmail,
          targetDeviceId: expected.deviceId, signingPublicKey: expected.clientSigningPublicKey,
          encryptionPublicKey: expected.clientEncryptionPublicKey });
        await verifyDeviceIdentityProof(proof, expected, fingerprint);
        localStorage.setItem(scopeKey, fingerprint);
        await rememberClientEnrollment(payload.clientEnrollment, expected, fingerprint);
        return { verifiedIdentityFingerprint: fingerprint, identityVerifiedByUser: false };
      } catch { /* Try another independently paired issuer, never trust the relay. */ }
    }
    throw Object.assign(new Error('Pair this computer using the code shown on the target computer.'), {
      code: 'device_pairing_required', reason: 'device_pairing_required', status: 401,
    });
  }
  await verifyDeviceIdentityProof(proof, expected, stored);
  await rememberClientEnrollment(payload.clientEnrollment, expected, stored);
  return { verifiedIdentityFingerprint: stored, identityVerifiedByUser: false };
}
