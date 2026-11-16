import { subscribeWarmChatReads, warmChatReadInvalidation, revokeWarmChatRead } from '../../../utils/warmChatRead';
import { shouldRevokeChatRead } from '../../../utils/restoredChatRead';
import {
  Activity,
  type RefObject,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type { SessionConversation } from '@aglit-ai/types';
import { useQuery } from '@tanstack/react-query';
import { p1_systemTools } from '../../../generated/tool-client';
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';

import { getRuntimeAPI } from '../../../api/runtime-api';
import { customerHostChatDeviceMatches } from '../../../api/customer-host-transport';
import {
  readChatRouteSession,
  warmChatHistorySnapshot,
  type AuthorizedChatHistorySnapshot,
} from '../../../utils/chatRouteSessionRead';
import { useVoiceSessionStore } from '../../../stores/voiceSessionStore';
import { isFloatingChatViewport } from '../../../constants/responsiveLayout';
import {
  INITIAL_LATEST_TOOL_EXECUTION_LIMIT,
  INITIAL_SESSION_HISTORY_PAGE_SIZE,
} from '../../../constants/sessionHistoryPagination';
import { useChatViewedUpdate } from '../../../hooks/useChatViewedUpdate';
import { readDocumentVisibility, useDocumentVisibility } from '../../../hooks/useDocumentVisibility';
import { usePersistedTaskMetadata } from '../../../hooks/usePersistedTaskTitle';
import { useAgentStore } from '../../../stores/agentStore';
import {
  getRetryableLaunchDraft,
  matchesRemoteNewChatLaunchScope,
  useRemoteNewChatLaunchStore,
} from '../../../stores/remoteNewChatLaunchStore';
import {
  scopedConversationKey,
  selectScopedConversation,
  useSessionConversationStore,
} from '../../../stores/sessionConversationStore';
import {
  deriveSessionActivityState,
  useSessionStreamingStore,
} from '../../../stores/sessionStreamingStore';
import {
  type MiniChatDescriptor,
  miniChatIdentityKey,
  resolveMiniChatTitle,
  useWebChatDockStore,
} from '../../../stores/webChatDockStore';
import { resolveDisplayUserRequestText } from '../../../utils/conversationDisplayTitle';
import { resolveSessionTaskId } from '../../../utils/persistedTaskTitle';
import { projectCanonicalSessionMetadata } from '../../../utils/sessionMetadataProjection';
import {
  normalizeParticipantEmails,
  participantsFromSession,
  requesterEmailFromSession,
} from '../../../utils/sessionParticipants';
import { ChatDialog } from '../dialog/ChatDialog';
import { stripSystemPromptPrefix } from '../dialog/chatDialogStateText';
import { TaskReassignedPill } from '../TaskAdmissionBanner';
import { resolveChatRouteTarget } from '../../../utils/chatRouteTarget';
import { ReassignedStreamAudits } from './ReassignedStreamAudits';
import { CollapsedStreamPreview } from '../live-stream/CollapsedStreamPreview';
import { useAssignedStreamDevices } from '../live-stream/useAssignedStreamDevices';
import { CompactChatHeader, type MiniChatAttention } from './CompactChatHeader';
import { chatPresentationTransitionName } from './chatPresentationTransition';
import { IdentityBoundedQueue } from './identityBoundedQueue';
import { selectMiniChatDesktop } from './miniChatNavigation';
import {
  WEB_CHAT_DOCK_ROW_CLASS_NAME,
  WEB_CHAT_DOCK_SCROLL_CLASS_NAME,
  createChatDockViewport,
  restoredDockScrollLeft,
} from './webChatDockLayout';

const miniChatWindowKey = (chat: MiniChatDescriptor): string =>
  chat.handoffWindowKey ?? miniChatIdentityKey(chat);

const isGenericAgentName = (value: string): boolean =>
  value.toLowerCase() === 'agent' || value.toLowerCase() === 'assistant';

const DOCK_SCROLL_LEFT_STORAGE_KEY_PREFIX = 'aglit:web-chat-dock-scroll-left:v2:';

const readPersistedDockScrollLeft = (accountScopeKey: string | null): number | null => {
  if (!accountScopeKey) return null;
  try {
    const stored = window.sessionStorage.getItem(
      DOCK_SCROLL_LEFT_STORAGE_KEY_PREFIX + accountScopeKey
    );
    if (stored === null) return null;
    const scrollLeft = Number(stored);
    return Number.isFinite(scrollLeft) && scrollLeft >= 0 ? scrollLeft : null;
  } catch {
    return null;
  }
};

const persistDockScrollLeft = (scrollLeft: number, accountScopeKey: string | null): void => {
  if (!accountScopeKey) return;
  try {
    window.sessionStorage.setItem(
      DOCK_SCROLL_LEFT_STORAGE_KEY_PREFIX + accountScopeKey,
      String(scrollLeft)
    );
  } catch {
    // The dock remains scrollable when browser storage is unavailable.
  }
};

const DOCK_SCROLL_SETTLE_MS = 120;

function recentChatPreview(messages: SessionConversation['messages']) {
  const preview: { role: 'user' | 'assistant'; text: string }[] = [];
  for (let index = messages.length - 1, end = Math.max(0, messages.length - 30); index >= end; index -= 1) {
    const message = messages[index];
    if (message.hidden || message.toolUseId || typeof message.content !== 'string') continue;
    const { role } = message;
    if (role !== 'user' && (role !== 'assistant' || message.messageType !== 'message' && !message.finalized)) continue;
    const content = message.content.replace(/^\[System:[^\]]*\]\s*/i, '');
    const text = role === 'user' ? resolveDisplayUserRequestText(stripSystemPromptPrefix(content)) : content.trim();
    if (text) preview.unshift({ role, text: text.slice(0, 280) });
    if (preview.length === 2) break;
  }
  return preview;
}

export const isMissingMiniChatConversationError = (error: unknown): boolean => {
  const status =
    error && typeof error === 'object' && 'status' in error
      ? Number((error as { status?: unknown }).status)
      : NaN;
  if (status === 404) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /\b404\b|conversation not found|session not found/i.test(message);
};

export const resolveMiniChatAgentName = (options: {
  conversationAgentName?: string | null;
  storedAgentName?: string | null;
  existingAgentName?: string | null;
}): string => {
  const candidates = [
    options.existingAgentName?.trim() || '',
    options.conversationAgentName?.trim() || '',
    options.storedAgentName?.trim() || '',
  ];
  return (
    candidates.find(candidate => candidate && !isGenericAgentName(candidate)) ||
    candidates.find(Boolean) ||
    'Assistant'
  );
};

type ChatHydrationFailureReason =
  | 'http-401' | 'http-403' | 'http-404' | 'http-410' | 'http-4xx' | 'http-5xx'
  | 'timeout' | 'cancelled' | 'invalid-json' | 'missing-history' | 'owner-mismatch'
  | 'native-unavailable' | 'scope-changed' | 'invalid-response' | 'unknown';
type ChatHydrationFailure = {
  scopeKey: string;
  stage: 'initial' | 'latest-tail';
  reason: ChatHydrationFailureReason;
};

