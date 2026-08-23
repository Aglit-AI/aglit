import {
  EncryptionKeyAlgorithm,
  RemoteChallengeVerificationResult,
  RemoteClientSession,
  RemoteSessionFailureReason,
  RemoteSessionLocation,
  RemoteSessionSummary,
  RemoteTwoFactorChallenge,
  SignatureVerificationResult,
  SigningKeyAlgorithm,
} from '@aglit-ai/types';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomInt,
  randomUUID,
  verify,
} from 'crypto';
import { inject, singleton } from 'tsyringe';

import {
  decryptRemoteSessionPayload,
  deriveRemoteSessionAesKeyFromEcdh,
  encryptRemoteSessionPayload,
  isRemoteSessionEncryptedPayload,
  type RemoteSessionEncryptedPayloadEnvelope,
} from '@aglit-ai/crypto';

import { FileStorageManager } from '../core/file-storage-manager';

const PRIVATE_IPV4_PREFIXES = ['10.', '127.', '169.254.', '192.168.'];

type StoredSession = RemoteClientSession & {
  tokenHash: string;
  previousTokenHashes?: Array<{
    tokenHash: string;
    expiresAt: string;
  }>;
  location?: RemoteSessionLocation | null;
  signingPublicKey?: string | null;
  signingKeyAlgorithm?: SigningKeyAlgorithm | null;
  encryptionPublicKey?: string | null;
  encryptionServerPublicKey?: string | null;
  encryptionKeyAlgorithm?: EncryptionKeyAlgorithm | null;
  /**
   * Server-side private key material, base64 PKCS8. The source of truth for remote E2E keys is
   * the deviceKeys map persisted to the shared store. Primitives are centralized in
   * @aglit-ai/crypto and re-exported for client management via public-api-client.
   */
  encryptionServerPrivateKey?: string | null;
};

/**
 * Device-based E2E key material (client pub + server keypair).
 * Keys are unique per device (deviceFingerprint), NOT tied to a transient sessionId or chat session.
 * Primitives live in @aglit-ai/crypto (single source for algos/storage patterns, consumed by
 * public-api-client for browser/mobile "management" of client key material + repair).
 * Server stores per-device in the durable shared JSON so any generation can derive on demand.
 */
type DeviceEncryptionMaterial = {
  deviceFingerprint: string;
  encryptionPublicKey: string;
  encryptionServerPublicKey: string;
  encryptionServerPrivateKey: string;
  encryptionKeyAlgorithm: EncryptionKeyAlgorithm;
  updatedAt: string;
};

type StoredChallenge = RemoteTwoFactorChallenge & {
  code: string | null;
};

interface PersistedState {
  version: number;
  sessions: Record<string, StoredSession>;
  challenges: Record<string, StoredChallenge>;
  /** Device keys (source of truth for remote E2E, keyed by stable deviceFingerprint) */
  deviceKeys?: Record<string, DeviceEncryptionMaterial>;
}

const STATE_VERSION = 1;
const STORAGE_DB = 'security/remoteAccess';
const STORAGE_KEY = 'twoFactorState';
const SESSION_LIFETIME_MS = 100 * 365.25 * 24 * 60 * 60 * 1000; // 100 years
const SESSION_ACTIVITY_PERSIST_INTERVAL_MS = 15 * 1000; // 15 seconds
// Silent browser auth repair rotates the session token. Keep a small overlap so requests and
// signed media URLs created immediately before the repair are not rejected mid-stream while
// other tabs converge on the new credential.
const SESSION_TOKEN_ROTATION_GRACE_MS = 60 * 1000;
const MAX_PREVIOUS_SESSION_TOKEN_HASHES = 8;
const CHALLENGE_LIFETIME_MS = 5 * 60 * 1000; // 5 minutes
const MAX_CHALLENGE_ATTEMPTS = 6;
const NONCE_LIFETIME_MS = 5 * 60 * 1000; // 5 minutes - nonces expire after this time
const NONCE_CLEANUP_INTERVAL_MS = 60 * 1000; // Clean up expired nonces every minute
const ENCRYPTION_KEY_CACHE_TTL_MS = 5 * 60 * 1000; // cache derived keys for 5 minutes
const AES_GCM_NONCE_LENGTH = 12;
const AES_GCM_TAG_LENGTH = 16;
const ENCRYPTED_PAYLOAD_ALGORITHM = 'AES-256-GCM';

export const REMOTE_SESSION_COOKIE = 'aglit_remote_session';
export const REMOTE_SESSION_COOKIE_MAX_AGE_MS = Number.isFinite(SESSION_LIFETIME_MS)
  ? SESSION_LIFETIME_MS
  : null;

interface ChallengeContext {
  userEmail: string;
  deviceFingerprint: string;
  deviceLabel?: string | null;
  userAgent?: string | null;
  userAgentSummary?: string | null;
  ipAddress?: string | null;
}

interface SessionValidationContext {
  userEmail: string;
  sessionToken?: string | null;
  userAgent?: string | null;
  ipAddress?: string | null;
}

interface DeviceSessionContext {
  userEmail: string;
  userAgent?: string | null;
  clientInstanceId?: string | null;
  ipAddress?: string | null;
}

interface SignatureSessionContext {
  userEmail: string;
  nonce: string;
  signature: string;
  source: 'header' | 'query';
  body?: unknown;
  path?: string | null;
  timestamp?: string | null;
  userAgent?: string | null;
  ipAddress?: string | null;
}

interface ChallengeVerificationContext {
  challengeId: string;
  code: string;
  userEmail: string;
  userAgent?: string | null;
  ipAddress?: string | null;
  /** Base64 encoded public key for request signing (Ed25519 SPKI DER format) */
  signingPublicKey?: string | null;
  /** Algorithm for the signing key (default: Ed25519) */
  signingKeyAlgorithm?: SigningKeyAlgorithm | null;
  /** Base64 encoded public key for encryption (ECDH P-256 SPKI DER format) */
  encryptionPublicKey: string;
  /** Algorithm for the encryption key (default: ECDH-P256) */
  encryptionKeyAlgorithm?: EncryptionKeyAlgorithm | null;
}

interface SilentSessionCreationContext {
  userEmail: string;
  deviceFingerprint: string;
  deviceLabel?: string | null;
  userAgent?: string | null;
  userAgentSummary?: string | null;
  ipAddress?: string | null;
  signingPublicKey?: string | null;
  signingKeyAlgorithm?: SigningKeyAlgorithm | null;
  encryptionPublicKey: string;
  encryptionKeyAlgorithm?: EncryptionKeyAlgorithm | null;
}

export interface EncryptedPayloadEnvelope {
  _aglitEncrypted: true;
  algorithm: typeof ENCRYPTED_PAYLOAD_ALGORITHM;
  nonce: string;
  ciphertext: string;
}

interface EncryptionKeyCacheEntry {
  key: Buffer;
  expiresAt: number;
}

/** Tracking record for used nonces to prevent replay attacks */
interface NonceRecord {
  sessionId: string;
  expiresAt: number;
}

@singleton()
export class RemoteSessionService {
  private sessions = new Map<string, StoredSession>();
  private challenges = new Map<string, StoredChallenge>();
  private initialized = false;
  private stateDirty = false;
  private summaryListeners = new Set<(summary: RemoteSessionSummary) => void>();

  /**
   * In-memory nonce tracking to prevent replay attacks.
   * Nonces are NOT persisted - they expire after NONCE_LIFETIME_MS.
   * This means after a restart, old nonces could theoretically be reused,
   * but the window is small (5 minutes) and requires the attacker to have
   * captured a valid signed request within that window.
   */
  private usedNonces = new Map<string, NonceRecord>();
  private nonceCleanupTimer: ReturnType<typeof setInterval> | null = null;
  private encryptionKeyCache = new Map<string, EncryptionKeyCacheEntry>();
  /** Device-based E2E key material (primary; keyed by deviceFingerprint, loaded from shared FS). */
  private deviceKeys = new Map<string, DeviceEncryptionMaterial>();

  private rotateStoredSessionToken(session: StoredSession, nowIso = this.now()): string {
    const nowMs = Date.parse(nowIso);
    const previousTokenHashes = (session.previousTokenHashes ?? []).filter(
      entry => Date.parse(entry.expiresAt) > nowMs
    );
    previousTokenHashes.push({
      tokenHash: session.tokenHash,
      expiresAt: new Date(nowMs + SESSION_TOKEN_ROTATION_GRACE_MS).toISOString(),
    });
    session.previousTokenHashes = previousTokenHashes.slice(-MAX_PREVIOUS_SESSION_TOKEN_HASHES);

    const token = this.generateSessionToken();
    session.tokenHash = this.hash(token);
    return token;
  }

  private sessionAcceptsTokenHash(
    session: StoredSession,
    tokenHash: string,
    nowMs: number
  ): boolean {
    if (session.tokenHash === tokenHash) {
      return true;
    }
    return (session.previousTokenHashes ?? []).some(
      entry => entry.tokenHash === tokenHash && Date.parse(entry.expiresAt) > nowMs
    );
  }

  constructor(@inject('StorageManager') private readonly storageManager: FileStorageManager) {
    // Start periodic nonce cleanup
    this.nonceCleanupTimer = setInterval(() => {
      this.cleanupExpiredNonces();
    }, NONCE_CLEANUP_INTERVAL_MS);
  }

