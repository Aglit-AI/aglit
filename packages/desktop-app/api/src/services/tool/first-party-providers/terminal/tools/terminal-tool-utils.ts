import { CallToolResult } from '@aglit-ai/types';
import os from 'os';
import path from 'path';
import { container } from 'tsyringe';

import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
import { buildDefaultToolReason } from '../../../tool-reason';
import { PathManager } from '../../../../../utils/path-manager';

const normalizeReason = (reason: string): string | null => {
  if (typeof reason !== 'string') {
    return null;
  }
  const trimmed = reason.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const TERMINAL_SESSION_TOOL_ID = 'p1_terminal_session';

/**
 * Extract reason from tool args, checking both `reason` and `x_aglit_ai_tool_reason`
 */
export function extractReasonFromArgs(
  args: Record<string, unknown>,
  defaultReason = 'Terminal action'
): string {
  const candidates = [args?.reason, args?.x_aglit_ai_tool_reason];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  const fallback =
    typeof defaultReason === 'string' && defaultReason.trim().length > 0
      ? defaultReason.trim()
      : 'Terminal action';
  return fallback;
}

export function applyTerminalReasonMetadata(
  result: CallToolResult,
  reason: string,
  action: string,
  context?: { displayName?: string; toolId?: string; windowId?: string }
): CallToolResult {
  const normalizedReason =
    normalizeReason(reason) ??
    buildDefaultToolReason(action, {
      ...(result._meta as Record<string, unknown> | undefined),
      ...(result.metadata as Record<string, unknown> | undefined),
    });
  const resolvedReason =
    normalizedReason && normalizedReason.trim().length > 0
      ? normalizedReason.trim()
      : buildDefaultToolReason(action, result._meta as Record<string, unknown>);

  const existingMeta = (result._meta ?? {}) as Record<string, unknown>;
  const existingAction =
    typeof existingMeta.action === 'string' && existingMeta.action.trim().length > 0
      ? String(existingMeta.action)
      : action;

  // Resolve windowId from context or existing meta
  const windowId = context?.windowId ?? (existingMeta.windowId as string | undefined);

  // streamId is the same as windowId for terminal streams
  const streamId = windowId;

  result._meta = {
    ...existingMeta,
    action: existingAction,
    reason: resolvedReason,
    toolReason: resolvedReason,
    displayName: context?.displayName ?? existingMeta.displayName,
    toolId: context?.toolId ?? existingMeta.toolId,
    appId: 'terminal',
    windowId,
    streamId,
  } as CallToolResult['_meta'];

  const metadataRecord =
    result.metadata && typeof result.metadata === 'object'
      ? { ...(result.metadata as Record<string, unknown>) }
      : {};
  metadataRecord.toolReason = resolvedReason;
  metadataRecord.appId = 'terminal';
  if (windowId) {
    metadataRecord.windowId = windowId;
    metadataRecord.streamId = windowId; // streamId is the same as windowId for terminal streams
  }
  result.metadata = metadataRecord;

  return result;
}

export async function annotateTerminalToolResult(options: {
  agentId?: string;
  sessionId?: string;
  windowId?: string;
  toolResult: CallToolResult;
  loggerPrefix?: string;
}): Promise<void> {
  const { agentId, sessionId, windowId, toolResult, loggerPrefix = 'TerminalTool' } = options;
  if (!agentId || !sessionId || !windowId) {
    return;
  }

  try {
    const streamController = container.resolve(LiveStreamControllerService);
    const streamId = windowId; // Terminal IDs are already safe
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

export function formatWorkingDirectoryForDisplay(pathValue?: string): string {
  if (!pathValue) {
    return 'unknown';
  }

  const normalized = pathValue.replace(/\\/g, '/');
  const homeDir = os.homedir().replace(/\\/g, '/');
  const userDataDir = PathManager.getUserDataPath().replace(/\\/g, '/');
  const defaultUserDataDir = path.join(os.homedir(), '.aglit-ai').replace(/\\/g, '/');

  if (normalized.startsWith(homeDir)) {
    const suffix = normalized.slice(homeDir.length);
    return suffix ? `~${suffix}` : '~';
  }

  // If the path lives under the effective user data dir (which may differ from ~/.aglit-ai),
  // present it as ~/.aglit-ai for consistency.
  if (normalized.startsWith(userDataDir)) {
    const suffix = normalized.slice(userDataDir.length);
    return suffix ? `~/.aglit-ai${suffix}` : '~/.aglit-ai';
  }

  const aglitIndex = normalized.indexOf('/.aglit-ai/');
  if (aglitIndex >= 0) {
    return `~${normalized.slice(aglitIndex)}`;
  }

  // Also catch absolute paths that start with the default ~/.aglit-ai even if userDataDir is different
  if (normalized.startsWith(defaultUserDataDir)) {
    const suffix = normalized.slice(defaultUserDataDir.length);
    return suffix ? `~/.aglit-ai${suffix}` : '~/.aglit-ai';
  }

  return normalized;
}

export function buildWorkingDirectoryMetadata(pathValue?: string): {
  workingDirectory?: string;
  rawWorkingDirectory?: string;
} {
  if (!pathValue) {
    return {};
  }

  return {
    workingDirectory: formatWorkingDirectoryForDisplay(pathValue),
    rawWorkingDirectory: pathValue,
  };
}
