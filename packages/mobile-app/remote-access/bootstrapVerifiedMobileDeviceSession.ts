import * as SecureStore from 'expo-secure-store';
import * as ExpoCrypto from 'expo-crypto';
import {
  arrayBufferToBase64,
  decryptPayload,
  deriveAESKey,
  getManagedDeviceIdentityFingerprint,
  type DeviceIdentityProof,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import { openRemoteBootstrapEnvelope } from '@aglit-ai/crypto/remote-bootstrap-envelope';

import { inferSigningAlgorithm } from '../config/mobileAppConstants';
import {
  mobileDeviceIdentityStorageKey,
  verifyMobileDeviceIdentity,
  prepareMobileClientEnrollment,
} from '../utils/mobileDeviceIdentity';
import type { RemoteSessionRecord } from './deviceSessionSelection';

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
  const enrollment = await prepareMobileClientEnrollment({ account: accountId, targetDeviceId: deviceId,
    clientInstanceId, signingPublicKey: signing.publicKeyBase64, encryptionPublicKey: encryption.publicKeyBase64,
    privateKey: signing.privateKeyBase64, algorithm: signing.algorithm ?? inferSigningAlgorithm(signing.publicKeyBase64) });
  assertCurrent();
  const managedPin = getManagedDeviceIdentityFingerprint(deviceId);
  if ((!oldPin && !managedPin && !enrollment) || (oldPin && !/^[0-9a-f]{64}$/.test(oldPin)) ||
      (managedPin && oldPin && managedPin !== oldPin)) {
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

  let response: Response;
  try {
    assertCurrent();
    response = await input.authenticate(deviceId, {
      headers,
      credentials: 'include',
      signal: input.signal,
      body: {
        deviceLabel: 'Mobile Device',
        clientInstanceId,
        signingPublicKey: signing.publicKeyBase64,
        signingKeyAlgorithm: signing.algorithm ?? inferSigningAlgorithm(signing.publicKeyBase64),
        encryptionPublicKey: encryption.publicKeyBase64,
        encryptionKeyAlgorithm: 'ECDH-P256',
        ...(enrollment ? { enrollment: enrollment.request } : {}),
      },
    });
    assertCurrent();
  } catch (error) {
    assertCurrent();
    throw sessionError('Native device authentication transport failed',
      error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name) ? 408 :
        error instanceof TypeError ? 503 : 403);
  }
  if (!response.ok) throw sessionError('Device authentication failed', response.status);

  let payload: Record<string, unknown>;
  try {
    assertCurrent();
    const value: unknown = await response.json();
    assertCurrent();
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw sessionError('Verified device bootstrap required', 403);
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
  } catch {
    assertCurrent();
    throw sessionError('Verified device bootstrap required', 403);
  }
  const proof = payload.deviceIdentityProof as DeviceIdentityProof | undefined;
  if (payload.authenticated !== true || !isNonEmptyString(payload.sessionId) ||
      !isNonEmptyString(payload.sessionToken) || !isNonEmptyString(payload.serverEncryptionPublicKey) ||
      typeof payload.authenticatedEmail !== 'string' ||
      payload.authenticatedEmail.trim().toLowerCase() !== accountId ||
      !proof || typeof proof !== 'object' || !isNonEmptyString(proof.identityPublicKey)) {
    throw sessionError('Verified device bootstrap required', 403);
  }

  let fingerprint: string;
  try {
    assertCurrent();
    fingerprint = await verifyMobileDeviceIdentity({
      accountId,
      proof,
      clientEnrollment: enrollment?.request.certificate,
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
  } catch {
    assertCurrent();
    throw sessionError('Device identity verification failed', 403);
  }

  return {
    sessionId: payload.sessionId,
    sessionToken: payload.sessionToken,
    serverPublicKey: payload.serverEncryptionPublicKey,
    verifiedAccountId: accountId,
    verifiedIdentityFingerprint: fingerprint,
    verifiedIdentityPublicKey: proof.identityPublicKey,
  };
}