  private async mintSession(
    context: SilentSessionCreationContext
  ): Promise<RemoteChallengeVerificationResult> {
    const normalizedEmail = this.normalizeEmail(context.userEmail);
    const encryptionKeyAlgorithm: EncryptionKeyAlgorithm =
      context.encryptionKeyAlgorithm ?? 'ECDH-P256';

    if (!context.encryptionPublicKey || context.encryptionPublicKey.trim().length === 0) {
      return {
        success: false,
        reason: 'encryption_key_missing',
        message: 'Encryption public key is required.',
      };
    }

    if (!this.isValidEncryptionPublicKey(context.encryptionPublicKey, encryptionKeyAlgorithm)) {
      return {
        success: false,
        reason: 'encryption_key_invalid',
        message: 'Invalid encryption public key provided.',
      };
    }

    const nowIso = this.now();
    const serverEncryptionKeys = this.generateServerEncryptionKeyPair(encryptionKeyAlgorithm);
    const incomingEncryptionKeyFingerprint = this.fingerprintValueForLog(
      context.encryptionPublicKey
    );

    let validatedSigningKey: string | null = null;
    let validatedKeyAlgorithm: SigningKeyAlgorithm | null = null;
    if (context.signingPublicKey) {
      const algorithm = context.signingKeyAlgorithm ?? 'Ed25519';
      if (this.isValidSigningPublicKey(context.signingPublicKey, algorithm)) {
        validatedSigningKey = context.signingPublicKey;
        validatedKeyAlgorithm = algorithm;
      } else {
        console.warn('⚠️ [RemoteSessionService] Invalid signing public key provided, ignoring');
      }
    }

    for (const session of this.sessions.values()) {
      if (session.userEmail !== normalizedEmail || session.status !== 'active') {
        continue;
      }
      const sameDeviceFingerprint = session.deviceFingerprint === context.deviceFingerprint;
      const sameSigningIdentity =
        !!validatedSigningKey &&
        !!session.signingPublicKey &&
        session.signingPublicKey === validatedSigningKey;
      const sameEncryptionIdentity = session.encryptionPublicKey === context.encryptionPublicKey;
      if (!sameDeviceFingerprint && !sameSigningIdentity) {
        continue;
      }
      if (sameDeviceFingerprint) {
        if (!session.encryptionServerPublicKey || !session.encryptionServerPrivateKey) {
          // corrupt case - still allow fresh mint below by continuing (will hit new-session path or we force here)
          console.warn(
            '[RemoteSessionService] Revoking corrupt prior session with incomplete server encryption keys (will mint fresh for device)',
            {
              userEmail: normalizedEmail,
              sessionId: session.sessionId,
              hasServerPublicKey: Boolean(session.encryptionServerPublicKey),
              hasServerPrivateKey: Boolean(session.encryptionServerPrivateKey),
              clientEncryptionKeyFingerprint: this.fingerprintValueForLog(
                session.encryptionPublicKey
              ),
            }
          );
          session.status = 'revoked';
          session.revokedAt = nowIso;
          this.clearNoncesForSession(session.sessionId);
          this.clearEncryptionKeyForSession(session.sessionId);
          continue;
        }

        const oldClientPubFp = this.fingerprintValueForLog(session.encryptionPublicKey || '');
        const shouldReuseServerKeys = sameEncryptionIdentity;
        const serverEncryptionKeys = shouldReuseServerKeys
          ? {
              publicKey: session.encryptionServerPublicKey,
              privateKey: session.encryptionServerPrivateKey,
            }
          : this.generateServerEncryptionKeyPair(
              (context.encryptionKeyAlgorithm ||
                session.encryptionKeyAlgorithm ||
                'ECDH-P256') as 'ECDH-P256'
            );
        session.encryptionPublicKey = context.encryptionPublicKey;
        session.encryptionServerPublicKey = serverEncryptionKeys.publicKey;
        session.encryptionServerPrivateKey = serverEncryptionKeys.privateKey;
        session.encryptionKeyAlgorithm =
          context.encryptionKeyAlgorithm || session.encryptionKeyAlgorithm;

        // Update device-based material (source of truth).
        const devFp = session.deviceFingerprint || context.deviceFingerprint;
        const mat: DeviceEncryptionMaterial = {
          deviceFingerprint: devFp,
          encryptionPublicKey: context.encryptionPublicKey,
          encryptionServerPublicKey: serverEncryptionKeys.publicKey,
          encryptionServerPrivateKey: serverEncryptionKeys.privateKey,
          encryptionKeyAlgorithm: (context.encryptionKeyAlgorithm ||
            session.encryptionKeyAlgorithm ||
            'ECDH-P256') as EncryptionKeyAlgorithm,
          updatedAt: nowIso,
        };
        this.deviceKeys.set(devFp, mat);
        if (!shouldReuseServerKeys) {
          // Clear prior derived keys only when the device E2E material actually changes.
          this.clearEncryptionKeyForDevice(devFp);
          this.clearEncryptionKeyForSession(session.sessionId);
        }

        if (validatedSigningKey && session.signingPublicKey !== validatedSigningKey) {
          session.signingPublicKey = validatedSigningKey;
          session.signingKeyAlgorithm = validatedKeyAlgorithm;
        }

        const reusedToken = this.rotateStoredSessionToken(session, nowIso);
        session.lastAccessedAt = nowIso;
        session.expiresAt = this.calculateSessionExpiry();
        this.markDirty();
        await this.persistState();
        this.emitSummaryUpdate();
        console.log(
          '[RemoteSessionService] Device E2E keys: reused existing server pair on bootstrap (via @aglit-ai/crypto)',
          {
            userEmail: normalizedEmail,
            sessionId: session.sessionId,
            deviceFingerprint: devFp,
            oldClientPub: oldClientPubFp,
            newClientPub: incomingEncryptionKeyFingerprint,
            reusedServerKeys: shouldReuseServerKeys,
            serverEncryptionKeyFingerprint: this.fingerprintValueForLog(
              serverEncryptionKeys.publicKey
            ),
          }
        );
        return {
          success: true,
          sessionToken: reusedToken,
          session: this.toClientSession(session),
          signingKeyRegistered: Boolean(session.signingPublicKey),
          encryptionKeyRegistered: true,
          serverEncryptionPublicKey: serverEncryptionKeys.publicKey,
        };
      }
      // Only revoke if same device but we decided not to reuse (shouldn't reach here now)
      console.warn('[RemoteSessionService] Revoking prior active session for changed auth keys', {
        userEmail: normalizedEmail,
        sessionId: session.sessionId,
        sameDeviceFingerprint,
        sameSigningIdentity,
        sameEncryptionIdentity,
        previousEncryptionKeyFingerprint: this.fingerprintValueForLog(session.encryptionPublicKey),
        incomingEncryptionKeyFingerprint,
      });
      session.status = 'revoked';
      session.revokedAt = nowIso;
      this.clearNoncesForSession(session.sessionId);
      this.clearEncryptionKeyForSession(session.sessionId);
    }
    if (validatedSigningKey) {
      console.log('[RemoteSessionService] Revoked prior sessions for signing identity', {
        userEmail: normalizedEmail,
        signingKeyPrefix: validatedSigningKey.slice(0, 20),
      });
    }

    const token = this.generateSessionToken();
    const sessionId = randomUUID();
    const summary =
      this.inferUserAgentSummary(context.userAgent) ?? context.userAgentSummary ?? null;
    const sanitizedUA = this.sanitizeUserAgent(context.userAgent) ?? null;
    const normalizedIp = this.normalizeIpAddress(context.ipAddress ?? null);
    const location = this.lookupLocationForIp(normalizedIp);

    const session: StoredSession = {
      sessionId,
      userEmail: normalizedEmail,
      deviceFingerprint: context.deviceFingerprint,
      deviceLabel: this.buildDeviceLabel(context.deviceLabel ?? summary),
      userAgent: sanitizedUA,
      userAgentSummary: summary,
      ipAddress: normalizedIp ?? null,
      location,
      createdAt: nowIso,
      lastAccessedAt: nowIso,
      expiresAt: this.calculateSessionExpiry(),
      revokedAt: null,
      status: 'active',
      tokenHash: this.hash(token),
      signingPublicKey: validatedSigningKey,
      signingKeyAlgorithm: validatedKeyAlgorithm,
      encryptionPublicKey: context.encryptionPublicKey,
      encryptionServerPublicKey: serverEncryptionKeys.publicKey,
      encryptionServerPrivateKey: serverEncryptionKeys.privateKey,
      encryptionKeyAlgorithm,
    };

    this.applyIpMetadata(session, normalizedIp);
    this.sessions.set(session.sessionId, session);

    // Device-based keys (primary, not tied to this sessionId).
    // Always set/overwrite for the deviceFingerprint with the freshly generated pair from this bootstrap.
    const devFp = context.deviceFingerprint;
    const mat: DeviceEncryptionMaterial = {
      deviceFingerprint: devFp,
      encryptionPublicKey: context.encryptionPublicKey,
      encryptionServerPublicKey: serverEncryptionKeys.publicKey,
      encryptionServerPrivateKey: serverEncryptionKeys.privateKey,
      encryptionKeyAlgorithm,
      updatedAt: nowIso,
    };
    this.deviceKeys.set(devFp, mat);
    this.clearEncryptionKeyForDevice(devFp);

    this.markDirty();
    await this.persistState();
    this.emitSummaryUpdate();
    console.log(
      '[RemoteSessionService] Created remote session (device-based E2E keys; primitives in @aglit-ai/crypto)',
      {
        userEmail: normalizedEmail,
        sessionId,
        deviceFingerprint: devFp,
        clientEncryptionKeyFingerprint: incomingEncryptionKeyFingerprint,
        serverEncryptionKeyFingerprint: this.fingerprintValueForLog(serverEncryptionKeys.publicKey),
        signingKeyRegistered: Boolean(validatedSigningKey),
      }
    );

    return {
      success: true,
      sessionToken: token,
      session: this.toClientSession(session),
      signingKeyRegistered: Boolean(validatedSigningKey),
      encryptionKeyRegistered: true,
      serverEncryptionPublicKey: serverEncryptionKeys.publicKey,
    };
  }

  /**
   * Compute a stable device fingerprint for a remote client.
   * Uses email + user agent + optional client identifier for consistency.
   */
  computeDeviceFingerprint(
    userEmail: string,
    userAgent?: string | null,
    clientInstanceId?: string | null
  ): string {
    const normalizedEmail = this.normalizeEmail(userEmail);
    const ua = this.sanitizeUserAgent(userAgent)?.toLowerCase() ?? 'unknown';
    const clientId = typeof clientInstanceId === 'string' ? clientInstanceId.trim() : '';
    return this.hash(`${normalizedEmail}|${ua}|${clientId}`);
  }

  /**
   * Retrieve a summary of sessions and challenges, optionally filtered by user.
   */
  async getSummary(
    options: {
      userEmail?: string | null;
      includeCodes?: boolean;
      refreshFromStorage?: boolean;
    } = {}
  ): Promise<RemoteSessionSummary> {
    await this.ensureInitialized();
    await this.cleanupExpiredEntries();

    const normalizedEmail =
      typeof options.userEmail === 'string' && options.userEmail.trim().length > 0
        ? this.normalizeEmail(options.userEmail)
        : null;

    if (options.refreshFromStorage) {
      const persisted = await this.storageManager.get<PersistedState>(STORAGE_DB, STORAGE_KEY);
      const snapshot = this.coercePersistedState(persisted);
      return this.buildSummarySnapshot(options.includeCodes === true, normalizedEmail, snapshot);
    }

    return this.buildSummarySnapshot(options.includeCodes === true, normalizedEmail);
  }

  subscribe(listener: (summary: RemoteSessionSummary) => void): () => void {
    this.summaryListeners.add(listener);
    console.log(
      `🔐 [RemoteSessionService] Listener subscribed (total: ${this.summaryListeners.size})`
    );
    return () => {
      this.summaryListeners.delete(listener);
      console.log(
        `🔐 [RemoteSessionService] Listener unsubscribed (total: ${this.summaryListeners.size})`
      );
    };
  }

  publishSummaryUpdate(): void {
    if (!this.initialized) {
      void this.ensureInitialized()
        .then(() => {
          this.emitSummaryUpdate();
        })
        .catch(error => {
          console.warn(
            '⚠️ [RemoteSessionService] Failed to initialize before publishing summary:',
            error
          );
        });
      return;
    }
    this.emitSummaryUpdate();
  }

  private buildSummarySnapshot(
    includeCodes = false,
    filterEmail?: string | null,
    snapshot?: {
      sessions?: StoredSession[];
      challenges?: StoredChallenge[];
      deviceKeys?: DeviceEncryptionMaterial[];
    }
  ): RemoteSessionSummary {
    const sessions = (snapshot?.sessions ?? Array.from(this.sessions.values()))
      .filter(session => session.status === 'active')
      .filter(session => (filterEmail ? session.userEmail === filterEmail : true))
      .map(session => this.toClientSession(session))
      .sort((a, b) => {
        const aTime = Date.parse(a.lastAccessedAt ?? a.createdAt);
        const bTime = Date.parse(b.lastAccessedAt ?? b.createdAt);
        return bTime - aTime;
      });

    const challenges = (snapshot?.challenges ?? Array.from(this.challenges.values()))
      .filter(challenge => challenge.status === 'pending')
      .filter(challenge => (filterEmail ? challenge.userEmail === filterEmail : true))
      .map(challenge => this.toChallenge(challenge, includeCodes))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

    return { sessions, challenges };
  }

  private emitSummaryUpdate(): void {
    if (!this.initialized || !this.summaryListeners.size) {
      console.log(
        `🔐 [RemoteSessionService] emitSummaryUpdate skipped - initialized: ${this.initialized}, listeners: ${this.summaryListeners.size}`
      );
      return;
    }

    // Include codes so the desktop app can show the 2FA dialog with the code
    const snapshot = this.buildSummarySnapshot(true);
    console.log(
      `🔐 [RemoteSessionService] emitSummaryUpdate - ${snapshot.challenges.length} challenges, ${snapshot.sessions.length} sessions to ${this.summaryListeners.size} listeners`
    );
    for (const listener of this.summaryListeners) {
      try {
        listener(snapshot);
      } catch (error) {
        console.warn('⚠️ [RemoteSessionService] Summary listener error:', error);
      }
    }
  }

