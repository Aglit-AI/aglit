import { useEffect, useRef, useState } from 'react';
import type { SessionConversation } from '@aglit-ai/types';

import { getRuntimeAPI } from '../api/runtime-api';
import { customerHostChatDeviceMatches, subscribeCustomerHostTransport } from '../api/customer-host-transport';
import { privateNativeRuntimeBridge, subscribePrivateNativeRuntimeInvalidation } from '../api/private-native-runtime';
import { chatReadReconnectDelay, isConfirmedMissingChatError, shouldRevokeChatRead } from '../utils/restoredChatRead';
import { deviceCooldownRemaining } from '../utils/deviceReachability';
import { resolveSessionTaskId } from '../utils/persistedTaskTitle';
import { captureWarmChatRead, nativeChatReadScope, revokeWarmChatRead } from '../utils/warmChatRead';
import { deleteRecentChatSnapshot, readRecentChatSnapshot } from '../utils/recentChatSnapshotCache';
import { readLegacyNativeChatDevice } from '../utils/legacyNativeDockChat';
import { followOpenTaskReassignment } from '../utils/taskReassignmentNavigation';
import { initialDockChatIndexes } from '../components/chat/multi-chat/webChatDockLayout';
import { IdentitySingleFlight } from '../components/chat/multi-chat/identitySingleFlight';
import { INITIAL_CHAT_HISTORY_READ } from '../constants/sessionHistoryPagination';
import { useSessionConversationStore } from '../stores/sessionConversationStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import {
  REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT,
  REMOTE_SESSION_TOKEN_STORAGE_KEY,
  REMOTE_USER_EMAIL_STORAGE_KEY,
  REMOTE_SESSION_ID_STORAGE_KEY,
  REMOTE_SESSION_CLIENT_ID_STORAGE_KEY,
} from '../config/api-auth-storage';
import { type MiniChatDescriptor, miniChatIdentityKey, requiresDockChatRead, useWebChatDockStore } from '../stores/webChatDockStore';
import { readDocumentVisibility, useDocumentVisibility } from './useDocumentVisibility';

const SAVED_CHAT_READ_CONCURRENCY = 3;

/** Why a saved chat's content is not showing. The card itself always stays open. */
export type SavedDockChatStatus = 'retrying' | 'no-access' | 'other-computer' | 'deleted' | 'unavailable';
type SavedDockChatStatuses = { account: string | null; byKey: Record<string, SavedDockChatStatus> };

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

/**
 * Each saved chat's content needs a fresh authorized read. This never removes a
 * chat from the dock: only the person's own close does. A failed read reports why.
 */
