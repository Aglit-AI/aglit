import { isRemoteClientLeaseRevoked, markRemoteClientLeaseRevoked } from './remote-client-revocation-lease';
import { devicePairingContext, startDevicePairingServer, type DevicePairingBinding } from '@aglit-ai/crypto/remote-device-pairing';
import { signRemoteDeviceBootstrap } from './remote-device-identity';
import * as path from 'node:path';
import { RemoteRequestReplayGuard } from './remote-request-replay-guard';
import { ClientKeyUseRecorder, recordClientKeyAudit } from './client-key-audit';
import { closeRemoteResponses } from './live-remote-responses';
import { resolveSignInDeviceLabel } from './sign-in-device-label';
import { verifyRemoteRequestProof, type RemoteRequestProofContext } from '@aglit-ai/crypto';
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
import { DirtyStateWriter } from '../core/dirty-state-writer';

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
  /** The user agent deviceFingerprint was computed from. userAgent follows the latest request. */
  fingerprintUserAgent?: string | null;
  approvalIssuedAt?: number;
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
   * this immutable session record persisted to the shared store. Primitives are centralized in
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
  clientInstanceId?: string;
  code: string | null;
  pairingOnly?: boolean;
};

// Activity never grants or extends access. Credentials and expiry remain in PersistedState.
interface PersistedSessionActivity {
  version: 1;
  lastAccessedAt: string;
  ipAddress: string | null;
  userAgent: string | null;
  userAgentSummary: string | null;
}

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
const ACCOUNT_CUTOFF_DIGITS = 16;
const ACTIVITY_STORAGE_DB = 'security/remote-session-activity';
const SESSION_LIFETIME_MS = 100 * 365.25 * 24 * 60 * 60 * 1000; // 100 years
const SESSION_ACTIVITY_PERSIST_INTERVAL_MS = 15 * 1000; // 15 seconds
// Silent browser auth repair rotates the session token. Keep a small overlap so requests and
// signed media URLs created immediately before the repair are not rejected mid-stream while
// other tabs converge on the new credential.
const SESSION_TOKEN_ROTATION_GRACE_MS = 60 * 1000;
const MAX_PREVIOUS_SESSION_TOKEN_HASHES = 8;
const MAX_CONCURRENT_CLIENT_SESSIONS_PER_SIGNING_KEY = 8;
const CHALLENGE_LIFETIME_MS = 5 * 60 * 1000; // 5 minutes
const MAX_CHALLENGE_ATTEMPTS = 6;
const NONCE_CLEANUP_INTERVAL_MS = 60 * 1000; // Clean up expired nonces every minute
const ENCRYPTION_KEY_CACHE_TTL_MS = 5 * 60 * 1000; // cache derived keys for 5 minutes
const AES_GCM_NONCE_LENGTH = 12;
const AES_GCM_TAG_LENGTH = 16;
// Smaller replies are quick to open with the phone's own decryption.
const SEALED_REPLY_MIN_CHARS = 8 * 1024;
const ENCRYPTED_PAYLOAD_ALGORITHM = 'AES-256-GCM';

export const REMOTE_SESSION_COOKIE = 'aglit_remote_session';
export const REMOTE_SESSION_COOKIE_MAX_AGE_MS = Number.isFinite(SESSION_LIFETIME_MS)
  ? SESSION_LIFETIME_MS
  : null;

interface ChallengeContext {
  clientInstanceId?: string | null;
  userEmail: string;
  deviceFingerprint: string;
  deviceLabel?: string | null;
  userAgent?: string | null;
  userAgentSummary?: string | null;
  ipAddress?: string | null;
  location?: RemoteSessionLocation | null;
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
  identity: string;
  key: Buffer;
  expiresAt: number;
}

export class RemoteClientEnrollmentRevokedError extends Error {
  constructor() { super('Device was revoked; pair locally again'); }
}

@singleton()
export class RemoteSessionService {
  private sessions = new Map<string, StoredSession>();
  private challenges = new Map<string, StoredChallenge>();
  // PAKE state is one-use and memory-only. Restart requires a fresh exchange.
  // Broadcast probes can share a challenge; each transcript owns its exchange ID.
  private pairingExchanges = new Map<string, {
    exchangeId: string; challengeId: string; context: string; expiresAt: number;
    finish?: (message: string) => string;
  }>();
  private initialized = false;
  private initializationPromise: Promise<void> | null = null;
  private readonly stateWriter = new DirtyStateWriter(() => this.writeStateSnapshot());
  private activityPersistRunning = false;
  private readonly pendingActivity = new Map<string, PersistedSessionActivity>();
  private activityPersistTimer: ReturnType<typeof setTimeout> | null = null;
  private summaryListeners = new Set<(summary: RemoteSessionSummary) => void>();
  private revocationHandlers = new Set<(summary: RemoteSessionSummary) => void | Promise<void>>();
  private accountRevocationHandlers = new Set<(email: string, cutoffMs: number) => void | Promise<void>>();
  private readonly keyUses = new ClientKeyUseRecorder(() => this.storageManager?.userDataPath);

