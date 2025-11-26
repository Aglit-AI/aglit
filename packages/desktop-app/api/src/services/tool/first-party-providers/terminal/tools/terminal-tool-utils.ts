import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';

import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
import { StreamSnapshotService } from '../../../../live-stream/stream-snapshot-service';

const normalizeReason = (reason: string): string | null => {
  if (typeof reason !== 'string') {
    return null;
  }
  const trimmed = reason.trim();
  return trimmed.length > 0 ? trimmed : null;
};

/**
 * Extract reason from tool args, checking both `reason` and `x_aglit_ai_tool_reason`
 */
export function extractReasonFromArgs(args: Record<string, unknown>): string {
  const candidates = [args?.reason, args?.x_aglit_ai_tool_reason];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return '';
}

export function applyTerminalReasonMetadata(
  result: CallToolResult,
  reason: string,
  action: string
): CallToolResult {
  const normalizedReason = normalizeReason(reason);
  if (!normalizedReason) {
    return result;
  }

  const existingMeta = (result._meta ?? {}) as Record<string, unknown>;
  const existingAction =
    typeof existingMeta.action === 'string' && existingMeta.action.trim().length > 0
      ? String(existingMeta.action)
      : action;

  result._meta = {
    ...existingMeta,
    action: existingAction,
    reason: normalizedReason,
    toolReason: normalizedReason,
  } as CallToolResult['_meta'];

  const metadataRecord =
    result.metadata && typeof result.metadata === 'object'
      ? { ...(result.metadata as Record<string, unknown>) }
      : {};
  metadataRecord.toolReason = normalizedReason;
  result.metadata = metadataRecord;

  return result;
}

export async function annotateTerminalToolResult(options: {
  agentId?: string;
  sessionId?: string;
  terminalId?: string;
  toolResult: CallToolResult;
  loggerPrefix?: string;
}): Promise<void> {
  const { agentId, sessionId, terminalId, toolResult, loggerPrefix = 'TerminalTool' } = options;
  if (!agentId || !sessionId || !terminalId) {
    return;
  }

  try {
    const streamController = container.resolve(LiveStreamControllerService);
    const streamId = StreamSnapshotService.sanitizeStreamId(terminalId);
    await streamController.annotateStreamAction({
      agentId,
      sessionId,
      streamId,
      streamType: 'terminal',
      toolResult,
    });
  } catch (annotationError) {
    console.warn(`⚠️  [${loggerPrefix}] Failed to annotate terminal stream:`, annotationError);
  }
}