export function useRestoredDockChatState(
  chats: MiniChatDescriptor[],
  accountScopeKey: string | null,
  layoutRestoring = false
): {
  authorizedChatKeys: string[];
  chatStatuses: Record<string, SavedDockChatStatus>;
  restoring: boolean;
  retry: () => void;
} {
  const isDocumentVisible = useDocumentVisibility();
  const [verified, setVerified] = useState<{ account: string | null; keys: string[] }>({
    account: null,
    keys: [],
  });
  const [statuses, setStatuses] = useState<SavedDockChatStatuses>({ account: null, byKey: {} });
  const selectedDeviceId = useRemoteScopeStore(state => state.deviceId);
  const statusesRef = useRef(statuses);
  statusesRef.current = statuses;
  const [refreshEpoch, setRefreshEpoch] = useState(0);
  const [retryRevision, setRetryRevision] = useState(0);
  const [restoreReads] = useState(() => new IdentitySingleFlight());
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
      if (!readDocumentVisibility() || restorationInFlight.current) return;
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
    if (!accountScopeKey || layoutRestoring || !isDocumentVisible || !readDocumentVisibility()) return;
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
    const currentRequest = () => !cancelled && readDocumentVisibility() && accountRef.current === accountScopeKey &&
      generation.current === requestGeneration && nativeOwnerGeneration.current === ownerGeneration &&
      privateNativeRuntimeBridge() === nativeBridge;
    restorationInFlight.current = true;
    const current = verifiedRef.current;
    const savedChats = chatsRef.current.filter(requiresDockChatRead);
    const identities = new Set(savedChats.map(miniChatIdentityKey));
    for (const key of retryCounts.keys()) {
      if (!identities.has(key)) retryCounts.delete(key);
    }
    const keys = new Set(
      current.account === accountScopeKey ? current.keys.filter(key => identities.has(key)) : []
    );
    if (checked.current.account !== accountScopeKey || checked.current.epoch !== refreshEpoch) {
      checked.current = { account: accountScopeKey, epoch: refreshEpoch, keys: new Set() };
    }
    const checkedKeys = checked.current.keys;
    // Selecting the computer permits a fresh scoped read, never a cached grant.
    if (selectedDeviceId && statusesRef.current.account === accountScopeKey) {
      for (const chat of savedChats) {
        if (chat.deviceId !== selectedDeviceId) continue;
        const key = miniChatIdentityKey(chat);
        if (statusesRef.current.byKey[key] === 'other-computer') checkedKeys.delete(key);
      }
    }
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
    const setStatus = (key: string, status: SavedDockChatStatus | null) => setStatuses(previous => {
      const byKey = previous.account === accountScopeKey ? previous.byKey : {};
      if ((byKey[key] ?? null) === status && previous.account === accountScopeKey) return previous;
      const next = { ...byKey };
      if (status) next[key] = status;
      else delete next[key];
      return { account: accountScopeKey, byKey: next };
    });
    const legacyScope = nativeChatReadScope();
    const legacyBridge = legacyScope ? window.electronAPI?.nativeChatRead : undefined;
    const missing = savedChats.filter(chat => (chat.deviceId || legacyBridge) && !checkedKeys.has(miniChatIdentityKey(chat)));
    const publish = (batchComplete = false) => {
      const next = {
        account: accountScopeKey,
        keys: [...identities].filter(key => keys.has(key)),
      };
      const previous = verifiedRef.current;
      // A finished batch redraws so `restoring` reads the newly checked keys. A batch that
      // had nothing to check changes nothing: do not redraw every open chat for it.
      if ((!batchComplete || !missing.length) && previous.account === next.account &&
          previous.keys.length === next.keys.length &&
          previous.keys.every((key, index) => key === next.keys[index])) return;
      verifiedRef.current = next;
      setVerified(next);
    };
    // Restore the saved viewport before spending reads on off-screen cards.
    const savedLayout = chatsRef.current;
    const initialPages = new Set(
      initialDockChatIndexes(savedLayout, accountScopeKey)
        .map(index => miniChatIdentityKey(savedLayout[index]))
    );
    const initialOrder = new Map([...initialPages].map((key, index) => [key, index]));
    const prioritized = [...missing].sort((a, b) =>
      (initialOrder.get(miniChatIdentityKey(a)) ?? Number.MAX_SAFE_INTEGER) -
      (initialOrder.get(miniChatIdentityKey(b)) ?? Number.MAX_SAFE_INTEGER)
    );
    void (async () => {
      const restoreChat = (chat: MiniChatDescriptor) => {
        // One read per chat identity, with a bounded number of restores in flight.
        const deviceKey = chat.deviceId || `native-layout:${legacyScope?.namespace}`;
        return (async () => {
          if (!currentRequest()) return;
          const key = miniChatIdentityKey(chat);
          // Ask for the newest compact page in the same authorized request,
          // including minimized saved chats. Rechecks of already-open scopes
          // do not replace an active transcript with a new initial page.
          const initialPage = initialPages.has(key);
          let includeFirstPage = !keys.has(key) && (initialPage || chat.openReason === 'restored');
          const cacheIdentity = initialPage && includeFirstPage && chat.deviceId && accountScopeKey.startsWith('email:')
            ? { account: accountScopeKey, deviceId: chat.deviceId, employeeId: chat.employeeId, sessionId: chat.sessionId }
            : null;
          let silentReconnect = false;
          const readQueued = () => restoreReads.run(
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
              if (!currentRequest() || !initialPages.has(key) || keys.has(key) ||
                  retryCounts.has(key) || delayMs === null) throw error;
              // Wait outside the device queue so the cooldown takes no read slot.
              includeFirstPage = false;
              silentReconnect = true;
              await waitForRestoreRetry(controller.signal, Math.max(delayMs, deviceCooldownRemaining(chat.deviceId)));
              if (!currentRequest()) throw error;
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
            const matchesChat = (candidate: SessionConversation) => {
              const candidateDeviceId = candidate.sessionContext?.deviceId;
              return candidate.id === chat.sessionId && candidate.employeeId === chat.employeeId &&
                (candidateDeviceId == null || typeof candidateDeviceId === 'string') &&
                customerHostChatDeviceMatches(chat.deviceId, candidateDeviceId, chat.employeeId);
            };
            if (!matchesChat(conversation)) {
              if (cacheIdentity) void deleteRecentChatSnapshot(cacheIdentity);
              checkedKeys.add(key);
              revoke(key);
              setStatus(key, 'unavailable');
              return;
            }
            const taskId = resolveSessionTaskId(conversation);
            const destination = conversation.sessionContext?.reassignmentTarget;
            if (taskId && destination && await followOpenTaskReassignment(
              chat, destination, taskId, controller.signal
            ).catch(() => false)) return;
            if (!currentRequest()) return;
            // A close in another browser or device clears unread state there; it never
            // closes this browser's card. Only this person's close here removes it.
            const updateHistory = (history: SessionConversation) =>
              useSessionConversationStore.getState().updateConversation(chat.sessionId, {
                ...history,
                sessionContext: { ...history.sessionContext, deviceId: deviceKey },
              });
            // Only a successful scoped metadata fallback may use a disk
            // snapshot. A fresh page never waits for storage or reads twice.
            const cached = !includeFirstPage && cacheIdentity && await Promise.race([
              readRecentChatSnapshot(cacheIdentity),
              waitForRestoreRetry(controller.signal, 150).then(() => null),
            ]);
            if (!currentRequest()) return;
            const cachedHistory = cached && !cached.sessionContext?.__aglitPlaceholderSnapshot && cached.messages.some(message =>
              message.role === 'assistant' && !message.hidden && message.messageType !== 'thought' &&
              message.metadata?.isReasoning !== true && typeof message.content === 'string' && Boolean(message.content.trim())
            ) ? cached : null;
            const cacheMatchesWorkspace = cachedHistory &&
              (cachedHistory.sessionContext?.workspaceId ?? null) === (conversation.sessionContext?.workspaceId ?? null);
            if (cachedHistory && !cacheMatchesWorkspace && cacheIdentity) void deleteRecentChatSnapshot(cacheIdentity);
            const canPaintCache = cacheMatchesWorkspace &&
              captureWarmChatRead(accountScopeKey, chat.deviceId, conversation)?.();
            if (includeFirstPage) updateHistory(conversation);
            if (canPaintCache) {
              updateHistory({
                ...conversation,
                title: conversation.title || cachedHistory.title,
                messages: cachedHistory.messages,
                toolExecutions: [],
                sessionContext: {
                  ...conversation.sessionContext,
                  nextMessageOffset: cachedHistory.messages.length,
                  loadedMessageCount: cachedHistory.messages.length,
                  hasOlderMessages: Boolean(cachedHistory.sessionContext?.hasOlderMessages ||
                    Number(conversation.sessionContext?.totalMessages) > cachedHistory.messages.length),
                  nextToolExecutionOffset: 0,
                  loadedToolExecutionCount: 0,
                  hasOlderToolExecutions: Number(conversation.sessionContext?.totalToolCalls) > 0,
                },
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
            setStatus(key, null);
            // Publish each authenticated identity in saved layout order without
            // waiting for another device. The dock reserves pending positions.
            publish();
            if (cachedHistory) {
              try {
                const refreshed = await getRuntimeAPI().getChat(chat.sessionId, chat.employeeId,
                  INITIAL_CHAT_HISTORY_READ, chat.deviceId,
                  { revalidateAuthorization: true, signal: controller.signal });
                if (!currentRequest()) return;
                if (refreshed.success === false) throw refreshed;
                const latest = (refreshed.conversation ?? refreshed.chat) as SessionConversation | undefined;
                if (latest && matchesChat(latest) &&
                    (latest.sessionContext?.workspaceId ?? null) === (conversation.sessionContext?.workspaceId ?? null)) {
                  if (useWebChatDockStore.getState().chats.some(candidate => miniChatIdentityKey(candidate) === key)) {
                    updateHistory(latest);
                  }
                } else if (latest) {
                  throw Object.assign(new Error('Chat identity mismatch'), { code: 'chat_identity_mismatch' });
                }
              } catch (error) {
                if (!currentRequest() || !shouldRevokeChatRead(error)) return;
                if (chat.deviceId) revokeWarmChatRead(accountScopeKey, chat.deviceId, chat.sessionId);
                throw error;
              }
            }
          } catch (error) {
            if (!currentRequest()) return;
            const deleted = isConfirmedMissingChatError(error);
            const denied = shouldRevokeChatRead(error);
            if (denied) {
              if (cacheIdentity) void deleteRecentChatSnapshot(cacheIdentity);
              revoke(key);
            }
            const attempt = retryCounts.get(key) ?? (silentReconnect ? 1 : 0);
            const delayMs = chatReadReconnectDelay(error, attempt);
            // The card stays either way; it shows why its content is missing.
            const status = (error as { status?: number } | null)?.status;
            const otherComputer = chat.deviceId && chat.deviceId !== selectedDeviceId &&
              (status === 401 || status === 403);
            // Retry eligibility says nothing about device presence (e.g. 429 or
            // a scope change). Leave the first retries in the loading shell.
            const readStatus = delayMs === null ? 'unavailable' : attempt >= 2 ? 'retrying' : null;
            setStatus(key, deleted ? 'deleted' : denied ? (otherComputer ? 'other-computer' : 'no-access')
              : keys.has(key) ? null : readStatus);
            if (delayMs !== null) {
              retryCounts.set(key, attempt + 1);
              retryDelayMs = Math.min(retryDelayMs, Math.max(delayMs, deviceCooldownRemaining(chat.deviceId)));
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
      };
      // A large saved layout must leave capacity for the selected device's auth and media.
      let nextChat = 0;
      await Promise.all(Array.from({ length: Math.min(SAVED_CHAT_READ_CONCURRENCY, prioritized.length) }, async () => {
        while (currentRequest() && nextChat < prioritized.length) {
          await restoreChat(prioritized[nextChat++]);
        }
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
  }, [accountScopeKey, savedIdentityKey, refreshEpoch, retryRevision, restoreReads, layoutRestoring, isDocumentVisible, selectedDeviceId]);

  return {
    // Retry the authenticated reads; cached layout never grants access to content.
    retry: () => {
      if (!readDocumentVisibility() || restorationInFlight.current) return;
      checked.current.keys.clear();
      setRefreshEpoch(epoch => epoch + 1);
    },
    authorizedChatKeys: verified.account === accountScopeKey ? verified.keys : [],
    chatStatuses: statuses.account === accountScopeKey ? statuses.byKey : {},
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
