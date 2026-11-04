import type { ToolExecutionRecord } from '@aglit-ai/types';

import { resolveToolId } from './tool-previews/helpers';

const VISUAL_DESKTOP_TOOL_IDS = new Set<string>(['p1_desktop']);

/**
 * Canonicalizes a tool identifier by trimming, lowercasing, and removing any
 * resolver prefixes (like first-party identifiers).
 */
export const normalizeToolIdentifier = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return '';
  }
  const lowered = trimmed.toLowerCase();
  const segments = lowered.split('__').filter(Boolean);
  // Persisted action-expanded tool names used a double separator too. Strip
  // only the MCP namespace; retain their tool/action identity for history UI.
  const firstPartyIndex = segments.findIndex(segment => segment.startsWith('p1_'));
  const candidate =
    firstPartyIndex >= 0
      ? segments.slice(firstPartyIndex).join('_')
      : segments.length > 0
        ? segments[segments.length - 1]
        : lowered;
  return canonicalizeToolIdentifier(candidate);
};

/**
 * Returns the canonical identifier for the provided tool, if the tool is
 * recognized as an alias of one of our desktop interaction tools.
 */
export const canonicalizeToolIdentifier = (toolId: string): string => {
  if (!toolId) {
    return '';
  }
  return toolId.trim().toLowerCase();
};

/**
 * Convenience helper to resolve and canonicalize a tool identifier directly
 * from a tool execution record.
 */
export const resolveNormalizedToolId = (execution: ToolExecutionRecord): string => {
  const rawId = resolveToolId(execution);
  return normalizeToolIdentifier(rawId);
};

/**
 * Returns true if the provided tool identifier corresponds to a canonical
 * desktop visual interaction tool (click, scroll, move cursor, drag, type).
 */
export const isDesktopVisualInteractionTool = (toolId: string): boolean => {
  const normalized = canonicalizeToolIdentifier(toolId);
  return VISUAL_DESKTOP_TOOL_IDS.has(normalized);
};

export const VISUAL_TOOL_IDS = VISUAL_DESKTOP_TOOL_IDS;

export const resolveToolExecutionKey = (
  execution: ToolExecutionRecord,
  fallback: string
): string => {
  if (execution && typeof execution.id === 'string' && execution.id.trim().length > 0) {
    return execution.id.trim();
  }
  const toolUseId =
    typeof (execution as any)?.toolUseId === 'string'
      ? (execution as any).toolUseId.trim()
      : typeof (execution as any)?.tool_use_id === 'string'
        ? (execution as any).tool_use_id.trim()
        : '';
  if (toolUseId) {
    return `tooluse:${toolUseId}`;
  }
  const metadata =
    execution?.metadata && typeof execution.metadata === 'object'
      ? (execution.metadata as Record<string, unknown>)
      : null;
  const metadataExecutionId =
    typeof metadata?.executionId === 'string'
      ? metadata.executionId.trim()
      : typeof metadata?.toolUseId === 'string'
        ? metadata.toolUseId.trim()
        : typeof metadata?.tool_use_id === 'string'
          ? metadata.tool_use_id.trim()
          : '';
  if (metadataExecutionId) {
    return `meta:${metadataExecutionId}`;
  }
  const timestampSource =
    typeof execution?.timestamp === 'string' || execution?.timestamp instanceof Date
      ? new Date(execution.timestamp).getTime()
      : typeof metadata?.startedAt === 'string' || metadata?.startedAt instanceof Date
        ? new Date(metadata.startedAt as string | Date).getTime()
        : 0;
  const toolName = execution?.toolName || 'tool';
  return `${fallback}-${toolName}-${timestampSource}`;
};