  // Request nonces are no longer persisted; the old directory is removed once.
  private legacyNonceDirectoryRemoved = false;
  private nonceCleanupTimer: ReturnType<typeof setInterval> | null = null;
  private encryptionKeyCache = new Map<string, EncryptionKeyCacheEntry>();
  /** Legacy persisted device index; never used to select a session encryption key. */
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
    context: SilentSessionCreationContext,
    locallyReapproved: boolean,
    approvalIssuedAt: number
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
        console.warn('⚠️ [RemoteSessionService] Invalid signing public key provided, rejecting');
      }
    }

    if (!validatedSigningKey) {
      return { success: false, reason: 'signing_key_invalid', message: 'A valid device signing key is required.' };
    }

    const accountCutoff = await this.readAccountCutoff(normalizedEmail);
    if (approvalIssuedAt <= accountCutoff) return { success: false, reason: 'challenge_revoked' };

    // Other browser clients (tabs, panes, viewers) that sign with the same enrolled key.
    const otherClientSessions: StoredSession[] = [];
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
      if (this.sessionApprovalTime(session) <= accountCutoff) {
        this.markSessionRevoked(session, 'account_cutoff');
        continue;
      }
      // Each browser client (account, user agent and client instance) owns its own
      // viewer session. A second client must not revoke or rotate the first one's
      // session, or the first Console sees this computer as unreachable. Only the
      // same client re-bootstrapping (below) may reuse or replace its session.
      if (!sameDeviceFingerprint) {
        otherClientSessions.push(session);
        continue;
      }
      // An earlier session may still be marked active after another process revoked it.
      // Fresh code approval needs a new session in that case. The old grant stays revoked.
      const staleApproval = locallyReapproved && (await this.isKeyRevoked(session) ||
        isRemoteClientLeaseRevoked(this.storageManager.userDataPath, session.sessionId));
      if (!staleApproval && sameDeviceFingerprint && sameSigningIdentity && sameEncryptionIdentity) {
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

        const devFp = session.deviceFingerprint;
        const serverEncryptionKeys = {
          publicKey: session.encryptionServerPublicKey,
          privateKey: session.encryptionServerPrivateKey,
        };
        const reusedToken = this.rotateStoredSessionToken(session, nowIso);
        // An enrolled client's fingerprint was computed from this user agent, so this also fills in
        // sessions stored before the field existed. A pairing code can be entered from another one.
        if (!locallyReapproved) session.fingerprintUserAgent = this.sanitizeUserAgent(context.userAgent);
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
            oldClientPub: incomingEncryptionKeyFingerprint,
            newClientPub: incomingEncryptionKeyFingerprint,
            reusedServerKeys: true,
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
      // Never rebind a token/signing identity to new ECDH material. New keys require a new session.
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
    // Bound how many concurrent clients one enrolled key keeps: the least recently
    // used beyond the limit end, never the client that is signing in now.
    otherClientSessions
      .sort((a, b) => (Date.parse(b.lastAccessedAt ?? '') || 0) - (Date.parse(a.lastAccessedAt ?? '') || 0))
      .slice(MAX_CONCURRENT_CLIENT_SESSIONS_PER_SIGNING_KEY - 1)
      .forEach(session => this.markSessionRevoked(session, 'client_session_limit'));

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
      fingerprintUserAgent: sanitizedUA,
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
      approvalIssuedAt,
      signingPublicKey: validatedSigningKey,
      signingKeyAlgorithm: validatedKeyAlgorithm,
      encryptionPublicKey: context.encryptionPublicKey,
      encryptionServerPublicKey: serverEncryptionKeys.publicKey,
      encryptionServerPrivateKey: serverEncryptionKeys.privateKey,
      encryptionKeyAlgorithm,
    };

    this.applyIpMetadata(session, normalizedIp);
    this.sessions.set(session.sessionId, session);
    recordClientKeyAudit(this.storageManager.userDataPath, { event: 'enrolled', email: normalizedEmail,
      signingPublicKey: validatedSigningKey, sessionId, deviceLabel: session.deviceLabel ?? null,
      ipAddress: session.ipAddress ?? null, userAgentSummary: session.userAgentSummary ?? null });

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
   * Whether this is the client instance the session was created for. A phone's native code and
   * its web view share one instance and one session but send different user agents, so the
   * latest user agent alone would refuse the client's own session.
   */
  isOriginalClientInstance(sessionId: string, clientInstanceId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    return [session.fingerprintUserAgent, session.userAgent].some(userAgent =>
      this.computeDeviceFingerprint(session.userEmail, userAgent, clientInstanceId) === session.deviceFingerprint);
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

    let summary: RemoteSessionSummary;
    if (options.refreshFromStorage) {
      const persisted = await this.storageManager.get<PersistedState>(STORAGE_DB, STORAGE_KEY);
      const snapshot = this.coercePersistedState(persisted);
      summary = this.buildSummarySnapshot(options.includeCodes === true, normalizedEmail, snapshot);
    } else {
      summary = this.buildSummarySnapshot(options.includeCodes === true, normalizedEmail);
    }
    return this.applySummaryRevocations(summary);
  }

  async readStoredSummary(options: { includeCodes?: boolean } = {}): Promise<RemoteSessionSummary> {
    const persisted = await this.storageManager.get<PersistedState>(STORAGE_DB, STORAGE_KEY);
    const snapshot = this.coercePersistedState(persisted);
    const now = Date.now();
    return this.applySummaryRevocations(this.buildSummarySnapshot(options.includeCodes === true, null, {
      sessions: snapshot.sessions.filter(session => !session.expiresAt || Date.parse(session.expiresAt) > now),
      challenges: snapshot.challenges.filter(challenge => Date.parse(challenge.expiresAt) > now),
    }));
  }

  private async applySummaryRevocations(summary: RemoteSessionSummary): Promise<RemoteSessionSummary> {
    for (const session of summary.sessions) {
      if (session.status === 'active' && await this.isKeyRevoked(session)) session.status = 'revoked';
    }
    return summary;
  }

  /** Identity lookup for a request already admitted by encrypted-session middleware. */
  getAdmittedSessionEmail(sessionId: string): string | undefined {
    const session = this.sessions.get(sessionId);
    return session?.status === 'active' ? session.userEmail : undefined;
  }

  /** The original desktop approval window can be notified by a different API process. */
  async readApprovalChallenges(): Promise<RemoteSessionSummary['challenges']> {
    await this.ensureInitialized();
    const persisted = await this.storageManager.get<PersistedState>(STORAGE_DB, STORAGE_KEY);
    const snapshot = this.coercePersistedState(persisted);
    return this.buildSummarySnapshot(true, null, snapshot).challenges;
  }

  /** Committed remote-access changes from any runtime process (internal invalidation only;
   * readers still go through readApprovalChallenges). */
  subscribeCommittedChanges(listener: () => void): Promise<() => void> {
    return this.storageManager.subscribeNamespace(STORAGE_DB, listener);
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

  /** Access cleanup must finish before a revocation is acknowledged. */
  onClientRevoked(handler: (summary: RemoteSessionSummary) => void | Promise<void>): () => void {
    this.revocationHandlers.add(handler);
    return () => { this.revocationHandlers.delete(handler); };
  }

  private async finishRevocation(): Promise<void> {
    const summary = this.buildSummarySnapshot(false);
    // A failed stream close must not prevent the other transports from closing.
    // Snapshot listeners because a successful close may unregister its handler.
    const cleanup = await Promise.allSettled(
      [...this.revocationHandlers].map(async handler => handler(summary))
    );
    this.emitSummaryUpdate();
    const failed = cleanup.find(result => result.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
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

    if (matched.status === 'revoked' || await this.isSessionRevoked(matched)) {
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
    this.keyUses.note(matched);
    this.applyIpMetadata(matched, context.ipAddress);
    matched.userAgent = this.sanitizeUserAgent(context.userAgent) ?? matched.userAgent ?? null;
    matched.userAgentSummary =
      this.inferUserAgentSummary(matched.userAgent) ?? matched.userAgentSummary ?? null;
    matched.expiresAt = matched.expiresAt ?? this.calculateSessionExpiry();

    if (this.shouldPersistSessionActivity(previousActivity, matched, nowMs)) {
      // Only security changes dirty the credential snapshot. Routine activity
      // writes one small session row instead of rewriting every stored credential.
      if (previousActivity.expiresAt !== matched.expiresAt) {
        this.markDirty();
        await this.persistState();
        this.emitSummaryUpdate();
      } else this.scheduleActivityPersistence(matched);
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

    if (matched.status === 'revoked' || await this.isSessionRevoked(matched)) {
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
    this.keyUses.note(matched);
    this.applyIpMetadata(matched, context.ipAddress);
    matched.userAgent = this.sanitizeUserAgent(context.userAgent) ?? matched.userAgent ?? null;
    matched.userAgentSummary =
      this.inferUserAgentSummary(matched.userAgent) ?? matched.userAgentSummary ?? null;
    matched.expiresAt = matched.expiresAt ?? this.calculateSessionExpiry();

    if (this.shouldPersistSessionActivity(previousActivity, matched, nowMs)) {
      // Only security changes dirty the credential snapshot. Routine activity
      // writes one small session row instead of rewriting every stored credential.
      if (previousActivity.expiresAt !== matched.expiresAt) {
        this.markDirty();
        await this.persistState();
        this.emitSummaryUpdate();
      } else this.scheduleActivityPersistence(matched);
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

    if (matched.status === 'revoked' || await this.isSessionRevoked(matched)) {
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
    this.keyUses.note(matched);
    this.applyIpMetadata(matched, context.ipAddress);
    matched.userAgent = this.sanitizeUserAgent(context.userAgent) ?? matched.userAgent ?? null;
    matched.userAgentSummary =
      this.inferUserAgentSummary(matched.userAgent) ?? matched.userAgentSummary ?? null;
    matched.expiresAt = matched.expiresAt ?? this.calculateSessionExpiry();

    if (this.shouldPersistSessionActivity(previousActivity, matched, nowMs)) {
      // Only security changes dirty the credential snapshot. Routine activity
      // writes one small session row instead of rewriting every stored credential.
      if (previousActivity.expiresAt !== matched.expiresAt) {
        this.markDirty();
        await this.persistState();
        this.emitSummaryUpdate();
      } else this.scheduleActivityPersistence(matched);
    }

    return { session: this.toClientSession(matched) };
  }

  // A member can already be waiting for approval without having an active session.
  hasPendingClientApproval(otherThan?: string): boolean {
    const now = Date.now();
    for (const challenge of this.challenges.values()) {
      if (challenge.status === 'pending' && challenge.userEmail !== otherThan &&
          Date.parse(challenge.expiresAt) > now) return true;
    }
    return false;
  }

  async hasActiveClientSessions(otherThan?: string): Promise<boolean> {
    await this.ensureInitialized();
    const now = Date.now();
    for (const session of this.sessions.values()) {
      if (session.userEmail !== otherThan && session.status === 'active' &&
          (!session.expiresAt || !(Date.parse(session.expiresAt) <= now))) return true;
    }
    return false;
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
    _context: SignatureSessionContext
  ): Promise<{ session: RemoteClientSession | null; reason?: RemoteSessionFailureReason }> {
    // A signature detached from a valid session token is not a session credential.
    // Recover through the authenticated, identity-verified /auth bootstrap instead.
    return { session: null, reason: 'signature_required' };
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
    const sanitizedUA = this.sanitizeUserAgent(context.userAgent);

    const clientInstanceId = context.clientInstanceId?.trim() || undefined;
    const matching = Array.from(this.challenges.values()).filter(challenge =>
      challenge.userEmail === normalizedEmail && challenge.status === 'pending' &&
      ((clientInstanceId && challenge.clientInstanceId === clientInstanceId) ||
        challenge.deviceFingerprint === context.deviceFingerprint)
    ).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    const previous = matching[0];
    const label = resolveSignInDeviceLabel({
      deviceLabel: context.deviceLabel,
      userAgent: sanitizedUA ?? previous?.userAgent,
      userAgentSummary: summary ?? previous?.userAgentSummary,
    }, previous?.deviceLabel) ?? '';
    const pending = options.reset === true ? undefined : previous;
    const nowIso = this.now();
    // Keep one existing code and its expiry/attempt budget. Only an explicit
    // resend replaces it; reconnects do not create additional approvals.
    for (const duplicate of matching) {
      if (duplicate === pending) continue;
      duplicate.status = 'revoked';
      duplicate.revokedAt = nowIso;
      duplicate.code = null;
      for (const [id, exchange] of this.pairingExchanges) {
        if (exchange.challengeId === duplicate.challengeId) this.pairingExchanges.delete(id);
      }
    }

    if (pending) {
      pending.clientInstanceId = clientInstanceId ?? pending.clientInstanceId;
      pending.deviceLabel = label;
      pending.ipAddress = context.ipAddress ?? pending.ipAddress ?? null;
      pending.location = context.location ?? pending.location ?? null;
      pending.userAgent = sanitizedUA ?? pending.userAgent ?? null;
      pending.userAgentSummary = summary ?? pending.userAgentSummary ?? null;
      this.markDirty();
      await this.persistState();
      this.emitSummaryUpdate();
      return this.toChallenge(pending, false);
    }

    const challenge: StoredChallenge = {
      clientInstanceId,
      challengeId: randomUUID(),
      userEmail: normalizedEmail,
      deviceFingerprint: context.deviceFingerprint,
      deviceLabel: label,
      userAgent: sanitizedUA ?? null,
      userAgentSummary: summary ?? null,
      ipAddress: context.ipAddress ?? null,
      location: context.location ?? null,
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

  async beginDevicePairing(binding: DevicePairingBinding, message: string, userAgent?: string | null) {
    await this.ensureInitialized();
    await this.cleanupExpiredEntries();
    for (const [id, exchange] of this.pairingExchanges) if (exchange.expiresAt <= Date.now()) this.pairingExchanges.delete(id);
    const context = devicePairingContext(binding);
    const challenge = this.challenges.get(binding.challengeId);
    const expiresAt = challenge ? Date.parse(challenge.expiresAt) : NaN;
    if (!Number.isFinite(expiresAt) || !challenge || challenge.userEmail !== binding.authenticatedEmail ||
        (challenge.clientInstanceId ? challenge.clientInstanceId !== binding.clientInstanceId : challenge.deviceFingerprint !== this.computeDeviceFingerprint(binding.authenticatedEmail, userAgent, binding.clientInstanceId)) ||
        challenge.status !== 'pending' || !challenge.code ||
        expiresAt <= Date.now() || challenge.attempts >= MAX_CHALLENGE_ATTEMPTS) {
      throw new Error('Device pairing challenge unavailable; request a new code.');
    }
    // A compromised identity relay must not multiply guesses by inventing new
    // client fingerprints/challenges. Atomic local claims also survive restarts.
    const budget = new RemoteRequestReplayGuard(path.join(this.storageManager.userDataPath, 'security', 'pairing-account-budget'));
    await budget.cleanup();
    const window = Math.floor(Date.now() / CHALLENGE_LIFETIME_MS);
    let admitted = false;
    for (let slot = 0; slot < MAX_CHALLENGE_ATTEMPTS; slot++) {
      if (await budget.claim(binding.authenticatedEmail, `${window}:${slot}`, (window + 1) * CHALLENGE_LIFETIME_MS)) {
        admitted = true; break;
      }
    }
    if (!admitted || challenge.status !== 'pending') throw new Error('Pairing attempt limit reached; try again later');
    // Count every server response, including abandoned/wrong-code attempts. An
    // attacker cannot obtain unlimited password guesses by skipping the finish.
    challenge.attempts += 1;
    challenge.lastAttemptAt = this.now();
    challenge.pairingOnly = true;
    const exchange = { exchangeId: randomUUID(), challengeId: binding.challengeId, context, expiresAt,
      finish: undefined as ((message: string) => string) | undefined };
    this.pairingExchanges.set(exchange.exchangeId, exchange);
    this.markDirty();
    await this.persistState();
    const protocol = await startDevicePairingServer(challenge.code, binding, message);
    if (this.pairingExchanges.get(exchange.exchangeId) !== exchange || challenge.status !== 'pending' ||
        exchange.expiresAt <= Date.now()) throw new Error('Device pairing exchange expired or superseded.');
    exchange.finish = protocol.finish;
    return { version: 1 as const, exchangeId: exchange.exchangeId, message: protocol.message };
  }

  async finishDevicePairing(binding: DevicePairingBinding, exchangeId: string, message: string,
    context: { userAgent?: string | null; ipAddress?: string | null; signingKeyAlgorithm?: SigningKeyAlgorithm | null }) {
    await this.ensureInitialized();
    const exchange = this.pairingExchanges.get(exchangeId);
    const challenge = this.challenges.get(binding.challengeId);
    if (!exchange || exchange.challengeId !== binding.challengeId) throw new Error('Device pairing exchange unavailable.');
    // Consume before verification/minting, including failed proofs and races.
    this.pairingExchanges.delete(exchangeId);
    if (!exchange.finish || exchange.context !== devicePairingContext(binding) || exchange.expiresAt <= Date.now() ||
        !challenge || challenge.status !== 'pending' || !challenge.code ||
        challenge.userEmail !== binding.authenticatedEmail ||
        (challenge.clientInstanceId ? challenge.clientInstanceId !== binding.clientInstanceId : challenge.deviceFingerprint !== this.computeDeviceFingerprint(binding.authenticatedEmail, context.userAgent, binding.clientInstanceId))) {
      throw new Error('Device pairing verification failed.');
    }
    const pairingKey = exchange.finish(message);
    challenge.status = 'verified';
    challenge.verifiedAt = this.now();
    challenge.code = null;
    this.markDirty();
    const result = await this.mintLocallyApprovedSession({ userEmail: binding.authenticatedEmail,
      deviceFingerprint: challenge.deviceFingerprint, deviceLabel: challenge.deviceLabel,
      userAgent: context.userAgent, ipAddress: context.ipAddress,
      signingPublicKey: binding.clientSigningPublicKey, signingKeyAlgorithm: context.signingKeyAlgorithm,
      encryptionPublicKey: binding.clientEncryptionPublicKey, encryptionKeyAlgorithm: 'ECDH-P256' }, challenge.createdAt);
    return { ...result, pairingKey, pairingExchangeId: exchangeId };
  }

  private async mintLocallyApprovedSession(context: SilentSessionCreationContext, challengeCreatedAt: string) {
    const approvalIssuedAt = Date.parse(challengeCreatedAt);
    const key = this.enrollmentRevocationKey(context.userEmail, context.signingPublicKey ?? '');
    const challengePredatesRevocation = async () => {
      const revocation = await this.storageManager.get<{ revokedAt: number; receivedAt?: number }>(STORAGE_DB, key);
      return revocation && Date.parse(challengeCreatedAt) <= (revocation.receivedAt ?? revocation.revokedAt);
    };
    if (await challengePredatesRevocation()) {
      throw new Error('Device was revoked; request a new local pairing code');
    }
    const result = await this.mintSession(context, true, approvalIssuedAt);
    if (await challengePredatesRevocation()) {
      if (result.session) await this.revokeMintedSession(result.session.sessionId);
      throw new Error('Device was revoked; request a new local pairing code');
    }
    return this.checkRestoredAccountAccess(context.userEmail, approvalIssuedAt, result);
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

    // Once PAKE starts, never accept a relay-visible plaintext-code downgrade.
    if (challenge.pairingOnly) return { success: false, reason: 'invalid_code', message: 'Complete device pairing or request a new code.' };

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
    return this.mintLocallyApprovedSession({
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
    }, challenge.createdAt);
  }

  /** A carried certificate cannot mint a new session for a revoked key. */
  async createSessionForEnrolledDevice(
    context: SilentSessionCreationContext,
    enrollmentIssuedAt: number,
    locallyIssued = false
  ): Promise<RemoteChallengeVerificationResult> {
    await this.ensureInitialized();
    if (!Number.isSafeInteger(enrollmentIssuedAt)) throw new Error('Invalid enrollment time');
    if (enrollmentIssuedAt <= await this.readAccountCutoff(context.userEmail)) {
      return { success: false, reason: 'challenge_revoked' };
    }
    const key = this.enrollmentRevocationKey(context.userEmail, context.signingPublicKey ?? '');
    type Revocation = { revokedAt: number; receivedAt?: number; reapprovedAt?: number };
    // A key paired again here with its local code after the revocation stays trusted for
    // certificates this computer issued since then, even after sign-out ended that session.
    const reapproved = (record: Revocation) => locallyIssued && record.reapprovedAt !== undefined &&
      record.reapprovedAt > (record.receivedAt ?? record.revokedAt) && enrollmentIssuedAt >= record.reapprovedAt;
    const revoked = await this.storageManager.get<Revocation>(STORAGE_DB, key);
    if (revoked && !reapproved(revoked)) {
      if (!locallyIssued) throw new RemoteClientEnrollmentRevokedError();
      const result = await this.resumeLocallyReapprovedSession(context, enrollmentIssuedAt, revoked.receivedAt ?? revoked.revokedAt);
      return this.checkRestoredAccountAccess(context.userEmail, enrollmentIssuedAt, result);
    }
    await this.cleanupExpiredEntries();
    const result = await this.mintSession(context, false, enrollmentIssuedAt);
    const after = await this.storageManager.get<Revocation>(STORAGE_DB, key);
    if (after && !reapproved(after)) {
      if (result.session) await this.revokeMintedSession(result.session.sessionId);
      throw new RemoteClientEnrollmentRevokedError();
    }
    return this.checkRestoredAccountAccess(context.userEmail, enrollmentIssuedAt, result);
  }

  private async resumeLocallyReapprovedSession(
    context: SilentSessionCreationContext, enrollmentIssuedAt: number, revokedAt: number
  ): Promise<RemoteChallengeVerificationResult> {
    // Fresh local pairing can create an active session after a revocation. The
    // certificate must come from this device and cover that exact approved session.
    // Keep the tombstone to reject earlier grants and all peer-issued grants.
    await this.refreshSessionsFromStorage();
    const account = this.normalizeEmail(context.userEmail);
    const session = [...this.sessions.values()].find(candidate => {
      const createdAt = Date.parse(candidate.createdAt);
      return candidate.status === 'active' && (candidate.expiresAt === null || Date.parse(candidate.expiresAt) > Date.now()) &&
        createdAt > revokedAt && enrollmentIssuedAt >= createdAt &&
        candidate.userEmail === account && candidate.deviceFingerprint === context.deviceFingerprint &&
        candidate.signingPublicKey === context.signingPublicKey &&
        candidate.signingKeyAlgorithm === context.signingKeyAlgorithm &&
        candidate.encryptionPublicKey === context.encryptionPublicKey &&
        candidate.encryptionServerPublicKey && candidate.encryptionServerPrivateKey;
    });
    const leaseRevoked = (sessionId: string) =>
      isRemoteClientLeaseRevoked(this.storageManager.userDataPath, sessionId);
    if (!session || leaseRevoked(session.sessionId)) throw new RemoteClientEnrollmentRevokedError();
    if (await this.isAccountSessionRevoked(session)) return { success: false, reason: 'challenge_revoked' };
    const token = await this.rotateSessionToken(session.sessionId);
    if (await this.isAccountSessionRevoked(session)) return { success: false, reason: 'challenge_revoked' };
    if (!token || this.sessions.get(session.sessionId)?.status !== 'active' ||
        await this.isKeyRevoked(session) || leaseRevoked(session.sessionId)) {
      throw new RemoteClientEnrollmentRevokedError();
    }
    return {
      success: true,
      sessionToken: token,
      session: this.toClientSession(session),
      signingKeyRegistered: true,
      encryptionKeyRegistered: true,
      serverEncryptionPublicKey: session.encryptionServerPublicKey ?? undefined,
    };
  }

  private enrollmentRevocationKey(email: string, signingPublicKey: string): string {
    return 'enrollment-revocation:' + createHash('sha256')
      .update(JSON.stringify([this.normalizeEmail(email), signingPublicKey])).digest('hex');
  }

  private accountCutoffPrefix(email: string): string {
    return 'account-removal-cutoff:' + createHash('sha256').update(this.normalizeEmail(email)).digest('hex') + ':';
  }

  private async readAccountCutoff(email: string): Promise<number> {
    const prefix = this.accountCutoffPrefix(email);
    const [latest] = await this.storageManager.listLatestGroup(STORAGE_DB, prefix, prefix.length + ACCOUNT_CUTOFF_DIGITS);
    if (!latest) return 0;
    const cutoff = Number(latest.slice(prefix.length));
    if (!Number.isSafeInteger(cutoff) || cutoff <= 0) throw new Error('Invalid stored account revocation');
    return cutoff;
  }

  private sessionApprovalTime(session: RemoteClientSession & { approvalIssuedAt?: number }): number {
    const createdAt = Date.parse(session.createdAt);
    const approval = Math.min(createdAt, session.approvalIssuedAt ?? createdAt);
    return Number.isSafeInteger(approval) ? approval : 0;
  }

  private async isAccountSessionRevoked(session: RemoteClientSession & { approvalIssuedAt?: number }): Promise<boolean> {
    return this.sessionApprovalTime(session) <= await this.readAccountCutoff(session.userEmail);
  }

  private async isSessionRevoked(session: StoredSession): Promise<boolean> {
    return await this.isKeyRevoked(session) || await this.isAccountSessionRevoked(session);
  }

  private async checkRestoredAccountAccess(email: string, approvalIssuedAt: number,
    result: RemoteChallengeVerificationResult): Promise<RemoteChallengeVerificationResult> {
    if (!result.session) return result;
    const session = this.sessions.get(result.session.sessionId);
    if (!session || session.status !== 'active') return { success: false, reason: 'challenge_revoked' };
    const cutoff = await this.readAccountCutoff(email);
    if (this.sessionApprovalTime(session) <= cutoff) {
      await this.revokeMintedSession(session.sessionId, 'account_cutoff');
      return { success: false, reason: 'challenge_revoked' };
    }
    return approvalIssuedAt <= cutoff ? { success: false, reason: 'challenge_revoked' } : result;
  }

  /** A new local action must advance even a faster peer's previous timestamp. */
  async nextRevocationTimestamp(userEmail: string, signingPublicKey: string): Promise<number> {
    const previous = await this.storageManager.get<{ revokedAt: number }>(STORAGE_DB,
      this.enrollmentRevocationKey(userEmail, signingPublicKey));
    return Math.max(Date.now(), (previous?.revokedAt ?? 0) + 1);
  }

  private async isKeyRevoked(session: RemoteClientSession): Promise<boolean> {
    if (!session.signingPublicKey) return false;
    const revoked = await this.storageManager.get<{ revokedAt: number; receivedAt?: number }>(STORAGE_DB,
      this.enrollmentRevocationKey(session.userEmail, session.signingPublicKey));
    return !!revoked && Date.parse(session.createdAt) <= (revoked.receivedAt ?? revoked.revokedAt);
  }

  /**
   * Turning Anywhere Access off keeps keys trusted (a chosen sign-out revokes them
   * instead). A key revoked earlier whose session was paired again here with the local
   * code keeps that approval, so the certificate this computer issued restores it when
   * access is back on, without another code.
   * Any newer revocation of the key replaces the record and needs the code again.
   */
  private async keepLocalReapproval(session: StoredSession): Promise<void> {
    if (!session.signingPublicKey) return;
    const key = this.enrollmentRevocationKey(session.userEmail, session.signingPublicKey);
    const revoked = await this.storageManager.get<{ revokedAt: number; receivedAt?: number; reapprovedAt?: number }>(STORAGE_DB, key);
    const createdAt = Date.parse(session.createdAt);
    if (!revoked || !(createdAt > (revoked.receivedAt ?? revoked.revokedAt)) || (revoked.reapprovedAt ?? 0) >= createdAt) return;
    await this.storageManager.put(STORAGE_DB, key, { ...revoked, reapprovedAt: createdAt });
  }

  private async revokeClientEnrollment(session: StoredSession): Promise<void> {
    markRemoteClientLeaseRevoked(this.storageManager.userDataPath, session.sessionId);
    if (session.signingPublicKey) await this.storageManager.put(STORAGE_DB,
      this.enrollmentRevocationKey(session.userEmail, session.signingPublicKey), { revokedAt: Date.now() });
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

    if (session.signingPublicKey) {
      await this.revokeClientKey(normalizedEmail, session.signingPublicKey,
        await this.nextRevocationTimestamp(normalizedEmail, session.signingPublicKey));
    } else {
      await this.revokeMintedSession(sessionId);
    }
    return true;
  }

  private async revokeMintedSession(sessionId: string, by = 'local'): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.markSessionRevoked(session, by);
    this.markDirty();
    await this.persistState();
    await this.finishRevocation();
  }

  private markSessionRevoked(session: StoredSession, by: string): void {
    if (session.status !== 'revoked') this.auditRevoked(session, by);
    markRemoteClientLeaseRevoked(this.storageManager.userDataPath, session.sessionId);
    session.status = 'revoked';
    session.revokedAt = this.now();
    this.clearNoncesForSession(session.sessionId);
    this.clearEncryptionKeyForSession(session.sessionId);
  }

  /** Revoke the device identity, including every token and pending pairing for it.
   * Tombstones outlive session expiry so carried enrollment cannot restore trust. */
  async revokeClientKey(userEmail: string, signingPublicKey: string, revokedAt: number, by = 'local'): Promise<void> {
    await this.ensureInitialized();
    const email = this.normalizeEmail(userEmail);
    if (!email || !signingPublicKey || !Number.isSafeInteger(revokedAt) || revokedAt <= 0 || revokedAt > Date.now() + 30000)
      throw new Error('Invalid device revocation');
    const key = this.enrollmentRevocationKey(email, signingPublicKey);
    const previous = await this.storageManager.get<{ revokedAt: number; receivedAt?: number }>(STORAGE_DB, key);
    const cutoff = Math.max(previous?.revokedAt ?? 0, revokedAt);
    const fresh = !previous || revokedAt > previous.revokedAt;
    const receivedAt = fresh ? Date.now() : previous.receivedAt ?? previous.revokedAt;
    if (fresh) await this.storageManager.put(STORAGE_DB, key, { revokedAt: cutoff, receivedAt });
    let modified = fresh;
    const fingerprints = new Set<string>();
    for (const candidate of this.sessions.values()) {
      if (candidate.userEmail !== email || candidate.signingPublicKey !== signingPublicKey ||
          (!fresh && Date.parse(candidate.createdAt) > receivedAt)) continue;
      markRemoteClientLeaseRevoked(this.storageManager.userDataPath, candidate.sessionId);
      fingerprints.add(candidate.deviceFingerprint);
      if (candidate.status !== 'revoked') { modified = true; this.auditRevoked(candidate, by); }
      candidate.status = 'revoked';
      candidate.revokedAt = new Date(receivedAt).toISOString();
      this.clearNoncesForSession(candidate.sessionId);
      this.clearEncryptionKeyForSession(candidate.sessionId);
    }
    for (const exchange of this.pairingExchanges.values()) {
      const binding = JSON.parse(exchange.context) as string[];
      const challenge = this.challenges.get(exchange.challengeId);
      if (binding[2] === email && binding[5] === signingPublicKey && challenge &&
          (fresh || Date.parse(challenge.createdAt) <= receivedAt)) fingerprints.add(challenge.deviceFingerprint);
    }
    for (const fingerprint of fingerprints) if (this.deviceKeys.delete(fingerprint)) modified = true;
    for (const challenge of this.challenges.values()) {
      if (challenge.userEmail !== email || !fingerprints.has(challenge.deviceFingerprint) ||
          challenge.status !== 'pending' || (!fresh && Date.parse(challenge.createdAt) > receivedAt)) continue;
      modified = true;
      challenge.status = 'revoked';
      challenge.revokedAt = new Date(receivedAt).toISOString();
      challenge.code = null;
      for (const [id, exchange] of this.pairingExchanges) {
        if (exchange.challengeId === challenge.challengeId) this.pairingExchanges.delete(id);
      }
    }
    if (modified) {
      this.markDirty();
      await this.persistState();
    }
    await this.finishRevocation();
  }

  private auditRevoked(session: StoredSession, by: string): void {
    this.keyUses.forget(session.sessionId);
    recordClientKeyAudit(this.storageManager.userDataPath, { event: 'revoked', email: session.userEmail,
      signingPublicKey: session.signingPublicKey, sessionId: session.sessionId, by,
      createdAt: session.createdAt, lastAccessedAt: session.lastAccessedAt ?? null,
      deviceLabel: session.deviceLabel ?? null, ipAddress: session.ipAddress ?? null });
  }

  /** Fires when account access is revoked through a cutoff (for example team removal). */
  onAccountRevoked(handler: (email: string, cutoffMs: number) => void | Promise<void>): () => void {
    this.accountRevocationHandlers.add(handler);
    return () => { this.accountRevocationHandlers.delete(handler); };
  }

  /**
   * Revoke sessions and pending challenges for this account at or before the cutoff,
   * then end its open responses and live streams. Never used for this computer's owner.
   */
  async revokeAccount(userEmail: string, cutoffMs: number, by: string): Promise<number> {
    await this.ensureInitialized();
    const email = this.normalizeEmail(userEmail);
    if (!email || !Number.isSafeInteger(cutoffMs) || cutoffMs <= 0) throw new Error('Invalid account revocation');
    const cutoffKey = this.accountCutoffPrefix(email) + String(cutoffMs).padStart(ACCOUNT_CUTOFF_DIGITS, '0');
    await this.storageManager.put(STORAGE_DB, cutoffKey, true);
    cutoffMs = Math.max(cutoffMs, await this.readAccountCutoff(email));
    await this.refreshSessionsFromStorage(true);
    let revokedSessions = 0;
    let revokedChallenges = 0;
    let modified = false;
    const revokedFingerprints = new Set<string>();
    const remainingFingerprints = new Set<string>();
    for (const session of this.sessions.values()) {
      if (session.userEmail !== email || session.status === 'revoked') continue;
      if (this.sessionApprovalTime(session) > cutoffMs) {
        remainingFingerprints.add(session.deviceFingerprint);
        continue;
      }
      this.markSessionRevoked(session, by);
      revokedFingerprints.add(session.deviceFingerprint);
      revokedSessions += 1;
      modified = true;
    }
    for (const fingerprint of revokedFingerprints) {
      if (!remainingFingerprints.has(fingerprint)) this.deviceKeys.delete(fingerprint);
    }
    for (const challenge of this.challenges.values()) {
      if (challenge.userEmail !== email || challenge.status !== 'pending' || Date.parse(challenge.createdAt) > cutoffMs) continue;
      challenge.status = 'revoked';
      revokedChallenges += 1;
      challenge.revokedAt = this.now();
      challenge.code = null;
      for (const [id, exchange] of this.pairingExchanges) {
        if (exchange.challengeId === challenge.challengeId) this.pairingExchanges.delete(id);
      }
      modified = true;
    }
    if (modified) this.markDirty();
    const audit = { email, by, cutoff: new Date(cutoffMs).toISOString(), sessions: revokedSessions };
    // The cutoff is already durable. Close live transports even if saving the
    // updated session snapshot fails. A failed attempt must still be retried.
    const responses = closeRemoteResponses(email, cutoffMs);
    const cleanup = await Promise.allSettled([
      this.persistState().then(() => {
        recordClientKeyAudit(this.storageManager.userDataPath, { event: 'account_revoked', ...audit });
      }),
      this.finishRevocation(),
      ...[...this.accountRevocationHandlers].map(async handler => handler(email, cutoffMs)),
    ]);
    const failed = cleanup.find(result => result.status === 'rejected');
    // Handler completion is a local observation, independent of the last frame
    // actually delivered to a peer.
    recordClientKeyAudit(this.storageManager.userDataPath, {
      event: 'account_cleanup', ...audit, challenges: revokedChallenges, responses: responses.closed,
      outcome: failed || responses.failed ? 'failed' : 'completed',
    });
    if (failed?.status === 'rejected') throw failed.reason;
    if (responses.failed) throw new Error('Remote response cleanup incomplete');
    return revokedSessions;
  }

  /**
   * Rotate the session token for an active session.
   * Generates a new token, updates the stored hash, persists, and returns the new plain token.
   * Used when a session is found by device fingerprint or signature and needs a fresh token.
   */
  async rotateSessionToken(sessionId: string): Promise<string | null> {
    await this.ensureInitialized();

    const session = this.sessions.get(sessionId);
    if (!session || session.status !== 'active' || await this.isSessionRevoked(session)) {
      return null;
    }

    const newToken = this.rotateStoredSessionToken(session);

    this.markDirty();
    await this.persistState();
    return newToken;
  }

  /**
   * Revoke all active sessions and cancel pending challenges.
   * Turning Anywhere Access off only ends sessions: it leaves no per-key
   * revocation, so turning it back on restores devices as if access had never
   * been off. While it is off, enrollment restore is already refused.
   */
  async revokeAllSessions(by = 'revoke_all'): Promise<RemoteSessionSummary> {
    await this.ensureInitialized();
    await this.cleanupExpiredEntries();

    const now = this.now();
    let modified = false;
    const keepKeysTrusted = by === 'anywhere_access_disabled';

    for (const session of this.sessions.values()) {
      if (session.status === 'active') {
        this.auditRevoked(session, by);
        if (keepKeysTrusted) {
          await this.keepLocalReapproval(session);
          markRemoteClientLeaseRevoked(this.storageManager.userDataPath, session.sessionId);
        }
        else await this.revokeClientEnrollment(session);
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
      await this.finishRevocation();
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
  async createDeviceIdentityProof(sessionId: string, sessionToken: string, deviceId: string) {
    await this.ensureInitialized();
    const session = this.sessions.get(sessionId);
    if (!session || session.status !== 'active' || await this.isSessionRevoked(session) || !session.encryptionPublicKey ||
        !session.encryptionServerPublicKey || !session.signingPublicKey ||
        !this.sessionAcceptsTokenHash(session, this.hash(sessionToken), Date.now())) {
      throw new Error('Identity proof requires an active key-bound session');
    }
    const issuedAt = Date.now();
    return signRemoteDeviceBootstrap(this.storageManager.userDataPath, {
      protocol: 'aglit-bootstrap-v2', deviceId, authenticatedEmail: this.normalizeEmail(session.userEmail), sessionId, sessionTokenHash: this.hash(sessionToken),
      clientEncryptionPublicKey: session.encryptionPublicKey,
      clientSigningPublicKey: session.signingPublicKey,
      serverEncryptionPublicKey: session.encryptionServerPublicKey,
      issuedAt, expiresAt: issuedAt + 300_000,
    });
  }

  async verifyRequestSignature(
    sessionId: string, body: unknown, nonce: string, signature: string,
    context?: RemoteRequestProofContext
  ): Promise<SignatureVerificationResult> {
    await this.ensureInitialized();
    const session = this.sessions.get(sessionId);
    if (!session || session.status !== 'active') return { valid: false, reason: 'invalid_session' };
    if (!session.signingPublicKey) return { valid: false, reason: 'no_signing_key' };
    if (!context || context.version !== '2' || !context.sessionToken ||
        !this.sessionAcceptsTokenHash(session, this.hash(context.sessionToken), Date.now())) {
      return { valid: false, reason: 'invalid_signature' };
    }
    return verifyRemoteRequestProof({
      body, nonce, signature, context,
      verifySignature: (data, signature) => this.verifySignature(data, signature,
        session.signingPublicKey!, session.signingKeyAlgorithm ?? 'Ed25519'),
      // No per-request nonce file: it wrote one file per remote request (~5/s) and
      // drove main-process CPU. Signature, session token and timestamp expiry still apply.
      claimNonce: async () => true,
    });
  }

  async verifyUrlSignature(
    sessionId: string, path: string, nonce: string, timestamp: string, signature: string,
    context?: RemoteRequestProofContext
  ): Promise<SignatureVerificationResult> {
    return this.verifyRequestSignature(sessionId, {}, nonce, signature,
      context ? { ...context, path, timestamp } : undefined);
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

  /** Session IDs bind immutable signing and ECDH identities, including across supervisor generations. */
  async getEncryptionContext(
    sessionId: string
  ): Promise<{ key: Buffer; algorithm: EncryptionKeyAlgorithm; peerSigningFingerprint: string }> {
    await this.ensureInitialized();
    let session = this.sessions.get(sessionId);
    if (!session || session.status !== 'active' || !session.encryptionPublicKey || !session.encryptionServerPrivateKey) {
      await this.refreshSessionsFromStorage();
      session = this.sessions.get(sessionId);
    }
    if (!session || session.status !== 'active' || await this.isSessionRevoked(session) || !session.encryptionPublicKey ||
        !session.encryptionServerPublicKey || !session.encryptionServerPrivateKey || !session.signingPublicKey) {
      throw new Error('Session is missing authenticated E2E key material');
    }
    const algorithm = session.encryptionKeyAlgorithm ?? 'ECDH-P256';
    const peerSigningFingerprint = createHash('sha256').update(Buffer.from(session.signingPublicKey, 'base64')).digest('hex');
    const identity = this.hash(JSON.stringify([session.encryptionPublicKey,
      session.encryptionServerPublicKey, session.encryptionServerPrivateKey, peerSigningFingerprint, algorithm]));
    const cached = this.encryptionKeyCache.get(sessionId);
    if (cached && cached.identity === identity && cached.expiresAt > Date.now()) {
      return { key: cached.key, algorithm, peerSigningFingerprint };
    }
    // A mutable device-fingerprint lookup could replace this session's key while its token remained valid.
    const key = this.deriveFromDeviceMaterial({
      deviceFingerprint: session.deviceFingerprint,
      encryptionPublicKey: session.encryptionPublicKey,
      encryptionServerPublicKey: session.encryptionServerPublicKey,
      encryptionServerPrivateKey: session.encryptionServerPrivateKey,
      encryptionKeyAlgorithm: algorithm,
      updatedAt: session.lastAccessedAt ?? session.createdAt,
    });
    this.encryptionKeyCache.set(sessionId, { key, identity, expiresAt: Date.now() + ENCRYPTION_KEY_CACHE_TTL_MS });
    return { key, algorithm, peerSigningFingerprint };
  }

  /**
   * Encrypt a payload into the shared remote-session envelope using a derived session key.
   */
  encryptPayloadWithKey(key: Buffer, payload: unknown): EncryptedPayloadEnvelope {
    if (key.byteLength !== 32) {
      return encryptRemoteSessionPayload(payload, key, length => randomBytes(length));
    }
    return this.encryptJson(key, JSON.stringify(payload ?? {}) ?? '');
  }

  /**
   * Encrypt a reply for a page that asked for sealed replies (SEALED_REPLY_NONCE_PREFIX).
   * A large reply gets a one-time key, and the session key encrypts only that key.
   */
  sealReplyWithKey(key: Buffer, payload: unknown): EncryptedPayloadEnvelope & { content?: string } {
    const json = JSON.stringify(payload ?? {});
    if (json.length < SEALED_REPLY_MIN_CHARS) return this.encryptJson(key, json);
    const contentKey = randomBytes(32);
    const content = this.encryptJson(contentKey, json);
    return {
      ...this.encryptPayloadWithKey(key, {
        _aglitSealedReply: 1, key: contentKey.toString('base64'), nonce: content.nonce,
      }),
      content: content.ciphertext,
    };
  }

  private encryptJson(key: Buffer, json: string): EncryptedPayloadEnvelope {
    const nonce = randomBytes(AES_GCM_NONCE_LENGTH);
    const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: AES_GCM_TAG_LENGTH });
    const ciphertext = Buffer.concat([cipher.update(json, 'utf8'), cipher.final(), cipher.getAuthTag()]);
    return {
      _aglitEncrypted: true,
      algorithm: ENCRYPTED_PAYLOAD_ALGORITHM,
      nonce: nonce.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    };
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

  /**
   * Open a signed request body. A large one carries `content`, encrypted with a one-time
   * key that is inside the envelope. The signature leaves `content` out
   * (signedRemoteRequestBody), so content without its key, or a key without content, is refused.
   */
  openRequestBody(key: Buffer, body: EncryptedPayloadEnvelope & { content?: unknown }): any {
    const { content, ...envelope } = body;
    const opened = this.decryptPayloadWithKey(key, envelope);
    const sealed = opened?._aglitSealedContent === 1;
    if (!sealed && content === undefined) return opened;
    if (!sealed || typeof content !== 'string' ||
        typeof opened.key !== 'string' || typeof opened.nonce !== 'string') {
      throw new Error('Sealed request content is incomplete');
    }
    const contentKey = Buffer.from(opened.key, 'base64');
    const nonce = Buffer.from(opened.nonce, 'base64');
    const encrypted = Buffer.from(content, 'base64');
    if (contentKey.length !== 32 || nonce.length !== AES_GCM_NONCE_LENGTH ||
        encrypted.length < AES_GCM_TAG_LENGTH) {
      throw new Error('Sealed request content is invalid');
    }
    const tagStart = encrypted.length - AES_GCM_TAG_LENGTH;
    const decipher = createDecipheriv('aes-256-gcm', contentKey, nonce, { authTagLength: AES_GCM_TAG_LENGTH });
    decipher.setAuthTag(encrypted.subarray(tagStart));
    return JSON.parse(Buffer.concat([
      decipher.update(encrypted.subarray(0, tagStart)), decipher.final(),
    ]).toString('utf8'));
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
    if (!session || session.status !== 'active' || await this.isAccountSessionRevoked(session)) {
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
    if (!session || session.status !== 'active' || await this.isAccountSessionRevoked(session)) {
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
   * to carry over to a new generation during the swap grace, so the new gen can continue live
   * remote E2E sessions. (Called only over loopback by the local supervisor.)
   */
  async exportActiveRemoteSessionsForCarryOver(): Promise<StoredSession[]> {
    await this.ensureInitialized();
    return Array.from(this.sessions.values())
      .filter((s: StoredSession) => s.status === 'active' && !!s.encryptionServerPrivateKey)
      .map((s: StoredSession) => ({ ...s }));
  }

  /**
   * Import remote sessions + key material carried over from the previous generation.
   * Loads key material for on-demand derivation in the new generation.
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
        this.clearEncryptionKeyForDevice(s.deviceFingerprint);
        this.deviceKeys.set(s.deviceFingerprint, mat);
        changed = true;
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
   * After carry-over, prune the migrated sessions from this previous generation.
   * The key material and state now live in the new gen.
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

    // Concurrent startup requests must share one storage load. Otherwise every caller
    // reloads the snapshot and repeats synchronous ECDH work on the event loop.
    if (!this.initializationPromise) {
      this.initializationPromise = this.initializeFromStorage().finally(() => {
        this.initializationPromise = null;
      });
    }
    await this.initializationPromise;
  }

  private async initializeFromStorage(): Promise<void> {
    const persisted = await this.storageManager.get<PersistedState>(STORAGE_DB, STORAGE_KEY);
    const snapshot = this.coercePersistedState(persisted);
    for (const session of snapshot.sessions) {
      this.sessions.set(session.sessionId, session);
    }

    // Startup-only metadata hydration. The credential snapshot remains the sole
    // authority: activity rows can update existing sessions, never create sessions.
    const activityRows = await this.storageManager.entries<PersistedSessionActivity>(
      ACTIVITY_STORAGE_DB
    );
    for (const [sessionId, activity] of activityRows) {
      const session = this.sessions.get(sessionId);
      if (
          !session || activity?.version !== 1 ||
          typeof activity.lastAccessedAt !== 'string' ||
          (activity.ipAddress !== null && typeof activity.ipAddress !== 'string') ||
          (activity.userAgent !== null && typeof activity.userAgent !== 'string') ||
          !Number.isFinite(Date.parse(activity.lastAccessedAt)) ||
          Date.parse(activity.lastAccessedAt) <= Date.parse(session.lastAccessedAt ?? '')
      ) continue;
      session.lastAccessedAt = activity.lastAccessedAt;
      this.applyIpMetadata(session, activity.ipAddress);
      session.userAgent = this.sanitizeUserAgent(activity.userAgent) ?? null;
      session.userAgentSummary = this.inferUserAgentSummary(session.userAgent) ?? null;
    }

    // Load material without eagerly deriving keys for every historical device.
    // getEncryptionContext derives and caches the requesting device's key on demand,
    // after validating the session. This also avoids deriving each key twice
    // through both its session and device entries during startup.
    for (const material of snapshot.deviceKeys) {
      this.deviceKeys.set(material.deviceFingerprint, { ...material });
    }

    if (snapshot.challenges.length > 0) {
      for (const challenge of snapshot.challenges) {
        this.challenges.set(challenge.challengeId, challenge);
      }
    }

    this.initialized = true;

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
   * immediately usable for encrypted follow-ups even if the next request lands
   * on a different generation that initialized earlier.
   */
  private async refreshSessionsFromStorage(requireFresh = false): Promise<void> {
    try {
      const persisted = await this.storageManager.get<PersistedState>(STORAGE_DB, STORAGE_KEY);
      const snapshot = this.coercePersistedState(persisted);
      for (const session of snapshot.sessions) {
        const existing = this.sessions.get(session.sessionId);
        if (!existing) {
          this.sessions.set(session.sessionId, session);
          continue;
        }

        const encryptionChanged =
          existing.encryptionPublicKey !== session.encryptionPublicKey ||
          existing.encryptionServerPublicKey !== session.encryptionServerPublicKey ||
          existing.encryptionServerPrivateKey !== session.encryptionServerPrivateKey ||
          existing.encryptionKeyAlgorithm !== session.encryptionKeyAlgorithm;
        if (
          existing.tokenHash !== session.tokenHash ||
          existing.userEmail !== session.userEmail ||
          existing.deviceFingerprint !== session.deviceFingerprint ||
          existing.status !== session.status ||
          existing.signingPublicKey !== session.signingPublicKey ||
          existing.signingKeyAlgorithm !== session.signingKeyAlgorithm ||
          encryptionChanged
        ) {
          // A peer can rotate an existing record, not only create one. The durable
          // credentials are authoritative, including revocation and key replacement.
          this.sessions.set(session.sessionId, session);
          if (encryptionChanged || session.status !== 'active') {
            this.clearEncryptionKeyForSession(session.sessionId);
          }
        }
      }
      // Also refresh device keys (primary E2E material, device-based not sessionId-based)
      this.applyDeviceKeysSnapshot(snapshot.deviceKeys);
    } catch (error) {
      if (requireFresh) throw error;
      // best effort; never throw from a hot crypto path
    }
  }

  private applyDeviceKeysSnapshot(deviceKeys: DeviceEncryptionMaterial[] | undefined): void {
    if (!deviceKeys || deviceKeys.length === 0) return;
    for (const dk of deviceKeys) {
      if (!dk || !dk.deviceFingerprint || !dk.encryptionServerPrivateKey) continue;
      const existing = this.deviceKeys.get(dk.deviceFingerprint);
      if (
        !existing ||
        existing.encryptionPublicKey !== dk.encryptionPublicKey ||
        existing.encryptionServerPublicKey !== dk.encryptionServerPublicKey ||
        existing.encryptionServerPrivateKey !== dk.encryptionServerPrivateKey ||
        existing.encryptionKeyAlgorithm !== dk.encryptionKeyAlgorithm
      ) {
        this.deviceKeys.set(dk.deviceFingerprint, { ...dk });
        this.clearEncryptionKeyForDevice(dk.deviceFingerprint);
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

  private scheduleActivityPersistence(session?: StoredSession): void {
    if (session?.lastAccessedAt) {
      this.pendingActivity.set(session.sessionId, {
        version: 1,
        lastAccessedAt: session.lastAccessedAt,
        ipAddress: session.ipAddress ?? null,
        userAgent: session.userAgent ?? null,
        userAgentSummary: session.userAgentSummary ?? null,
      });
    }
    if (this.activityPersistTimer || this.activityPersistRunning || this.pendingActivity.size === 0) {
      return;
    }
    this.activityPersistTimer = setTimeout(() => {
      this.activityPersistTimer = null;
      this.activityPersistRunning = true;
      void this.persistActivity().catch(() => {
        console.warn('[RemoteSessionService] Activity persistence failed; retrying in background');
      }).finally(() => {
        this.activityPersistRunning = false;
        this.scheduleActivityPersistence();
      });
    }, 30_000);
    this.activityPersistTimer.unref?.();
  }

  private async persistActivity(): Promise<void> {
    // Serial small writes, retaining newer activity and failed writes for retry.
    for (const [sessionId, activity] of [...this.pendingActivity]) {
      await this.storageManager.put(ACTIVITY_STORAGE_DB, sessionId, activity);
      if (this.pendingActivity.get(sessionId) === activity) this.pendingActivity.delete(sessionId);
    }
    this.emitSummaryUpdate();
  }

  private async persistState(): Promise<void> {
    await this.stateWriter.flush();
  }

  private async writeStateSnapshot(): Promise<void> {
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
  }

  private toClientSession(session: StoredSession): RemoteClientSession {
    const {
      tokenHash: _tokenHash,
      approvalIssuedAt: _approvalIssuedAt,
      fingerprintUserAgent: _fingerprintUserAgent,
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
    // Raw big-endian scalar: fixed width, a leading 0x00 sign byte, or a big-number
    // export that dropped one or two leading zero bytes. The shared decoder
    // normalizes these; every other length must be a PKCS#8 key or fails below.
    if (raw.length === 32 || (raw.length === 33 && raw[0] === 0) || raw.length === 30 || raw.length === 31) {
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
    // Compatibility aliases must not return the previous device key after rotation.
    for (const cacheKey of this.encryptionKeyCache.keys()) {
      if (this.sessions.get(cacheKey)?.deviceFingerprint === deviceFingerprint) {
        this.encryptionKeyCache.delete(cacheKey);
      }
    }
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

  private now(): string {
    return new Date().toISOString();
  }

  private markDirty(): void {
    this.stateWriter.markDirty();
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

  /** Removes the retired per-request nonce directory once. */
  private cleanupExpiredNonces(): void {
    const userDataPath = this.storageManager?.userDataPath;
    if (this.legacyNonceDirectoryRemoved || !userDataPath) return;
    this.legacyNonceDirectoryRemoved = true;
    void import('node:fs/promises').then(({ rm }) => rm(
      path.join(userDataPath, 'security', 'remote-request-nonces-v2'),
      { recursive: true, force: true })).catch(() => undefined);
  }

  private clearNoncesForSession(_sessionId: string): void {
    // Retain durable claims to their expiry even on revocation/token rotation.
  }
}
