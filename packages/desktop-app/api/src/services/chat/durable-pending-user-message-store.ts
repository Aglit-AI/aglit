import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type {
  PendingUserMessageEntry,
  NativeUserSubmissionBoundary,
} from './pending-user-message-service';
import { isToolResultOnlyQueuedMessageSource } from './hidden-user-message-projection';
import { isNativeUserFileIdentity } from './native-user-file-identity';

function validSubmissionBoundary(boundary: NativeUserSubmissionBoundary): boolean {
  if (typeof boundary?.threadId !== 'string' || !boundary.threadId ||
      typeof boundary.rolloutPath !== 'string' || !path.isAbsolute(boundary.rolloutPath)) return false;
  if (boundary.beforeFirstTurn === true)
    return boundary.cursor === '0' && boundary.fileIdentity === undefined;
  return boundary.beforeFirstTurn === undefined && typeof boundary.cursor === 'string' &&
    /^\d+$/.test(boundary.cursor) && Number.isSafeInteger(Number(boundary.cursor)) &&
    isNativeUserFileIdentity(boundary.fileIdentity);
}

export const DELIVERED_IDEMPOTENCY_TTL_MS = 10 * 60_000;
export const normalizePendingMessage = (message: string): string =>
  message.replace(/\s+/g, ' ').trim();

const DURABLE_CLAIM_STALE_MS = 60_000;
const CLAIM_ACQUIRED_AT_RE = /\.claim-(\d{13})-/;

const isBenignClaimContention = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'EEXIST';
};

const parseClaimAcquiredAtMs = (claimPath: string): number | null => {
  const match = path.basename(claimPath).match(CLAIM_ACQUIRED_AT_RE);
  if (!match) return null;
  const acquiredAt = Number(match[1]);
  return Number.isFinite(acquiredAt) ? acquiredAt : null;
};

const claimAgeMs = (claimPath: string, now: number): number => {
  const fromName = parseClaimAcquiredAtMs(claimPath);
  if (fromName != null) return now - fromName;
  return now - fs.statSync(claimPath).mtimeMs;
};

export const attachRollbackCause = (error: unknown, rollbackError: unknown): Error => {
  const original = error instanceof Error ? error : new Error(String(error));
  (original as Error & { rollbackError?: unknown }).rollbackError = rollbackError;
  if (
    !Object.prototype.hasOwnProperty.call(original, 'cause') ||
    (original as Error & { cause?: unknown }).cause === undefined
  ) {
    (original as Error & { cause?: unknown }).cause = rollbackError;
  }
  return original;
};

const sameInode = (left: string, right: string): boolean => {
  try {
    const a = fs.statSync(left);
    const b = fs.statSync(right);
    return a.dev === b.dev && a.ino === b.ino;
  } catch {
    return false;
  }
};

/** Exclusive recovery claim, then atomic hard-link publish. Dest is never replaced. */
export const restoreClaimWithoutOverwrite = (claimPath: string, originalPath: string): void => {
  const acquiredAtMs = Date.now();
  const acquiredAtSeconds = acquiredAtMs / 1000;
  try {
    // Fresh mtime before rename so legacy mtime-only recoverers do not steal this claim.
    fs.utimesSync(claimPath, acquiredAtSeconds, acquiredAtSeconds);
  } catch (error) {
    if (isBenignClaimContention(error)) return;
    throw error;
  }
  // New first .claim stamp from originalPath so a full scan does not treat this as still stale.
  const exclusivePath = `${originalPath}.claim-${acquiredAtMs}-${process.pid}-${crypto.randomUUID()}`;
  try {
    fs.renameSync(claimPath, exclusivePath);
  } catch (error) {
    if (isBenignClaimContention(error)) return;
    throw error;
  }
  try {
    fs.linkSync(exclusivePath, originalPath);
  } catch (error) {
    if (!isBenignClaimContention(error)) throw error;
    if (sameInode(exclusivePath, originalPath)) {
      try {
        fs.unlinkSync(exclusivePath);
      } catch (unlinkError) {
        if (!isBenignClaimContention(unlinkError)) throw unlinkError;
      }
    }
    return;
  }
  try {
    fs.unlinkSync(exclusivePath);
  } catch (error) {
    if (!isBenignClaimContention(error)) throw error;
  }
};

