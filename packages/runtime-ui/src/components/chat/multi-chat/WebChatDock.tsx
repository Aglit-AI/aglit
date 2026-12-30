import { ChatWorkspaceControls } from '../new-chat/ChatWorkspaceControls';
import { subscribeWarmChatReads, warmChatReadInvalidation, revokeWarmChatRead } from '../../../utils/warmChatRead';
import { deviceLastReachableAt, subscribeToDeviceReachability } from '../../../utils/deviceReachability';
import { isHistoryTransportFailure } from '../dialog/historyRecovery';
import { LoadState } from '../../shared/LoadState';
import type { SavedDockChatStatus } from '../../../hooks/useRestoredDockChats';
import { reportLoadFailure } from '../../../utils/failureLog';
import { chatReadReconnectDelay, isInterruptedChatRead, shouldRevokeChatRead } from '../../../utils/restoredChatRead';
import {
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
import { useRemoteBootstrapStore } from '../../../stores/remoteBootstrapStore';
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';

import { getRuntimeAPI } from '../../../api/runtime-api';
import { customerHostChatDeviceMatches } from '../../../api/customer-host-transport';
import { warmChatHistorySnapshot } from '../../../utils/chatRouteSessionRead';
import { isFloatingChatViewport } from '../../../constants/responsiveLayout';
import { INITIAL_CHAT_HISTORY_READ } from '../../../constants/sessionHistoryPagination';
import { useChatViewedUpdate } from '../../../hooks/useChatViewedUpdate';
import { readDocumentVisibility, useDocumentVisibility } from '../../../hooks/useDocumentVisibility';
import { usePersistedTaskMetadata } from '../../../hooks/usePersistedTaskTitle';
import { HorizontalScrollbar } from '../../shared/HorizontalScrollbar';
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
import { resolveSessionTaskId } from '../../../utils/persistedTaskTitle';
import { projectCanonicalSessionMetadata } from '../../../utils/sessionMetadataProjection';
import {
  participantsFromSession,
  requesterEmailFromSession,
} from '../../../utils/sessionParticipants';
import { ChatDialog } from '../dialog/ChatDialog';
import { getToolPillMouseWheelDelta } from '../text/toolPillWheel';
import { CollapsedStreamPreview } from '../live-stream/CollapsedStreamPreview';
import { useAssignedStreamDevices } from '../live-stream/useAssignedStreamDevices';
import { CompactChatHeader, type MiniChatAttention } from './CompactChatHeader';
import { ChatReconnectBoundary } from './ChatReconnectBoundary';
import { chatPresentationTransitionName } from './chatPresentationTransition';
import { IdentitySingleFlight } from './identitySingleFlight';
import { selectMiniChatDesktop } from './miniChatNavigation';
import {
  WEB_CHAT_DOCK_ROW_CLASS_NAME,
  WEB_CHAT_DOCK_SCROLL_CLASS_NAME,
  createChatDockViewport,
  restoredDockScrollLeft,
  readPersistedDockScrollLeft,
} from './webChatDockLayout';

const isGenericAgentName = (value: string): boolean =>
  value.toLowerCase() === 'agent' || value.toLowerCase() === 'assistant';

const DOCK_SCROLL_LEFT_STORAGE_KEY_PREFIX = 'aglit:web-chat-dock-scroll-left:v2:';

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
const NEW_CHAT_HISTORY_RETRY_DELAYS_MS = [1_000, 2_500, 5_000, 10_000];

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
    if (isInterruptedChatRead(error)) return 'scope-changed';
    if (failure.name === 'AbortError') return 'cancelled';
    if (failure.name === 'SyntaxError') return 'invalid-json';
    switch (failure.message) {
      case 'Chat history was not returned': return 'missing-history';
      case 'Chat identity mismatch':
      case 'Chat history owner does not match the requested scope': return 'owner-mismatch';
      case 'Original native mini computer unavailable':
      case 'Native mini computer state unavailable': return 'native-unavailable';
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

const OTHER_COMPUTER_MESSAGE = 'This chat is on another computer.';
const OPEN_ON_ITS_COMPUTER_LABEL = 'Open chat';

function chatHydrationFailureDescription(failure: ChatHydrationFailure | null, scopeKey: string, otherComputer = false): string | undefined {
  if (!failure || failure.scopeKey !== scopeKey) return undefined;
  // A chat on a computer that is not selected loads over its own connection, which this
  // browser may not be verified for. That is not a lost sign-in or a revoked chat.
  if (otherComputer && (failure.reason === 'http-401' || failure.reason === 'http-403'))
    return OTHER_COMPUTER_MESSAGE;
  const explanations: Record<ChatHydrationFailureReason, string> = {
    'http-401': 'Could not verify access to this chat.',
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
  return explanations[failure.reason];
}

const SAVED_CHAT_STATUS_MESSAGES: Record<SavedDockChatStatus, string> = {
  retrying: 'Still trying to load this chat…',
  'no-access': 'You no longer have access to this chat.',
  'other-computer': OTHER_COMPUTER_MESSAGE,
  deleted: 'This chat was deleted.',
  unavailable: 'Couldn’t open this saved chat.',
};

// Switching computers invalidates a whole dock at once. Bound only speculative
// transcript work. A card entering the viewport cancels its queued callback
// and joins or starts its own protected read immediately.
class DockHistoryReads extends IdentitySingleFlight {
  private readonly waiting = new Map<string, () => void>();
  private prefetching = 0;

  prefetch(scope: string, read: () => Promise<void>) {
    const start = () => {
      this.waiting.delete(scope);
      this.prefetching++;
      void read().finally(() => {
        this.prefetching--;
        this.waiting.values().next().value?.();
      });
    };
    if (this.prefetching < 2) start();
    else this.waiting.set(scope, start);
    return () => {
      if (this.waiting.get(scope) === start) this.waiting.delete(scope);
    };
  }
}

type WebChatDockProps = {
  chats: MiniChatDescriptor[];
  /** Complete saved layout: authorization and expanded-route filtering are not open actions. */
  layoutChats?: MiniChatDescriptor[];
  reservePendingPositions?: boolean;
  restoringSavedChats?: boolean;
  onRetryRestore?: () => void;
  /** Why a saved card's content is missing, by identity key. The card always stays. */
  savedChatStatuses?: Record<string, SavedDockChatStatus>;
  excludedChatKey?: string | null;
  onClose: (chat: MiniChatDescriptor) => void;
  onExpand: (chat: MiniChatDescriptor) => void;
};

const MiniChat = memo(function MiniChat({
  chat,
  hydrationReads,
  viewportRootRef,
  dockViewport,
  appearedChats,
  minimized,
  onClose,
  onExpand,
  onMinimize,
  onRestore,
}: {
  chat: MiniChatDescriptor;
  hydrationReads: DockHistoryReads;
  viewportRootRef: RefObject<HTMLElement | null>;
  dockViewport: ReturnType<typeof createChatDockViewport>;
  appearedChats: Set<string>;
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
  const appearanceKey = JSON.stringify([accountScopeKey, miniChatIdentityKey(chat)]);
  const attachArticle = useCallback((element: HTMLElement | null) => {
    articleRef.current = element;
    if (!element || appearedChats.has(appearanceKey)) return;
    appearedChats.add(appearanceKey);
    element.dataset.aglitMotionCard = '';
  }, [appearanceKey, appearedChats]);
  const isDocumentVisible = useDocumentVisibility();
  const [isRuntimeInRange, setInViewport] = useState(false);
  const [hasFocusWithin, setHasFocusWithin] = useState(false);
  const [isReadingHistory, setIsReadingHistory] = useState(false);
  const rosterEmployeeName = useRemoteBootstrapStore(state => state.remoteHeaderDevices.find(device =>
    device.deviceId === chat.deviceId && device.employeeId === chat.employeeId
  )?.deviceName?.trim() || null);
  useEffect(() => {
    const name = rosterEmployeeName;
    if (!name || useWebChatDockStore.getState().accountScopeKey !== accountScopeKey) return;
    const participant = chat.participants.find(item => item.id === chat.employeeId);
    if (participant?.name === name) return;
    updateChat(chat, { participants: participantsFromSession({
      employeeId: chat.employeeId, agentName: name, existing: chat.participants,
    }) });
  }, [accountScopeKey, chat, rosterEmployeeName, updateChat]);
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
  const linkedTaskId = resolveSessionTaskId(conversation) || chat.taskId || null;
  // Only an attention-opened card is automatic. A saved card reloads as `restored`,
  // but the person had it open: hiding or removing it closed their chats on refresh.
  const automaticTask = Boolean(linkedTaskId && chat.openReason === 'attention');
  const { data: persistedTaskMetadata } = usePersistedTaskMetadata({
    enabled: automaticTask || isRuntimeInRange,
    taskId: linkedTaskId,
    sessionId: chat.sessionId,
    employeeId: chat.employeeId,
    deviceId: chat.deviceId,
  });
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
    (persistedTaskMetadata?.requestedByEmail ? [persistedTaskMetadata.requestedByEmail] : undefined);
  const belongsToViewer = Boolean(viewerEmail && participantEmails?.some(email => email.trim().toLowerCase() === viewerEmail));
  const hideAutomaticTask = automaticTask && !belongsToViewer;
  useEffect(() => {
    if (automaticTask && participantEmails && !belongsToViewer) {
      useWebChatDockStore.getState().removeAutomaticChat(chat);
    }
  }, [automaticTask, participantEmails, belongsToViewer, chat]);
  // Collapsed bars still need the lightweight unread receipt that makes fresh
  // replies black; their transcript runtime intentionally remains inactive.
  const viewedUpdate = useChatViewedUpdate(
    chat, (minimized || isRuntimeInRange) && !hideAutomaticTask
  );
  const hasUnreadReply = viewedUpdate ? !viewedUpdate.viewed : false;
  const participantInventory = useAssignedStreamDevices({
    enabled: isDocumentVisible && isRuntimeInRange && !minimized && !hideAutomaticTask,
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
  const [hydrationAttempt, setHydrationAttempt] = useState(0);
  const readAttemptRef = useRef(0);
  const reconnectAttemptRef = useRef<{ scopeKey: string; attempt: number; count: number } | null>(null);
  const [historyRetry, setHistoryRetry] = useState<{
    scopeKey: string;
    delayMs: number;
    reconnect: boolean;
  } | null>(null);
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
  const chatReadScopeKey = JSON.stringify([accountScopeKey, authEpoch, chat.deviceId ?? null, chat.sessionId, chat.employeeId]);
  // Invalidation immediately hides stale history. A rejection from this same
  // scoped read may still schedule recovery after it revoked that history.
  const hydrationScopeKey = JSON.stringify([chatReadScopeKey, warmHistoryScope.slice(0, -2)]);
  const hasAuthoritativeConversation = authoritativeHydrationScopeKey === hydrationScopeKey;
  const hasWarmHistory = warmHistoryScope.endsWith('/1');
  const hasPendingLaunch = Boolean(pendingLaunch);
  const presentedScopeRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    // Keep a displayed transcript while its transport renews or its optimistic
    // launch hands off to history. Account or chat revocation changes this key.
    if (hasWarmHistory || hasPendingLaunch || hasAuthoritativeConversation) {
      presentedScopeRef.current = hydrationScopeKey;
      rememberPresentedHydrationScope(hydrationScopeKey);
    }
  }, [hasWarmHistory, hasPendingLaunch, hasAuthoritativeConversation, hydrationScopeKey]);
  const needsHistoryNow = isRuntimeInRange || hasPendingLaunch;
  const backgroundHistory = chat.openReason === 'restored' && !needsHistoryNow &&
    !hasFocusWithin && !isReadingHistory && !isSessionActive && !hasPendingApproval;
  const canReadHistory = isDocumentVisible && !hideAutomaticTask && (hasPendingLaunch || !minimized);
  const historyAdmission = useRef<{ scope: string; readScope: string; allowed: boolean; foreground: boolean } | null>(null);
  const pendingHistoryRead = useRef<string | null>(null);
  const launchHistoryScopeRef = useRef<string | null>(null);
  const wasDocumentVisible = useRef(isDocumentVisible);
  const lastForegroundRead = useRef(0);
  useLayoutEffect(() => {
    historyAdmission.current = { scope: hydrationScopeKey, readScope: chatReadScopeKey, allowed: canReadHistory, foreground: needsHistoryNow };
    return () => { historyAdmission.current = null; };
  }, [hydrationScopeKey, chatReadScopeKey, canReadHistory, needsHistoryNow, hydrationReads]);
  // A remount can temporarily replace the rows the reader is viewing with the latest page.
  const shouldShowChatBody = !minimized && (
    isRuntimeInRange || hasFocusWithin || isReadingHistory || hasPendingLaunch
  );
  const hasRenderableConversation = deniedHydrationScopeKey !== chatReadScopeKey && (
    hasAuthoritativeConversation ||
    hasWarmHistory ||
    hasPendingLaunch ||
    presentedScopeRef.current === hydrationScopeKey ||
    (conversation != null && presentedHydrationScopes.has(hydrationScopeKey))
  );
  const mountedBodyScope = useRef<string | null>(null);
  const shouldRenderChatBody = shouldShowChatBody || (
    minimized && chat.retainMinimizedBody === true && mountedBodyScope.current === hydrationScopeKey
  );
  useLayoutEffect(() => {
    mountedBodyScope.current = shouldRenderChatBody && hasRenderableConversation ? hydrationScopeKey : null;
  }, [shouldRenderChatBody, hasRenderableConversation, hydrationScopeKey]);

  useEffect(() => {
    const article = articleRef.current;
    if (!article || hideAutomaticTask) return;
    return dockViewport.observe(viewportRootRef.current, article, inRange => {
      setInViewport(inRange);
      if (!inRange) {
        // Removing a focused button can leave the card without a React blur event.
        setHasFocusWithin(article.contains(article.ownerDocument.activeElement));
      }
    });
  }, [dockViewport, viewportRootRef, chat.sessionId, hideAutomaticTask]);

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

  const retryHistory = () => {
    reconnectAttemptRef.current = null;
    setHistoryRetry(null);
    setHydrationAttempt(attempt => attempt + 1);
  };

  // A refused read stays refused until someone retries. Selecting this chat's computer
  // brings its verified connection, so read again instead of leaving the error up.
  const selectedDeviceId = useRemoteScopeStore(state => state.deviceId);
  const onSelectedComputer = Boolean(chat.deviceId) && selectedDeviceId === chat.deviceId;
  const wasOnSelectedComputer = useRef(onSelectedComputer);
  useEffect(() => {
    const selectedNow = onSelectedComputer && !wasOnSelectedComputer.current;
    wasOnSelectedComputer.current = onSelectedComputer;
    if (!selectedNow || (deniedHydrationScopeKey !== chatReadScopeKey && hydrationError !== chatReadScopeKey)) return;
    reconnectAttemptRef.current = null;
    setHistoryRetry(null);
    setHydrationAttempt(attempt => attempt + 1);
  }, [onSelectedComputer, deniedHydrationScopeKey, hydrationError, chatReadScopeKey]);

  useEffect(() => {
    const resumed = isDocumentVisible && !wasDocumentVisible.current;
    wasDocumentVisible.current = isDocumentVisible;
    const interrupted = hydrationFailure?.scopeKey === chatReadScopeKey &&
      (hydrationFailure.reason === 'scope-changed' || hydrationFailure.reason === 'native-unavailable' ||
        (hydrationFailure.reason === 'http-404' && deniedHydrationScopeKey !== chatReadScopeKey));
    if (!resumed || historyRetry?.scopeKey === chatReadScopeKey || minimized || !isRuntimeInRange || !(hasAuthoritativeConversation || hasWarmHistory || interrupted) ||
        pendingHistoryRead.current === chatReadScopeKey) return;
    const now = Date.now();
    if (now - lastForegroundRead.current < 5000) return;
    lastForegroundRead.current = now;
    // Reuse the bounded history queue and leave the loaded transcript on screen.
    setHydrationAttempt(attempt => attempt + 1);
  }, [isDocumentVisible, minimized, isRuntimeInRange, hasAuthoritativeConversation, hasWarmHistory, chatReadScopeKey, hydrationFailure, deniedHydrationScopeKey, historyRetry]);

  // A loaded card may have no fetch in flight when connectivity drops. Queue
  // only a history refresh, leaving the chat and its composer mounted.
  useEffect(() => {
    if (!canReadHistory || !needsHistoryNow || deniedHydrationScopeKey === chatReadScopeKey ||
        hydrationError === chatReadScopeKey || historyRetry?.scopeKey === chatReadScopeKey) return;
    const offline = () => {
      if (pendingHistoryRead.current !== chatReadScopeKey) {
        setHistoryRetry({ scopeKey: chatReadScopeKey, delayMs: 30_000, reconnect: true });
      }
    };
    window.addEventListener('offline', offline);
    if (!navigator.onLine) offline();
    return () => window.removeEventListener('offline', offline);
  }, [canReadHistory, needsHistoryNow, deniedHydrationScopeKey, hydrationError, chatReadScopeKey, historyRetry]);

  const reconnecting = historyRetry?.scopeKey === chatReadScopeKey && historyRetry.reconnect;
  const [prolongedScope, setProlongedScope] = useState<string | null>(null);
  useEffect(() => {
    if (!reconnecting) {
      if (reconnectAttemptRef.current?.scopeKey !== chatReadScopeKey) setProlongedScope(null);
      return;
    }
    const timer = setTimeout(() => setProlongedScope(chatReadScopeKey), 20_000);
    return () => clearTimeout(timer);
  }, [reconnecting, chatReadScopeKey]);
  const reconnectPaused = useRef(false);
  useEffect(() => {
    if (historyRetry?.scopeKey !== chatReadScopeKey) return;
    if (!canReadHistory || !needsHistoryNow) {
      reconnectPaused.current = true;
      return;
    }
    const resume = reconnectPaused.current;
    reconnectPaused.current = false;
    let finished = false;
    const retry = () => {
      // Probe even when the browser has missed an online event.
      if (finished || historyAdmission.current?.readScope !== chatReadScopeKey ||
          pendingHistoryRead.current === chatReadScopeKey) return;
      finished = true;
      if (historyRetry.reconnect) {
        const previous = reconnectAttemptRef.current;
        reconnectAttemptRef.current = {
          scopeKey: chatReadScopeKey,
          attempt: hydrationAttempt + 1,
          count: previous?.scopeKey === chatReadScopeKey ? previous.count + 1 : 1,
        };
      }
      setHistoryRetry(null);
      setHydrationAttempt(attempt => attempt + 1);
    };
    let timer = setTimeout(retry, historyRetry.reconnect && !navigator.onLine ? 30_000 : historyRetry.delayMs);
    if (!historyRetry.reconnect) return () => clearTimeout(timer);
    let expedited = false;
    const wake = () => {
      if (expedited || finished) return;
      expedited = true;
      clearTimeout(timer);
      timer = setTimeout(retry, 150 + Math.random() * 600);
    };
    // A healthy device also emits a signal on every successful request.
    // Only accelerate the first answer after a gap, never each sibling read.
    let lastAnswer = deviceLastReachableAt(chat.deviceId);
    const unsubscribe = chat.deviceId && subscribeToDeviceReachability(chat.deviceId, () => {
      const now = Date.now();
      if (now - lastAnswer > 5000) wake();
      lastAnswer = now;
    });
    window.addEventListener('online', wake);
    window.addEventListener('pageshow', wake);
    if (resume) wake();
    return () => {
      finished = true;
      clearTimeout(timer);
      if (unsubscribe) unsubscribe();
      window.removeEventListener('online', wake);
      window.removeEventListener('pageshow', wake);
    };
  }, [historyRetry, chatReadScopeKey, canReadHistory, needsHistoryNow, hydrationAttempt, chat.deviceId]);

  useEffect(() => {
    if (deniedHydrationScopeKey === chatReadScopeKey &&
      deniedAttemptRef.current === hydrationAttempt) return;
    if (!canReadHistory || pendingHistoryRead.current === chatReadScopeKey ||
        historyRetry?.scopeKey === chatReadScopeKey) return;
    // A new approval or a retry needs a fresh read even if a previous
    // snapshot was already displayed for this scope.
    if ((hasAuthoritativeConversation || hasWarmHistory) && !hasPendingApproval &&
        readAttemptRef.current === hydrationAttempt) return;
    const isCurrentScope = () => historyAdmission.current?.scope === hydrationScopeKey;
    const launchMatchesReadScope = () => {
      const launch = useRemoteNewChatLaunchStore.getState().peekLaunch(chat.sessionId);
      return launch?.dispatchState === 'dispatching' && matchesRemoteNewChatLaunchScope(launch, {
        sessionId: chat.sessionId, deviceId: chat.deviceId,
        employeeId: chat.employeeId, accountScopeKey,
      });
    };
    let handledRead = false;
    const begin = () => {
      pendingHistoryRead.current = chatReadScopeKey;
      return hydrationReads.run(hydrationScopeKey, async () => {
        if (!isCurrentScope() || !historyAdmission.current?.allowed) return null;
        if (launchMatchesReadScope()) launchHistoryScopeRef.current = hydrationScopeKey;
        readAttemptRef.current = hydrationAttempt;
        setHydrationError(null);
        const reconnect = reconnectAttemptRef.current;
        const silentReconnect = historyAdmission.current?.foreground === false ||
          (reconnect?.scopeKey === chatReadScopeKey && reconnect.attempt === hydrationAttempt);
        // One protected read supplies both authorization and the latest history.
        // Warm history can remain visible while it runs; no second loader replaces it.
        return getRuntimeAPI().getChat(
          chat.sessionId,
          chat.employeeId,
          {
            ...INITIAL_CHAT_HISTORY_READ,
          },
          chat.deviceId,
          { revalidateAuthorization: true, ...(silentReconnect ? { silentReconnect } : {}) }
        );
      });
    };
    const read = () => begin()
      .then(result => {
        if (!isCurrentScope() || !result) return;
        handledRead = true;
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
        store.markConversationHydrated(scopedConversationKey(chat.sessionId, chat));
        launchHistoryScopeRef.current = null;
        reconnectAttemptRef.current = null;
        setProlongedScope(null);
        setDeniedHydrationScopeKey(null);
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
        const denied = shouldRevokeChatRead(error);
        if (!isCurrentScope() && !(denied && historyAdmission.current?.readScope === chatReadScopeKey)) return;
        handledRead = true;
        const status = (error as { status?: number } | null)?.status;
        const launchRetryDelay = NEW_CHAT_HISTORY_RETRY_DELAYS_MS[hydrationAttempt];
        if (launchRetryDelay !== undefined && !hasAuthoritativeConversation && !hasWarmHistory &&
            (launchHistoryScopeRef.current === hydrationScopeKey || launchMatchesReadScope()) &&
            (status === 404 || (status == null && isMissingMiniChatConversationError(error)))) {
          // The send can clear the marker before a history read started during
          // launch returns. Retry the read, never the already-dispatched message.
          launchHistoryScopeRef.current = hydrationScopeKey;
          setHistoryRetry({ scopeKey: chatReadScopeKey, delayMs: launchRetryDelay, reconnect: false });
          return;
        }
        launchHistoryScopeRef.current = null;
        if (denied) {
          if (chat.deviceId) revokeWarmChatRead(accountScopeKey, chat.deviceId, chat.sessionId);
          deniedAttemptRef.current = hydrationAttempt;
          setDeniedHydrationScopeKey(chatReadScopeKey);
        }
        const previous = reconnectAttemptRef.current;
        const count = previous?.scopeKey === chatReadScopeKey ? previous.count : 0;
        const delayMs = chatReadReconnectDelay(error, count) ??
          (!denied && isHistoryTransportFailure(error) ? chatReadReconnectDelay({ status: 503 }, count) : null);
        if (delayMs !== null) {
          // Keep this read out of the device queue while the connection recovers.
          setHistoryRetry({ scopeKey: chatReadScopeKey, delayMs, reconnect: true });
          return;
        }
        const failureReason = classifyChatHydrationFailure(error);
        const failureDetail = error as { status?: number; code?: string; message?: string } | null;
        // Every visible failure is logged with its cause, so a flood is traceable.
        console.warn('[WebChatDock] Chat read failed', {
          reason: failureReason, status: failureDetail?.status, code: failureDetail?.code,
          message: failureDetail?.message, deviceId: chat.deviceId, sessionId: chat.sessionId,
        });
        setHydrationFailure({ scopeKey: chatReadScopeKey, reason: failureReason });
        setHydrationError(chatReadScopeKey);
        reportLoadFailure({ what: 'dock-chat', reason: 'The chat could not be read', deviceId: chat.deviceId, sessionId: chat.sessionId });
        // Open-chat layout is user state. A remote 404 is not safe deletion evidence: during
        // refresh it can come from an unready runtime generation, stale auth binding, or a
        // temporarily incomplete remote index. Keep the persisted descriptor and cached history;
        // only an explicit user close may remove it from the dock.
        console.warn('[WebChatDock] Failed to hydrate mini chat', {
          sessionId: chat.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        if (pendingHistoryRead.current === chatReadScopeKey) {
          pendingHistoryRead.current = null;
          // Scope/visibility may have changed while this read occupied the lane.
          // Clearing a ref alone cannot wake the effect that skipped that pending read.
          if (!handledRead && historyAdmission.current?.readScope === chatReadScopeKey &&
              historyAdmission.current.allowed) setHydrationAttempt(attempt => attempt + 1);
        }
      });
    if (backgroundHistory) return hydrationReads.prefetch(hydrationScopeKey, read);
    void read();
  }, [
    backgroundHistory,
    hydrationScopeKey,
    chatReadScopeKey,
    accountScopeKey,
    deniedHydrationScopeKey,
    hydrationAttempt,
    canReadHistory,
    historyRetry,
    hasPendingApproval,
    hasAuthoritativeConversation,
    hasWarmHistory,
    chat.sessionId,
    chat.employeeId,
    chat.deviceId,
    hydrationReads,
  ]);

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
      storedAgentName: rosterEmployeeName || storedAgentName,
      existingAgentName: rosterEmployeeName || existingAgentName,
    });
    const nextTitle = resolveMiniChatTitle(conversation.title, conversation.sessionContext, {
      taskId,
      fallback: persistedTaskTitle || chat.title,
      messages: conversation.messages,
    });
    updateChat(chat, {
      employeeId: resolvedEmployeeId,
      title: nextTitle.title,
      hasExplicitTitle: nextTitle.hasExplicitTitle,
      ...(conversation.messages?.length ? { isNewWindow: false } : {}),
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
    rosterEmployeeName,
    updateChat,
  ]);

  const renderedChat = useMemo(() => {
    if (!conversation) {
      return chat;
    }
    const metadata = projectCanonicalSessionMetadata({
      sessionId: chat.sessionId,
      title: conversation.title,
      messages: conversation.messages,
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

  // A chat on a computer that is not selected can refuse this browser's read. Opening it
  // selects its computer and employee, where the read is authorized. A chat the person just
  // opened goes there by itself; a restored one offers the same action instead.
  const refusedOnOtherComputer = !onSelectedComputer && hydrationError === chatReadScopeKey &&
    hydrationFailure?.scopeKey === chatReadScopeKey &&
    (hydrationFailure.reason === 'http-401' || hydrationFailure.reason === 'http-403');
  const openOnItsComputer = useCallback(() => onExpand(renderedChat), [onExpand, renderedChat]);
  const openedOnItsComputer = useRef<string | null>(null);
  useEffect(() => {
    if (!refusedOnOtherComputer || chat.openReason !== 'explicit' ||
        openedOnItsComputer.current === chatReadScopeKey) return;
    openedOnItsComputer.current = chatReadScopeKey;
    console.info('[WebChatDock] Opening chat on its computer', { deviceId: chat.deviceId, sessionId: chat.sessionId });
    openOnItsComputer();
  }, [refusedOnOtherComputer, chat.openReason, chat.deviceId, chat.sessionId, chatReadScopeKey, openOnItsComputer]);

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

  const desktopPreviewParticipants = minimized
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
  const additionalStreamPreview =
    desktopPreviewParticipants.length > 0 ? (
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
              selectMiniChatDesktop(participant);
            }}
          />
        ))}
      </>
    ) : undefined;

  if (hideAutomaticTask) return null;

  return (
    <article
      ref={attachArticle}
      onFocusCapture={() => setHasFocusWithin(true)}
      onBlurCapture={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setHasFocusWithin(false);
        }
      }}
      onClickCapture={event => {
        const target = event.target as HTMLElement;
        if (minimized || target.closest('button')) return;
        void useWebChatDockStore.getState().viewChatUpdate(chat);
      }}
      tabIndex={-1}
      data-chat-session-id={chat.sessionId}
      data-chat-identity={miniChatIdentityKey(chat)}
      data-chat-runtime-mounted={shouldRenderChatBody && hasRenderableConversation ? 'true' : 'false'}
      style={{ viewTransitionName: chatPresentationTransitionName(miniChatIdentityKey(chat)) }}
      className={`aglit-web-mini-chat aglit-remote-chat-light-theme pointer-events-auto flex shrink-0 flex-col overflow-hidden rounded-[4px] border border-neutral-200 bg-white shadow-[0_12px_40px_rgba(15,23,42,0.18)] ${
        minimized
          ? 'aglit-web-mini-chat-minimized h-11'
          : 'h-[min(480px,calc(66.666667dvh-112px))]'
      } ${minimized && attention && attention !== 'input' ? 'border-neutral-950 shadow-[0_12px_40px_rgba(0,0,0,0.3)]' : ''}`}
      aria-label={renderedChat.title || 'Open chat'}
    >
      <CompactChatHeader
        chat={renderedChat}
        defaultStarred={conversation && (hasWarmHistory || hasAuthoritativeConversation)
          ? conversation.sessionContext?.defaultStarred === true : undefined}
        density="mini"
        loadTaskMetadata={isRuntimeInRange}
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
        inert={minimized}
      >
        {shouldRenderChatBody && hasRenderableConversation && hydrationError === chatReadScopeKey ? (
          <button type="button" className="w-full shrink-0 px-3 py-1 text-xs text-neutral-600"
            title={chatHydrationFailureDescription(hydrationFailure, chatReadScopeKey, !onSelectedComputer)}
            aria-description={chatHydrationFailureDescription(hydrationFailure, chatReadScopeKey, !onSelectedComputer)}
            aria-label={chatHydrationFailureDescription(hydrationFailure, chatReadScopeKey, !onSelectedComputer)
              ? `${chatHydrationFailureDescription(hydrationFailure, chatReadScopeKey, !onSelectedComputer)} ${refusedOnOtherComputer ? 'Open chat on its computer.' : 'Retry loading chat.'}` : undefined}
            onClick={refusedOnOtherComputer ? openOnItsComputer : retryHistory}>
            {refusedOnOtherComputer ? 'This chat is on another computer. Open chat' : "Couldn't refresh this chat. Retry"}
          </button>
        ) : null}
        {shouldRenderChatBody && hasRenderableConversation ? (
          <div key={hydrationScopeKey} data-load-state="ready" data-load-what="dock-chat" className="min-h-0 flex-1">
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
              onReadingHistoryChange={setIsReadingHistory}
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
              streamParticipants={participantInventory.participants}
              onRequestStreamSelect={owner => selectMiniChatDesktop(owner ?? renderedChat)}
            />
          </div>
        ) : null}
        {shouldRenderChatBody && reconnecting ? (
          <div role="status" data-load-what="dock-reconnect"
            className="flex items-center justify-center gap-2 py-1 text-xs text-neutral-500">
            Reconnecting…
            {prolongedScope === chatReadScopeKey || (reconnectAttemptRef.current?.count ?? 0) >= 3 ? (
              <button type="button" className="underline" onClick={retryHistory}>Retry now</button>
            ) : null}
          </div>
        ) : null}
        {shouldRenderChatBody && !hasRenderableConversation && !reconnecting ? (
          <LoadState
            what="dock-chat"
            error={hydrationError === chatReadScopeKey
              ? chatHydrationFailureDescription(hydrationFailure, chatReadScopeKey, !onSelectedComputer) ?? "Couldn't load this chat."
              : undefined}
            monitor={isRuntimeInRange}
            onRetry={refusedOnOtherComputer ? openOnItsComputer : retryHistory}
            retryLabel={refusedOnOtherComputer ? OPEN_ON_ITS_COMPUTER_LABEL : 'Retry loading chat'}
            ids={{ deviceId: chat.deviceId, employeeId: renderedChat.employeeId, sessionId: chat.sessionId }}
            className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-hidden p-5 text-center text-sm text-neutral-600"
          />
        ) : null}
      </div>
    </article>
  );
});

// Scopes whose transcript this tab already presented. A remount (shell
// reconnect, dock re-layout, WebView resume) must not blank a card while the
// same authorized scope revalidates. The key carries the account, auth epoch
// and per-chat revocation generation, so sign-out, account switch and a denied
// read still hide the transcript immediately. In memory only.
const presentedHydrationScopes = new Set<string>();
function rememberPresentedHydrationScope(scopeKey: string): void {
  presentedHydrationScopes.delete(scopeKey);
  presentedHydrationScopes.add(scopeKey);
  while (presentedHydrationScopes.size > 64) {
    presentedHydrationScopes.delete(presentedHydrationScopes.values().next().value!);
  }
}

export function WebChatDock({
  chats,
  layoutChats = chats,
  reservePendingPositions = false,
  restoringSavedChats = true,
  onRetryRestore,
  savedChatStatuses = {},
  excludedChatKey = null,
  onClose,
  onExpand,
}: WebChatDockProps) {
  const updateChat = useWebChatDockStore(state => state.updateChat);
  const accountScopeKey = useWebChatDockStore(state => state.accountScopeKey);
  const chatRevealRequest = useWebChatDockStore(state => state.chatRevealRequest);
  const acknowledgeChatReveal = useWebChatDockStore(state => state.acknowledgeChatReveal);
  // Every visible dock reads at once over the device channel; one read per chat scope.
  const [hydrationReads] = useState(() => new DockHistoryReads());
  const [dockViewport] = useState(() => createChatDockViewport(readDocumentVisibility));
  const appearedChats = useMemo(() => new Set<string>(), [accountScopeKey]);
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
      flushScrollPosition();
    };
  }, [flushScrollPosition]);
  useEffect(() => {
    if (isDocumentVisible) dockViewport.refresh();
  }, [isDocumentVisible, dockViewport]);
  const [floatingChatViewport, setFloatingChatViewport] = useState(
    () => typeof window !== 'undefined' && isFloatingChatViewport(window)
  );
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const wheelStripRef = useRef<HTMLDivElement | null>(null);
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

  useEffect(() => {
    const container = scrollContainerRef.current;
    const strip = wheelStripRef.current;
    if (!container || !strip) return;
    const handleWheel = (event: WheelEvent) => {
      const delta = getToolPillMouseWheelDelta(event, container.clientWidth);
      if (!delta || container.scrollWidth <= container.clientWidth) return;
      const nextLeft = Math.max(0, Math.min(
        container.scrollLeft + delta,
        container.scrollWidth - container.clientWidth
      ));
      if (nextLeft === container.scrollLeft) return;
      event.preventDefault();
      hasUserScrollIntentRef.current = true;
      container.scrollLeft = nextLeft;
    };
    strip.addEventListener('wheel', handleWheel, { passive: false });
    return () => strip.removeEventListener('wheel', handleWheel);
  }, [floatingChatViewport, chats.length, reservePendingPositions, layoutChats.length]);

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
      persistDockScrollLeft(scrollContainer.scrollLeft, accountScopeKey);
      if (chatRevealRequest.highlight && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        const highlightId = 'mini-chat-reveal-highlight';
        requestedTarget.getAnimations?.().find(animation => animation.id === highlightId)?.cancel();
        const existingShadow = window.getComputedStyle(requestedTarget).boxShadow;
        const baseShadow = existingShadow && existingShadow !== 'none' ? `, ${existingShadow}` : '';
        // Two clear pulses: an already-visible card must still show it was focused.
        const ring = (alpha: number) =>
          `0 0 0 3px rgba(59, 130, 246, ${alpha}), 0 0 18px 4px rgba(59, 130, 246, ${alpha * 0.5})${baseShadow}`;
        requestedTarget.animate?.(
          [
            { boxShadow: ring(0), offset: 0 },
            { boxShadow: ring(0.9), offset: 0.2 },
            { boxShadow: ring(0.15), offset: 0.5 },
            { boxShadow: ring(0.9), offset: 0.7 },
            { boxShadow: ring(0), offset: 1 },
          ],
          { id: highlightId, duration: 1100, easing: 'ease-out' }
        );
      }
      acknowledgeChatReveal(chatRevealRequest);
      return;
    }
    if (!hasPresentedChatsRef.current || reservePendingPositions) {
      hasPresentedChatsRef.current = true;
      if (!hasUserScrollIntentRef.current) {
        const savedScrollLeft = readPersistedDockScrollLeft(accountScopeKey);
        // Zero is a saved position too. Pending slots already reserve the full row.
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
    <>
    <div className="aglit-chat-footer-actions fixed bottom-4 left-2 z-[120]">
      <ChatWorkspaceControls tone="dark" />
    </div>
    <section
      ref={scrollContainerRef}
      className={WEB_CHAT_DOCK_SCROLL_CLASS_NAME}
      aria-label="Open chats"
      style={{ overflowAnchor: 'none' }}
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
        motion.lastLeft = left;
        // Do not overwrite a saved position with a clamp during initial restoration.
        if (!reservePendingPositions || hasUserScrollIntentRef.current) motion.pendingLeft = left;
        if (motion.timer !== null) window.clearTimeout(motion.timer);
        motion.timer = window.setTimeout(() => {
          motion.timer = null;
          flushScrollPosition();
        }, DOCK_SCROLL_SETTLE_MS);
      }}
    >
      <div className={WEB_CHAT_DOCK_ROW_CLASS_NAME}>
        {positionedChats
          .filter(chat => miniChatIdentityKey(chat) !== excludedChatKey)
          .map(chat => {
            const savedStatus = savedChatStatuses[miniChatIdentityKey(chat)];
            const loadingSaved = restoringSavedChats && !savedStatus;
            return !visibleKeys.has(miniChatIdentityKey(chat)) ? (
              <div
                key={JSON.stringify([accountScopeKey, miniChatIdentityKey(chat)])}
                data-pending-chat-position="true"
                data-saved-chat-status={savedStatus ?? (loadingSaved ? 'loading' : 'unavailable')}
                aria-label={loadingSaved ? "Loading saved chat" : "Saved chat unavailable"}
                aria-busy={loadingSaved}
                style={{ zoom: 0.9 }}
                className={`pointer-events-auto flex shrink-0 flex-col overflow-hidden rounded-[4px] border border-neutral-200 bg-white text-sm text-neutral-600 shadow-[0_12px_40px_rgba(15,23,42,0.18)] ${
                  chat.minimized ? 'aglit-web-mini-chat-minimized h-11' : 'h-[min(480px,calc(66.666667dvh-112px))]'
                }`}
              >
                <CompactChatHeader
                  chat={{
                    ...chat,
                    // A saved layout does not authorize exposing the original title or reading metadata.
                    sessionId: '',
                    title: 'Chat',
                    participants: [],
                    taskId: null,
                    ticketLabel: null,
                    requestedByEmail: null,
                  }}
                  density="mini"
                  loadTaskMetadata={false}
                  onMinimize={chat.minimized ? undefined : () => handleMinimize(chat)}
                  onRestore={chat.minimized ? () => updateChat(chat, { minimized: false }) : undefined}
                  onClose={() => onClose(chat)}
                />
                {!chat.minimized && (
                  <LoadState
                    what="dock-saved-chat"
                    error={loadingSaved ? undefined : SAVED_CHAT_STATUS_MESSAGES[savedStatus ?? 'unavailable']}
                    onRetry={savedStatus === 'deleted' || savedStatus === 'no-access' ? undefined
                      : savedStatus === 'other-computer' ? () => onExpand(chat) : onRetryRestore}
                    retryLabel={savedStatus === 'other-computer' ? OPEN_ON_ITS_COMPUTER_LABEL : 'Retry opening saved chats'}
                    className="flex flex-1 flex-col items-center justify-center gap-3 p-5 text-center"
                  />
                )}
              </div>
            ) : (
              <ChatReconnectBoundary
                key={JSON.stringify([accountScopeKey, miniChatIdentityKey(chat)])}
                fallback={
                  <article
                    aria-label="Loading chat"
                    aria-busy="true"
                    style={{ zoom: 0.9 }}
                    className={`pointer-events-auto flex shrink-0 flex-col overflow-hidden rounded-[4px] border border-neutral-200 bg-white shadow-[0_12px_40px_rgba(15,23,42,0.18)] ${
                      chat.minimized ? 'aglit-web-mini-chat-minimized h-11' : 'h-[min(480px,calc(66.666667dvh-112px))]'
                    }`}
                  >
                    <CompactChatHeader
                      chat={chat}
                      density="mini"
                      loadTaskMetadata={false}
                      onClose={() => onClose(chat)}
                    />
                    {!chat.minimized && <LoadState what="dock-reconnect" monitor={false}
                      className="flex flex-1 items-center justify-center p-5 text-center text-sm text-neutral-600" />}
                  </article>
                }
              >
                <MiniChat
                  chat={chat}
                  hydrationReads={hydrationReads}
                  viewportRootRef={scrollContainerRef}
                  dockViewport={dockViewport}
                  appearedChats={appearedChats}
                  minimized={chat.minimized === true}
                  onClose={onClose}
                  onExpand={onExpand}
                  onMinimize={handleMinimize}
                  onRestore={handleRestore}
                />
              </ChatReconnectBoundary>
            );
          })}
      </div>
      <div ref={wheelStripRef} className="aglit-web-chat-dock-wheel-strip pointer-events-auto fixed inset-x-0 bottom-0 h-4">
        <HorizontalScrollbar
          target={scrollContainerRef}
          label="Scroll open chats"
          onScrollIntent={() => { hasUserScrollIntentRef.current = true; }}
        />
      </div>
    </section>
    </>
  );
}
