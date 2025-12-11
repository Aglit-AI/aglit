export type RemoteSessionStatus = 'active' | 'revoked' | 'expired';

export interface RemoteSessionLocation {
  city?: string | null;
  region?: string | null;
  country?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  timezone?: string | null;
  accuracyRadiusKm?: number | null;
  lookupSource?: string | null;
  resolvedAt?: string | null;
}

/** Supported algorithms for request signing */
export type SigningKeyAlgorithm = 'Ed25519' | 'RSA-SHA256';

/** Supported algorithms for encrypted session key exchange */
export type EncryptionKeyAlgorithm = 'ECDH-P256';

export interface RemoteClientSession {
  sessionId: string;
  userEmail: string;
  deviceFingerprint: string;
  deviceLabel: string;
  userAgent?: string | null;
  userAgentSummary?: string | null;
  ipAddress?: string | null;
  location?: RemoteSessionLocation | null;
  createdAt: string;
  lastAccessedAt: string | null;
  expiresAt: string | null;
  revokedAt?: string | null;
  status: RemoteSessionStatus;

  /**
   * Public key (base64) for verifying request signatures.
   * Null for legacy sessions created before signing was introduced.
   */
  signingPublicKey?: string | null;

  /**
   * Algorithm used for the signing key (default: Ed25519).
   */
  signingKeyAlgorithm?: SigningKeyAlgorithm | null;

  /**
   * Client public key (base64 DER/SPKI) for deriving encrypted session keys.
   */
  encryptionPublicKey?: string | null;

  /**
   * Server public key (base64 DER/SPKI) that pairs with the client's key.
   */
  encryptionServerPublicKey?: string | null;

  /**
   * Algorithm used for encryption key exchange.
   */
  encryptionKeyAlgorithm?: EncryptionKeyAlgorithm | null;
}

export type RemoteTwoFactorChallengeStatus = 'pending' | 'verified' | 'expired' | 'revoked';

export interface RemoteTwoFactorChallenge {
  challengeId: string;
  userEmail: string;
  deviceFingerprint: string;
  deviceLabel: string;
  userAgent?: string | null;
  userAgentSummary?: string | null;
  ipAddress?: string | null;
  code?: string | null;
  createdAt: string;
  expiresAt: string;
  verifiedAt?: string | null;
  revokedAt?: string | null;
  attempts: number;
  lastAttemptAt?: string | null;
  status: RemoteTwoFactorChallengeStatus;
}

export interface RemoteSessionSummary {
  sessions: RemoteClientSession[];
  challenges: RemoteTwoFactorChallenge[];
}

export type RemoteSessionFailureReason =
  | 'missing_session'
  | 'invalid_session'
  | 'revoked'
  | 'expired'
  | 'two_factor_disabled'
  | 'challenge_required'
  | 'signature_required'
  | 'invalid_signature'
  | 'invalid_timestamp'
  | 'signature_expired'
  | 'nonce_reused'
  | 'no_signing_key'
  | 'no_encryption_key';

export interface RemoteSessionAuthStatus {
  authenticated: boolean;
  requiresTwoFactor: boolean;
  sessionId?: string | null;
  challenge?: {
    challengeId: string;
    deviceLabel: string;
    userAgentSummary?: string | null;
    expiresAt: string;
    createdAt: string;
  } | null;
  reason?: RemoteSessionFailureReason;
}

export type RemoteChallengeVerificationFailure =
  | 'challenge_not_found'
  | 'challenge_expired'
  | 'challenge_revoked'
  | 'invalid_code'
  | 'already_verified'
  | 'two_factor_disabled'
  | 'encryption_key_missing'
  | 'encryption_key_invalid';

