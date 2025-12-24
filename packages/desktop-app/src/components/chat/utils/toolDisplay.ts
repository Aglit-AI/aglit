import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { deriveToolIcon, getToolSchema } from '@aglit-ai/types';

/**
 * Convert snake_case or camelCase action names to Title Case labels
 * e.g., "execute_command" -> "Execute Command", "image_analyze" -> "Image Analyze"
 */
const formatOperationLabel = (operation: string): string => {
  return operation
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(' ')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
};

/**
 * Extract the operation/action label from tool execution args.
 * Common parameter names: action, operation, mode, command
 */
export const resolveToolOperationLabel = (execution: ToolExecutionRecord): string | null => {
  const args = execution.arguments as Record<string, unknown> | undefined;
  if (!args || typeof args !== 'object') {
    return null;
  }

  // Check common operation parameter names
  const operationValue = args.action ?? args.operation ?? args.mode ?? args.command ?? null;

  if (typeof operationValue === 'string' && operationValue.trim().length > 0) {
    return formatOperationLabel(operationValue.trim());
  }

  return null;
};

const extractAppIcon = (record?: Record<string, unknown> | null): string | null => {
  if (!record) {
    return null;
  }
  const rawIcon = record.appIcon;
  if (typeof rawIcon === 'string') {
    const trimmed = rawIcon.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return null;
};

export const resolveToolAppIcon = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  const metadataIcon = extractAppIcon(execution.metadata as Record<string, unknown> | undefined);
  if (metadataIcon) {
    return metadataIcon;
  }

  const resultMeta =
    execution.result &&
    typeof execution.result === 'object' &&
    (execution.result as any)?._meta &&
    typeof (execution.result as any)._meta === 'object'
      ? ((execution.result as any)._meta as Record<string, unknown>)
      : null;
  const resultIcon = extractAppIcon(resultMeta);
  if (resultIcon) {
    return resultIcon;
  }

  const pendingIcon =
    pendingApproval &&
    pendingApproval.tool &&
    typeof pendingApproval.tool === 'object' &&
    'appIcon' in pendingApproval.tool
      ? extractAppIcon(pendingApproval.tool as Record<string, unknown>)
      : null;
  if (pendingIcon) {
    return pendingIcon;
  }

  return deriveToolIcon(execution.toolName);
};

export const resolveToolDisplayName = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  const metadata = execution.metadata as Record<string, unknown> | undefined;
  const metadataDisplayName =
    typeof metadata?.displayName === 'string' && metadata.displayName.trim().length > 0
      ? metadata.displayName.trim()
      : null;
  if (metadataDisplayName) {
    return metadataDisplayName;
  }
  const executionDisplayName =
    typeof execution.displayName === 'string' && execution.displayName.trim().length > 0
      ? execution.displayName.trim()
      : null;
  if (executionDisplayName) {
    return executionDisplayName;
  }
  const pendingDisplayName =
    typeof pendingApproval?.tool?.displayName === 'string' &&
    pendingApproval.tool.displayName.trim().length > 0
      ? pendingApproval.tool.displayName.trim()
      : typeof pendingApproval?.tool?.name === 'string' &&
          pendingApproval.tool.name.trim().length > 0
        ? pendingApproval.tool.name.trim()
        : null;
  if (pendingDisplayName) {
    return pendingDisplayName;
  }

  // Fall back to schema displayName if available
  const toolName = execution.toolName;
  if (typeof toolName === 'string' && toolName.trim().length > 0) {
    const schema = getToolSchema(toolName.trim());
    if (schema?.displayName && typeof schema.displayName === 'string') {
      return schema.displayName.trim();
    }
  }

  return null;
};

const resolveToolIdForApproval = (execution: ToolExecutionRecord): string => {
  const resolvedId =
    (typeof execution.metadata?.resolvedToolId === 'string'
      ? execution.metadata.resolvedToolId
      : '') || (typeof execution.toolName === 'string' ? execution.toolName : '');
  return resolvedId.trim().toLowerCase();
};

export const doesExecutionMatchPendingApproval = (
  execution: ToolExecutionRecord,
  pending: SessionPausedAction | null | undefined
): boolean => {
  if (!pending || pending.status !== 'pending') {
    return false;
  }

  const executionId = typeof execution.id === 'string' ? execution.id.trim() : '';
  const pendingId = typeof pending.id === 'string' ? pending.id.trim() : '';
  if (executionId && pendingId) {
    if (
      executionId === pendingId ||
      executionId.endsWith(pendingId) ||
      pendingId.endsWith(executionId)
    ) {
      return true;
    }
  }

  const executionResolvedId = resolveToolIdForApproval(execution);
  const pendingResolvedId =
    typeof pending.tool?.resolvedId === 'string'
      ? pending.tool.resolvedId.trim().toLowerCase()
      : '';
  if (pendingResolvedId && executionResolvedId === pendingResolvedId) {
    return true;
  }

  const pendingToolName =
    typeof pending.tool?.name === 'string' ? pending.tool.name.trim().toLowerCase() : '';
  const executionToolName =
    typeof execution.toolName === 'string' ? execution.toolName.trim().toLowerCase() : '';
  if (pendingToolName && executionToolName && executionToolName.includes(pendingToolName)) {
    return true;
  }

  return false;
};