  /**
   * Validate an incoming session token. Returns an active session or failure reason.
   */
  async validateSessionToken(
    context: SessionValidationContext
  ): Promise<{ session: RemoteClientSession | null; reason?: RemoteSessionFailureReason }> {
    await this.ensureInitialized();
    await this.cleanupExpiredEntries();

    const token = typeof context.sessionToken === 'string' ? context.sessionToken.trim() : '';
    if (!token) {
      return { session: null, reason: 'missing_session' };
    }

    const normalizedEmail = this.normalizeEmail(context.userEmail);
    const tokenHash = this.hash(token);
    const nowIso = this.now();
    const nowMs = Date.now();

    let matched: StoredSession | null = null;

    for (const session of this.sessions.values()) {
      if (!this.sessionAcceptsTokenHash(session, tokenHash, nowMs)) {
        continue;
      }
      if (session.userEmail !== normalizedEmail) {
        continue;
      }
      matched = session;
      break;
    }

    if (!matched) {
      // Auth repair can be handled by another supervisor generation sharing the same durable
      // session store. Refresh once before rejecting the newly rotated token from that peer.
      await this.refreshSessionsFromStorage();
      for (const session of this.sessions.values()) {
        if (
          session.userEmail === normalizedEmail &&
          this.sessionAcceptsTokenHash(session, tokenHash, nowMs)
        ) {
          matched = session;
          break;
        }
      }
    }

    if (!matched) {
      return { session: null, reason: 'invalid_session' };
    }

    if (matched.status === 'revoked') {
      return { session: null, reason: 'revoked' };
    }

    if (matched.status === 'expired') {
      return { session: null, reason: 'expired' };
    }

    if (matched.expiresAt && Date.parse(matched.expiresAt) <= nowMs) {
      matched.status = 'expired';
      matched.revokedAt = nowIso;
      this.markDirty();
      await this.persistState();
      return { session: null, reason: 'expired' };
    }

    const previousActivity = {
      lastAccessedAt: matched.lastAccessedAt,
      ipAddress: matched.ipAddress,
      userAgent: matched.userAgent,
      userAgentSummary: matched.userAgentSummary,
      expiresAt: matched.expiresAt,
    };

    matched.lastAccessedAt = nowIso;
    this.applyIpMetadata(matched, context.ipAddress);
    matched.userAgent = this.sanitizeUserAgent(context.userAgent) ?? matched.userAgent ?? null;
    matched.userAgentSummary =
      this.inferUserAgentSummary(matched.userAgent) ?? matched.userAgentSummary ?? null;
    matched.expiresAt = matched.expiresAt ?? this.calculateSessionExpiry();

    if (this.shouldPersistSessionActivity(previousActivity, matched, nowMs)) {
      this.markDirty();
      await this.persistState();
      this.emitSummaryUpdate();
    }

    return { session: this.toClientSession(matched) };
  }

  /**
   * Validate an incoming session token without requiring a caller-supplied email.
   * This is used by vanity remote-app auth state, where the remote-session cookie
   * is the durable authenticated state and the email can be recovered from it.
   */
  async validateSessionTokenByToken(
    context: Omit<SessionValidationContext, 'userEmail'>
  ): Promise<{ session: RemoteClientSession | null; reason?: RemoteSessionFailureReason }> {
    await this.ensureInitialized();
    await this.cleanupExpiredEntries();

    const token = typeof context.sessionToken === 'string' ? context.sessionToken.trim() : '';
    if (!token) {
      return { session: null, reason: 'missing_session' };
    }

    const tokenHash = this.hash(token);
    const nowIso = this.now();
    const nowMs = Date.now();

    let matched: StoredSession | null = null;

    for (const session of this.sessions.values()) {
      if (!this.sessionAcceptsTokenHash(session, tokenHash, nowMs)) {
        continue;
      }
      matched = session;
      break;
    }

    if (!matched) {
      // The session may have been created (and persisted) by a peer generation
      // that shares our storage file (via AGLIT_USER_DATA_PATH). Pull it in.
      await this.refreshSessionsFromStorage();
      for (const session of this.sessions.values()) {
        if (this.sessionAcceptsTokenHash(session, tokenHash, nowMs)) {
          matched = session;
          break;
        }
      }
    }

    if (!matched) {
      return { session: null, reason: 'invalid_session' };
    }

    if (matched.status === 'revoked') {
      return { session: null, reason: 'revoked' };
    }

    if (matched.status === 'expired') {
      return { session: null, reason: 'expired' };
    }

    if (matched.expiresAt && Date.parse(matched.expiresAt) <= nowMs) {
      matched.status = 'expired';
      matched.revokedAt = nowIso;
      this.markDirty();
      await this.persistState();
      return { session: null, reason: 'expired' };
    }

    const previousActivity = {
      lastAccessedAt: matched.lastAccessedAt,
      ipAddress: matched.ipAddress,
      userAgent: matched.userAgent,
      userAgentSummary: matched.userAgentSummary,
      expiresAt: matched.expiresAt,
    };

    matched.lastAccessedAt = nowIso;
    this.applyIpMetadata(matched, context.ipAddress);
    matched.userAgent = this.sanitizeUserAgent(context.userAgent) ?? matched.userAgent ?? null;
    matched.userAgentSummary =
      this.inferUserAgentSummary(matched.userAgent) ?? matched.userAgentSummary ?? null;
    matched.expiresAt = matched.expiresAt ?? this.calculateSessionExpiry();

    if (this.shouldPersistSessionActivity(previousActivity, matched, nowMs)) {
      this.markDirty();
      await this.persistState();
      this.emitSummaryUpdate();
    }

    return { session: this.toClientSession(matched) };
  }

  /**
   * Validate an active session using device fingerprint (no session token required).
   */
  async findActiveSessionForDevice(
    context: DeviceSessionContext
  ): Promise<{ session: RemoteClientSession | null; reason?: RemoteSessionFailureReason }> {
    await this.ensureInitialized();
    await this.cleanupExpiredEntries();

    const normalizedEmail = this.normalizeEmail(context.userEmail);
    const fingerprint = this.computeDeviceFingerprint(
      normalizedEmail,
      context.userAgent,
      context.clientInstanceId
    );
    const nowIso = this.now();
    const nowMs = Date.now();

    let matched: StoredSession | null = null;
    let matchedTimestamp = -1;

    for (const session of this.sessions.values()) {
      if (session.userEmail !== normalizedEmail) {
        continue;
      }
      if (session.deviceFingerprint !== fingerprint) {
        continue;
      }
      if (session.status !== 'active') {
        continue;
      }

      const timestampSource = session.lastAccessedAt ?? session.createdAt;
      const timestamp = timestampSource ? Date.parse(timestampSource) : 0;
      if (timestamp >= matchedTimestamp) {
        matched = session;
        matchedTimestamp = timestamp;
      }
    }

    if (!matched) {
      return { session: null, reason: 'invalid_session' };
    }

    if (matched.status === 'revoked') {
      return { session: null, reason: 'revoked' };
    }

    if (matched.status === 'expired') {
      return { session: null, reason: 'expired' };
    }

    if (matched.expiresAt && Date.parse(matched.expiresAt) <= nowMs) {
      matched.status = 'expired';
      matched.revokedAt = nowIso;
      this.markDirty();
      await this.persistState();
      return { session: null, reason: 'expired' };
    }

    const previousActivity = {
      lastAccessedAt: matched.lastAccessedAt,
      ipAddress: matched.ipAddress,
      userAgent: matched.userAgent,
      userAgentSummary: matched.userAgentSummary,
      expiresAt: matched.expiresAt,
    };

    matched.lastAccessedAt = nowIso;
    this.applyIpMetadata(matched, context.ipAddress);
    matched.userAgent = this.sanitizeUserAgent(context.userAgent) ?? matched.userAgent ?? null;
    matched.userAgentSummary =
      this.inferUserAgentSummary(matched.userAgent) ?? matched.userAgentSummary ?? null;
    matched.expiresAt = matched.expiresAt ?? this.calculateSessionExpiry();

    if (this.shouldPersistSessionActivity(previousActivity, matched, nowMs)) {
      this.markDirty();
      await this.persistState();
      this.emitSummaryUpdate();
    }

    return { session: this.toClientSession(matched) };
  }

  async findActiveSessionsForDevice(context: DeviceSessionContext): Promise<RemoteClientSession[]> {
    await this.ensureInitialized();
    await this.cleanupExpiredEntries();

    const normalizedEmail = this.normalizeEmail(context.userEmail);
    const fingerprint = this.computeDeviceFingerprint(
      normalizedEmail,
      context.userAgent,
      context.clientInstanceId
    );
    const nowMs = Date.now();

    return Array.from(this.sessions.values())
      .filter(session => {
        if (session.userEmail !== normalizedEmail) {
          return false;
        }
        if (session.deviceFingerprint !== fingerprint) {
          return false;
        }
        if (session.status !== 'active') {
          return false;
        }
        if (session.expiresAt && Date.parse(session.expiresAt) <= nowMs) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        const aTimestamp = Date.parse(a.lastAccessedAt ?? a.createdAt ?? '') || 0;
        const bTimestamp = Date.parse(b.lastAccessedAt ?? b.createdAt ?? '') || 0;
        return bTimestamp - aTimestamp;
      })
      .map(session => this.toClientSession(session));
  }

