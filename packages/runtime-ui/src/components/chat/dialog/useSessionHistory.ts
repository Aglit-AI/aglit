import { isCustomerHostGuestView, customerHostChatReadAvailable } from '../../../api/customer-host-transport';
import { nativeChatReadScope } from '../../../utils/warmChatRead';
import { useCallback, useLayoutEffect, useRef, useSyncExternalStore, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import { isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import type { SessionConversation, SessionMessage, ToolExecutionRecord } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../../api/runtime-api';
import { resolveRuntimeChatConversation } from './runtimeChatResponse';
import { readHistoryWithRecovery } from './historyRecovery';
import { getPublicChatAuthSessionId, getRemoteUserEmail } from '../../../config/api-auth-storage';
import { isRemoteScopeChangedAbort } from '../../../utils/remoteScopeAbort';
import { getRemoteRuntime } from '../../../config/remote-runtime';
import { getMessageIdentityKeys } from '../../../stores/dedupeSessionMessages';
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';
import { captureWarmChatRead, subscribeWarmChatReads, warmChatReadInvalidation } from '../../../utils/warmChatRead';
import { useWebChatDockStore } from '../../../stores/webChatDockStore';
import {
  mergeSessionContext,
  useSessionConversationStore,
} from '../../../stores/sessionConversationStore';
import {
  conversationToEvents,
  dedupeSessionToolExecutions,
  dedupeToolExecutions,
  ensureDate,
  insertSessionEventByTimestamp,
  logRecentChatDebug,
  sanitizeConversationUserMessages,
} from './chatDialogStateHelpers';

const OLDER_HISTORY_TIMEOUT_MS = 15_000;

async function withOlderReadDeadline<Result>(read: (signal: AbortSignal) => Promise<Result>) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new DOMException('Older history request timed out', 'TimeoutError');
        reject(error);
        controller.abort(error);
      }, OLDER_HISTORY_TIMEOUT_MS);
    });
    return await Promise.race([read(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export type SessionHistoryPaginationState = {
  reconnectingOlder?: boolean;
  nextMessageCursor?: string | null;
  loadedMessages: number;
  loadedToolExecutions: number;
  totalMessages: number;
  totalToolExecutions: number;
  hasOlderMessages: boolean;
  hasOlderToolExecutions: boolean;
  loadingOlder: boolean;
  olderLoadFailed?: boolean;
};

type UseSessionHistoryParams = {
  employeeId: string;
  deviceId?: string | null;
  sessionId: string | null;
  resolvedEmployeeId: string | null | undefined;
  currentSession: SessionConversation | null;
  sessionIdRef: MutableRefObject<string | null>;
  sessionEventsRef: MutableRefObject<Record<string, Array<any>>>;
  sessionContextRef: MutableRefObject<Record<string, any>>;
  historyPaginationBySession: Record<string, SessionHistoryPaginationState>;
  setHistoryPaginationBySession: Dispatch<
    SetStateAction<Record<string, SessionHistoryPaginationState>>
  >;
  setCurrentSession: Dispatch<SetStateAction<SessionConversation | null>>;
  olderSessionHistoryPageSize: number;
};

export const defaultHistoryPaginationState = (): SessionHistoryPaginationState => ({
  loadedMessages: 0,
  loadedToolExecutions: 0,
  totalMessages: 0,
  totalToolExecutions: 0,
  hasOlderMessages: false,
  hasOlderToolExecutions: false,
  loadingOlder: false,
});

export const useSessionHistory = ({
  employeeId,
  deviceId,
  sessionId,
  resolvedEmployeeId,
  currentSession,
  sessionIdRef,
  sessionEventsRef,
  sessionContextRef,
  historyPaginationBySession,
  setHistoryPaginationBySession,
  setCurrentSession,
  olderSessionHistoryPageSize,
}: UseSessionHistoryParams) => {
  const historyEmployeeId = currentSession?.employeeId ?? employeeId ?? resolvedEmployeeId ?? null;
  const historySessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
  const accountScopeKey = useWebChatDockStore(state => state.accountScopeKey);
  const cacheEpoch = useRemoteScopeStore(state => state.cacheEpoch);
  const readInvalidation = useSyncExternalStore(subscribeWarmChatReads,
    () => warmChatReadInvalidation(accountScopeKey, deviceId, historySessionId),
    () => warmChatReadInvalidation(accountScopeKey, deviceId, historySessionId));
  const mounted = useRef({ active: false, generation: 0 });
  useLayoutEffect(() => {
    mounted.current = { active: true, generation: mounted.current.generation + 1 };
    return () => { mounted.current = { active: false, generation: mounted.current.generation + 1 }; };
  }, []);
  const historyScopeKey = JSON.stringify([accountScopeKey, deviceId ?? null, historyEmployeeId, cacheEpoch, readInvalidation]);
  const historyIdentity = JSON.stringify([
    accountScopeKey, deviceId ?? null, historyEmployeeId, historySessionId, cacheEpoch, readInvalidation,
  ]);
  const latestHistoryIdentity = useRef({ key: historyIdentity, generation: 0 });
  if (latestHistoryIdentity.current.key !== historyIdentity) {
    latestHistoryIdentity.current = {
      key: historyIdentity,
      generation: latestHistoryIdentity.current.generation + 1,
    };
  }
  const paginationScopeRef = useRef(historyScopeKey);
  const inFlightOlder = useRef<{ identity: string; token: symbol } | null>(null);

  const deriveHistoryPaginationState = useCallback(
    (
      conversation: SessionConversation,
      current?: SessionHistoryPaginationState
    ): SessionHistoryPaginationState => {
      const context = conversation.sessionContext ?? {};
      const totalMessages =
        typeof context.totalMessages === 'number' && Number.isFinite(context.totalMessages)
          ? Math.max(0, Math.trunc(context.totalMessages))
          : (conversation.messages?.length ?? 0);
      const totalToolExecutions =
        typeof context.totalToolCalls === 'number' && Number.isFinite(context.totalToolCalls)
          ? Math.max(0, Math.trunc(context.totalToolCalls))
          : (conversation.toolExecutions?.length ?? 0);
      const loadedMessages =
        typeof context.nextMessageOffset === 'number' && Number.isFinite(context.nextMessageOffset)
          ? Math.max(0, Math.trunc(context.nextMessageOffset))
          : typeof context.loadedMessageCount === 'number' &&
              Number.isFinite(context.loadedMessageCount)
            ? Math.max(0, Math.trunc(context.loadedMessageCount))
            : (conversation.messages?.length ?? 0);
      const loadedToolExecutions =
        typeof context.nextToolExecutionOffset === 'number' &&
        Number.isFinite(context.nextToolExecutionOffset)
          ? Math.max(0, Math.trunc(context.nextToolExecutionOffset))
          : typeof context.loadedToolExecutionCount === 'number' &&
              Number.isFinite(context.loadedToolExecutionCount)
            ? Math.max(0, Math.trunc(context.loadedToolExecutionCount))
            : (conversation.toolExecutions?.length ?? 0);
      const hasOlderMessages =
        typeof context.hasOlderMessages === 'boolean'
          ? context.hasOlderMessages
          : loadedMessages < totalMessages;
      const hasOlderToolExecutions =
        typeof context.hasOlderToolExecutions === 'boolean'
          ? context.hasOlderToolExecutions
          : loadedToolExecutions < totalToolExecutions;

      // Refreshes can have the same page size after new rows arrive. Once
      // that boundary was exhausted, an equally deep latest window must not
      // reopen it. A final older page can still clear an available boundary.
      const adoptNativeCursor = context.nativeHistory === true &&
        typeof context.nextMessageCursor === 'string' && context.nextMessageCursor.length > 0 &&
        current?.hasOlderMessages && !current.nextMessageCursor;
      const preserveMessageBoundary = current && !adoptNativeCursor && (
        current.loadedMessages > loadedMessages ||
        (current.loadedMessages > 0 && current.loadedMessages === loadedMessages &&
          !current.hasOlderMessages)
      );
      const preserveToolBoundary = current && (
        current.loadedToolExecutions > loadedToolExecutions ||
        (current.loadedToolExecutions > 0 &&
          current.loadedToolExecutions === loadedToolExecutions &&
          !current.hasOlderToolExecutions)
      );

      return {
        loadedMessages: preserveMessageBoundary ? current.loadedMessages : loadedMessages,
        loadedToolExecutions: current
          ? Math.max(current.loadedToolExecutions, loadedToolExecutions)
          : loadedToolExecutions,
        // A latest-window refresh is shallower than pages already read. Keep
        // that deeper page's cursor and availability, including exhaustion.
        nextMessageCursor: preserveMessageBoundary
          ? current.nextMessageCursor
          : typeof context.nextMessageCursor === 'string' ? context.nextMessageCursor : null,
        totalMessages,
        totalToolExecutions,
        hasOlderMessages:
          preserveMessageBoundary
            ? current.hasOlderMessages
            : hasOlderMessages,
        hasOlderToolExecutions:
          preserveToolBoundary
            ? current.hasOlderToolExecutions
            : hasOlderToolExecutions,
        loadingOlder: current?.loadingOlder === true,
        olderLoadFailed: current?.olderLoadFailed,
      };
    },
    []
  );

  useLayoutEffect(() => {
    const scopeChanged = paginationScopeRef.current !== historyScopeKey;
    paginationScopeRef.current = historyScopeKey;
    setHistoryPaginationBySession(previous => {
      if (!mounted.current.active || latestHistoryIdentity.current.key !== historyIdentity) return previous;
      if (scopeChanged) {
        // Session IDs can repeat across accounts/devices. Seed only the new
        // owner's cache; the previous owner's offsets must never carry over.
        const cached = historySessionId && historyEmployeeId
          ? useSessionConversationStore.getState().getConversation(
              historySessionId,
              deviceId ? { deviceId, employeeId: historyEmployeeId } : undefined
            )
          : null;
        return cached ? { [cached.id]: deriveHistoryPaginationState(cached) } : {};
      }
      if (!Object.values(previous).some(page => page.loadingOlder || page.reconnectingOlder)) return previous;
      // A request left behind by navigation no longer owns the visible page.
      // Clear its busy flag so navigating back can request the next older page.
      return Object.fromEntries(Object.entries(previous).map(([id, page]) => [
        id, { ...page, loadingOlder: false, reconnectingOlder: false },
      ]));
    });
  }, [historyIdentity, historyScopeKey, historySessionId, historyEmployeeId, deviceId,
    deriveHistoryPaginationState, setHistoryPaginationBySession]);

  const markOlderHistoryFailed = useCallback(
    (targetSessionId: string, isCurrentRequest: () => boolean) => {
      setHistoryPaginationBySession(prev => isCurrentRequest() ? {
        ...prev,
        [targetSessionId]: {
          ...(prev[targetSessionId] ?? defaultHistoryPaginationState()),
          loadingOlder: false,
          olderLoadFailed: true,
        },
      } : prev);
    },
    [setHistoryPaginationBySession]
  );

  const loadOlderHistory = useCallback(async () => {
    const targetSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
    const targetEmployeeId = currentSession?.employeeId ?? employeeId ?? resolvedEmployeeId ?? null;
    if (!targetSessionId || !targetEmployeeId) {
      return;
    }

    const accountScopeKey = useWebChatDockStore.getState().accountScopeKey;
    const requestEpoch = useRemoteScopeStore.getState().cacheEpoch;
    const requestInvalidation = warmChatReadInvalidation(accountScopeKey, deviceId, targetSessionId);
    const publicAuthSessionId = getPublicChatAuthSessionId();
    // Account-backed device reads own their chat scope. The selected page's
    // transport can change while this open chat is still loading history.
    const ownsDeviceReadScope = Boolean(deviceId) && !publicAuthSessionId;
    const runtimeScope = JSON.stringify(getRemoteRuntime());
    const mountedGeneration = mounted.current.generation;
    let responseCurrent: (() => boolean) | null = null;
    const requestIdentity = JSON.stringify([
      accountScopeKey, deviceId ?? null, targetEmployeeId, targetSessionId, requestEpoch, requestInvalidation,
    ]);
    const requestGeneration = latestHistoryIdentity.current.generation;
    const isCurrentOwner = () =>
      mounted.current.active && mounted.current.generation === mountedGeneration &&
      useRemoteScopeStore.getState().cacheEpoch === requestEpoch &&
      warmChatReadInvalidation(accountScopeKey, deviceId, targetSessionId) === requestInvalidation &&
      useWebChatDockStore.getState().accountScopeKey === accountScopeKey &&
      latestHistoryIdentity.current.key === requestIdentity &&
      latestHistoryIdentity.current.generation === requestGeneration;
    const isCurrentRequest = () => isCurrentOwner() &&
      (ownsDeviceReadScope || (
        getPublicChatAuthSessionId() === publicAuthSessionId &&
        JSON.stringify(getRemoteRuntime()) === runtimeScope
      )) &&
      (!responseCurrent || responseCurrent());
    if (!isCurrentRequest() || inFlightOlder.current?.identity === requestIdentity) return;

    const currentPaging =
      historyPaginationBySession[targetSessionId] ?? defaultHistoryPaginationState();
    const shouldLoadMessages = currentPaging.hasOlderMessages;
    const shouldLoadTools = currentPaging.hasOlderToolExecutions;

    if (currentPaging.loadingOlder || (!shouldLoadMessages && !shouldLoadTools)) {
      return;
    }

    const requestToken = Symbol('older-history');
    inFlightOlder.current = { identity: requestIdentity, token: requestToken };
    logRecentChatDebug('Loading older history', {
      sessionId: targetSessionId,
      targetEmployeeId,
      shouldLoadMessages,
      shouldLoadTools,
      executionEmployeeId: 'root-agent',
    });
    setHistoryPaginationBySession(prev => isCurrentRequest() ? {
      ...prev,
      [targetSessionId]: {
        ...(prev[targetSessionId] ?? defaultHistoryPaginationState()),
        loadingOlder: true,
        olderLoadFailed: false,
      },
    } : prev);

    try {
      let olderChunk: SessionConversation | undefined;
      {
        const runtime = getRuntimeAPI();
        const requiresReadReceipt = !publicAuthSessionId && Boolean(deviceId) &&
          (runtime.getContext() === 'remote' || Boolean(nativeChatReadScope()) || customerHostChatReadAvailable());
        const canResumePage = () => requiresReadReceipt && runtime.getContext() === 'remote' &&
          !isNativeRemoteSessionContext() && !getPublicChatAuthSessionId() &&
          accountScopeKey === `email:${getRemoteUserEmail()?.trim().toLowerCase()}` && isCurrentRequest();
        const readPage = () => withOlderReadDeadline(signal => runtime.getChat(
          targetSessionId,
          targetEmployeeId,
          {
            includeMessages: shouldLoadMessages,
            includeToolExecutions: shouldLoadTools,
            compactHistory: true,
            ...(shouldLoadMessages
              ? {
                  messageLimit: olderSessionHistoryPageSize,
                  ...(currentPaging.nextMessageCursor
                    ? { messageCursor: currentPaging.nextMessageCursor, messageOffset: currentPaging.loadedMessages }
                    : { messageOffset: currentPaging.loadedMessages }),
                }
              : {}),
            ...(shouldLoadTools
              ? {
                  toolExecutionLimit: olderSessionHistoryPageSize,
                  toolExecutionOffset: currentPaging.loadedToolExecutions,
                }
              : {}),
          },
          deviceId ?? undefined,
          { revalidateAuthorization: requiresReadReceipt, signal }
        ));
        let retriedSwitch = false;
        const runtimeResult = await readHistoryWithRecovery(async () => {
          try {
            return await readPage();
          } catch (error) {
            // Switching desktops can cancel a page for a chat that stayed open.
            // Discard the interrupted response and authorize the original page once.
            if (retriedSwitch || !isRemoteScopeChangedAbort(error) || !canResumePage()) throw error;
            retriedSwitch = true;
            return readPage();
          }
        }, {
          deviceId, isCurrent: () => retriedSwitch ? canResumePage() : isCurrentRequest(),
          onReconnect: () => setHistoryPaginationBySession(prev => isCurrentRequest() ? {
            ...prev,
            [targetSessionId]: {
              ...(prev[targetSessionId] ?? defaultHistoryPaginationState()),
              loadingOlder: false,
              reconnectingOlder: true,
            },
          } : prev),
        });
        if (retriedSwitch && !canResumePage()) return;
        olderChunk = runtimeResult.success === false ? undefined : resolveRuntimeChatConversation(runtimeResult);
        if ((requiresReadReceipt || isCustomerHostGuestView()) && olderChunk) {
          responseCurrent = captureWarmChatRead(accountScopeKey, deviceId, olderChunk);
          // Older native bridges and fresh setup retain their normal authorized
          // reads; enrolled receipt-capable responses own their exact payload.
          if ((requiresReadReceipt && !responseCurrent) || (responseCurrent && !responseCurrent())) return;
        }
      }
      if (!isCurrentRequest()) return;
      if (!olderChunk) {
        markOlderHistoryFailed(targetSessionId, isCurrentRequest);
        return;
      }
      if (
        olderChunk.id !== targetSessionId || olderChunk.employeeId !== targetEmployeeId ||
        (deviceId && olderChunk.sessionContext?.deviceId &&
          olderChunk.sessionContext.deviceId !== deviceId)
      ) {
        throw new Error('Older history identity does not match the requested chat.');
      }
      if (deviceId) {
        olderChunk = {
          ...olderChunk,
          sessionContext: { ...olderChunk.sessionContext, deviceId },
        };
      }

      const storeState = useSessionConversationStore.getState();
      const existingConversation = (
        storeState.getConversation(
          targetSessionId,
          deviceId ? { deviceId, employeeId: targetEmployeeId } : undefined
        ) ?? (
          sessionIdRef.current === targetSessionId && currentSession?.id === targetSessionId &&
          currentSession.employeeId === targetEmployeeId &&
          (!deviceId || currentSession.sessionContext?.deviceId === deviceId)
            ? currentSession
            : null
        )
      ) as SessionConversation | null;
      const baseConversation = existingConversation ?? olderChunk;

      const buildMessageKeys = (message: SessionMessage): string[] => {
        const identityKeys = getMessageIdentityKeys(message);
        if (identityKeys.length > 0) return identityKeys;
        const timestamp = ensureDate(message.timestamp).getTime();
        const toolUseId = typeof message.toolUseId === 'string' ? message.toolUseId : '';
        const content =
          typeof message.content === 'string' ? message.content : String(message.content ?? '');
        const explicitId =
          typeof (message as { id?: string }).id === 'string'
            ? ((message as { id?: string }).id as string)
            : '';
        return [`${message.role}:${timestamp}:${toolUseId}:${explicitId}:${content}`];
      };
      const buildToolKey = (tool: ToolExecutionRecord): string => {
        if (typeof tool.id === 'string' && tool.id.trim().length > 0) {
          return `id:${tool.id.trim()}`;
        }
        return `${tool.toolName}:${ensureDate(tool.timestamp).getTime()}`;
      };

      const existingMessages = existingConversation?.messages ?? [];
      const seenMessageKeys = new Set(existingMessages.flatMap(buildMessageKeys));
      const olderMessages = (olderChunk.messages ?? []).filter(message => {
        const keys = buildMessageKeys(message);
        if (keys.some(key => seenMessageKeys.has(key))) {
          return false;
        }
        keys.forEach(key => seenMessageKeys.add(key));
        return true;
      });

      const existingTools = existingConversation?.toolExecutions ?? [];
      const seenToolKeys = new Set(existingTools.map(buildToolKey));
      const olderTools = (olderChunk.toolExecutions ?? []).filter(tool => {
        const key = buildToolKey(tool);
        if (seenToolKeys.has(key)) {
          const existing = existingTools.find(entry => buildToolKey(entry) === key);
          return Boolean(
            (tool.metadata?.employeeTask && !existing?.metadata?.employeeTask) ||
            (tool.metadata?.taskMessage && !existing?.metadata?.taskMessage)
          );
        }
        seenToolKeys.add(key);
        return true;
      });
      // Overlap is normal when new rows shift a latest-first offset. A duplicate
      // page still advances its backend cursor and must not hide older pages.
      const exhaustedMessages = shouldLoadMessages &&
        (olderChunk.messages?.length ?? 0) === 0 &&
        olderChunk.sessionContext?.hasOlderMessages !== true;
      const exhaustedToolExecutions = shouldLoadTools &&
        (olderChunk.toolExecutions?.length ?? 0) === 0 &&
        olderChunk.sessionContext?.hasOlderToolExecutions !== true;

      const mergedMessages = [...olderMessages, ...existingMessages];
      const mergedTools = dedupeToolExecutions(
        [...olderTools, ...existingTools],
        baseConversation.sessionContext?.providerSettings?.chatProvider ?? 'unknown'
      );
      const mergedContext = mergeSessionContext(
        baseConversation.sessionContext,
        olderChunk.sessionContext
      ) ?? {
        ...(baseConversation.sessionContext ?? {}),
        ...(olderChunk.sessionContext ?? {}),
      };
      const mergedLastActivity =
        ensureDate(baseConversation.lastActivity).getTime() >=
        ensureDate(olderChunk.lastActivity).getTime()
          ? ensureDate(baseConversation.lastActivity)
          : ensureDate(olderChunk.lastActivity);

      const mergedConversation = sanitizeConversationUserMessages(
        dedupeSessionToolExecutions({
          ...baseConversation,
          title: baseConversation.title || olderChunk.title,
          lastActivity: mergedLastActivity,
          messages: mergedMessages,
          toolExecutions: mergedTools,
          pausedAction: baseConversation.pausedAction,
          sessionContext: mergedContext,
          bugs: baseConversation.bugs ?? olderChunk.bugs,
        })
      );
      const mergedSnapshots =
        olderChunk.liveStreamSnapshots ?? baseConversation.liveStreamSnapshots;

      const existingEvents = sessionEventsRef.current[targetSessionId] ?? [];
      const olderEvents = conversationToEvents(olderChunk);
      const seenEventMessages = new Set(
        existingEvents
          .filter(event => event.kind === 'message')
          .flatMap(event => buildMessageKeys(event.message))
      );
      const seenEventTools = new Set(
        existingEvents
          .filter(event => event.kind === 'tool_snapshot')
          .map(event => buildToolKey(event.record))
      );
      let mergedEvents = existingEvents;
      olderEvents.forEach(event => {
        if (event.kind === 'message') {
          const keys = buildMessageKeys(event.message);
          if (keys.some(key => seenEventMessages.has(key))) {
            return;
          }
          keys.forEach(key => seenEventMessages.add(key));
          mergedEvents = insertSessionEventByTimestamp(mergedEvents, event);
          return;
        }
        if (event.kind === 'tool_snapshot') {
          const key = buildToolKey(event.record);
          if (seenEventTools.has(key)) {
            if (event.record.metadata?.employeeTask || event.record.metadata?.taskMessage) {
              mergedEvents = mergedEvents.map(existing =>
                existing.kind === 'tool_snapshot' &&
                buildToolKey(existing.record) === key &&
                ((!existing.record.metadata?.employeeTask && event.record.metadata?.employeeTask) ||
                  (!existing.record.metadata?.taskMessage && event.record.metadata?.taskMessage))
                  ? event
                  : existing
              );
            }
            return;
          }
          seenEventTools.add(key);
          mergedEvents = insertSessionEventByTimestamp(mergedEvents, event);
        }
      });
      if (!isCurrentRequest()) return;
      sessionEventsRef.current[targetSessionId] = mergedEvents;

      const context = sessionContextRef.current[targetSessionId];
      if (context) {
        sessionContextRef.current[targetSessionId] = {
          ...context,
          sessionContext: mergedConversation.sessionContext,
          title: mergedConversation.title,
          liveStreamSnapshots: mergedSnapshots,
        };
      }

      storeState.updateConversation(targetSessionId, mergedConversation);
      if (sessionIdRef.current === targetSessionId) {
        setCurrentSession(prev =>
          isCurrentRequest() && prev?.id === targetSessionId && prev.employeeId === targetEmployeeId &&
          (!deviceId || prev.sessionContext?.deviceId === deviceId) ? mergedConversation : prev
        );
      }

      setHistoryPaginationBySession(prev => {
        if (!isCurrentRequest()) return prev;
        const derived = deriveHistoryPaginationState(
          mergedConversation,
          prev[targetSessionId] ?? defaultHistoryPaginationState()
        );
        return {
          ...prev,
          [targetSessionId]: {
            ...derived,
            hasOlderMessages: exhaustedMessages ? false : derived.hasOlderMessages,
            hasOlderToolExecutions: exhaustedToolExecutions
              ? false
              : derived.hasOlderToolExecutions,
            loadingOlder: false,
          },
        };
      });
    } catch (error) {
      markOlderHistoryFailed(targetSessionId, isCurrentOwner);
      console.warn('⚠️ Failed to load older session history:', error);
    } finally {
      if (inFlightOlder.current?.token === requestToken) inFlightOlder.current = null;
      if (isCurrentOwner()) setHistoryPaginationBySession(prev =>
        isCurrentOwner() && (!inFlightOlder.current || inFlightOlder.current.token === requestToken) ? {
        ...prev,
        [targetSessionId]: {
          ...(prev[targetSessionId] ?? defaultHistoryPaginationState()),
          loadingOlder: false,
          reconnectingOlder: false,
        },
      } : prev);
    }
  }, [
    sessionIdRef,
    sessionId,
    currentSession,
    employeeId,
    resolvedEmployeeId,
    deviceId,
    historyPaginationBySession,
    setHistoryPaginationBySession,
    olderSessionHistoryPageSize,
    sessionEventsRef,
    sessionContextRef,
    setCurrentSession,
    deriveHistoryPaginationState,
    markOlderHistoryFailed,
  ]);

  return {
    deriveHistoryPaginationState,
    loadOlderHistory,
    defaultHistoryPaginationState,
  };
};
