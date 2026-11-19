import { useEffect, useRef, useState } from 'react';
import type { SessionConversation } from '@aglit-ai/types';

import { getRuntimeAPI } from '../api/runtime-api';
import { customerHostChatDeviceMatches, isCustomerHostGuestView, subscribeCustomerHostTransport } from '../api/customer-host-transport';
import { privateNativeRuntimeBridge, subscribePrivateNativeRuntimeInvalidation } from '../api/private-native-runtime';
import { chatReadReconnectDelay, isConfirmedMissingChatError, shouldRevokeChatRead } from '../utils/restoredChatRead';
import { resolveSessionTaskId } from '../utils/persistedTaskTitle';
import { nativeChatReadScope } from '../utils/warmChatRead';
import { readLegacyNativeChatDevice } from '../utils/legacyNativeDockChat';
import { followOpenTaskReassignment } from '../utils/taskReassignmentNavigation';
import { IdentityBoundedQueue } from '../components/chat/multi-chat/identityBoundedQueue';
import { INITIAL_CHAT_HISTORY_READ } from '../constants/sessionHistoryPagination';
import { useSessionConversationStore } from '../stores/sessionConversationStore';
import {
  REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT,
  REMOTE_SESSION_TOKEN_STORAGE_KEY,
  REMOTE_USER_EMAIL_STORAGE_KEY,
  REMOTE_SESSION_ID_STORAGE_KEY,
  REMOTE_SESSION_CLIENT_ID_STORAGE_KEY,
} from '../config/api-auth-storage';
import { type MiniChatDescriptor, miniChatIdentityKey, requiresDockChatRead, useWebChatDockStore } from '../stores/webChatDockStore';

function waitForRestoreRetry(signal: AbortSignal, delayMs: number): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const complete = () => {
      window.clearTimeout(timer);
      signal.removeEventListener('abort', complete);
      resolve();
    };
    const timer = window.setTimeout(complete, delayMs);
    signal.addEventListener('abort', complete, { once: true });
  });
}

