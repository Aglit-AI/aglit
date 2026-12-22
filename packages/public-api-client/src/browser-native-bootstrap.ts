import type { DeviceSettingsRequest, NativeUserInputAnswers } from '@aglit-ai/types';

/** Native WebViews keep private keys in the native process. Missing bridges never enable browser fallback. */
export function isNativeRemoteSessionContext(): boolean {
  if (typeof window === 'undefined') return false;
  const target = window as any;
  return (
    typeof target.ReactNativeWebView?.postMessage === 'function' ||
    typeof target.__AGLIT_MOBILE_CRYPTO_REQUEST__ === 'function' ||
    target.__AGLIT_MOBILE_CLIENT__ === true ||
    target.__AGLIT_MOBILE_BRIDGE_READY__ === true
  );
}

export function getNativeRemoteDeviceId(): string | null {
  if (!isNativeRemoteSessionContext()) return null;
  const deviceId = (window as any).__AGLIT_REMOTE_DEVICE_ID__;
  return typeof deviceId === 'string' && deviceId.trim() ? deviceId.trim() : null;
}

type NativeDeviceReadInput = {
  deviceId: string;
  signal?: AbortSignal;
};
type NativeDeviceAssetInput = NativeDeviceReadInput & { path: string };
export type NativeNotificationChatOptions = {
  historyHandoffId?: string;
  includeMessages?: boolean;
  includeToolExecutions?: boolean;
  messageLimit?: number;
  messageOffset?: number;
  messageCursor?: string;
};

type NativeNotificationEmployeeOperation =
  | { operation: 'listApprovals'; sessionId: string }
  | { operation: 'readReviewTask'; sessionId: string; taskId: string }
  | { operation: 'readReviewTodos'; sessionId: string }
  | { operation: 'readChat'; sessionId: string; options: NativeNotificationChatOptions }
  | { operation: 'answerQuestion'; sessionId: string; approvalId: string; answers: NativeUserInputAnswers }
  | { operation: 'decideApproval'; sessionId: string; approvalId: string; action: 'approve' | 'reject'; reason?: string }
  | { operation: 'chatMetadata'; sessionId: string }
  | { operation: 'presentation'; sessionId: string; eventId: string }
  | { operation: 'sendMessage'; sessionId: string; message: string; clientMessageId: string; attachments?: unknown[] }
  | { operation: 'completeTask'; taskId: string };

export type NativeNotificationDeviceOperation =
  | { operation: 'attentionSnapshot' }
  | (NativeNotificationEmployeeOperation & { employeeId: string });

// The private Mini Computer has no selected remote WebView session. Its
// document bridge exposes only account-bound, signed notification operations.
function phoneNotifications() {
  if (typeof window === 'undefined') return null;
  const target = window as unknown as {
    aglitNativeRuntime?: { kind: string; version: number };
    aglitMobileComputers?: { kind: string; version: number; notificationHistoryVersion?: number; notificationAction?(input: unknown): Promise<unknown> };
  };
  const bridge = target.aglitMobileComputers;
  return target.aglitNativeRuntime?.kind === 'mobile' && target.aglitNativeRuntime.version === 1 &&
    bridge?.version === 1 && bridge.kind === 'mobile-computers' && typeof bridge.notificationAction === 'function'
    ? bridge : null;
}

export function hasNativeNotificationAttention(): boolean {
  if (phoneNotifications()) return true;
  return typeof window !== 'undefined' && (window as any).__AGLIT_NATIVE_NOTIFICATION_ATTENTION_VERSION__ === 1;
}

export function hasNativeNotificationHistory(): boolean {
  const phone = phoneNotifications();
  if (phone) return phone.notificationHistoryVersion === 1;
  return hasNativeNotificationAttention() && (window as any).__AGLIT_NATIVE_NOTIFICATION_HISTORY_VERSION__ === 1;
}

export function hasNativeNotificationReview(): boolean {
  if (phoneNotifications()) return true;
  return hasNativeNotificationAttention() && (window as any).__AGLIT_NATIVE_NOTIFICATION_REVIEW_VERSION__ === 1;
}

