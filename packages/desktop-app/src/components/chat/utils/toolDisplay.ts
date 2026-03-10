import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { deriveToolIcon, getToolSchema } from '@aglit-ai/types';

export const isTodoToolName = (toolName?: string | null): boolean => {
  if (typeof toolName !== 'string') {
    return false;
  }
  const normalized = toolName.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return (
    normalized === 'p1_todo' ||
    normalized.includes('todo') ||
    normalized.endsWith('_task') ||
    normalized.includes('_task_') ||
    normalized.includes('task')
  );
};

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

const formatCustomToolName = (toolName: string): string => {
  const withoutPrefix = toolName.replace(/^custom_/, '');
  const rawWords = withoutPrefix.split('_').filter(Boolean);
  const words = rawWords.filter(
    (word, index) =>
      !(index === 0 && (word.toLowerCase() === 'web' || word.toLowerCase() === 'app'))
  );
  const normalizedWords = words.length > 0 ? words : rawWords;

  return normalizedWords
    .map(word => {
      if (word.length <= 3) {
        return word.toUpperCase();
      }
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
};

const normalizeDisplayName = (
  value: string | null,
  customToolName: string | null
): string | null => {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (customToolName && trimmed.toLowerCase() === 'custom tool') {
    return customToolName;
  }
  return trimmed;
};

const resolveCustomToolDisplayName = (
  execution: ToolExecutionRecord | null | undefined,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  const executionArgs = execution?.arguments as Record<string, unknown> | undefined;
  if (
    execution?.toolName === 'p1_custom' &&
    executionArgs &&
    typeof executionArgs.x_aglit_tool_name === 'string' &&
    executionArgs.x_aglit_tool_name.trim().length > 0
  ) {
    return formatCustomToolName(executionArgs.x_aglit_tool_name.trim());
  }
  const pendingArgs = pendingApproval?.tool?.arguments as Record<string, unknown> | undefined;
  if (
    pendingApproval?.tool?.name === 'p1_custom' &&
    pendingArgs &&
    typeof pendingArgs.x_aglit_tool_name === 'string' &&
    pendingArgs.x_aglit_tool_name.trim().length > 0
  ) {
    return formatCustomToolName(pendingArgs.x_aglit_tool_name.trim());
  }
  return null;
};

/**
 * Extract the operation/action label from tool execution args.
 * Common parameter names: action, operation, mode, command
 *
 * Special handling for p1_custom gateway tool:
 * - When action is "invoke", look at payload.action for the actual custom tool action
 */
export const resolveToolOperationLabel = (execution: ToolExecutionRecord): string | null => {
  const args = execution.arguments as Record<string, unknown> | undefined;
  if (!args || typeof args !== 'object') {
    return null;
  }

  // Special handling for p1_custom tool with invoke action
  // The actual operation is in payload.action, not the top-level action
  if (
    execution.toolName === 'p1_custom' &&
    args.action === 'invoke' &&
    args.payload &&
    typeof args.payload === 'object'
  ) {
    const payload = args.payload as Record<string, unknown>;
    const payloadAction = payload.action ?? payload.operation ?? payload.mode ?? payload.command;
    if (typeof payloadAction === 'string' && payloadAction.trim().length > 0) {
      return formatOperationLabel(payloadAction.trim());
    }
    // If no action in payload, don't show "Invoke" as that's not meaningful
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

const extractString = (
  record: Record<string, unknown> | null | undefined,
  key: string
): string | null => {
  if (!record) {
    return null;
  }
  const rawValue = record[key];
  if (typeof rawValue !== 'string') {
    return null;
  }
  const trimmed = rawValue.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const resolveWebsiteFaviconUrl = (website?: string | null): string | null => {
  if (!website) {
    return null;
  }
  const withScheme = /^[a-z]+:\/\//i.test(website) ? website : `https://${website}`;
  try {
    const url = new URL(withScheme);
    const domain = url.hostname.trim().toLowerCase();
    if (!domain) {
      return null;
    }
    return `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(`https://${domain}`)}`;
  } catch {
    return null;
  }
};

const resolveExecutionToolId = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  const executionMeta = (execution as ToolExecutionRecord & { _meta?: Record<string, unknown> })
    ._meta;
  const metadata = execution.metadata as Record<string, unknown> | undefined;
  const args = execution.arguments as Record<string, unknown> | undefined;
  const pendingArgs = pendingApproval?.tool?.arguments as Record<string, unknown> | undefined;
  const candidates = [
    metadata?.resolvedToolId,
    executionMeta?.resolvedToolId,
    args?.x_aglit_tool_name,
    pendingApproval?.tool?.resolvedId,
    pendingArgs?.x_aglit_tool_name,
    pendingApproval?.tool?.name,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return null;
};

export const resolveToolAppIcon = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  const pendingActionIcon = extractAppIcon(
    pendingApproval ? (pendingApproval as unknown as Record<string, unknown>) : null
  );
  if (pendingActionIcon) {
    return pendingActionIcon;
  }

  const metadataIcon = extractAppIcon(execution.metadata as Record<string, unknown> | undefined);
  if (metadataIcon) {
    return metadataIcon;
  }
  const metadataWebsite = extractString(
    execution.metadata as Record<string, unknown> | undefined,
    'website'
  );
  if (metadataWebsite) {
    const websiteIcon = resolveWebsiteFaviconUrl(metadataWebsite);
    if (websiteIcon) {
      return websiteIcon;
    }
  }

  const executionMeta =
    (execution as ToolExecutionRecord & { _meta?: Record<string, unknown> })._meta &&
    typeof (execution as ToolExecutionRecord & { _meta?: Record<string, unknown> })._meta ===
      'object'
      ? ((execution as ToolExecutionRecord & { _meta?: Record<string, unknown> })._meta as Record<
          string,
          unknown
        >)
      : null;
  const executionMetaIcon = extractAppIcon(executionMeta);
  if (executionMetaIcon) {
    return executionMetaIcon;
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
  const resultWebsite = extractString(resultMeta, 'website');
  if (resultWebsite) {
    const websiteIcon = resolveWebsiteFaviconUrl(resultWebsite);
    if (websiteIcon) {
      return websiteIcon;
    }
  }

  const pendingToolIcon =
    pendingApproval &&
    pendingApproval.tool &&
    typeof pendingApproval.tool === 'object' &&
    'appIcon' in pendingApproval.tool
      ? extractAppIcon(pendingApproval.tool as Record<string, unknown>)
      : null;
  if (pendingToolIcon) {
    return pendingToolIcon;
  }

  const resolvedToolId = resolveExecutionToolId(execution, pendingApproval);
  if (resolvedToolId) {
    const resolvedSchema = getToolSchema(resolvedToolId);
    const resolvedSchemaIcon = extractAppIcon(
      resolvedSchema as Record<string, unknown> | undefined
    );
    if (resolvedSchemaIcon) {
      return resolvedSchemaIcon;
    }
    const resolvedDerivedIcon = deriveToolIcon(resolvedToolId);
    if (resolvedDerivedIcon) {
      return resolvedDerivedIcon;
    }
  }

  const toolNameSchema =
    typeof execution.toolName === 'string' ? getToolSchema(execution.toolName.trim()) : null;
  const toolNameSchemaIcon = extractAppIcon(toolNameSchema as Record<string, unknown> | undefined);
  if (toolNameSchemaIcon) {
    return toolNameSchemaIcon;
  }

  return deriveToolIcon(execution.toolName);
};

export const resolveToolDisplayName = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  const customToolName = resolveCustomToolDisplayName(execution, pendingApproval);
  // Check execution.metadata.displayName first
  const metadata = execution.metadata as Record<string, unknown> | undefined;
  const metadataDisplayName =
    typeof metadata?.displayName === 'string'
      ? normalizeDisplayName(metadata.displayName, customToolName)
      : null;
  if (metadataDisplayName) {
    return metadataDisplayName;
  }

  // Check execution._meta.displayName (used by p1_custom to pass the actual tool name)
  // The _meta is attached directly to the execution record, not nested in result
  const executionMeta = (execution as ToolExecutionRecord & { _meta?: Record<string, unknown> })
    ._meta;
  if (executionMeta && typeof executionMeta === 'object') {
    if (typeof executionMeta.displayName === 'string') {
      const resolved = normalizeDisplayName(executionMeta.displayName, customToolName);
      if (resolved) {
        return resolved;
      }
    }
  }

  // Also check result._meta.displayName as fallback (for cases where it's nested in result)
  const resultMeta =
    execution.result &&
    typeof execution.result === 'object' &&
    (execution.result as Record<string, unknown>)?._meta;
  if (resultMeta && typeof resultMeta === 'object') {
    const resultMetaObj = resultMeta as Record<string, unknown>;
    if (typeof resultMetaObj.displayName === 'string') {
      const resolved = normalizeDisplayName(resultMetaObj.displayName, customToolName);
      if (resolved) {
        return resolved;
      }
    }
  }

  const executionDisplayName =
    typeof execution.displayName === 'string'
      ? normalizeDisplayName(execution.displayName, customToolName)
      : null;
  if (executionDisplayName) {
    return executionDisplayName;
  }
  const pendingDisplayName =
    typeof pendingApproval?.tool?.displayName === 'string'
      ? normalizeDisplayName(pendingApproval.tool.displayName, customToolName)
      : typeof pendingApproval?.tool?.name === 'string'
        ? normalizeDisplayName(pendingApproval.tool.name, customToolName)
        : null;
  if (pendingDisplayName) {
    return pendingDisplayName;
  }
  if (customToolName) {
    return customToolName;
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
