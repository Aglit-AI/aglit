import { NativeModules, Platform } from 'react-native';
import {
  deriveECDHPublicKeyBase64 as portablePublicKey,
  deriveAESKey as portableDerive, signRaw as portableSign,
  decryptRemoteSessionPayload as portableOpen,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import { decryptSessionJsonInSlices, SLICED_MIN_CHARS } from './slicedSessionEncryption';

// Only the app's native request code uses this adapter. Keep authorization,
// nonce creation, payload framing and pin verification in the existing callers.
type SessionCrypto = {
  openSessionGCM?(key: number[], nonce: string, ciphertext: string): string | null;
  signSessionEd25519?(secret: string, message: string): string | null;
  sessionPublicKeyP256?(secret: string): string | null;
  deriveSessionP256?(secret: string, peer: string): number[] | null;
};
const cryptoKit: SessionCrypto | undefined = Platform.OS === 'ios' ? NativeModules.SharedKeychainModule : undefined;

export const signRaw: typeof portableSign = (secret, message, algorithm = 'Ed25519') => {
  if (algorithm === 'Ed25519' && secret?.length === 88 && message?.length <= 16384) {
    const signature = cryptoKit?.signSessionEd25519?.(secret, message);
    if (typeof signature === 'string' && signature.length === 88) return signature;
  }
  return portableSign(secret, message, algorithm);
};

// Restore and push enrollment both compare the public key with the stored
// private scalar. Keep that check, including the original SPKI encoding.
export const deriveECDHPublicKeyBase64: typeof portablePublicKey = secret => {
  if (secret?.length === 44) {
    const spki = cryptoKit?.sessionPublicKeyP256?.(secret);
    if (typeof spki === 'string' && spki.length === 124) return spki;
  }
  return portablePublicKey(secret);
};

export const deriveAESKey: typeof portableDerive = (secret, peer) => {
  if (secret?.length === 44 && (peer?.length === 88 || peer?.length === 124)) {
    const bytes = cryptoKit?.deriveSessionP256?.(secret, peer);
    if (Array.isArray(bytes) && bytes.length === 32 &&
        bytes.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
      const key = new Uint8Array(bytes);
      if (!Object.isFrozen(bytes)) bytes.fill(0);
      return key;
    }
  }
  return portableDerive(secret, peer);
};

// Avoid decoding each byte of large chat and preview responses in Hermes.
// Only the authenticated plaintext crosses back. The shared decoder still
// verifies the envelope, request nonce, direction, sequence and status.
export const openSessionPayload: typeof portableOpen = (key, envelope) => {
  if (!cryptoKit?.openSessionGCM || envelope.ciphertext.length < 4096 ||
      envelope.nonce.length !== 16 || key.byteLength !== 32) {
    return portableOpen(key, envelope);
  }
  const bytes = Array.from(key instanceof Uint8Array ? key : new Uint8Array(key));
  try {
    const json = cryptoKit.openSessionGCM(bytes, envelope.nonce, envelope.ciphertext);
    if (typeof json !== 'string') throw new Error('Authenticated response required');
    return JSON.parse(json);
  } finally {
    bytes.fill(0);
  }
};

/** Without the built-in decryption (Android), a large reply opens in slices and returns a promise. */
export const openSessionPayloadInTurns = (
  key: Uint8Array | ArrayBuffer, envelope: Parameters<typeof portableOpen>[1], assertCurrent: () => void
): unknown =>
  cryptoKit?.openSessionGCM || envelope.ciphertext.length < SLICED_MIN_CHARS
    ? openSessionPayload(key, envelope)
    : decryptSessionJsonInSlices(envelope, new Uint8Array(key), assertCurrent);

// Capture the same pair as the request provider. Do not retain a derived
// key across requests. Missing material still fails in the shared client.
export function sessionKeyReader(secret?: string | null, peer?: string | null) {
  return () => secret && peer ? deriveAESKey(secret, peer) : null;
}
