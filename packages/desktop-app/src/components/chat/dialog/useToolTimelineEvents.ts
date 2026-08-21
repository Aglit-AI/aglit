import { useCallback } from 'react';

import type { JsonValue, ToolExecutionRecord } from '@aglit-ai/types';
import { createToolPresentation } from '@aglit-ai/types';
import {
  deriveToolExecutionId,
  extractToolOutputText,
  normalizeApprovalStatus,
  parseEventTimestamp,
  resolveCompletionApprovalStatus,
} from './chatDialogStateHelpers';

type ToolEventData = {
  id?: string;
  timestamp?: string | number | Date;
  toolName?: string;
  name?: string;
  displayName?: string;
  metadata?: Record<string, JsonValue>;
  arguments?: Record<string, JsonValue>;
  args?: Record<string, JsonValue>;
  input?: Record<string, JsonValue>;
  parameters?: Record<string, JsonValue>;
  requiresApproval?: boolean;
  result?: ToolExecutionRecord['result'];
  toolExecutionContext?: Record<string, JsonValue>;
  error?: string;
  action?: string;
};

export type ToolTimelineEvent = {
  type: string;
  timestamp?: string | number | Date;
  data?: ToolEventData;
};

const TERMINAL_SYSTEM_ACTIONS = new Set(['speak', 'respond_to_user', 'request_clarification']);

const isTerminalSystemToolEvent = (
  toolData: ToolEventData,
  previous?: ToolExecutionRecord
): boolean => {
  const metadata =
    toolData.metadata && typeof toolData.metadata === 'object' ? toolData.metadata : {};
  const resolvedToolId =
    (typeof metadata.resolvedToolId === 'string' && metadata.resolvedToolId) ||
    toolData.toolName ||
    toolData.name ||
    previous?.presentation?.resolvedToolId ||
    previous?.toolName ||
    '';
  const args =
    toolData.arguments ??
    toolData.args ??
    toolData.input ??
    toolData.parameters ??
    previous?.arguments ??
    {};
  const action =
    (typeof args.action === 'string' && args.action) ||
    (typeof toolData.action === 'string' && toolData.action) ||
    (typeof metadata.action === 'string' && metadata.action) ||
    '';
  return (
    resolvedToolId.trim().toLowerCase() === 'p1_system' &&
    TERMINAL_SYSTEM_ACTIONS.has(action.trim().toLowerCase())
  );
};

type UseToolTimelineEventsParams = {
  hideToolEvents: boolean;
  updateToolExecutionRecord: (
    sessionId: string,
    executionId: string,
    updater: (previous: ToolExecutionRecord | undefined) => ToolExecutionRecord
  ) => void;
};

