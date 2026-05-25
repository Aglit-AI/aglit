import { useCallback } from 'react';

import { ENABLE_SESSION_DEBUG_LOGS, sessionDebugLog } from '../../../utils/debugFlags';
import {
  SYSTEM_TOOL_NAME,
  deriveToolExecutionId,
  isExecuteToolsPendingApproval,
  parseEventTimestamp,
  resolveExecuteToolsParentExecutionId,
  resolveToolDialogUpdate,
} from './chatDialogStateHelpers';
import { buildPendingApprovalFromToolStart, resolveToolApprovalSignal } from './useToolApproval';

type UseToolStateEventsParams = any;

export const useToolStateEvents = (params: UseToolStateEventsParams) => {
  const {
    currentSession,
    storeActiveSession,
    pendingToolApproval,
    awaitingUserMessageRef,
    sessionEndedRef,
    resolvedAgent,
    agentId,
    updateLastDialogContent,
    updateLocalSessionContext,
    updateAwaitingUserMessageState,
    setLoading,
    setCurrentSession,
    setPendingToolApproval,
    setApprovingToolId,
    setRejectingToolId,
    markSessionActive,
    showToolApprovalNotification,
    wasResolvedApproval,
    rememberResolvedApproval,
    clearPausedAction,
    setSlowTextFillerPending,
    setSlowTextFillerText,
    setStreamingOutput,
    streamingOutputRef,
    syntheticFillerTextRef,
    activateStopLatch,
    refreshQueuedMessages,
    appendFinalAssistantMessage,
  } = params as any;

  const handleToolStateEvent = useCallback(
    (event: any, normalizedEventType: string, trackedSessionId: string): void => {
      if (normalizedEventType === 'tool_start' && event.data && typeof event.data === 'object') {
        const toolData = event.data as {
          id?: string;
          toolName?: string;
          name?: string;
          metadata?: Record<string, unknown>;
          arguments?: Record<string, unknown>;
          displayName?: string;
          result?: unknown;
        };
        const toolArgs = toolData.arguments;
        const toolMeta = toolData.metadata;
        const approvalSignal = resolveToolApprovalSignal(toolData);
        const approvalExecutionId =
          approvalSignal?.toolExecutionId ??
          deriveToolExecutionId(trackedSessionId, { id: toolData.id });
        const toolSource = typeof toolMeta?.source === 'string' ? toolMeta.source : null;
        const toolName = toolData.toolName || toolData.name;
        const toolAction =
          typeof toolArgs?.action === 'string' ? toolArgs.action.trim().toLowerCase() : '';
        const isSystemTool = toolName === SYSTEM_TOOL_NAME;
        const normalizedSystemAction =
          toolAction ||
          (typeof toolMeta?.action === 'string' ? toolMeta.action.trim().toLowerCase() : '');
        const isWaitForMessage = isSystemTool && normalizedSystemAction === 'wait_for_message';
        const isRequestClarification =
          isSystemTool && normalizedSystemAction === 'request_clarification';
        const executeToolsParentExecutionId = resolveExecuteToolsParentExecutionId(
          toolMeta && typeof toolMeta === 'object' ? (toolMeta as Record<string, unknown>) : null
        );
        const hasResolvedExecuteToolsParentApproval = Boolean(
          executeToolsParentExecutionId && wasResolvedApproval(executeToolsParentExecutionId)
        );
        const isUserInitiated = toolArgs?.__userInitiated === true || toolSource === 'user';
        const isPendingApproval =
          !isUserInitiated && approvalSignal
            ? approvalSignal.isPendingApproval && !hasResolvedExecuteToolsParentApproval
            : false;
        const eventTimestamp = parseEventTimestamp(event.timestamp ?? Date.now()).getTime();
        const currentLastActivity =
          currentSession?.lastActivity instanceof Date ? currentSession.lastActivity.getTime() : 0;
        const storeLastActivity =
          typeof storeActiveSession?.lastActivity === 'number'
            ? storeActiveSession.lastActivity
            : 0;
        const latestKnownActivity = Math.max(currentLastActivity, storeLastActivity);
        const isStaleEvent =
          latestKnownActivity > 0 &&
          Number.isFinite(eventTimestamp) &&
          eventTimestamp > 0 &&
          eventTimestamp < latestKnownActivity - 1000;

        const isAwaitingUserMessage = awaitingUserMessageRef.current[trackedSessionId] === true;
        const dialogUpdate = resolveToolDialogUpdate({
          id: approvalExecutionId,
          ...toolData,
        });
        if (dialogUpdate && !isStaleEvent) {
          updateLastDialogContent(
            trackedSessionId,
            dialogUpdate.text,
            dialogUpdate.kind,
            eventTimestamp
          );
        }

        if (isWaitForMessage || isRequestClarification) {
          if (isStaleEvent) {
            if (ENABLE_SESSION_DEBUG_LOGS) {
              sessionDebugLog(() => [
                '⏭️ [ChatDialogController] Ignoring stale waiting-state tool_start event',
                {
                  sessionId: trackedSessionId,
                  eventTimestamp,
                  latestKnownActivity,
                },
              ]);
            }
          } else {
            awaitingUserMessageRef.current[trackedSessionId] = true;
            const hideConversation = isRequestClarification ? false : true;
            const rawGreeting = isRequestClarification
              ? typeof toolArgs?.details === 'string'
                ? toolArgs.details
                : typeof toolArgs?.summary === 'string'
                  ? toolArgs.summary
                  : null
              : typeof toolArgs?.greetingText === 'string'
                ? toolArgs.greetingText
                : typeof (toolArgs as { introPhrase?: unknown })?.introPhrase === 'string'
                  ? ((toolArgs as { introPhrase?: string }).introPhrase ?? null)
                  : null;
            const greeting =
              typeof rawGreeting === 'string' && rawGreeting.trim().length > 0
                ? rawGreeting.trim()
                : null;
            const rawExamples = Array.isArray(
              (toolArgs as { examplePhrases?: unknown })?.examplePhrases
            )
              ? ((toolArgs as { examplePhrases?: unknown }).examplePhrases as unknown[])
              : [];
            const examplePhrases = isRequestClarification
              ? []
              : rawExamples
                  .map((phrase: unknown) => (typeof phrase === 'string' ? phrase.trim() : ''))
                  .filter((phrase: string) => phrase.length > 0);
            updateLocalSessionContext(trackedSessionId, {
              awaitingUserMessage: true,
              hiddenUntilUserMessage: hideConversation,
              prewarmGreeting: greeting ?? null,
              prewarmExamplePhrases: examplePhrases.length > 0 ? examplePhrases : undefined,
            });
            updateAwaitingUserMessageState(trackedSessionId);
            setLoading(false);
            setSlowTextFillerPending(false);
            setSlowTextFillerText('');
            setStreamingOutput('');
            streamingOutputRef.current = '';
            syntheticFillerTextRef.current = null;
            if (isRequestClarification) {
              markSessionActive(trackedSessionId, {
                lastActivity: Date.now(),
                isStreaming: false,
                hasPendingApproval: false,
              });
            }
          }
        } else if (isPendingApproval) {
          setLoading(false);
          if (!wasResolvedApproval(approvalExecutionId)) {
            const pendingApproval = buildPendingApprovalFromToolStart({
              executionId: approvalExecutionId,
              toolData: {
                ...toolData,
                metadata: toolMeta,
              },
              eventTimestamp: parseEventTimestamp(event.timestamp ?? Date.now()),
              agentId: resolvedAgent?.id ?? agentId,
              sessionId: trackedSessionId,
            });
            if (sessionEndedRef.current) {
              sessionEndedRef.current = false;
            }
            setPendingToolApproval((prev: any) => {
              if (
                prev &&
                prev.id === pendingApproval.id &&
                prev.status === pendingApproval.status
              ) {
                return prev;
              }
              const previousIsExecuteToolsWrapper = isExecuteToolsPendingApproval(prev);
              const nextIsExecuteToolsWrapper = isExecuteToolsPendingApproval(pendingApproval);
              if (
                previousIsExecuteToolsWrapper &&
                !nextIsExecuteToolsWrapper &&
                prev?.status === 'pending'
              ) {
                return prev;
              }
              return pendingApproval;
            });
            markSessionActive(trackedSessionId, {
              lastActivity: Date.now(),
              hasPendingApproval: true,
              pausedAction: pendingApproval,
            });
            showToolApprovalNotification(pendingApproval.id, trackedSessionId);
          }
        } else if (!isStaleEvent && !isAwaitingUserMessage) {
          sessionEndedRef.current = false;
          markSessionActive(trackedSessionId, {
            lastActivity: Date.now(),
            isStreaming: true,
          });
        }
      }

      if (
        (normalizedEventType === 'tool_complete' || normalizedEventType === 'tool_error') &&
        event.data &&
        typeof event.data === 'object'
      ) {
        const toolData = event.data as {
          id?: string;
          toolName?: string;
          name?: string;
          metadata?: Record<string, unknown>;
          arguments?: Record<string, unknown>;
          args?: Record<string, unknown>;
          input?: Record<string, unknown>;
          parameters?: Record<string, unknown>;
          action?: string;
          timestamp?: string | number | Date;
        };
        const executionId = deriveToolExecutionId(trackedSessionId, { id: toolData.id });
        const approvalSignal = resolveToolApprovalSignal(toolData);
        const approvalExecutionId = approvalSignal?.toolExecutionId ?? executionId;
        const toolArgs =
          toolData.arguments ?? toolData.args ?? toolData.input ?? toolData.parameters ?? undefined;
        const toolMeta = toolData.metadata;
        const toolSource = typeof toolMeta?.source === 'string' ? toolMeta.source : null;
        const toolName = toolData.toolName || toolData.name;
        const toolAction =
          (toolArgs && typeof toolArgs === 'object'
            ? (toolArgs as { action?: string }).action
            : undefined) ??
          toolData.action ??
          (toolMeta && typeof toolMeta === 'object'
            ? (toolMeta as { action?: string }).action
            : undefined);
        const toolActionNormalized =
          typeof toolAction === 'string' ? toolAction.trim().toLowerCase() : '';
        const isSystemTool = toolName === SYSTEM_TOOL_NAME;
        const isTodoTool = toolName === 'p1_todo';
        const normalizedSystemAction =
          toolActionNormalized ||
          (toolMeta &&
          typeof toolMeta === 'object' &&
          typeof (toolMeta as { action?: string }).action === 'string'
            ? ((toolMeta as { action?: string }).action ?? '').trim().toLowerCase()
            : '');
        const hiddenFromConversation =
          toolMeta?.hiddenFromConversation === true || toolMeta?.hidden_from_conversation === true;
        const isUserInitiated =
          (toolArgs && typeof toolArgs === 'object'
            ? (toolArgs as { __userInitiated?: boolean }).__userInitiated === true
            : false) || toolSource === 'user';
        const isWaitForMessage = isSystemTool && normalizedSystemAction === 'wait_for_message';
        const isRequestClarification =
          isSystemTool && normalizedSystemAction === 'request_clarification';
        const isRespondToUser = isSystemTool && normalizedSystemAction === 'respond_to_user';
        const isTodoMutationAction =
          isTodoTool &&
          (toolActionNormalized === 'add' ||
            toolActionNormalized === 'mark_done' ||
            toolActionNormalized === 'complete');
        if (normalizedEventType === 'tool_complete' && isTodoMutationAction) {
          void refreshQueuedMessages(trackedSessionId, { force: true });
        }
        if (isWaitForMessage) {
          awaitingUserMessageRef.current[trackedSessionId] = false;
          updateLocalSessionContext(trackedSessionId, {
            awaitingUserMessage: false,
            hiddenUntilUserMessage: false,
            prewarmGreeting: null,
            prewarmExamplePhrases: [],
          });
          markSessionActive(trackedSessionId, {
            lastActivity: Date.now(),
            isStreaming: true,
          });
          sessionEndedRef.current = false;
          updateAwaitingUserMessageState(trackedSessionId);
        } else if (isRequestClarification) {
          awaitingUserMessageRef.current[trackedSessionId] = true;
          updateLocalSessionContext(trackedSessionId, {
            awaitingUserMessage: true,
            hiddenUntilUserMessage: false,
            prewarmGreeting: null,
            prewarmExamplePhrases: [],
          });
          updateAwaitingUserMessageState(trackedSessionId);
          markSessionActive(trackedSessionId, {
            lastActivity: Date.now(),
            isStreaming: false,
            hasPendingApproval: false,
          });
          setSlowTextFillerPending(false);
          setSlowTextFillerText('');
          setLoading(false);
          setStreamingOutput('');
          streamingOutputRef.current = '';
          syntheticFillerTextRef.current = null;
        } else if (isRespondToUser) {
          const suppressRespondToUserFinalFallback =
            hiddenFromConversation &&
            (currentSession?.sessionContext as { hiddenUntilUserMessage?: boolean } | undefined)
              ?.hiddenUntilUserMessage === true;
          awaitingUserMessageRef.current[trackedSessionId] = true;
          updateLocalSessionContext(trackedSessionId, {
            awaitingUserMessage: true,
            hiddenUntilUserMessage: false,
            prewarmGreeting: null,
            prewarmExamplePhrases: [],
          });
          updateAwaitingUserMessageState(trackedSessionId);
          markSessionActive(trackedSessionId, {
            lastActivity: Date.now(),
            hasPendingApproval: false,
          });
          setSlowTextFillerPending(false);
          setSlowTextFillerText('');
          setLoading(false);
          setStreamingOutput('');
          streamingOutputRef.current = '';
          syntheticFillerTextRef.current = null;
          if (normalizedEventType === 'tool_complete' && !suppressRespondToUserFinalFallback) {
            const toolFinalMessage =
              toolArgs &&
              typeof toolArgs === 'object' &&
              typeof (toolArgs as { finalMessage?: unknown }).finalMessage === 'string'
                ? (toolArgs as { finalMessage: string }).finalMessage.trim()
                : '';
            const toolAttachments =
              toolArgs &&
              typeof toolArgs === 'object' &&
              Array.isArray((toolArgs as { attachments?: unknown }).attachments)
                ? ((toolArgs as { attachments: unknown[] }).attachments as any)
                : undefined;
            if (toolFinalMessage) {
              appendFinalAssistantMessage(
                trackedSessionId,
                toolFinalMessage,
                event.timestamp ?? toolData.timestamp ?? Date.now(),
                toolAttachments
              );
            }

            const toolFollowUpSuggestionsRaw =
              toolArgs && typeof toolArgs === 'object'
                ? (toolArgs as { followUpSuggestions?: unknown }).followUpSuggestions
                : undefined;
            const toolFollowUpSuggestions = Array.isArray(toolFollowUpSuggestionsRaw)
              ? toolFollowUpSuggestionsRaw.filter(
                  (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0
                )
              : [];
            if (toolFollowUpSuggestions.length > 0) {
              setCurrentSession((prev: any) => {
                if (!prev) {
                  return prev;
                }
                return {
                  ...prev,
                  followUpSuggestions: toolFollowUpSuggestions,
                  lastActivity: new Date(),
                };
              });
            }
          }
        }
        const isAwaitingUserMessage = awaitingUserMessageRef.current[trackedSessionId] === true;
        const shouldHoldStop =
          !isUserInitiated &&
          !hiddenFromConversation &&
          !isWaitForMessage &&
          !isRespondToUser &&
          !isAwaitingUserMessage;
        if (shouldHoldStop) {
          activateStopLatch(1500);
        }
        const pausedApprovalId = storeActiveSession?.pausedAction?.id ?? null;
        const shouldResolveApproval =
          approvalExecutionId !== null &&
          (pendingToolApproval?.id === approvalExecutionId ||
            pausedApprovalId === approvalExecutionId ||
            approvalSignal?.hasResolvedApprovalStatus === true);
        if (shouldResolveApproval && approvalExecutionId) {
          rememberResolvedApproval(approvalExecutionId);
          setApprovingToolId(null);
          setRejectingToolId(null);
          setPendingToolApproval((prev: any) => (prev?.id === approvalExecutionId ? null : prev));
          clearPausedAction(trackedSessionId);
          markSessionActive(trackedSessionId, {
            lastActivity: Date.now(),
            hasPendingApproval: false,
          });
        }
      }
    },
    [
      SYSTEM_TOOL_NAME,
      activateStopLatch,
      agentId,
      appendFinalAssistantMessage,
      awaitingUserMessageRef,
      clearPausedAction,
      currentSession?.lastActivity,
      markSessionActive,
      pendingToolApproval?.id,
      refreshQueuedMessages,
      rememberResolvedApproval,
      resolvedAgent?.id,
      setApprovingToolId,
      setCurrentSession,
      setLoading,
      setPendingToolApproval,
      setRejectingToolId,
      showToolApprovalNotification,
      storeActiveSession?.lastActivity,
      storeActiveSession?.pausedAction?.id,
      updateAwaitingUserMessageState,
      updateLastDialogContent,
      updateLocalSessionContext,
      wasResolvedApproval,
    ]
  );

  return { handleToolStateEvent };
};
