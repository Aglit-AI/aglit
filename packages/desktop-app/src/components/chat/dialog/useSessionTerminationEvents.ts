import { useCallback } from 'react';

import type { SessionConversation, SessionMessage } from '@aglit-ai/types';
import { fetchSuggestedPhrases } from '../../../hooks/useAgents';
import { useAgentStore } from '../../../stores/agentStore';
import { isDesktopStream, useLiveStreamStore } from '../../../stores/liveStreamStore';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { ENABLE_SESSION_DEBUG_LOGS, sessionDebugLog } from '../../../utils/debugFlags';
import {
  asRecord,
  ensureDate,
  insertMessageByTimestamp,
  insertSessionEventByTimestamp,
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
    setSuggestedPhrases,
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
    clearSlowTextFillers,
    sessionEventsRef,
    sessionContextRef,
    rebuildConversationFromEvents,
  } = params as any;

  const isAssistantThoughtMessage = useCallback(
    (message: SessionMessage | undefined | null): boolean => {
      if (!message || message.role !== 'assistant') {
        return false;
      }
      if (message.messageType === 'thought') {
        return true;
      }
      const metadata = asRecord(message.metadata);
      const metadataMessageType =
        typeof metadata?.messageType === 'string' ? metadata.messageType.trim().toLowerCase() : '';
      return metadataMessageType === 'thought' || metadata?.isReasoning === true;
    },
    [asRecord]
  );

  const hasFinalAssistantMessage = useCallback(
    (messages: SessionMessage[] | undefined, finalText: string): boolean => {
      if (!messages || messages.length === 0) {
        return false;
      }
      return messages.some(message => {
        if (!message || message.role !== 'assistant') {
          return false;
        }
        if (typeof message.content !== 'string' || message.content.trim() !== finalText) {
          return false;
        }
        return !isAssistantThoughtMessage(message);
      });
    },
    [isAssistantThoughtMessage]
  );

  const appendFinalAssistantMessage = useCallback(
    (
      trackedSessionId: string,
      finalText: string,
      timestampValue?: unknown,
      attachments?: SessionMessage['attachments']
    ): void => {
      const trimmedFinal = finalText.trim();
      if (!trimmedFinal) {
        return;
      }
      clearSlowTextFillers();
      const finalTimestamp =
        timestampValue instanceof Date ||
        typeof timestampValue === 'string' ||
        typeof timestampValue === 'number'
          ? ensureDate(timestampValue)
          : new Date();
      const finalAssistantMessage: SessionMessage = {
        role: 'assistant',
        content: trimmedFinal,
        timestamp: finalTimestamp,
        id: crypto.randomUUID(),
        messageType: 'message',
        ...(Array.isArray(attachments) && attachments.length > 0 ? { attachments } : {}),
        metadata: { fromRespondToUserTool: true },
      };

      const existingEvents = sessionEventsRef.current[trackedSessionId] ?? [];
      const existingAssistantEventIndex = existingEvents.findIndex((eventEntry: any) => {
        if (eventEntry.kind !== 'message') {
          return false;
        }
        const eventMessage = eventEntry.message as SessionMessage | undefined;
        return (
          eventMessage?.role === 'assistant' &&
          typeof eventMessage.content === 'string' &&
          eventMessage.content.trim() === trimmedFinal
        );
      });
      const alreadyInEvents =
        existingAssistantEventIndex >= 0 &&
        hasFinalAssistantMessage(
          [existingEvents[existingAssistantEventIndex]?.message as SessionMessage],
          trimmedFinal
        );
      const alreadyInSession = hasFinalAssistantMessage(currentSession?.messages, trimmedFinal);
      const promoteExistingAssistantMessage = (message: SessionMessage | undefined | null) => {
        if (!message || message.role !== 'assistant') {
          return message;
        }
        if (typeof message.content !== 'string' || message.content.trim() !== trimmedFinal) {
          return message;
        }
        const metadata = asRecord(message.metadata);
        return {
          ...message,
          timestamp: finalTimestamp,
          messageType: 'message',
          ...(Array.isArray(attachments) && attachments.length > 0 ? { attachments } : {}),
          metadata: {
            ...(metadata ?? {}),
            messageType: 'message',
            fromRespondToUserTool: true,
          },
        } satisfies SessionMessage;
      };

      if (existingAssistantEventIndex >= 0 && !alreadyInEvents) {
        const updatedEvents = [...existingEvents];
        updatedEvents[existingAssistantEventIndex] = {
          ...updatedEvents[existingAssistantEventIndex],
          timestamp: finalTimestamp,
          message: promoteExistingAssistantMessage(
            updatedEvents[existingAssistantEventIndex]?.message as SessionMessage
          ),
        };
        sessionEventsRef.current[trackedSessionId] = updatedEvents;
        if (sessionContextRef.current[trackedSessionId]) {
          rebuildConversationFromEvents(trackedSessionId);
          return;
        }

        setCurrentSession((prev: any) => {
          if (!prev) return prev;
          return {
            ...prev,
            messages: (prev.messages ?? []).map((message: SessionMessage) =>
              promoteExistingAssistantMessage(message)
            ),
            lastActivity: new Date(),
          };
        });
        return;
      }

      if (alreadyInEvents || alreadyInSession) {
        return;
      }

      const messageEvent: any = {
        kind: 'message' as const,
        timestamp: finalTimestamp,
        message: finalAssistantMessage,
      };
      sessionEventsRef.current[trackedSessionId] = insertSessionEventByTimestamp(
        existingEvents,
        messageEvent
      );
      if (sessionContextRef.current[trackedSessionId]) {
        rebuildConversationFromEvents(trackedSessionId);
        return;
      }

      setCurrentSession((prev: any) => {
        if (!prev) return prev;
        return {
          ...prev,
          messages: insertMessageByTimestamp(prev.messages ?? [], finalAssistantMessage),
          lastActivity: new Date(),
        };
      });
    },
    [
      clearSlowTextFillers,
      currentSession?.messages,
      ensureDate,
      hasFinalAssistantMessage,
      insertMessageByTimestamp,
      insertSessionEventByTimestamp,
      rebuildConversationFromEvents,
      setCurrentSession,
    ]
  );

  const handleSessionTerminalEvent = useCallback(
    (event: any, trackedSessionId: string): boolean => {
      if (event.type === 'session_finalized') {
        const finalMessage = (event as any)?.finalMessage;
        const finalAttachments = Array.isArray((event as any)?.attachments)
          ? ((event as any)?.attachments as SessionMessage['attachments'])
          : undefined;
        const followUpSuggestions = (event as any)?.followUpSuggestions as string[] | undefined;
        const bugReports = sanitizeBugReportPayload((event as any)?.bugs);
        const hiddenFromConversation = (event as any)?.hiddenFromConversation === true;
        const hasFinalMessage =
          typeof finalMessage === 'string' &&
          finalMessage.trim().length > 0 &&
          !hiddenFromConversation;
        if (ENABLE_SESSION_DEBUG_LOGS) {
          sessionDebugLog(() => [
            '✅ [ChatDialogController] session_finalized:',
            {
              sessionId: trackedSessionId,
              hasFinalMessage,
              followUpCount: Array.isArray(followUpSuggestions) ? followUpSuggestions.length : 0,
              hiddenFromConversation,
            },
          ]);
        }

        if (hasFinalMessage) {
          appendFinalAssistantMessage(
            trackedSessionId,
            finalMessage.trim(),
            (event as any)?.timestamp ?? Date.now(),
            finalAttachments
          );
        }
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
        return true;
      }

      if (event.type === 'agent_learning_updated') {
        const updatedAgentId =
          typeof (event as any)?.agentId === 'string'
            ? (event as any).agentId
            : resolvedAgent?.id || agentId || null;
        if (updatedAgentId) {
          void fetchSuggestedPhrases(updatedAgentId).then(phrases => {
            if (phrases) {
              setSuggestedPhrases(phrases);
            }
          });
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

        void hydrateSession(trackedSessionId, { force: true }).then(() => {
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
      appendFinalAssistantMessage,
      currentSession,
      handleStreamRef,
      hydrateSession,
      hydrateSessionLiveStreams,
      isSyntheticFillerOutput,
      markSessionActive,
      markSessionEnded,
      normalizeConversationToolExecutions,
      pendingToolApproval,
      rebuildConversationFromEvents,
      refreshQueuedMessages,
      resolvedAgent?.id,
      sanitizeBugReportPayload,
      setCurrentSession,
      setLoading,
      setSuggestedPhrases,
      updateAwaitingUserMessageState,
      updateLocalSessionContext,
      windowed,
    ]
  );

  return {
    appendFinalAssistantMessage,
    handleSessionTerminalEvent,
  };
};
