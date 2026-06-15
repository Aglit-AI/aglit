import type { ReactNode } from 'react';

import { create } from 'zustand';

import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { createToolPresentation, getToolSchema } from '@aglit-ai/types';

import { resolveCoreToolPillGlyph } from '../components/chat/shared/ToolPillGlyph';
import {
  doesExecutionMatchPendingApproval,
  ensureToolExecutionPresentation,
  isTaskToolName,
  isTodoToolName,
  resolveToolAppIcon,
} from '../components/chat/shared/toolPresentationModel';
import {
  getTodoActionFromToolIdentifier,
  normalizeTodoAction,
  todoActionLabel as formatTodoActionLabel,
} from '../components/chat/shared/todoActions';
import {
  resolvePendingApprovalRequest,
  resolvePendingToolReason,
  resolveToolReason,
} from '../components/chat/utils/toolReason';
import { normalizeToolIdentifier } from '../components/chat/toolIdentifiers';

export interface ToolPresentationModel {
  execution: ToolExecutionRecord | null;
  rawToolName: string;
  displayName: string;
  operationLabel: string | null;
  actionTitle: string;
  label: string;
  icon: string | null;
  glyph: ReactNode | null;
  approvalRequest: string | null;
  reason: string | null;
}

interface ToolPresentationStore {
  buildExecutionFromPendingApproval: (
    pendingApproval: SessionPausedAction | null | undefined
  ) => ToolExecutionRecord | null;
  resolvePresentation: (params: {
    execution?: ToolExecutionRecord | null;
    pendingApproval?: SessionPausedAction | null;
  }) => ToolPresentationModel;
  matchesPendingApproval: (
    execution: ToolExecutionRecord,
    pendingApproval: SessionPausedAction | null | undefined
  ) => boolean;
}

const ACTION_PRESENTATION_EXTENSION = 'x_aglit_ai_action_presentation';

type ToolActionPresentation = {
  displayName?: string;
  actionLabel?: string;
  appIcon?: string;
  resolvedToolId?: string;
};

const toRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const normalizeOptionalString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const normalizePresentationToolName = (value: unknown): string | null => {
  const normalized = normalizeToolIdentifier(value);
  if (normalized) {
    return normalized;
  }
  return normalizeOptionalString(value);
};

const getCaseInsensitiveRecordValue = (
  record: Record<string, unknown> | null,
  key: string | null
): unknown => {
  if (!record || !key) {
    return undefined;
  }
  const normalizedKey = key.trim().toLowerCase();
  for (const [entryKey, entryValue] of Object.entries(record)) {
    if (entryKey.trim().toLowerCase() === normalizedKey) {
      return entryValue;
    }
  }
  return undefined;
};

const getClientPlatformKey = (): 'darwin' | 'win32' | 'linux' => {
  if (typeof navigator !== 'undefined') {
    const platform = navigator.platform.toLowerCase();
    if (platform.includes('mac')) {
      return 'darwin';
    }
    if (platform.includes('win')) {
      return 'win32';
    }
  }
  return 'linux';
};

const coerceActionPresentation = (value: unknown): ToolActionPresentation | null => {
  const record = toRecord(value);
  if (!record) {
    return null;
  }
  const displayName = normalizeOptionalString(record.displayName);
  const actionLabel = normalizeOptionalString(record.actionLabel);
  const appIcon = normalizeOptionalString(record.appIcon);
  const resolvedToolId = normalizeOptionalString(record.resolvedToolId);
  if (!displayName && !actionLabel && !appIcon && !resolvedToolId) {
    return null;
  }
  return {
    ...(displayName ? { displayName } : {}),
    ...(actionLabel ? { actionLabel } : {}),
    ...(appIcon ? { appIcon } : {}),
    ...(resolvedToolId ? { resolvedToolId } : {}),
  };
};

const resolveSchemaActionPresentation = (
  toolName: string,
  args: Record<string, unknown> | null | undefined
): ToolActionPresentation | null => {
  const action = normalizeOptionalString(args?.action);
  if (!action) {
    return null;
  }
  const actionSchema = toRecord(getToolSchema(toolName)?.inputSchema?.properties?.action);
  const presentationMap = toRecord(actionSchema?.[ACTION_PRESENTATION_EXTENSION]);
  const actionEntry = getCaseInsensitiveRecordValue(presentationMap, action);
  const actionRecord = toRecord(actionEntry);
  if (!actionRecord) {
    return null;
  }
  const platformKey = getClientPlatformKey();
  const platformEntry =
    getCaseInsensitiveRecordValue(actionRecord, platformKey) ??
    getCaseInsensitiveRecordValue(actionRecord, 'default') ??
    getCaseInsensitiveRecordValue(actionRecord, 'all');
  return coerceActionPresentation(platformEntry) ?? coerceActionPresentation(actionRecord);
};

