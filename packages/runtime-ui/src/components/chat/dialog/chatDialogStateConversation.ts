import type { SessionConversation, SessionMessage, ToolExecutionRecord } from '@aglit-ai/types';
import { createToolPresentation } from '@aglit-ai/types';
import { resolveToolApprovalSignal } from './useToolApproval';
import { openExternalUrl } from '../../../utils/externalLinks';
import {
  deriveToolExecutionId,
  ensureDate,
  normalizeConversationToolExecutions,
  type SessionContextSnapshot,
  type SessionEvent,
} from './chatDialogStateHistory';
import type { ToolStreamPayload } from './chatDialogStateText';
export const buildConversationFromEvents = (
  context: SessionContextSnapshot,
  events: SessionEvent[]
): SessionConversation => {
  const messages: SessionMessage[] = [];
  const toolExecutions: ToolExecutionRecord[] = [];
  const toolStarts: Map<string, ToolStreamPayload> = new Map();
  const settledToolIds = new Set<string>();
  let lastActivity = context.startTime;
  let title = context.title ?? '';

  events.forEach(event => {
    if (event.timestamp > lastActivity) {
      lastActivity = event.timestamp;
    }

    switch (event.kind) {
      case 'message': {
        messages.push(event.message);
        if (!title && event.message.role === 'user') {
          const trimmed = event.message.content.trim();
          if (trimmed.length > 0) {
            title = trimmed.slice(0, 60);
          }
        }
        break;
      }
      case 'tool_start': {
        if (event.payload) {
          const executionId = deriveToolExecutionId(context.sessionId, event.payload);
          // Hydration can precede a replayed start for the same execution. A saved
          // outcome must not turn back into an active tool when the stream reconnects.
          if (settledToolIds.has(executionId)) break;
          const existingMetadata =
            (event.payload.metadata as Record<string, unknown> | null | undefined) ?? {};
          const normalizedPayload: ToolStreamPayload = {
            ...event.payload,
            id: executionId,
            metadata: {
              ...existingMetadata,
              isExecuting: true,
            },
            timestamp: event.timestamp,
          };
          toolStarts.set(executionId, normalizedPayload);
        }
        break;
      }
      case 'tool_complete': {
        // Standardized: use payload.id as the canonical tool execution ID
        const executionId = deriveToolExecutionId(context.sessionId, event.payload ?? {});
        settledToolIds.add(executionId);

        // Remove from pending starts if matched
        if (toolStarts.has(executionId)) {
          toolStarts.delete(executionId);
        }

        const resultRecord =
          event.result && typeof event.result === 'object' && !Array.isArray(event.result)
            ? (event.result as Record<string, unknown>)
            : null;
        const resultIsErrorFlag =
          resultRecord && typeof resultRecord['isError'] === 'boolean'
            ? (resultRecord['isError'] as boolean)
            : false;
        const isResultError =
          event.phase === 'error' || Boolean(event.errorText) || resultIsErrorFlag;

        const toolName =
          (event.payload?.toolName as string) || (event.payload?.name as string) || 'tool';
        const payloadMetadata = (event.payload?.metadata as Record<string, any>) ?? {};
        const resultMetadata =
          resultRecord &&
          typeof resultRecord.metadata === 'object' &&
          !Array.isArray(resultRecord.metadata)
            ? (resultRecord.metadata as Record<string, unknown>)
            : null;
        const resultMeta =
          resultRecord &&
          typeof resultRecord._meta === 'object' &&
          !Array.isArray(resultRecord._meta)
            ? (resultRecord._meta as Record<string, unknown>)
            : null;
        const presentation = createToolPresentation({
          toolName,
          resolvedToolId:
            payloadMetadata.resolvedToolId ??
            payloadMetadata.toolId ??
            resultMetadata?.resolvedToolId ??
            resultMeta?.resolvedToolId ??
            toolName,
          displayName:
            (event.payload?.displayName as string) ??
            (payloadMetadata.displayName as string) ??
            (resultMetadata?.displayName as string) ??
            (resultMeta?.displayName as string) ??
            toolName,
          actionLabel:
            (payloadMetadata.actionLabel as string) ??
            (resultMetadata?.actionLabel as string) ??
            (resultMeta?.actionLabel as string),
          appIcon:
            (payloadMetadata.appIcon as string) ??
            (resultMetadata?.appIcon as string) ??
            (resultMeta?.appIcon as string),
          appId:
            (payloadMetadata.appId as string) ??
            (resultMetadata?.appId as string) ??
            (resultMeta?.appId as string),
        });
        const baseRecord: ToolExecutionRecord = {
          id: executionId,
          toolName,
          displayName: presentation.displayName,
          presentation,
          arguments: (event.payload?.arguments as Record<string, any>) ?? {},
          result: event.result ?? null,
          isError: isResultError,
          timestamp: event.timestamp,
          filePath: '',
          metadata: payloadMetadata,
          requiresApproval:
            event.payload?.requiresApproval === true ||
            (event.payload?.metadata?.requiresApproval as boolean) === true,
          approvalStatus:
            event.payload?.requiresApproval === true
              ? event.phase === 'error'
                ? 'rejected'
                : 'approved'
              : undefined,
        };
        if (event.errorText) {
          baseRecord.metadata = {
            ...(baseRecord.metadata ?? {}),
            errorText: event.errorText,
          };
        }
        baseRecord.metadata = {
          ...(baseRecord.metadata ?? {}),
          isExecuting: false,
        };
        if (resultRecord?._meta) {
          (baseRecord as ToolExecutionRecord & { _meta?: unknown })._meta = resultRecord._meta;
        }
        toolExecutions.push(baseRecord);

        // Handle auto-open URLs (e.g., OAuth flows)
        try {
          const resultData =
            event.result && typeof event.result === 'object' && !Array.isArray(event.result)
              ? (event.result as Record<string, unknown>)
              : null;

          // Check for autoOpenUrl in _meta
          const autoOpenUrl =
            resultData?._meta &&
            typeof resultData._meta === 'object' &&
            'autoOpenUrl' in resultData._meta &&
            typeof resultData._meta.autoOpenUrl === 'string'
              ? resultData._meta.autoOpenUrl
              : null;

          if (autoOpenUrl) {
            if (!openExternalUrl(autoOpenUrl)) {
              window.open(autoOpenUrl, '_blank', 'noopener,noreferrer');
            }
          } else {
            // Also check content array for resource items with autoOpen flag
            const content = Array.isArray(resultData?.content) ? resultData.content : [];
            for (const item of content) {
              if (
                item &&
                typeof item === 'object' &&
                'type' in item &&
                item.type === 'resource' &&
                'resource' in item &&
                item.resource &&
                typeof item.resource === 'object' &&
                'uri' in item.resource &&
                typeof item.resource.uri === 'string'
              ) {
                const itemMeta =
                  '_meta' in item && item._meta && typeof item._meta === 'object'
                    ? item._meta
                    : null;
                const shouldAutoOpen =
                  itemMeta && 'autoOpen' in itemMeta && itemMeta.autoOpen === true;

                if (shouldAutoOpen) {
                  if (!openExternalUrl(item.resource.uri)) {
                    window.open(item.resource.uri, '_blank', 'noopener,noreferrer');
                  }
                }
              }
            }
          }
        } catch (autoOpenError) {
          console.error('❌ [ChatDialogController] Error handling auto-open URL:', autoOpenError);
        }

        break;
      }
      case 'tool_snapshot': {
        const record = event.record;
        const settled =
          record.isError ||
          record.toolExecutionContext?.status === 'completed' ||
          record.toolExecutionContext?.status === 'error' ||
          (record.metadata?.isExecuting === false &&
            record.approvalStatus !== 'pending' &&
            record.result !== null &&
            record.result !== undefined);
        if (settled) {
          settledToolIds.add(record.id);
          toolStarts.delete(record.id);
        } else if (settledToolIds.has(record.id)) {
          break;
        }
        toolExecutions.push(event.record);
        break;
      }
      case 'stream': {
        // Streams are handled separately for live visualization; no direct mutation
        break;
      }
      default:
        break;
    }
  });

  // Any tools still in `toolStarts` are pending approval/execution
  toolStarts.forEach((payload, id) => {
    const toolName = (payload.toolName as string) || (payload.name as string) || 'tool';
    const approvalSignal = resolveToolApprovalSignal(payload);
    const isPendingApproval = approvalSignal?.isPendingApproval === true;
    const requiresApproval =
      approvalSignal?.requiresApproval === true ||
      payload.requiresApproval === true ||
      (payload.metadata?.requiresApproval as boolean) === true;
    const pendingRecord: ToolExecutionRecord = {
      id,
      toolName,
      displayName:
        (payload.displayName as string) || (payload.metadata?.displayName as string) || toolName,
      presentation: createToolPresentation({
        toolName,
        resolvedToolId:
          (payload.metadata?.resolvedToolId as string) ||
          (payload.metadata?.toolId as string) ||
          toolName,
        displayName:
          (payload.displayName as string) || (payload.metadata?.displayName as string) || toolName,
        actionLabel: payload.metadata?.actionLabel,
        appIcon: payload.metadata?.appIcon,
        appId: payload.metadata?.appId,
      }),
      arguments: (payload.arguments as Record<string, any>) ?? {},
      result: null,
      isError: false,
      timestamp: ensureDate(
        (payload.timestamp as Date | string | number | undefined) ?? lastActivity
      ),
      filePath: '',
      metadata: {
        ...(((payload.metadata as Record<string, any>) ?? {}) as Record<string, any>),
        isExecuting: true,
      },
      requiresApproval,
      approvalStatus: isPendingApproval ? 'pending' : undefined,
    };
    toolExecutions.push(pendingRecord);
  });

  const awaitingUserMessage = context.sessionContext?.awaitingUserMessage === true;
  const normalizedToolExecutions = normalizeConversationToolExecutions({
    toolExecutions,
    messages,
    awaitingUserMessage,
  });

  const hasPendingApproval = normalizedToolExecutions.some(
    record => record.requiresApproval && record.approvalStatus === 'pending'
  );

  const sessionContext: SessionConversation['sessionContext'] = {
    ...context.sessionContext,
    totalToolCalls: normalizedToolExecutions.length,
    hasPendingApproval,
  };

  const displayTitle =
    title && title.trim().length > 0 ? title.trim() : (context.title ?? 'Session');

  return {
    id: context.sessionId,
    employeeId: context.employeeId,
    agentName: context.agentName,
    sessionPath: context.sessionPath,
    startTime: context.startTime,
    lastActivity,
    title: displayTitle,
    messages,
    toolExecutions: normalizedToolExecutions,
    pausedAction: null,
    sessionContext,
  };
};

/**
 * Validate and normalize a LiveStream snapshot.
 * Pass-through function - backend sends LiveStream with frames[].
 */
