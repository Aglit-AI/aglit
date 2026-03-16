import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { createToolPresentation, deriveToolIcon, getToolSchema } from '@aglit-ai/types';

import { normalizeToolIdentifier } from '../toolIdentifiers';
import { getTodoActionFromToolIdentifier, normalizeTodoAction, todoActionLabel } from './todoActions';

export const isTodoToolName = (toolName?: string | null): boolean => {
  const normalized = normalizeToolIdentifier(toolName);
  if (!normalized) {
    return false;
  }
  return (
    normalized === 'p1_todo' ||
    normalized.startsWith('p1_todo_') ||
    normalized === 'p1_system_add_todos' ||
    normalized === 'p1_system_view_todos' ||
    normalized === 'p1_system_mark_todo_done'
  );
};

export const isTaskToolName = (toolName?: string | null): boolean => {
  const normalized = normalizeToolIdentifier(toolName);
  if (!normalized) {
    return false;
  }
  return normalized === 'p1_task' || normalized.startsWith('p1_task_');
};

const resolveLegacyTodoActionLabel = (toolName?: string | null): string | null => {
  const normalized = normalizeToolIdentifier(toolName);
  if (!normalized) {
    return null;
  }
  if (normalized === 'p1_system_add_todos') {
    return 'Add Todos';
  }
  if (normalized === 'p1_system_view_todos') {
    return 'View Todos';
  }
  if (normalized === 'p1_system_mark_todo_done') {
    return 'Mark Todo Done';
  }
  return null;
};

const formatOperationLabel = (operation: string): string => {
  const normalizedOperation = operation.trim().toLowerCase();
  if (normalizedOperation === 'get_recent_photos') {
    return 'View Recent Photos';
  }
  if (
    normalizedOperation === 'get_random_photos_thumbnails' ||
    normalizedOperation === 'get_random_photos'
  ) {
    return 'View Random Photos';
  }
  if (normalizedOperation === 'get_home_background_history') {
    return 'Get Home Backgrounds';
  }

  return operation
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(' ')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
};

type CodeProvider = 'claude' | 'codex' | 'gemini';

const normalizeCodeProvider = (value: unknown): CodeProvider | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === 'claude' || normalized === 'codex' || normalized === 'gemini') {
    return normalized;
  }
  return null;
};

const resolveCodeProviderPresentation = (
  args: Record<string, unknown> | null | undefined
): { actionLabel: string; appIcon: string } | null => {
  const provider = normalizeCodeProvider(args?.provider);
  if (!provider) {
    return null;
  }
  switch (provider) {
    case 'claude':
      return { actionLabel: 'Launch Claude CLI', appIcon: '/claude.png' };
    case 'codex':
      return { actionLabel: 'Launch Codex CLI', appIcon: '/openai-favicon.png' };
    case 'gemini':
      return { actionLabel: 'Launch Gemini CLI', appIcon: '/gemini.png' };
    default: {
      const exhaustiveCheck: never = provider;
      return exhaustiveCheck;
    }
  }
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

const toRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const resolveCustomToolDisplayName = (
  execution: ToolExecutionRecord | null | undefined,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  const executionArgs = toRecord(execution?.arguments);
  if (execution?.toolName === 'p1_custom') {
    const customToolName = executionArgs?.x_aglit_tool_name;
    if (typeof customToolName === 'string' && customToolName.trim().length > 0) {
      return formatCustomToolName(customToolName.trim());
    }
  }

  const pendingArgs = toRecord(pendingApproval?.tool?.arguments);
  if (pendingApproval?.tool?.name === 'p1_custom') {
    const customToolName = pendingArgs?.x_aglit_tool_name;
    if (typeof customToolName === 'string' && customToolName.trim().length > 0) {
      return formatCustomToolName(customToolName.trim());
    }
  }

  return null;
};

const resolveExecutionPresentation = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
) => {
  if (pendingApproval?.status === 'pending' && pendingApproval.tool?.presentation) {
    return pendingApproval.tool.presentation;
  }
  return execution.presentation;
};