export interface RemoteChallengeVerificationResult {
  success: boolean;
  sessionToken?: string;
  session?: RemoteClientSession;
  reason?: RemoteChallengeVerificationFailure;
  message?: string;
  /** Whether a signing key was stored for this session */
  signingKeyRegistered?: boolean;
  /** Whether an encryption key was stored for this session */
  encryptionKeyRegistered?: boolean;
  /** Server encryption public key to allow the client to derive the shared secret */
  serverEncryptionPublicKey?: string | null;
}

// ===============================
// PUSH NOTIFICATION TYPES
// ===============================

export type PushNotificationPlatform = 'ios' | 'android' | 'web';

export type PushNotificationService = 'apns' | 'fcm' | 'expo';

export type PushNotificationStatus = 'active' | 'revoked' | 'expired';

export interface RegisteredPushDevice {
  deviceId: string;
  userEmail: string;
  pushToken: string;
  platform: PushNotificationPlatform;
  service: PushNotificationService;
  deviceLabel: string;
  deviceFingerprint?: string | null;
  appVersion?: string | null;
  osVersion?: string | null;
  createdAt: string;
  updatedAt: string;
  lastNotificationAt?: string | null;
  status: PushNotificationStatus;
}

export type PushNotificationType =
  | 'tool_approval_required'
  | 'session_completed'
  | 'session_error'
  | 'session_paused';

export interface PushNotificationPayload {
  type: PushNotificationType;
  title: string;
  body: string;
  data?: {
    agentId?: string;
    agentName?: string;
    sessionId?: string;
    id?: string;
    toolName?: string;
    toolReason?: string;
    deepLink?: string;
  };
}

export interface PushNotificationDeliveryResult {
  deviceId: string;
  success: boolean;
  error?: string;
  timestamp: string;
}

/**
 * Headers that remote-access services must allow for CORS preflight requests.
 * Includes both canonical and lowercase variants to match browser behavior.
 */
export const REMOTE_ACCESS_CORS_ALLOWED_HEADERS = [
  'Content-Type',
  'Authorization',
  'X-Aglit-Authorization',
  'X-Aglit-Remote-Session',
  'X-Aglit-Encrypted',
  'x-aglit-encrypted',
  'X-Aglit-Client-Instance',
  'X-Aglit-Device-Label',
  'X-Aglit-Agent-Id',
  'x-aglit-agent-id',
  'X-Aglit-Request-Nonce',
  'x-aglit-request-nonce',
  'X-Aglit-Request-Signature',
  'x-aglit-request-signature',
  'X-Requested-With',
  'x-requested-with',
  'Accept',
  'accept',
  'X-Api-Key',
  'x-api-key',
  'Mcp-Session-Id',
  'mcp-protocol-version',
] as const;

export const REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE =
  REMOTE_ACCESS_CORS_ALLOWED_HEADERS.join(', ');

export interface DeviceRegistrationRequest {
  pushToken: string;
  platform: PushNotificationPlatform;
  service?: PushNotificationService;
  deviceLabel: string;
  deviceFingerprint?: string;
  appVersion?: string;
  osVersion?: string;
}

export interface DeviceRegistrationResponse {
  success: boolean;
  deviceId?: string;
  error?: string;
}

export interface DeviceUnregistrationResponse {
  success: boolean;
  error?: string;
}

export interface UserDevicesResponse {
  success: boolean;
  devices: RegisteredPushDevice[];
}

// ===============================
// REQUEST SIGNING TYPES
// ===============================

/**
 * Result of verifying a signed request.
 */
export interface SignatureVerificationResult {
  /** Whether the signature is valid */
  valid: boolean;
  /** Reason for failure if not valid */
  reason?: RemoteSessionFailureReason;
  /** Error message for logging */
  error?: string;
}

/**
 * Headers required for signed requests.
 */
export interface SignedRequestHeaders {
  /** Unique nonce (UUID) - prevents replay attacks */
  'x-aglit-request-nonce': string;
  /** Signature of sha256(JSON.stringify(body) + nonce), base64 encoded */
  'x-aglit-request-signature': string;
}
