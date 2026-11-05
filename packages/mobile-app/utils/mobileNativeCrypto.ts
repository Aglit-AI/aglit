import { gcm } from '@noble/ciphers/aes';
import * as ExpoCrypto from 'expo-crypto';
import {
  deriveRemoteSessionAesKeyFromEcdh,
  encryptRemoteSessionPayload,
  decryptRemoteSessionPayload,
  remoteSessionBase64ToBytes,
  remoteSessionBytesToBase64,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';

export type MobileNativeCryptoContext = {
  scopeId: string;
  accountId: string | null;
  deviceId: string | null;
  sessionId: string | null;
  sessionToken: string | null;
  privateKeyBase64?: string;
  publicKeyBase64?: string;
  serverPublicKeyBase64?: string;
};

export type MobileNativeCryptoRequest = {
  operation:
    | 'encrypt'
    | 'decrypt'
    | 'encryptBinary'
    | 'decryptBinary'
    | 'isReady'
    | 'getKeyHandle'
    | 'getKeyInfo'
    | 'getServerPublicKey'
    | 'decryptBootstrap';
  scopeId: string;
  deviceId: string;
  sessionId: string | null;
  payload?: unknown;
  envelope?: unknown;
  dataBase64?: string;
  keyHandle?: string | null;
  serverPublicKeyBase64?: string;
  clientEncryptionPublicKeyBase64?: string;
};

/** A handle is meaningful only inside this native account/device/session generation. */
export function createMobileNativeCrypto(getContext: () => MobileNativeCryptoContext) {
  let generation = '';
  let key: Uint8Array | null = null;
  let handle: string | null = null;
  const scopedContext = (
    request: Pick<MobileNativeCryptoRequest, 'scopeId' | 'deviceId' | 'sessionId'>
  ) => {
    const context = getContext();
    if (
      !context.accountId ||
      !context.deviceId ||
      request.scopeId !== context.scopeId ||
      request.deviceId !== context.deviceId ||
      request.sessionId !== context.sessionId
    ) {
      throw new Error('native_crypto_scope_mismatch');
    }
    return context;
  };
  const currentKey = (
    context: MobileNativeCryptoContext,
    requestedHandle?: string | null
  ): Uint8Array => {
    if (
      !context.sessionId ||
      !context.sessionToken ||
      !context.privateKeyBase64 ||
      !context.serverPublicKeyBase64
    ) {
      throw new Error('native_crypto_session_unavailable');
    }
    const nextGeneration = JSON.stringify([
      context.scopeId,
      context.accountId,
      context.deviceId,
      context.sessionId,
      context.sessionToken,
      context.privateKeyBase64,
      context.serverPublicKeyBase64,
    ]);
    if (nextGeneration !== generation) {
      key?.fill(0);
      key = null;
      handle = null;
      generation = nextGeneration;
    }
    if (requestedHandle && requestedHandle !== handle)
      throw new Error('native_crypto_stale_key_handle');
    if (!key) {
      key = deriveRemoteSessionAesKeyFromEcdh(context);
      handle = `native:${remoteSessionBytesToBase64(ExpoCrypto.getRandomBytes(32))}`;
    }
    return key;
  };
  return {
    request(request: MobileNativeCryptoRequest): unknown {
      const context = scopedContext(request);
      if (request.operation === 'getKeyInfo') {
        return context.publicKeyBase64
          ? { publicKeyBase64: context.publicKeyBase64, algorithm: 'ECDH-P256' }
          : null;
      }
      if (request.operation === 'getServerPublicKey') return context.serverPublicKeyBase64 ?? null;
      if (request.operation === 'decryptBootstrap') {
        if (!context.privateKeyBase64 || !context.publicKeyBase64 ||
            request.clientEncryptionPublicKeyBase64 !== context.publicKeyBase64 ||
            !request.serverPublicKeyBase64 || !request.envelope) {
          throw new Error('native_crypto_bootstrap_key_mismatch');
        }
        const bootstrapKey = deriveRemoteSessionAesKeyFromEcdh({
          privateKeyBase64: context.privateKeyBase64,
          serverPublicKeyBase64: request.serverPublicKeyBase64,
        });
        try {
          return decryptRemoteSessionPayload(bootstrapKey, request.envelope as any);
        } finally {
          bootstrapKey.fill(0);
        }
      }
      if (request.operation === 'isReady') {
        try {
          currentKey(context);
          return true;
        } catch {
          return false;
        }
      }
      const aesKey = currentKey(context, request.keyHandle);
      switch (request.operation) {
        case 'getKeyHandle':
          return handle;
        case 'encrypt':
          return encryptRemoteSessionPayload(request.payload, aesKey, ExpoCrypto.getRandomBytes);
        case 'decrypt':
          return decryptRemoteSessionPayload(aesKey, request.envelope as any);
        case 'encryptBinary': {
          if (typeof request.dataBase64 !== 'string')
            throw new Error('native_crypto_invalid_binary');
          const nonce = ExpoCrypto.getRandomBytes(12);
          const ciphertext = gcm(aesKey, nonce).encrypt(
            remoteSessionBase64ToBytes(request.dataBase64)
          );
          const combined = new Uint8Array(nonce.length + ciphertext.length);
          combined.set(nonce);
          combined.set(ciphertext, nonce.length);
          return remoteSessionBytesToBase64(combined);
        }
        case 'decryptBinary': {
          if (typeof request.dataBase64 !== 'string')
            throw new Error('native_crypto_invalid_binary');
          const encrypted = remoteSessionBase64ToBytes(request.dataBase64);
          if (encrypted.length < 28) throw new Error('native_crypto_invalid_binary');
          return remoteSessionBytesToBase64(
            gcm(aesKey, encrypted.slice(0, 12)).decrypt(encrypted.slice(12))
          );
        }
        default:
          throw new Error('native_crypto_unknown_operation');
      }
    },
    // Only native voice code may obtain raw material; this method is never a bridge operation.
    resolveNativeVoiceKey(
      request: Pick<MobileNativeCryptoRequest, 'scopeId' | 'deviceId' | 'sessionId'>,
      keyHandle: string
    ): string {
      if (!keyHandle?.startsWith('native:')) throw new Error('native_crypto_key_handle_required');
      return remoteSessionBytesToBase64(currentKey(scopedContext(request), keyHandle));
    },
  };
}
