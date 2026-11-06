import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { SessionConversation } from '@aglit-ai/types';

import { useEffect, useRef } from 'react';

import { sseSubscriptionManager } from '../../../hooks/internal/sseSubscriptionManager';
import {
  areConversationsEquivalent,
  useSessionConversationStore,
} from '../../../stores/sessionConversationStore';
import type { ChatAgentSummary } from './types';
import type { SessionHistoryPaginationState } from './useSessionHistory';
import { matchesSessionConversationScope } from './sessionConversationScope';

type SessionHydrationOptions = {
  force?: boolean;
};

export type UseChatDialogOpenHydrationParams = {
  isOpen: boolean;
  forkHydratedRef: MutableRefObject<boolean>;
  setForkedFromSessionId: Dispatch<SetStateAction<string | null>>;
  forkSessionId: string | null;
  previousIsOpenRef: MutableRefObject<boolean>;
  sessionIdRef: MutableRefObject<string | null>;
  sessionId: string | null;
  initialSession: SessionConversation | null;
  storeSessionKey: string | null;
  recentToolHydratedSessionsRef: MutableRefObject<Set<string>>;
  sessionApiConfig?: object | null;
  isConversationHistoryFullyHydrated: (
    conversation: SessionConversation | null | undefined
  ) => boolean;
  logRecentChatDebug: (
    message: string,
    payload?: Record<string, string | number | boolean | null | undefined>
  ) => void;
  hydratedSessionsRef: MutableRefObject<Set<string>>;
  hydrateSession: (sessionId: string, options?: SessionHydrationOptions) => Promise<void>;
  sharedConversationAdoptionSignatureRef: MutableRefObject<Record<string, string>>;
  hydrationRequestSignatureRef: MutableRefObject<Record<string, string>>;
  streamHydrationOpenRef: MutableRefObject<boolean>;
  resolvedAgent: ChatAgentSummary | null;
  employeeId: string;
  deviceId?: string | null;
  hydrateSessionLiveStreams: (
    employeeId: string,
    sessionId: string,
    options?: { force?: boolean }
  ) => Promise<void>;
  normalizeSessionId: (sessionId: string | null | undefined) => string | null;
  initializeSessionFromConversation: (
    conversation: SessionConversation,
    options?: { fromServer?: boolean }
  ) => void;
  setHistoryPaginationBySession: Dispatch<
    SetStateAction<Record<string, SessionHistoryPaginationState>>
  >;
  deriveHistoryPaginationState: (
    conversation: SessionConversation,
    current?: SessionHistoryPaginationState
  ) => SessionHistoryPaginationState;
  defaultHistoryPaginationState: () => SessionHistoryPaginationState;
  setSessionId: Dispatch<SetStateAction<string | null>>;
  currentSession: SessionConversation | null;
  getConversationHistoryHydrationSignature: (conversation: SessionConversation) => string;
};

