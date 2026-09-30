import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { singleton } from 'tsyringe';
import { isInternalQueuedMessageSource } from './hidden-user-message-projection';

// ============================================================================
// HMR-SAFE STATE STORAGE
// ============================================================================
// These Maps must survive Vite HMR reloads. When HMR occurs, this module
// re-executes and tsyringe creates a new singleton instance, losing all
// registered waiters and pending messages. By storing on globalThis, we
// preserve state across reloads so prewarm sessions keep their waiters.
// ============================================================================
export interface PendingUserMessageEntry {
  message: string;
  displayMessage?: string;
  hiddenFromConversation?: boolean;
  source?: string;
  idempotencyKey?: string;
  queuedAt?: number;
}

const DURABLE_POLL_INTERVAL_MS = 100;
const DURABLE_CLAIM_STALE_MS = 60_000;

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

  private readQueuedEntries(
    sessionId: string
  ): Array<{ filePath: string; entry: PendingUserMessageEntry }> {
    if (!this.enabled) return [];
    const queueDir = this.queueDir(sessionId);
    let names: string[] = [];
    try {
      names = fs.readdirSync(queueDir);
    } catch {
      return [];
    }
    const now = Date.now();
    for (const name of names) {
      if (!name.includes('.claim-')) continue;
      const claimPath = path.join(queueDir, name);
      try {
        if (now - fs.statSync(claimPath).mtimeMs < DURABLE_CLAIM_STALE_MS) continue;
        const originalPath = claimPath.slice(0, claimPath.indexOf('.claim-'));
        if (!fs.existsSync(originalPath)) fs.renameSync(claimPath, originalPath);
      } catch {
        // Another process recovered or consumed the claim.
      }
    }
    try {
      names = fs.readdirSync(queueDir);
    } catch {
      return [];
    }
    return names
      .filter(name => name.endsWith('.json'))
      .map(name => {
        const filePath = path.join(queueDir, name);
        return { filePath, entry: safeReadJson<PendingUserMessageEntry>(filePath) };
      })
      .filter((candidate): candidate is { filePath: string; entry: PendingUserMessageEntry } =>
        Boolean(candidate.entry?.message)
      )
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
      if (entry.idempotencyKey || candidate.entry.idempotencyKey) {
        return candidate.entry.idempotencyKey === entry.idempotencyKey;
      }
      return (
        normalizePendingMessage(candidate.entry.message) === normalizedMessage &&
        (candidate.entry.source ?? '') === (entry.source ?? '') &&
        (candidate.entry.displayMessage ?? '') === (entry.displayMessage ?? '') &&
        Boolean(candidate.entry.hiddenFromConversation) === Boolean(entry.hiddenFromConversation)
      );
    });
    if (duplicate) return false;
    const fileName = entry.idempotencyKey
      ? `key-${this.idempotencyHash(entry.idempotencyKey)}.json`
      : `${String(entry.queuedAt ?? Date.now()).padStart(13, '0')}-${process.pid}-${crypto.randomUUID()}.json`;
    const targetPath = path.join(this.queueDir(sessionId), fileName);
    const tempPath = `${targetPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
    try {
      fs.writeFileSync(tempPath, JSON.stringify(entry), { encoding: 'utf8', flag: 'wx' });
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
      console.warn('[PendingUserMessageStore] Failed to persist follow-up:', error);
      return false;
    }
  }

  setNativeUserInput(sessionId: string, enabled: boolean): void {
    if (!this.enabled) return;
    this.ensureDirs(sessionId);
    const marker = path.join(this.sessionDir(sessionId), 'native-user-input.json');
    if (enabled) fs.writeFileSync(marker, JSON.stringify({ enabled: true }), 'utf8');
    else fs.rmSync(marker, { force: true });
  }

  usesNativeUserInput(sessionId: string): boolean {
    return (
      this.enabled &&
      safeReadJson<{ enabled: boolean }>(
        path.join(this.sessionDir(sessionId), 'native-user-input.json')
      )?.enabled === true
    );
  }

  /** The native provider owns human input; tools may inspect availability but never consume it. */
  peekNativeUserEntries(sessionId: string): PendingUserMessageEntry[] {
    return this.readQueuedEntries(sessionId)
      .map(candidate => candidate.entry)
      .filter(entry => !isInternalQueuedMessageSource(entry.source));
  }

  /** Called only after the provider confirms the exact user item in its conversation. */
  acknowledgeNativeUserEntry(sessionId: string, key: string, message: string): void {
    const candidate = this.readQueuedEntries(sessionId).find(
      candidate => candidate.entry.idempotencyKey === key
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
  }

  consumePendingEntry(sessionId: string): PendingUserMessageEntry | null {
    for (const candidate of this.readQueuedEntries(sessionId)) {
      if (
        this.usesNativeUserInput(sessionId) &&
        !isInternalQueuedMessageSource(candidate.entry.source)
      )
        continue;
      const claimPath = `${candidate.filePath}.claim-${process.pid}-${crypto.randomUUID()}`;
      try {
        fs.renameSync(candidate.filePath, claimPath);
      } catch {
        continue;
      }
      const entry = safeReadJson<PendingUserMessageEntry>(claimPath);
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

  hasPending(sessionId: string): boolean {
    return this.readQueuedEntries(sessionId).length > 0;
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

interface PendingUserMessageOptions {
  displayMessage?: string;
  hiddenFromConversation?: boolean;
  source?: string;
  idempotencyKey?: string;
}

interface PendingUserMessageHMRState {
  nativeUserInputSessions: Set<string>;
  pendingMessages: Map<string, PendingUserMessageEntry[]>;
  lastQueuedAt: Map<string, number>;
  pendingWaiters: Map<string, Set<(message: string, entry?: PendingUserMessageEntry) => void>>;
  lastDeliveredAt: Map<string, number>;
  lastDeliveredMessageChars: Map<string, number>;
  lastDeliveredDisplayMessage: Map<string, string>;
  lastDeliveredHiddenFromConversation: Map<string, boolean>;
  deliveredIdempotencyKeys: Map<string, Map<string, number>>;
}

const HMR_STATE_KEY = '__aglit_pending_user_message_hmr_state__';
const globalAny = globalThis as unknown as { [HMR_STATE_KEY]?: PendingUserMessageHMRState };

if (!globalAny[HMR_STATE_KEY]) {
  globalAny[HMR_STATE_KEY] = {
    nativeUserInputSessions: new Set<string>(),
    pendingMessages: new Map<string, PendingUserMessageEntry[]>(),
    lastQueuedAt: new Map<string, number>(),
    pendingWaiters: new Map<
      string,
      Set<(message: string, entry?: PendingUserMessageEntry) => void>
    >(),
    lastDeliveredAt: new Map<string, number>(),
    lastDeliveredMessageChars: new Map<string, number>(),
    lastDeliveredDisplayMessage: new Map<string, string>(),
    lastDeliveredHiddenFromConversation: new Map<string, boolean>(),
    deliveredIdempotencyKeys: new Map<string, Map<string, number>>(),
  };
}

const hmrState = globalAny[HMR_STATE_KEY];
hmrState.nativeUserInputSessions ??= new Set<string>();
hmrState.deliveredIdempotencyKeys ??= new Map<string, Map<string, number>>();
const DEBUG_REJECTION_REASON = process.env.AGLIT_DEBUG_REJECTION_REASON === '1';
const DELIVERED_IDEMPOTENCY_TTL_MS = 10 * 60_000;

const INTERNAL_FOLLOW_UP_PREFIXES = [
  '[INSTRUCTIONS] A pending tool request was declined.',
  '[INSTRUCTIONS] User follow-up received while the tool was running.',
  '[INSTRUCTIONS] User follow-up received while waiting.',
] as const;

/**
 * Remove one transport-owned follow-up envelope while preserving the user's payload verbatim.
 * This intentionally recognizes only Aglit's exact internal prefixes so ordinary user text that
 * happens to mention `[INSTRUCTIONS]` or `[USER MESSAGE]` is never rewritten.
 */
export const unwrapInternalFollowUpEnvelope = (message: string): string => {
  const trimmed = message;
  if (!INTERNAL_FOLLOW_UP_PREFIXES.some(prefix => trimmed.startsWith(prefix))) {
    return trimmed;
  }
  const userMessageMarker = '\n\n[USER MESSAGE] ';
  const markerIndex = trimmed.indexOf(userMessageMarker);
  if (markerIndex < 0) {
    return '';
  }
  return trimmed.slice(markerIndex + userMessageMarker.length).trim();
};

const normalizePendingMessage = (message: string): string => message.replace(/\s+/g, ' ').trim();

const summarizeMessage = (message: string): string => {
  const normalized = message.replace(/\s+/g, ' ').trim();
  if (normalized.length <= 80) {
    return normalized;
  }
  return `${normalized.slice(0, 80)}...`;
};

/**
 * Service for storing pending user messages per session.
 *
 * These messages are injected into the next tool call response as `x_aglit_user_msg`
 * and then cleared. This allows users to send messages that the AI will see
 * in the context of the next tool response.
 */
@singleton()
export class PendingUserMessageService {
  /**
   * Map of sessionId -> pending user messages (FIFO queue)
   * Multiple messages can be pending per session.
   *
   * All Maps are stored on globalThis to survive HMR reloads.
   */
  private pendingMessages = hmrState.pendingMessages;
  private lastQueuedAt = hmrState.lastQueuedAt;
  private pendingWaiters = hmrState.pendingWaiters;
  private lastDeliveredAt = hmrState.lastDeliveredAt;
  private lastDeliveredMessageChars = hmrState.lastDeliveredMessageChars;
  private lastDeliveredDisplayMessage = hmrState.lastDeliveredDisplayMessage;
  private lastDeliveredHiddenFromConversation = hmrState.lastDeliveredHiddenFromConversation;
  private deliveredIdempotencyKeys = hmrState.deliveredIdempotencyKeys;
  private readonly durableStore = new DurablePendingUserMessageStore();

  setNativeUserInput(sessionId: string, enabled: boolean): void {
    this.durableStore.setNativeUserInput(sessionId, enabled);
    if (!this.durableStore.enabled) {
      const modes = hmrState.nativeUserInputSessions;
      if (enabled) modes.add(sessionId);
      else modes.delete(sessionId);
    }
  }

  usesNativeUserInput(sessionId: string): boolean {
    return this.durableStore.enabled
      ? this.durableStore.usesNativeUserInput(sessionId)
      : hmrState.nativeUserInputSessions.has(sessionId);
  }

  peekNativeUserEntries(sessionId: string): PendingUserMessageEntry[] {
    return this.durableStore.enabled
      ? this.durableStore.peekNativeUserEntries(sessionId)
      : (this.pendingMessages.get(sessionId) ?? []).filter(
          entry => !isInternalQueuedMessageSource(entry.source)
        );
  }

  acknowledgeNativeUserEntry(sessionId: string, key: string, message: string): void {
    if (this.durableStore.enabled) {
      this.durableStore.acknowledgeNativeUserEntry(sessionId, key, message);
      return;
    }
    const queued = this.pendingMessages.get(sessionId) ?? [];
    const index = queued.findIndex(entry => entry.idempotencyKey === key);
    if (index < 0) return;
    if (queued[index].message !== message) throw new Error('Native user-message content mismatch');
    this.recordDeliveredMeta(sessionId, queued[index]);
    queued.splice(index, 1);
  }

  private hasDeliveredIdempotencyKey(sessionId: string, idempotencyKey?: string): boolean {
    if (!idempotencyKey) return false;
    const now = Date.now();
    const delivered = this.deliveredIdempotencyKeys.get(sessionId);
    if (!delivered) return false;
    for (const [key, expiresAt] of delivered) {
      if (expiresAt <= now) delivered.delete(key);
    }
    if (delivered.size === 0) this.deliveredIdempotencyKeys.delete(sessionId);
    return (delivered.get(idempotencyKey) ?? 0) > now;
  }

  private recordDeliveredMeta(sessionId: string, entry: PendingUserMessageEntry): void {
    if (!sessionId) {
      return;
    }
    if (typeof entry.displayMessage === 'string') {
      this.lastDeliveredDisplayMessage.set(sessionId, entry.displayMessage);
    } else {
      this.lastDeliveredDisplayMessage.delete(sessionId);
    }
    if (entry.hiddenFromConversation === true) {
      this.lastDeliveredHiddenFromConversation.set(sessionId, true);
    } else {
      this.lastDeliveredHiddenFromConversation.delete(sessionId);
    }
    if (entry.idempotencyKey) {
      const delivered = this.deliveredIdempotencyKeys.get(sessionId) ?? new Map<string, number>();
      delivered.set(entry.idempotencyKey, Date.now() + DELIVERED_IDEMPOTENCY_TTL_MS);
      this.deliveredIdempotencyKeys.set(sessionId, delivered);
    }
  }

  /**
   * Queue a user message to be included in the next tool response
   */
  queue(sessionId: string, message: string, options?: PendingUserMessageOptions): void {
    if (!sessionId || !message?.trim()) {
      return;
    }
    const trimmed = message;
    if (this.hasDeliveredIdempotencyKey(sessionId, options?.idempotencyKey)) {
      return;
    }
    const queuedAt = Date.now();
    const waiters = this.pendingWaiters.get(sessionId);
    if (!this.usesNativeUserInput(sessionId) && waiters && waiters.size > 0) {
      this.lastQueuedAt.set(sessionId, queuedAt);
      this.pendingWaiters.delete(sessionId);
      const entry: PendingUserMessageEntry = {
        message: trimmed,
        displayMessage: options?.displayMessage,
        hiddenFromConversation: options?.hiddenFromConversation,
        source: options?.source,
        idempotencyKey: options?.idempotencyKey,
      };
      this.recordDeliveredMeta(sessionId, entry);
      waiters.forEach(resolve => resolve(trimmed, entry));
      console.log(
        `⏱️ [PendingUserMessage] Delivered immediately session=${sessionId} messageChars=${trimmed.length}`
      );
      if (DEBUG_REJECTION_REASON && options?.source === 'tool_rejection_reason') {
        console.log('🔎 [RejectionReason] Delivered directly to waiter', {
          sessionId,
          source: options.source,
          message: summarizeMessage(trimmed),
        });
      }
      return;
    }
    const queued = this.pendingMessages.get(sessionId) ?? [];
    const normalizedQueuedMessage = normalizePendingMessage(trimmed);
    const duplicateQueued = queued.some(entry => {
      if (options?.idempotencyKey || entry.idempotencyKey) {
        return entry.idempotencyKey === options?.idempotencyKey;
      }
      if (normalizePendingMessage(entry.message) !== normalizedQueuedMessage) {
        return false;
      }
      return (
        (entry.source ?? '') === (options?.source ?? '') &&
        (entry.displayMessage ?? '') === (options?.displayMessage ?? '') &&
        Boolean(entry.hiddenFromConversation) === Boolean(options?.hiddenFromConversation)
      );
    });
    if (duplicateQueued) {
      if (DEBUG_REJECTION_REASON && options?.source === 'tool_rejection_reason') {
        console.log('🔎 [RejectionReason] Ignored duplicate pending user message', {
          sessionId,
          source: options.source,
          queueDepth: queued.length,
          message: summarizeMessage(trimmed),
        });
      }
      return;
    }
    this.lastQueuedAt.set(sessionId, queuedAt);
    const entry = {
      message: trimmed,
      displayMessage: options?.displayMessage,
      hiddenFromConversation: options?.hiddenFromConversation,
      source: options?.source,
      idempotencyKey:
        options?.idempotencyKey ??
        (this.usesNativeUserInput(sessionId) ? crypto.randomUUID() : undefined),
      queuedAt,
    } satisfies PendingUserMessageEntry;
    if (this.durableStore.enabled) {
      this.durableStore.queue(sessionId, entry);
    } else {
      queued.push(entry);
      this.pendingMessages.set(sessionId, queued);
    }
    if (this.usesNativeUserInput(sessionId) && waiters?.size) {
      this.pendingWaiters.delete(sessionId);
      waiters.forEach(resolve =>
        resolve('A user message is awaiting native conversation delivery.')
      );
    }
    console.log(
      `⏱️ [PendingUserMessage] Queued session=${sessionId} messageChars=${trimmed.length}`
    );
    if (DEBUG_REJECTION_REASON && options?.source === 'tool_rejection_reason') {
      console.log('🔎 [RejectionReason] Queued pending user message', {
        sessionId,
        source: options.source,
        queueDepth: queued.length,
        message: summarizeMessage(trimmed),
      });
    }
  }

  /**
   * Atomically deliver a message to an active waiter if one exists.
   * Returns true only when a waiter was present and the message was delivered.
   * Does NOT store the message for later delivery.
   */
  tryDeliverToWaiter(
    sessionId: string,
    message: string,
    options?: PendingUserMessageOptions
  ): boolean {
    if (!sessionId || !message?.trim()) {
      return false;
    }
    if (this.hasDeliveredIdempotencyKey(sessionId, options?.idempotencyKey)) {
      return true;
    }
    const waiters = this.pendingWaiters.get(sessionId);
    if (!this.usesNativeUserInput(sessionId) && waiters && waiters.size > 0) {
      const trimmed = message;
      this.pendingWaiters.delete(sessionId);
      this.lastQueuedAt.set(sessionId, Date.now());
      const entry: PendingUserMessageEntry = {
        message: trimmed,
        displayMessage: options?.displayMessage,
        hiddenFromConversation: options?.hiddenFromConversation,
        source: options?.source,
        idempotencyKey: options?.idempotencyKey,
      };
      this.recordDeliveredMeta(sessionId, entry);
      waiters.forEach(resolve => resolve(trimmed, entry));
      if (DEBUG_REJECTION_REASON && options?.source === 'tool_rejection_reason') {
        console.log('🔎 [RejectionReason] tryDeliverToWaiter delivered', {
          sessionId,
          source: options.source,
          message: summarizeMessage(trimmed),
        });
      }
      return true;
    }
    return false;
  }

  /**
   * Get and clear the pending message for a session.
   * Returns null if no message is pending.
   */
  consumePending(sessionId: string): string | null {
    return this.consumePendingEntry(sessionId)?.message ?? null;
  }

  consumePendingEntry(sessionId: string): PendingUserMessageEntry | null {
    if (!sessionId) {
      return null;
    }
    if (this.durableStore.enabled) {
      const durableEntry = this.durableStore.consumePendingEntry(sessionId);
      if (durableEntry) this.recordDeliveredMeta(sessionId, durableEntry);
      return durableEntry;
    }
    const queued = this.pendingMessages.get(sessionId);
    if (queued && queued.length > 0) {
      const index = queued.findIndex(
        entry => !this.usesNativeUserInput(sessionId) || isInternalQueuedMessageSource(entry.source)
      );
      if (index < 0) return null;
      const entry = queued.splice(index, 1)[0] ?? null;
      if (queued.length > 0) {
        this.pendingMessages.set(sessionId, queued);
      } else {
        this.pendingMessages.delete(sessionId);
      }
      if (entry) {
        this.recordDeliveredMeta(sessionId, entry);
        if (DEBUG_REJECTION_REASON && entry.source === 'tool_rejection_reason') {
          console.log('🔎 [RejectionReason] consumePending delivered', {
            sessionId,
            source: entry.source,
            message: summarizeMessage(entry.message),
          });
        }
        return entry;
      }
    }
    return null;
  }

  /**
   * Get and clear all pending messages for a session (FIFO order).
   */
  consumeAll(sessionId: string): string[] {
    return this.consumeAllEntries(sessionId).map(entry => entry.message);
  }

  /** Preserve origin when dispatching human input alongside agent coordination. */
  consumeAllEntries(sessionId: string): PendingUserMessageEntry[] {
    if (!sessionId) {
      return [];
    }
    if (this.durableStore.enabled) {
      const durableEntries = this.durableStore.consumeAll(sessionId);
      durableEntries.forEach(entry => this.recordDeliveredMeta(sessionId, entry));
      return durableEntries;
    }
    const queued = this.pendingMessages.get(sessionId);
    if (!queued || queued.length === 0) {
      return [];
    }
    const deliverable = this.usesNativeUserInput(sessionId)
      ? queued.filter(entry => isInternalQueuedMessageSource(entry.source))
      : queued;
    const retained = queued.filter(entry => !deliverable.includes(entry));
    if (retained.length) this.pendingMessages.set(sessionId, retained);
    else this.pendingMessages.delete(sessionId);
    deliverable.forEach(entry => this.recordDeliveredMeta(sessionId, entry));
    if (DEBUG_REJECTION_REASON) {
      const rejectionEntries = queued.filter(entry => entry.source === 'tool_rejection_reason');
      if (rejectionEntries.length > 0) {
        console.log('🔎 [RejectionReason] consumeAll delivered', {
          sessionId,
          count: rejectionEntries.length,
          messages: rejectionEntries.map(entry => summarizeMessage(entry.message)),
        });
      }
    }
    return deliverable;
  }

  /** Restore a launch batch when no successful model turn accepted it. */
  restoreEntries(sessionId: string, entries: PendingUserMessageEntry[]): void {
    for (const entry of entries) {
      if (entry.idempotencyKey) {
        this.deliveredIdempotencyKeys.get(sessionId)?.delete(entry.idempotencyKey);
      }
    }
    if (this.durableStore.enabled) {
      this.durableStore.restoreEntries(sessionId, entries);
      return;
    }
    const pending = this.pendingMessages.get(sessionId) ?? [];
    this.pendingMessages.set(sessionId, [...entries, ...pending]);
  }

  /**
   * Check if a session has a pending message without consuming it
   */
  hasPending(sessionId: string): boolean {
    if (this.durableStore.enabled) return this.durableStore.hasPending(sessionId);
    const queued = this.pendingMessages.get(sessionId);
    return Boolean(queued && queued.length > 0);
  }

  /**
   * Check if a session currently has an active waiter.
   */
  hasWaiter(sessionId: string): boolean {
    const waiters = this.pendingWaiters.get(sessionId);
    return Boolean(waiters && waiters.size > 0);
  }

  ensureWaiter(sessionId: string, timeoutMs: number): void {
    if (!sessionId || this.hasWaiter(sessionId)) {
      return;
    }
    void this.waitForMessage(sessionId, timeoutMs).catch(() => null);
  }

  /**
   * Clear the pending message for a session without returning it
   */
  clear(sessionId: string): void {
    this.durableStore.clear(sessionId);
    this.pendingMessages.delete(sessionId);
    this.lastQueuedAt.delete(sessionId);
    this.lastDeliveredAt.delete(sessionId);
    this.lastDeliveredMessageChars.delete(sessionId);
    this.lastDeliveredDisplayMessage.delete(sessionId);
    this.lastDeliveredHiddenFromConversation.delete(sessionId);
    this.deliveredIdempotencyKeys.delete(sessionId);
  }

  /**
   * Discard only internal messages matching a known prefix while preserving user follow-ups.
   * Task recovery uses this when a paused run is explicitly resumed so stale recovery scaffolds
   * cannot each launch another provider after the durable owner has changed.
   */
  discardMatching(
    sessionId: string,
    input: { messagePrefix: string; keepNewest?: boolean }
  ): number {
    const prefix = input.messagePrefix.trim();
    if (!sessionId || !prefix) return 0;
    const queued = this.pendingMessages.get(sessionId);
    if (!queued?.length) return 0;
    let newestMatchingIndex = -1;
    if (input.keepNewest) {
      for (let index = queued.length - 1; index >= 0; index -= 1) {
        if (queued[index]?.message.trimStart().startsWith(prefix)) {
          newestMatchingIndex = index;
          break;
        }
      }
    }
    const remaining = queued.filter(
      (entry, index) =>
        !entry.message.trimStart().startsWith(prefix) || index === newestMatchingIndex
    );
    const discarded = queued.length - remaining.length;
    if (discarded === 0) return 0;
    if (remaining.length > 0) {
      this.pendingMessages.set(sessionId, remaining);
    } else {
      this.pendingMessages.delete(sessionId);
      this.lastQueuedAt.delete(sessionId);
    }
    return discarded;
  }

  /**
   * Clear all pending messages (for cleanup)
   */
  clearAll(): void {
    this.durableStore.clearAll();
    this.pendingMessages.clear();
    this.pendingWaiters.clear();
    this.lastQueuedAt.clear();
    this.lastDeliveredAt.clear();
    this.lastDeliveredMessageChars.clear();
    this.lastDeliveredDisplayMessage.clear();
    this.lastDeliveredHiddenFromConversation.clear();
    this.deliveredIdempotencyKeys.clear();
  }

  /**
   * Cancel all pending waiters for a session.
   * Called when a session is stopped/closed.
   */
  cancelWaiters(sessionId: string): void {
    const waiters = this.pendingWaiters.get(sessionId);
    if (!this.usesNativeUserInput(sessionId) && waiters && waiters.size > 0) {
      this.pendingWaiters.delete(sessionId);
      // Resolve all waiters with empty string to signal cancellation
      waiters.forEach(resolve => resolve(''));
    }
    this.pendingMessages.delete(sessionId);
    this.durableStore.clear(sessionId);
    this.lastQueuedAt.delete(sessionId);
    this.lastDeliveredAt.delete(sessionId);
    this.lastDeliveredMessageChars.delete(sessionId);
    this.lastDeliveredDisplayMessage.delete(sessionId);
    this.lastDeliveredHiddenFromConversation.delete(sessionId);
    this.deliveredIdempotencyKeys.delete(sessionId);
  }

  /**
   * Return and clear the last queued timestamp for a session.
   */
  takeLastQueuedAt(sessionId: string): number | null {
    if (!sessionId) {
      return null;
    }
    const queuedAt = this.lastQueuedAt.get(sessionId);
    if (queuedAt !== undefined) {
      this.lastQueuedAt.delete(sessionId);
      return queuedAt;
    }
    return null;
  }

  /**
   * Track when a pending message was delivered to the model (used for latency logs).
   */
  markDelivered(sessionId: string, deliveredAt: number, messageChars?: number | null): void {
    if (!sessionId) {
      return;
    }
    this.lastDeliveredAt.set(sessionId, deliveredAt);
    if (typeof messageChars === 'number') {
      this.lastDeliveredMessageChars.set(sessionId, messageChars);
    }
  }

  /**
   * Return and clear the last delivered timestamp (and size) for a session.
   */
  takeLastDeliveredAt(sessionId: string): { deliveredAt: number; messageChars?: number } | null {
    if (!sessionId) {
      return null;
    }
    const deliveredAt = this.lastDeliveredAt.get(sessionId);
    if (deliveredAt === undefined) {
      return null;
    }
    this.lastDeliveredAt.delete(sessionId);
    const messageChars = this.lastDeliveredMessageChars.get(sessionId);
    if (messageChars !== undefined) {
      this.lastDeliveredMessageChars.delete(sessionId);
    }
    return { deliveredAt, messageChars };
  }

  takeLastDeliveredMeta(
    sessionId: string
  ): { displayMessage?: string; hiddenFromConversation?: boolean } | null {
    if (!sessionId) {
      return null;
    }
    const displayMessage = this.lastDeliveredDisplayMessage.get(sessionId);
    const hiddenFromConversation = this.lastDeliveredHiddenFromConversation.get(sessionId);
    if (displayMessage === undefined && hiddenFromConversation === undefined) {
      return null;
    }
    this.lastDeliveredDisplayMessage.delete(sessionId);
    this.lastDeliveredHiddenFromConversation.delete(sessionId);
    return {
      displayMessage: displayMessage === undefined ? undefined : displayMessage,
      hiddenFromConversation:
        hiddenFromConversation === undefined ? undefined : hiddenFromConversation,
    };
  }

  /**
   * Wait for the next pending message (or return immediately if already queued).
   */
  async waitForMessage(
    sessionId: string,
    timeoutMs: number,
    options?: { signal?: AbortSignal; onEntry?: (entry: PendingUserMessageEntry) => void }
  ): Promise<string | null> {
    if (!sessionId || options?.signal?.aborted) {
      return null;
    }
    const nativeNotice = 'A user message is awaiting native conversation delivery.';
    if (this.usesNativeUserInput(sessionId) && this.peekNativeUserEntries(sessionId).length) {
      return nativeNotice;
    }
    const existing = this.consumePendingEntry(sessionId);
    if (existing) {
      options?.onEntry?.(existing);
      return existing.message;
    }

    return await new Promise<string | null>(resolve => {
      let timeoutHandle: NodeJS.Timeout | null = null;
      let pollHandle: NodeJS.Timeout | null = null;
      let settled = false;
      const waiters =
        this.pendingWaiters.get(sessionId) ??
        new Set<(message: string, entry?: PendingUserMessageEntry) => void>();

      const finalize = (value: string | null) => {
        if (settled) {
          return;
        }
        settled = true;
        if (timeoutHandle) {
          clearTimeout(timeoutHandle);
        }
        if (pollHandle) {
          clearInterval(pollHandle);
        }
        const activeWaiters = this.pendingWaiters.get(sessionId);
        if (activeWaiters) {
          activeWaiters.delete(resolver);
          if (activeWaiters.size === 0) {
            this.pendingWaiters.delete(sessionId);
          }
        }
        options?.signal?.removeEventListener('abort', handleAbort);
        resolve(value);
      };

      const handleAbort = () => finalize(null);
      const resolver = (message: string, entry?: PendingUserMessageEntry) => {
        if (settled) return;
        if (entry) options?.onEntry?.(entry);
        finalize(message);
      };
      waiters.add(resolver);
      this.pendingWaiters.set(sessionId, waiters);

      if (options?.signal?.aborted) {
        finalize(null);
        return;
      }
      options?.signal?.addEventListener('abort', handleAbort, { once: true });

      if (this.durableStore.enabled) {
        pollHandle = setInterval(() => {
          if (this.usesNativeUserInput(sessionId) && this.peekNativeUserEntries(sessionId).length) {
            resolver(nativeNotice);
            return;
          }
          const pending = this.consumePendingEntry(sessionId);
          if (pending) resolver(pending.message, pending);
        }, DURABLE_POLL_INTERVAL_MS);
        pollHandle.unref?.();
      }

      timeoutHandle = setTimeout(() => finalize(null), Math.max(0, timeoutMs));
    });
  }
}