export const resolveToolOperationLabel = (execution: ToolExecutionRecord): string | null => {
  const isTodoTool = isTodoToolName(execution.toolName);
  const presentation = execution.presentation;
  if (!isTodoTool && presentation.actionLabel && presentation.actionLabel.trim().length > 0) {
    return presentation.actionLabel.trim();
  }

  const args = toRecord(execution.arguments);
  const legacyTodoLabel = resolveLegacyTodoActionLabel(execution.toolName);
  if (legacyTodoLabel) {
    return legacyTodoLabel;
  }
  if (isTodoTool) {
    const todoActionFromArgs = normalizeTodoAction(args?.action);
    const todoActionFromToolId = getTodoActionFromToolIdentifier(execution.toolName);
    const todoAction = todoActionFromArgs ?? todoActionFromToolId;
    if (todoAction) {
      return todoActionLabel(todoAction);
    }
    if (presentation.actionLabel && presentation.actionLabel.trim().length > 0) {
      return presentation.actionLabel.trim();
    }
  }
  if (!args) {
    return null;
  }

  const normalizedToolName = normalizeToolIdentifier(execution.toolName);
  const normalizedResolvedToolId = normalizeToolIdentifier(execution.presentation?.resolvedToolId);
  if (normalizedToolName === 'p1_code' || normalizedResolvedToolId === 'p1_code') {
    const providerPresentation = resolveCodeProviderPresentation(args);
    if (providerPresentation) {
      return providerPresentation.actionLabel;
    }
  }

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
    return null;
  }

  const operationValue = args.action ?? args.operation ?? args.mode ?? args.command ?? null;
  if (typeof operationValue === 'string' && operationValue.trim().length > 0) {
    return formatOperationLabel(operationValue.trim());
  }

  return null;
};

const shouldPreferCoreToolGlyph = (toolName?: string | null): boolean =>
  isTodoToolName(toolName) || isTaskToolName(toolName);

const resolveExecutionToolId = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): string => {
  const fromPresentation = resolveExecutionPresentation(execution, pendingApproval)?.resolvedToolId;
  if (typeof fromPresentation === 'string' && fromPresentation.trim().length > 0) {
    return normalizeToolIdentifier(fromPresentation) || fromPresentation.trim();
  }

  const args = toRecord(execution.arguments);
  const payload = toRecord(args?.payload);
  const fallbackCandidates = [
    execution.toolName,
    args?.x_aglit_tool_name,
    args?.toolName,
    args?.tool_name,
    args?.toolId,
    args?.tool_id,
    payload?.x_aglit_tool_name,
    payload?.toolName,
    payload?.tool_name,
    payload?.toolId,
    payload?.tool_id,
    pendingApproval?.tool?.name,
  ];
  for (const candidate of fallbackCandidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      const normalized = normalizeToolIdentifier(candidate);
      return normalized || candidate.trim();
    }
  }
  return 'tool';
};

export const resolveToolAppIcon = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  const resolvedToolId = resolveExecutionToolId(execution, pendingApproval);
  const args = toRecord(execution.arguments);
  const pendingArgs = toRecord(pendingApproval?.tool?.arguments);
  const action = typeof args?.action === 'string' ? args.action.trim().toLowerCase() : '';
  const normalizedExecutionToolName = normalizeToolIdentifier(execution.toolName);
  const isUpdateHomeBackgroundAction =
    action === 'update_home_background' ||
    resolvedToolId === 'p1_system_update_home_background' ||
    normalizedExecutionToolName === 'p1_system_update_home_background';
  const isSystemActionContext =
    resolvedToolId === 'p1_system' || resolvedToolId === 'p1_system_update_home_background';
  if (isSystemActionContext && isUpdateHomeBackgroundAction) {
    return '/logo-icon.png';
  }
  if (shouldPreferCoreToolGlyph(resolvedToolId) || shouldPreferCoreToolGlyph(execution.toolName)) {
    return null;
  }

  if (resolvedToolId === 'p1_code' || normalizedExecutionToolName === 'p1_code') {
    const codeProviderPresentation =
      resolveCodeProviderPresentation(args) ?? resolveCodeProviderPresentation(pendingArgs);
    if (codeProviderPresentation) {
      return codeProviderPresentation.appIcon;
    }
  }

  const presentation = resolveExecutionPresentation(execution, pendingApproval);
  if (presentation?.appIcon && presentation.appIcon.trim().length > 0) {
    return presentation.appIcon.trim();
  }

  const schema = getToolSchema(resolvedToolId);
  const schemaRecord = schema as Record<string, unknown> | undefined;
  if (
    schemaRecord?.appIcon &&
    typeof schemaRecord.appIcon === 'string' &&
    schemaRecord.appIcon.trim().length > 0
  ) {
    return schemaRecord.appIcon.trim();
  }

  return deriveToolIcon(resolvedToolId || execution.toolName);
};