export const useToolTimelineEvents = (params: UseToolTimelineEventsParams) => {
  const { hideToolEvents, updateToolExecutionRecord } = params;

  const handleToolTimelineEvent = useCallback(
    (event: ToolTimelineEvent, normalizedEventType: string, trackedSessionId: string): boolean => {
      if (
        hideToolEvents &&
        normalizedEventType === 'tool_start' &&
        event.data &&
        typeof event.data === 'object'
      ) {
        window.dispatchEvent(
          new CustomEvent(`aglit-session-event-${trackedSessionId}`, {
            detail: {
              type: 'tool_start',
              data: event.data,
            },
          })
        );
      }

      if (!hideToolEvents && normalizedEventType === 'tool_start') {
        if (!event.data || typeof event.data !== 'object') {
          return true;
        }

        const toolData = event.data as ToolEventData;

        const executionId = deriveToolExecutionId(trackedSessionId, toolData);
        if (!toolData.metadata || typeof toolData.metadata !== 'object') {
          toolData.metadata = {};
        }
        const startMetadata = toolData.metadata as Record<string, JsonValue>;
        startMetadata.isExecuting = true;
        const toolSource = typeof startMetadata.source === 'string' ? startMetadata.source : null;
        const toolArgs = (toolData.arguments as Record<string, JsonValue>) ?? {};
        const isUserInitiated = toolArgs.__userInitiated === true || toolSource === 'user';
        const startApprovalStatus =
          typeof startMetadata.approvalStatus === 'string'
            ? startMetadata.approvalStatus.trim().toLowerCase()
            : null;
        const normalizedStartApprovalStatus = normalizeApprovalStatus(startApprovalStatus);
        const requiresApprovalRuntime =
          !isUserInitiated && (startMetadata.requiresApproval as boolean) === true;
        const resolvedToolName = toolData.toolName || toolData.name;
        const resolvedDisplayName =
          typeof toolData.displayName === 'string' && toolData.displayName
            ? toolData.displayName
            : typeof startMetadata.displayName === 'string'
              ? (startMetadata.displayName as string)
              : resolvedToolName;
        const eventTimestamp = parseEventTimestamp(event.timestamp ?? Date.now());

        updateToolExecutionRecord(trackedSessionId, executionId, previous => {
          const metadata =
            (toolData.metadata && typeof toolData.metadata === 'object'
              ? (toolData.metadata as Record<string, JsonValue>)
              : {}) || {};
          const eventExecutionContext =
            toolData.toolExecutionContext && typeof toolData.toolExecutionContext === 'object'
              ? (toolData.toolExecutionContext as Record<string, JsonValue>)
              : null;
          metadata.isExecuting = true;
          const isTerminalSystemAction = isTerminalSystemToolEvent(toolData, previous);
          const hiddenFromConversation =
            !isTerminalSystemAction &&
            (metadata.hiddenFromConversation === true ||
              metadata.hidden_from_conversation === true);
          const toolNameWithFallback = resolvedToolName || previous?.toolName || 'tool';
          const displayNameWithFallback = previous?.displayName || resolvedDisplayName;
          const priorPresentation = previous?.presentation;
          const resolvedToolId =
            typeof metadata.resolvedToolId === 'string' && metadata.resolvedToolId.trim().length > 0
              ? metadata.resolvedToolId.trim()
              : typeof eventExecutionContext?.resolvedToolId === 'string' &&
                  eventExecutionContext.resolvedToolId.trim().length > 0
                ? eventExecutionContext.resolvedToolId.trim()
                : toolNameWithFallback;
          const nextPresentation = createToolPresentation({
            toolName: toolNameWithFallback,
            resolvedToolId: resolvedToolId || priorPresentation?.resolvedToolId,
            displayName:
              displayNameWithFallback || priorPresentation?.displayName || toolNameWithFallback,
            actionLabel:
              (typeof metadata.actionLabel === 'string' ? metadata.actionLabel : undefined) ??
              priorPresentation?.actionLabel,
            appIcon:
              (typeof metadata.appIcon === 'string' ? metadata.appIcon : undefined) ??
              priorPresentation?.appIcon,
            appId:
              (typeof metadata.appId === 'string' ? metadata.appId : undefined) ??
              priorPresentation?.appId,
          });
          return {
            id: executionId,
            toolName: toolNameWithFallback,
            displayName: nextPresentation.displayName,
            presentation: nextPresentation,
            arguments:
              (toolData.arguments as Record<string, JsonValue>) ?? previous?.arguments ?? {},
            result: previous?.result ?? null,
            isError: previous?.isError ?? false,
            timestamp: eventTimestamp,
            filePath: previous?.filePath ?? '',
            metadata: {
              ...(previous?.metadata ?? {}),
              ...metadata,
            },
            toolExecutionContext: {
              ...(eventExecutionContext ?? {}),
              ...(previous?.toolExecutionContext ?? {}),
              ...(resolvedToolId ? { resolvedToolId } : {}),
              status: 'executing' as const,
            },
            hiddenFromConversation: isTerminalSystemAction
              ? false
              : hiddenFromConversation || previous?.hiddenFromConversation === true,
            requiresApproval: isUserInitiated
              ? false
              : requiresApprovalRuntime || previous?.requiresApproval === true,
            approvalStatus: isUserInitiated
              ? undefined
              : (normalizedStartApprovalStatus ?? previous?.approvalStatus),
          };
        });

        window.dispatchEvent(
          new CustomEvent(`aglit-session-event-${trackedSessionId}`, {
            detail: {
              type: 'tool_start',
              data: toolData,
            },
          })
        );
        return true;
      }

      if (!hideToolEvents && (event.type === 'tool_complete' || event.type === 'tool_error')) {
        if (!event.data || typeof event.data !== 'object') {
          return true;
        }
        const phase = event.type === 'tool_error' ? 'error' : 'complete';
        const toolData = event.data as ToolEventData;

        const executionId = deriveToolExecutionId(trackedSessionId, toolData);
        if (!toolData.metadata || typeof toolData.metadata !== 'object') {
          toolData.metadata = {};
        }
        const completionMetadata = toolData.metadata as Record<string, JsonValue>;
        completionMetadata.isExecuting = false;
        const completionArgs =
          toolData.arguments ?? toolData.args ?? toolData.input ?? toolData.parameters ?? undefined;
        const completionSource =
          typeof completionMetadata.source === 'string' ? completionMetadata.source : null;
        const isUserInitiated =
          (completionArgs && typeof completionArgs === 'object'
            ? (completionArgs as { __userInitiated?: boolean }).__userInitiated === true
            : false) || completionSource === 'user';

        const eventTimestamp = parseEventTimestamp(event.timestamp ?? Date.now());
        const errorText = typeof toolData.error === 'string' ? toolData.error : undefined;

        updateToolExecutionRecord(trackedSessionId, executionId, previous => {
          const baseMetadata =
            (toolData.metadata && typeof toolData.metadata === 'object'
              ? (toolData.metadata as Record<string, JsonValue>)
              : {}) || {};
          const eventExecutionContext =
            toolData.toolExecutionContext && typeof toolData.toolExecutionContext === 'object'
              ? (toolData.toolExecutionContext as Record<string, JsonValue>)
              : null;

          const mergedMetadata = {
            ...(previous?.metadata ?? {}),
            ...baseMetadata,
          } as Record<string, unknown>;
          if (errorText) {
            mergedMetadata.errorText = errorText;
            if (/timed out/i.test(errorText)) {
              mergedMetadata.timedOut = true;
            }
          }
          mergedMetadata.isExecuting = false;
          const isTerminalSystemAction = isTerminalSystemToolEvent(toolData, previous);
          const hiddenFromConversation =
            !isTerminalSystemAction &&
            (mergedMetadata.hiddenFromConversation === true ||
              mergedMetadata.hidden_from_conversation === true);

          const reportedResult =
            toolData.result && typeof toolData.result === 'object'
              ? (toolData.result as { isError?: boolean | null })
              : null;
          if (reportedResult?.isError) {
            mergedMetadata.reportedError = true;
          }

          const completionApprovalStatusRaw =
            typeof mergedMetadata.approvalStatus === 'string'
              ? mergedMetadata.approvalStatus
              : null;
          const normalizedCompletionApprovalStatus = normalizeApprovalStatus(
            completionApprovalStatusRaw
          );
          const requiresApprovalRuntime =
            !isUserInitiated && (mergedMetadata.requiresApproval as boolean) === true;

          const fallbackToolName = toolData.toolName || toolData.name || 'tool';
          const fallbackDisplayName: string =
            typeof toolData.displayName === 'string' && toolData.displayName
              ? toolData.displayName
              : fallbackToolName;
          const baseRecordSeed: ToolExecutionRecord =
            previous ??
            ({
              id: executionId,
              toolName: fallbackToolName,
              arguments: (toolData.arguments as Record<string, JsonValue>) ?? {},
              result: null,
              isError: false,
              timestamp: eventTimestamp,
              filePath: '',
              metadata: mergedMetadata,
              requiresApproval: requiresApprovalRuntime,
              approvalStatus: normalizedCompletionApprovalStatus,
            } as ToolExecutionRecord);
          const basePresentation = createToolPresentation({
            toolName: baseRecordSeed.toolName || fallbackToolName,
            resolvedToolId:
              (typeof baseRecordSeed.presentation?.resolvedToolId === 'string' &&
              baseRecordSeed.presentation.resolvedToolId.trim().length > 0
                ? baseRecordSeed.presentation.resolvedToolId
                : undefined) ??
              (typeof mergedMetadata.resolvedToolId === 'string'
                ? mergedMetadata.resolvedToolId
                : fallbackToolName),
            displayName:
              (typeof baseRecordSeed.presentation?.displayName === 'string' &&
              baseRecordSeed.presentation.displayName.trim().length > 0
                ? baseRecordSeed.presentation.displayName
                : undefined) ??
              (typeof baseRecordSeed.displayName === 'string' && baseRecordSeed.displayName
                ? baseRecordSeed.displayName
                : fallbackDisplayName),
            actionLabel:
              (typeof baseRecordSeed.presentation?.actionLabel === 'string'
                ? baseRecordSeed.presentation.actionLabel
                : undefined) ??
              (typeof mergedMetadata.actionLabel === 'string'
                ? mergedMetadata.actionLabel
                : undefined),
            appIcon:
              (typeof baseRecordSeed.presentation?.appIcon === 'string'
                ? baseRecordSeed.presentation.appIcon
                : undefined) ??
              (typeof mergedMetadata.appIcon === 'string' ? mergedMetadata.appIcon : undefined),
            appId:
              (typeof baseRecordSeed.presentation?.appId === 'string'
                ? baseRecordSeed.presentation.appId
                : undefined) ??
              (typeof mergedMetadata.appId === 'string' ? mergedMetadata.appId : undefined),
          });
          const baseRecord: ToolExecutionRecord = {
            ...baseRecordSeed,
            presentation: basePresentation,
          };

          const resultText = extractToolOutputText(toolData.result ?? baseRecord.result);
          const nextIsError =
            phase === 'error' ||
            previous?.isError === true ||
            Boolean(errorText) ||
            Boolean(mergedMetadata.timedOut) ||
            Boolean(reportedResult?.isError);

          const resolvedDisplayName: string =
            typeof toolData.displayName === 'string' && toolData.displayName
              ? toolData.displayName
              : baseRecord.presentation.displayName;
          const resolvedToolId =
            typeof mergedMetadata.resolvedToolId === 'string' &&
            mergedMetadata.resolvedToolId.trim().length > 0
              ? mergedMetadata.resolvedToolId.trim()
              : typeof eventExecutionContext?.resolvedToolId === 'string' &&
                  eventExecutionContext.resolvedToolId.trim().length > 0
                ? eventExecutionContext.resolvedToolId.trim()
                : baseRecord.toolName;
          const nextPresentation = createToolPresentation({
            toolName: toolData.toolName || toolData.name || baseRecord.toolName,
            resolvedToolId: resolvedToolId || baseRecord.presentation.resolvedToolId,
            displayName: resolvedDisplayName || baseRecord.presentation.displayName,
            actionLabel:
              (typeof mergedMetadata.actionLabel === 'string'
                ? mergedMetadata.actionLabel
                : undefined) ?? baseRecord.presentation.actionLabel,
            appIcon:
              (typeof mergedMetadata.appIcon === 'string' ? mergedMetadata.appIcon : undefined) ??
              baseRecord.presentation.appIcon,
            appId:
              (typeof mergedMetadata.appId === 'string' ? mergedMetadata.appId : undefined) ??
              baseRecord.presentation.appId,
          });

          const nextApprovalStatus = resolveCompletionApprovalStatus({
            completionApprovalStatus: normalizedCompletionApprovalStatus,
            previousApprovalStatus: baseRecord.approvalStatus ?? null,
            isError: nextIsError,
          });
          if (nextApprovalStatus) {
            mergedMetadata.approvalStatus = nextApprovalStatus;
          }
          const nextToolStatus =
            nextApprovalStatus === 'pending' && !nextIsError ? ('pending' as const) : undefined;

          return {
            ...baseRecord,
            toolName: toolData.toolName || toolData.name || baseRecord.toolName,
            displayName: nextPresentation.displayName,
            presentation: nextPresentation,
            arguments: (toolData.arguments as Record<string, JsonValue>) ?? baseRecord.arguments,
            result: toolData.result ?? baseRecord.result ?? resultText,
            isError: nextIsError,
            timestamp: eventTimestamp,
            metadata: mergedMetadata,
            hiddenFromConversation: isTerminalSystemAction
              ? false
              : hiddenFromConversation || baseRecord.hiddenFromConversation === true,
            toolExecutionContext: {
              ...(eventExecutionContext ?? {}),
              ...(baseRecord.toolExecutionContext ?? {}),
              ...(resolvedToolId ? { resolvedToolId } : {}),
              status: nextToolStatus ?? (nextIsError ? ('error' as const) : ('completed' as const)),
            },
            requiresApproval: isUserInitiated
              ? false
              : baseRecord.requiresApproval || requiresApprovalRuntime,
            approvalStatus: isUserInitiated ? undefined : nextApprovalStatus,
          };
        });

        window.dispatchEvent(
          new CustomEvent(`aglit-session-event-${trackedSessionId}`, {
            detail: {
              type: phase === 'error' ? 'tool_error' : 'tool_complete',
              data: toolData,
            },
          })
        );

        return true;
      }

      if (
        hideToolEvents &&
        (event.type === 'tool_complete' || event.type === 'tool_error') &&
        event.data &&
        typeof event.data === 'object'
      ) {
        const phase = event.type === 'tool_error' ? 'tool_error' : 'tool_complete';
        window.dispatchEvent(
          new CustomEvent(`aglit-session-event-${trackedSessionId}`, {
            detail: {
              type: phase,
              data: event.data,
            },
          })
        );
      }

      return false;
    },
    [hideToolEvents, updateToolExecutionRecord]
  );

  return { handleToolTimelineEvent };
};