export function hasNativeNotificationDeviceActions(): boolean {
  if (phoneNotifications()) return true;
  return typeof window !== 'undefined' && (window as any).__AGLIT_NATIVE_NOTIFICATION_ACTIONS_VERSION__ === 1;
}

export async function requestNativeNotificationDeviceAction<T>(
  input: NativeDeviceReadInput, operation: NativeNotificationDeviceOperation
): Promise<T> {
  const attention = operation.operation === 'attentionSnapshot' ||
    operation.operation === 'listApprovals' || operation.operation === 'decideApproval' ||
    operation.operation === 'readChat' || operation.operation === 'answerQuestion';
  const review = operation.operation === 'readReviewTask' || operation.operation === 'readReviewTodos';
  if (review ? !hasNativeNotificationReview() : attention ? !hasNativeNotificationAttention() : !hasNativeNotificationDeviceActions()) {
    throw Object.assign(new Error('Update Aglit to use notifications from other devices.'), { status: 426 });
  }
  try {
    const phone = phoneNotifications();
    if (phone) {
      input.signal?.throwIfAborted();
      const result = await phone.notificationAction!({ ...operation, deviceId: input.deviceId });
      input.signal?.throwIfAborted();
      if (phone !== phoneNotifications()) throw new Error('Notification account changed');
      return result as T;
    }
    return await requestNativeDeviceRead(input, { type: 'nativeNotificationDeviceAction', ...operation }) as T;
  } catch (error) {
    if (input.signal?.aborted) throw error;
    const status = (error as { status?: number })?.status;
    let message = 'The computer did not confirm the request. Check the linked chat before retrying.';
    if (status === 401 || status === 403 || status === 428) message = 'Check this computer’s verification and your access, then try again.';
    if (status === 408 || status === 502 || status === 503 || status === 504) message = 'The notification’s computer is unreachable. Check its connection and try again.';
    throw Object.assign(new Error(message), { status });
  }
}

export function hasNativeNotificationPresentation(): boolean {
  return typeof window !== 'undefined' &&
    (window as any).__AGLIT_NATIVE_NOTIFICATION_PRESENTATION_VERSION__ === 1;
}

export async function requestNativeNotificationPresentation(
  input: NativeDeviceReadInput,
  operation: Extract<NativeNotificationDeviceOperation, { operation: 'presentation' }>
): Promise<unknown> {
  if (!hasNativeNotificationPresentation()) {
    throw Object.assign(new Error('Update Aglit to view notification details from other computers.'), { status: 426 });
  }
  return requestNativeDeviceRead(input, { type: 'nativeNotificationDeviceAction', ...operation });
}

const nativeDeviceReads = new Map<string, {
  accept(value: unknown): void;
  reject(error: Error): void;
}>();
type NativeDeviceLane = { active: number; queue: Array<{ admit: () => void; priority: number }> };
const nativeDeviceReadLane: NativeDeviceLane = { active: 0, queue: [] };
// Settings can wait a minute for a model catalog, so they never hold the slots
// that answers, approvals and chat reads need.
const nativeDeviceSettingsLane: NativeDeviceLane = { active: 0, queue: [] };
const NATIVE_REQUEST_NOT_SENT = 'native_request_not_sent';

