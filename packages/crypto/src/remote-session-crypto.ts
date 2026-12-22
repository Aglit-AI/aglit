import { gcm } from '@noble/ciphers/aes';
import { p256 } from '@noble/curves/p256';
import { sha256 } from '@noble/hashes/sha256';

import { buildRemoteSessionHeaders } from './remote-session-client';
import { buildRemoteRequestProof } from './request-proof';
import { unwrapRemoteResponse } from './remote-channel-binding';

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
  requestContext?: { method: string; path: string; timestamp?: string };
  bearerToken?: string | null;
  headers?: Record<string, string>;
  randomBytes: (length: number) => Uint8Array;
  generateNonce: () => string;
  signRequest: (params: {
    privateKeyBase64: string;
    body: unknown;
    nonce: string;
    dataToSign: string;
    algorithm: 'Ed25519' | 'RSA-SHA256';
  }) => string;
  getCachedAesKey?: () => Uint8Array | ArrayBuffer | null | undefined;
  setCachedAesKey?: (key: Uint8Array) => void;
};

export type RemoteSessionSigningProvider = Pick<
  RemoteSessionCryptoProvider,
  'signing' | 'encryption' | 'remoteSessionToken' | 'requestContext' | 'bearerToken' | 'headers' | 'generateNonce' | 'signRequest'
>;

const normalizeSigningAlgorithm = (
  algorithm: RemoteSessionSigningMaterial['algorithm']
): 'Ed25519' | 'RSA-SHA256' => (algorithm === 'RSA-SHA256' ? 'RSA-SHA256' : 'Ed25519');

const normalizeBytes = (value: Uint8Array | ArrayBuffer): Uint8Array =>
  value instanceof Uint8Array ? value : new Uint8Array(value);

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export const remoteSessionBytesToBase64 = (buffer: Uint8Array | ArrayBuffer): string => {
  const bytes = normalizeBytes(buffer);
  let result = '';
  for (let index = 0; index < bytes.byteLength; index += 3) {
    const a = bytes[index];
    const b = index + 1 < bytes.byteLength ? bytes[index + 1] : 0;
    const c = index + 2 < bytes.byteLength ? bytes[index + 2] : 0;
    const triplet = (a << 16) | (b << 8) | c;
    result += BASE64_CHARS[(triplet >> 18) & 0x3f];
    result += BASE64_CHARS[(triplet >> 12) & 0x3f];
    result += index + 1 < bytes.byteLength ? BASE64_CHARS[(triplet >> 6) & 0x3f] : '=';
    result += index + 2 < bytes.byteLength ? BASE64_CHARS[triplet & 0x3f] : '=';
  }
  return result;
};

export const remoteSessionBinaryStringToBytes = (value: string): Uint8Array => {
  const bytes = new Uint8Array(value.length);
  for (let index = 0; index < value.length; index += 1) {
    bytes[index] = value.charCodeAt(index);
  }
  return bytes;
};

export const remoteSessionBase64ToBytes = (value: string): Uint8Array => {
  let normalized = value.replace(/[\s\r\n]/g, '');
  const remainder = normalized.length % 4;
  if (remainder === 2) {
    normalized += '==';
  } else if (remainder === 3) {
    normalized += '=';
  }

  const lookup: number[] = [];
  for (let index = 0; index < BASE64_CHARS.length; index += 1) {
    lookup[BASE64_CHARS.charCodeAt(index)] = index;
  }

  let paddingCount = 0;
  if (normalized.endsWith('=')) {
    paddingCount += 1;
    if (normalized.endsWith('==')) {
      paddingCount += 1;
    }
  }
  const outputLength = Math.floor(normalized.length / 4) * 3 - paddingCount;
  const bytes = new Uint8Array(outputLength);
  let outputIndex = 0;
  for (let index = 0; index < normalized.length; index += 4) {
    const a = lookup[normalized.charCodeAt(index)] || 0;
    const b = lookup[normalized.charCodeAt(index + 1)] || 0;
    const c = lookup[normalized.charCodeAt(index + 2)] || 0;
    const d = lookup[normalized.charCodeAt(index + 3)] || 0;
    const triplet = (a << 18) | (b << 12) | (c << 6) | d;
    if (outputIndex < outputLength) bytes[outputIndex++] = (triplet >> 16) & 0xff;
    if (outputIndex < outputLength) bytes[outputIndex++] = (triplet >> 8) & 0xff;
    if (outputIndex < outputLength) bytes[outputIndex++] = triplet & 0xff;
  }
  return bytes;
};