/** Restoring a saved layout requires a fresh read of each otherwise-unverified chat. */
export function useRestoredDockChatState(
  chats: MiniChatDescriptor[],
  accountScopeKey: string | null,
  layoutRestoring = false
): { authorizedChatKeys: string[]; restoring: boolean; retry: () => void } {
  const [verified, setVerified] = useState<{ account: string | null; keys: string[] }>({
    account: null,
    keys: [],
  });
  const [refreshEpoch, setRefreshEpoch] = useState(0);
  const [retryRevision, setRetryRevision] = useState(0);
  const [deviceQueues] = useState(() => new Map<string, IdentityBoundedQueue>());
  const generation = useRef(0);
  const nativeOwnerGeneration = useRef(0);
  const restorationInFlight = useRef(false);
  const reconnectAttempts = useRef({ account: accountScopeKey, counts: new Map<string, number>() });
  const checked = useRef({ account: accountScopeKey, epoch: 0, keys: new Set<string>() });
  const accountRef = useRef(accountScopeKey);
  const chatsRef = useRef(chats);
  const verifiedRef = useRef(verified);
  accountRef.current = accountScopeKey;
  chatsRef.current = chats;
  verifiedRef.current = verified;
  const savedIdentityKey = JSON.stringify(chats.filter(requiresDockChatRead).map(miniChatIdentityKey));

  useEffect(() => {
    const refresh = () => {
      // Focus is not a principal change. Keep already verified surfaces mounted while the
      // server rechecks them; only confirmed deletion or access denial revokes visibility.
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
        key === REMOTE_SESSION_CLIENT_ID_STORAGE_KEY ||
        key === REMOTE_USER_EMAIL_STORAGE_KEY
      ) {
        // These belong to the selected page's transport, which other tabs can rotate.
        // Off-scope reads authenticate with their own account/device/workspace session
        // in scoped-remote-request; they never borrow these mutable credentials.
        // The device's cached email is also a transport hint. Account changes
        // arrive through accountScopeKey or the native principal invalidation.
        return;
      }
      nativeOwnerGeneration.current++;
      const empty = { account: accountRef.current, keys: [] };
      verifiedRef.current = empty;
      setVerified(empty);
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
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, resetCredentials);
    return () => {
      unsubscribeNative();
      unsubscribeHost();
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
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
    }
    // A selected employee's runtime is not the account's authorization boundary.
    // Even with no ready page scope, independently authenticate each saved chat.
    // Descriptors remain hidden until that exact read succeeds.
    // Resolve the account layout before reading individual saved chats. Otherwise
    // the cached layout starts a batch that the server snapshot immediately aborts.
    if (!accountScopeKey || layoutRestoring) return;
    if (reconnectAttempts.current.account !== accountScopeKey) {
      reconnectAttempts.current = { account: accountScopeKey, counts: new Map() };
    }
    const retryCounts = reconnectAttempts.current.counts;
    let retryDelayMs = 30_000;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const retryKeys = new Set<string>();
    const controller = new AbortController();
    const requestGeneration = ++generation.current;
    const ownerGeneration = nativeOwnerGeneration.current;
    const nativeBridge = privateNativeRuntimeBridge();
    const currentRequest = () => !cancelled && accountRef.current === accountScopeKey &&
      generation.current === requestGeneration && nativeOwnerGeneration.current === ownerGeneration &&
      privateNativeRuntimeBridge() === nativeBridge;
    restorationInFlight.current = true;
    const current = verifiedRef.current;
    const savedChats = chatsRef.current.filter(requiresDockChatRead);
    const identities = new Set(savedChats.map(miniChatIdentityKey));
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
    const legacyScope = nativeChatReadScope();
    const legacyBridge = legacyScope ? window.electronAPI?.nativeChatRead : undefined;
    const missing = savedChats.filter(chat => (chat.deviceId || legacyBridge) && !checkedKeys.has(miniChatIdentityKey(chat)));
    const publish = (batchComplete = false) => {
      const next = {
        account: accountScopeKey,
        keys: [...identities].filter(key => keys.has(key)),
      };
      const previous = verifiedRef.current;
      if (!batchComplete && previous.account === next.account && previous.keys.length === next.keys.length &&
          previous.keys.every((key, index) => key === next.keys[index])) return;
      verifiedRef.current = next;
      setVerified(next);
    };
    // The dock normally opens at its recent end. Seed a small first page
    // in the same authenticated read for those initially visible cards.
    const initialPages = new Set(
      chatsRef.current.filter(chat => !chat.minimized).slice(-4).map(miniChatIdentityKey)
    );
    const prioritized = [
      ...missing.filter(chat => initialPages.has(miniChatIdentityKey(chat))),
      ...missing.filter(chat => !initialPages.has(miniChatIdentityKey(chat))),
    ];
    void (async () => {
      await Promise.all(prioritized.map(chat => {
        // Keep a small bounded lane per device across effects. A slow saved chat
        // must not prevent another chat on that device from becoming visible.
        const deviceKey = chat.deviceId || `native-layout:${legacyScope?.namespace}`;
        let queue = deviceQueues.get(deviceKey);
        if (!queue) {
          queue = new IdentityBoundedQueue(2);
          deviceQueues.set(deviceKey, queue);
        }
        const deviceQueue = queue;
        return (async () => {
          if (!currentRequest()) return;
          const key = miniChatIdentityKey(chat);
          let includeFirstPage = initialPages.has(key) && !keys.has(key);
          let silentReconnect = false;
          const readQueued = () => deviceQueue.run(
            JSON.stringify([accountScopeKey, key, requestGeneration]),
            async () => {
              if (!currentRequest()) return null;
              if (!chat.deviceId) {
                if (legacyBridge && legacyScope) {
                  const deviceId = await readLegacyNativeChatDevice(legacyBridge, legacyScope, chat);
                  if (deviceId && currentRequest()) {
                    useWebChatDockStore.getState().restoreChatDevice(accountScopeKey, chat, deviceId);
                  }
                }
                // The new identity must pass the ordinary scoped read before mounting.
                return null;
              }
              const read = () => getRuntimeAPI().getChat(
                chat.sessionId,
                chat.employeeId,
                includeFirstPage
                  ? INITIAL_CHAT_HISTORY_READ
                  : { includeMessages: false, includeToolExecutions: false },
                chat.deviceId,
                {
                  revalidateAuthorization: true,
                  ...(silentReconnect ? { silentReconnect } : {}),
                  timeoutMs: isCustomerHostGuestView() ? 30_000 : 8_000,
                  signal: controller.signal,
                }
              );
              try {
                return await read();
              } catch (error) {
                const failure = error as { status?: number; retryAfterMs?: number } | null;
                if (!currentRequest() || !includeFirstPage || failure?.retryAfterMs != null ||
                    shouldRevokeChatRead(error) ||
                    ![500, 502, 503, 504].includes(failure?.status ?? 0)) throw error;
                // A failed transcript page cannot establish whether the saved chat is
                // accessible. Read the same scoped conversation without history.
                includeFirstPage = false;
                return read();
              }
            }
          );
          try {
            let result: Awaited<ReturnType<typeof readQueued>>;
            try {
              result = await readQueued();
            } catch (error) {
              const delayMs = chatReadReconnectDelay(error, 0);
              if (!currentRequest() || !initialPages.has(key) || keys.has(key) || delayMs === null) throw error;
              // Wait outside the device queue so the cooldown takes no read slot.
              includeFirstPage = false;
              silentReconnect = true;
              await waitForRestoreRetry(controller.signal, delayMs);
              if (!currentRequest() || document.visibilityState === 'hidden') throw error;
              result = await readQueued();
            }
            if (!currentRequest()) return;
            if (!result) return;
            if (result.success === false) throw result;
            const conversation = (result.conversation ?? result.chat) as
              | SessionConversation
              | undefined;
            if (!conversation) {
              checkedKeys.add(key);
              return;
            }
            const context = conversation?.sessionContext as Record<string, unknown> | undefined;
            if (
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
            const taskId = resolveSessionTaskId(conversation);
            const destination = conversation.sessionContext?.reassignmentTarget;
            if (taskId && destination && await followOpenTaskReassignment(
              chat, destination, taskId, controller.signal
            ).catch(() => false)) return;
            if (!currentRequest()) return;
            if (includeFirstPage) {
              useSessionConversationStore.getState().updateConversation(chat.sessionId, {
                ...conversation,
                sessionContext: { ...conversation.sessionContext, deviceId: deviceKey },
              });
            }
            // Account layouts omit task metadata. Recover the binding from this
            // authorized read before showing the card, including minimized/offscreen
            // cards that will not hydrate a transcript to deduplicate themselves.
            if (taskId && taskId !== chat.taskId) {
              useWebChatDockStore.getState().updateChat(chat, { taskId });
            }
            retryCounts.delete(key);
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
            if (shouldRevokeChatRead(error)) revoke(key);
            const attempt = retryCounts.get(key) ?? (silentReconnect ? 1 : 0);
            const delayMs = chatReadReconnectDelay(error, attempt);
            if (delayMs !== null) {
              retryCounts.set(key, attempt + 1);
              retryDelayMs = Math.min(retryDelayMs, delayMs);
              retryKeys.add(key);
              // This is still reconnecting, not a failed saved chat. Keep the
              // quiet loading shell and any previously authorized transcript.
              checkedKeys.delete(key);
            } else {
              retryCounts.delete(key);
              checkedKeys.add(key);
            }
            // A timeout, 5XX, or transport failure is not deletion or revocation.
            // Keep an already verified chat mounted; never authorize a new one here.
          }
        })();
      }));
      if (currentRequest()) {
        // These grants remain in memory and are reset on credential changes.
        keys.forEach(key => { if (!retryKeys.has(key)) checkedKeys.add(key); });
        publish(true);
      }
    })().catch(() => {
      // Account and saved-layout changes abort obsolete reads. Consume cancellation
      // instead of forwarding an unhandled rejection to the native WebView.
      if (!currentRequest()) return;
      // Unexpected batch failures grant nothing and do not revoke earlier reads.
      // Principal changes are still handled by the generation guard above.
      missing.forEach(chat => checkedKeys.add(miniChatIdentityKey(chat)));
      publish(true);
      console.warn('[ChatDock] Restored chat verification did not complete.');
    }).finally(() => {
      if (generation.current === requestGeneration) restorationInFlight.current = false;
      if (currentRequest() && retryKeys.size) {
        const retry = () => {
          if (!currentRequest()) return;
          if (document.visibilityState === 'hidden') {
            retryTimer = setTimeout(retry, 30_000);
            return;
          }
          for (const key of retryKeys) checkedKeys.delete(key);
          setRetryRevision(value => value + 1);
        };
        retryTimer = setTimeout(retry, retryDelayMs);
      }
    });
    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
      if (generation.current === requestGeneration) restorationInFlight.current = false;
      controller.abort();
    };
  }, [accountScopeKey, savedIdentityKey, refreshEpoch, retryRevision, deviceQueues, layoutRestoring]);

  return {
    // Retry the authenticated reads; cached layout never grants access to content.
    retry: () => {
      if (restorationInFlight.current) return;
      checked.current.keys.clear();
      setRefreshEpoch(epoch => epoch + 1);
    },
    authorizedChatKeys: verified.account === accountScopeKey ? verified.keys : [],
    restoring: Boolean(
      accountScopeKey && chats.some(chat =>
        chat.deviceId && requiresDockChatRead(chat) &&
        (checked.current.account !== accountScopeKey ||
          !checked.current.keys.has(miniChatIdentityKey(chat))
        )
      )
    ),
  };
}