async function requestNativeDeviceRead(
  input: NativeDeviceReadInput,
  fields: Record<string, unknown>,
  settings?: 'read' | 'write'
): Promise<unknown> {
  if (!isNativeRemoteSessionContext()) throw Object.assign(new Error('Native device read unavailable'), { status: 403 });
  const target = window as any;
  // Task and settings calls name their own verified device; they do not depend on the selected one.
  const action = Boolean(settings) || fields.type === 'nativeDeviceTaskCancel' || fields.type === 'nativeDeviceTaskList' ||
    fields.type === 'nativeNotificationDeviceAction';
  if (target.__AGLIT_NATIVE_DEVICE_READ_VERSION__ !== 1) {
    throw Object.assign(new Error('Update Aglit to load other employees on this phone'), { status: 403 });
  }
  const scopedAsset = fields.type === 'nativeDeviceAssetRead' && hasNativeNotificationAttention();
  const assertCurrent = captureNativeScope(!action && !scopedAsset);
  const scopeId = target.__AGLIT_NATIVE_SESSION_SCOPE__;
  // Inventory reads can wait behind other computers and the task board. Give the
  // native handler its own bounded response window once a queue slot is available.
  const notification = fields.type === 'nativeNotificationDeviceAction';
  const visibleRead = notification && ['readChat', 'chatMetadata', 'readReviewTask', 'readReviewTodos'].includes(String(fields.operation));
  const inventoryRead = visibleRead || notification && (fields.operation === 'attentionSnapshot' ||
    fields.operation === 'listApprovals');
  // Keep explicit actions and visible cards ahead of bulk reads, preserving FIFO
  // within each tier. Never replay a decision or send on a busy bridge.
  // A task list is the visible Tasks page and its caller gives up after 12 s, queue
  // time included, so it runs with the inventory reads, ahead of background history.
  // A settings save runs ahead of settings reads, and lists over a whole team come last.
  const priority = settings ? (settings === 'write' ? 0 : fields.teamId || fields.path === '/agents' ? 2 : 1)
    : visibleRead || fields.type === 'nativeDeviceTaskCancel' || (notification &&
    ['answerQuestion', 'decideApproval', 'sendMessage', 'completeTask'].includes(String(fields.operation)))
    ? 0 : inventoryRead || fields.type === 'nativeDeviceTaskList' ? 1 : 2;
  const deadline = Date.now() + 20000;
  const lane = settings ? nativeDeviceSettingsLane : nativeDeviceReadLane;
  if (lane.queue.length >= 64) throw Object.assign(new Error('Native device reads busy'), { status: 429, code: NATIVE_REQUEST_NOT_SENT });
  await new Promise<void>((resolve, reject) => {
    if (input.signal?.aborted) { reject(Object.assign(new Error('Device read cancelled'), { name: 'AbortError', code: NATIVE_REQUEST_NOT_SENT })); return; }
    if (lane.active < 4) { lane.active += 1; resolve(); }
    else {
      const cleanup = () => { clearTimeout(timer); input.signal?.removeEventListener('abort', abort); };
      const remove = () => { const index = lane.queue.findIndex(entry => entry.admit === admit); if (index >= 0) lane.queue.splice(index, 1); cleanup(); };
      const abort = () => { remove(); reject(Object.assign(new Error('Device read cancelled'), { name: 'AbortError', code: NATIVE_REQUEST_NOT_SENT })); };
      const admit = () => { cleanup(); resolve(); };
      const timer = setTimeout(() => { remove(); reject(Object.assign(new Error('Native device read timed out'), { status: 408, code: NATIVE_REQUEST_NOT_SENT })); }, 20000);
      input.signal?.addEventListener('abort', abort, { once: true });
      const index = lane.queue.findIndex(entry => entry.priority > priority);
      lane.queue.splice(index < 0 ? lane.queue.length : index, 0, { admit, priority });
    }
  });
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    const next = lane.queue.shift();
    if (next) next.admit();
    else lane.active -= 1;
  };
  let draining = false;
  try {
    assertCurrent();
    if (input.signal?.aborted) throw Object.assign(new Error('Device read cancelled'), { name: 'AbortError' });
    if (typeof target.ReactNativeWebView?.postMessage !== 'function') throw Object.assign(new Error('Native device read unavailable'), { status: 403 });
    target.__AGLIT_HANDLE_NATIVE_DEVICE_READ_RESPONSE__ = (response: any) => {
      if (!response || typeof response.id !== 'string') return;
      const pending = nativeDeviceReads.get(response.id);
      if (!pending) return;
      if (response.error) pending.reject(Object.assign(new Error('Device request failed'), { status: response.error.status, code: response.error.code }));
      else pending.accept(response.result);
    };
    const id = crypto.randomUUID();
    const result = await new Promise<unknown>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        input.signal?.removeEventListener('abort', abort);
        nativeDeviceReads.delete(id);
        release();
      };
      // Cancelling the WebView caller cannot stop an already posted native
      // request. Hold its slot until the reply or watchdog to avoid native 429s.
      // A settings read is the exception: native stops it and replies at once.
      const abort = () => {
        draining = true;
        reject(Object.assign(new Error('Device read cancelled'), { name: 'AbortError' }));
        if (settings === 'read') target.ReactNativeWebView?.postMessage(JSON.stringify({ type: 'nativeDeviceSettingsCancel', id }));
      };
      // The native side stops a settings call after 60 s; wait for its answer.
      const timer = setTimeout(() => { cleanup(); reject(Object.assign(new Error('Native device read timed out'), { status: 408 })); },
        settings ? 65_000 : inventoryRead ? 20_000 : Math.max(0, deadline - Date.now()));
      nativeDeviceReads.set(id, {
        accept(value) { cleanup(); resolve(value); },
        reject(error) { cleanup(); reject(error); },
      });
      input.signal?.addEventListener('abort', abort, { once: true });
      try { target.ReactNativeWebView.postMessage(JSON.stringify({ ...fields, id, scopeId, deviceId: input.deviceId })); }
      catch (error) { cleanup(); reject(error); }
    });
    assertCurrent();
    if (input.signal?.aborted) throw Object.assign(new Error('Device read cancelled'), { name: 'AbortError' });
    return result;
  } finally {
    if (!draining) release();
  }
}