const resolveDurableQueueRoot = (): string | null => {
  const configured = process.env.AGLIT_PENDING_USER_MESSAGE_DIR?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === 'test') return null;
  return path.join(os.homedir(), '.aglit-ai', 'runtime', 'pending-user-messages');
};

const safeReadJson = <T>(filePath: string): T | null => {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
};

/**
 * Cross-process mailbox for follow-ups. Provider generations overlap during managed deploys, so
 * an in-memory queue alone can strand a user message in the process that received the UI request
 * while the active provider continues executing tools in an older process.
 */
export class DurablePendingUserMessageStore {
  readonly rootDir: string | null;

  constructor(rootDir: string | null = resolveDurableQueueRoot()) {
    this.rootDir = rootDir;
  }

  get enabled(): boolean {
    return Boolean(this.rootDir);
  }

  /** Cross-generation enqueue notification; no recurring directory reconciliation. */
  subscribeNativeUserEntries(sessionId: string, changed: () => void, failed: (error: Error) => void): () => void {
    if (!this.enabled) return () => {};
    this.ensureDirs(sessionId);
    const directories = [this.queueDir(sessionId), this.nativeQueueDir(sessionId)];
    const watchers: fs.FSWatcher[] = [];
    try {
      for (const directory of directories) {
        fs.mkdirSync(directory, { recursive: true });
        watchers.push(fs.watch(directory, { persistent: false }, (_event, name) => {
          if (name === null || String(name).endsWith('.json')) {
            try { changed(); } catch (error) { failed(error instanceof Error ? error : new Error(String(error))); }
          }
        }).on('error', failed));
      }
    } catch (error) {
      watchers.forEach(watcher => watcher.close());
      throw error;
    }
    return () => watchers.forEach(watcher => watcher.close());
  }

  private sessionDir(sessionId: string): string {
    const sessionKey = crypto.createHash('sha256').update(sessionId).digest('hex');
    return path.join(this.rootDir!, sessionKey);
  }

  private queueDir(sessionId: string): string {
    return path.join(this.sessionDir(sessionId), 'queue');
  }

  private deliveredDir(sessionId: string): string {
    return path.join(this.sessionDir(sessionId), 'delivered');
  }

  private nativeQueueDir(sessionId: string): string {
    // Old provider generations only read `queue`. They must not submit an entry
    // whose absence of a submission receipt the new provider treats as evidence.
    return path.join(this.sessionDir(sessionId), 'native-queue-v2');
  }

  private submissionPath(sessionId: string, key: string): string {
    return path.join(
      this.sessionDir(sessionId),
      'native-submissions',
      `${this.idempotencyHash(key)}.json`
    );
  }

  private idempotencyHash(key: string): string {
    return crypto.createHash('sha256').update(key).digest('hex');
  }

  private ensureDirs(sessionId: string): void {
    fs.mkdirSync(this.queueDir(sessionId), { recursive: true });
    fs.mkdirSync(this.deliveredDir(sessionId), { recursive: true });
  }

  private deliveredMarkerPath(sessionId: string, idempotencyKey: string): string {
    return path.join(this.deliveredDir(sessionId), `${this.idempotencyHash(idempotencyKey)}.json`);
  }

  private hasDeliveredKey(sessionId: string, idempotencyKey?: string): boolean {
    if (!idempotencyKey || !this.enabled) return false;
    const markerPath = this.deliveredMarkerPath(sessionId, idempotencyKey);
    const marker = safeReadJson<{ expiresAt?: number }>(markerPath);
    if ((marker?.expiresAt ?? 0) > Date.now()) return true;
    try {
      fs.unlinkSync(markerPath);
    } catch {
      // Missing/contended marker is already clear.
    }
    return false;
  }