  /**
   * Locate an active session by validating a signed request.
   * Does NOT consume the nonce so downstream middleware can enforce replay protection.
   */
  async findSessionBySignature(
    context: SignatureSessionContext
  ): Promise<{ session: RemoteClientSession | null; reason?: RemoteSessionFailureReason }> {
    await this.ensureInitialized();
    await this.cleanupExpiredEntries();

    const normalizedEmail = this.normalizeEmail(context.userEmail);
    const nowIso = this.now();
    const nowMs = Date.now();
    const signature = context.signature.trim();
    const nonce = context.nonce.trim();
    const verboseSignatureLogs = process.env.AGLIT_REMOTE_SESSION_VERBOSE_SIGNATURE_LOGS === '1';
    const logPrefix = '[RemoteSessionService] Signature lookup';
    const logContext = {
      userEmail: normalizedEmail,
      source: context.source,
      hasBody: context.source === 'header' ? context.body !== undefined : null,
      hasPath: context.source === 'query' ? Boolean(context.path) : null,
      hasTimestamp: context.source === 'query' ? Boolean(context.timestamp) : null,
      noncePrefix: nonce ? nonce.slice(0, 8) : null,
      signaturePrefix: signature ? signature.slice(0, 12) : null,
    };
    if (verboseSignatureLogs) {
      console.log(logPrefix, logContext);
    }

    if (!signature || !nonce) {
      return { session: null, reason: 'signature_required' };
    }

    if (this.usedNonces.has(nonce)) {
      return { session: null, reason: 'nonce_reused' };
    }

    let timestampValue: number | null = null;
    if (context.source === 'query') {
      const rawTimestamp = context.timestamp?.trim() ?? '';
      const parsed = parseInt(rawTimestamp, 10);
      if (!rawTimestamp || Number.isNaN(parsed)) {
        return { session: null, reason: 'invalid_timestamp' };
      }
      const maxAge = 5 * 60 * 1000; // 5 minutes
      if (Date.now() - parsed > maxAge) {
        return { session: null, reason: 'signature_expired' };
      }
      timestampValue = parsed;
    }

    let hasSigningKey = false;
    let lastReason: RemoteSessionFailureReason | undefined;
    let matchedSession: StoredSession | null = null;

    const candidateSessions = Array.from(this.sessions.values())
      .filter(
        session =>
          session.userEmail === normalizedEmail &&
          session.status === 'active' &&
          Boolean(session.signingPublicKey)
      )
      .sort((a, b) => {
        const aTimestamp = Date.parse(a.lastAccessedAt ?? a.createdAt ?? '') || 0;
        const bTimestamp = Date.parse(b.lastAccessedAt ?? b.createdAt ?? '') || 0;
        return bTimestamp - aTimestamp;
      });

    for (const session of candidateSessions) {
      hasSigningKey = true;
      const algorithm = session.signingKeyAlgorithm ?? 'Ed25519';
      const signingPublicKey = session.signingPublicKey;
      if (!signingPublicKey) {
        continue;
      }
      let dataToVerify: string;

      if (context.source === 'header') {
        const bodyToSign = context.body === undefined ? {} : context.body;
        dataToVerify = JSON.stringify(bodyToSign) + nonce;
      } else {
        const path = context.path?.trim();
        if (!path || timestampValue === null) {
          lastReason = 'invalid_signature';
          continue;
        }
        dataToVerify = `${path}:${nonce}:${timestampValue}`;
      }

      try {
        const isValid = this.verifySignature(dataToVerify, signature, signingPublicKey, algorithm);
        if (!isValid) {
          lastReason = 'invalid_signature';
          continue;
        }
      } catch (error) {
        lastReason = 'invalid_signature';
        continue;
      }

      matchedSession = session;
      break;
    }

    if (matchedSession) {
      if (verboseSignatureLogs) {
        console.log('[RemoteSessionService] Signature matched session', {
          userEmail: normalizedEmail,
          sessionId: matchedSession.sessionId.slice(0, 8),
          source: context.source,
        });
      }

      const previousActivity = {
        lastAccessedAt: matchedSession.lastAccessedAt,
        ipAddress: matchedSession.ipAddress,
        userAgent: matchedSession.userAgent,
        userAgentSummary: matchedSession.userAgentSummary,
        expiresAt: matchedSession.expiresAt,
      };

      matchedSession.lastAccessedAt = nowIso;
      this.applyIpMetadata(matchedSession, context.ipAddress);
      const sanitizedUA = this.sanitizeUserAgent(context.userAgent) ?? null;
      matchedSession.userAgent = sanitizedUA ?? matchedSession.userAgent ?? null;
      matchedSession.userAgentSummary =
        this.inferUserAgentSummary(matchedSession.userAgent) ??
        matchedSession.userAgentSummary ??
        null;
      matchedSession.expiresAt = matchedSession.expiresAt ?? this.calculateSessionExpiry();

      if (this.shouldPersistSessionActivity(previousActivity, matchedSession, nowMs)) {
        this.markDirty();
        await this.persistState();
        this.emitSummaryUpdate();
      }

      return { session: this.toClientSession(matchedSession) };
    }

    if (!hasSigningKey) {
      console.warn('[RemoteSessionService] Signature lookup failed: no signing key', logContext);
      return { session: null, reason: 'no_signing_key' };
    }

    if (verboseSignatureLogs) {
      console.warn('[RemoteSessionService] Signature lookup failed', {
        ...logContext,
        reason: lastReason ?? 'invalid_signature',
      });
    }

    return { session: null, reason: lastReason ?? 'invalid_signature' };
  }

  /**
   * Create (or reuse) a pending two-factor challenge for a remote device.
   */
  async ensurePendingChallenge(
    context: ChallengeContext,
    options: { reset?: boolean } = {}
  ): Promise<RemoteTwoFactorChallenge> {
    await this.ensureInitialized();
    await this.cleanupExpiredEntries();

    const normalizedEmail = this.normalizeEmail(context.userEmail);
    const summary = context.userAgentSummary ?? this.inferUserAgentSummary(context.userAgent);
    const label = this.buildDeviceLabel(context.deviceLabel ?? summary);
    const sanitizedUA = this.sanitizeUserAgent(context.userAgent);

    const pending = Array.from(this.challenges.values()).find(challenge => {
      return (
        challenge.userEmail === normalizedEmail &&
        challenge.deviceFingerprint === context.deviceFingerprint &&
        challenge.status === 'pending'
      );
    });

    const nowIso = this.now();

    if (pending && options.reset !== true) {
      pending.deviceLabel = label;
      pending.ipAddress = context.ipAddress ?? pending.ipAddress ?? null;
      pending.userAgent = sanitizedUA ?? pending.userAgent ?? null;
      pending.userAgentSummary = summary ?? pending.userAgentSummary ?? null;
      this.markDirty();
      await this.persistState();
      return this.toChallenge(pending, false);
    }

    if (pending && options.reset === true) {
      pending.status = 'revoked';
      pending.revokedAt = nowIso;
      pending.code = null;
    }

    const challenge: StoredChallenge = {
      challengeId: randomUUID(),
      userEmail: normalizedEmail,
      deviceFingerprint: context.deviceFingerprint,
      deviceLabel: label,
      userAgent: sanitizedUA ?? null,
      userAgentSummary: summary ?? null,
      ipAddress: context.ipAddress ?? null,
      code: this.generateChallengeCode(),
      createdAt: nowIso,
      expiresAt: new Date(Date.now() + CHALLENGE_LIFETIME_MS).toISOString(),
      verifiedAt: null,
      revokedAt: null,
      attempts: 0,
      lastAttemptAt: null,
      status: 'pending',
    };

    this.challenges.set(challenge.challengeId, challenge);
    this.markDirty();
    await this.persistState();
    this.emitSummaryUpdate();

    return this.toChallenge(challenge, false);
  }

  /**
   * Verify a submitted 2FA code and mint a remote session token.
   */
  async verifyChallenge(
    context: ChallengeVerificationContext
  ): Promise<RemoteChallengeVerificationResult> {
    await this.ensureInitialized();
    await this.cleanupExpiredEntries();

    const normalizedEmail = this.normalizeEmail(context.userEmail);
    const sanitizedCode = this.normalizeCode(context.code);

    if (!sanitizedCode) {
      return {
        success: false,
        reason: 'invalid_code',
        message: 'Two-factor codes must be 6 digits.',
      };
    }

    const challenge = this.challenges.get(context.challengeId);
    if (!challenge || challenge.userEmail !== normalizedEmail) {
      return {
        success: false,
        reason: 'challenge_not_found',
        message: 'Two-factor challenge not found or expired.',
      };
    }

    if (challenge.status === 'verified') {
      const existingSession = Array.from(this.sessions.values()).find(
        session =>
          session.userEmail === normalizedEmail &&
          session.deviceFingerprint === challenge.deviceFingerprint &&
          session.status === 'active'
      );

      return {
        success: false,
        reason: 'already_verified',
        message: 'This challenge has already been verified.',
        ...(existingSession ? { session: this.toClientSession(existingSession) } : {}),
      };
    }

    if (challenge.status === 'revoked') {
      return {
        success: false,
        reason: 'challenge_revoked',
        message: 'The two-factor challenge was revoked. Request a new code.',
      };
    }

    if (challenge.expiresAt && Date.parse(challenge.expiresAt) <= Date.now()) {
      challenge.status = 'expired';
      challenge.code = null;
      this.markDirty();
      await this.persistState();
      this.emitSummaryUpdate();
      return {
        success: false,
        reason: 'challenge_expired',
        message: 'The two-factor code has expired. Request a new code.',
      };
    }

    challenge.attempts += 1;
    challenge.lastAttemptAt = this.now();

    if (challenge.code !== sanitizedCode) {
      if (challenge.attempts >= MAX_CHALLENGE_ATTEMPTS) {
        challenge.status = 'revoked';
        challenge.revokedAt = this.now();
        challenge.code = null;
      }

      this.markDirty();
      await this.persistState();
      this.emitSummaryUpdate();

      return {
        success: false,
        reason: 'invalid_code',
        message: 'Invalid two-factor code. Please try again.',
      };
    }

    // Successful verification
    challenge.status = 'verified';
    challenge.verifiedAt = this.now();
    challenge.code = null;
    return this.mintSession({
      userEmail: normalizedEmail,
      deviceFingerprint: challenge.deviceFingerprint,
      deviceLabel: challenge.deviceLabel ?? challenge.userAgentSummary,
      userAgent: context.userAgent ?? challenge.userAgent,
      userAgentSummary: challenge.userAgentSummary,
      ipAddress: context.ipAddress ?? challenge.ipAddress,
      signingPublicKey: context.signingPublicKey,
      signingKeyAlgorithm: context.signingKeyAlgorithm,
      encryptionPublicKey: context.encryptionPublicKey,
      encryptionKeyAlgorithm: context.encryptionKeyAlgorithm,
    });
  }

  async createSessionForAuthenticatedDevice(
    context: SilentSessionCreationContext
  ): Promise<RemoteChallengeVerificationResult> {
    await this.ensureInitialized();
    await this.cleanupExpiredEntries();
    return this.mintSession(context);
  }

  /**
   * Revoke an existing remote session.
   */
  async revokeSession(userEmail: string, sessionId: string): Promise<boolean> {
    await this.ensureInitialized();
    await this.cleanupExpiredEntries();

    const normalizedEmail = this.normalizeEmail(userEmail);
    const session = this.sessions.get(sessionId);
    if (!session || session.userEmail !== normalizedEmail) {
      return false;
    }

    if (session.status === 'revoked') {
      return true;
    }

    session.status = 'revoked';
    session.revokedAt = this.now();

    // Clear any tracked nonces for this session
    this.clearNoncesForSession(sessionId);
    this.clearEncryptionKeyForSession(sessionId);

    this.markDirty();
    await this.persistState();
    this.emitSummaryUpdate();
    return true;
  }

  /**
   * Rotate the session token for an active session.
   * Generates a new token, updates the stored hash, persists, and returns the new plain token.
   * Used when a session is found by device fingerprint or signature and needs a fresh token.
   */
  async rotateSessionToken(sessionId: string): Promise<string | null> {
    await this.ensureInitialized();

    const session = this.sessions.get(sessionId);
    if (!session || session.status !== 'active') {
      return null;
    }

    const newToken = this.rotateStoredSessionToken(session);

    this.markDirty();
    await this.persistState();
    return newToken;
  }

  /**
   * Revoke all active sessions and cancel pending challenges.
   */
  async revokeAllSessions(): Promise<RemoteSessionSummary> {
    await this.ensureInitialized();
    await this.cleanupExpiredEntries();

    const now = this.now();
    let modified = false;

    for (const session of this.sessions.values()) {
      if (session.status === 'active') {
        session.status = 'revoked';
        session.revokedAt = now;
        this.clearNoncesForSession(session.sessionId);
        this.clearEncryptionKeyForSession(session.sessionId);
        modified = true;
      }
    }

    for (const challenge of this.challenges.values()) {
      if (challenge.status === 'pending') {
        challenge.status = 'revoked';
        challenge.revokedAt = now;
        challenge.code = null;
        modified = true;
      }
    }

    if (modified) {
      this.markDirty();
      await this.persistState();
      this.emitSummaryUpdate();
    }

    return this.getSummary({ includeCodes: true });
  }

  /**
   * Cancel a pending challenge (e.g., user dismissed the prompt).
   */
  async cancelChallenge(userEmail: string, challengeId: string): Promise<boolean> {
    await this.ensureInitialized();
    await this.cleanupExpiredEntries();

    const normalizedEmail = this.normalizeEmail(userEmail);
    const challenge = this.challenges.get(challengeId);
    if (!challenge || challenge.userEmail !== normalizedEmail) {
      return false;
    }

    if (challenge.status !== 'pending') {
      return false;
    }

    challenge.status = 'revoked';
    challenge.revokedAt = this.now();
    challenge.code = null;
    this.markDirty();
    await this.persistState();
    this.emitSummaryUpdate();
    return true;
  }

