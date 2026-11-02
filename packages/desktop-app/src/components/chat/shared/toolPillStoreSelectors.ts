import React from 'react';

import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';

import {
  useToolPresentationStore,
  type ToolPresentationModel,
} from '../../../stores/toolPresentationStore';
import { normalizeToolIdentifier } from '../toolIdentifiers';

const TOOL_ICON_DEBUG_SESSION_ID = 'ae1becf4-bad7-471f-8fbb-2e02faebffd9';

const toRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const resolveSessionIdForDebug = (
  tool: ToolExecutionRecord,
  pendingToolApproval?: SessionPausedAction | null
): string | null => {
  const toolMetadata = toRecord(tool.metadata);
  const pendingMetadata = toRecord(pendingToolApproval?.tool?.metadata);
  const candidates: unknown[] = [
    toolMetadata?.sessionId,
    pendingToolApproval?.sessionId,
    pendingMetadata?.sessionId,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return null;
};

const isPhotosToolForDebug = (value: unknown): boolean => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return false;
  }
  const normalized = normalizeToolIdentifier(value);
  return normalized === 'p1_photos' || normalized.startsWith('p1_photos_');
};

export type UseToolPillStoreModelParams = {
  tool: ToolExecutionRecord;
  pendingToolApproval?: SessionPausedAction | null;
  executeToolsChildren?: ToolExecutionRecord[];
};

export type ToolPillBatchIconItem = {
  key: string;
  presentation: Pick<ToolPresentationModel, 'glyph' | 'icon'>;
};

export type ToolPillStoreModel = {
  primaryTool: ToolExecutionRecord;
  presentation: ToolPresentationModel;
  executeToolsChildren: ToolExecutionRecord[];
  isExecuteToolsGroup: boolean;
  isPendingApproval: boolean;
  batchIconItems: ToolPillBatchIconItem[];
};

export const useToolPillStoreModel = ({
  tool,
  pendingToolApproval,
  executeToolsChildren = [],
}: UseToolPillStoreModelParams): ToolPillStoreModel => {
  const resolvePresentation = useToolPresentationStore(state => state.resolvePresentation);
  const matchesPendingApproval = useToolPresentationStore(state => state.matchesPendingApproval);

  return React.useMemo(() => {
    const normalizedExecutionToolId = normalizeToolIdentifier(
      String(tool.toolId || tool.toolName || '')
    );
    const normalizedPendingToolId = normalizeToolIdentifier(
      pendingToolApproval?.tool?.presentation?.resolvedToolId ??
        pendingToolApproval?.tool?.name ??
        ''
    );
    const isPendingApproval = matchesPendingApproval(tool, pendingToolApproval);
    const usePendingBrowserContext =
      normalizedExecutionToolId === 'p1_browser' &&
      normalizedPendingToolId === 'p1_browser' &&
      pendingToolApproval?.status === 'pending';
    const pendingContextForDisplay =
      isPendingApproval || usePendingBrowserContext ? (pendingToolApproval ?? null) : null;

    const singleVisibleExecuteToolsChild =
      executeToolsChildren.length === 1 ? executeToolsChildren[0] : null;
    const primaryTool = singleVisibleExecuteToolsChild ?? tool;
    const presentation = resolvePresentation({
      execution: primaryTool,
      pendingApproval: singleVisibleExecuteToolsChild ? null : pendingContextForDisplay,
    });
    const isExecuteToolsGroup = executeToolsChildren.length > 1;
    const batchIconItems = isExecuteToolsGroup
      ? executeToolsChildren.map((childTool, childIdx) => ({
          key: `${tool.toolUseId || tool.id || tool.toolName || 'tool'}-${childTool.id || childTool.toolName || childIdx}-${childIdx}`,
          presentation: resolvePresentation({ execution: childTool }),
        }))
      : [];

    const debugSessionId = resolveSessionIdForDebug(tool, pendingToolApproval);
    const shouldDebug =
      debugSessionId === TOOL_ICON_DEBUG_SESSION_ID &&
      (isPhotosToolForDebug(primaryTool.toolName) ||
        isPhotosToolForDebug(primaryTool.toolId) ||
        isPhotosToolForDebug(pendingToolApproval?.tool?.name));
    if (shouldDebug) {
      // eslint-disable-next-line no-console
      console.warn('[ToolIconDebug] useToolPillStoreModel presentation snapshot', {
        sessionId: debugSessionId,
        toolExecutionId: primaryTool.id,
        primaryToolName: primaryTool.toolName,
        primaryToolId: primaryTool.toolId,
        isExecuteToolsGroup,
        executeToolsChildrenCount: executeToolsChildren.length,
        pendingApprovalId: pendingToolApproval?.id ?? null,
        presentation: {
          label: presentation.label,
          displayName: presentation.displayName,
          operationLabel: presentation.operationLabel,
          icon: presentation.icon,
          glyph: presentation.glyph ? 'present' : null,
        },
        childIcons: batchIconItems.map(item => ({
          key: item.key,
          icon: item.presentation.icon,
          hasGlyph: Boolean(item.presentation.glyph),
        })),
      });
    }

    return {
      primaryTool,
      presentation,
      executeToolsChildren,
      isExecuteToolsGroup,
      isPendingApproval,
      batchIconItems,
    };
  }, [
    executeToolsChildren,
    matchesPendingApproval,
    pendingToolApproval,
    resolvePresentation,
    tool,
  ]);
};