const formatOperationLabel = (operation: string): string => {
  const normalizedOperation = operation.trim().toLowerCase();
  if (normalizedOperation === 'get_recent_photos') {
    return 'View Recent Photos';
  }
  if (normalizedOperation === 'get_random_photos') {
    return 'View Random Photos';
  }
  if (normalizedOperation === 'get_home_background_history') {
    return 'Get Home Backgrounds';
  }
  return operation
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(' ')
    .filter(Boolean)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
};

const resolveTodoActionLabel = (
  toolName: string,
  args: Record<string, unknown> | null | undefined
): string | null => {
  const normalizedToolName = toolName.trim().toLowerCase();
  if (normalizedToolName === 'p1_system_add_todos') {
    return 'Add Todos';
  }
  if (normalizedToolName === 'p1_system_view_todos') {
    return 'View Todos';
  }
  if (normalizedToolName === 'p1_system_mark_todo_done') {
    return 'Mark Todo Done';
  }
  if (!(normalizedToolName === 'p1_todo' || normalizedToolName.startsWith('p1_todo_'))) {
    return null;
  }
  const todoAction = normalizeTodoAction(args?.action) ?? getTodoActionFromToolIdentifier(toolName);
  if (todoAction) {
    return formatTodoActionLabel(todoAction);
  }
  return null;
};

const isWaitSystemAction = (
  toolName: string,
  args: Record<string, unknown> | null | undefined
): boolean => {
  const normalizedToolName = toolName.trim().toLowerCase();
  const action = normalizeOptionalString(args?.action)?.toLowerCase();
  if (
    normalizedToolName === 'p1_system_wait' ||
    normalizedToolName === 'p1_system_wait_for_message'
  ) {
    return true;
  }
  if (normalizedToolName === 'p1_system') {
    return action === 'wait' || action === 'wait_for_message';
  }
  return false;
};

const resolveWaitActionLabel = (
  toolName: string,
  args: Record<string, unknown> | null | undefined
): string | null => {
  if (!isWaitSystemAction(toolName, args)) {
    return null;
  }

  const normalizedToolName = toolName.trim().toLowerCase();
  const action = normalizeOptionalString(args?.action)?.toLowerCase();
  const isWaitForMessageAction =
    normalizedToolName === 'p1_system_wait_for_message' || action === 'wait_for_message';
  if (isWaitForMessageAction) {
    return null;
  }

  const rawSeconds = Number(args?.seconds);
  if (!Number.isFinite(rawSeconds) || rawSeconds <= 0) {
    return null;
  }

  const normalizedSeconds = Math.round(rawSeconds * 10) / 10;
  const secondsLabel = Number.isInteger(normalizedSeconds)
    ? String(Math.trunc(normalizedSeconds))
    : String(normalizedSeconds);
  return `Wait ${secondsLabel} secs`;
};