export const remoteSessionEncodeUtf8 = (value: string): Uint8Array => {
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

export const remoteSessionDecodeUtf8 = (bytes: Uint8Array): string => {
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder().decode(bytes);
  }
  let result = '';
  let index = 0;
  while (index < bytes.length) {
    const byte1 = bytes[index++];
    if (byte1 < 0x80) {
      result += String.fromCharCode(byte1);
    } else if (byte1 < 0xe0) {
      const byte2 = bytes[index++];
      result += String.fromCharCode(((byte1 & 0x1f) << 6) | (byte2 & 0x3f));
    } else if (byte1 < 0xf0) {
      const byte2 = bytes[index++];
      const byte3 = bytes[index++];
      result += String.fromCharCode(
        ((byte1 & 0x0f) << 12) | ((byte2 & 0x3f) << 6) | (byte3 & 0x3f)
      );
    } else {
      const byte2 = bytes[index++];
      const byte3 = bytes[index++];
      const byte4 = bytes[index++];
      const codepoint =
        ((byte1 & 0x07) << 18) |
        ((byte2 & 0x3f) << 12) |
        ((byte3 & 0x3f) << 6) |
        (byte4 & 0x3f);
      const surrogate = codepoint - 0x10000;
      result += String.fromCharCode(0xd800 + (surrogate >> 10), 0xdc00 + (surrogate & 0x3ff));
    }
  }
  return result;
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

  let privateKey = remoteSessionBase64ToBytes(material.privateKeyBase64);
  // The scalar is big-endian. A 33-byte encoding carries a leading 0x00 sign byte
  // (signed big-number exports); only that byte may be removed.
  if (privateKey.length === 33 && privateKey[0] === 0) {
    privateKey = privateKey.slice(1);
  }
  // Big-number exports (Node ECDH.getPrivateKey, some JWK encoders) drop leading
  // zero bytes, so about one key in 256 arrives 31 bytes long and one in 65,536
  // arrives 30 bytes long. It is the same scalar; restore the fixed width instead
  // of refusing the session. Anything shorter is treated as a damaged key.
  if (privateKey.length === 30 || privateKey.length === 31) {
    const padded = new Uint8Array(32);
    padded.set(privateKey, 32 - privateKey.length);
    privateKey = padded;
  }
  if (privateKey.length !== 32) {
    throw new Error(`Invalid P-256 private key length: ${privateKey.length}`);
  }

  const serverPublicKey = extractP256PublicKeyFromSpki(
    remoteSessionBase64ToBytes(material.serverPublicKeyBase64)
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
  const plaintext = remoteSessionEncodeUtf8(JSON.stringify(payload ?? {}));
  const cipher = gcm(normalizeBytes(aesKey), nonce);
  const ciphertext = cipher.encrypt(plaintext);
  return {
    _aglitEncrypted: true,
    algorithm: ENCRYPTED_PAYLOAD_ALGORITHM,
    nonce: remoteSessionBytesToBase64(nonce),
    ciphertext: remoteSessionBytesToBase64(ciphertext),
  };
};

export const decryptRemoteSessionPayload = (
  aesKey: Uint8Array | ArrayBuffer,
  envelope: RemoteSessionEncryptedPayloadEnvelope
): unknown => {
  const nonce = remoteSessionBase64ToBytes(envelope.nonce);
  const ciphertext = remoteSessionBase64ToBytes(envelope.ciphertext);
  const cipher = gcm(normalizeBytes(aesKey), nonce);
  const plaintext = cipher.decrypt(ciphertext);
  return JSON.parse(remoteSessionDecodeUtf8(plaintext));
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
): Record<string, string> => {
  const signing = provider.signing ?? null;
  const privateKeyBase64 =
    typeof signing?.privateKeyBase64 === 'string' ? signing.privateKeyBase64.trim() : '';
  if (!privateKeyBase64) throw new Error('Remote request signing key is missing');
  const context = provider.requestContext;
  const sessionToken = provider.remoteSessionToken;
  if (!context?.method || !context.path || !sessionToken) {
    throw new Error('Remote request proof requires method, path and session token');
  }
  const nonce = provider.generateNonce();
  const timestamp = context.timestamp ?? String(Date.now());
  const hashHex = (value: string): string => Array.from(sha256(remoteSessionEncodeUtf8(value)))
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
  const dataToSign = buildRemoteRequestProof(
    { version: '2', timestamp, method: context.method, path: context.path, sessionToken },
    nonce, hashHex(JSON.stringify(body ?? {})), hashHex(sessionToken)
  );
  return {
    'x-aglit-request-version': '2',
    'x-aglit-request-timestamp': timestamp,
    'x-aglit-request-nonce': nonce,
    'x-aglit-request-signature': provider.signRequest({
      privateKeyBase64, body, nonce, dataToSign,
      algorithm: normalizeSigningAlgorithm(signing?.algorithm),
    }),
  };
};

export type RemoteSessionResponseDecoder = (envelope: unknown, httpStatus?: number) => unknown;
export type PreparedRemoteSessionRequest = {
  headers: Record<string, string>; jsonBody: unknown; decryptResponse?: RemoteSessionResponseDecoder;
};

/**
 * Capture the request's own key and nonce so concurrent device switches cannot rebind a response.
 * The decoder returns a promise only when `openPayload` does.
 */
export function createRemoteSessionResponseDecoder(
  material: RemoteSessionEcdhMaterial | Uint8Array | ArrayBuffer,
  requestNonce: string,
  openPayload: typeof decryptRemoteSessionPayload = decryptRemoteSessionPayload
): RemoteSessionResponseDecoder {
  const key = material instanceof Uint8Array || material instanceof ArrayBuffer
    ? new Uint8Array(normalizeBytes(material)) : deriveRemoteSessionAesKeyFromEcdh(material);
  let consumed = false;
  return (envelope, httpStatus = 200) => {
    if (consumed) throw new Error('Remote response already consumed');
    consumed = true;
    try {
      if (!isRemoteSessionEncryptedPayload(envelope)) throw new Error('Encrypted remote response required');
      const opened = openPayload(key, envelope);
      const unwrap = (value: unknown) => unwrapRemoteResponse(value, requestNonce, httpStatus);
      // The phone opens a large reply in slices, from its own copy of the key.
      return typeof (opened as PromiseLike<unknown> | null)?.then === 'function'
        ? (opened as PromiseLike<unknown>).then(unwrap) : unwrap(opened);
    } finally { key.fill(0); }
  };
}

/** Plain authentication errors cannot provide success data, keys, or metadata. */
export async function readRemoteSessionJsonResponse<T>(
  response: { ok: boolean; status: number; text(): Promise<string> },
  decoder?: RemoteSessionResponseDecoder
): Promise<T> {
  const text = await response.text();
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch { throw new Error('Encrypted remote response required'); }
  if (!response.ok && !isRemoteSessionEncryptedPayload(parsed)) {
    return { success: false, reason: 'remote_session_required' } as T;
  }
  if (!decoder) throw new Error('Remote response request binding is missing');
  return decoder(parsed, response.status) as T;
}

export const prepareSignedRemoteSessionRequest = (
  body: unknown,
  provider: RemoteSessionSigningProvider
): PreparedRemoteSessionRequest => {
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
    ...(provider.encryption ? { decryptResponse: createRemoteSessionResponseDecoder(provider.encryption, signingHeaders['x-aglit-request-nonce']) } : {}),
  };
};

export const prepareEncryptedRemoteSessionRequest = (
  body: unknown,
  provider: RemoteSessionCryptoProvider,
  openPayload: typeof decryptRemoteSessionPayload = decryptRemoteSessionPayload
): PreparedRemoteSessionRequest => {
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
    decryptResponse: createRemoteSessionResponseDecoder(aesKey, signingHeaders['x-aglit-request-nonce'], openPayload),
  };
};