  /**
   * Helper for routers that need to surface a pending challenge with the raw code.
   */
  async getPendingChallengesForUser(
    userEmail: string,
    includeCodes = false
  ): Promise<RemoteTwoFactorChallenge[]> {
    await this.ensureInitialized();
    await this.cleanupExpiredEntries();

    const normalizedEmail = this.normalizeEmail(userEmail);

    return Array.from(this.challenges.values())
      .filter(
        challenge => challenge.userEmail === normalizedEmail && challenge.status === 'pending'
      )
      .map(challenge => this.toChallenge(challenge, includeCodes))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  /**
   * Verify a cryptographic signature on a request.
   *
   * This provides proof that the request originated from the client that
   * completed 2FA verification, not just someone who has the session cookie.
   *
   * @param sessionId - The session ID from the validated session
   * @param body - The request body that was signed
   * @param nonce - Unique nonce for this request (prevents replay)
   * @param signature - Base64 encoded signature
   * @returns Verification result with reason if failed
   */
  async verifyRequestSignature(
    sessionId: string,
    body: unknown,
    nonce: string,
    signature: string
  ): Promise<SignatureVerificationResult> {
    await this.ensureInitialized();

    const session = this.sessions.get(sessionId);
    if (!session || session.status !== 'active') {
      return { valid: false, reason: 'invalid_session' };
    }

    // Check if session has a signing key
    if (!session.signingPublicKey) {
      // Legacy session without signing key
      // During migration, you might want to allow these through
      // For now, we reject them to enforce signing
      return { valid: false, reason: 'no_signing_key' };
    }

    // Check nonce hasn't been used
    if (this.usedNonces.has(nonce)) {
      console.warn(
        `🚫 [RemoteSessionService] Nonce replay attempt for session ${sessionId}: ${nonce}`
      );
      return { valid: false, reason: 'nonce_reused' };
    }

    // Verify signature
    // Express's json() middleware sets req.body = {} for GET requests with no body
    const bodyToSign = body === undefined ? {} : body;
    const dataToVerify = JSON.stringify(bodyToSign) + nonce;
    const algorithm = session.signingKeyAlgorithm ?? 'Ed25519';

    try {
      const isValid = this.verifySignature(
        dataToVerify,
        signature,
        session.signingPublicKey,
        algorithm
      );

      if (!isValid) {
        console.warn(
          `🚫 [RemoteSessionService] Invalid signature for session ${sessionId}, ` +
            `bodyType=${typeof body}, bodyJson=${JSON.stringify(bodyToSign).slice(0, 100)}, ` +
            `dataToVerify=${dataToVerify.slice(0, 100)}`
        );
        return { valid: false, reason: 'invalid_signature' };
      }

      // Record nonce usage to prevent replay
      this.usedNonces.set(nonce, {
        sessionId,
        expiresAt: Date.now() + NONCE_LIFETIME_MS,
      });

      return { valid: true };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error(
        `❌ [RemoteSessionService] Signature verification error for session ${sessionId}:`,
        errorMessage
      );
      return {
        valid: false,
        reason: 'invalid_signature',
        error: errorMessage,
      };
    }
  }

  /**
   * Verify a cryptographic signature on a URL (for browser-initiated requests).
   *
   * This is used for requests that can't add headers, like <img> and <video> tags.
   * The signature is passed via URL query parameters and signs the path.
   *
   * @param sessionId - The session ID from the validated session
   * @param path - The URL path that was signed
   * @param nonce - Unique nonce for this request (prevents replay)
   * @param timestamp - Timestamp when signature was generated (for expiry check)
   * @param signature - Base64 encoded signature
   * @returns Verification result with reason if failed
   */
  async verifyUrlSignature(
    sessionId: string,
    path: string,
    nonce: string,
    timestamp: string,
    signature: string
  ): Promise<SignatureVerificationResult> {
    await this.ensureInitialized();

    const session = this.sessions.get(sessionId);
    if (!session || session.status !== 'active') {
      return { valid: false, reason: 'invalid_session' };
    }

    // Check if session has a signing key
    if (!session.signingPublicKey) {
      return { valid: false, reason: 'no_signing_key' };
    }

    // Check timestamp is valid and not too old (5 minute window)
    const ts = parseInt(timestamp, 10);
    if (isNaN(ts)) {
      return { valid: false, reason: 'invalid_timestamp' };
    }

    const now = Date.now();
    const maxAge = 5 * 60 * 1000; // 5 minutes
    if (now - ts > maxAge) {
      console.warn(
        `🚫 [RemoteSessionService] URL signature expired for session ${sessionId}: age=${now - ts}ms`
      );
      return { valid: false, reason: 'signature_expired' };
    }

    // Check nonce hasn't been used
    if (this.usedNonces.has(nonce)) {
      console.warn(
        `🚫 [RemoteSessionService] URL nonce replay attempt for session ${sessionId}: ${nonce}`
      );
      return { valid: false, reason: 'nonce_reused' };
    }

    // Verify signature - format matches frontend: path:nonce:timestamp
    const dataToVerify = `${path}:${nonce}:${timestamp}`;
    const algorithm = session.signingKeyAlgorithm ?? 'Ed25519';

    try {
      const isValid = this.verifySignature(
        dataToVerify,
        signature,
        session.signingPublicKey,
        algorithm
      );

      if (!isValid) {
        console.warn(`🚫 [RemoteSessionService] Invalid URL signature for session ${sessionId}`);
        return { valid: false, reason: 'invalid_signature' };
      }

      // Record nonce usage to prevent replay
      this.usedNonces.set(nonce, {
        sessionId,
        expiresAt: Date.now() + NONCE_LIFETIME_MS,
      });

      return { valid: true };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error(
        `❌ [RemoteSessionService] URL signature verification error for session ${sessionId}:`,
        errorMessage
      );
      return {
        valid: false,
        reason: 'invalid_signature',
        error: errorMessage,
      };
    }
  }

  /**
   * Check if a session has a signing key configured.
   * Useful for determining whether to require signed requests.
   */
  async sessionHasSigningKey(sessionId: string): Promise<boolean> {
    await this.ensureInitialized();
    const session = this.sessions.get(sessionId);
    return !!session?.signingPublicKey;
  }

  /**
   * Retrieve (or derive) the symmetric encryption key for a session.
   * Primary lookup is now DEVICE-BASED (via session's deviceFingerprint -> deviceKeys map).
   * This removes the tight coupling of key material to a transient sessionId.
   * Device keys are loaded from the shared FS store (security/remoteAccess) so all
   * supervisor generations see the same per-device ECDH material.
   */
  async getEncryptionContext(
    sessionId: string
  ): Promise<{ key: Buffer; algorithm: EncryptionKeyAlgorithm }> {
    await this.ensureInitialized();
    let session = this.sessions.get(sessionId);
    if (
      !session ||
      session.status !== 'active' ||
      !session.encryptionPublicKey ||
      !session.encryptionServerPrivateKey
    ) {
      await this.refreshSessionsFromStorage();
      session = this.sessions.get(sessionId);
    }
    if (!session || session.status !== 'active') {
      throw new Error('Session is missing or inactive for E2E');
    }

    const fp = session.deviceFingerprint;
    let dev = this.deviceKeys.get(fp);
    if (!dev || !dev.encryptionServerPrivateKey || !dev.encryptionPublicKey) {
      // Pull device keys from the shared store (written by the gen that did the bootstrap ECDH).
      // This is the key fix for cross-gen / post-deploy "e2e_decrypt_failed" and ghash on 2nd request.
      await this.refreshDeviceKeysFromStorage();
      dev = this.deviceKeys.get(fp);
    }

    // Migration fallback: if we have keys on the (persisted) session record but not yet in deviceKeys,
    // seed the device entry from it so future lookups are device-based.
    if (
      (!dev ||
        !dev.encryptionPublicKey ||
        !dev.encryptionServerPrivateKey ||
        !dev.encryptionServerPublicKey) &&
      session.encryptionPublicKey &&
      session.encryptionServerPrivateKey
    ) {
      dev = {
        deviceFingerprint: fp,
        encryptionPublicKey: dev?.encryptionPublicKey || session.encryptionPublicKey,
        encryptionServerPublicKey:
          dev?.encryptionServerPublicKey || session.encryptionServerPublicKey || '',
        encryptionServerPrivateKey:
          dev?.encryptionServerPrivateKey || session.encryptionServerPrivateKey,
        encryptionKeyAlgorithm: (session.encryptionKeyAlgorithm ||
          dev?.encryptionKeyAlgorithm ||
          'ECDH-P256') as EncryptionKeyAlgorithm,
        updatedAt: session.lastAccessedAt || this.now(),
      };
      this.deviceKeys.set(fp, dev);
      this.markDirty();
      // persist will happen on next mark
    }

    if (!dev || !dev.encryptionPublicKey || !dev.encryptionServerPrivateKey) {
      throw new Error('Device encryption keys not found for remote session (device based)');
    }

    // Cache primarily by deviceFingerprint (device-based, not sessionId).
    const cacheKey = fp;
    const now = Date.now();
    const cached = this.encryptionKeyCache.get(cacheKey) || this.encryptionKeyCache.get(sessionId);
    if (cached && cached.expiresAt > now) {
      console.log(
        '[RemoteSessionService] Using cached encryption key for device (device-based E2E)',
        {
          sessionId,
          deviceFingerprint: fp,
          keyFingerprint: this.fingerprintBufferForLog(cached.key),
          clientEncryptionKeyFingerprint: this.fingerprintValueForLog(dev.encryptionPublicKey),
          serverEncryptionKeyFingerprint: this.fingerprintValueForLog(
            dev.encryptionServerPublicKey
          ),
        }
      );
      return {
        key: cached.key,
        algorithm: dev.encryptionKeyAlgorithm ?? 'ECDH-P256',
      };
    }

    const derivedKey = this.deriveFromDeviceMaterial(dev);

    // Log for E2E debugging (device-based keys, primitives centralized in @aglit-ai/crypto)
    console.log('[RemoteSessionService] Derived encryption key for device', {
      sessionId,
      deviceFingerprint: fp,
      keyFingerprint: this.fingerprintBufferForLog(derivedKey),
      clientEncryptionKeyFingerprint: this.fingerprintValueForLog(dev.encryptionPublicKey),
      serverEncryptionKeyFingerprint: this.fingerprintValueForLog(dev.encryptionServerPublicKey),
    });

    this.encryptionKeyCache.set(cacheKey, {
      key: derivedKey,
      expiresAt: now + ENCRYPTION_KEY_CACHE_TTL_MS,
    });
    // compat entry by sessionId too
    this.encryptionKeyCache.set(sessionId, {
      key: derivedKey,
      expiresAt: now + ENCRYPTION_KEY_CACHE_TTL_MS,
    });

    return {
      key: derivedKey,
      algorithm: dev.encryptionKeyAlgorithm ?? 'ECDH-P256',
    };
  }

  /**
   * Encrypt a payload using a derived session key.
   * Delegates to @aglit-ai/crypto (the centralized implementation also used by
   * public-api-client / browser remote UI). This removes duplication of AES-GCM
   * and keeps algorithm/ envelope format in one place.
   */
  encryptPayloadWithKey(key: Buffer, payload: unknown): EncryptedPayloadEnvelope {
    const u8Key = key instanceof Uint8Array ? key : new Uint8Array(key);
    const env = encryptRemoteSessionPayload(payload, u8Key, n => new Uint8Array(randomBytes(n)));
    // Shape is identical: _aglitEncrypted, algorithm, nonce, ciphertext (ct+tag combined)
    return env as EncryptedPayloadEnvelope;
  }

  /**
   * Decrypt an encrypted payload envelope using a derived session key.
   * Delegates to the shared @aglit-ai/crypto impl (single source for remote E2E
   * managed via public-api-client on the client side).
   */
  decryptPayloadWithKey(key: Buffer, envelope: EncryptedPayloadEnvelope): any {
    const u8Key = key instanceof Uint8Array ? key : new Uint8Array(key);
    return decryptRemoteSessionPayload(u8Key, envelope as RemoteSessionEncryptedPayloadEnvelope);
  }

  isEncryptedEnvelope(payload: unknown): payload is EncryptedPayloadEnvelope {
    return isRemoteSessionEncryptedPayload(payload);
  }

  encryptBinaryPayload(
    key: Buffer,
    data: Buffer,
    metadata: Record<string, unknown> = {}
  ): EncryptedPayloadEnvelope {
    try {
      const metadataPreview: Record<string, unknown> = {};
      for (const [entryKey, entryValue] of Object.entries(metadata)) {
        if (entryKey === 'data') {
          continue;
        }
        metadataPreview[entryKey] = entryValue;
      }
      console.log('🧊 [RemoteAccess] encryptBinaryPayload', {
        byteLength: data.length,
        metadata: metadataPreview,
      });
    } catch {
      // Swallow logging failures to avoid breaking encryption flow
    }
    const payload = {
      _binary: true,
      encoding: 'base64' as const,
      data: data.toString('base64'),
      ...metadata,
    };
    return this.encryptPayloadWithKey(key, payload);
  }

  /**
   * Encrypt raw binary data for WebSocket transmission.
   * Returns: [12-byte nonce][ciphertext with GCM tag] as Buffer
   * This format matches the client's encryptBinary() function.
   */
  encryptBinaryRaw(key: Buffer, data: Buffer): Buffer {
    const nonce = randomBytes(AES_GCM_NONCE_LENGTH);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
    const tag = cipher.getAuthTag();
    // Combine: nonce + ciphertext + tag
    return Buffer.concat([nonce, ciphertext, tag]);
  }

  /**
   * Decrypt raw binary data from WebSocket.
   * Expects: [12-byte nonce][ciphertext with GCM tag] as Buffer
   * This format matches the client's decryptBinary() function.
   */
  decryptBinaryRaw(key: Buffer, encryptedData: Buffer): Buffer {
    if (encryptedData.length < AES_GCM_NONCE_LENGTH + AES_GCM_TAG_LENGTH + 1) {
      throw new Error('Encrypted data too short');
    }

    const nonce = encryptedData.subarray(0, AES_GCM_NONCE_LENGTH);
    const ciphertext = encryptedData.subarray(
      AES_GCM_NONCE_LENGTH,
      encryptedData.length - AES_GCM_TAG_LENGTH
    );
    const tag = encryptedData.subarray(encryptedData.length - AES_GCM_TAG_LENGTH);

    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }

  /**
   * Get a session by ID (for internal use by middleware).
   */
  async getSessionById(sessionId: string): Promise<RemoteClientSession | null> {
    await this.ensureInitialized();
    let session = this.sessions.get(sessionId);
    if (!session || session.status !== 'active') {
      await this.refreshSessionsFromStorage();
      session = this.sessions.get(sessionId);
    }
    if (!session || session.status !== 'active') {
      return null;
    }
    return this.toClientSession(session);
  }

  /**
   * Attempt to repair missing encryption keys for an active session.
   * Returns false for incomplete sessions instead of rotating server key material.
   * A reused remote session is only valid when the persisted server private key
   * still matches the server public key already stored by the client device.
   */
  async repairEncryptionKeys(
    sessionId: string
  ): Promise<{ repaired: boolean; serverPublicKey?: string | null }> {
    await this.ensureInitialized();
    let session = this.sessions.get(sessionId);
    if (!session || session.status !== 'active') {
      await this.refreshSessionsFromStorage();
      session = this.sessions.get(sessionId);
    }
    if (!session || session.status !== 'active') {
      return { repaired: false };
    }

    if (session.encryptionServerPrivateKey && session.encryptionServerPublicKey) {
      return { repaired: false };
    }

    if (!session.encryptionPublicKey) {
      return { repaired: false };
    }

    console.warn(
      '[RemoteSessionService] Refusing to rotate server encryption keys for active remote session',
      {
        sessionId,
        hasServerPublicKey: Boolean(session.encryptionServerPublicKey),
        hasServerPrivateKey: Boolean(session.encryptionServerPrivateKey),
        clientEncryptionKeyFingerprint: this.fingerprintValueForLog(session.encryptionPublicKey),
      }
    );
    return { repaired: false, serverPublicKey: session.encryptionServerPublicKey ?? null };
  }

  /**
   * Get the server-side encryption public key for a session, if available.
   */
  async getServerEncryptionPublicKey(sessionId: string): Promise<string | null> {
    await this.ensureInitialized();
    const session = this.sessions.get(sessionId);
    if (!session || session.status !== 'active') {
      return null;
    }
    return session.encryptionServerPublicKey ?? null;
  }

  /**
   * Export active remote sessions (including server ECDH private key material) for supervisor
   * to carry over to a new generation. Allows the draining gen to fully stop once its other
   * work is done, while the new gen continues the live remote E2E sessions.
   * (Called only over loopback by the local supervisor.)
   */
  async exportActiveRemoteSessionsForCarryOver(): Promise<StoredSession[]> {
    await this.ensureInitialized();
    return Array.from(this.sessions.values())
      .filter((s: StoredSession) => s.status === 'active' && !!s.encryptionServerPrivateKey)
      .map((s: StoredSession) => ({ ...s }));
  }

  /**
   * Import remote sessions + key material carried over from a draining generation.
   * Pre-populates the encryption cache so the new gen can serve E2E immediately.
   */
  async importRemoteSessionsForCarryOver(sessions: StoredSession[]): Promise<number> {
    await this.ensureInitialized();
    let imported = 0;
    let changed = false;
    for (const s of sessions || []) {
      if (!s?.sessionId) continue;
      const existing = this.sessions.get(s.sessionId);
      if (!existing) {
        this.sessions.set(s.sessionId, { ...s });
        imported++;
        changed = true;
        if (s.encryptionPublicKey && s.encryptionServerPrivateKey) {
          try {
            const key = this.deriveEncryptionKey(s as any);
            this.encryptionKeyCache.set(s.sessionId, {
              key,
              expiresAt: Date.now() + ENCRYPTION_KEY_CACHE_TTL_MS,
            });
          } catch (e) {
            console.warn(
              '[RemoteSessionService] pre-derive on carry-over import failed for',
              s.sessionId
            );
          }
        }
      } else if (
        s.encryptionServerPrivateKey &&
        s.encryptionServerPrivateKey !== existing.encryptionServerPrivateKey
      ) {
        existing.encryptionServerPrivateKey = s.encryptionServerPrivateKey;
        existing.encryptionServerPublicKey =
          s.encryptionServerPublicKey ?? existing.encryptionServerPublicKey;
        existing.encryptionPublicKey = s.encryptionPublicKey ?? existing.encryptionPublicKey;
        changed = true;
        this.clearEncryptionKeyForSession(s.sessionId);
        try {
          const key = this.deriveEncryptionKey(existing);
          this.encryptionKeyCache.set(s.sessionId, {
            key,
            expiresAt: Date.now() + ENCRYPTION_KEY_CACHE_TTL_MS,
          });
        } catch {}
      }
      // Seed device-based keys from carried session (crypto source of truth is per-device, not per sessionId).
      if (s.deviceFingerprint && s.encryptionPublicKey && s.encryptionServerPrivateKey) {
        const mat: DeviceEncryptionMaterial = {
          deviceFingerprint: s.deviceFingerprint,
          encryptionPublicKey: s.encryptionPublicKey,
          encryptionServerPublicKey: s.encryptionServerPublicKey || '',
          encryptionServerPrivateKey: s.encryptionServerPrivateKey,
          encryptionKeyAlgorithm: (s.encryptionKeyAlgorithm ||
            'ECDH-P256') as EncryptionKeyAlgorithm,
          updatedAt: s.lastAccessedAt || this.now(),
        };
        this.deviceKeys.set(s.deviceFingerprint, mat);
        changed = true;
        try {
          const key = this.deriveFromDeviceMaterial(mat);
          this.encryptionKeyCache.set(s.deviceFingerprint, {
            key,
            expiresAt: Date.now() + ENCRYPTION_KEY_CACHE_TTL_MS,
          });
        } catch {}
      }
    }
    if (changed) {
      this.markDirty();
      await this.persistState();
      this.emitSummaryUpdate();
    }
    return imported;
  }

  /**
   * After carry-over, prune the migrated sessions from this (old/draining) gen so that
   * its drain-status no longer reports them as live work, allowing clean drain/reap
   * once other activities finish. The key material and state now live in the new gen.
   */
  async pruneMigratedRemoteSessions(sessionIds: string[]): Promise<void> {
    await this.ensureInitialized();
    let pruned = 0;
    for (const id of sessionIds || []) {
      if (this.sessions.has(id)) {
        this.sessions.delete(id);
        this.clearEncryptionKeyForSession(id);
        this.clearNoncesForSession(id);
        pruned++;
      }
    }
    if (pruned > 0) {
      this.markDirty();
      await this.persistState();
      this.emitSummaryUpdate();
    }
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) {
      return;
    }

    const persisted = await this.storageManager.get<PersistedState>(STORAGE_DB, STORAGE_KEY);
    const snapshot = this.coercePersistedState(persisted);
    if (snapshot.sessions.length > 0) {
      for (const session of snapshot.sessions) {
        this.sessions.set(session.sessionId, session);

        // Pre-warm encryption key cache for active sessions with encryption material
        // This prevents 'no_encryption_key' errors on first request after app restart
        if (
          session.status === 'active' &&
          session.encryptionPublicKey &&
          session.encryptionServerPrivateKey
        ) {
          try {
            const derivedKey = this.deriveEncryptionKey(session);
            this.encryptionKeyCache.set(session.sessionId, {
              key: derivedKey,
              expiresAt: Date.now() + ENCRYPTION_KEY_CACHE_TTL_MS,
            });
          } catch (err) {
            // Log but don't fail startup - key will be derived on first request
            console.warn(
              `[RemoteSessionService] Failed to pre-warm encryption cache for session ${session.sessionId}:`,
              err
            );
          }
        }
      }
    }

    // Load device-based encryption keys (primary for E2E crypto, not tied to sessionId).
    // Pre-warm cache by deviceFingerprint so any gen can serve crypto for the device's current binding.
    if (snapshot.deviceKeys && snapshot.deviceKeys.length > 0) {
      for (const dk of snapshot.deviceKeys) {
        this.deviceKeys.set(dk.deviceFingerprint, { ...dk });
        if (dk.encryptionPublicKey && dk.encryptionServerPrivateKey) {
          try {
            const derivedKey = this.deriveFromDeviceMaterial(dk);
            this.encryptionKeyCache.set(dk.deviceFingerprint, {
              key: derivedKey,
              expiresAt: Date.now() + ENCRYPTION_KEY_CACHE_TTL_MS,
            });
            // also by sessionId if we can find a matching active session for this fp (compat)
            for (const s of this.sessions.values()) {
              if (s.deviceFingerprint === dk.deviceFingerprint && s.status === 'active') {
                this.encryptionKeyCache.set(s.sessionId, {
                  key: derivedKey,
                  expiresAt: Date.now() + ENCRYPTION_KEY_CACHE_TTL_MS,
                });
                break;
              }
            }
          } catch (err) {
            console.warn(
              `[RemoteSessionService] Failed to pre-warm device encryption cache for fp ${dk.deviceFingerprint}:`,
              err
            );
          }
        }
      }
    }

    if (snapshot.challenges.length > 0) {
      for (const challenge of snapshot.challenges) {
        this.challenges.set(challenge.challengeId, challenge);
      }
    }

    this.initialized = true;

    // Log encryption cache status
    const cachedCount = this.encryptionKeyCache.size;
    const activeCount = Array.from(this.sessions.values()).filter(
      s => s.status === 'active'
    ).length;
    const deviceKeyCount = this.deviceKeys.size;
    if (cachedCount > 0 || deviceKeyCount > 0) {
      console.log(
        `[RemoteSessionService] Pre-warmed encryption cache for ${cachedCount}/${activeCount} active sessions; deviceKeys=${deviceKeyCount}`
      );
    }

    // Perform a cleanup on initial load
    await this.cleanupExpiredEntries();
  }

