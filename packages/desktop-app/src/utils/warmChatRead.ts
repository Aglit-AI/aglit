import type { SessionConversation } from '@aglit-ai/types';
import { getRemoteUserEmail, REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT } from '../config/api-auth-storage';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';

// Presentation receipts only, never persisted or accepted by an API as permission.
// The closure belongs to the exact channel that completed the protected read.
type Receipt = { workspace: string | null; current: () => boolean };
const receipts = new Map<string, Receipt>();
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
export const clearWarmChatReads = () => { receipts.clear(); revoked.clear(); blocked.clear(); invalidation++; publish(); };
export function revokeWarmChatRead(account: string | null, device: string, session: string) {
  const email = account?.replace(/^email:/, '').trim().toLowerCase();
  let removed = false;
  for (const [id] of receipts) {
    const [owner, target, , chat] = JSON.parse(id);
    if (owner === email && target === device && chat === session) { receipts.delete(id); removed = true; }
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
  if (!current() || !conversation.id || !conversation.agentId ||
      (conversation.sessionContext?.deviceId && conversation.sessionContext.deviceId !== device)) return;
  blocked.delete(scopeKey(account, device, conversation.id));
  const id = key(account, device, conversation.agentId, conversation.id);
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
export function captureWarmChatRead(
  account: string | null, device: string | null | undefined, conversation: SessionConversation
): (() => boolean) | null {
  const email = account?.startsWith('email:') ? account.slice(6).trim().toLowerCase() : null;
  const owned = responseReceipts.get(conversation);
  if (!email || !device || !owned || owned.id !== key(email, device, conversation.agentId, conversation.id)) return null;
  return () => getRemoteUserEmail()?.trim().toLowerCase() === email &&
    receipts.get(owned.id) === owned.receipt && owned.receipt.current() &&
    owned.receipt.workspace === (conversation.sessionContext?.workspaceId ?? null) &&
    (!conversation.sessionContext?.deviceId || conversation.sessionContext.deviceId === device);
}
export function hasWarmChatRead(
  account: string | null, device: string | null | undefined, conversation: SessionConversation | null | undefined
): boolean {
  const email = account?.startsWith('email:') ? account.slice(6).trim().toLowerCase() : null;
  if (!email || email !== getRemoteUserEmail()?.trim().toLowerCase() || !device || !conversation ||
      conversation.sessionContext?.deviceId !== device || conversation.sessionContext?.__aglitPlaceholderSnapshot) return false;
  const receipt = receipts.get(key(email, device, conversation.agentId, conversation.id));
  return Boolean(receipt && receipt.workspace === (conversation.sessionContext?.workspaceId ?? null) && receipt.current());
}
if (typeof window !== 'undefined') {
  window.addEventListener(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, clearWarmChatReads);
  window.addEventListener('storage', event => { if (!event.key || /^(aglit\.remoteSession\.|aglit\.remoteUser\.|aglit\.publicChat\.)/.test(event.key)) clearWarmChatReads(); });
}
useRemoteScopeStore.subscribe((state, previous) => {
  if (state.cacheEpoch !== previous.cacheEpoch) clearWarmChatReads();
});
