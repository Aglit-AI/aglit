import { useCallback } from 'react';

import type { SessionConversation, SessionMessage } from '@aglit-ai/types';
import { useAgentStore } from '../../../stores/agentStore';
import { isDesktopStream, useLiveStreamStore } from '../../../stores/liveStreamStore';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { ENABLE_SESSION_DEBUG_LOGS, sessionDebugLog } from '../../../utils/debugFlags';
import {
  normalizeConversationToolExecutions,
  sanitizeBugReportPayload,
} from './chatDialogStateHelpers';
import { isRepeatedTerminalEvent } from './sessionTerminationEventGuards';

type UseSessionTerminationEventsParams = any;

export const useSessionTerminationEvents = (params: UseSessionTerminationEventsParams) => {
  const {
    agentId,
    currentSession,
    resolvedAgent,
    setCurrentSession,
    useSessionConversationStoreState,
    awaitingUserMessageRef,
    updateLocalSessionContext,
    updateAwaitingUserMessageState,
    markSessionActive,
    setSlowTextFillerPending,
    setSlowTextFillerText,
    setStreamingOutput,
    streamingOutputRef,
    syntheticFillerTextRef,
    setLoading,
    hiddenUntilUserMessageRef,
    pendingToolApproval,
    storeActiveSession,
    refreshQueuedMessages,
    handleStreamRef,
    sessionEndedRef,
    retryBackoffSessionsRef,
    endedSessionIdRef,
    setPendingToolApproval,
    setApprovingToolId,
    setRejectingToolId,
    markSessionEnded,
    hydrateSession,
    hydrateSessionLiveStreams,
    windowed,
    isSyntheticFillerOutput,
  } = params as any;

  const handleSessionTerminalEvent = useCallback(
    (event: any, trackedSessionId: string): boolean => {
      if (event.type === 'session_finalized') {
        const finalMessage = (event as any)?.finalMessage;
        const followUpSuggestions = (event as any)?.followUpSuggestions as string[] | undefined;
        const bugReports = sanitizeBugReportPayload((event as any)?.bugs);
        const hasFinalMessage =
          typeof finalMessage === 'string' &&
          finalMessage.trim().length > 0 &&
          true;
        if (ENABLE_SESSION_DEBUG_LOGS) {
          sessionDebugLog(() => [
            '✅ [ChatDialogController] session_finalized:',
            {
              sessionId: trackedSessionId,
              hasFinalMessage,
              followUpCount: Array.isArray(followUpSuggestions) ? followUpSuggestions.length : 0,
            },
          ]);
        }

        // Finalization changes lifecycle and reply metadata. The persisted message is
        // delivered by message_added/history; creating a row here invents a second ID.
        const normalizedSuggestions = Array.isArray(followUpSuggestions)
          ? followUpSuggestions.filter(
              (s): s is string => typeof s === 'string' && s.trim().length > 0
            )
          : [];
        const shouldUpdateSessionMeta =
          hasFinalMessage || normalizedSuggestions.length > 0 || bugReports !== undefined;
        if (shouldUpdateSessionMeta) {
          setCurrentSession((prev: any) => {
            if (!prev) return prev;
            const nextSession: SessionConversation = {
              ...prev,
              lastActivity: new Date(),
            };
            if (hasFinalMessage) {
              nextSession.followUpSuggestions =
                normalizedSuggestions.length > 0 ? normalizedSuggestions : undefined;
            } else if (normalizedSuggestions.length > 0) {
              nextSession.followUpSuggestions = normalizedSuggestions;
            }
            if (bugReports !== undefined) {
              nextSession.bugs = bugReports;
            }
            return nextSession;
          });
        }
        awaitingUserMessageRef.current[trackedSessionId] = false;
        updateLocalSessionContext(trackedSessionId, {
          awaitingUserMessage: false,
          hiddenUntilUserMessage: false,
          prewarmGreeting: null,
          prewarmExamplePhrases: [],
        });
        updateAwaitingUserMessageState(trackedSessionId);
        markSessionActive(trackedSessionId, {
          lastActivity: Date.now(),
          isStreaming: false,
          hasPendingApproval: false,
          pausedAction: null,
        });
        markSessionEnded(trackedSessionId);
        setSlowTextFillerPending(false);
        setSlowTextFillerText('');
        setStreamingOutput('');
        streamingOutputRef.current = '';
        syntheticFillerTextRef.current = null;

        setCurrentSession((prev: any) => {
          if (!prev) {
            return prev;
          }
          const normalizedTools = normalizeConversationToolExecutions({
            toolExecutions: prev.toolExecutions ?? [],
            messages: prev.messages ?? [],
            awaitingUserMessage: true,
            forceComplete: true,
          });
          const toolsChanged =
            normalizedTools.length !== (prev.toolExecutions ?? []).length ||
            normalizedTools.some(
              (tool: any, index: any) => tool !== (prev.toolExecutions ?? [])[index]
            );
          if (!toolsChanged) {
            return prev;
          }
          return {
            ...prev,
            toolExecutions: normalizedTools,
            lastActivity: new Date(),
          };
        });

        const store = useSessionConversationStoreState ?? useSessionConversationStore.getState();
        const storeConversation = store.conversations[trackedSessionId];
        if (storeConversation) {
          const normalizedStoreTools = normalizeConversationToolExecutions({
            toolExecutions: storeConversation.toolExecutions ?? [],
            messages: storeConversation.messages ?? [],
            awaitingUserMessage: true,
            forceComplete: true,
          });
          const storeToolsChanged =
            normalizedStoreTools.length !== (storeConversation.toolExecutions ?? []).length ||
            normalizedStoreTools.some(
              (tool: any, index: any) => tool !== (storeConversation.toolExecutions ?? [])[index]
            );
          if (storeToolsChanged) {
            store.updateConversation(trackedSessionId, {
              ...storeConversation,
              toolExecutions: normalizedStoreTools,
              lastActivity: new Date(),
            });
          }
        }
        setLoading(false);
        // Native finalization can precede message_added delivery. Reconcile the
        // canonical row rather than leaving a filler or inventing a second ID.
        if (hasFinalMessage && !currentSession?.messages?.some((message: SessionMessage) =>
          message.role === 'assistant' && typeof message.content === 'string' &&
          message.content.trim() === finalMessage.trim()
        )) {
          void hydrateSession(trackedSessionId, { force: true, terminal: true });
        }
        return true;
      }

      if (event.type === 'agent_learning_updated') {
        const updatedAgentId =
          typeof (event as any)?.agentId === 'string'
            ? (event as any).agentId
            : resolvedAgent?.id || agentId || null;
        if (updatedAgentId) {
          void useAgentStore.getState().refreshAgents();
        }
        return true;
      }

      if (event.type === 'session_stop' || event.type === 'stopped') {
        if (retryBackoffSessionsRef.current.has(trackedSessionId)) {
          if (ENABLE_SESSION_DEBUG_LOGS) {
            sessionDebugLog(() => [
              '🔁 [ChatDialogController] Ignoring session_stop during retry backoff',
              { sessionId: trackedSessionId },
            ]);
          }
          sessionEndedRef.current = false;
          markSessionActive(trackedSessionId, {
            isStreaming: false,
            lastActivity: Date.now(),
          });
          setLoading(true);
          return true;
        }

        // Viewer/signaling failures can deliver both terminal spellings, and reconnects can replay
        // either event. The first event already ends streams and forces conversation hydration.
        // Repeating those side effects feeds the hydrated value back through updateConversation
        // and can synchronously recurse until the web renderer overflows its stack.
        if (
          isRepeatedTerminalEvent({
            sessionEnded: sessionEndedRef.current,
            endedSessionId: endedSessionIdRef.current,
            trackedSessionId,
          })
        ) {
          if (ENABLE_SESSION_DEBUG_LOGS) {
            sessionDebugLog(() => [
              '🛑 [ChatDialogController] Ignoring repeated terminal event',
              { sessionId: trackedSessionId, eventType: event.type },
            ]);
          }
          return true;
        }

        const awaitingUserMessage =
          awaitingUserMessageRef.current[trackedSessionId] === true ||
          hiddenUntilUserMessageRef.current[trackedSessionId] === true;
        const hasUserMessage = Boolean(
          currentSession?.messages?.some(
            (message: any) => message.role === 'user' && message.hidden !== true
          )
        );
        if (awaitingUserMessage && !hasUserMessage) {
          if (ENABLE_SESSION_DEBUG_LOGS) {
            sessionDebugLog(
              '🛑 [ChatDialogController] Ignoring session_stop for hidden prewarm session'
            );
          }
          setLoading(false);
          return true;
        }

        const hasUnresolvedTodos =
          (event as { hasUnresolvedTodos?: boolean })?.hasUnresolvedTodos === true;
        const autoContinue = (event as any)?.autoContinue === true;

        if (autoContinue) {
          const continueMessage =
            '[System: Session ended unexpectedly. Please continue from where you left off and complete the task. Remember to call p1_system with action respond_to_user when finished.]';
          const continuationStatus = hasUnresolvedTodos
            ? 'Still working through the remaining todos. I will keep going and update you when there is a result.'
            : 'The session ended unexpectedly. I am continuing from where it left off.';
          sessionEndedRef.current = false;
          awaitingUserMessageRef.current[trackedSessionId] = false;
          markSessionActive(trackedSessionId, {
            isStreaming: true,
            lastActivity: Date.now(),
          });
          setLoading(true);
          setStreamingOutput('');
          streamingOutputRef.current = '';
          syntheticFillerTextRef.current = continuationStatus;
          setSlowTextFillerPending(true);
          setSlowTextFillerText(continuationStatus);
          setTimeout(() => {
            const continueHandler = handleStreamRef.current;
            if (continueHandler) {
              void continueHandler({
                message: continueMessage,
                suppressUserMessageLog: true,
                recordUserMessage: false,
              });
            }
          }, 100);
          return true;
        }

        if (hasUnresolvedTodos) {
          sessionEndedRef.current = false;
          awaitingUserMessageRef.current[trackedSessionId] = true;
          if (ENABLE_SESSION_DEBUG_LOGS) {
            sessionDebugLog(() => [
              '⏸️ [ChatDialogController] session_stop with unresolved todos; keeping session active',
              {
                sessionId: trackedSessionId,
                unresolvedMessage: (event as any)?.unresolvedMessage ?? null,
              },
            ]);
          }
          setSlowTextFillerPending(false);
          setSlowTextFillerText('');
          setLoading(false);
          void refreshQueuedMessages(trackedSessionId, { force: true });
          return true;
        }

        const sessionHasPendingApproval = Boolean(
          pendingToolApproval ?? storeActiveSession?.hasPendingApproval
        );
        const shouldHoldForApproval = sessionHasPendingApproval;

        if (shouldHoldForApproval) {
          sessionEndedRef.current = false;
          setSlowTextFillerPending(false);
          setSlowTextFillerText('');
          setLoading(false);
          return true;
        }

        sessionEndedRef.current = true;
        endedSessionIdRef.current = trackedSessionId;
        setPendingToolApproval(null);
        setApprovingToolId(null);
        setRejectingToolId(null);

        if (ENABLE_SESSION_DEBUG_LOGS) {
          sessionDebugLog('🛑 [ChatDialogController] Session stopped');
        }
        setSlowTextFillerPending(false);
        setSlowTextFillerText('');
        setLoading(false);
        markSessionEnded(trackedSessionId);

        const liveStreamStoreState = useLiveStreamStore.getState();
        const existingStreams = liveStreamStoreState.streams[trackedSessionId];

        if (existingStreams) {
          Object.values(existingStreams).forEach(entry => {
            if (!entry) {
              return;
            }
            // The desktop stream is a device surface, not provider-process
            // output. Finishing/stopping a chat turn must never tear it down or
            // replace its last frame with a black/ended surface.
            if (isDesktopStream(entry)) {
              return;
            }
            const nextStatus = entry.status === 'error' ? 'error' : 'ended';
            if (entry.status !== nextStatus) {
              liveStreamStoreState.updateStream(trackedSessionId, {
                ...entry,
                status: nextStatus,
              });
            }
          });
        }

        const latestStreamingOutput = streamingOutputRef.current;
        const shouldPersistStreamingOutputAsThought =
          awaitingUserMessageRef.current[trackedSessionId] !== true;
        if (
          shouldPersistStreamingOutputAsThought &&
          latestStreamingOutput &&
          latestStreamingOutput.trim().length > 0 &&
          !isSyntheticFillerOutput(latestStreamingOutput)
        ) {
          const partialAssistantMessage: SessionMessage = {
            role: 'assistant',
            content: latestStreamingOutput.trim(),
            timestamp: new Date(),
            id: crypto.randomUUID(),
            messageType: 'thought',
          };

          setCurrentSession((prev: any) => {
            if (!prev) return prev;
            return {
              ...prev,
              messages: [...prev.messages, partialAssistantMessage],
              lastActivity: new Date(),
            };
          });
        } else {
          setCurrentSession((prev: any) => (prev ? { ...prev, lastActivity: new Date() } : prev));
        }

        setStreamingOutput('');
        streamingOutputRef.current = '';
        syntheticFillerTextRef.current = null;

        void hydrateSession(trackedSessionId, { force: true, terminal: true }).then(() => {
          const envelopeAgentId =
            typeof (event as any)?.agentId === 'string' && (event as any).agentId.trim().length > 0
              ? (event as any).agentId.trim()
              : null;
          const streamsAgentId = envelopeAgentId ?? resolvedAgent?.id ?? agentId ?? null;
          if (streamsAgentId) {
            void hydrateSessionLiveStreams(streamsAgentId, trackedSessionId, { force: true });
          }
        });

        if (!windowed) {
          void refreshQueuedMessages(trackedSessionId, { force: true });
        }

        return true;
      }

      return false;
    },
    [
      agentId,
      currentSession,
      handleStreamRef,
      hydrateSession,
      hydrateSessionLiveStreams,
      isSyntheticFillerOutput,
      markSessionActive,
      markSessionEnded,
      normalizeConversationToolExecutions,
      pendingToolApproval,
      refreshQueuedMessages,
      resolvedAgent?.id,
      sanitizeBugReportPayload,
      setCurrentSession,
      setLoading,
      updateAwaitingUserMessageState,
      updateLocalSessionContext,
      windowed,
    ]
  );

  return {
    handleSessionTerminalEvent,
  };
};
