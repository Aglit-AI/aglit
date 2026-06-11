// Re-export of the core remote E2E primitives and types.
// This (via @aglit-ai/crypto) is the single source of truth for:
// - Supported algorithms (ECDH-P256 + AES-256-GCM)
// - Envelope format
// - Derive / encrypt / decrypt
// - Base64 + utf8 helpers
// Client-side storage, keypair lifecycle, repair, and "where keys live" (e.g. IndexedDB
// per device via browser-remote-session-encryption + providers) are managed here in the
// public-api-client layer (and mobile equivalent).
// Server runtimes (desktop guest) use the same primitives + their own durable per-device
// storage (deviceKeys in security/remoteAccess) for cross-gen availability.
export {
  decryptRemoteSessionPayload,
  deriveRemoteSessionAesKeyFromEcdh,
  encryptRemoteSessionPayload,
  isRemoteSessionEncryptedPayload,
  prepareEncryptedRemoteSessionRequest,
  prepareSignedRemoteSessionRequest,
  remoteSessionBase64ToBytes,
  remoteSessionBytesToBase64,
  type RemoteSessionCryptoProvider,
  type RemoteSessionEcdhMaterial,
  type RemoteSessionEncryptedPayloadEnvelope,
  type RemoteSessionSigningMaterial,
  type RemoteSessionSigningProvider,
} from '@aglit-ai/crypto/remote-session';