/** Only native-held, account-pinned device sessions can serve this bounded image read. */
export async function requestNativeDeviceAssetRead(
  input: NativeDeviceAssetInput
): Promise<{ dataBase64: string; contentType: string }> {
  const result = await requestNativeDeviceRead(input, { type: 'nativeDeviceAssetRead', path: input.path });
  const value = result as {
    dataBase64?: unknown; contentType?: unknown;
  };
  if (!value || typeof value.dataBase64 !== 'string' || value.dataBase64.length === 0 ||
      value.dataBase64.length > 5592408 || value.dataBase64.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.dataBase64) ||
      !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(String(value.contentType))) {
    throw Object.assign(new Error('Invalid native image response'), { status: 403 });
  }
  return { dataBase64: value.dataBase64, contentType: value.contentType as string };
}

export async function requestNativeDeviceRecentChats(input: NativeDeviceReadInput & {
  limit: number;
  offset: number;
  employeeId?: string;
  remoteAuthUserEmail?: string;
  includeHidden?: boolean;
}): Promise<unknown> {
  return requestNativeDeviceRead(input, {
    type: 'nativeDeviceRecentChats', limit: input.limit, offset: input.offset,
    ...(input.employeeId !== undefined ? { employeeId: input.employeeId } : {}),
    ...(input.remoteAuthUserEmail !== undefined ? { remoteAuthUserEmail: input.remoteAuthUserEmail } : {}),
    ...(input.includeHidden !== undefined ? { includeHidden: input.includeHidden } : {}),
  });
}

export function hasNativeDeviceTaskCancel(): boolean {
  return typeof window !== 'undefined' && (window as any).__AGLIT_NATIVE_DEVICE_TASK_CANCEL_VERSION__ === 1;
}

export async function requestNativeDeviceTaskCancel<T>(input: NativeDeviceReadInput & { body: unknown }): Promise<T> {
  if (!hasNativeDeviceTaskCancel()) {
    throw Object.assign(new Error('Update Aglit to cancel tasks on other verified devices.'), { status: 403 });
  }
  try {
    return await requestNativeDeviceRead(input, { type: 'nativeDeviceTaskCancel', body: input.body }) as T;
  } catch (error) {
    if (input.signal?.aborted) throw error;
    throw Object.assign(new Error('The device did not confirm cancellation. Check the task before retrying.'), {
      status: (error as { status?: number })?.status,
    });
  }
}

export function hasNativeDeviceTaskList(): boolean {
  return typeof window !== 'undefined' && (window as any).__AGLIT_NATIVE_DEVICE_TASK_LIST_VERSION__ === 1;
}