  /** Drop only keys with a live delivered marker. Unkeyed and unacked bytes stay. */
  private dropVerifiedDelivered(
    sessionId: string,
    filePath: string,
    entry: PendingUserMessageEntry
  ): boolean {
    if (!entry.idempotencyKey || !this.hasDeliveredKey(sessionId, entry.idempotencyKey)) {
      return false;
    }
    try {
      fs.unlinkSync(filePath);
    } catch (error) {
      if (!isBenignClaimContention(error)) throw error;
    }
    return true;
  }

  private readQueuedEntry(filePath: string): PendingUserMessageEntry {
    const stored = JSON.parse(fs.readFileSync(filePath, 'utf8')) as PendingUserMessageEntry & {
      messageDigest?: string;
    };
    if (
      typeof stored?.message !== 'string' ||
      !stored.message.length ||
      (stored.messageDigest &&
        stored.messageDigest !==
          crypto.createHash('sha256').update(JSON.stringify(stored.message)).digest('hex'))
    ) {
      throw new Error('Pending user input integrity check failed');
    }
    const { messageDigest: _digest, ...entry } = stored;
    return entry;
  }

  private readQueuedEntries(
    sessionId: string
  ): Array<{ filePath: string; entry: PendingUserMessageEntry }> {
    if (!this.enabled) return [];
    return [
      ...this.readQueueDirectory(sessionId, this.queueDir(sessionId)),
      ...this.readQueueDirectory(sessionId, this.nativeQueueDir(sessionId)),
    ].sort(
      (left, right) =>
        (left.entry.queuedAt ?? 0) - (right.entry.queuedAt ?? 0) ||
        left.filePath.localeCompare(right.filePath)
    );
  }

