import type { ReactNode } from 'react';

import {
  type SessionPausedAction,
  type ToolExecutionRecord,
  type ToolPresentation,
  createToolPresentation,
  getToolActionInputSchema,
  getToolSchema,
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

const resolveLegacyContextualPresentation = ({
  rawToolName,
  displayName,
  actionLabel,
}: {
  rawToolName: string;
  displayName: string;
  actionLabel: string | null;
}): { displayName: string; actionLabel: string | null } => {
  const canonicalDisplayName = normalizeOptionalString(getToolSchema(rawToolName)?.displayName);
  if (!canonicalDisplayName || !actionLabel || canonicalDisplayName === displayName) {
    return { displayName, actionLabel };
  }

  const contextualSuffix = ` in ${displayName}`;
  if (!actionLabel.toLowerCase().endsWith(contextualSuffix.toLowerCase())) {
    return { displayName, actionLabel };
  }

  const canonicalActionLabel = normalizeOptionalString(
    actionLabel.slice(0, -contextualSuffix.length)
  );
  if (!canonicalActionLabel) {
    return { displayName, actionLabel };
  }

  return {
    displayName: canonicalDisplayName,
    actionLabel: canonicalActionLabel,
  };
};

/**
 * Persisted sessions created before ToolPresentation became required can still
 * contain sparse execution records. Keep that compatibility conversion at the
 * presentation boundary so one malformed historical record cannot take down
 * the whole chat timeline.
 */
const normalizePresentation = (
  presentation: ToolPresentation | null | undefined,
  fallbackToolName?: unknown
): ToolPresentation => {
  const resolvedToolId = normalizeOptionalString(presentation?.resolvedToolId);
  const displayName = normalizeOptionalString(presentation?.displayName);
  if (presentation && resolvedToolId && displayName) {
    return presentation;
  }

  return createToolPresentation({
    toolName: fallbackToolName,
    resolvedToolId,
    displayName,
    actionLabel: presentation?.actionLabel,
    appIcon: presentation?.appIcon,
    appId: presentation?.appId,
  });
};

export const buildExecutionFromPendingApprovalModel = (
  pendingApproval: SessionPausedAction | null | undefined
): ToolExecutionRecord | null => {
  if (!pendingApproval?.tool) {
    return null;
  }

  const pendingTool = pendingApproval.tool;
  const presentation = normalizePresentation(pendingTool.presentation, pendingTool.name);
  const pendingMetadata =
    pendingTool.metadata && typeof pendingTool.metadata === 'object'
      ? (pendingTool.metadata as Record<string, unknown>)
      : {};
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
      agentId: pendingApproval.agentId,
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
    normalizedExecution.toolId ?? normalizedExecution.toolName
  );
  const rawToolName = presentation.resolvedToolId.trim();
  const legacyCompatiblePresentation = resolveLegacyContextualPresentation({
    rawToolName,
    displayName: presentation.displayName.trim(),
    actionLabel: normalizeOptionalString(presentation.actionLabel),
  });
  const displayName = legacyCompatiblePresentation.displayName;
  const persistedActionLabel = legacyCompatiblePresentation.actionLabel;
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
