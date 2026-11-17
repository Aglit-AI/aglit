/**
 * Android Expo action delivery. Install at module scope from index.js, using
 * expo-task-manager + expo-notifications; also route foreground Reply events
 * through this SAME handler. No React state, navigation or legacy relay is used.
 *
 * Shared integration must restore the current account from protected storage,
 * verify/decrypt the signed notification and bootstrap its enrolled device via
 * bootstrapVerifiedMobileDeviceSession before returning a VerifiedReply.
 * send() must use prepareEncryptedRemoteSessionRequest and
 * readRemoteSessionJsonResponse, never a plaintext response/relay fallback.
 */
export const ANDROID_NOTIFICATION_REPLY_TASK = 'aglit-android-notification-reply-v1';
const RECEIPTS_KEY = 'aglit_android_notification_reply_receipts_v1';
const MAX_RECEIPTS_BYTES = 64 * 1024;

export type AndroidReplyResponse = {
  actionIdentifier: 'reply';
  userText: string;
  notification: { request: { identifier: string; [key: string]: unknown }; [key: string]: unknown };
};

export type VerifiedAndroidReply = {
  /** SHA-256 of account + signed notification identity + action; excludes text. */
  receiptId: string;
  /** Expiry from the verified sender proof, not an untrusted payload field. */
  expiresAt: number;
  sessionId: string;
  /** Rechecks restored account, keys and verified source-device scope. */
  isCurrent(): boolean;
  /** One authenticated encrypted request, with no automatic transport retries.
   * Forward receiptId as the stable request identity where supported.
   * Return ONLY the decrypted, validated runtime response.
   */
  send(input: { text: string; receiptId: string }): Promise<unknown>;
};

export type AndroidReplyDependencies = {
  store: {
    getItemAsync(key: string): Promise<string | null>;
    setItemAsync(key: string, value: string): Promise<unknown>;
  };
  prepare(response: AndroidReplyResponse): Promise<VerifiedAndroidReply | null>;
  now?: () => number;
};

type Receipt = { expiresAt: number; state: 'pending' | 'sent' };
type Ledger = Record<string, Receipt>;
// Expo headless and foreground callbacks share one Android JS runtime. Serialize
// all handlers, including recreated handlers, across read/claim/send/write.
let operations: Promise<unknown> = Promise.resolve();

function object(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function readAndroidReplyResponse(value: unknown): AndroidReplyResponse | null {
  if (!object(value) || value.actionIdentifier !== 'reply' ||
      typeof value.userText !== 'string' || !value.userText.trim() ||
      value.userText.length > 32_768 || !object(value.notification) ||
      !object(value.notification.request)) return null;
  const id = value.notification.request.identifier;
  if (typeof id !== 'string' || !id.trim() || id.length > 1024) return null;
  return value as AndroidReplyResponse;
}

function readLedger(raw: string | null, now: number): Ledger {
  if (raw === null) return {};
  if (raw.length > MAX_RECEIPTS_BYTES) throw new Error('Android Reply receipts unavailable');
  const value: unknown = JSON.parse(raw);
  if (!object(value)) throw new Error('Android Reply receipts invalid');
  const ledger: Ledger = {};
  for (const [id, entry] of Object.entries(value)) {
    if (!/^[0-9a-f]{64}$/.test(id) || !object(entry) ||
        !Number.isSafeInteger(entry.expiresAt) ||
        (entry.state !== 'pending' && entry.state !== 'sent')) {
      throw new Error('Android Reply receipts invalid');
    }
    if ((entry.expiresAt as number) > now) ledger[id] = entry as Receipt;
  }
  return ledger;
}

/**
 * A durable pending receipt is saved BEFORE dispatch. Ambiguous failures remain
 * pending and are never resent by listener/headless/cold-start redelivery.
 * This prevents duplicates, but cannot guarantee delivery across a process
 * death/network ambiguity without server-side idempotency. Do not call pending
 * entries "sent" or automatically replay them.
 */
export function createAndroidNotificationReplyHandler(deps: AndroidReplyDependencies) {
  const now = deps.now ?? Date.now;
  return (value: unknown): Promise<'ignored' | 'duplicate' | 'sent'> => {
    const response = readAndroidReplyResponse(value);
    if (!response) return Promise.resolve('ignored');
    const run = async (): Promise<'ignored' | 'duplicate' | 'sent'> => {
      const reply = await deps.prepare(response);
      if (!reply) return 'ignored';
      const assertCurrent = () => {
        if (!reply.isCurrent() || reply.expiresAt <= now()) {
          throw new Error('Android Reply scope expired');
        }
      };
      if (!/^[0-9a-f]{64}$/.test(reply.receiptId) ||
          !Number.isSafeInteger(reply.expiresAt) || !reply.sessionId?.trim()) {
        throw new Error('Android Reply scope invalid');
      }
      assertCurrent();
      const ledger = readLedger(await deps.store.getItemAsync(RECEIPTS_KEY), now());
      assertCurrent();
      if (ledger[reply.receiptId]) return 'duplicate';
      ledger[reply.receiptId] = { expiresAt: reply.expiresAt, state: 'pending' };
      const pending = JSON.stringify(ledger);
      if (pending.length > MAX_RECEIPTS_BYTES) throw new Error('Android Reply receipts full');
      await deps.store.setItemAsync(RECEIPTS_KEY, pending);
      assertCurrent();
      const result = await reply.send({ text: response.userText.trim(), receiptId: reply.receiptId });
      assertCurrent();
      // A 200, plaintext success or a different chat is not acceptance.
      if (!object(result) || result.success !== true || result.sessionId !== reply.sessionId) {
        throw new Error('Android Reply acceptance invalid');
      }
      ledger[reply.receiptId].state = 'sent';
      await deps.store.setItemAsync(RECEIPTS_KEY, JSON.stringify(ledger));
      return 'sent';
    };
    const result = operations.catch(() => {}).then(run);
    operations = result.catch(() => {});
    return result;
  };
}

/** Call synchronously at module scope, before registerRootComponent. The
 * dependencies must work after a cold JS start; a callback set in useEffect
 * cannot service a terminated app. Keep default taps on the existing tap path.
 * Pass actual Expo modules here; do not import an optional native dependency
 * from the shared iOS/web entrypoint without its platform guard.
 */
export function registerAndroidNotificationReplyTask(input: {
  platform: string;
  tasks: {
    isTaskDefined(name: string): boolean;
    defineTask(name: string, executor: (event: { data?: unknown; error?: unknown }) => Promise<void>): void;
  };
  notifications: { registerTaskAsync(name: string): Promise<unknown> };
  handleReply(value: unknown): Promise<unknown>;
}): Promise<void> {
  if (input.platform !== 'android') return Promise.resolve();
  if (!input.tasks.isTaskDefined(ANDROID_NOTIFICATION_REPLY_TASK)) {
    input.tasks.defineTask(ANDROID_NOTIFICATION_REPLY_TASK, async ({ data, error }) => {
      if (error) throw new Error('Android notification task failed');
      if (readAndroidReplyResponse(data)) await input.handleReply(data);
    });
  }
  return input.notifications.registerTaskAsync(ANDROID_NOTIFICATION_REPLY_TASK).then(() => {});
}
