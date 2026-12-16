import {
  DurablePendingUserMessageStore,
  DELIVERED_IDEMPOTENCY_TTL_MS,
  normalizePendingMessage,
} from './durable-pending-user-message-store';
export { DurablePendingUserMessageStore } from './durable-pending-user-message-store';
import crypto from 'crypto';

import { singleton } from 'tsyringe';
import { isToolResultOnlyQueuedMessageSource } from './hidden-user-message-projection';
import type { NativeUserFileIdentity } from './native-user-file-identity';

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
  source?: string;
  idempotencyKey?: string;
  /** Transport identity, distinct from a caller-supplied retry key. */
  generatedIdempotencyKey?: boolean;
  queuedAt?: number;
  nativeDelivery?: NativeUserDelivery;
}

export type NativeUserSubmissionBoundary = {
  threadId: string;
  rolloutPath: string;
} & (
  | { cursor: string; fileIdentity: NativeUserFileIdentity; beforeFirstTurn?: never }
  // A newly allocated thread can create its file only after turn/start.
  | { cursor: '0'; beforeFirstTurn: true; fileIdentity?: never }
);
export type NativeUserDelivery =
  | { state: 'unsubmitted' }
  | { state: 'submitted'; boundary: NativeUserSubmissionBoundary };

const NATIVE_INPUT_NOTICE = 'A user message is awaiting native conversation delivery.';
const nativeInputNoticeEntry = (): PendingUserMessageEntry => ({
  message: NATIVE_INPUT_NOTICE,
  source: 'native_user_input_pending',
});
interface PendingUserMessageOptions {
  displayMessage?: string;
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
    deliveredIdempotencyKeys: new Map<string, Map<string, number>>(),
  };
}