// Only closed categories reach accessible UI; never expose an error's raw properties.
function classifyChatHydrationFailure(error: unknown): ChatHydrationFailureReason {
  try {
    if (!error || typeof error !== 'object') return 'unknown';
    const failure = error as { status?: number; code?: string; name?: string; message?: string };
    switch (failure.status) {
      case 401: return 'http-401';
      case 403: return 'http-403';
      case 404: return 'http-404';
      case 410: return 'http-410';
    }
    if (Number.isInteger(failure.status) && failure.status! >= 400 && failure.status! < 500) return 'http-4xx';
    if (Number.isInteger(failure.status) && failure.status! >= 500 && failure.status! < 600) return 'http-5xx';
    if (failure.code === 'unencrypted_remote_response') return 'invalid-response';
    if (failure.name === 'TimeoutError') return 'timeout';
    if (failure.name === 'AbortError') return 'cancelled';
    if (failure.name === 'SyntaxError') return 'invalid-json';
    switch (failure.message) {
      case 'Chat history was not returned': return 'missing-history';
      case 'Chat identity mismatch':
      case 'Chat history owner does not match the requested scope': return 'owner-mismatch';
      case 'Original native mini computer unavailable':
      case 'Native mini computer state unavailable': return 'native-unavailable';
      case 'Remote request scope changed':
      case 'Remote channel scope changed': return 'scope-changed';
      case 'Native runtime response unavailable':
      case 'Closed native response headers required':
      case 'Bounded native response required':
      case 'Native response budget exceeded':
      case 'Unexpected native chat receipt': return 'invalid-response';
      default: return 'unknown';
    }
  } catch {
    return 'unknown';
  }
}

function chatHydrationFailureDescription(failure: ChatHydrationFailure | null, scopeKey: string): string | undefined {
  if (!failure || failure.scopeKey !== scopeKey) return undefined;
  const stage = failure.stage === 'initial' ? 'Opening chat' : 'Refreshing latest messages';
  const explanations: Record<ChatHydrationFailureReason, string> = {
    'http-401': 'Sign in again to access this chat.',
    'http-403': 'Access to this chat was denied.',
    'http-404': 'This chat is unavailable.',
    'http-410': 'This chat is no longer available.',
    'http-4xx': 'The chat request could not be accepted.',
    'http-5xx': 'The chat service is temporarily unavailable.',
    timeout: 'The chat request took too long.',
    cancelled: 'The chat request was interrupted.',
    'invalid-json': 'The chat response could not be read.',
    'missing-history': 'Chat history was missing from the response.',
    'owner-mismatch': 'The returned history did not match this chat.',
    'native-unavailable': 'The connected device is unavailable.',
    'scope-changed': 'The connection changed while loading this chat.',
    'invalid-response': 'The chat response could not be verified.',
    unknown: 'This chat could not be loaded for an unknown reason.',
  };
  return `${stage}: ${explanations[failure.reason]}`;
}

type WebChatDockProps = {
  chats: MiniChatDescriptor[];
  /** Complete saved layout: authorization and expanded-route filtering are not open actions. */
  layoutChats?: MiniChatDescriptor[];
  reservePendingPositions?: boolean;
  restoringSavedChats?: boolean;
  onRetryRestore?: () => void;
  excludedChatKey?: string | null;
  onClose: (chat: MiniChatDescriptor) => void;
  onExpand: (chat: MiniChatDescriptor) => void;
};

