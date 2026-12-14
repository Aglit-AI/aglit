import { NativeModules, Platform } from 'react-native';
import {
  deriveECDHPublicKeyBase64 as portablePublicKey,
  deriveAESKey as portableDerive, signRaw as portableSign,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';

// Only the app's native request code uses this adapter. Keep authorization,
// nonce creation, payload framing and pin verification in the existing callers.
type SessionCrypto = {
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

// Capture the same pair as the request provider. Do not retain a derived
// key across requests. Missing material still fails in the shared client.
export function sessionKeyReader(secret?: string | null, peer?: string | null) {
  return () => secret && peer ? deriveAESKey(secret, peer) : null;
}
