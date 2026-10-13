// RSA Key Manager types are now exported from the API package

// RSA Operations
export {
  RSAOperations,
  type RSASignOptions,
  type RSAVerifyOptions,
  type RSASignatureResult,
  type RSAVerificationResult,
} from './rsa-operations';

// Ed25519 Operations (for request signing)
export {
  Ed25519Operations,
  type Ed25519KeyPair as MobileEd25519KeyPair,
  type Ed25519SignResult,
  type Ed25519VerifyResult,
} from './ed25519-operations';

// Crypto Key helpers
import { CryptoKeyService } from './crypto-key-service';
export { CryptoKeyService };

// Export specific functions for convenience
export const deriveSubdomainHash = CryptoKeyService.deriveSubdomainHash;
export const derivePublicKeyFingerprint = CryptoKeyService.derivePublicKeyFingerprint;

export * from './request-signing';
export {
  clearDerivedKeyCache,
  clearEncryptionKey,
  configureRemoteSessionEncryptionRuntimeContext,
  decryptBinary,
  decryptPayload,
  decryptPayloadWithAesKeyBase64,
  encryptBinary,
  encryptPayload,
  generateEncryptionKeyPair,
  getDerivedAesKeyBase64,
  getEncryptionKeyInfo,
  getStoredEncryptionKeyPair,
  getStoredServerPublicKey,
  hasEncryptionKey,
  isE2EEncryptionReady,
  isEncryptedEnvelope,
  runRemoteSessionCredentialUpdate,
  setServerEncryptionPublicKey,
  storeEncryptionKeyPair,
  tryGetDerivedAesKeyBase64,
  waitForRemoteSessionCredentialUpdate,
  type EncryptedPayloadEnvelope,
  type RemoteSessionEncryptionRuntimeContext,
} from './browser-remote-session-encryption';

// Remote session E2E primitives (ECDH + AES-GCM) — single source for algorithms,
// derive, encrypt/decrypt envelopes used by both client (via public-api-client
// wrappers + storage providers) and server runtimes (desktop guest, etc.).
// Storage is runtime-specific (IndexedDB/browser provider on client; durable
// device-keyed store on server via FileStorage + AGLIT_USER_DATA_PATH).
// This is the centralized place for "where it's stored, algorithms supported".
export * from './remote-session-crypto';

export * from './request-proof';
export * from './device-identity';

export * from './remote-channel-binding';
export * from './remote-http-channel';

export * from './remote-voice-channel';