const hmrState = globalAny[HMR_STATE_KEY];
hmrState.nativeUserInputSessions ??= new Set<string>();
hmrState.deliveredIdempotencyKeys ??= new Map<string, Map<string, number>>();
const DEBUG_REJECTION_REASON = process.env.AGLIT_DEBUG_REJECTION_REASON === '1';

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
    return message;
  }
  const userMessageMarker = '\n\n[USER MESSAGE] ';
  const markerIndex = trimmed.indexOf(userMessageMarker);
  if (markerIndex < 0) {
    return '';
  }
  return trimmed.slice(markerIndex + userMessageMarker.length).trim();
};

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
 * Native providers deliver human entries through their conversation protocol and acknowledge
 * complete persisted user items. Legacy providers receive protected runtime control messages
 * in MCP results. Tool consumers never dequeue human entries owned by a native provider.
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
  private deliveredIdempotencyKeys = hmrState.deliveredIdempotencyKeys;
  private readonly durableStore = new DurablePendingUserMessageStore();
  private readonly nativeQueueListeners = new Map<string, Set<() => void>>();

  subscribeNativeUserEntries(sessionId: string, changed: () => void, failed: (error: Error) => void): () => void {
    if (this.durableStore.enabled)
      return this.durableStore.subscribeNativeUserEntries(sessionId, changed, failed);
    const listeners = this.nativeQueueListeners.get(sessionId) ?? new Set<() => void>();
    this.nativeQueueListeners.set(sessionId, listeners);
    listeners.add(changed);
    return () => {
      listeners.delete(changed);
      if (!listeners.size) this.nativeQueueListeners.delete(sessionId);
    };
  }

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
    if (this.durableStore.enabled) return this.durableStore.peekNativeUserEntries(sessionId);
    return (this.pendingMessages.get(sessionId) ?? [])
      .filter(entry => !isToolResultOnlyQueuedMessageSource(entry.source))
      .map(entry => {
        // Entries may predate native-provider startup or survive from an older HMR module.
        // Keep the identity on the shared queue entry so retries and acknowledgements agree.
        if (!entry.idempotencyKey) entry.idempotencyKey = crypto.randomUUID();
        return entry;
      });
  }

  registerNativeUserDelivery(sessionId: string): void {
    this.durableStore.registerNativeUserDelivery(sessionId);
  }

  recordNativeUserSubmission(
    sessionId: string,
    key: string,
    message: string,
    boundary: NativeUserSubmissionBoundary
  ): boolean {
    if (this.durableStore.enabled)
      return this.durableStore.recordNativeUserSubmission(sessionId, key, message, boundary);
    const entry = this.peekNativeUserEntries(sessionId).find(entry => entry.idempotencyKey === key);
    if (!entry) return false;
    if (entry.message !== message) throw new Error('Native user-message content mismatch');
    entry.nativeDelivery = { state: 'submitted', boundary };
    return true;
  }

  peekHeldEntry(sessionId: string, key: string): PendingUserMessageEntry | undefined {
    if (this.durableStore.enabled) return this.durableStore.peekHeldEntry(sessionId, key);
    return this.pendingMessages.get(sessionId)?.find(entry => entry.idempotencyKey === key);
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
    if (entry.idempotencyKey) {
      const delivered = this.deliveredIdempotencyKeys.get(sessionId) ?? new Map<string, number>();
      delivered.set(entry.idempotencyKey, Date.now() + DELIVERED_IDEMPOTENCY_TTL_MS);
      this.deliveredIdempotencyKeys.set(sessionId, delivered);
    }
  }

  /**
   * Queue input for the next tool response or deliver it directly to a waiter.
   * Returns true only for a newly accepted message.
   */
  queue(sessionId: string, message: string, options?: PendingUserMessageOptions): boolean {
    if (!sessionId || !message?.trim()) {
      return false;
    }
    const trimmed = message;
    if (this.hasDeliveredIdempotencyKey(sessionId, options?.idempotencyKey)) {
      return false;
    }
    const queuedAt = Date.now();
    const waiters = this.pendingWaiters.get(sessionId);
    if (!this.usesNativeUserInput(sessionId) && waiters && waiters.size > 0) {
      this.lastQueuedAt.set(sessionId, queuedAt);
      this.pendingWaiters.delete(sessionId);
      const entry: PendingUserMessageEntry = {
        message: trimmed,
        displayMessage: options?.displayMessage,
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
      return true;
    }
    const queued = this.pendingMessages.get(sessionId) ?? [];
    const normalizedQueuedMessage = normalizePendingMessage(trimmed);
    const duplicateQueued = queued.some(entry => {
      if (options?.idempotencyKey || (entry.idempotencyKey && !entry.generatedIdempotencyKey)) {
        return entry.idempotencyKey === options?.idempotencyKey;
      }
      if (normalizePendingMessage(entry.message) !== normalizedQueuedMessage) {
        return false;
      }
      return (
        (entry.source ?? '') === (options?.source ?? '') &&
        (entry.displayMessage ?? '') === (options?.displayMessage ?? '')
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
      return false;
    }
    this.lastQueuedAt.set(sessionId, queuedAt);
    const entry = {
      message: trimmed,
      displayMessage: options?.displayMessage,
      source: options?.source,
      // Input can be queued before its provider registers native delivery.
      // Assign its identity at enqueue, independent of provider activation.
      idempotencyKey: options?.idempotencyKey ?? crypto.randomUUID(),
      generatedIdempotencyKey: !options?.idempotencyKey,
      queuedAt,
    } satisfies PendingUserMessageEntry;
    let accepted = true;
    if (this.durableStore.enabled) {
      accepted = this.durableStore.queue(sessionId, entry);
    } else {
      queued.push(entry);
      this.pendingMessages.set(sessionId, queued);
      this.nativeQueueListeners.get(sessionId)?.forEach(changed => changed());
    }
    if (this.usesNativeUserInput(sessionId) && waiters?.size) {
      this.pendingWaiters.delete(sessionId);
      waiters.forEach(resolve => resolve(NATIVE_INPUT_NOTICE, nativeInputNoticeEntry()));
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
    return accepted;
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
        entry => !this.usesNativeUserInput(sessionId) || isToolResultOnlyQueuedMessageSource(entry.source)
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
      ? queued.filter(entry => isToolResultOnlyQueuedMessageSource(entry.source))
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
  hasPending(sessionId: string, idempotencyKey?: string): boolean {
    if (this.durableStore.enabled) return this.durableStore.hasPending(sessionId, idempotencyKey);
    const queued = this.pendingMessages.get(sessionId);
    return Boolean(
      queued?.some(entry => !idempotencyKey || entry.idempotencyKey === idempotencyKey)
    );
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
    hmrState.nativeUserInputSessions.clear();
    this.pendingMessages.clear();
    this.pendingWaiters.clear();
    this.lastQueuedAt.clear();
    this.lastDeliveredAt.clear();
    this.lastDeliveredMessageChars.clear();
    this.lastDeliveredDisplayMessage.clear();
    this.deliveredIdempotencyKeys.clear();
  }

  /**
   * Cancel all pending waiters for a session.
   * Called when a session is stopped/closed.
   */
  cancelWaiters(sessionId: string): void {
    const waiters = this.pendingWaiters.get(sessionId);
    if (waiters && waiters.size > 0) {
      this.pendingWaiters.delete(sessionId);
      // Resolve all waiters with empty string to signal cancellation
      waiters.forEach(resolve => resolve(''));
    }
    if (!this.usesNativeUserInput(sessionId)) {
      this.pendingMessages.delete(sessionId);
      this.durableStore.clear(sessionId);
    }
    this.lastQueuedAt.delete(sessionId);
    this.lastDeliveredAt.delete(sessionId);
    this.lastDeliveredMessageChars.delete(sessionId);
    this.lastDeliveredDisplayMessage.delete(sessionId);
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

  takeLastDeliveredMeta(sessionId: string): { displayMessage?: string } | null {
    if (!sessionId) {
      return null;
    }
    const displayMessage = this.lastDeliveredDisplayMessage.get(sessionId);
    if (displayMessage === undefined) {
      return null;
    }
    this.lastDeliveredDisplayMessage.delete(sessionId);
    return {
      displayMessage: displayMessage === undefined ? undefined : displayMessage,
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
    const nativeNotice = NATIVE_INPUT_NOTICE;
    if (this.usesNativeUserInput(sessionId) && this.peekNativeUserEntries(sessionId).length) {
      options?.onEntry?.(nativeInputNoticeEntry());
      return nativeNotice;
    }
    const existing = this.consumePendingEntry(sessionId);
    if (existing) {
      options?.onEntry?.(existing);
      return existing.message;
    }

    return await new Promise<string | null>(resolve => {
      let timeoutHandle: NodeJS.Timeout | null = null;
      let unsubscribe: (() => void) | null = null;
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
        unsubscribe?.();
        unsubscribe = null;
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

      timeoutHandle = setTimeout(() => finalize(null), Math.max(0, timeoutMs));
      if (this.durableStore.enabled) {
        const checkPending = () => {
          if (settled) return;
          if (this.usesNativeUserInput(sessionId) && this.peekNativeUserEntries(sessionId).length) {
            resolver(nativeNotice, nativeInputNoticeEntry());
            return;
          }
          const pending = this.consumePendingEntry(sessionId);
          if (pending) resolver(pending.message, pending);
        };
        unsubscribe = this.subscribeNativeUserEntries(sessionId, checkPending, () => finalize(null));
        // Reconcile after subscribing so an enqueue between the first read and watch is seen.
        checkPending();
      }
    });
  }
}