/** Read-only task list on another verified device through the native-held session. */
export async function requestNativeDeviceTaskList<T>(input: NativeDeviceReadInput & { body: unknown }): Promise<T> {
  if (!hasNativeDeviceTaskList()) {
    throw Object.assign(new Error('Update Aglit to load tasks from other verified devices.'), { status: 403 });
  }
  return await requestNativeDeviceRead(input, { type: 'nativeDeviceTaskList', body: input.body }) as T;
}

/** The main phone bridge, which holds sessions for other computers; the in-app browser has none. */
export function hasNativeDeviceReads(): boolean {
  return typeof window !== 'undefined' && (window as any).__AGLIT_NATIVE_DEVICE_READ_VERSION__ === 1;
}

/** Employee Settings on another verified device through the native-held session. */
export async function requestNativeDeviceSettings<T>(
  input: NativeDeviceReadInput, request: DeviceSettingsRequest, access: 'read' | 'write'
): Promise<T> {
  if ((window as any).__AGLIT_NATIVE_DEVICE_SETTINGS_VERSION__ !== 1) {
    throw Object.assign(new Error('Close and reopen the Aglit app to finish updating it, then try again.'), { status: 426 });
  }
  const send = () => requestNativeDeviceRead(input, { ...request, type: 'nativeDeviceSettings' }, access) as Promise<T>;
  try {
    try { return await send(); }
    catch (error) {
      // The phone can drop a computer's good reply, for example when that computer's session is
      // replaced meanwhile. A read changes nothing, so ask once more. A code means the reason is
      // known, and a status of 408 or above means waiting again would not help.
      const { status, code, message } = error as { status?: number; code?: string; message?: string };
      if (access !== 'read' || input.signal?.aborted || code || (status ?? 0) >= 408) throw error;
      console.warn('[native-device-settings] read failed, asking again', { deviceId: input.deviceId,
        method: request.method, path: request.path, status, reason: message });
      return await send();
    }
  } catch (error) {
    const timedOut = input.signal?.reason?.name === 'TimeoutError';
    if (input.signal?.aborted && !timedOut) throw error;
    const failure = error as { status?: number; code?: string; message?: string };
    const status = timedOut ? 408 : failure.status;
    console.warn('[native-device-settings] failed', { deviceId: input.deviceId, method: request.method, path: request.path,
      status, code: failure.code, reason: failure.message });
    // Only 'device_answered' is the computer's own reply. After any other failure a save may still have been applied.
    const answered = failure.code === 'device_answered';
    const silent = status === 408 || status === 502 || status === 503 || status === 504;
    let message = `The computer could not complete this request${status ? ` (${status})` : ''}. Try again.`;
    if (failure.code === 'MOBILE_DEVICE_VERIFICATION_REQUIRED')
      message = 'Verify this computer first: choose it in the Employees list, then open its settings again.';
    else if (failure.code === NATIVE_REQUEST_NOT_SENT)
      message = 'Your phone is still busy with other requests, so this one was not sent. Try again.';
    else if (failure.code === 'desktop_updating') message = 'This computer is installing an update. Try again in a minute.';
    else if (answered && (status === 401 || status === 403))
      message = 'This computer refused the request. Check that your account can manage it.';
    else if (access === 'write' && (silent || !answered))
      message = 'This computer did not confirm the change. Check that it is online, then reopen these settings to see what was saved.';
    else if (silent) message = 'This computer isn’t responding. Check that it is on and online, then try again.';
    throw Object.assign(new Error(message), { status, code: failure.code });
  }
}

function captureNativeScope(requireSelectedDevice = true): () => void {
  const target = window as any;
  const scope = target.__AGLIT_NATIVE_SESSION_SCOPE__;
  const deviceId = getNativeRemoteDeviceId();
  if (typeof scope !== 'string' || !scope || (requireSelectedDevice && !deviceId))
    throw new Error('Native identity scope is unavailable');
  return () => {
    if (scope !== target.__AGLIT_NATIVE_SESSION_SCOPE__ || (requireSelectedDevice && deviceId !== getNativeRemoteDeviceId()))
      throw new Error('Native identity scope changed');
  };
}

