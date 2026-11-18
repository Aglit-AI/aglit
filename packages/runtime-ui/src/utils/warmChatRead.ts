import { useWebChatDockStore } from '../stores/webChatDockStore';
import { getRemoteRuntime } from '../config/remote-runtime';
import { isCustomerHostGuestView, customerHostChatDeviceMatches, customerHostChatReadScope, customerHostTransportGeneration, subscribeCustomerHostTransport } from '../api/customer-host-transport';
import type {CustomerHostChatReadScope,CustomerHostChatReadReceipt} from '../../../host-setup-shared/src/contracts/customer-host-sdk';
import type { NativeChatReadBridge, NativeChatReadReceipt, NativeChatReadScope } from '../../../desktop-app/shared/native/native-chat-read';
import type { SessionConversation } from '@aglit-ai/types';
import { getPublicChatAuthSessionId, getPublicChatAuthGeneration, PUBLIC_CHAT_AUTH_CHANGED_EVENT, getRemoteUserEmail, REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT } from '../config/api-auth-storage';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';

// Presentation receipts only, never persisted or accepted by an API as permission.
// The closure belongs to the exact channel that completed the protected read.
type Receipt = { workspace: string | null; current: () => boolean };
const receipts = new Map<string, Receipt>();
type LocalReceipt = { receipt: NativeChatReadReceipt | CustomerHostChatReadReceipt; workspace: string | null; current: () => boolean };
const localReceipts = new Map<string, LocalReceipt>();
const localResponses = new WeakMap<SessionConversation, { id: string; owned: LocalReceipt }>();
let nativeBridge: NativeChatReadBridge | undefined;
export function nativeChatReadScope(): NativeChatReadScope | null {
  try {
    if (getRemoteRuntime().enabled || getPublicChatAuthSessionId() || isCustomerHostGuestView()) return null;
    const bridge = typeof window !== 'undefined'
      ? (window as Window & { electronAPI?: { nativeChatRead?: NativeChatReadBridge } }).electronAPI?.nativeChatRead
      : undefined;
    if (!bridge) return null;
    if (nativeBridge !== bridge) {
      nativeBridge = bridge;
      bridge.onInvalidated(clearWarmChatReads);
    }
    const scope = bridge.scope();
    return scope?.kind === 'native-local' && typeof scope.namespace === 'string' && scope.namespace.length > 0 &&
      Number.isSafeInteger(scope.epoch) && scope.epoch >= 0 ? scope : null;
  } catch { return null; }
}
export function customerChatReadScope():CustomerHostChatReadScope|null{
  if(getRemoteRuntime().enabled||getPublicChatAuthSessionId())return null;
  return customerHostChatReadScope();
}
const sameLocalScope = (receipt: NativeChatReadScope | CustomerHostChatReadScope): boolean => {
  const scope = receipt.kind==='customer-host'?customerChatReadScope():nativeChatReadScope();
  return scope?.namespace === receipt.namespace && scope.epoch === receipt.epoch;
};
const localKey = (account: string | null, device: string, agent: string, session: string) =>
  JSON.stringify([account, device, agent, session]);
// The host receipt names the original physical guest; native route state may use
// its code-owned agent presentation alias. The response must still match the
// physical receipt exactly before it can create a presentation hint.
const receiptDeviceMatches = (
  receipt: NativeChatReadReceipt | CustomerHostChatReadReceipt, device: string
): boolean => receipt.deviceId === device ||
  (receipt.kind === 'customer-host' && Boolean(receipt.deviceId) &&
    customerHostChatDeviceMatches(device, receipt.deviceId, receipt.employeeId));
