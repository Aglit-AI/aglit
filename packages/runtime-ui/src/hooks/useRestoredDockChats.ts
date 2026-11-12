import { useEffect, useRef, useState } from 'react';
import type { SessionConversation } from '@aglit-ai/types';

import { getRuntimeAPI } from '../api/runtime-api';
import { customerHostChatDeviceMatches, subscribeCustomerHostTransport } from '../api/customer-host-transport';
import { privateNativeRuntimeBridge, subscribePrivateNativeRuntimeInvalidation } from '../api/private-native-runtime';
import { isConfirmedMissingChatError } from '../utils/restoredChatRead';
import { resolveSessionTaskId } from '../utils/persistedTaskTitle';
import { IdentityBoundedQueue } from '../components/chat/multi-chat/identityBoundedQueue';
import {
  REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT,
  REMOTE_SESSION_TOKEN_STORAGE_KEY,
  REMOTE_SESSION_ID_STORAGE_KEY,
  REMOTE_SESSION_CLIENT_ID_STORAGE_KEY,
} from '../config/api-auth-storage';
import { type MiniChatDescriptor, miniChatIdentityKey, useWebChatDockStore } from '../stores/webChatDockStore';
import {
  type AuthorizedRemoteScope,
  isAuthorizedRemoteScope,
} from '../utils/remoteBootstrapFailurePolicy';