const MiniChat = memo(function MiniChat({
  chat,
  hydrationQueue,
  viewportRootRef,
  dockViewport,
  minimized,
  onClose,
  onExpand,
  onMinimize,
  onRestore,
}: {
  chat: MiniChatDescriptor;
  hydrationQueue: IdentityBoundedQueue;
  viewportRootRef: RefObject<HTMLElement | null>;
  dockViewport: ReturnType<typeof createChatDockViewport>;
  minimized: boolean;
  onClose: (chat: MiniChatDescriptor) => void;
  onExpand: (chat: MiniChatDescriptor) => void;
  onMinimize: (chat: MiniChatDescriptor) => void;
  onRestore: (chat: MiniChatDescriptor) => void;
}) {
  const updateChat = useWebChatDockStore(state => state.updateChat);
  const accountScopeKey = useWebChatDockStore(state => state.accountScopeKey);
  const authEpoch = useRemoteScopeStore(state => state.cacheEpoch);
  const articleRef = useRef<HTMLElement | null>(null);
  const isDocumentVisible = useDocumentVisibility();
  const [{ visible: isRuntimeInRange, prefetch: shouldPrefetch }, setCardRange] = useState({
    visible: false,
    prefetch: false,
  });
  const isDockScrolling = useSyncExternalStore(
    dockViewport.subscribeScroll,
    () => isRuntimeInRange && dockViewport.isScrolling(),
    () => false
  );
  const [runtimeOpenedInViewport, setRuntimeOpenedInViewport] = useState(false);
  const isViewportRuntimeActive = isRuntimeInRange && (!isDockScrolling || runtimeOpenedInViewport);
  useLayoutEffect(() => {
    if (!isRuntimeInRange || minimized) setRuntimeOpenedInViewport(false);
    else if (isDocumentVisible && !isDockScrolling) setRuntimeOpenedInViewport(true);
  }, [isRuntimeInRange, isDocumentVisible, isDockScrolling, minimized]);
  const employeeMetadata = useQuery({
    queryKey: ['dock-employee-name', accountScopeKey, authEpoch, chat.deviceId, chat.employeeId],
    enabled: Boolean(accountScopeKey && chat.deviceId && isDocumentVisible && isViewportRuntimeActive),
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const result = await p1_systemTools.system({ action: 'get_device_metadata' },
        'Read chat employee name', { deviceId: chat.deviceId!, persistExecution: false });
      const identity = result.data as {deviceId?: unknown; employeeId?: unknown; deviceName?: unknown} | undefined;
      if (!result.success || result.isError || !identity || identity.deviceId !== chat.deviceId ||
          identity.employeeId !== chat.employeeId || typeof identity.deviceName !== 'string') {
        throw new Error('Chat employee identity unavailable');
      }
      return identity.deviceName.trim() || null;
    },
  });
  useEffect(() => {
    const name = employeeMetadata.data;
    if (!name || useWebChatDockStore.getState().accountScopeKey !== accountScopeKey) return;
    const participant = chat.participants.find(item => item.id === chat.employeeId);
    if (participant?.name === name) return;
    updateChat(chat, { participants: participantsFromSession({
      employeeId: chat.employeeId, agentName: name, existing: chat.participants,
    }) });
  }, [accountScopeKey, chat, employeeMetadata.data, updateChat]);
  const conversation = useSessionConversationStore(state =>
    selectScopedConversation(state.conversations, chat.sessionId, chat)
  );
  const storedAgentName = useAgentStore(state => {
    const resolved = state.agents.find(candidate => candidate.id === chat.employeeId);
    return resolved?.name?.trim() || null;
  });
  const storedAgent = useAgentStore(
    state => state.agents.find(candidate => candidate.id === chat.employeeId) ?? null
  );
  const activeSession = useSessionStreamingStore(state => state.activeSessions[chat.sessionId]);
  const isSessionActive = deriveSessionActivityState(activeSession).isRunActive;
  const hasPendingApproval = activeSession?.hasPendingApproval === true;
  const hasActiveVoice = useVoiceSessionStore(state => {
    const voice = state.sessions[chat.sessionId];
    return Boolean(voice && (voice.isVoiceMode || voice.voiceCommand === 'start' ||
      voice.recordingState !== 'idle'));
  });
  const linkedTaskId = resolveSessionTaskId(conversation) || chat.taskId || null;
  const automaticTask = Boolean(linkedTaskId && chat.openReason !== 'explicit');
  const { data: persistedTaskMetadata } = usePersistedTaskMetadata({
    enabled: automaticTask || isViewportRuntimeActive,
    taskId: linkedTaskId,
    sessionId: chat.sessionId,
    employeeId: chat.employeeId,
    deviceId: chat.deviceId,
    watchReassignment: !minimized && isViewportRuntimeActive && Boolean(chat.deviceId),
  });
  const reassignmentTarget = persistedTaskMetadata?.reassignmentTarget;
  const reassignmentKey = reassignmentTarget ? JSON.stringify(reassignmentTarget) : null;
  const persistedTaskTitle = persistedTaskMetadata?.title ?? '';
  const readWarmHistoryScope = () => {
    const invalidation = warmChatReadInvalidation(accountScopeKey, chat.deviceId, chat.sessionId);
    const warm = warmChatHistorySnapshot(accountScopeKey, chat.deviceId, chat.employeeId, chat.sessionId, conversation);
    return invalidation + (warm ? '/1' : '/0');
  };
  // A prefetch for another card should not re-render this one.
  const warmHistoryScope = useSyncExternalStore(subscribeWarmChatReads, readWarmHistoryScope, readWarmHistoryScope);
  const viewerEmail = accountScopeKey?.startsWith('email:') ? accountScopeKey.slice(6) : '';
  const participantEmails = persistedTaskMetadata?.participantEmails ??
    (persistedTaskMetadata?.requestedByEmail ? [persistedTaskMetadata.requestedByEmail] : undefined) ??
    (chat.handoffWindowKey && conversation ? normalizeParticipantEmails([
      ...normalizeParticipantEmails(conversation.sessionContext?.participantEmails),
      requesterEmailFromSession(conversation.sessionContext),
    ]) : undefined);
  const belongsToViewer = Boolean(viewerEmail && participantEmails?.some(email => email.trim().toLowerCase() === viewerEmail));
  const hideAutomaticTask = automaticTask && !belongsToViewer;
  useEffect(() => {
    if (automaticTask && participantEmails && !belongsToViewer) {
      useWebChatDockStore.getState().removeAutomaticChat(chat);
    }
  }, [automaticTask, participantEmails, belongsToViewer, chat]);
  const viewedUpdate = useChatViewedUpdate(chat, isViewportRuntimeActive && !hideAutomaticTask);
  const hasUnreadReply = viewedUpdate ? !viewedUpdate.viewed : false;
  const participantInventory = useAssignedStreamDevices({
    enabled: isDocumentVisible && isViewportRuntimeActive && !minimized,
    sessionId: chat.sessionId,
    employeeId: chat.employeeId,
    deviceId: chat.deviceId,
  });
  useEffect(() => {
    if (!participantInventory.participants.length) return;
    const participants = participantInventory.participants.map(participant => ({
      id: participant.employeeId,
      name: participant.displayName,
      imageUrl: null,
      ...(typeof participant.isActive === 'boolean' ? { isActive: participant.isActive } : {}),
    }));
    if (JSON.stringify(chat.participants) !== JSON.stringify(participants)) {
      updateChat(chat, { participants });
    }
  }, [participantInventory.participants, chat.participants, chat.sessionId, updateChat]);
  const [authoritativeHydrationScopeKey, setAuthoritativeHydrationScopeKey] = useState<
    string | null
  >(null);
  const [deniedHydrationScopeKey, setDeniedHydrationScopeKey] = useState<string | null>(null);
  const [latestTailScopeKey, setLatestTailScopeKey] = useState<string | null>(null);
  const [hydrationAttempt, setHydrationAttempt] = useState(0);
  const [forwardedScopeKey, setForwardedScopeKey] = useState<string | null>(null);
  const deniedAttemptRef = useRef(0);
  const [hydrationError, setHydrationError] = useState<string | null>(null);
  const [hydrationFailure, setHydrationFailure] = useState<ChatHydrationFailure | null>(null);
  const pendingLaunch = useRemoteNewChatLaunchStore(state => {
    const launch = state.pendingBySessionId[chat.sessionId] ?? state.peekLaunch(chat.sessionId);
    return matchesRemoteNewChatLaunchScope(launch, {
      sessionId: chat.sessionId,
      deviceId: chat.deviceId,
      employeeId: chat.employeeId,
      accountScopeKey,
    }) ? launch : null;
  });
  const hydrationScopeKey = JSON.stringify([
    accountScopeKey,
    chat.deviceId ?? null,
    chat.sessionId,
    chat.employeeId,
    warmHistoryScope.slice(0, -2),
  ]);
  const forwarding = Boolean(reassignmentKey || forwardedScopeKey === hydrationScopeKey);
  const hasAuthoritativeConversation = authoritativeHydrationScopeKey === hydrationScopeKey;
  const hasWarmHistory = warmHistoryScope.endsWith('/1');
  // ChatDialog clears the launch payload as soon as it accepts the initial message. Keep the
  // shell alive across that handoff: the authoritative conversation/live echo can arrive on a
  // later render, especially through a remote runtime.
  const launchInitiatedRef = useRef<string | null>(pendingLaunch ? hydrationScopeKey : null);
  if (launchInitiatedRef.current !== hydrationScopeKey) {
    launchInitiatedRef.current = null;
  }
  if (pendingLaunch) {
    launchInitiatedRef.current = hydrationScopeKey;
  }
  const hasPendingLaunch = Boolean(pendingLaunch);
  const needsHistoryNow = isRuntimeInRange || hasPendingLaunch || hasPendingApproval;
  const canReadWhileSettled = isDocumentVisible && !minimized && isViewportRuntimeActive;
  const canStartHistoryRead = isDocumentVisible && (
    hasPendingLaunch || (!minimized && (needsHistoryNow || shouldPrefetch))
  );
  // Scrolling can stop new reads without invalidating a result already in flight.
  const readScope = useMemo(
    () => ({ key: JSON.stringify([hydrationScopeKey, authEpoch, reassignmentKey]) }),
    [hydrationScopeKey, authEpoch, reassignmentKey]
  );
  const readAdmission = useRef<{
    scope: typeof readScope;
    initial: boolean;
    latest: boolean;
    foreground: boolean;
  } | null>(null);
  useLayoutEffect(() => {
    readAdmission.current = {
      scope: readScope,
      initial: canStartHistoryRead,
      latest: canReadWhileSettled,
      foreground: needsHistoryNow,
    };
    if (needsHistoryNow) hydrationQueue.prioritize(readScope.key);
    return () => { readAdmission.current = null; };
  }, [readScope, canStartHistoryRead, canReadWhileSettled, needsHistoryNow, hydrationQueue]);
  const pendingHistoryRead = useRef<typeof readScope | null>(null);
  const pendingLatestRead = useRef<typeof readScope | null>(null);
  const hasRenderableConversation = deniedHydrationScopeKey !== hydrationScopeKey && (
    hasAuthoritativeConversation ||
    hasWarmHistory ||
    hasPendingLaunch ||
    launchInitiatedRef.current === hydrationScopeKey
  );

  useEffect(() => {
    if (!articleRef.current || hideAutomaticTask) return;
    return dockViewport.observe(viewportRootRef.current, articleRef.current, !minimized, setCardRange);
  }, [dockViewport, viewportRootRef, chat.sessionId, minimized, hideAutomaticTask]);

  const attention = useMemo<MiniChatAttention>(() => {
    if (activeSession?.hasPendingApproval === true) {
      return 'approval';
    }
    if (activeSession?.awaitingUserMessage === true) {
      return 'input';
    }
    return hasUnreadReply ? 'reply' : null;
  }, [activeSession, hasUnreadReply, minimized]);

  useEffect(() => {
    if (!conversation) return;

    if (
      pendingLaunch?.clientMessageId &&
      conversation.messages?.some(
        message =>
          message.clientMessageId === pendingLaunch.clientMessageId && message.status !== 'queued'
      )
    ) {
      useRemoteNewChatLaunchStore.getState().clearLaunch(chat.sessionId);
    }
  }, [chat.sessionId, conversation, pendingLaunch?.clientMessageId]);

  useEffect(() => {
    if (deniedHydrationScopeKey === hydrationScopeKey &&
      deniedAttemptRef.current === hydrationAttempt) return;
    if (!canStartHistoryRead || pendingHistoryRead.current === readScope) return;
    // A previously hydrated conversation can predate a newly requested approval. Reconcile the
    // durable snapshot again when the global session signal flips so an offscreen/open chat gets
    // the exact paused action without requiring a page refresh.
    if (hasAuthoritativeConversation && !hasPendingApproval && !forwarding) {
      return;
    }
    const isCurrentScope = () => readAdmission.current?.scope === readScope;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    pendingHistoryRead.current = readScope;
    void hydrationQueue
      .run(readScope.key, async () => {
        // A queued card may have passed out of view before a lane became free.
        if (!isCurrentScope() || !readAdmission.current?.initial) return null;
        setHydrationError(null);
        if (!chat.deviceId || (hasPendingApproval && !forwarding)) {
          const result = await getRuntimeAPI().getChat(
            chat.sessionId,
            chat.employeeId,
            {
              includeMessages: true,
              includeToolExecutions: true,
              includeFullToolData: false,
              messageLimit: INITIAL_SESSION_HISTORY_PAGE_SIZE,
              messageOffset: 0,
              toolExecutionLimit: INITIAL_LATEST_TOOL_EXECUTION_LIMIT,
              toolExecutionOffset: 0,
            },
            chat.deviceId,
            { timeoutMs: 15_000 }
          );
          return { ...result, freshHistory: true, destination: null };
        }
        const delivered: { value: AuthorizedChatHistorySnapshot | null } = { value: null };
        const source = { deviceId: chat.deviceId, employeeId: chat.employeeId, sessionId: chat.sessionId };
        const initial = reassignmentTarget ?? source;
        let followed = initial !== source;
        const readable = await resolveChatRouteTarget(initial.sessionId, initial, {
          readSession: async (sessionId, scope) => {
            const original = sessionId === source.sessionId && scope.deviceId === source.deviceId
              && scope.employeeId === source.employeeId;
            try {
              const target = await readChatRouteSession(getRuntimeAPI(), sessionId, scope, {
                account: accountScopeKey,
                retryTransient: false,
                cachedConversation: useSessionConversationStore.getState()
                  .getConversation(sessionId, scope),
                onAuthorized: snapshot => { delivered.value = snapshot; },
              });
              if (target && typeof target === 'object') {
                followed = true;
                if (isCurrentScope()) setForwardedScopeKey(hydrationScopeKey);
              }
              return target;
            } catch (error) {
              // Failure to open the destination does not revoke the already authorized source.
              if (!original) throw new Error('Unable to open the reassigned chat', { cause: error });
              throw error;
            }
          },
          findTasks: async () => [],
        });
        if (!readable || !delivered.value) {
          if (followed) throw new Error('Unable to read the reassigned chat');
          if (!readable) throw Object.assign(new Error('Chat unavailable'), { status: 404 });
          throw new Error('Chat history was not returned');
        }
        return {
          success: true,
          chat: undefined,
          error: undefined,
          conversation: delivered.value.conversation,
          freshHistory: delivered.value.freshHistory,
          destination: followed ? readable : null,
        };
      }, { prefetch: readAdmission.current?.foreground === false })
      .then(result => {
        // Once started, retain the result even if the card scrolls out of view.
        if (!result || !isCurrentScope()) return;
        if (result.success === false) {
          throw Object.assign(new Error(result.error || 'Mini chat hydration failed'), {
            status: (result as { status?: number }).status,
          });
        }
        const hydrated = (result.conversation ?? result.chat) as SessionConversation | undefined;
        if (!hydrated) {
          throw new Error('Chat history was not returned');
        }
        const store = useSessionConversationStore.getState();
        const destination = result.destination;
        if (destination) {
          const dock = useWebChatDockStore.getState();
          if (dock.accountScopeKey !== accountScopeKey ||
              useRemoteScopeStore.getState().cacheEpoch !== authEpoch) return;
          const taskId = resolveSessionTaskId(hydrated);
          if (
            !taskId || (linkedTaskId && taskId !== linkedTaskId) ||
            hydrated.id !== destination.sessionId || hydrated.employeeId !== destination.employeeId
          ) throw new Error('Reassigned chat does not match the task');
          const nextChat = {
            ...chat,
            ...destination,
            employeeId: hydrated.employeeId,
            taskId,
            participants: participantsFromSession({
              employeeId: hydrated.employeeId,
              agentName: hydrated.agentName,
              sessionContext: hydrated.sessionContext,
            }),
          };
          store.updateConversation(hydrated.id, hydrated);
          if (result.freshHistory) store.markConversationHydrated(scopedConversationKey(hydrated.id, nextChat));
          const nextScopeKey = JSON.stringify([
            accountScopeKey, destination.deviceId, hydrated.id, hydrated.employeeId,
            warmChatReadInvalidation(accountScopeKey, destination.deviceId, hydrated.id),
          ]);
          setDeniedHydrationScopeKey(null);
          setLatestTailScopeKey(result.freshHistory ? null : nextScopeKey);
          setAuthoritativeHydrationScopeKey(nextScopeKey);
          setHydrationAttempt(0);
          dock.reassignChat(chat, nextChat);
          return;
        }
        if (
          hydrated.id !== chat.sessionId ||
          hydrated.employeeId !== chat.employeeId ||
          !customerHostChatDeviceMatches(chat.deviceId, hydrated.sessionContext?.deviceId, hydrated.employeeId)
        ) {
          throw Object.assign(new Error('Chat history owner does not match the requested scope'), { code: 'chat_identity_mismatch' });
        }
        store.updateConversation(chat.sessionId, {
          ...hydrated,
          sessionContext: {
            ...hydrated.sessionContext,
            deviceId: chat.deviceId ?? undefined,
          },
        });
        // Reveal the cache only after its protected read succeeds. A separate effect refreshes
        // the latest page: ChatDialog can accept initialSession without issuing another read.
        if (result.freshHistory) {
          store.markConversationHydrated(scopedConversationKey(chat.sessionId, chat));
        }
        setDeniedHydrationScopeKey(null);
        setLatestTailScopeKey(result.freshHistory ? null : hydrationScopeKey);
        setAuthoritativeHydrationScopeKey(hydrationScopeKey);
        const launchStore = useRemoteNewChatLaunchStore.getState();
        const hydrationLaunch = launchStore.peekLaunch(chat.sessionId);
        if (
          hydrationLaunch?.dispatchState === 'dispatching' &&
          !hydrationLaunch.clientMessageId &&
          !hydrationLaunch.message.trim()
        ) {
          launchStore.clearLaunch(chat.sessionId);
        }
      })
      .catch(error => {
        if (!isCurrentScope()) return;
        const retryWhenVisible = () => {
          if (isCurrentScope() && readAdmission.current?.initial)
            setHydrationAttempt(attempt => attempt + 1);
        };
        const currentLaunch = useRemoteNewChatLaunchStore.getState().peekLaunch(chat.sessionId);
        if ((error as { status?: number }).status === 404 &&
            !hasAuthoritativeConversation && !hasWarmHistory &&
            currentLaunch?.dispatchState === 'dispatching' &&
            matchesRemoteNewChatLaunchScope(currentLaunch, {
              sessionId: chat.sessionId, deviceId: chat.deviceId,
              employeeId: chat.employeeId, accountScopeKey,
            })) {
          // Initialization can precede its durable history. Keep only this new
          // launch shell alive; a protected read must still authorize history.
          // Recheck the current scoped marker (including its existing TTL) on
          // every result, and cancel this retry when the selected scope changes.
          retryTimer = setTimeout(retryWhenVisible, 2000);
          return;
        }
        setHydrationFailure({ scopeKey: hydrationScopeKey, stage: 'initial', reason: classifyChatHydrationFailure(error) });
        if (chat.deviceId && shouldRevokeChatRead(error)) revokeWarmChatRead(accountScopeKey, chat.deviceId, chat.sessionId);
        setHydrationError(hydrationScopeKey);
        // Open-chat layout is user state. A remote 404 is not safe deletion evidence: during
        // refresh it can come from an unready runtime generation, stale auth binding, or a
        // temporarily incomplete remote index. Keep the persisted descriptor and cached history;
        // only an explicit user close may remove it from the dock.
        console.warn('[WebChatDock] Failed to hydrate mini chat', {
          sessionId: chat.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
        const denied = shouldRevokeChatRead(error);
        if (denied) {
          deniedAttemptRef.current = hydrationAttempt;
          setDeniedHydrationScopeKey(hydrationScopeKey);
        }
        const retryDelays = denied ? [] : [2000, 10_000];
        if (hydrationAttempt < retryDelays.length) {
          retryTimer = setTimeout(retryWhenVisible, retryDelays[hydrationAttempt]);
        }
      })
      .finally(() => {
        if (pendingHistoryRead.current === readScope) pendingHistoryRead.current = null;
      });

    return () => {
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [
    readScope,
    hydrationScopeKey,
    accountScopeKey,
    deniedHydrationScopeKey,
    hydrationAttempt,
    canStartHistoryRead,
    hasPendingApproval,
    hasAuthoritativeConversation,
    hasWarmHistory,
    reassignmentKey,
    authEpoch,
    linkedTaskId,
    chat.sessionId,
    chat.employeeId,
    chat.deviceId,
    hydrationQueue,
  ]);

  useEffect(() => {
    if (latestTailScopeKey !== hydrationScopeKey || !hasAuthoritativeConversation ||
      !canReadWhileSettled || pendingLatestRead.current === readScope) return;
    const isCurrentScope = () => readAdmission.current?.scope === readScope;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;
    const refreshLatest = async (): Promise<void> => {
      if (!isCurrentScope() || !readAdmission.current?.latest ||
          pendingLatestRead.current === readScope) return;
      pendingLatestRead.current = readScope;
      try {
        const result = await hydrationQueue.run(`${readScope.key}:latest`, () => {
          if (!isCurrentScope() || !readAdmission.current?.latest) return Promise.resolve(null);
          return getRuntimeAPI().getChat(chat.sessionId, chat.employeeId, {
            includeMessages: true,
            includeToolExecutions: true,
            includeFullToolData: false,
            messageLimit: INITIAL_SESSION_HISTORY_PAGE_SIZE,
            messageOffset: 0,
            toolExecutionLimit: INITIAL_LATEST_TOOL_EXECUTION_LIMIT,
            toolExecutionOffset: 0,
          }, chat.deviceId, { timeoutMs: 15_000 });
        });
        if (!result || !isCurrentScope()) return;
        if (result.success === false) {
          throw Object.assign(new Error(result.error || 'Chat refresh failed'), {
            status: (result as { status?: number }).status,
          });
        }
        const hydrated = (result.conversation ?? result.chat) as SessionConversation | undefined;
        if (!hydrated) throw new Error('Chat history was not returned');
        if (hydrated.id !== chat.sessionId || hydrated.employeeId !== chat.employeeId ||
          !customerHostChatDeviceMatches(chat.deviceId, hydrated.sessionContext?.deviceId, hydrated.employeeId)) {
          throw Object.assign(new Error('Chat history owner does not match the requested scope'), { code: 'chat_identity_mismatch' });
        }
        const store = useSessionConversationStore.getState();
        // The shared merge retains paginated history and optimistic rows and reconciles actual
        // approval state; never replace the transcript or manufacture a cleared pause here.
        const current = store.getConversation(chat.sessionId, chat);
        store.updateConversation(chat.sessionId, {
          ...hydrated,
          ...(!Object.prototype.hasOwnProperty.call(hydrated, 'pausedAction') && current
            ? { pausedAction: current.pausedAction } : {}),
          sessionContext: { ...hydrated.sessionContext, deviceId: chat.deviceId ?? undefined },
        });
        store.markConversationHydrated(scopedConversationKey(chat.sessionId, chat));
        setHydrationError(null);
        setLatestTailScopeKey(null);
      } catch (error) {
        if (!isCurrentScope()) return;
        setHydrationFailure({ scopeKey: hydrationScopeKey, stage: 'latest-tail', reason: classifyChatHydrationFailure(error) });
        if (chat.deviceId && shouldRevokeChatRead(error)) revokeWarmChatRead(accountScopeKey, chat.deviceId, chat.sessionId);
        const denied = shouldRevokeChatRead(error);
        if (denied) {
          deniedAttemptRef.current = hydrationAttempt;
          setDeniedHydrationScopeKey(hydrationScopeKey);
          setAuthoritativeHydrationScopeKey(null);
          setLatestTailScopeKey(null);
          setHydrationError(hydrationScopeKey);
          return;
        }
        const delay = [2000, 10_000][attempts++];
        if (delay !== undefined) retryTimer = setTimeout(() => void refreshLatest(), delay);
        else setHydrationError(hydrationScopeKey);
      } finally {
        if (pendingLatestRead.current === readScope) pendingLatestRead.current = null;
      }
    };
    void refreshLatest();
    return () => {
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [readScope, latestTailScopeKey, hydrationScopeKey, hasAuthoritativeConversation,
    canReadWhileSettled, hydrationAttempt, hydrationQueue,
    chat.sessionId, chat.employeeId, chat.deviceId]);

  useEffect(() => {
    if (!conversation) return;
    const context =
      conversation.sessionContext && typeof conversation.sessionContext === 'object'
        ? (conversation.sessionContext as Record<string, unknown>)
        : null;
    const taskId = linkedTaskId;
    const ticketLabel =
      (typeof context?.ticketId === 'string' && context.ticketId.trim()) ||
      chat.ticketLabel ||
      null;
    // A dock descriptor is already bound to the device/employee scope that created it.
    // Hydration can arrive while the shell is switching to another employee whose runtime uses
    // a different agent identity. Never let that unrelated shell metadata retarget or relabel an
    // existing windowed chat.
    const resolvedEmployeeId = chat.employeeId.trim() || conversation.employeeId?.trim() || chat.employeeId;
    const existingAgentName =
      chat.participants.find(participant => participant.id === resolvedEmployeeId)?.name?.trim() || '';
    const resolvedAgentName = resolveMiniChatAgentName({
      conversationAgentName: conversation.agentName,
      storedAgentName: employeeMetadata.data || storedAgentName,
      existingAgentName: employeeMetadata.data || existingAgentName,
    });
    const nextTitle = resolveMiniChatTitle(conversation.title, conversation.sessionContext, {
      taskId,
      fallback: persistedTaskTitle || chat.title,
    });
    updateChat(chat, {
      employeeId: resolvedEmployeeId,
      title: nextTitle.title,
      hasExplicitTitle: nextTitle.hasExplicitTitle,
      taskId,
      ticketLabel,
      requestedByEmail:
        requesterEmailFromSession(conversation.sessionContext) ?? chat.requestedByEmail ?? null,
      participants: participantsFromSession({
        employeeId: resolvedEmployeeId,
        agentName: resolvedAgentName,
        sessionContext: conversation.sessionContext,
        existing: chat.participants,
      }),
    });
  }, [
    chat.employeeId,
    chat.title,
    chat.requestedByEmail,
    chat.sessionId,
    chat.taskId,
    chat.ticketLabel,
    conversation,
    linkedTaskId,
    persistedTaskTitle,
    storedAgentName,
    employeeMetadata.data,
    updateChat,
  ]);

  const renderedChat = useMemo(() => {
    if (!conversation) {
      return chat;
    }
    const metadata = projectCanonicalSessionMetadata({
      sessionId: chat.sessionId,
      title: conversation.title,
      sessionContext: conversation.sessionContext,
      taskId: linkedTaskId,
      fallbackTitle: persistedTaskTitle || chat.title,
      employeeId: chat.employeeId,
      agentName: conversation.agentName,
    });
    return {
      ...chat,
      employeeId: chat.employeeId,
      title: metadata.title,
      hasExplicitTitle: metadata.hasExplicitTitle,
    };
  }, [chat, conversation, linkedTaskId, persistedTaskTitle]);

  const agentConfigOverride = useMemo(() => {
    if (!chat.examplePhrases?.length) {
      return undefined;
    }
    const name = resolveMiniChatAgentName({
      existingAgentName: chat.participants.find(
        participant => participant.id === renderedChat.employeeId
      )?.name,
      storedAgentName,
    });
    if (storedAgent) {
      return {
        ...storedAgent,
        name: name || storedAgent.name,
        examplePhrases: chat.examplePhrases,
      };
    }
    return {
      id: renderedChat.employeeId,
      name,
      examplePhrases: chat.examplePhrases,
    };
  }, [chat.examplePhrases, chat.participants, renderedChat.employeeId, storedAgent, storedAgentName]);

  const shouldActivateRuntimeSurface =
    !minimized && (hasActiveVoice || hasPendingLaunch ||
      (isDocumentVisible && (isViewportRuntimeActive || hasPendingApproval)));
  const previewMessages = useMemo(() => {
    if (forwarding || shouldActivateRuntimeSurface || deniedHydrationScopeKey === hydrationScopeKey ||
        !(hasAuthoritativeConversation || hasWarmHistory) || !conversation?.messages) return [];
    if ((conversation.sessionContext?.hiddenUntilUserMessage || conversation.sessionContext?.awaitingUserMessage) &&
        !conversation.messages.some(message => message.role === 'user' && !message.hidden)) return [];
    return recentChatPreview(conversation.messages);
  }, [conversation?.messages, conversation?.sessionContext?.hiddenUntilUserMessage,
    conversation?.sessionContext?.awaitingUserMessage, deniedHydrationScopeKey, hydrationScopeKey,
    hasAuthoritativeConversation, hasWarmHistory, shouldActivateRuntimeSurface, forwarding]);
  const [retainedRuntimeScopeKey, setRetainedRuntimeScopeKey] = useState<string | null>(null);
  useEffect(() => {
    if (shouldActivateRuntimeSurface && hasRenderableConversation) {
      setRetainedRuntimeScopeKey(hydrationScopeKey);
    }
  }, [shouldActivateRuntimeSurface, hasRenderableConversation, hydrationScopeKey]);
  // Scroll visibility controls effects, not the lifetime of an opened transcript.
  // Activity preserves drafts, pagination and scroll state while suspending the
  // offscreen dialog's subscriptions. Unvisited cards remain unmounted, and an
  // account/device/authorization change cannot reuse a retained dialog.
  const shouldMountRuntimeSurface =
    shouldActivateRuntimeSurface || retainedRuntimeScopeKey === hydrationScopeKey;
  const desktopPreviewParticipants = !shouldActivateRuntimeSurface
    ? []
    : participantInventory.participants.length > 0
      ? participantInventory.participants
      : chat.deviceId
        ? [
            {
              employeeId: chat.employeeId,
              deviceId: chat.deviceId,
              sessionId: chat.sessionId,
              displayName: storedAgentName || 'Desktop',
              desktopLabel: 'Desktop',
              thumbnailUri: `/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png?${new URLSearchParams(
                {
                  deviceId: chat.deviceId,
                  captureMode: 'cached',
                }
              ).toString()}`,
            },
          ]
        : [];
  const auditOrigin = persistedTaskMetadata?.reassignmentOrigin;
  const additionalStreamPreview =
    shouldActivateRuntimeSurface && (desktopPreviewParticipants.length > 0 || auditOrigin) ? (
      <>
        {desktopPreviewParticipants.map(participant => (
          <CollapsedStreamPreview
            key={participant.deviceId}
            sessionId={participant.sessionId}
            streamId={`participant-desktop:${participant.deviceId}`}
            deviceId={participant.deviceId}
            displayName={participant.desktopLabel}
            previewImageSrc={participant.thumbnailUri}
            platform={'platform' in participant ? participant.platform : undefined}
            emphasized
            selected={
              (participantInventory.selectedParticipant?.deviceId ?? chat.deviceId) ===
              participant.deviceId
            }
            allowLiveWebRtcPreview={false}
            onExpand={() => {
              participantInventory.selectParticipant?.(participant.deviceId);
              selectMiniChatDesktop({ ...participant, });
            }}
          />
        ))}
        {auditOrigin ? (
          <ReassignedStreamAudits
            key={JSON.stringify(auditOrigin)}
            source={auditOrigin}
            accountScopeKey={accountScopeKey}
            authEpoch={authEpoch}
          />
        ) : null}
      </>
    ) : undefined;

  if (hideAutomaticTask) return null;

  return (
    <article
      ref={articleRef}
      onClickCapture={event => {
        const target = event.target as HTMLElement;
        if (target.closest('button')) return;
        void useWebChatDockStore.getState().viewChatUpdate(chat);
      }}
      tabIndex={-1}
      data-chat-session-id={chat.sessionId}
      data-chat-identity={miniChatIdentityKey(chat)}
      data-chat-runtime-mounted={shouldMountRuntimeSurface ? 'true' : 'false'}
      style={{ viewTransitionName: chatPresentationTransitionName(miniChatWindowKey(chat)) }}
      className={`aglit-web-mini-chat aglit-remote-chat-light-theme pointer-events-auto flex shrink-0 flex-col overflow-hidden rounded-[4px] border border-neutral-200 bg-white shadow-[0_12px_40px_rgba(15,23,42,0.18)] ${
        minimized
          ? 'aglit-web-mini-chat-minimized h-11 w-[280px]'
          : 'h-[min(480px,calc(66.666667dvh-112px))] w-[360px]'
      } ${attention && attention !== 'input' ? 'border-neutral-950 shadow-[0_12px_40px_rgba(0,0,0,0.3)]' : ''}`}
      aria-label={renderedChat.title || 'Open chat'}
    >
      <CompactChatHeader
        chat={renderedChat}
        density="mini"
        loadTaskMetadata={isViewportRuntimeActive}
        attention={attention}
        active={
          isSessionActive ||
          participantInventory.participants.some(participant => participant.isActive)
        }
        onExpand={minimized ? undefined : () => onExpand(renderedChat)}
        onMinimize={minimized ? undefined : () => onMinimize(renderedChat)}
        onRestore={minimized ? () => onRestore(renderedChat) : undefined}
        onClose={() => onClose(renderedChat)}
      />
      <div
        className={`flex min-h-0 flex-1 flex-col bg-white ${minimized ? 'invisible h-0 overflow-hidden' : ''}`}
        aria-hidden={minimized}
      >
        {!minimized && (forwarding || auditOrigin || chat.handoffWindowKey) ? (
          <div className="shrink-0 px-3 pt-2"><TaskReassignedPill /></div>
        ) : null}
        {hasRenderableConversation && hydrationError === hydrationScopeKey ? (
          <button type="button" className="w-full shrink-0 px-3 py-1 text-xs text-neutral-600"
            title={chatHydrationFailureDescription(hydrationFailure, hydrationScopeKey)}
            aria-description={chatHydrationFailureDescription(hydrationFailure, hydrationScopeKey)}
            aria-label={chatHydrationFailureDescription(hydrationFailure, hydrationScopeKey)
              ? `${chatHydrationFailureDescription(hydrationFailure, hydrationScopeKey)} Retry loading chat.` : undefined}
            onClick={() => {
              setHydrationAttempt(attempt => attempt + 1);
            }}>
            Couldn't refresh this chat. Retry
          </button>
        ) : null}
        {shouldMountRuntimeSurface && hasRenderableConversation ? (
          <Activity key={hydrationScopeKey} mode={shouldActivateRuntimeSurface ? 'visible' : 'hidden'}>
          <div className="min-h-0 flex-1" inert={forwarding}>
            <ChatDialog
            isOpen={true}
            onClose={() => {
              onClose(renderedChat);
            }}
            employeeId={renderedChat.employeeId}
            deviceId={chat.deviceId}
            sessionId={chat.sessionId}
            initialSession={conversation ?? undefined}
            agentConfigOverride={agentConfigOverride}
            mode="text"
            windowed={true}
            autoLaunch={
              pendingLaunch?.dispatchState === 'retryable' && Boolean(pendingLaunch.message.trim())
            }
            initialMessage={getRetryableLaunchDraft(pendingLaunch)}
            initialClientMessageId={pendingLaunch?.clientMessageId ?? null}
            initialAttachments={pendingLaunch?.attachments ?? null}
            onAutoLaunchComplete={() => {
              useRemoteNewChatLaunchStore.getState().clearLaunch(chat.sessionId);
            }}
            allowSessionActions={true}
            hideHeader={true}
            useOverlayChrome={false}
            useCardChrome={false}
            containerClassName="aglit-web-mini-chat-dialog h-full max-h-none bg-white"
            layout="desktop"
            allowAgentNavigation={false}
            suppressHeaderBorder={true}
            suppressPublicStreamPane={true}
            additionalStreamPreview={additionalStreamPreview}
            onRequestStreamSelect={() => selectMiniChatDesktop(renderedChat)}
            />
          </div>
          </Activity>
        ) : null}
        {!minimized && !(shouldActivateRuntimeSurface && hasRenderableConversation) ? (
          <div
            data-chat-preview
            className="flex min-h-0 flex-1 flex-col justify-end gap-2 overflow-hidden p-3 text-sm text-neutral-600"
          >
            {hydrationError === hydrationScopeKey ? (
              <>
                <p role="status">Couldn't load this chat.</p>
                <button
                  type="button"
                  className="rounded-full border border-neutral-300 px-4 py-2 text-neutral-950 hover:bg-neutral-100"
                  title={chatHydrationFailureDescription(hydrationFailure, hydrationScopeKey)}
                  aria-description={chatHydrationFailureDescription(hydrationFailure, hydrationScopeKey)}
                  aria-label={chatHydrationFailureDescription(hydrationFailure, hydrationScopeKey)
                    ? `${chatHydrationFailureDescription(hydrationFailure, hydrationScopeKey)} Retry loading chat.` : undefined}
                  onClick={() => {
              setHydrationAttempt(attempt => attempt + 1);
            }}
                >
                  Retry loading chat
                </button>
              </>
            ) : (
              previewMessages.length > 0 ? (
                previewMessages.map(({ role, text }, index) => (
                  <p
                    key={index}
                    className={role === 'user'
                      ? 'ml-auto max-w-[85%] rounded-xl bg-neutral-100 px-3 py-2 text-neutral-900'
                      : 'max-w-[90%] px-2 py-1 text-neutral-800'}
                  >
                    <span className="line-clamp-3 break-words">{text}</span>
                  </p>
                ))
              ) : (
                <p className="px-2 py-1" role={isRuntimeInRange ? 'status' : undefined}>
                  {hasRenderableConversation
                    ? forwarding ? 'Moving chat…' : isSessionActive ? 'Working…' : 'No messages yet'
                    : 'Loading chat…'}
                </p>
              )
            )}
            {!forwarding && isRuntimeInRange && isDockScrolling && hasRenderableConversation ? (
              <button
                type="button"
                className="self-start rounded-md px-2 py-1 text-xs font-medium text-neutral-700 hover:bg-neutral-100 focus-visible:outline focus-visible:outline-2"
                onClick={() => {
                  articleRef.current?.focus({ preventScroll: true });
                  setRuntimeOpenedInViewport(true);
                  void useWebChatDockStore.getState().viewChatUpdate(chat);
                }}
              >
                Open chat
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
});

export function WebChatDock({
  chats,
  layoutChats = chats,
  reservePendingPositions = false,
  restoringSavedChats = true,
  onRetryRestore,
  excludedChatKey = null,
  onClose,
  onExpand,
}: WebChatDockProps) {
  const updateChat = useWebChatDockStore(state => state.updateChat);
  const accountScopeKey = useWebChatDockStore(state => state.accountScopeKey);
  const chatRevealRequest = useWebChatDockStore(state => state.chatRevealRequest);
  const acknowledgeChatReveal = useWebChatDockStore(state => state.acknowledgeChatReveal);
  const [hydrationQueue] = useState(() => new IdentityBoundedQueue(2));
  const [dockViewport] = useState(() => createChatDockViewport(readDocumentVisibility));
  const isDocumentVisible = useDocumentVisibility();
  const scrollMotion = useRef<{ lastLeft: number | null; pendingLeft: number | null; timer: number | null }>({
    lastLeft: null,
    pendingLeft: null,
    timer: null,
  });
  const flushScrollPosition = useCallback(() => {
    const motion = scrollMotion.current;
    if (motion.pendingLeft === null) return;
    persistDockScrollLeft(motion.pendingLeft, accountScopeKey);
    motion.pendingLeft = null;
  }, [accountScopeKey]);
  useEffect(() => {
    window.addEventListener('pagehide', flushScrollPosition);
    return () => {
      window.removeEventListener('pagehide', flushScrollPosition);
      const motion = scrollMotion.current;
      if (motion.timer !== null) window.clearTimeout(motion.timer);
      motion.timer = null;
      dockViewport.setScrolling(false);
      flushScrollPosition();
    };
  }, [dockViewport, flushScrollPosition]);
  useEffect(() => {
    if (isDocumentVisible) dockViewport.refresh();
  }, [isDocumentVisible, dockViewport]);
  const [floatingChatViewport, setFloatingChatViewport] = useState(
    () => typeof window !== 'undefined' && isFloatingChatViewport(window)
  );
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const hasPresentedChatsRef = useRef(false);
  const hasUserScrollIntentRef = useRef(false);
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const updateViewport = () => setFloatingChatViewport(isFloatingChatViewport(window));
    updateViewport();
    window.addEventListener('resize', updateViewport);
    return () => window.removeEventListener('resize', updateViewport);
  }, []);

  const handleMinimize = useCallback(
    (chat: MiniChatDescriptor) => updateChat(chat, { minimized: true }),
    [updateChat]
  );
  const handleRestore = useCallback(
    (chat: MiniChatDescriptor) => {
      void useWebChatDockStore.getState().viewChatUpdate(chat);
      useWebChatDockStore.getState().openChat(chat);
    },
    []
  );

  useLayoutEffect(() => {
    const scrollContainer = scrollContainerRef.current;
    if (
      !floatingChatViewport ||
      !scrollContainer ||
      (chats.length === 0 && !reservePendingPositions)
    ) {
      hasPresentedChatsRef.current = false;
      return;
    }
    // A deliberate open takes precedence over passive saved-window restoration.
    const requestedTarget =
      chatRevealRequest &&
      chats.some(chat => miniChatIdentityKey(chat) === chatRevealRequest.identityKey)
        ? Array.from(scrollContainer.querySelectorAll<HTMLElement>('[data-chat-identity]')).find(
            element => element.dataset.chatIdentity === chatRevealRequest.identityKey
          )
        : null;
    if (requestedTarget && chatRevealRequest) {
      hasPresentedChatsRef.current = true;
      hasUserScrollIntentRef.current = true;
      const viewport = scrollContainer.getBoundingClientRect();
      const card = requestedTarget.getBoundingClientRect();
      const delta =
        card.right > viewport.right
          ? card.right - viewport.right
          : card.left < viewport.left
            ? card.left - viewport.left
            : 0;
      // Commit the requested position before consuming the reveal. A smooth scroll
      // can still be in flight when hydration or restored layout changes the row,
      // leaving an opened chat off-screen after its one-shot request is cleared.
      if (delta) scrollContainer.scrollLeft += delta;
      const motion = scrollMotion.current;
      if (motion.timer !== null) window.clearTimeout(motion.timer);
      motion.timer = null;
      motion.pendingLeft = null;
      motion.lastLeft = scrollContainer.scrollLeft;
      dockViewport.setScrolling(false);
      persistDockScrollLeft(scrollContainer.scrollLeft, accountScopeKey);
      acknowledgeChatReveal(chatRevealRequest);
      return;
    }
    if (!hasPresentedChatsRef.current || reservePendingPositions) {
      hasPresentedChatsRef.current = true;
      if (!hasUserScrollIntentRef.current) {
        const savedScrollLeft = readPersistedDockScrollLeft(accountScopeKey);
        // A zero offset saved before an employee switch can strand the most
        // recently opened chat beyond the viewport after restoration.
        scrollContainer.scrollLeft = restoredDockScrollLeft(
          savedScrollLeft,
          scrollContainer.scrollWidth
        );
        scrollMotion.current.lastLeft = scrollContainer.scrollLeft;
      }
      return;
    }
    // Only explicit opens/restores create a reveal request. History hydration,
    // background attention and saved-layout reordering preserve the user's place.
  }, [
    accountScopeKey,
    chats,
    layoutChats,
    floatingChatViewport,
    reservePendingPositions,
    chatRevealRequest,
    acknowledgeChatReveal,
    dockViewport,
  ]);

  if (
    (chats.length === 0 && (!reservePendingPositions || layoutChats.length === 0)) ||
    !floatingChatViewport
  ) {
    return null;
  }

  const visibleKeys = new Set(chats.map(miniChatIdentityKey));
  const positionedChats = reservePendingPositions
    ? [
        ...layoutChats,
        ...chats.filter(
          chat =>
            !layoutChats.some(saved => miniChatIdentityKey(saved) === miniChatIdentityKey(chat))
        ),
      ]
    : chats;

  return (
    <section
      ref={scrollContainerRef}
      className={WEB_CHAT_DOCK_SCROLL_CLASS_NAME}
      aria-label="Open chats"
      onWheelCapture={() => {
        hasUserScrollIntentRef.current = true;
      }}
      onPointerDownCapture={() => {
        hasUserScrollIntentRef.current = true;
      }}
      onScroll={event => {
        if (event.target !== event.currentTarget) return;
        const left = event.currentTarget.scrollLeft;
        const motion = scrollMotion.current;
        if (motion.lastLeft === left) return;
        if (motion.lastLeft !== null) dockViewport.setDirection(left > motion.lastLeft ? 1 : -1);
        motion.lastLeft = left;
        // Do not overwrite a saved position with a clamp during initial restoration.
        if (!reservePendingPositions || hasUserScrollIntentRef.current) motion.pendingLeft = left;
        if (motion.timer === null) dockViewport.setScrolling(true);
        else window.clearTimeout(motion.timer);
        motion.timer = window.setTimeout(() => {
          motion.timer = null;
          flushScrollPosition();
          dockViewport.setScrolling(false);
        }, DOCK_SCROLL_SETTLE_MS);
      }}
    >
      <div className={WEB_CHAT_DOCK_ROW_CLASS_NAME}>
        {positionedChats
          .filter(chat => miniChatIdentityKey(chat) !== excludedChatKey)
          .map(chat =>
            !visibleKeys.has(miniChatIdentityKey(chat)) ? (
              <div
                key={JSON.stringify([accountScopeKey, miniChatWindowKey(chat)])}
                data-pending-chat-position="true"
                aria-label={restoringSavedChats ? "Loading saved chat" : "Saved chat unavailable"}
                aria-busy={restoringSavedChats}
                style={{ zoom: 0.9 }}
                className={`pointer-events-auto flex shrink-0 items-center justify-center rounded-[4px] border border-neutral-200 bg-white text-sm text-neutral-600 shadow-[0_12px_40px_rgba(15,23,42,0.18)] ${
                  chat.minimized ? 'h-11 w-[280px]' : 'h-[min(480px,calc(66.666667dvh-112px))] w-[360px]'
                }`}
              >
                {restoringSavedChats ? 'Loading chat…' : chat.minimized ? (
                  <button type="button" onClick={onRetryRestore}
                    aria-label="Retry opening saved chats"
                    className="h-full w-full px-3 text-neutral-950 hover:bg-neutral-100">
                    Couldn’t open chat · Retry
                  </button>
                ) : (
                  <div className="flex flex-col items-center gap-3 p-5 text-center">
                    <p>Couldn’t open this saved chat.</p>
                    <button type="button" onClick={onRetryRestore}
                      className="rounded-full border border-neutral-300 px-4 py-2 text-neutral-950 hover:bg-neutral-100">
                      Retry opening saved chats
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <MiniChat
                key={JSON.stringify([accountScopeKey, miniChatWindowKey(chat)])}
                chat={chat}
                hydrationQueue={hydrationQueue}
                viewportRootRef={scrollContainerRef}
                dockViewport={dockViewport}
                minimized={chat.minimized === true}
                onClose={onClose}
                onExpand={onExpand}
                onMinimize={handleMinimize}
                onRestore={handleRestore}
              />
            )
          )}
      </div>
    </section>
  );
}
