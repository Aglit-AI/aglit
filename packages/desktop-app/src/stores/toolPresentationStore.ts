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

const isGenericApprovalLabel = (value: string | null): boolean => {
  if (!value) {
    return true;
  }
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z]+/g, ' ')
    .trim();
  return (
    normalized === 'tool' ||
    normalized === 'approve' ||
    normalized === 'tool approve' ||
    normalized === 'tool approval'
  );
};

const normalizePresentationToolName = (value: unknown): string | null => {
  const normalized = normalizeToolIdentifier(value);
  if (normalized) {
    return normalized;
  }
  return normalizeOptionalString(value);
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
  const resolvedId =
    normalizeOptionalString(pendingTool.presentation?.resolvedToolId) ??
    normalizePresentationToolName(pendingTool.name);
  if (!resolvedId) {
    return null;
  }
  const schemaDisplayName = normalizeOptionalString(getToolSchema(resolvedId)?.displayName);
  const pendingDisplayName = normalizeOptionalString(pendingTool.presentation?.displayName);
  const displayName =
    pendingDisplayName && !isGenericApprovalLabel(pendingDisplayName)
      ? pendingDisplayName
      : (schemaDisplayName ?? resolvedId);
  const pendingAppIcon =
    normalizeOptionalString(pendingTool.presentation?.appIcon) ??
    normalizeOptionalString(pendingMetadata?.appIcon) ??
    normalizeOptionalString(pendingApprovalRecord?.appIcon);
  const presentation = {
    ...createToolPresentation({
      toolName: pendingTool.name,
      resolvedToolId: resolvedId,
      displayName,
    }),
    ...(pendingTool.presentation ?? {}),
    resolvedToolId: resolvedId,
    displayName,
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

  const todoActionLabel = resolveTodoActionLabel(rawToolName, executionArgs);
  const waitActionLabel = resolveWaitActionLabel(rawToolName, executionArgs);
  const customToolName = resolveCustomToolDisplayName(normalizedExecution, pendingApproval);
  const basePresentation =
    normalizedExecution?.presentation ??
    pendingApproval?.tool?.presentation ??
    createToolPresentation({
      toolName: rawToolName,
      resolvedToolId: rawToolName,
      displayName: customToolName ?? rawToolName,
    });

  const ensuredExecution = normalizedExecution
    ? {
        ...normalizedExecution,
        presentation: ensureToolExecutionPresentation(normalizedExecution, basePresentation),
      }
    : null;

  const presentation = ensuredExecution?.presentation ?? basePresentation;
  const presentedDisplayName = normalizeOptionalString(presentation.displayName);
  const displayName =
    todoActionLabel ??
    customToolName ??
    (pendingApproval && isGenericApprovalLabel(presentedDisplayName)
      ? null
      : presentedDisplayName) ??
    normalizeOptionalString(getToolSchema(rawToolName)?.displayName) ??
    rawToolName;

  const presentedActionLabel = normalizeOptionalString(presentation.actionLabel);
  const operationLabel =
    todoActionLabel ??
    waitActionLabel ??
    (pendingApproval && isGenericApprovalLabel(presentedActionLabel)
      ? null
      : presentedActionLabel) ??
    (() => {
      const action = normalizeOptionalString(executionArgs?.action);
      return action ? formatOperationLabel(action) : null;
    })();

  const actionTitle = operationLabel ?? displayName;
  const label = operationLabel ? actionTitle : displayName;
  const schemaRecord = toRecord(getToolSchema(rawToolName) as unknown);
  const icon = ensuredExecution
    ? resolveToolAppIcon(ensuredExecution, pendingApproval)
    : (presentation.appIcon ?? normalizeOptionalString(schemaRecord?.appIcon));

  const actionGlyph = isWaitSystemAction(rawToolName, executionArgs) ? '⏳' : null;
  const glyph =
    actionGlyph ??
    (icon
      ? null
      : resolveCoreToolPillGlyph(
          rawToolName,
          'h-3.5 w-3.5 shrink-0 text-current',
          normalizeOptionalString(executionArgs?.action)
        ));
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