export function rememberNativeWarmChatRead(
  account: string | null, device: string, conversation: SessionConversation,
  receipt: NativeChatReadReceipt | CustomerHostChatReadReceipt, current: () => boolean
): void {
  if (!current() || !['native-local','customer-host'].includes(receipt.kind) || !sameLocalScope(receipt) ||
      !receiptDeviceMatches(receipt, device) || receipt.sessionId !== conversation.id || receipt.employeeId !== conversation.employeeId ||
      conversation.sessionContext?.deviceId !== receipt.deviceId || conversation.sessionContext?.__aglitPlaceholderSnapshot ||
      receipt.kind==='customer-host'&&receipt.workspaceId!==(conversation.sessionContext?.workspaceId??null)) return;
  const id = localKey(account, device, conversation.employeeId, conversation.id);
  const runtime = JSON.stringify(getRemoteRuntime());
  const publicGeneration = getPublicChatAuthGeneration();
  const customerGeneration = customerHostTransportGeneration();
  const owned = { receipt, workspace: conversation.sessionContext?.workspaceId ?? null, current: () =>
    current() && JSON.stringify(getRemoteRuntime()) === runtime &&
    getPublicChatAuthGeneration() === publicGeneration && customerHostTransportGeneration() === customerGeneration,
  };
  localReceipts.delete(id);
  localReceipts.set(id, owned);
  localResponses.set(conversation, { id, owned });
  blocked.delete(scopeKey(account, device, conversation.id));
  while (localReceipts.size > 64) localReceipts.delete(localReceipts.keys().next().value!);
  publish();
}
const currentLocalReceipt = (owned: LocalReceipt, conversation: SessionConversation, device: string): boolean =>
  sameLocalScope(owned.receipt) && owned.current() &&
  receiptDeviceMatches(owned.receipt, device) && owned.receipt.sessionId === conversation.id && owned.receipt.employeeId === conversation.employeeId &&
  owned.workspace === (conversation.sessionContext?.workspaceId ?? null) &&
  (conversation.sessionContext?.deviceId === owned.receipt.deviceId ||
    conversation.sessionContext?.deviceId === device) &&
  !conversation.sessionContext?.__aglitPlaceholderSnapshot;
const responseReceipts = new WeakMap<SessionConversation, { id: string; receipt: Receipt }>();
const listeners = new Set<() => void>();
let revision = 0;
let invalidation = 0;
const revoked = new Map<string, number>();
const blocked = new Set<string>();
const scopeKey = (account: string | null, device: string | null | undefined, session: string | null | undefined) =>
  JSON.stringify([account?.replace(/^email:/, '').trim().toLowerCase(), device, session]);
const key = (account: string, device: string, agent: string, session: string) =>
  JSON.stringify([account, device, agent, session]);
const publish = () => { revision++; listeners.forEach(listener => listener()); };
export const subscribeWarmChatReads = (listener: () => void) => {
  listeners.add(listener); return () => { listeners.delete(listener); };
};
export const warmChatReadRevision = () => revision;
export const warmChatReadInvalidation = (account: string | null, device?: string | null, session?: string | null) =>
  `${invalidation}:${revoked.get(scopeKey(account, device, session)) ?? 0}`;