  /**
   * Merge sessions from the shared on-disk store (security/remoteAccess) that are
   * not yet present in this process's in-memory Map. This is the mechanism that
   * lets generations started at different times (or the supervisor + children)
   * all read the *same* persisted remote E2E sessions + server private keys when
   * AGLIT_USER_DATA_PATH forces them to the identical FileStorageManager location.
   *
   * Called on lookup miss so that a repair/bootstrap (which does ECDH + persist
   * on whichever gen handled the auth request) makes the resulting session
   * immediately usable for encrypted follow-ups even if routing or drain hands
   * the next request to a different generation that initialized earlier.
   */
  private async refreshSessionsFromStorage(): Promise<void> {
    try {
      const persisted = await this.storageManager.get<PersistedState>(STORAGE_DB, STORAGE_KEY);
      const snapshot = this.coercePersistedState(persisted);
      for (const session of snapshot.sessions) {
        const existing = this.sessions.get(session.sessionId);
        if (!existing) {
          this.sessions.set(session.sessionId, session);
          if (
            session.status === 'active' &&
            session.encryptionPublicKey &&
            session.encryptionServerPrivateKey
          ) {
            try {
              const derivedKey = this.deriveEncryptionKey(session);
              this.encryptionKeyCache.set(session.sessionId, {
                key: derivedKey,
                expiresAt: Date.now() + ENCRYPTION_KEY_CACHE_TTL_MS,
              });
            } catch {
              // derive on first real use
            }
          }
          continue;
        }

        const gainedEncryptionMaterial =
          (!existing.encryptionPublicKey && !!session.encryptionPublicKey) ||
          (!existing.encryptionServerPublicKey && !!session.encryptionServerPublicKey) ||
          (!existing.encryptionServerPrivateKey && !!session.encryptionServerPrivateKey);
        if (
          session.status === 'active' &&
          (gainedEncryptionMaterial || existing.status !== session.status)
        ) {
          this.sessions.set(session.sessionId, {
            ...existing,
            ...session,
            encryptionPublicKey: existing.encryptionPublicKey || session.encryptionPublicKey,
            encryptionServerPublicKey:
              existing.encryptionServerPublicKey || session.encryptionServerPublicKey,
            encryptionServerPrivateKey:
              existing.encryptionServerPrivateKey || session.encryptionServerPrivateKey,
            encryptionKeyAlgorithm:
              existing.encryptionKeyAlgorithm || session.encryptionKeyAlgorithm,
          });
          const merged = this.sessions.get(session.sessionId);
          if (merged?.encryptionPublicKey && merged.encryptionServerPrivateKey) {
            try {
              const derivedKey = this.deriveEncryptionKey(merged);
              this.encryptionKeyCache.set(merged.sessionId, {
                key: derivedKey,
                expiresAt: Date.now() + ENCRYPTION_KEY_CACHE_TTL_MS,
              });
            } catch {
              // derive on first real use
            }
          }
        }
      }
      // Also refresh device keys (primary E2E material, device-based not sessionId-based)
      this.applyDeviceKeysSnapshot(snapshot.deviceKeys);
    } catch {
      // best effort; never throw from a hot crypto path
    }
  }