const isViewAction = (
  toolName: string,
  args: Record<string, unknown> | null | undefined
): boolean => {
  const action = normalizeOptionalString(args?.action)?.toLowerCase();
  if (action !== 'view') {
    return false;
  }
  if (isTodoToolName(toolName) || isTaskToolName(toolName)) {
    return false;
  }
  return true;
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

const resolveCustomToolDisplayName = (
  execution: ToolExecutionRecord | null | undefined,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  const executionArgs = toRecord(execution?.arguments);
  if (execution?.toolName === 'p1_custom') {
    const customToolName = normalizeOptionalString(executionArgs?.x_aglit_tool_name);
    if (customToolName) {
      return formatCustomToolName(customToolName);
    }
  }
  const pendingArgs = toRecord(pendingApproval?.tool?.arguments);
  if (pendingApproval?.tool?.name === 'p1_custom') {
    const customToolName = normalizeOptionalString(pendingArgs?.x_aglit_tool_name);
    if (customToolName) {
      return formatCustomToolName(customToolName);
    }
  }
  return null;
};

export const buildExecutionFromPendingApprovalModel = (
  pendingApproval: SessionPausedAction | null | undefined
): ToolExecutionRecord | null => {
  if (!pendingApproval?.tool) {
    return null;
  }

  const pendingToolRecord = pendingApproval.tool as Record<string, unknown>;
  const pendingMetadata =
    pendingToolRecord.metadata && typeof pendingToolRecord.metadata === 'object'
      ? (pendingToolRecord.metadata as Record<string, unknown>)
      : undefined;
  const pendingApprovalRecord = toRecord(pendingApproval);
  const pendingTool = pendingApproval.tool;
  const pendingSessionId =
    normalizeOptionalString(pendingApproval.sessionId) ??
    normalizeOptionalString(pendingMetadata?.sessionId);
  const resolvedId = normalizeOptionalString(pendingTool.presentation?.resolvedToolId);
  const displayName = normalizeOptionalString(pendingTool.presentation?.displayName);
  if (!resolvedId || !displayName) {
    return null;
  }
  const pendingAppIcon =
    normalizeOptionalString(pendingTool.presentation?.appIcon) ??
    normalizeOptionalString(pendingMetadata?.appIcon) ??
    normalizeOptionalString(pendingApprovalRecord?.appIcon);
  const presentation = {
    ...pendingTool.presentation,
    ...(pendingAppIcon ? { appIcon: pendingAppIcon } : {}),
  };

  return {
    id: pendingApproval.id,
    toolName: pendingTool.name,
    toolId: resolvedId,
    presentation,
    arguments: pendingTool.arguments ?? {},
    result: null,
    isError: false,
    filePath: pendingSessionId ?? '',
    metadata: {
      ...(pendingApproval.tool.metadata ?? {}),
      ...(pendingMetadata ?? {}),
      ...(pendingAppIcon ? { appIcon: pendingAppIcon } : {}),
      ...(pendingSessionId ? { sessionId: pendingSessionId } : {}),
      agentId: pendingApproval.agentId,
    },
    _meta: pendingToolRecord._meta,
    timestamp: pendingApproval.createdAt,
    approvalStatus: pendingApproval.status,
    requiresApproval: true,
  } as unknown as ToolExecutionRecord;
};

export const resolveToolPresentationModel = ({
  execution,
  pendingApproval,
}: {
  execution?: ToolExecutionRecord | null;
  pendingApproval?: SessionPausedAction | null;
}): ToolPresentationModel => {
  const normalizedExecution = execution ?? buildExecutionFromPendingApprovalModel(pendingApproval);
  const executionArgs = toRecord(normalizedExecution?.arguments);

  const rawToolName =
    normalizePresentationToolName(normalizedExecution?.presentation?.resolvedToolId) ??
    normalizePresentationToolName(normalizedExecution?.toolId) ??
    normalizePresentationToolName(normalizedExecution?.toolName) ??
    normalizePresentationToolName(pendingApproval?.tool?.presentation?.resolvedToolId) ??
    normalizePresentationToolName(pendingApproval?.tool?.name) ??
    'Tool';

  const schemaActionPresentation = resolveSchemaActionPresentation(rawToolName, executionArgs);
  const todoActionLabel = resolveTodoActionLabel(rawToolName, executionArgs);
  const waitActionLabel = resolveWaitActionLabel(rawToolName, executionArgs);
  const customToolName = resolveCustomToolDisplayName(normalizedExecution, pendingApproval);
  const basePresentation =
    normalizedExecution?.presentation ??
    pendingApproval?.tool?.presentation ??
    createToolPresentation({
      toolName: rawToolName,
      resolvedToolId: schemaActionPresentation?.resolvedToolId ?? rawToolName,
      displayName: customToolName ?? schemaActionPresentation?.displayName ?? rawToolName,
      actionLabel: schemaActionPresentation?.actionLabel,
      appIcon: schemaActionPresentation?.appIcon,
    });

  const ensuredExecution = normalizedExecution
    ? {
        ...normalizedExecution,
        presentation: ensureToolExecutionPresentation(normalizedExecution, basePresentation),
      }
    : null;

  const presentation = ensuredExecution?.presentation ?? basePresentation;
  const displayName =
    todoActionLabel ??
    customToolName ??
    presentation.displayName ??
    schemaActionPresentation?.displayName ??
    getToolSchema(rawToolName)?.displayName?.trim() ??
    rawToolName;

  const operationLabel =
    todoActionLabel ??
    waitActionLabel ??
    presentation.actionLabel ??
    schemaActionPresentation?.actionLabel ??
    (() => {
      const action = normalizeOptionalString(executionArgs?.action);
      return action ? formatOperationLabel(action) : null;
    })();

  const actionTitle = operationLabel ?? displayName;
  const label = operationLabel ? actionTitle : displayName;
  const schemaRecord = toRecord(getToolSchema(rawToolName) as unknown);
  const icon = ensuredExecution
    ? resolveToolAppIcon(ensuredExecution, pendingApproval)
    : (presentation.appIcon ??
      schemaActionPresentation?.appIcon ??
      normalizeOptionalString(schemaRecord?.appIcon));

  const actionGlyph = isWaitSystemAction(rawToolName, executionArgs)
    ? '⏳'
    : isViewAction(rawToolName, executionArgs)
      ? '👀'
      : null;
  const glyph =
    actionGlyph ??
    (icon ? null : resolveCoreToolPillGlyph(rawToolName, 'h-3.5 w-3.5 shrink-0 text-current'));
  const approvalRequest = pendingApproval ? resolvePendingApprovalRequest(pendingApproval) : null;
  const reason = pendingApproval
    ? resolvePendingToolReason(pendingApproval)
    : ensuredExecution
      ? resolveToolReason(ensuredExecution)
      : null;

  return {
    execution: ensuredExecution,
    rawToolName,
    displayName,
    operationLabel,
    actionTitle,
    label,
    icon,
    glyph,
    approvalRequest,
    reason,
  };
};

export const useToolPresentationStore = create<ToolPresentationStore>(() => ({
  buildExecutionFromPendingApproval: buildExecutionFromPendingApprovalModel,
  resolvePresentation: resolveToolPresentationModel,
  matchesPendingApproval: doesExecutionMatchPendingApproval,
}));