export const clearWarmChatReads = () => { receipts.clear(); localReceipts.clear(); revoked.clear(); blocked.clear(); invalidation++; publish(); };
export function revokeWarmChatRead(account: string | null, device: string, session: string) {
  const email = account?.replace(/^email:/, '').trim().toLowerCase();
  let removed = false;
  for (const [id] of receipts) {
    const [owner, target, , chat] = JSON.parse(id);
    if (owner === email && target === device && chat === session) { receipts.delete(id); removed = true; }
  }
  for (const [id] of localReceipts) {
    const [owner, target, , chat] = JSON.parse(id);
    if (owner === account && target === device && chat === session) { localReceipts.delete(id); removed = true; }
  }
  const scope = scopeKey(account, device, session);
  // Fence a concurrent late success even on a cold read. Repeated failures cannot
  // create a reauthorization/render retry loop while this scope remains blocked.
  if (!removed && blocked.has(scope)) return;
  blocked.add(scope);
  revoked.set(scope, (revoked.get(scope) ?? 0) + 1);
  if (revoked.size > 64) { revoked.clear(); blocked.clear(); invalidation++; }
  publish();
}
export function rememberWarmChatRead(
  account: string, device: string, conversation: SessionConversation, current: () => boolean
) {
  if (!current() || !conversation.id || !conversation.employeeId ||
      (conversation.sessionContext?.deviceId && conversation.sessionContext.deviceId !== device)) return;
  blocked.delete(scopeKey(account, device, conversation.id));
  const id = key(account, device, conversation.employeeId, conversation.id);
  receipts.delete(id);
  const receipt = { workspace: conversation.sessionContext?.workspaceId ?? null, current };
  receipts.set(id, receipt);
  responseReceipts.set(conversation, { id, receipt });
  // Bound in-memory presentation hints independently of transcript persistence.
  while (receipts.size > 64) receipts.delete(receipts.keys().next().value!);
  publish();
}
// Fence an in-flight result with the exact protected response that issued it.
// A different concurrent read of this chat must never authorize an older payload.
/** A remote read must never select the local Desktop navigation path. */
export function hasNativeLocalChatRead(account: string | null, device: string | null | undefined, employee: string, session: string): boolean {
  if (!device) return false;
  const owned = localReceipts.get(localKey(account, device, employee, session));
  return Boolean(owned && owned.receipt.kind === 'native-local' &&
    sameLocalScope(owned.receipt) && owned.current() && owned.receipt.deviceId === device);
}
export function captureWarmChatRead(
  account: string | null, device: string | null | undefined, conversation: SessionConversation
): (() => boolean) | null {
  const local = localResponses.get(conversation);
  if (device && local && local.id === localKey(account, device, conversation.employeeId, conversation.id))
    return () => localReceipts.get(local.id) === local.owned && currentLocalReceipt(local.owned, conversation, device);
  const email = account?.startsWith('email:') ? account.slice(6).trim().toLowerCase() : null;
  const owned = responseReceipts.get(conversation);
  if (!email || !device || !owned || owned.id !== key(email, device, conversation.employeeId, conversation.id)) return null;
  return () => getRemoteUserEmail()?.trim().toLowerCase() === email &&
    receipts.get(owned.id) === owned.receipt && owned.receipt.current() &&
    owned.receipt.workspace === (conversation.sessionContext?.workspaceId ?? null) &&
    (!conversation.sessionContext?.deviceId || conversation.sessionContext.deviceId === device);
}
export function hasWarmChatRead(
  account: string | null, device: string | null | undefined, conversation: SessionConversation | null | undefined
): boolean {
  if (device && conversation) {
    const local = localReceipts.get(localKey(account, device, conversation.employeeId, conversation.id));
    if (local) return currentLocalReceipt(local, conversation, device);
  }
  const email = account?.startsWith('email:') ? account.slice(6).trim().toLowerCase() : null;
  if (!email || email !== getRemoteUserEmail()?.trim().toLowerCase() || !device || !conversation ||
      conversation.sessionContext?.deviceId !== device || conversation.sessionContext?.__aglitPlaceholderSnapshot) return false;
  const receipt = receipts.get(key(email, device, conversation.employeeId, conversation.id));
  return Boolean(receipt && receipt.workspace === (conversation.sessionContext?.workspaceId ?? null) && receipt.current());
}
const connectionCredentialKey = /^aglit\.remoteSession\.(?:token|sessionId|binding\.v1)(?:\.scope\.v2\.|$)/;
if (typeof window !== 'undefined') {
  window.addEventListener(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, event => {
    const key = (event as CustomEvent<{ key?: string }>).detail?.key;
    // Session credentials belong to the selected connection. Their
    // rotation/navigation must not reset every independently authenticated chat.
    // Each receipt's current() still fences its original transport and account.
    if (key != null && connectionCredentialKey.test(key)) publish();
    else clearWarmChatReads();
  });
  window.addEventListener(PUBLIC_CHAT_AUTH_CHANGED_EVENT, clearWarmChatReads);
  window.addEventListener('storage', event => {
    if (!event.key || /^(aglit\.remoteUser\.|aglit\.publicChat\.)/.test(event.key)) clearWarmChatReads();
    else if (event.key.startsWith('aglit.remoteSession.')) {
      if (connectionCredentialKey.test(event.key)) publish();
      else clearWarmChatReads();
    }
  });
}
useRemoteScopeStore.subscribe((state, previous) => {
  if (state.cacheEpoch !== previous.cacheEpoch || state.enabled !== previous.enabled) {
    clearWarmChatReads();
  } else if (state.deviceId !== previous.deviceId || state.apiBasePath !== previous.apiBasePath ||
      state.pageBasePath !== previous.pageBasePath || state.authReady !== previous.authReady ||
      state.activeContext !== previous.activeContext) {
    // Selection/readiness changes are not account or chat revocation. Notify
    // receipt consumers without changing mounted chats' hydration identities.
    publish();
  }
});

subscribeCustomerHostTransport(clearWarmChatReads);

useWebChatDockStore.subscribe((state, previous) => {
  if (state.accountScopeKey !== previous.accountScopeKey) clearWarmChatReads();
});
