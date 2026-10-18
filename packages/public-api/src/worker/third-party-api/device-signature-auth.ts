import type { KVNamespace } from '@cloudflare/workers-types';
import managedDeviceRegistryRaw from '../../../../pipeline-app/data/managed-device-registry.json';
import {
  normalizeManagedDeviceRegistry,
  type ManagedDeviceRegistryEntry,
} from '../managed-device-registry-types';

export type ThirdPartyDeviceAuthEnv = {
  ENVIRONMENT?: string;
  SCOPED_REMOTE_DEVICES?: KVNamespace;
};

export type DeviceAuthResult =
  | {
      ok: true;
      deviceId: string;
      signedPath: string;
      publicKeyFingerprint?: string;
      ownerUserId?: string;
      ownerEmail?: string;
    }
  | { ok: false; status: number; code: string; message: string };

const SIGNATURE_VERSION = 'v1';
const SIGNATURE_ALGORITHM = 'RSA-SHA256';
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const encoder = new TextEncoder();

const MANAGED_DEVICE_REGISTRY_BY_ID = new Map<string, ManagedDeviceRegistryEntry>(
  normalizeManagedDeviceRegistry(managedDeviceRegistryRaw)
    .filter(entry => typeof entry.deviceId === 'string' && entry.deviceId.trim().length > 0)
    .map(entry => [entry.deviceId!.trim(), entry])
);

const base64Decode = (input: string): Uint8Array => {
  const normalized = input.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
};

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
};

const pemToArrayBuffer = (pem: string): ArrayBuffer => {
  const normalized = pem
    .replace(/-----BEGIN PUBLIC KEY-----/g, '')
    .replace(/-----END PUBLIC KEY-----/g, '')
    .replace(/\s/g, '');
  return toArrayBuffer(base64Decode(normalized));
};

const importPublicKey = async (publicKeyPem: string): Promise<CryptoKey> =>
  crypto.subtle.importKey(
    'spki',
    pemToArrayBuffer(publicKeyPem),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );

const buildCanonicalDeviceRequest = (params: {
  method: string;
  path: string;
  timestamp: string;
  nonce: string;
  deviceId: string;
  bodySha256: string;
}): string =>
  [
    `method=${params.method.toUpperCase()}`,
    `path=${params.path}`,
    `timestamp=${params.timestamp}`,
    `nonce=${params.nonce}`,
    `deviceId=${params.deviceId}`,
    `bodySha256=${params.bodySha256}`,
  ].join('\n');

const readHeader = (headers: Headers, name: string): string =>
  headers.get(name)?.trim() || headers.get(name.toLowerCase())?.trim() || '';

const resolveManagedDevicePublicKey = (deviceId: string): string | null => {
  const registryEntry = MANAGED_DEVICE_REGISTRY_BY_ID.get(deviceId);
  const publicKey = registryEntry?.deviceIdentity?.publicKey?.trim();
  return publicKey || null;
};

const unauthorized = (code: string, message: string): DeviceAuthResult => ({
  ok: false,
  status: 401,
  code,
  message,
});

export const verifyThirdPartyDeviceRequest = async (input: {
  request: Request;
  bodySha256: string;
  expectedPath?: string;
  /** Only scoped employee-file routes authenticate a signed stream manifest. */
  expectedSignatureVersion?: 'v1' | 'asset-v1';
  /** An authoritative workspace roster; when supplied, never fall back to the global registry. */
  trustedPublicKeys?: ReadonlyMap<string, string>;
  env: ThirdPartyDeviceAuthEnv;
}): Promise<DeviceAuthResult> => {
  const { request, bodySha256, expectedPath } = input;
  const headers = request.headers;
  const deviceId = readHeader(headers, 'x-aglit-device-id');
  const timestamp = readHeader(headers, 'x-aglit-request-timestamp');
  const nonce = readHeader(headers, 'x-aglit-request-nonce');
  const signedPath = readHeader(headers, 'x-aglit-signed-path');
  const signedBodySha256 = readHeader(headers, 'x-aglit-body-sha256');
  const signature = readHeader(headers, 'x-aglit-request-signature');
  const version = readHeader(headers, 'x-aglit-signature-version') || SIGNATURE_VERSION;
  const algorithm = readHeader(headers, 'x-aglit-signature-algorithm') || SIGNATURE_ALGORITHM;

  if (!deviceId || !timestamp || !nonce || !signedPath || !signedBodySha256 || !signature) {
    return unauthorized('missing_device_signature', 'Signed device request headers are required.');
  }
  if (
    version !== (input.expectedSignatureVersion ?? SIGNATURE_VERSION) ||
    algorithm !== SIGNATURE_ALGORITHM
  ) {
    return unauthorized('unsupported_signature_metadata', 'Unsupported device signature metadata.');
  }
  if (expectedPath && signedPath !== expectedPath) {
    return unauthorized('signed_path_mismatch', 'Signed path does not match request path.');
  }
  if (signedBodySha256 !== bodySha256) {
    return unauthorized('body_hash_mismatch', 'Signed body hash does not match request body.');
  }

  const timestampMs = Date.parse(timestamp);
  if (!Number.isFinite(timestampMs) || Math.abs(Date.now() - timestampMs) > MAX_CLOCK_SKEW_MS) {
    return unauthorized('signature_expired', 'Device request signature timestamp is expired.');
  }

  const publicKeyPem = input.trustedPublicKeys
    ? input.trustedPublicKeys.get(deviceId)?.trim()
    : resolveManagedDevicePublicKey(deviceId);
  if (!publicKeyPem) {
    return unauthorized('unknown_device', 'Device identity is not registered for 3P API access.');
  }

  const canonical = buildCanonicalDeviceRequest({
    method: request.method,
    path: signedPath,
    timestamp,
    nonce,
    deviceId,
    bodySha256,
  });
  const key = await importPublicKey(publicKeyPem);
  const valid = await crypto.subtle.verify(
    { name: 'RSASSA-PKCS1-v1_5' },
    key,
    toArrayBuffer(base64Decode(signature)),
    encoder.encode(canonical)
  );
  if (!valid) {
    return unauthorized('invalid_signature', 'Device request signature is invalid.');
  }

  return {
    ok: true,
    deviceId,
    signedPath,
    ...(input.trustedPublicKeys
      ? {}
      : {
          publicKeyFingerprint:
            MANAGED_DEVICE_REGISTRY_BY_ID.get(deviceId)?.deviceIdentity?.publicKeyFingerprint,
          ownerUserId:
            MANAGED_DEVICE_REGISTRY_BY_ID.get(deviceId)?.remoteAccess?.ownerUserId?.trim() ||
            MANAGED_DEVICE_REGISTRY_BY_ID.get(deviceId)?.remoteAccess?.registeredByUserId?.trim() ||
            undefined,
          ownerEmail:
            MANAGED_DEVICE_REGISTRY_BY_ID.get(deviceId)
              ?.remoteAccess?.ownerEmail?.trim()
              .toLowerCase() ||
            MANAGED_DEVICE_REGISTRY_BY_ID.get(deviceId)
              ?.remoteAccess?.registeredByEmail?.trim()
              .toLowerCase() ||
            undefined,
        }),
  };
};

export const buildCanonicalThirdPartyDeviceRequest = buildCanonicalDeviceRequest;