export const useChatDialogOpenHydration = (params: UseChatDialogOpenHydrationParams) => {
  const {
    isOpen,
    forkHydratedRef,
    setForkedFromSessionId,
    forkSessionId,
    previousIsOpenRef,
    sessionIdRef,
    sessionId,
    initialSession,
    storeSessionKey,
    recentToolHydratedSessionsRef,
    sessionApiConfig,
    isConversationHistoryFullyHydrated,
    logRecentChatDebug,
    hydratedSessionsRef,
    hydrateSession,
    sharedConversationAdoptionSignatureRef,
    hydrationRequestSignatureRef,
    streamHydrationOpenRef,
    resolvedAgent,
    employeeId,
    deviceId,
    hydrateSessionLiveStreams,
    normalizeSessionId,
    initializeSessionFromConversation,
    setHistoryPaginationBySession,
    deriveHistoryPaginationState,
    defaultHistoryPaginationState,
    setSessionId,
    currentSession,
    getConversationHistoryHydrationSignature,
  } = params;
  const adoptedInitialSessionsRef = useRef<Record<string, SessionConversation>>({});

  const hasSessionActivity = (conversation: SessionConversation | null | undefined): boolean => {
    if (!conversation) {
      return false;
    }
    if ((conversation.messages?.length ?? 0) > 0) {
      return true;
    }
    if ((conversation.toolExecutions?.length ?? 0) > 0) {
      return true;
    }
    if (conversation.pausedAction) {
      return true;
    }
    if (
      conversation.liveStreamSnapshots &&
      Object.keys(conversation.liveStreamSnapshots).length > 0
    ) {
      return true;
    }
    const lastDialogContent = conversation.sessionContext?.lastDialogContent;
    return typeof lastDialogContent === 'string' && lastDialogContent.trim().length > 0;
  };

  useEffect(() => {
    if (!isOpen) {
      forkHydratedRef.current = false;
      setForkedFromSessionId(forkSessionId ?? null);
    }
  }, [forkSessionId, isOpen]);

  useEffect(() => {
    const wasOpen = previousIsOpenRef.current;
    previousIsOpenRef.current = isOpen;

    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? initialSession?.id ?? storeSessionKey ?? null;

    if (isOpen && targetSessionId) {
      if (!wasOpen) {
        sseSubscriptionManager.forceRefresh();
        recentToolHydratedSessionsRef.current.delete(targetSessionId);

        const hasInitialSessionActivity =
          initialSession != null &&
          matchesSessionConversationScope(initialSession, deviceId, employeeId) &&
          hasSessionActivity(initialSession);
        const shouldSkipHydration =
          !sessionApiConfig &&
          hasInitialSessionActivity &&
          initialSession?.id === targetSessionId &&
          isConversationHistoryFullyHydrated(initialSession);
        logRecentChatDebug('dialog opened', {
          targetSessionId,
          hasInitialSessionActivity,
          shouldSkipHydration,
          hasInitialSession: Boolean(initialSession),
          initialLoadedMessages: initialSession?.sessionContext?.loadedMessageCount,
          initialTotalMessages: initialSession?.sessionContext?.totalMessages,
          initialHasOlderMessages: initialSession?.sessionContext?.hasOlderMessages,
        });
        if (shouldSkipHydration) {
          hydratedSessionsRef.current.add(targetSessionId);
        } else {
          hydratedSessionsRef.current.delete(targetSessionId);
          logRecentChatDebug('forcing hydrate on open', {
            targetSessionId,
            reason: 'initial session not fully hydrated',
          });
          void hydrateSession(targetSessionId, { force: true });
        }
      } else if (!hydratedSessionsRef.current.has(targetSessionId)) {
        logRecentChatDebug('hydrating while dialog remains open', {
          targetSessionId,
          reason: 'session not marked hydrated',
        });
        void hydrateSession(targetSessionId);
      }
      return;
    }

    if (!isOpen && wasOpen && targetSessionId) {
      hydratedSessionsRef.current.delete(targetSessionId);
      recentToolHydratedSessionsRef.current.delete(targetSessionId);
      delete adoptedInitialSessionsRef.current[targetSessionId];
      delete sharedConversationAdoptionSignatureRef.current[targetSessionId];
      delete hydrationRequestSignatureRef.current[targetSessionId];
    }
  }, [
    employeeId,
    deviceId,
    hydrateSession,
    initialSession?.id,
    initialSession?.messages?.length,
    isOpen,
    sessionId,
    storeSessionKey,
  ]);

  useEffect(() => {
    if (!isOpen) {
      streamHydrationOpenRef.current = false;
      return;
    }

    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? initialSession?.id ?? storeSessionKey ?? null;
    const targetEmployeeId = resolvedAgent?.id ?? employeeId ?? null;

    if (!targetSessionId || !targetEmployeeId) {
      return;
    }

    if (streamHydrationOpenRef.current) {
      return;
    }

    streamHydrationOpenRef.current = true;

    void hydrateSessionLiveStreams(targetEmployeeId, targetSessionId, { force: true });
  }, [
    employeeId,
    hydrateSessionLiveStreams,
    initialSession?.id,
    initialSession?.liveStreamSnapshots,
    isOpen,
    resolvedAgent?.id,
    sessionId,
    storeSessionKey,
  ]);

  useEffect(() => {
    if (
      !isOpen ||
      !initialSession ||
      !matchesSessionConversationScope(initialSession, deviceId, employeeId)
    ) {
      return;
    }
    const normalizedInitialSessionId = normalizeSessionId(initialSession.id);
    if (!normalizedInitialSessionId) {
      return;
    }

    const previouslyAdoptedInitialSession =
      adoptedInitialSessionsRef.current[normalizedInitialSessionId];
    const shouldAdoptInitialSession =
      !previouslyAdoptedInitialSession ||
      !areConversationsEquivalent(previouslyAdoptedInitialSession, initialSession);

    if (shouldAdoptInitialSession) {
      adoptedInitialSessionsRef.current[normalizedInitialSessionId] = initialSession;
      initializeSessionFromConversation(initialSession, { fromServer: true });
      setHistoryPaginationBySession(prev => ({
        ...prev,
        [normalizedInitialSessionId]: deriveHistoryPaginationState(
          initialSession,
          prev[normalizedInitialSessionId] ?? defaultHistoryPaginationState()
        ),
      }));
    }
    setSessionId(currentSessionId =>
      currentSessionId === normalizedInitialSessionId
        ? currentSessionId
        : normalizedInitialSessionId
    );
  }, [
    employeeId,
    deviceId,
    defaultHistoryPaginationState,
    deriveHistoryPaginationState,
    initialSession,
    initializeSessionFromConversation,
    isOpen,
    normalizeSessionId,
    setHistoryPaginationBySession,
    setSessionId,
  ]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const targetSessionId = initialSession?.id || sessionId;
    if (!targetSessionId || !employeeId) {
      return;
    }

    const hasCurrentSessionActivity =
      currentSession?.id === targetSessionId &&
      matchesSessionConversationScope(currentSession, deviceId, employeeId) &&
      hasSessionActivity(currentSession);
    if (hasCurrentSessionActivity && isConversationHistoryFullyHydrated(currentSession)) {
      logRecentChatDebug('using current session without hydrate', {
        targetSessionId,
        source: 'currentSession',
        loadedMessages: currentSession?.sessionContext?.loadedMessageCount,
        totalMessages: currentSession?.sessionContext?.totalMessages,
        hasOlderMessages: currentSession?.sessionContext?.hasOlderMessages,
      });
      hydratedSessionsRef.current.add(targetSessionId);
      return;
    }

    const sharedConversation = useSessionConversationStore
      .getState()
      .getConversation(targetSessionId, deviceId ? { deviceId, employeeId } : undefined);
    if (sharedConversation && hasSessionActivity(sharedConversation)) {
      const activeSharedConversation: SessionConversation = sharedConversation;
      const sharedConversationSignature =
        getConversationHistoryHydrationSignature(activeSharedConversation);
      const previousAdoptedSignature =
        sharedConversationAdoptionSignatureRef.current[targetSessionId] ?? null;
      const shouldAdoptSharedConversation =
        previousAdoptedSignature !== sharedConversationSignature;

      if (shouldAdoptSharedConversation) {
        logRecentChatDebug('adopting shared conversation snapshot', {
          targetSessionId,
          loadedMessages: activeSharedConversation.sessionContext?.loadedMessageCount,
          totalMessages: activeSharedConversation.sessionContext?.totalMessages,
          hasOlderMessages: activeSharedConversation.sessionContext?.hasOlderMessages,
          loadedToolExecutions: activeSharedConversation.sessionContext?.loadedToolExecutionCount,
          totalToolExecutions: activeSharedConversation.sessionContext?.totalToolCalls,
          hasOlderToolExecutions: activeSharedConversation.sessionContext?.hasOlderToolExecutions,
        });
        initializeSessionFromConversation(activeSharedConversation, { fromServer: true });
        setHistoryPaginationBySession(prev => ({
          ...prev,
          [targetSessionId]: deriveHistoryPaginationState(
            activeSharedConversation,
            prev[targetSessionId] ?? defaultHistoryPaginationState()
          ),
        }));
        sharedConversationAdoptionSignatureRef.current[targetSessionId] =
          sharedConversationSignature;
      } else {
        logRecentChatDebug('shared snapshot unchanged; skipping re-adopt', {
          targetSessionId,
          signature: sharedConversationSignature,
        });
      }

      if (isConversationHistoryFullyHydrated(activeSharedConversation)) {
        logRecentChatDebug('shared conversation is already fully hydrated', {
          targetSessionId,
        });
        hydratedSessionsRef.current.add(targetSessionId);
        hydrationRequestSignatureRef.current[targetSessionId] = '';
        return;
      }

      if (hydrationRequestSignatureRef.current[targetSessionId] === sharedConversationSignature) {
        logRecentChatDebug('skipping duplicate hydrate request for shared snapshot', {
          targetSessionId,
          signature: sharedConversationSignature,
        });
        return;
      }
      hydrationRequestSignatureRef.current[targetSessionId] = sharedConversationSignature;
    } else {
      sharedConversationAdoptionSignatureRef.current[targetSessionId] = '';
      hydrationRequestSignatureRef.current[targetSessionId] = '';
    }

    if (hydratedSessionsRef.current.has(targetSessionId)) {
      logRecentChatDebug('skipping hydrate; empty session already fetched', {
        targetSessionId,
      });
      return;
    }

    logRecentChatDebug('requesting hydrate from backend', {
      targetSessionId,
      hasCurrentSessionActivity,
      hasSharedConversation: Boolean(sharedConversation),
    });
    void hydrateSession(targetSessionId);
  }, [
    employeeId,
    deviceId,
    currentSession?.messages?.length,
    currentSession?.toolExecutions?.length,
    deriveHistoryPaginationState,
    hydrateSession,
    initialSession?.id,
    initializeSessionFromConversation,
    isOpen,
    sessionId,
  ]);
};
