import { NativeModules, Platform } from 'react-native';
import {
  deriveAESKey as portableDerive, signRaw as portableSign,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';

// Only the app's native request code uses this adapter. Keep authorization,
// nonce creation, payload framing and pin verification in the existing callers.
type SessionCrypto = {
  signSessionEd25519?(secret: string, message: string): string | null;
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