export async function getNativeRemoteBootstrapKeys(): Promise<{
  encryptionKeyPair: { privateKey: null; publicKeyBase64: string };
  signingKeyInfo: { publicKeyBase64: string; algorithm: 'Ed25519' | 'RSA-SHA256' };
} | null> {
  if (!isNativeRemoteSessionContext()) return null;
  const target = window as any;
  const assertCurrent = captureNativeScope();
  const bridge = target.__AGLIT_MOBILE_CRYPTO_REQUEST__;
  if (typeof bridge !== 'function') throw new Error('Native encryption bridge is unavailable');
  const encryption = await bridge({ operation: 'getKeyInfo' });
  assertCurrent();
  const signing = target.__AGLIT_RESTORED_SIGNING_KEYS__;
  if (
    !encryption?.publicKeyBase64 ||
    encryption.algorithm !== 'ECDH-P256' ||
    !signing?.publicKeyBase64 ||
    !['Ed25519', 'RSA-SHA256'].includes(signing.algorithm)
  ) {
    throw new Error('Native client public keys are unavailable');
  }
  return {
    encryptionKeyPair: { privateKey: null, publicKeyBase64: encryption.publicKeyBase64 },
    signingKeyInfo: { publicKeyBase64: signing.publicKeyBase64, algorithm: signing.algorithm },
  };
}

export async function commitNativeRemoteBootstrap(
  bootstrap: {
    authenticatedEmail: string | null;
    sessionId: string | null;
    sessionToken: string | null;
    serverEncryptionPublicKey: string | null;
    deviceIdentityProof?: unknown;
    clientEnrollment?: unknown;
    verifiedIdentityFingerprint?: string;
    identityVerifiedByUser?: boolean;
  },
  clientEncryptionPublicKey: string,
  expected: { deviceId: string | null; accountId: string | null; detached?: boolean }
): Promise<void> {
  if (!isNativeRemoteSessionContext()) return;
  const target = window as any;
  const assertCurrent = captureNativeScope();
  if (
    !expected.accountId ||
    bootstrap.authenticatedEmail?.trim().toLowerCase() !== expected.accountId ||
    !expected.deviceId ||
    (!expected.detached && expected.deviceId !== getNativeRemoteDeviceId())
  ) {
    throw new Error('Native bootstrap account or device mismatch');
  }
  const bridge = target.__AGLIT_MOBILE_CRYPTO_REQUEST__;
  if (typeof bridge !== 'function') throw new Error('Native identity bridge is unavailable');
  if (expected.detached && target.__AGLIT_NATIVE_TEAM_APPROVAL_VERSION__ !== 1)
    throw new Error('The native app needs an update to verify multiple teams together.');
  const payload = {
    type: 'remoteSessionCommitted',
    version: 1,
    scopeId: target.__AGLIT_NATIVE_SESSION_SCOPE__,
    deviceId: expected.deviceId,
    authenticatedEmail: bootstrap.authenticatedEmail,
    sessionId: bootstrap.sessionId,
    sessionToken: bootstrap.sessionToken,
    serverPublicKey: bootstrap.serverEncryptionPublicKey,
    clientEncryptionPublicKey,
    deviceIdentityProof: bootstrap.deviceIdentityProof,
    clientEnrollment: bootstrap.clientEnrollment,
    verifiedIdentityFingerprint: bootstrap.verifiedIdentityFingerprint,
    identityVerifiedByUser: bootstrap.identityVerifiedByUser,
  };
  assertCurrent();
  if (target.__AGLIT_MOBILE_CRYPTO_REQUEST__ !== bridge)
    throw new Error('Native identity bridge changed');
  const accepted = await bridge({
    operation: expected.detached ? 'commitTeamBootstrap' : 'commitBootstrap',
    payload,
  });
  assertCurrent();
  if (accepted !== true) throw new Error('Native device identity verification failed');
  if (!expected.detached) target.__AGLIT_REMOTE_SESSION_ID__ = payload.sessionId;
}