  /**
   * Merge device encryption keys (the device-based source of truth) from the shared
   * on-disk store. Called on crypto miss so a key bootstrap/repair done by one gen
   * (writing deviceKeys under the fingerprint) is immediately usable by another gen
   * that may receive the follow-up encrypted request (post-deploy promote, drain, etc).
   */
  private async refreshDeviceKeysFromStorage(): Promise<void> {
    try {
      const persisted = await this.storageManager.get<PersistedState>(STORAGE_DB, STORAGE_KEY);
      const snapshot = this.coercePersistedState(persisted);
      this.applyDeviceKeysSnapshot(snapshot.deviceKeys);
    } catch {
      // best effort
    }
  }

  private applyDeviceKeysSnapshot(deviceKeys: DeviceEncryptionMaterial[] | undefined): void {
    if (!deviceKeys || deviceKeys.length === 0) return;
    for (const dk of deviceKeys) {
      if (!dk || !dk.deviceFingerprint || !dk.encryptionServerPrivateKey) continue;
      if (!this.deviceKeys.has(dk.deviceFingerprint)) {
        this.deviceKeys.set(dk.deviceFingerprint, { ...dk });
        try {
          const derivedKey = this.deriveFromDeviceMaterial(dk);
          this.encryptionKeyCache.set(dk.deviceFingerprint, {
            key: derivedKey,
            expiresAt: Date.now() + ENCRYPTION_KEY_CACHE_TTL_MS,
          });
        } catch {
          // derive on first use
        }
      }
    }
  }

  private async cleanupExpiredEntries(): Promise<void> {
    let modified = false;
    const nowMs = Date.now();
    const nowIso = this.now();

    for (const [sessionId, session] of this.sessions.entries()) {
      if (session.status !== 'active') {
        this.sessions.delete(sessionId);
        this.clearEncryptionKeyForSession(sessionId);
        this.clearNoncesForSession(sessionId);
        modified = true;
        continue;
      }
      if (session.expiresAt && Date.parse(session.expiresAt) <= nowMs) {
        this.sessions.delete(sessionId);
        this.clearEncryptionKeyForSession(sessionId);
        this.clearNoncesForSession(sessionId);
        modified = true;
      }
    }

    for (const [challengeId, challenge] of this.challenges.entries()) {
      if (challenge.status !== 'pending') {
        this.challenges.delete(challengeId);
        modified = true;
        continue;
      }
      if (Date.parse(challenge.expiresAt) <= nowMs) {
        this.challenges.delete(challengeId);
        modified = true;
      }
    }

    if (modified) {
      this.markDirty();
      await this.persistState();
      this.emitSummaryUpdate();
    }
  }

  private coercePersistedState(persisted: PersistedState | null): {
    sessions: StoredSession[];
    challenges: StoredChallenge[];
    deviceKeys: DeviceEncryptionMaterial[];
  } {
    if (!persisted) {
      return { sessions: [], challenges: [], deviceKeys: [] };
    }

    const sessions: StoredSession[] = [];
    const challenges: StoredChallenge[] = [];
    const deviceKeys: DeviceEncryptionMaterial[] = [];

    if (persisted.sessions) {
      for (const session of Object.values(persisted.sessions)) {
        const normalizedEmail = this.normalizeEmail(session.userEmail);
        const coerced: StoredSession = {
          ...session,
          userEmail: normalizedEmail,
          status: session.status ?? (session.revokedAt ? 'revoked' : 'active'),
          lastAccessedAt: session.lastAccessedAt ?? session.createdAt ?? null,
          tokenHash: session.tokenHash,
          encryptionPublicKey: session.encryptionPublicKey ?? null,
          encryptionServerPublicKey: session.encryptionServerPublicKey ?? null,
          encryptionServerPrivateKey: session.encryptionServerPrivateKey ?? null,
          encryptionKeyAlgorithm: session.encryptionKeyAlgorithm ?? null,
        };
        const normalizedIp = this.normalizeIpAddress(coerced.ipAddress ?? null);
        coerced.ipAddress = normalizedIp ?? coerced.ipAddress ?? null;
        if (!coerced.location && coerced.ipAddress) {
          coerced.location = this.lookupLocationForIp(coerced.ipAddress);
        }
        sessions.push(coerced);
      }
    }

    if (persisted.challenges) {
      for (const challenge of Object.values(persisted.challenges)) {
        const normalizedEmail = this.normalizeEmail(challenge.userEmail);
        const coerced: StoredChallenge = {
          ...challenge,
          userEmail: normalizedEmail,
          code: typeof challenge.code === 'string' ? challenge.code : null,
          status: challenge.status ?? 'pending',
          attempts: Number.isFinite(challenge.attempts) ? challenge.attempts : 0,
          lastAttemptAt: challenge.lastAttemptAt ?? null,
        };
        challenges.push(coerced);
      }
    }

    if (persisted.deviceKeys) {
      for (const dk of Object.values(persisted.deviceKeys)) {
        if (dk && dk.deviceFingerprint && dk.encryptionServerPrivateKey) {
          deviceKeys.push({
            deviceFingerprint: dk.deviceFingerprint,
            encryptionPublicKey: dk.encryptionPublicKey,
            encryptionServerPublicKey: dk.encryptionServerPublicKey,
            encryptionServerPrivateKey: dk.encryptionServerPrivateKey,
            encryptionKeyAlgorithm: (dk.encryptionKeyAlgorithm ||
              'ECDH-P256') as EncryptionKeyAlgorithm,
            updatedAt: dk.updatedAt || this.now(),
          });
        }
      }
    }

    return { sessions, challenges, deviceKeys };
  }

  private shouldPersistSessionActivity(
    previous: {
      lastAccessedAt?: string | null;
      ipAddress?: string | null;
      userAgent?: string | null;
      userAgentSummary?: string | null;
      expiresAt?: string | null;
    },
    current: StoredSession,
    nowMs: number
  ): boolean {
    if ((previous.ipAddress ?? null) !== (current.ipAddress ?? null)) {
      return true;
    }
    if ((previous.userAgent ?? null) !== (current.userAgent ?? null)) {
      return true;
    }
    if ((previous.userAgentSummary ?? null) !== (current.userAgentSummary ?? null)) {
      return true;
    }
    if ((previous.expiresAt ?? null) !== (current.expiresAt ?? null)) {
      return true;
    }

    const previousAccessMs =
      typeof previous.lastAccessedAt === 'string'
        ? Date.parse(previous.lastAccessedAt)
        : Number.NaN;
    if (!Number.isFinite(previousAccessMs)) {
      return true;
    }
    return nowMs - previousAccessMs >= SESSION_ACTIVITY_PERSIST_INTERVAL_MS;
  }

  private calculateSessionExpiry(): string | null {
    if (!Number.isFinite(SESSION_LIFETIME_MS)) {
      return null;
    }
    return new Date(Date.now() + SESSION_LIFETIME_MS).toISOString();
  }

  private async persistState(): Promise<void> {
    if (!this.stateDirty) {
      return;
    }

    const payload: PersistedState = {
      version: STATE_VERSION,
      sessions: {},
      challenges: {},
      deviceKeys: {},
    };

    for (const [sessionId, session] of this.sessions.entries()) {
      payload.sessions[sessionId] = { ...session };
    }

    for (const [challengeId, challenge] of this.challenges.entries()) {
      payload.challenges[challengeId] = { ...challenge };
    }

    for (const [fp, dk] of this.deviceKeys.entries()) {
      payload.deviceKeys![fp] = { ...dk };
    }

    await this.storageManager.put(STORAGE_DB, STORAGE_KEY, payload);
    this.stateDirty = false;
  }

  private toClientSession(session: StoredSession): RemoteClientSession {
    const {
      tokenHash: _tokenHash,
      encryptionServerPrivateKey: _privateKey,
      ...clientSession
    } = session;
    return clientSession;
  }

  private toChallenge(challenge: StoredChallenge, includeCode: boolean): RemoteTwoFactorChallenge {
    return {
      ...challenge,
      code: includeCode ? challenge.code : null,
    };
  }

  private isValidEncryptionPublicKey(
    publicKeyBase64: string,
    algorithm: EncryptionKeyAlgorithm
  ): boolean {
    if (algorithm !== 'ECDH-P256') {
      return false;
    }

    try {
      const der = Buffer.from(publicKeyBase64, 'base64');
      createPublicKey({ key: der, format: 'der', type: 'spki' });
      return true;
    } catch (error) {
      console.warn('[RemoteSessionService] Invalid encryption public key provided:', error);
      return false;
    }
  }

