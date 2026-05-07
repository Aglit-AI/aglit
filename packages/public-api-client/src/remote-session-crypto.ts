import { gcm } from '@noble/ciphers/aes';
import { p256 } from '@noble/curves/p256';
import { sha256 } from '@noble/hashes/sha256';

import { buildRemoteSessionHeaders } from './remote-session-client';

const ENCRYPTED_PAYLOAD_ALGORITHM = 'AES-256-GCM';
const AES_GCM_NONCE_LENGTH = 12;

export type RemoteSessionEncryptedPayloadEnvelope = {
  _aglitEncrypted: true;
  algorithm: typeof ENCRYPTED_PAYLOAD_ALGORITHM;
  nonce: string;
  ciphertext: string;
};

export type RemoteSessionSigningMaterial = {
  privateKeyBase64?: string | null;
  algorithm?: 'Ed25519' | 'RSA-SHA256' | string | null;
};

export type RemoteSessionEcdhMaterial = {
  privateKeyBase64?: string | null;
  serverPublicKeyBase64?: string | null;
};

export type RemoteSessionCryptoProvider = {
  signing?: RemoteSessionSigningMaterial | null;
  encryption?: RemoteSessionEcdhMaterial | null;
  remoteSessionToken?: string | null;
  bearerToken?: string | null;
  headers?: Record<string, string>;
  randomBytes: (length: number) => Uint8Array;
  generateNonce: () => string;
  signRequest: (params: {
    privateKeyBase64: string;
    body: unknown;
    nonce: string;
    algorithm: 'Ed25519' | 'RSA-SHA256';
  }) => string;
  getCachedAesKey?: () => Uint8Array | ArrayBuffer | null | undefined;
  setCachedAesKey?: (key: Uint8Array) => void;
};

export type RemoteSessionSigningProvider = Pick<
  RemoteSessionCryptoProvider,
  'signing' | 'remoteSessionToken' | 'bearerToken' | 'headers' | 'generateNonce' | 'signRequest'
>;

const normalizeSigningAlgorithm = (
  algorithm: RemoteSessionSigningMaterial['algorithm']
): 'Ed25519' | 'RSA-SHA256' => (algorithm === 'RSA-SHA256' ? 'RSA-SHA256' : 'Ed25519');

const normalizeBytes = (value: Uint8Array | ArrayBuffer): Uint8Array =>
  value instanceof Uint8Array ? value : new Uint8Array(value);

