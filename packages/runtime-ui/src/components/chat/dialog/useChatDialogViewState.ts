import { buildAppChatUrl, navigateWithinApp } from '../../../utils/appNavigation';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';

import type {
  SessionConversation,
  SessionPausedAction,
  SessionTodoItem,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import { isHiddenEmployeeId, isHiddenSessionId } from '@aglit-ai/types';
import { useProviderSettingsStore } from '../../../stores/providerSettingsStore';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import {
  sseSubscriptionManager,
  type SSEConnectionState,
} from '../../../hooks/internal/sseSubscriptionManager';
import {
  detectMobileEmbed,
  persistMobileComposerDraftToNative,
  requestMobileComposerDraftFromNative,
} from '../../../utils/mobileEmbed';
import { chatDraftStorageKey, decodeSessionDraft, encodeSessionDraft, writeSessionDraft } from './sessionDraftStorage';

type UseChatDialogViewStateParams = {
  autoLaunch: boolean;
  initialMessage?: string | null;
  sessionId?: string | null;
  initialSession?: SessionConversation | null;
  forkSessionId?: string | null;
  sessionContext?: string | null;
  employeeId: string;
  deviceId?: string | null;
  autoApproveToolsOverride?: boolean;
  areEquivalentTextChatFillerPhrases: (
    current: string | null | undefined,
    marker: string | null | undefined
  ) => boolean;
};

const approvalNotificationCacheGlobalKey = '__aglit_tool_approval_notification_cache__';

// The dock unmounts offscreen dialogs. Keep confirmed resolutions outside the
// dialog so stale opening snapshots cannot restore their approval controls.
const resolvedApprovalKeys = new Set<string>();
const resolvedApprovalKey = (
  deviceId: string | null | undefined,
  employeeId: string,
  sessionId: string | null,
  approvalId: string
) => JSON.stringify([deviceId ?? null, employeeId, sessionId, approvalId]);

const normalizeDraftSessionId = (value?: string | null): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

const getChatDraftStorage = (mobileEmbedded = detectMobileEmbed()): Storage | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  return mobileEmbedded ? window.localStorage : window.sessionStorage;
};

const readSessionDraft = (storageKey: string | null, mobileEmbedded = detectMobileEmbed()): string | null => {
  if (!storageKey) {
    return null;
  }
  try {
    const storage = getChatDraftStorage(mobileEmbedded);
    const stored = storage?.getItem(storageKey) ?? null;
    const draft = decodeSessionDraft(stored);
    if (stored !== null && draft === null) storage?.removeItem(storageKey);
    return draft;
  } catch {
    return null;
  }
};

const persistSessionDraft = (
  storageKey: string | null,
  message: string,
  mobileEmbedded: boolean
): void => {
  if (!storageKey) {
    return;
  }
  const stored = encodeSessionDraft(message);
  try {
    writeSessionDraft(getChatDraftStorage(mobileEmbedded), storageKey, stored);
  } catch {
    // Draft persistence is best effort when browser storage is unavailable.
  }
  persistMobileComposerDraftToNative(storageKey, stored);
};

/**
 * Prefill the composer of a chat before it opens. The fullscreen chat binds its device scope
 * only after the conversation hydrates, so seed both the unscoped and device-scoped drafts.
 */
export const seedChatComposerDraft = (
  sessionId: string,
  employeeId: string,
  deviceId: string | null | undefined,
  message: string
): void => {
  const mobileEmbedded = detectMobileEmbed();
  for (const scope of new Set([null, deviceId ?? null])) {
    persistSessionDraft(chatDraftStorageKey(sessionId, employeeId, scope), message, mobileEmbedded);
  }
};

type GlobalWithApprovalNotificationCache = typeof globalThis & {
  [approvalNotificationCacheGlobalKey]?: Set<string>;
};

const getApprovalNotificationCache = (): Set<string> => {
  const globalValue = globalThis as GlobalWithApprovalNotificationCache;
  if (!globalValue[approvalNotificationCacheGlobalKey]) {
    globalValue[approvalNotificationCacheGlobalKey] = new Set<string>();
  }
  return globalValue[approvalNotificationCacheGlobalKey];
};

