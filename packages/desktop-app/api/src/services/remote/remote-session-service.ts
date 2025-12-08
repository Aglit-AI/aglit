import {
  RemoteChallengeVerificationResult,
  RemoteClientSession,
  RemoteSessionFailureReason,
  RemoteSessionLocation,
  RemoteSessionSummary,
  RemoteTwoFactorChallenge,
  SignatureVerificationResult,
  SigningKeyAlgorithm,
} from '@aglit-ai/types';
import { createHash, createPublicKey, randomBytes, randomInt, randomUUID, verify } from 'crypto';
import { inject, singleton } from 'tsyringe';

import { FileStorageManager } from '../core/file-storage-manager';

const PRIVATE_IPV4_PREFIXES = ['10.', '127.', '169.254.', '192.168.'];

type StoredSession = RemoteClientSession & {
  tokenHash: string;
  location?: RemoteSessionLocation | null;
  signingPublicKey?: string | null;
  signingKeyAlgorithm?: SigningKeyAlgorithm | null;
};

type StoredChallenge = RemoteTwoFactorChallenge & {
  code: string | null;
};

interface PersistedState {
  version: number;
  sessions: Record<string, StoredSession>;
  challenges: Record<string, StoredChallenge>;
}

const STATE_VERSION = 1;
const STORAGE_DB = 'security/remoteAccess';
const STORAGE_KEY = 'twoFactorState';
const SESSION_LIFETIME_MS = Number.POSITIVE_INFINITY;
const CHALLENGE_LIFETIME_MS = 5 * 60 * 1000; // 5 minutes
const MAX_CHALLENGE_ATTEMPTS = 6;
const NONCE_LIFETIME_MS = 5 * 60 * 1000; // 5 minutes - nonces expire after this time
const NONCE_CLEANUP_INTERVAL_MS = 60 * 1000; // Clean up expired nonces every minute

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

  constructor(@inject('StorageManager') private readonly storageManager: FileStorageManager) {
    // Start periodic nonce cleanup
    this.nonceCleanupTimer = setInterval(() => {
      this.cleanupExpiredNonces();
    }, NONCE_CLEANUP_INTERVAL_MS);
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
    } = {}
  ): Promise<RemoteSessionSummary> {
    await this.ensureInitialized();
    await this.cleanupExpiredEntries();

    const normalizedEmail =
      typeof options.userEmail === 'string' && options.userEmail.trim().length > 0
        ? this.normalizeEmail(options.userEmail)
        : null;

    return this.buildSummarySnapshot(options.includeCodes === true, normalizedEmail);
  }

  subscribe(listener: (summary: RemoteSessionSummary) => void): () => void {
    this.summaryListeners.add(listener);
    return () => {
      this.summaryListeners.delete(listener);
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
    filterEmail?: string | null
  ): RemoteSessionSummary {
    const sessions = Array.from(this.sessions.values())
      .filter(session => session.status === 'active')
      .filter(session => (filterEmail ? session.userEmail === filterEmail : true))
      .map(session => this.toClientSession(session))
      .sort((a, b) => {
        const aTime = Date.parse(a.lastAccessedAt ?? a.createdAt);
        const bTime = Date.parse(b.lastAccessedAt ?? b.createdAt);
        return bTime - aTime;
      });

    const challenges = Array.from(this.challenges.values())
      .filter(challenge => challenge.status === 'pending')
      .filter(challenge => (filterEmail ? challenge.userEmail === filterEmail : true))
      .map(challenge => this.toChallenge(challenge, includeCodes))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

    return { sessions, challenges };
  }

  private emitSummaryUpdate(): void {
    if (!this.initialized || !this.summaryListeners.size) {
      return;
    }

    const snapshot = this.buildSummarySnapshot(false);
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
      if (session.tokenHash !== tokenHash) {
        continue;
      }
      if (session.userEmail !== normalizedEmail) {
        continue;
      }
      matched = session;
      break;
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

    matched.lastAccessedAt = nowIso;
    this.applyIpMetadata(matched, context.ipAddress);
    matched.userAgent = this.sanitizeUserAgent(context.userAgent) ?? matched.userAgent ?? null;
    matched.userAgentSummary =
      this.inferUserAgentSummary(matched.userAgent) ?? matched.userAgentSummary ?? null;
    matched.expiresAt = this.calculateSessionExpiry();

    this.markDirty();
    await this.persistState();
    this.emitSummaryUpdate();

    return { session: this.toClientSession(matched) };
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

    // Revoke any existing active sessions for the same device fingerprint
    for (const session of this.sessions.values()) {
      if (
        session.userEmail === normalizedEmail &&
        session.deviceFingerprint === challenge.deviceFingerprint &&
        session.status === 'active'
      ) {
        session.status = 'revoked';
        session.revokedAt = challenge.verifiedAt;
      }
    }

    const token = this.generateSessionToken();
    const sessionId = randomUUID();
    const nowIso = this.now();
    const summary = this.inferUserAgentSummary(context.userAgent) ?? challenge.userAgentSummary;
    const sanitizedUA = this.sanitizeUserAgent(context.userAgent) ?? challenge.userAgent ?? null;
    const normalizedIp = this.normalizeIpAddress(context.ipAddress ?? challenge.ipAddress ?? null);

    const location = this.lookupLocationForIp(normalizedIp);

    // Validate signing public key if provided
    let validatedSigningKey: string | null = null;
    let validatedKeyAlgorithm: SigningKeyAlgorithm | null = null;

    if (context.signingPublicKey) {
      const algorithm = context.signingKeyAlgorithm ?? 'Ed25519';
      if (this.isValidSigningPublicKey(context.signingPublicKey, algorithm)) {
        validatedSigningKey = context.signingPublicKey;
        validatedKeyAlgorithm = algorithm;
        console.log(
          `🔐 [RemoteSessionService] Registered ${algorithm} signing key for session ${sessionId}`
        );
      } else {
        console.warn(`⚠️ [RemoteSessionService] Invalid signing public key provided, ignoring`);
      }
    }

    const session: StoredSession = {
      sessionId,
      userEmail: normalizedEmail,
      deviceFingerprint: challenge.deviceFingerprint,
      deviceLabel: this.buildDeviceLabel(challenge.deviceLabel ?? summary),
      userAgent: sanitizedUA,
      userAgentSummary: summary ?? challenge.userAgentSummary ?? null,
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
    };

    this.applyIpMetadata(session, normalizedIp);

    this.sessions.set(session.sessionId, session);
    this.markDirty();
    await this.persistState();
    this.emitSummaryUpdate();

    return {
      success: true,
      sessionToken: token,
      session: this.toClientSession(session),
    };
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

    this.markDirty();
    await this.persistState();
    this.emitSummaryUpdate();
    return true;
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
   * Get a session by ID (for internal use by middleware).
   */
  async getSessionById(sessionId: string): Promise<RemoteClientSession | null> {
    await this.ensureInitialized();
    const session = this.sessions.get(sessionId);
    if (!session || session.status !== 'active') {
      return null;
    }
    return this.toClientSession(session);
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) {
      return;
    }

    const persisted = await this.storageManager.get<PersistedState>(STORAGE_DB, STORAGE_KEY);
    if (persisted) {
      if (persisted.sessions) {
        for (const session of Object.values(persisted.sessions)) {
          const normalizedEmail = this.normalizeEmail(session.userEmail);
          const coerced: StoredSession = {
            ...session,
            userEmail: normalizedEmail,
            status: session.status ?? (session.revokedAt ? 'revoked' : 'active'),
            lastAccessedAt: session.lastAccessedAt ?? session.createdAt ?? null,
            tokenHash: session.tokenHash,
          };
          const normalizedIp = this.normalizeIpAddress(coerced.ipAddress ?? null);
          coerced.ipAddress = normalizedIp ?? coerced.ipAddress ?? null;
          if (!coerced.location && coerced.ipAddress) {
            coerced.location = this.lookupLocationForIp(coerced.ipAddress);
          }
          this.sessions.set(coerced.sessionId, coerced);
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
          this.challenges.set(coerced.challengeId, coerced);
        }
      }
    }

    this.initialized = true;

    // Perform a cleanup on initial load
    await this.cleanupExpiredEntries();
  }

  private async cleanupExpiredEntries(): Promise<void> {
    let modified = false;
    const nowMs = Date.now();
    const nowIso = this.now();

    for (const session of this.sessions.values()) {
      if (session.status !== 'active') {
        continue;
      }
      if (session.expiresAt && Date.parse(session.expiresAt) <= nowMs) {
        session.status = 'expired';
        session.revokedAt = nowIso;
        modified = true;
      }
    }

    for (const challenge of this.challenges.values()) {
      if (challenge.status !== 'pending') {
        continue;
      }
      if (Date.parse(challenge.expiresAt) <= nowMs) {
        challenge.status = 'expired';
        challenge.code = null;
        modified = true;
      }
    }

    if (modified) {
      this.markDirty();
      await this.persistState();
      this.emitSummaryUpdate();
    }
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
    };

    for (const [sessionId, session] of this.sessions.entries()) {
      payload.sessions[sessionId] = { ...session };
    }

    for (const [challengeId, challenge] of this.challenges.entries()) {
      payload.challenges[challengeId] = { ...challenge };
    }

    await this.storageManager.put(STORAGE_DB, STORAGE_KEY, payload);
    this.stateDirty = false;
  }

  private toClientSession(session: StoredSession): RemoteClientSession {
    const { tokenHash: _tokenHash, ...clientSession } = session;
    return clientSession;
  }

  private toChallenge(challenge: StoredChallenge, includeCode: boolean): RemoteTwoFactorChallenge {
    return {
      ...challenge,
      code: includeCode ? challenge.code : null,
    };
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
