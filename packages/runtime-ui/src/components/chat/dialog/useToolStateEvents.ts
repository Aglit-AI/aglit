import { useCallback } from 'react';
import { isNativeApprovalPausedAction, type SessionPausedAction } from '@aglit-ai/types';

import { ENABLE_SESSION_DEBUG_LOGS, sessionDebugLog } from '../../../utils/debugFlags';
import {
  SYSTEM_TOOL_NAME,
  deriveToolExecutionId,
  isExecuteToolsPendingApproval,
  parseEventTimestamp,
  resolveExecuteToolsParentExecutionId,
  resolveToolDialogUpdate,
} from './chatDialogStateHelpers';
import { dismissLiveToolPreviewForTerminalSystemAction } from './terminalToolPreview';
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
    employeeId,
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
        const isRequestClarification =
          isSystemTool && normalizedSystemAction === 'request_clarification';
        const isRespondToUser =
          isSystemTool &&
          (normalizedSystemAction === 'respond_to_user' ||
            normalizedSystemAction === 'reply_to_user');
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

        if (!isStaleEvent && (isRequestClarification || isRespondToUser)) {
          dismissLiveToolPreviewForTerminalSystemAction(
            trackedSessionId,
            toolName,
            normalizedSystemAction
          );
        }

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

        if (isRequestClarification) {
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
            const rawGreeting =
              typeof toolArgs?.details === 'string'
                ? toolArgs.details
                : typeof toolArgs?.summary === 'string'
                  ? toolArgs.summary
                  : null;
            const greeting =
              typeof rawGreeting === 'string' && rawGreeting.trim().length > 0
                ? rawGreeting.trim()
                : null;
            updateLocalSessionContext(trackedSessionId, {
              awaitingUserMessage: true,
              hiddenUntilUserMessage: false,
              prewarmGreeting: greeting ?? null,
              prewarmExamplePhrases: undefined,
            });
            updateAwaitingUserMessageState(trackedSessionId);
            setLoading(false);
            setSlowTextFillerPending(false);
            setSlowTextFillerText('');
            setStreamingOutput('');
            streamingOutputRef.current = '';
            syntheticFillerTextRef.current = null;
            markSessionActive(trackedSessionId, {
              lastActivity: Date.now(),
              isStreaming: false,
              hasPendingApproval: false,
              awaitingUserMessage: true,
            });
          }
        } else if (isPendingApproval && !isStaleEvent) {
          setLoading(false);
          if (!wasResolvedApproval(approvalExecutionId)) {
            const pendingApproval = buildPendingApprovalFromToolStart({
              executionId: approvalExecutionId,
              toolData: {
                ...toolData,
                metadata: toolMeta,
              },
              eventTimestamp: parseEventTimestamp(event.timestamp ?? Date.now()),
              employeeId: resolvedAgent?.id ?? employeeId,
              sessionId: trackedSessionId,
            });
            if (sessionEndedRef.current) {
              sessionEndedRef.current = false;
            }
            // Approvals in one chat queue in request order: a later request waits behind the
            // one already shown, which stays until it is decided (the server lists the oldest
            // pending request as the chat's paused action, so the next one follows it).
            const isQueuedBehind = (current: SessionPausedAction | null | undefined) =>
              Boolean(current && current.id !== pendingApproval.id && current.status === 'pending' &&
                isNativeApprovalPausedAction(current) &&
                (!current.sessionId || current.sessionId === trackedSessionId) &&
                !wasResolvedApproval(current.id));
            setPendingToolApproval((prev: any) => {
              if (
                prev &&
                prev.id === pendingApproval.id &&
                prev.status === pendingApproval.status
              ) {
                return prev;
              }
              if (isQueuedBehind(prev)) return prev;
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
              pausedAction: isQueuedBehind(pendingToolApproval) ? pendingToolApproval! : pendingApproval,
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
        const isUserInitiated =
          (toolArgs && typeof toolArgs === 'object'
            ? (toolArgs as { __userInitiated?: boolean }).__userInitiated === true
            : false) || toolSource === 'user';
        const isRequestClarification =
          isSystemTool && normalizedSystemAction === 'request_clarification';
        const isRespondToUser = isSystemTool && normalizedSystemAction === 'respond_to_user';
        const isReplyToUser = isSystemTool && normalizedSystemAction === 'reply_to_user';
        const isTodoMutationAction =
          isTodoTool &&
          (toolActionNormalized === 'add' ||
            toolActionNormalized === 'mark_done' ||
            toolActionNormalized === 'complete' ||
            toolActionNormalized === 'reopen');
        if (normalizedEventType === 'tool_complete' && isTodoMutationAction) {
          // The todos just changed: bypass the short refresh cache and any pre-change fetch.
          void refreshQueuedMessages(trackedSessionId, { afterMutation: true });
        }
        if (isRequestClarification || isRespondToUser || isReplyToUser) {
          dismissLiveToolPreviewForTerminalSystemAction(
            trackedSessionId,
            toolName,
            normalizedSystemAction
          );
        }
        if (isRequestClarification) {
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
        }
        const isAwaitingUserMessage = awaitingUserMessageRef.current[trackedSessionId] === true;
        const shouldHoldStop =
          !isUserInitiated && !isRespondToUser && !isAwaitingUserMessage;
        if (shouldHoldStop) {
          activateStopLatch(1500);
        }
        const pausedApprovalId = storeActiveSession?.pausedAction?.id ?? null;
        const shouldResolveApproval =
          approvalSignal?.isPendingApproval !== true &&
          approvalExecutionId !== null &&
          (pendingToolApproval?.id === approvalExecutionId ||
            pausedApprovalId === approvalExecutionId ||
            approvalSignal?.hasResolvedApprovalStatus === true);
        if (shouldResolveApproval && approvalExecutionId) {
          rememberResolvedApproval(approvalExecutionId);
          const matchesPendingApproval = pendingToolApproval?.id === approvalExecutionId;
          const matchesPausedApproval = pausedApprovalId === approvalExecutionId;
          if (matchesPendingApproval) {
            setApprovingToolId(null);
            setRejectingToolId(null);
            setPendingToolApproval((prev: any) => (prev?.id === approvalExecutionId ? null : prev));
          }
          if (matchesPausedApproval) clearPausedAction(trackedSessionId);
          const hasAnotherPendingApproval =
            Boolean(pendingToolApproval?.id && !matchesPendingApproval) ||
            Boolean(pausedApprovalId && !matchesPausedApproval);
          if ((matchesPendingApproval || matchesPausedApproval) && !hasAnotherPendingApproval) {
            markSessionActive(trackedSessionId, {
              lastActivity: Date.now(),
              hasPendingApproval: false,
            });
          }
        }
      }
    },
    [
      SYSTEM_TOOL_NAME,
      activateStopLatch,
      employeeId,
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