  private readQueueDirectory(
    sessionId: string,
    queueDir: string
  ): Array<{ filePath: string; entry: PendingUserMessageEntry }> {
    let names: string[] = [];
    try {
      names = fs.readdirSync(queueDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const now = Date.now();
    for (const name of names) {
      if (!name.includes('.claim-')) continue;
      const claimPath = path.join(queueDir, name);
      try {
        if (claimAgeMs(claimPath, now) < DURABLE_CLAIM_STALE_MS) continue;
        const originalPath = claimPath.slice(0, claimPath.indexOf('.claim-'));
        let claimed: PendingUserMessageEntry | null = null;
        try {
          claimed = this.readQueuedEntry(claimPath);
        } catch (error) {
          if (isBenignClaimContention(error)) continue;
          // Preserve unverified bytes and the original read failure, even if restore fails.
          try {
            restoreClaimWithoutOverwrite(claimPath, originalPath);
          } catch (rollbackError) {
            throw attachRollbackCause(error, rollbackError);
          }
          throw error;
        }
        if (claimed && this.dropVerifiedDelivered(sessionId, claimPath, claimed)) continue;
        restoreClaimWithoutOverwrite(claimPath, originalPath);
      } catch (error) {
        if (!isBenignClaimContention(error)) throw error;
      }
    }
    try {
      names = fs.readdirSync(queueDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    return names
      .filter(name => name.endsWith('.json'))
      .flatMap(name => {
        const filePath = path.join(queueDir, name);
        try {
          // Hard-link publication is in progress while the exclusive recovery claim remains.
          if (fs.statSync(filePath).nlink > 1) return [];
          const entry = this.readQueuedEntry(filePath);
          if (this.dropVerifiedDelivered(sessionId, filePath, entry)) return [];
          return [{ filePath, entry }];
        } catch (error) {
          // A different owner may have claimed the file after the directory read.
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
          throw error;
        }
      })
      .sort(
        (left, right) =>
          (left.entry.queuedAt ?? 0) - (right.entry.queuedAt ?? 0) ||
          left.filePath.localeCompare(right.filePath)
      );
  }

  queue(sessionId: string, entry: PendingUserMessageEntry): boolean {
    if (!this.enabled || !sessionId || !entry.message.trim()) return false;
    this.ensureDirs(sessionId);
    if (this.hasDeliveredKey(sessionId, entry.idempotencyKey)) return false;
    const normalizedMessage = normalizePendingMessage(entry.message);
    const duplicate = this.readQueuedEntries(sessionId).some(candidate => {
      const suppliedKey = entry.generatedIdempotencyKey ? undefined : entry.idempotencyKey;
      const candidateKey = candidate.entry.generatedIdempotencyKey
        ? undefined
        : candidate.entry.idempotencyKey;
      if (suppliedKey || candidateKey) {
        return candidateKey === suppliedKey;
      }
      return (
        normalizePendingMessage(candidate.entry.message) === normalizedMessage &&
        (candidate.entry.source ?? '') === (entry.source ?? '') &&
        (candidate.entry.displayMessage ?? '') === (entry.displayMessage ?? '')
      );
    });
    if (duplicate) return false;
    // Direct durable-store callers also queue before native activation. Persist
    // the identity once; never invent delivery evidence for historical records.
    if (!entry.idempotencyKey) {
      entry = { ...entry, idempotencyKey: crypto.randomUUID(), generatedIdempotencyKey: true };
    }
    const fileName = entry.idempotencyKey
      ? `key-${this.idempotencyHash(entry.idempotencyKey)}.json`
      : `${String(entry.queuedAt ?? Date.now()).padStart(13, '0')}-${process.pid}-${crypto.randomUUID()}.json`;
    const trackedNative =
      !isToolResultOnlyQueuedMessageSource(entry.source) &&
      safeReadJson<{ enabled: boolean; deliveryProtocol?: number }>(
        path.join(this.sessionDir(sessionId), 'native-user-input.json')
      )?.deliveryProtocol === 2;
    const directory = trackedNative ? this.nativeQueueDir(sessionId) : this.queueDir(sessionId);
    fs.mkdirSync(directory, { recursive: true });
    const targetPath = path.join(directory, fileName);
    const tempPath = `${targetPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
    try {
      fs.writeFileSync(
        tempPath,
        JSON.stringify({
          ...entry,
          // Delivery state comes from runtime-owned receipts, never caller input.
          nativeDelivery: undefined,
          messageDigest: crypto
            .createHash('sha256')
            .update(JSON.stringify(entry.message))
            .digest('hex'),
        }),
        { encoding: 'utf8', flag: 'wx' }
      );
      if (entry.idempotencyKey && fs.existsSync(targetPath)) {
        fs.unlinkSync(tempPath);
        return false;
      }
      fs.renameSync(tempPath, targetPath);
      return true;
    } catch (error) {
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // Best-effort temp cleanup.
      }
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw error; // Do not acknowledge a follow-up that was not durably queued.
    }
  }

  setNativeUserInput(sessionId: string, enabled: boolean): void {
    if (!this.enabled) return;
    this.ensureDirs(sessionId);
    const marker = path.join(this.sessionDir(sessionId), 'native-user-input.json');
    if (enabled) {
      const temporary = marker + '.tmp-' + crypto.randomUUID();
      const current = safeReadJson<{ deliveryProtocol?: number }>(marker);
      fs.writeFileSync(
        temporary,
        JSON.stringify({ enabled: true, deliveryProtocol: current?.deliveryProtocol }),
        'utf8'
      );
      fs.renameSync(temporary, marker);
    } else fs.rmSync(marker, { force: true });
  }

  registerNativeUserDelivery(sessionId: string): void {
    if (!this.enabled) return;
    this.ensureDirs(sessionId);
    const marker = path.join(this.sessionDir(sessionId), 'native-user-input.json');
    const temporary = marker + '.tmp-' + crypto.randomUUID();
    fs.writeFileSync(temporary, JSON.stringify({ enabled: true, deliveryProtocol: 2 }), 'utf8');
    fs.renameSync(temporary, marker);
  }

  usesNativeUserInput(sessionId: string): boolean {
    return (
      this.enabled &&
      safeReadJson<{ enabled: boolean }>(
        path.join(this.sessionDir(sessionId), 'native-user-input.json')
      )?.enabled === true
    );
  }

  private nativeEntry(candidate: { filePath: string; entry: PendingUserMessageEntry }): PendingUserMessageEntry {
    if (candidate.entry.idempotencyKey) return candidate.entry;
    // Legacy and scheduled inputs already have a unique durable file identity.
    // Derive the same key in every generation without rewriting or consuming input.
    return {
      ...candidate.entry,
      idempotencyKey: 'durable-native:' + crypto.createHash('sha256')
        .update(path.basename(path.dirname(path.dirname(candidate.filePath))))
        .update('\0')
        .update(path.basename(candidate.filePath))
        .digest('hex'),
    };
  }

  /** The native provider owns conversation input; tools may inspect availability but never consume it. */
  peekNativeUserEntries(sessionId: string): PendingUserMessageEntry[] {
    return this.readQueuedEntries(sessionId)
      .filter(candidate => !isToolResultOnlyQueuedMessageSource(candidate.entry.source))
      .map(candidate => {
        const entry = { ...this.nativeEntry(candidate), nativeDelivery: undefined };
        if (entry.idempotencyKey) {
          const marker = this.submissionPath(sessionId, entry.idempotencyKey);
          let receipt:
            | { messageDigest: string; boundary: NativeUserSubmissionBoundary }
            | undefined;
          try {
            receipt = JSON.parse(fs.readFileSync(marker, 'utf8'));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
          if (receipt !== undefined) {
            const boundary = receipt?.boundary;
            if (
              receipt?.messageDigest !==
                crypto.createHash('sha256').update(JSON.stringify(entry.message)).digest('hex') ||
              !validSubmissionBoundary(boundary)
            )
              throw new Error('Native user submission integrity check failed');
            return { ...entry, nativeDelivery: { state: 'submitted' as const, boundary } };
          }
        }
        return path.dirname(candidate.filePath) === this.nativeQueueDir(sessionId)
          ? { ...entry, nativeDelivery: { state: 'unsubmitted' as const } }
          : entry; // An old queue record is uncertain, not evidence of non-delivery.
      });
  }

  recordNativeUserSubmission(
    sessionId: string,
    key: string,
    message: string,
    boundary: NativeUserSubmissionBoundary
  ): boolean {
    if (!validSubmissionBoundary(boundary))
      throw new Error('Native user submission requires a valid history boundary');
    const candidate = this.readQueuedEntries(sessionId).find(
      candidate => this.nativeEntry(candidate).idempotencyKey === key
    );
    if (!candidate) return false;
    if (candidate.entry.message !== message)
      throw new Error('Native user-message content mismatch');
    const marker = this.submissionPath(sessionId, key);
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    const temporary = marker + '.tmp-' + crypto.randomUUID();
    try {
      fs.writeFileSync(
        temporary,
        JSON.stringify({
          messageDigest: crypto.createHash('sha256').update(JSON.stringify(message)).digest('hex'),
          boundary,
        }),
        { encoding: 'utf8', flag: 'wx' }
      );
      fs.renameSync(temporary, marker);
    } catch (error) {
      fs.rmSync(temporary, { force: true });
      throw error;
    }
    return fs.existsSync(candidate.filePath);
  }

  /** Called only after the provider confirms the exact user item in its conversation. */
  acknowledgeNativeUserEntry(sessionId: string, key: string, message: string): void {
    const candidate = this.readQueuedEntries(sessionId).find(
      candidate => this.nativeEntry(candidate).idempotencyKey === key
    );
    if (!candidate) return;
    if (candidate.entry.message !== message)
      throw new Error('Native user-message content mismatch');
    const markerPath = this.deliveredMarkerPath(sessionId, key);
    const temporary = markerPath + '.tmp-' + crypto.randomUUID();
    fs.writeFileSync(
      temporary,
      JSON.stringify({
        expiresAt: Date.now() + DELIVERED_IDEMPOTENCY_TTL_MS,
      }),
      'utf8'
    );
    fs.renameSync(temporary, markerPath);
    fs.unlinkSync(candidate.filePath);
    fs.rmSync(this.submissionPath(sessionId, key), { force: true });
  }

  consumePendingEntry(sessionId: string): PendingUserMessageEntry | null {
    for (const candidate of this.readQueuedEntries(sessionId)) {
      if (
        this.usesNativeUserInput(sessionId) &&
        !isToolResultOnlyQueuedMessageSource(candidate.entry.source)
      )
        continue;
      const acquiredAtMs = Date.now();
      const acquiredAtSeconds = acquiredAtMs / 1000;
      try {
        // Old recoverers ignore filename time and use mtime. Touch before rename so the
        // inherited claim mtime is already fresh; post-rename utimes leaves a steal window.
        fs.utimesSync(candidate.filePath, acquiredAtSeconds, acquiredAtSeconds);
      } catch (error) {
        if (isBenignClaimContention(error)) continue;
        throw error;
      }
      const claimPath = `${candidate.filePath}.claim-${acquiredAtMs}-${process.pid}-${crypto.randomUUID()}`;
      try {
        fs.renameSync(candidate.filePath, claimPath);
      } catch (error) {
        if (isBenignClaimContention(error)) continue;
        throw error;
      }
      let entry: PendingUserMessageEntry;
      try {
        entry = this.readQueuedEntry(claimPath);
      } catch (error) {
        if (isBenignClaimContention(error)) continue;
        try {
          restoreClaimWithoutOverwrite(claimPath, candidate.filePath);
        } catch (rollbackError) {
          throw attachRollbackCause(error, rollbackError);
        }
        throw error;
      }
      if (entry && this.dropVerifiedDelivered(sessionId, claimPath, entry)) continue;
      if (entry?.idempotencyKey) {
        this.ensureDirs(sessionId);
        const markerPath = this.deliveredMarkerPath(sessionId, entry.idempotencyKey);
        const tempMarker = `${markerPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
        try {
          fs.writeFileSync(
            tempMarker,
            JSON.stringify({ expiresAt: Date.now() + DELIVERED_IDEMPOTENCY_TTL_MS }),
            'utf8'
          );
          fs.renameSync(tempMarker, markerPath);
        } catch {
          try {
            fs.unlinkSync(tempMarker);
          } catch {
            // Best-effort marker cleanup.
          }
        }
      }
      try {
        fs.unlinkSync(claimPath);
      } catch {
        // A stale claim is ignored after the entry has been read.
      }
      if (entry?.message) return entry;
    }
    return null;
  }

  /** Return an unaccepted provider batch to the mailbox, preserving its identity and order. */
  restoreEntries(sessionId: string, entries: PendingUserMessageEntry[]): void {
    if (!this.enabled) return;
    for (const entry of entries) {
      if (entry.idempotencyKey) {
        try {
          fs.unlinkSync(this.deliveredMarkerPath(sessionId, entry.idempotencyKey));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
      this.queue(sessionId, entry);
    }
  }

  consumeAll(sessionId: string): PendingUserMessageEntry[] {
    const entries: PendingUserMessageEntry[] = [];
    let entry: PendingUserMessageEntry | null;
    while ((entry = this.consumePendingEntry(sessionId))) entries.push(entry);
    return entries;
  }

  peekHeldEntry(sessionId: string, key: string): PendingUserMessageEntry | undefined {
    return this.readQueuedEntries(sessionId).find(({ entry }) => entry.idempotencyKey === key)?.entry;
  }

  hasPending(sessionId: string, idempotencyKey?: string): boolean {
    return this.readQueuedEntries(sessionId).some(
      ({ entry }) => !idempotencyKey || entry.idempotencyKey === idempotencyKey
    );
  }

  clear(sessionId: string): void {
    if (!this.enabled) return;
    fs.rmSync(this.sessionDir(sessionId), { recursive: true, force: true });
  }

  clearAll(): void {
    if (!this.enabled) return;
    fs.rmSync(this.rootDir!, { recursive: true, force: true });
  }
}