const arrayBufferToBase64 = (buffer: Uint8Array | ArrayBuffer): string => {
  const bytes = normalizeBytes(buffer);
  let binary = '';
  for (let index = 0; index < bytes.byteLength; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  if (typeof btoa === 'function') {
    return btoa(binary);
  }
  return Buffer.from(bytes).toString('base64');
};

const base64ToUint8Array = (value: string): Uint8Array => {
  const normalized = value.replace(/[\s\r\n]/g, '');
  if (typeof atob === 'function') {
    const binary = atob(normalized);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  }
  return new Uint8Array(Buffer.from(normalized, 'base64'));
};

const encodeUtf8 = (value: string): Uint8Array => {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(value);
  }
  const utf8: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    let code = value.charCodeAt(index);
    if (code < 0x80) {
      utf8.push(code);
    } else if (code < 0x800) {
      utf8.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0xd800 || code >= 0xe000) {
      utf8.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      index += 1;
      code = 0x10000 + (((code & 0x3ff) << 10) | (value.charCodeAt(index) & 0x3ff));
      utf8.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  return new Uint8Array(utf8);
};

const extractP256PublicKeyFromSpki = (spkiBytes: Uint8Array): Uint8Array => {
  if (spkiBytes.length === 91) {
    return spkiBytes.slice(26);
  }
  if (spkiBytes.length === 65 && spkiBytes[0] === 0x04) {
    return spkiBytes;
  }
  if (spkiBytes.length === 33 && (spkiBytes[0] === 0x02 || spkiBytes[0] === 0x03)) {
    return spkiBytes;
  }
  throw new Error(`Invalid P-256 public key length: ${spkiBytes.length}`);
};

export const deriveRemoteSessionAesKeyFromEcdh = (
  material: RemoteSessionEcdhMaterial
): Uint8Array => {
  if (!material.privateKeyBase64 || !material.serverPublicKeyBase64) {
    throw new Error('Remote session ECDH material is missing');
  }

  let privateKey = base64ToUint8Array(material.privateKeyBase64);
  if (privateKey.length === 33 && privateKey[32] === 0) {
    privateKey = privateKey.slice(0, 32);
  }
  if (privateKey.length !== 32) {
    throw new Error(`Invalid P-256 private key length: ${privateKey.length}`);
  }

  const serverPublicKey = extractP256PublicKeyFromSpki(
    base64ToUint8Array(material.serverPublicKeyBase64)
  );
  const sharedPoint = p256.getSharedSecret(privateKey, serverPublicKey);
  const sharedSecret = sharedPoint.slice(1, 33);
  return sha256(sharedSecret);
};

export const encryptRemoteSessionPayload = (
  payload: unknown,
  aesKey: Uint8Array | ArrayBuffer,
  randomBytes: (length: number) => Uint8Array
): RemoteSessionEncryptedPayloadEnvelope => {
  const nonce = randomBytes(AES_GCM_NONCE_LENGTH);
  const plaintext = encodeUtf8(JSON.stringify(payload ?? {}));
  const cipher = gcm(normalizeBytes(aesKey), nonce);
  const ciphertext = cipher.encrypt(plaintext);
  return {
    _aglitEncrypted: true,
    algorithm: ENCRYPTED_PAYLOAD_ALGORITHM,
    nonce: arrayBufferToBase64(nonce),
    ciphertext: arrayBufferToBase64(ciphertext),
  };
};

export const isRemoteSessionEncryptedPayload = (
  payload: unknown
): payload is RemoteSessionEncryptedPayloadEnvelope => {
  const envelope = payload as Partial<RemoteSessionEncryptedPayloadEnvelope> | null;
  return Boolean(
    envelope &&
    typeof envelope === 'object' &&
    envelope._aglitEncrypted === true &&
    envelope.algorithm === ENCRYPTED_PAYLOAD_ALGORITHM &&
    typeof envelope.nonce === 'string' &&
    typeof envelope.ciphertext === 'string'
  );
};

const buildRemoteSessionSigningHeaders = (
  body: unknown,
  provider: RemoteSessionSigningProvider
): Record<string, string> | null => {
  const signing = provider.signing ?? null;
  const privateKeyBase64 =
    typeof signing?.privateKeyBase64 === 'string' ? signing.privateKeyBase64.trim() : '';
  if (!privateKeyBase64) {
    return null;
  }

  const nonce = provider.generateNonce();
  return {
    'x-aglit-request-nonce': nonce,
    'x-aglit-request-signature': provider.signRequest({
      privateKeyBase64,
      body,
      nonce,
      algorithm: normalizeSigningAlgorithm(signing?.algorithm),
    }),
  };
};

export const prepareSignedRemoteSessionRequest = (
  body: unknown,
  provider: RemoteSessionSigningProvider
): { headers: Record<string, string>; jsonBody: unknown } => {
  const jsonBody = body ?? {};
  const signingHeaders = buildRemoteSessionSigningHeaders(jsonBody, provider);

  return {
    headers: buildRemoteSessionHeaders({
      headers: provider.headers,
      bearerToken: provider.bearerToken,
      remoteSessionToken: provider.remoteSessionToken,
      signingHeaders,
      payload: jsonBody,
    }),
    jsonBody,
  };
};

export const prepareEncryptedRemoteSessionRequest = (
  body: unknown,
  provider: RemoteSessionCryptoProvider
): { headers: Record<string, string>; jsonBody: unknown } => {
  const cachedKey = provider.getCachedAesKey?.();
  const aesKey = cachedKey
    ? normalizeBytes(cachedKey)
    : deriveRemoteSessionAesKeyFromEcdh(provider.encryption ?? {});
  if (!cachedKey) {
    provider.setCachedAesKey?.(aesKey);
  }
  const jsonBody = isRemoteSessionEncryptedPayload(body)
    ? body
    : encryptRemoteSessionPayload(body, aesKey, provider.randomBytes);
  const signingHeaders = buildRemoteSessionSigningHeaders(jsonBody, provider);

  return {
    headers: buildRemoteSessionHeaders({
      headers: provider.headers,
      bearerToken: provider.bearerToken,
      remoteSessionToken: provider.remoteSessionToken,
      signingHeaders,
      payload: jsonBody,
    }),
    jsonBody,
  };
};