const resolveNotificationAgentLabel = (
  initialSession: SessionConversation | null | undefined,
  employeeId: string
): string => {
  const sessionAgentName = initialSession?.agentName?.trim();
  if (sessionAgentName) {
    return sessionAgentName;
  }
  return employeeId;
};

export const useChatDialogViewState = ({
  autoLaunch,
  initialMessage,
  sessionId: explicitSessionId,
  initialSession,
  forkSessionId,
  sessionContext,
  employeeId,
  deviceId,
  autoApproveToolsOverride,
  areEquivalentTextChatFillerPhrases,
}: UseChatDialogViewStateParams) => {
  const [message, setMessageState] = useState(() => autoLaunch ? '' : (initialMessage ?? ''));
  const messageRef = useRef(message);
  const [loading, setLoading] = useState(false);
  const biometricToolApprovalEnabled = useProviderSettingsStore(
    state => state.biometricToolApprovalEnabled
  );
  const normalizeSessionId = useCallback((value?: string | null): string | null => {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    const normalized = trimmed.toLowerCase();
    if (!trimmed || normalized === 'hidden' || normalized === 'wake-word-summon-listener') {
      return null;
    }
    return trimmed;
  }, []);

  const [sessionId, setSessionId] = useState<string | null>(() => {
    return (
      normalizeSessionId(explicitSessionId) ??
      normalizeSessionId(initialSession?.id) ??
      normalizeSessionId(forkSessionId) ??
      null
    );
  });
  const sessionIdRef = useRef<string | null>(sessionId);
  const draftSessionId = normalizeSessionId(explicitSessionId) ??
    (sessionId === normalizeDraftSessionId(forkSessionId) ? normalizeSessionId(initialSession?.id) : sessionId);
  const draftStorageKey = draftSessionId ? chatDraftStorageKey(draftSessionId, employeeId, deviceId) : null;
  const activeDraftKeyRef = useRef(draftStorageKey);
  activeDraftKeyRef.current = draftStorageKey;
  const draftStorageKeyRef = useRef<string | null>(null);
  const draftRevisionRef = useRef(0);
  const [mobileEmbedRevision, setMobileEmbedRevision] = useState(0);
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleMobileBridgeReady = () => {
      setMobileEmbedRevision(previous => previous + 1);
    };
    window.addEventListener('aglitMobileBridgeReady', handleMobileBridgeReady);
    window.addEventListener('aglitMobileBridgeRuntimeUpdated', handleMobileBridgeReady);
    return () => {
      window.removeEventListener('aglitMobileBridgeReady', handleMobileBridgeReady);
      window.removeEventListener('aglitMobileBridgeRuntimeUpdated', handleMobileBridgeReady);
    };
  }, []);
  const mobileEmbedded = detectMobileEmbed();
  const setMessage = useCallback<Dispatch<SetStateAction<string>>>(nextValue => {
    const nextMessage = typeof nextValue === 'function' ? nextValue(messageRef.current) : nextValue;
    // Persist before scheduling React state. A tab switch or stream teardown can unmount this
    // dialog in the same event turn, before an effect for the new state gets a chance to run.
    draftRevisionRef.current += 1;
    messageRef.current = nextMessage;
    persistSessionDraft(activeDraftKeyRef.current, nextMessage, detectMobileEmbed());
    setMessageState(nextMessage);
  }, []);
  useEffect(() => {
    if (!draftStorageKey) {
      draftStorageKeyRef.current = null;
      return;
    }
    const storageKey = draftStorageKey;
    try {
      if (draftStorageKeyRef.current !== storageKey) {
        const previousStorageKey = draftStorageKeyRef.current;
        draftStorageKeyRef.current = storageKey;
        const storedDraft = readSessionDraft(storageKey, mobileEmbedded);
        if (storedDraft !== null) {
          messageRef.current = storedDraft;
          setMessageState(storedDraft);
          return;
        }
        if (previousStorageKey !== null) {
          // The previous session's draft was already persisted synchronously by setMessage. Do
          // not carry it into a newly selected session while its own draft is being restored.
          messageRef.current = '';
          setMessageState('');
        }
        if (mobileEmbedded) {
          const revision = draftRevisionRef.current;
          let active = true;
          void requestMobileComposerDraftFromNative(storageKey).then(storedDraft => {
            const restoredDraft = decodeSessionDraft(storedDraft);
            // Native storage can answer after typing or a successful send cleared the draft.
            if (active && draftStorageKeyRef.current === storageKey &&
                draftRevisionRef.current === revision && restoredDraft !== null) {
              messageRef.current = restoredDraft;
              setMessageState(restoredDraft);
            }
          });
          return () => { active = false; };
        }
        if (previousStorageKey !== null) {
          return;
        }
      }
    } catch {
      // Draft persistence is best effort when browser storage is unavailable.
    }
  }, [draftStorageKey, mobileEmbedded, mobileEmbedRevision]);
  const [currentSession, setCurrentSession] = useState<SessionConversation | null>(null);
  const [providerQuotaDialog, setProviderQuotaDialog] = useState<any>(null);
  const [providerQuotaDialogOpen, setProviderQuotaDialogOpen] = useState(false);
  const lastQuotaDialogSignatureRef = useRef<Record<string, string>>({});
  const lastProviderErrorSignatureRef = useRef<Record<string, string>>({});
  const dismissProviderQuotaDialog = useCallback(() => {
    setProviderQuotaDialogOpen(false);
    setProviderQuotaDialog(null);
  }, []);

  const openProviderQuotaDialog = useCallback(() => {
    if (providerQuotaDialog) {
      setProviderQuotaDialogOpen(true);
    }
  }, [providerQuotaDialog]);

  const normalizedSessionContext = useCallback(() => {
    if (typeof sessionContext !== 'string') {
      return null;
    }
    const trimmed = sessionContext.trim();
    return trimmed.length > 0 ? trimmed : null;
  }, [sessionContext])();

  const [forkedFromSessionId, setForkedFromSessionId] = useState<string | null>(
    forkSessionId ?? null
  );
  const [streamingOutput, setStreamingOutput] = useState('');
  const [slowTextFillerText, setSlowTextFillerText] = useState('');
  const streamingBufferRef = useRef('');
  const streamingOutputRef = useRef('');
  const streamingThrottleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syntheticFillerTextRef = useRef<string | null>(null);
  const [slowTextFillerPending, setSlowTextFillerPending] = useState(false);
  const isSyntheticFillerOutput = useCallback(
    (value: string | null | undefined): boolean => {
      if (typeof value !== 'string') {
        return false;
      }
      const marker = syntheticFillerTextRef.current;
      if (!marker) {
        return false;
      }
      return areEquivalentTextChatFillerPhrases(value, marker);
    },
    [areEquivalentTextChatFillerPhrases]
  );

  const fillerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fillerIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const fillerRotationIndexRef = useRef(0);
  const FILLER_INITIAL_DELAY_MS = 1200;
  const FILLER_ROTATION_INTERVAL_MS = 5000;

  const clearSlowTextFillers = useCallback((options: { clearText?: boolean } = {}) => {
    const { clearText = true } = options;
    if (fillerTimerRef.current) {
      clearTimeout(fillerTimerRef.current);
      fillerTimerRef.current = null;
    }
    if (fillerIntervalRef.current) {
      clearInterval(fillerIntervalRef.current);
      fillerIntervalRef.current = null;
    }
    if (clearText) {
      setSlowTextFillerPending(false);
      setSlowTextFillerText('');
      syntheticFillerTextRef.current = null;
      fillerRotationIndexRef.current = 0;
    }
  }, []);

  const [streamHealthTick, setStreamHealthTick] = useState(0);
  const [activeSessionsConnectionState, setActiveSessionsConnectionState] =
    useState<SSEConnectionState>(() => sseSubscriptionManager.getConnectionState());
  const isConnectionDegraded =
    activeSessionsConnectionState === 'reconnecting' ||
    activeSessionsConnectionState === 'disconnected';

  useEffect(() => {
    streamingOutputRef.current = streamingOutput;
  }, [streamingOutput]);

  useEffect(
    () => sseSubscriptionManager.subscribeToConnectionState(setActiveSessionsConnectionState),
    []
  );

  const [pendingToolApproval, setPendingToolApproval] = useState<SessionPausedAction | null>(null);
  const [resolvedApprovalVersion, setResolvedApprovalVersion] = useState(0);
  const rememberResolvedApproval = useCallback((id: string) => {
    if (!id) {
      return;
    }
    const key = resolvedApprovalKey(deviceId, employeeId, sessionIdRef.current, id);
    if (resolvedApprovalKeys.has(key)) {
      return;
    }
    resolvedApprovalKeys.add(key);
    if (resolvedApprovalKeys.size > 500) {
      const oldest = resolvedApprovalKeys.values().next().value;
      if (oldest) resolvedApprovalKeys.delete(oldest);
    }
    setResolvedApprovalVersion(version => version + 1);
  }, [deviceId, employeeId]);
  const wasResolvedApproval = useCallback(
    (id: string) =>
      resolvedApprovalKeys.has(
        resolvedApprovalKey(deviceId, employeeId, sessionIdRef.current, id)
      ),
    [deviceId, employeeId]
  );

  const [locallyAborted, setLocallyAborted] = useState(false);
  const [awaitingUserMessage, setAwaitingUserMessage] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [approvingToolId, setApprovingToolId] = useState<string | null>(null);
  const [rejectingToolId, setRejectingToolId] = useState<string | null>(null);
  const [queuedMessages, setQueuedMessages] = useState<SessionTodoItem[]>([]);
  const [queuedPendingCount, setQueuedPendingCount] = useState<number>(0);
  const [queueSubmitting, setQueueSubmitting] = useState(false);
  const sessionEndedRef = useRef(false);
  const endedSessionIdRef = useRef<string | null>(null);

  const initialMessageRef = useRef(initialMessage || '');
  const autoLaunchTriggeredRef = useRef(false);
  const previousIsOpenRef = useRef(false);
  const sessionResetOpenRef = useRef(false);
  const hydratedSessionsRef = useRef<Set<string>>(new Set());
  const [historyPaginationBySession, setHistoryPaginationBySession] = useState<Record<string, any>>(
    {}
  );
  const activeStreamIdRef = useRef<string | null>(null);
  const activeStreamControllerRef = useRef<AbortController | null>(null);
  const sessionStreamRecoveryAttemptAtRef = useRef<Record<string, number>>({});
  const retryBackoffSessionsRef = useRef<Set<string>>(new Set());
  const approvalTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const lastToolApprovalAuthAtRef = useRef<number | null>(null);
  const isSendingRef = useRef(false);
  const forkHydratedRef = useRef(false);

  useEffect(() => {
    initialMessageRef.current = initialMessage || '';
    if (!autoLaunch) {
      autoLaunchTriggeredRef.current = false;
    }
  }, [autoLaunch, initialMessage]);

  const [hydratingSession, setHydratingSession] = useState(false);
  const [stopLatchActive, setStopLatchActive] = useState(false);
  const stopLatchTimerRef = useRef<number | null>(null);
  const stopLatchExpiresAtRef = useRef<number | null>(null);
  const liveStreamHydrationStateRef = useRef<Record<string, any>>({});

  const clearStopLatch = useCallback(() => {
    setStopLatchActive(false);
    stopLatchExpiresAtRef.current = null;
    if (stopLatchTimerRef.current) {
      clearTimeout(stopLatchTimerRef.current);
      stopLatchTimerRef.current = null;
    }
  }, []);

  const activateStopLatch = useCallback((durationMs = 12000) => {
    stopLatchExpiresAtRef.current = Date.now() + durationMs;
    setStopLatchActive(true);
    if (stopLatchTimerRef.current) {
      clearTimeout(stopLatchTimerRef.current);
    }
    stopLatchTimerRef.current = window.setTimeout(() => {
      setStopLatchActive(false);
      stopLatchExpiresAtRef.current = null;
      stopLatchTimerRef.current = null;
    }, durationMs);
  }, []);

  useEffect(() => () => clearStopLatch(), [clearStopLatch]);

  const updateToolExecutionRecord = useCallback(
    (
      targetSessionId: string,
      executionId: string,
      updater: (previous?: ToolExecutionRecord) => ToolExecutionRecord | null
    ) => {
      if (!executionId) {
        return;
      }

      setCurrentSession(prev => {
        if (!prev || prev.id !== targetSessionId) {
          return prev;
        }

        const existingExecutions = prev.toolExecutions ?? [];
        const index = existingExecutions.findIndex(exec => exec.id === executionId);
        const previousRecord = index >= 0 ? existingExecutions[index] : undefined;
        const nextRecord = updater(previousRecord);

        if (!nextRecord) {
          if (index === -1) {
            return prev;
          }
          const reducedExecutions = [...existingExecutions];
          reducedExecutions.splice(index, 1);
          return {
            ...prev,
            toolExecutions: reducedExecutions,
          };
        }

        const nextExecutions = [...existingExecutions];
        if (index >= 0) {
          nextExecutions[index] = nextRecord;
        } else {
          nextExecutions.push(nextRecord);
        }

        return {
          ...prev,
          toolExecutions: nextExecutions,
        };
      });

      const storeState = useSessionConversationStore.getState();
      const storeConvo = storeState.conversations[targetSessionId];
      if (storeConvo) {
        const existingExecutions = storeConvo.toolExecutions ?? [];
        const index = existingExecutions.findIndex(exec => exec.id === executionId);
        const previousRecord = index >= 0 ? existingExecutions[index] : undefined;
        const nextRecord = updater(previousRecord);

        if (nextRecord) {
          const nextExecutions = [...existingExecutions];
          if (index >= 0) {
            nextExecutions[index] = nextRecord;
          } else {
            nextExecutions.push(nextRecord);
          }
          storeState.updateConversation(targetSessionId, {
            ...storeConvo,
            toolExecutions: nextExecutions,
          });
        } else if (index >= 0) {
          const reducedExecutions = [...existingExecutions];
          reducedExecutions.splice(index, 1);
          storeState.updateConversation(targetSessionId, {
            ...storeConvo,
            toolExecutions: reducedExecutions,
          });
        }
      }
    },
    []
  );

  const showToolApprovalNotification = useCallback(
    (approvalId: string, trackedSessionId: string) => {
      if (isHiddenSessionId(trackedSessionId) || isHiddenEmployeeId(employeeId)) {
        return;
      }
      const cache = getApprovalNotificationCache();
      const notificationKey = `${trackedSessionId}:${approvalId}`;
      if (cache.has(notificationKey)) {
        return;
      }
      cache.add(notificationKey);

      const agentLabel = resolveNotificationAgentLabel(initialSession, employeeId);
      const notificationTitle = `${agentLabel} needs approval`;
      const notificationBody = 'A tool is asking for your approval';

      if (window.electronAPI?.showNotification) {
        window.electronAPI
          .showNotification({
            title: notificationTitle,
            body: notificationBody,
            silent: false,
          })
          .catch(error => {
            console.error('📢 [ToolApproval] Notification error:', error);
          });
        return;
      }

      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        const chatUrl = buildAppChatUrl(employeeId, trackedSessionId);
        const notification = new Notification(notificationTitle, {
          body: notificationBody,
          icon: '/logo.png',
          tag: `tool-approval-${approvalId}`,
        });
        notification.onclick = () => {
          window.focus();
          if (!navigateWithinApp(chatUrl)) window.location.assign(chatUrl);
          notification.close();
        };
      }
    },
    [employeeId, initialSession]
  );
  const handleApproveToolRef = useRef<any>(undefined);
  const handleStreamRef = useRef<any>(null);

  useEffect(() => {
    const targetSessionId = normalizeSessionId(explicitSessionId);
    if (!targetSessionId) {
      return;
    }
    if (sessionIdRef.current !== targetSessionId) {
      sessionIdRef.current = targetSessionId;
    }
    if (sessionId !== targetSessionId) {
      setSessionId(targetSessionId);
    }
  }, [explicitSessionId, normalizeSessionId, sessionId]);

  useEffect(() => {
    const targetInitialId = normalizeSessionId(initialSession?.id);
    if (!targetInitialId) {
      return;
    }
    if (!sessionIdRef.current) {
      sessionIdRef.current = targetInitialId;
    }
    if (!sessionId) {
      setSessionId(targetInitialId);
    }
  }, [initialSession?.id, normalizeSessionId, sessionId]);

  useEffect(() => {
    const normalizedCurrentSessionId = normalizeSessionId(sessionId);
    if (!normalizedCurrentSessionId) {
      return;
    }
    if (endedSessionIdRef.current && endedSessionIdRef.current !== normalizedCurrentSessionId) {
      sessionEndedRef.current = false;
      endedSessionIdRef.current = null;
    }
  }, [normalizeSessionId, sessionId]);

  useEffect(() => {
    const normalizedCurrentSessionId = normalizeSessionId(sessionId);
    if (!normalizedCurrentSessionId || !currentSession?.id) {
      return;
    }
    if (normalizeSessionId(currentSession.id) === normalizedCurrentSessionId) {
      return;
    }
    setCurrentSession(null);
    setStreamingOutput('');
    syntheticFillerTextRef.current = null;
    streamingBufferRef.current = '';
  }, [currentSession?.id, normalizeSessionId, sessionId]);

  useEffect(() => {
    if (!pendingToolApproval) {
      return;
    }
    if (pendingToolApproval.type === 'manual' || pendingToolApproval.type === 'permission') {
      return;
    }
    const isAgentModeEnabled = autoApproveToolsOverride === true;
    if (!isAgentModeEnabled) {
      return;
    }
    if (approvingToolId === pendingToolApproval.id) {
      return;
    }
    if (handleApproveToolRef.current) {
      void handleApproveToolRef.current(pendingToolApproval.id, {
        silent: true,
        skipBiometric: !biometricToolApprovalEnabled,
        pendingApproval: pendingToolApproval,
      });
    }
  }, [
    pendingToolApproval?.id,
    pendingToolApproval?.type,
    autoApproveToolsOverride,
    approvingToolId,
    biometricToolApprovalEnabled,
  ]);

  return {
    message,
    setMessage,
    loading,
    setLoading,
    biometricToolApprovalEnabled,
    normalizeSessionId,
    sessionId,
    setSessionId,
    sessionIdRef,
    currentSession,
    setCurrentSession,
    providerQuotaDialog,
    setProviderQuotaDialog,
    providerQuotaDialogOpen,
    setProviderQuotaDialogOpen,
    lastQuotaDialogSignatureRef,
    lastProviderErrorSignatureRef,
    dismissProviderQuotaDialog,
    openProviderQuotaDialog,
    normalizedSessionContext,
    forkedFromSessionId,
    setForkedFromSessionId,
    streamingOutput,
    setStreamingOutput,
    slowTextFillerText,
    setSlowTextFillerText,
    streamingBufferRef,
    streamingOutputRef,
    streamingThrottleRef,
    syntheticFillerTextRef,
    slowTextFillerPending,
    setSlowTextFillerPending,
    isSyntheticFillerOutput,
    clearSlowTextFillers,
    fillerTimerRef,
    fillerIntervalRef,
    fillerRotationIndexRef,
    FILLER_INITIAL_DELAY_MS,
    FILLER_ROTATION_INTERVAL_MS,
    streamHealthTick,
    setStreamHealthTick,
    activeSessionsConnectionState,
    isConnectionDegraded,
    pendingToolApproval,
    setPendingToolApproval,
    resolvedApprovalVersion,
    rememberResolvedApproval,
    wasResolvedApproval,
    locallyAborted,
    setLocallyAborted,
    awaitingUserMessage,
    setAwaitingUserMessage,
    errorBanner,
    setErrorBanner,
    approvingToolId,
    setApprovingToolId,
    rejectingToolId,
    setRejectingToolId,
    queuedMessages,
    setQueuedMessages,
    queuedPendingCount,
    setQueuedPendingCount,
    queueSubmitting,
    setQueueSubmitting,
    sessionEndedRef,
    endedSessionIdRef,
    initialMessageRef,
    autoLaunchTriggeredRef,
    previousIsOpenRef,
    sessionResetOpenRef,
    hydratedSessionsRef,
    historyPaginationBySession,
    setHistoryPaginationBySession,
    activeStreamIdRef,
    activeStreamControllerRef,
    sessionStreamRecoveryAttemptAtRef,
    retryBackoffSessionsRef,
    approvalTimeoutRef,
    lastToolApprovalAuthAtRef,
    isSendingRef,
    forkHydratedRef,
    hydratingSession,
    setHydratingSession,
    stopLatchActive,
    setStopLatchActive,
    clearStopLatch,
    activateStopLatch,
    stopLatchTimerRef,
    stopLatchExpiresAtRef,
    liveStreamHydrationStateRef,
    updateToolExecutionRecord,
    showToolApprovalNotification,
    handleApproveToolRef,
    handleStreamRef,
  };
};
