import type { ToolExecutionRecord } from '@aglit-ai/types';

import { resolveToolId } from './tool-previews/helpers';

const VISUAL_DESKTOP_TOOL_IDS = new Set<string>([
  'p1_desktop_click',
  'p1_desktop_scroll',
  'p1_desktop_type',
  'p1_desktop_move_cursor',
  'p1_desktop_drag',
]);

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
  const candidate = segments.length > 0 ? segments[segments.length - 1] : lowered;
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
  const timestampSource =
    typeof execution?.timestamp === 'string' || execution?.timestamp instanceof Date
      ? new Date(execution.timestamp).getTime()
      : Date.now();
  const toolName = execution?.toolName || 'tool';
  return `${fallback}-${toolName}-${timestampSource}`;
};