export const resolveToolDisplayName = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  const customToolName = resolveCustomToolDisplayName(execution, pendingApproval);
  const presentation = resolveExecutionPresentation(execution, pendingApproval);

  const presentationDisplayName = normalizeDisplayName(presentation?.displayName ?? null, customToolName);
  if (presentationDisplayName) {
    return presentationDisplayName;
  }

  if (customToolName) {
    return customToolName;
  }

  const resolvedToolId = resolveExecutionToolId(execution, pendingApproval);
  const schema = getToolSchema(resolvedToolId);
  if (schema?.displayName && typeof schema.displayName === 'string') {
    return schema.displayName.trim();
  }

  return null;
};

const resolveToolIdForApproval = (execution: ToolExecutionRecord): string => {
  const presentation = execution.presentation;
  if (presentation?.resolvedToolId) {
    return normalizeToolIdentifier(presentation.resolvedToolId);
  }
  return normalizeToolIdentifier(execution.toolName);
};

const resolvePendingToolIdForApproval = (pending: SessionPausedAction): string => {
  if (pending.tool?.presentation?.resolvedToolId) {
    return normalizeToolIdentifier(pending.tool.presentation.resolvedToolId);
  }
  const args = toRecord(pending.tool?.arguments);
  const payload = toRecord(args?.payload);
  const candidates = [
    pending.tool?.name,
    args?.x_aglit_tool_name,
    args?.toolName,
    args?.tool_name,
    args?.toolId,
    args?.tool_id,
    payload?.x_aglit_tool_name,
    payload?.toolName,
    payload?.tool_name,
    payload?.toolId,
    payload?.tool_id,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return normalizeToolIdentifier(candidate);
    }
  }
  return '';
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
  const pendingResolvedId = resolvePendingToolIdForApproval(pending);
  if (pendingResolvedId && executionResolvedId === pendingResolvedId) {
    return true;
  }
  if (pendingResolvedId && executionResolvedId && executionResolvedId !== pendingResolvedId) {
    return false;
  }

  const pendingToolName =
    typeof pending.tool?.name === 'string' ? pending.tool.name.trim().toLowerCase() : '';
  const executionToolName =
    typeof execution.toolName === 'string' ? execution.toolName.trim().toLowerCase() : '';

  const genericGatewayToolNames = new Set([
    'p1_custom',
    'p1_browser',
    'p1_system',
    'p1_terminal',
    'p1_desktop',
    'p1_profile',
    'p1_task',
    'p1_todo',
  ]);
  if (
    pendingToolName &&
    executionToolName &&
    (genericGatewayToolNames.has(pendingToolName) || genericGatewayToolNames.has(executionToolName))
  ) {
    return false;
  }

  if (pendingToolName && executionToolName && executionToolName.includes(pendingToolName)) {
    return true;
  }

  return false;
};

export const ensureToolExecutionPresentation = (
  execution: ToolExecutionRecord,
  fallback?: Partial<ToolExecutionRecord['presentation']>
): ToolExecutionRecord['presentation'] => {
  const current = execution.presentation;
  if (
    current &&
    typeof current.resolvedToolId === 'string' &&
    current.resolvedToolId.trim().length > 0 &&
    typeof current.displayName === 'string' &&
    current.displayName.trim().length > 0
  ) {
    return current;
  }

  return createToolPresentation({
    toolName: execution.toolName,
    resolvedToolId: fallback?.resolvedToolId,
    displayName: fallback?.displayName ?? execution.presentation?.displayName ?? execution.toolName,
    actionLabel: fallback?.actionLabel,
    appIcon: fallback?.appIcon,
    appId: fallback?.appId,
  });
};