  private generateServerEncryptionKeyPair(algorithm: EncryptionKeyAlgorithm): {
    publicKey: string;
    privateKey: string;
  } {
    if (algorithm !== 'ECDH-P256') {
      throw new Error(`Unsupported encryption algorithm: ${algorithm}`);
    }

    const { publicKey, privateKey } = generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
    });

    const publicKeyDer = publicKey.export({ type: 'spki', format: 'der' });
    const privateKeyDer = privateKey.export({ type: 'pkcs8', format: 'der' });

    return {
      publicKey: Buffer.from(publicKeyDer).toString('base64'),
      privateKey: Buffer.from(privateKeyDer).toString('base64'),
    };
  }

  /**
   * Derive the AES key from a StoredSession (legacy/compat path).
   * Real crypto now prefers deriveFromDeviceMaterial via the deviceKeys map.
   */
  // NOTE: derive now delegates to the single source of truth in @aglit-ai/crypto
  // (noble p256 ECDH + sha256) for consistency with browser client (public-api-client
  // + browser-remote-session-encryption). Server provides its server priv + client pub
  // as the EcdhMaterial (field names are client-centric in the lib but ECDH is symmetric).
  private deriveEncryptionKey(session: StoredSession): Buffer {
    if (!session.encryptionPublicKey || !session.encryptionServerPrivateKey) {
      throw new Error('Session is missing encryption keys');
    }
    const u8 = deriveRemoteSessionAesKeyFromEcdh({
      privateKeyBase64: this.normalizeServerEcdhPrivateKeyForDerive(
        session.encryptionServerPrivateKey
      ),
      serverPublicKeyBase64: session.encryptionPublicKey,
    });
    return Buffer.from(u8);
  }

  private deriveFromDeviceMaterial(mat: DeviceEncryptionMaterial): Buffer {
    if (!mat.encryptionPublicKey || !mat.encryptionServerPrivateKey) {
      throw new Error('Device material is missing encryption keys');
    }
    const u8 = deriveRemoteSessionAesKeyFromEcdh({
      privateKeyBase64: this.normalizeServerEcdhPrivateKeyForDerive(mat.encryptionServerPrivateKey),
      serverPublicKeyBase64: mat.encryptionPublicKey,
    });
    return Buffer.from(u8);
  }

  private normalizeServerEcdhPrivateKeyForDerive(privateKeyBase64: string): string {
    const raw = Buffer.from(privateKeyBase64, 'base64');
    if (raw.length === 32 || (raw.length === 33 && raw[32] === 0)) {
      return privateKeyBase64;
    }
    const keyObject = createPrivateKey({ key: raw, format: 'der', type: 'pkcs8' });
    const jwk = keyObject.export({ format: 'jwk' }) as JsonWebKey;
    if (typeof jwk.d !== 'string' || jwk.d.length === 0) {
      throw new Error('P-256 private key is missing scalar material');
    }
    const padded = jwk.d.replace(/-/g, '+').replace(/_/g, '/');
    return Buffer.from(padded.padEnd(Math.ceil(padded.length / 4) * 4, '='), 'base64').toString(
      'base64'
    );
  }

  private clearEncryptionKeyForDevice(deviceFingerprint: string): void {
    this.encryptionKeyCache.delete(deviceFingerprint);
  }

  private clearEncryptionKeyForSession(sessionId: string): void {
    this.encryptionKeyCache.delete(sessionId);
    const sess = this.sessions.get(sessionId);
    if (sess?.deviceFingerprint) {
      this.encryptionKeyCache.delete(sess.deviceFingerprint);
    }
  }

  private normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  private sanitizeUserAgent(userAgent?: string | null): string | null {
    if (typeof userAgent !== 'string') {
      return null;
    }
    const trimmed = userAgent.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private inferUserAgentSummary(userAgent?: string | null): string | null {
    const ua = this.sanitizeUserAgent(userAgent);
    if (!ua) {
      return null;
    }

    const value = ua.toLowerCase();

    let platform: string | null = null;
    if (value.includes('iphone')) platform = 'iPhone';
    else if (value.includes('ipad')) platform = 'iPad';
    else if (value.includes('android')) platform = 'Android';
    else if (value.includes('mac os x') || value.includes('macintosh')) platform = 'Mac';
    else if (value.includes('windows nt')) platform = 'Windows';
    else if (value.includes('cros')) platform = 'ChromeOS';
    else if (value.includes('linux')) platform = 'Linux';

    let browser: string | null = null;
    if (value.includes('edg/')) browser = 'Edge';
    else if (value.includes('firefox/')) browser = 'Firefox';
    else if (value.includes('chrome/')) browser = 'Chrome';
    else if (value.includes('safari/')) browser = 'Safari';

    if (platform && browser) {
      return `${platform} · ${browser}`;
    }
    if (platform) {
      return platform;
    }
    if (browser) {
      return browser;
    }
    return null;
  }

  private buildDeviceLabel(candidate?: string | null): string {
    const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
    if (trimmed.length > 0) {
      return trimmed;
    }
    return 'Unknown device';
  }

  private normalizeCode(code: string): string | null {
    if (typeof code !== 'string') {
      return null;
    }
    const digits = (code.match(/\d/g) ?? []).join('').slice(-6);
    if (digits.length !== 6) {
      return null;
    }
    return digits;
  }

  private normalizeIpAddress(ip?: string | null): string | null {
    if (typeof ip !== 'string') {
      return null;
    }
    const trimmed = ip.trim();
    if (!trimmed) {
      return null;
    }
    if (trimmed.startsWith('::ffff:')) {
      return trimmed.slice(7);
    }
    return trimmed;
  }

  private isPublicIp(ip: string): boolean {
    if (!ip) {
      return false;
    }
    if (ip.includes(':')) {
      const normalized = ip.toLowerCase();
      if (normalized === '::1' || normalized === '0:0:0:0:0:0:0:1') {
        return false;
      }
      if (
        normalized.startsWith('fe80') ||
        normalized.startsWith('fc') ||
        normalized.startsWith('fd')
      ) {
        return false;
      }
      return true;
    }

    if (PRIVATE_IPV4_PREFIXES.some(prefix => ip.startsWith(prefix))) {
      return false;
    }

    if (ip.startsWith('172.')) {
      const secondOctet = Number.parseInt(ip.split('.')[1] ?? '', 10);
      if (Number.isFinite(secondOctet) && secondOctet >= 16 && secondOctet <= 31) {
        return false;
      }
    }

    return true;
  }

  private lookupLocationForIp(ip?: string | null): RemoteSessionLocation | null {
    const resolvedAt = this.now();
    const normalized = this.normalizeIpAddress(ip);
    if (!normalized) {
      return {
        lookupSource: 'unknown',
        resolvedAt,
      };
    }

    if (!this.isPublicIp(normalized)) {
      return {
        city: 'Private Network',
        country: 'Local',
        lookupSource: 'private-ip',
        resolvedAt,
      };
    }

    return {
      lookupSource: 'geoip-unavailable',
      resolvedAt,
    };
  }

  private applyIpMetadata(session: StoredSession, candidateIp?: string | null): void {
    const normalized = this.normalizeIpAddress(candidateIp);
    if (normalized && normalized !== session.ipAddress) {
      session.ipAddress = normalized;
      session.location = this.lookupLocationForIp(normalized);
      return;
    }

    if (normalized && !session.location) {
      session.location = this.lookupLocationForIp(normalized);
      return;
    }

    if (!normalized) {
      session.ipAddress = null;
      session.location = null;
    }
  }

  private generateSessionToken(): string {
    return randomBytes(24).toString('hex');
  }

  private generateChallengeCode(): string {
    return randomInt(0, 1_000_000).toString().padStart(6, '0');
  }

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  private fingerprintValueForLog(value?: string | null): string | null {
    const normalized = typeof value === 'string' ? value.trim() : '';
    if (!normalized) {
      return null;
    }
    return createHash('sha256').update(normalized).digest('hex').slice(0, 12);
  }

  private fingerprintBufferForLog(value: Buffer): string {
    return createHash('sha256').update(value).digest('hex').slice(0, 12);
  }

  private now(): string {
    return new Date().toISOString();
  }

  private markDirty(): void {
    this.stateDirty = true;
  }

  // ===============================
  // SIGNATURE VERIFICATION HELPERS
  // ===============================

  /**
   * Verify a signature using the appropriate algorithm.
   */
  private verifySignature(
    data: string,
    signature: string,
    publicKey: string,
    algorithm: SigningKeyAlgorithm
  ): boolean {
    const signatureBuffer = Buffer.from(signature, 'base64');
    const dataBuffer = Buffer.from(data, 'utf8');

    if (algorithm === 'Ed25519') {
      return this.verifyEd25519Signature(dataBuffer, signatureBuffer, publicKey);
    } else if (algorithm === 'RSA-SHA256') {
      return this.verifyRsaSignature(dataBuffer, signatureBuffer, publicKey);
    }

    throw new Error(`Unsupported signing algorithm: ${algorithm}`);
  }

  /**
   * Verify an Ed25519 signature.
   */
  private verifyEd25519Signature(
    data: Buffer,
    signature: Buffer,
    publicKeyBase64: string
  ): boolean {
    const publicKeyBuffer = Buffer.from(publicKeyBase64, 'base64');
    const keyObject = createPublicKey({
      key: publicKeyBuffer,
      format: 'der',
      type: 'spki',
    });

    // Ed25519 uses null for algorithm (it's implicit)
    return verify(null, data, keyObject, signature);
  }

  /**
   * Verify an RSA-SHA256 signature.
   */
  private verifyRsaSignature(data: Buffer, signature: Buffer, publicKeyBase64: string): boolean {
    const publicKeyBuffer = Buffer.from(publicKeyBase64, 'base64');
    const keyObject = createPublicKey({
      key: publicKeyBuffer,
      format: 'der',
      type: 'spki',
    });

    return verify('sha256', data, keyObject, signature);
  }

  /**
   * Validate that a public key is valid for the given algorithm.
   */
  private isValidSigningPublicKey(publicKey: string, algorithm: SigningKeyAlgorithm): boolean {
    try {
      const publicKeyBuffer = Buffer.from(publicKey, 'base64');
      const keyObject = createPublicKey({
        key: publicKeyBuffer,
        format: 'der',
        type: 'spki',
      });

      if (algorithm === 'Ed25519') {
        return keyObject.asymmetricKeyType === 'ed25519';
      } else if (algorithm === 'RSA-SHA256') {
        return keyObject.asymmetricKeyType === 'rsa';
      }

      return false;
    } catch {
      return false;
    }
  }

  // ===============================
  // NONCE MANAGEMENT
  // ===============================

  /**
   * Clean up expired nonces from memory.
   */
  private cleanupExpiredNonces(): void {
    const now = Date.now();
    let cleaned = 0;

    for (const [nonce, record] of this.usedNonces.entries()) {
      if (record.expiresAt <= now) {
        this.usedNonces.delete(nonce);
        cleaned++;
      }
    }

    if (cleaned > 0) {
      console.log(`🧹 [RemoteSessionService] Cleaned up ${cleaned} expired nonces`);
    }
  }

  /**
   * Clear all nonces associated with a specific session.
   * Called when a session is revoked.
   */
  private clearNoncesForSession(sessionId: string): void {
    let cleared = 0;

    for (const [nonce, record] of this.usedNonces.entries()) {
      if (record.sessionId === sessionId) {
        this.usedNonces.delete(nonce);
        cleared++;
      }
    }

    if (cleared > 0) {
      console.log(
        `🧹 [RemoteSessionService] Cleared ${cleared} nonces for revoked session ${sessionId}`
      );
    }
  }
}
