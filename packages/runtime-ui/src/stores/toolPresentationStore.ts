import type { ReactNode } from 'react';

import {
  type SessionPausedAction,
  type ToolExecutionRecord,
  type ToolPresentation,
  createToolPresentation,
  getToolActionInputSchema,
} from '@aglit-ai/types';
import { create } from 'zustand';

import { doesExecutionMatchPendingApproval } from '../components/chat/shared/toolPresentationModel';
import {
  resolvePendingApprovalRequest,
  resolvePendingToolReason,
  resolveToolReason,
} from '../components/chat/utils/toolReason';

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

const normalizeOptionalString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const resolveCanonicalSchemaActionLabel = (toolName: string, args: unknown): string | null => {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return null;
  }
  const action = normalizeOptionalString((args as Record<string, unknown>).action);
  if (!action) {
    return null;
  }
  const schema = getToolActionInputSchema(toolName, action) as
    | {
        properties?: {
          action?: {
            x_aglit_ai_action_presentation?: Record<string, { actionLabel?: unknown }>;
          };
        };
      }
    | undefined;
  return normalizeOptionalString(
    schema?.properties?.action?.x_aglit_ai_action_presentation?.[action]?.actionLabel
  );
};

/**
 * Persisted sessions created before ToolPresentation became required can still
 * contain sparse execution records. Keep that compatibility conversion at the
 * presentation boundary so one malformed historical record cannot take down
 * the whole chat timeline.
 */
const normalizePresentation = (
  presentation: ToolPresentation | null | undefined,
  fallbackToolName?: unknown,
  metadata?: Record<string, unknown> | null
): ToolPresentation => {
  const resolvedToolId = normalizeOptionalString(presentation?.resolvedToolId);
  const displayName = normalizeOptionalString(presentation?.displayName);
  return createToolPresentation({
    toolName: fallbackToolName,
    resolvedToolId: resolvedToolId ?? metadata?.resolvedToolId,
    displayName: displayName ?? metadata?.displayName,
    actionLabel: presentation?.actionLabel ?? metadata?.actionLabel,
    appIcon: presentation?.appIcon ?? metadata?.appIcon,
    appId: presentation?.appId ?? metadata?.appId,
    previewKind: presentation?.previewKind ?? metadata?.previewKind,
    nativeToolName: metadata?.nativeToolName,
  });
};

export const buildExecutionFromPendingApprovalModel = (
  pendingApproval: SessionPausedAction | null | undefined
): ToolExecutionRecord | null => {
  if (!pendingApproval?.tool) {
    return null;
  }

  const pendingTool = pendingApproval.tool;
  const pendingMetadata =
    pendingTool.metadata && typeof pendingTool.metadata === 'object'
      ? (pendingTool.metadata as Record<string, unknown>)
      : {};
  const presentation = normalizePresentation(pendingTool.presentation, pendingTool.name, pendingMetadata);
  const pendingSessionId =
    normalizeOptionalString(pendingApproval.sessionId) ??
    normalizeOptionalString(pendingMetadata.sessionId) ??
    '';

  return {
    id: pendingApproval.id,
    toolName: pendingTool.name,
    toolId: presentation.resolvedToolId,
    presentation,
    arguments: pendingTool.arguments ?? {},
    result: null,
    isError: false,
    filePath: pendingSessionId,
    metadata: {
      ...pendingMetadata,
      ...(pendingSessionId ? { sessionId: pendingSessionId } : {}),
      employeeId: pendingApproval.employeeId,
    },
    timestamp: pendingApproval.createdAt,
    approvalStatus: pendingApproval.status,
    requiresApproval: true,
  } as ToolExecutionRecord;
};

export const resolveToolPresentationModel = ({
  execution,
  pendingApproval,
}: {
  execution?: ToolExecutionRecord | null;
  pendingApproval?: SessionPausedAction | null;
}): ToolPresentationModel => {
  const normalizedExecution = execution ?? buildExecutionFromPendingApprovalModel(pendingApproval);
  if (!normalizedExecution) {
    throw new Error('Tool presentation requires an execution or pending approval');
  }

  const presentation = normalizePresentation(
    normalizedExecution.presentation,
    normalizedExecution.toolId ?? normalizedExecution.toolName,
    normalizedExecution.metadata
  );
  const rawToolName = presentation.resolvedToolId.trim();
  const displayName = presentation.displayName.trim();
  const persistedActionLabel = normalizeOptionalString(presentation.actionLabel);
  const icon = normalizeOptionalString(presentation.appIcon);
  const approvalRequest = pendingApproval
    ? resolvePendingApprovalRequest(pendingApproval)
    : normalizeOptionalString(normalizedExecution.arguments?.x_aglit_ai_approval_request);
  const reason = pendingApproval
    ? resolvePendingToolReason(pendingApproval)
    : resolveToolReason(normalizedExecution);
  const canonicalSchemaActionLabel = resolveCanonicalSchemaActionLabel(
    rawToolName,
    normalizedExecution.arguments
  );
  const operationLabel =
    persistedActionLabel &&
    reason &&
    persistedActionLabel.toLowerCase() === reason.trim().toLowerCase()
      ? canonicalSchemaActionLabel
      : (persistedActionLabel ?? canonicalSchemaActionLabel);
  const actionTitle = operationLabel ?? displayName;

  return {
    execution: normalizedExecution,
    rawToolName,
    displayName,
    operationLabel,
    actionTitle,
    label: actionTitle,
    icon,
    glyph: null,
    approvalRequest,
    reason,
  };
};

export const useToolPresentationStore = create<ToolPresentationStore>(() => ({
  buildExecutionFromPendingApproval: buildExecutionFromPendingApprovalModel,
  resolvePresentation: resolveToolPresentationModel,
  matchesPendingApproval: doesExecutionMatchPendingApproval,
}));
