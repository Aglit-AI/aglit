import { sha256 } from '@noble/hashes/sha256';
import * as SecureStore from 'expo-secure-store';
import * as ExpoCrypto from 'expo-crypto';
import * as Device from 'expo-device';
import * as Application from 'expo-application';
import {
  arrayBufferToBase64,
  buildRemoteRequestProof,
  generateNonce,
  decryptPayload,
  type DeviceIdentityProof,
  type RemoteClientEnrollment,
  logRemoteAuthDiagnostic,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import { deriveAESKey, signRaw } from '../utils/mobileSessionCrypto';
import { openRemoteBootstrapEnvelope } from '@aglit-ai/crypto/remote-bootstrap-envelope';

import { inferSigningAlgorithm } from '../config/mobileAppConstants';
import {
  mobileDeviceIdentityStorageKey,
  verifyMobileDeviceIdentity,
  prepareMobileClientEnrollment,
} from '../utils/mobileDeviceIdentity';
import type { RemoteSessionRecord } from './deviceSessionSelection';
import { readTokenIssuedAt } from './mobileWebSessionSync';

export type BootstrapVerifiedMobileDeviceSessionInput = {
  accountId: string;
  deviceId: string;
  clientInstanceId: string;
  signing: {
    privateKeyBase64: string;
    publicKeyBase64: string;
    algorithm?: 'Ed25519' | 'RSA-SHA256';
  };
  encryption: {
    privateKeyBase64: string;
    publicKeyBase64: string;
  };
  headers: Record<string, string>;
  previousSession?: RemoteSessionRecord;
  /** Trusted identity for a first foreground connection to a registered computer. */
  registeredDeviceFingerprint?: string;
  /**
   * The account inventory's identity for this computer, compared with the saved pin only.
   * Unlike registeredDeviceFingerprint, it never permits a first connection.
   */
  inventoryDeviceFingerprint?: string;
  /** Prefer an already verified native certificate when repairing its publication receipt. */
  preferEnrollment?: boolean;
  signal?: AbortSignal;
  isCurrent(): boolean;
  authenticate(
    deviceId: string,
    options: {
      headers?: Record<string, string>;
      body?: unknown;
      credentials?: 'omit' | 'same-origin' | 'include';
      signal?: AbortSignal;
    }
  ): Promise<Response>;
};

let developmentDeviceTag: Promise<string | null> | undefined;

const sessionError = (message: string, status: number): Error & { status: number } =>
  Object.assign(new Error(message), { status });

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value === value.trim();

/**
 * Authenticate one already entitled, pinned device without changing the selected
 * employee, active credentials, notification trust or stored session map.
 * The caller supplies the account/key/entitlement lifetime through isCurrent.
 */
export async function bootstrapVerifiedMobileDeviceSession(
  input: BootstrapVerifiedMobileDeviceSessionInput
): Promise<RemoteSessionRecord> {
  const assertCurrent = () => {
    if (input.signal?.aborted) throw sessionError('Native device authentication timed out', 408);
    if (!input.isCurrent()) throw sessionError('Native device authentication scope changed', 403);
  };
  assertCurrent();
  const accountId = input.accountId.trim().toLowerCase();
  const { deviceId, clientInstanceId } = input;
  const signing = { ...input.signing };
  const encryption = { ...input.encryption };
  if (!accountId || !isNonEmptyString(deviceId) || !isNonEmptyString(clientInstanceId) ||
      !isNonEmptyString(signing?.privateKeyBase64) || !isNonEmptyString(signing.publicKeyBase64) ||
      !isNonEmptyString(encryption?.privateKeyBase64) || !isNonEmptyString(encryption.publicKeyBase64)) {
    throw sessionError('Native client keys unavailable', 403);
  }

  let oldPin: string | null;
  try {
    assertCurrent();
    oldPin = await SecureStore.getItemAsync(mobileDeviceIdentityStorageKey(accountId, deviceId));
    assertCurrent();
  } catch {
    assertCurrent();
    throw sessionError('Device pairing unavailable', 403);
  }
  const signingKeyAlgorithm = signing.algorithm ?? inferSigningAlgorithm(signing.publicKeyBase64);
  if (!signingKeyAlgorithm) throw sessionError('Native client signing algorithm unavailable', 403);
  const enrollment = await prepareMobileClientEnrollment({ account: accountId, targetDeviceId: deviceId,
    clientInstanceId, signingPublicKey: signing.publicKeyBase64, encryptionPublicKey: encryption.publicKeyBase64,
    privateKey: signing.privateKeyBase64, algorithm: signingKeyAlgorithm });
  assertCurrent();
  if (__DEV__) {
    // Correlate a native requester with the computer approval without logging
    // reusable IDs, credentials, code contents or any key material.
    const tag = (value: string) => Array.from(sha256(value).slice(0, 6), byte => byte.toString(16).padStart(2, '0')).join('');
    const clientTag = tag(clientInstanceId);
    const runtime = globalThis as typeof globalThis & { __aglitDevAuthContextTag?: string };
    const runtimeTag = runtime.__aglitDevAuthContextTag ??= tag(arrayBufferToBase64(ExpoCrypto.getRandomBytes(16)));
    console.info('[native auth client]', { at: new Date().toISOString(), clientTag, runtimeTag, targetTag: tag(deviceId),
      appId: Application.applicationId, build: Application.nativeBuildVersion,
      model: Device.modelName, physicalDevice: Device.isDevice,
      hasEnrollment: Boolean(enrollment), hasPreviousSession: Boolean(input.previousSession?.sessionToken) });
    if (Device.isDevice && Device.osName === 'iOS') {
      developmentDeviceTag ??= Application.getIosIdForVendorAsync()
        .then(value => value ? tag('aglit-development-correlation:' + value) : null).catch(() => null);
      void developmentDeviceTag.then(deviceTag => {
        if (deviceTag) console.info('[native auth origin]', { at: new Date().toISOString(), clientTag, runtimeTag,
          deviceTag, appId: Application.applicationId, build: Application.nativeBuildVersion });
      });
    }
  }
  const registeredFingerprint = input.registeredDeviceFingerprint;
  const hasRegisteredIdentity = typeof registeredFingerprint === 'string' && /^[a-f0-9]{64}$/.test(registeredFingerprint);
  if ((!oldPin && !enrollment && !hasRegisteredIdentity) || (oldPin && !/^[0-9a-f]{64}$/.test(oldPin))) {
    throw sessionError('Device pairing required', 403);
  }

  const headers: Record<string, string> = { ...input.headers };
  for (const name of Object.keys(headers)) {
    const normalized = name.toLowerCase();
    if (normalized === 'x-aglit-remote-session' || normalized === 'x-aglit-encrypted' ||
        normalized.startsWith('x-aglit-request-') || normalized === 'content-type' ||
        normalized === 'x-requested-with' || normalized === 'x-aglit-client-instance') {
      delete headers[name];
    }
  }
  headers['Content-Type'] = 'application/json';
  headers['X-Requested-With'] = 'XMLHttpRequest';
  headers['X-Aglit-Client-Instance'] = clientInstanceId;
  const requestNonce = arrayBufferToBase64(ExpoCrypto.getRandomBytes(32))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  headers['X-Aglit-Bootstrap-Version'] = '2';
  headers['X-Aglit-Bootstrap-Nonce'] = requestNonce;

  const body = {
    deviceId, deviceLabel: 'Mobile Device', clientInstanceId,
    signingPublicKey: signing.publicKeyBase64,
    signingKeyAlgorithm,
    encryptionPublicKey: encryption.publicKeyBase64,
    encryptionKeyAlgorithm: 'ECDH-P256',
  };
  const previous = input.previousSession;
  let resume: { sessionToken: string; nonce: string; timestamp: string; signature: string } | undefined;
  if (!(input.preferEnrollment && enrollment) && previous?.sessionToken &&
      previous.verifiedAccountId === accountId && previous.verifiedIdentityFingerprint === oldPin) {
    const nonce = generateNonce(), timestamp = String(Date.now());
    // Bind the destination, client identity and this bootstrap challenge to the
    // signing key enrolled by the completed native/WebView verification.
    const signedBody = { ...body, bootstrapNonce: requestNonce };
    const hex = (bytes: Uint8Array) => Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
    const data = buildRemoteRequestProof(
      { version: '2', timestamp, method: 'POST', path: '/auth/resume', sessionToken: previous.sessionToken },
      nonce, hex(sha256(JSON.stringify(signedBody))), hex(sha256(previous.sessionToken)));
    const signature = signRaw(signing.privateKeyBase64, data, body.signingKeyAlgorithm);
    assertCurrent();
    resume = { sessionToken: previous.sessionToken, nonce, timestamp, signature };
  }

  // Only a foreground caller with current inventory may attempt a first
  // session. The computer still enforces its device-code policy.
  if (!resume && !enrollment && !hasRegisteredIdentity) {
    logRemoteAuthDiagnostic('native_restore_result', { reason: 'missing_pairing',
      hadSession: Boolean(previous?.sessionToken), hadGrant: false, native: true });
    throw sessionError('Device pairing required', 403);
  }

  const authenticate = async () => {
    assertCurrent();
    const response = await input.authenticate(deviceId, {
      headers,
      credentials: 'include',
      signal: input.signal,
      body: {
        ...body,
        ...(resume ? { resume } : enrollment ? { enrollment: enrollment.request } : {}),
      },
    });
    assertCurrent();
    return response;
  };
  let response: Response;
  try {
    response = await authenticate();
    if (resume && enrollment && response.status === 401) {
      const failure = await response.clone().json().catch(() => null);
      assertCurrent();
      logRemoteAuthDiagnostic('native_restore_result', { reason: failure?.reason,
        status: response.status, hadSession: true, hadGrant: true, native: true });
      // A short-lived session can expire independently of the saved pairing.
      // Retry once using its signed certificate; the server still checks current
      // account access, key possession, destination and enrollment revocation.
      // Scope, key and signature failures must retain the normal verification flow.
      if (failure?.reason === 'session_resume_denied_session') {
        resume = undefined;
        response = await authenticate();
      }
    }
  } catch (error) {
    assertCurrent();
    logRemoteAuthDiagnostic('native_restore_result', { reason: 'transport_failed',
      hadSession: Boolean(resume), hadGrant: Boolean(enrollment), native: true });
    throw sessionError('Native device authentication transport failed',
      error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name) ? 408 :
        error instanceof TypeError ? 503 : 403);
  }
  if (!response.ok) {
    let reason = '';
    try {
      const failure: unknown = await response.json();
      assertCurrent();
      const value = failure && typeof failure === 'object' ? (failure as { reason?: unknown }).reason : null;
      logRemoteAuthDiagnostic('native_restore_result', { reason: value, status: response.status,
        hadSession: Boolean(resume), hadGrant: Boolean(enrollment), native: true });
      if (typeof value === 'string' && /^session_resume_denied_(scope|destination|session|keys|missing_server_key|signing_key|signing_algorithm|encryption_key|encryption_algorithm|possession(_(invalid_signature|signature_expired|nonce_reused))?|account|context)$/.test(value)) reason = ' (' + value + ')';
    } catch { assertCurrent(); }
    const failure = sessionError('Device authentication failed HTTP ' + response.status + reason, response.status);
    if (response.status === 401 && reason === ' (session_resume_denied_encryption_key)')
      Object.assign(failure, { code: 'MOBILE_DEVICE_SESSION_KEY_MISMATCH' });
    throw failure;
  }

  let payload: Record<string, unknown>;
  try {
    assertCurrent();
    const value: unknown = await response.json();
    assertCurrent();
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw sessionError('Verified device bootstrap required', 403);
    }
    if ((value as Record<string, unknown>).requiresTwoFactor === true) {
      logRemoteAuthDiagnostic('verification_prompt', { reason: (value as Record<string, unknown>).reason,
        status: response.status, hadSession: Boolean(resume), hadGrant: Boolean(enrollment), native: true });
      throw sessionError('Device pairing required', 403);
    }
    payload = await openRemoteBootstrapEnvelope<Record<string, unknown>>(value, {
      requestNonce,
      httpStatus: response.status,
      path: '/remote-access/api/auth',
      deviceId,
      authenticatedEmail: accountId,
      clientEncryptionPublicKey: encryption.publicKeyBase64,
      clientSigningPublicKey: signing.publicKeyBase64,
    }, (envelope, serverPublicKey) =>
      decryptPayload(deriveAESKey(encryption.privateKeyBase64, serverPublicKey), envelope));
    assertCurrent();
  } catch (error) {
    assertCurrent();
    if (error instanceof Error && error.message === 'Device pairing required') throw error;
    if (error instanceof Error && ['Encrypted remote bootstrap required', 'Remote bootstrap binding failed'].includes(error.message))
      throw sessionError(error.message, 403);
    throw sessionError('Verified device bootstrap decryption failed', 403);
  }
  if (resume && (!previous || payload.sessionId !== previous.sessionId || payload.sessionToken !== previous.sessionToken))
    throw sessionError('Native session resume binding changed', 403);
  const proof = payload.deviceIdentityProof as DeviceIdentityProof | undefined;
  if (payload.authenticated !== true || !isNonEmptyString(payload.sessionId) ||
      !isNonEmptyString(payload.sessionToken) || !isNonEmptyString(payload.serverEncryptionPublicKey) ||
      typeof payload.authenticatedEmail !== 'string' ||
      payload.authenticatedEmail.trim().toLowerCase() !== accountId ||
      !proof || typeof proof !== 'object' || !isNonEmptyString(proof.identityPublicKey)) {
    const missing = [payload.authenticated === true ? '' : 'authentication',
      isNonEmptyString(payload.sessionId) ? '' : 'session-id',
      isNonEmptyString(payload.sessionToken) ? '' : 'session-token',
      isNonEmptyString(payload.serverEncryptionPublicKey) ? '' : 'server-key',
      typeof payload.authenticatedEmail === 'string' && payload.authenticatedEmail.trim().toLowerCase() === accountId ? '' : 'account',
      proof && typeof proof === 'object' && isNonEmptyString(proof.identityPublicKey) ? '' : 'identity-proof'].filter(Boolean);
    throw sessionError('Verified device bootstrap missing ' + missing.join(', '), 403);
  }

  let fingerprint: string;
  try {
    assertCurrent();
    fingerprint = await verifyMobileDeviceIdentity({
      accountId,
      proof,
      registeredDeviceFingerprint: hasRegisteredIdentity ? registeredFingerprint
        : oldPin ? input.inventoryDeviceFingerprint : undefined,
      // The authenticated response may renew the team grant or its roster.
      // Verify and persist that certificate instead of re-saving the old one.
      clientEnrollment: (payload.clientEnrollment as RemoteClientEnrollment | undefined) ??
        enrollment?.request.certificate,
      expected: {
        deviceId,
        sessionId: payload.sessionId,
        sessionToken: payload.sessionToken,
        authenticatedEmail: accountId,
        clientEncryptionPublicKey: encryption.publicKeyBase64,
        clientSigningPublicKey: signing.publicKeyBase64,
        serverEncryptionPublicKey: payload.serverEncryptionPublicKey,
      },
      isScopeCurrent: () => {
        try { assertCurrent(); return true; } catch { return false; }
      },
    });
    assertCurrent();
  } catch (error) {
    assertCurrent();
    console.warn('[mobile-device-session] Device identity verification failed', deviceId, error instanceof Error ? error.message : String(error));
    if ((error as { code?: string } | null)?.code === 'MOBILE_DEVICE_IDENTITY_CHANGED')
      throw Object.assign(sessionError('Device pairing required', 403), { code: 'MOBILE_DEVICE_IDENTITY_CHANGED' });
    throw sessionError('Device identity verification failed', 403);
  }

  return {
    sessionId: payload.sessionId,
    sessionToken: payload.sessionToken,
    tokenIssuedAt: readTokenIssuedAt(previous, payload.sessionToken, proof),
    serverPublicKey: payload.serverEncryptionPublicKey,
    verifiedAccountId: accountId,
    verifiedIdentityFingerprint: fingerprint,
    verifiedIdentityPublicKey: proof.identityPublicKey,
  };
}