/** Restoring a saved layout requires a fresh read of each otherwise-unverified chat. */
export function useRestoredDockChatState(
  chats: MiniChatDescriptor[],
  accountScopeKey: string | null,
  authorizedScopes?: AuthorizedRemoteScope[],
  layoutRestoring = false
): { authorizedChatKeys: string[]; restoring: boolean } {
  const [verified, setVerified] = useState<{ account: string | null; keys: string[] }>({
    account: null,
    keys: [],
  });
  const [restoredAccount, setRestoredAccount] = useState<string | null>(null);
  const [refreshEpoch, setRefreshEpoch] = useState(0);
  const [deviceQueues] = useState(() => new Map<string, IdentityBoundedQueue>());
  const deviceRequests = useRef(new Map<string, Promise<void>>());
  const generation = useRef(0);
  const nativeOwnerGeneration = useRef(0);
  const restorationInFlight = useRef(false);
  const checked = useRef({ account: accountScopeKey, epoch: 0, keys: new Set<string>() });
  const accountRef = useRef(accountScopeKey);
  const chatsRef = useRef(chats);
  const scopesRef = useRef(authorizedScopes);
  const verifiedRef = useRef(verified);
  accountRef.current = accountScopeKey;
  chatsRef.current = chats;
  scopesRef.current = authorizedScopes;
  verifiedRef.current = verified;
  const identityKey = JSON.stringify(chats.map(miniChatIdentityKey));
  const scopeKey = JSON.stringify(authorizedScopes);

  useEffect(() => {
    const refresh = () => {
      // Focus is not a principal change. Keep already verified surfaces mounted while the
      // server rechecks them; a rejected read removes that identity as soon as it answers.
      // Let the current batch finish: repeatedly changing foreground must not abort and
      // restart otherwise healthy employee reads before they can authorize their chats.
      if (restorationInFlight.current) return;
      setRefreshEpoch(epoch => epoch + 1);
    };
    const resetCredentials = (event: Event) => {
      const key = event instanceof CustomEvent ? event.detail?.key : null;
      if (
        key === REMOTE_SESSION_TOKEN_STORAGE_KEY ||
        key === REMOTE_SESSION_ID_STORAGE_KEY ||
        key === REMOTE_SESSION_CLIENT_ID_STORAGE_KEY
      ) {
        // These belong to the selected page's transport, which other tabs can rotate.
        // Off-scope reads authenticate with their own account/device/workspace session
        // in scoped-remote-request; they never borrow these mutable credentials.
        // Cancelling their batch here makes successful restores restart indefinitely.
        return;
      }
      nativeOwnerGeneration.current++;
      const empty = { account: accountRef.current, keys: [] };
      verifiedRef.current = empty;
      setVerified(empty);
      setRestoredAccount(null);
      // Principal changes must interrupt the old batch even when focus refreshes coalesce.
      setRefreshEpoch(epoch => epoch + 1);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    const nativeInvalidated = () => resetCredentials(new Event('native-owner-invalidated'));
    const unsubscribeNative = subscribePrivateNativeRuntimeInvalidation(nativeInvalidated);
    const unsubscribeHost = subscribeCustomerHostTransport(nativeInvalidated);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, resetCredentials);
    return () => {
      unsubscribeNative();
      unsubscribeHost();
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, resetCredentials);
    };
  }, []);

  useEffect(() => {
    if (verifiedRef.current.account !== accountScopeKey) {
      checked.current = { account: accountScopeKey, epoch: refreshEpoch, keys: new Set() };
      const empty = { account: accountScopeKey, keys: [] };
      verifiedRef.current = empty;
      setVerified(empty);
      setRestoredAccount(null);
    }
    // A selected employee's runtime is not the account's authorization boundary.
    // Even with no ready page scope, independently authenticate each saved chat.
    // Descriptors remain hidden until that exact read succeeds.
    if (!accountScopeKey || !scopesRef.current) return;
    let cancelled = false;
    const controller = new AbortController();
    const requestGeneration = ++generation.current;
    const ownerGeneration = nativeOwnerGeneration.current;
    const nativeBridge = privateNativeRuntimeBridge();
    const currentRequest = () => !cancelled && accountRef.current === accountScopeKey &&
      generation.current === requestGeneration && nativeOwnerGeneration.current === ownerGeneration &&
      privateNativeRuntimeBridge() === nativeBridge;
    restorationInFlight.current = true;
    const current = verifiedRef.current;
    const identities = new Set(chatsRef.current.map(miniChatIdentityKey));
    const keys = new Set(
      current.account === accountScopeKey ? current.keys.filter(key => identities.has(key)) : []
    );
    if (checked.current.account !== accountScopeKey || checked.current.epoch !== refreshEpoch) {
      checked.current = { account: accountScopeKey, epoch: refreshEpoch, keys: new Set() };
    }
    const checkedKeys = checked.current.keys;
    // Closing a window ends that check's lifetime. Reopening the same identity
    // must authorize it again, even before the next focus/credential epoch.
    for (const key of checkedKeys) {
      if (!identities.has(key)) checkedKeys.delete(key);
    }
    const revoke = (key: string) => {
      keys.delete(key);
      const latest = verifiedRef.current;
      if (latest.account === accountScopeKey && latest.keys.includes(key)) {
        const next = { account: accountScopeKey, keys: latest.keys.filter(value => value !== key) };
        verifiedRef.current = next;
        setVerified(next);
      }
    };
    const missing = chatsRef.current.filter(
      chat =>
        chat.deviceId &&
        !checkedKeys.has(miniChatIdentityKey(chat)) &&
        (chat.openReason === 'restored' || !scopesRef.current?.some(scope =>
          isAuthorizedRemoteScope(scope, {
            deviceId: chat.deviceId ?? null,
          })
        ))
    );
    const publish = () => {
      const next = {
        account: accountScopeKey,
        keys: [...identities].filter(key => keys.has(key)),
      };
      verifiedRef.current = next;
      setVerified(next);
    };
    void (async () => {
      await Promise.all(missing.map(chat => {
        // Each employee has an independent lane. Keep tails across effects while
        // cancelled reads finish; an offline employee cannot delay another one's restore.
        const deviceKey = chat.deviceId!;
        let queue = deviceQueues.get(deviceKey);
        if (!queue) {
          queue = new IdentityBoundedQueue(1);
          deviceQueues.set(deviceKey, queue);
        }
        const deviceQueue = queue;
        const previous = deviceRequests.current.get(deviceKey) ?? Promise.resolve();
        // A cancelled prior scope must release this device's verification lane.
        const request = previous.catch(() => {}).then(async () => {
          if (!currentRequest()) return;
          const key = miniChatIdentityKey(chat);
          try {
            const result = await deviceQueue.run(
              JSON.stringify([accountScopeKey, key, requestGeneration]),
              () =>
                !currentRequest()
                  ? Promise.resolve(null)
                  : getRuntimeAPI().getChat(
                      chat.sessionId,
                      chat.employeeId,
                      { includeMessages: false, includeToolExecutions: false, includeFullToolData: false },
                      chat.deviceId,
                      { revalidateAuthorization: true, timeoutMs: 8_000, signal: controller.signal }
                    )
            );
            if (!currentRequest()) return;
            if (!result || result.success === false) {
              checkedKeys.add(key);
              revoke(key);
              return;
            }
            const conversation = (result.conversation ?? result.chat) as
              | SessionConversation
              | undefined;
            const context = conversation?.sessionContext as Record<string, unknown> | undefined;
            if (
              !conversation ||
              conversation.id !== chat.sessionId ||
              conversation.employeeId !== chat.employeeId ||
              (context?.deviceId != null && typeof context.deviceId !== 'string') ||
              !customerHostChatDeviceMatches(
                chat.deviceId, context?.deviceId as string | null | undefined, chat.employeeId
              )
            ) {
              checkedKeys.add(key);
              revoke(key);
              return;
            }
            // Account layouts omit task metadata. Recover the binding from this
            // authorized read before showing the card, including minimized/offscreen
            // cards that will not hydrate a transcript to deduplicate themselves.
            const taskId = resolveSessionTaskId(conversation);
            if (taskId && taskId !== chat.taskId) {
              useWebChatDockStore.getState().updateChat(chat, { taskId });
            }
            keys.add(key);
            checkedKeys.add(key);
            // Publish each authenticated identity in saved layout order without
            // waiting for another device. The dock reserves pending positions.
            publish();
          } catch (error) {
            if (!currentRequest()) return;
            if (isConfirmedMissingChatError(error)) {
              useWebChatDockStore.getState().forgetMissingRestoredChat(accountScopeKey, chat);
            }
            checkedKeys.add(key);
            // Saved descriptors are layout only. Failed reads never grant or retain visibility.
            revoke(key);
          }
        }).finally(() => {
          if (deviceRequests.current.get(deviceKey) === request) {
            deviceRequests.current.delete(deviceKey);
            deviceQueues.delete(deviceKey);
          }
        });
        deviceRequests.current.set(deviceKey, request);
        return request;
      }));
      if (currentRequest()) {
        // These grants remain in memory and are reset on credential changes.
        keys.forEach(key => checkedKeys.add(key));
        publish();
        setRestoredAccount(accountScopeKey);
      }
    })().catch(() => {
      // Scope switches intentionally abort old reads. Consume that cancellation
      // instead of forwarding an unhandled rejection to the native WebView.
      if (!currentRequest()) return;
      // Unexpected batch failures still grant nothing; only authenticated reads
      // above may publish restored chats.
      for (const chat of missing) revoke(miniChatIdentityKey(chat));
      setRestoredAccount(accountScopeKey);
      console.warn('[ChatDock] Restored chat verification did not complete.');
    }).finally(() => {
      if (generation.current === requestGeneration) restorationInFlight.current = false;
    });
    return () => {
      cancelled = true;
      if (generation.current === requestGeneration) restorationInFlight.current = false;
      controller.abort();
    };
  }, [accountScopeKey, identityKey, scopeKey, refreshEpoch, deviceQueues, layoutRestoring]);

  return {
    authorizedChatKeys: verified.account === accountScopeKey ? verified.keys : [],
    restoring: Boolean(
      authorizedScopes &&
      accountScopeKey &&
      (restoredAccount !== accountScopeKey ||
        chats.some(
          chat =>
            chat.deviceId &&
            (chat.openReason === 'restored' || !authorizedScopes.some(scope =>
              isAuthorizedRemoteScope(scope, {
                deviceId: chat.deviceId ?? null,
              })
            )) &&
            !(
              checked.current.account === accountScopeKey &&
              checked.current.keys.has(miniChatIdentityKey(chat))
            )
        ))
    ),
  };
}

export function useRestoredDockChats(
  chats: MiniChatDescriptor[],
  accountScopeKey: string | null,
  authorizedScopes?: AuthorizedRemoteScope[]
): string[] {
  return useRestoredDockChatState(chats, accountScopeKey, authorizedScopes).authorizedChatKeys;
}
