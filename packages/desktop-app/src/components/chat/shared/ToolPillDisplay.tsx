import React from 'react';

import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';

import { useToolPresentationStore, type ToolPresentationModel } from '../../../stores/toolPresentationStore';
import { normalizeToolIdentifier } from '../toolIdentifiers';
import { ExecuteToolsBatchIcons } from './ExecuteToolsBatchIcons';
import { ToolIcon } from './ToolIcon';
import { ToolTitle } from './ToolTitle';

type UseToolPillDisplayModelParams = {
  tool: ToolExecutionRecord;
  pendingToolApproval?: SessionPausedAction | null;
  executeToolsChildren?: ToolExecutionRecord[];
};

export type ToolPillDisplayModel = {
  primaryTool: ToolExecutionRecord;
  presentation: ToolPresentationModel;
  executeToolsChildren: ToolExecutionRecord[];
  isExecuteToolsGroup: boolean;
};

export const useToolPillDisplayModel = ({
  tool,
  pendingToolApproval,
  executeToolsChildren = [],
}: UseToolPillDisplayModelParams): ToolPillDisplayModel => {
  const normalizedExecutionToolId = normalizeToolIdentifier(String(tool.toolId || tool.toolName || ''));
  const normalizedPendingToolId = normalizeToolIdentifier(
    pendingToolApproval?.tool?.resolvedId ?? pendingToolApproval?.tool?.name ?? ''
  );
  const matchesPendingApproval = useToolPresentationStore(
    state => state.matchesPendingApproval
  );
  const resolvePresentation = useToolPresentationStore(state => state.resolvePresentation);

  const isPendingApproval = matchesPendingApproval(tool, pendingToolApproval);
  const usePendingBrowserContext =
    normalizedExecutionToolId === 'p1_browser' &&
    normalizedPendingToolId === 'p1_browser' &&
    pendingToolApproval?.status === 'pending';
  const pendingContextForDisplay =
    isPendingApproval || usePendingBrowserContext ? pendingToolApproval : null;

  const singleVisibleExecuteToolsChild =
    executeToolsChildren.length === 1 ? executeToolsChildren[0] : null;

  const presentation = React.useMemo(
    () =>
      resolvePresentation({
        execution: singleVisibleExecuteToolsChild ?? tool,
        pendingApproval: singleVisibleExecuteToolsChild ? null : pendingContextForDisplay,
      }),
    [pendingContextForDisplay, resolvePresentation, singleVisibleExecuteToolsChild, tool]
  );
  const isExecuteToolsGroup = executeToolsChildren.length > 1;

  return {
    primaryTool: singleVisibleExecuteToolsChild ?? tool,
    presentation,
    executeToolsChildren,
    isExecuteToolsGroup,
  };
};

type ToolPillDisplayProps = UseToolPillDisplayModelParams & {
  maxLabelLength?: number;
};

export const ToolPillDisplay: React.FC<ToolPillDisplayProps> = ({
  tool,
  pendingToolApproval,
  executeToolsChildren = [],
  maxLabelLength = 32,
}) => {
  const resolvePresentation = useToolPresentationStore(state => state.resolvePresentation);
  const { presentation, executeToolsChildren: groupedChildren, isExecuteToolsGroup } =
    useToolPillDisplayModel({
      tool,
      pendingToolApproval,
      executeToolsChildren,
    });

  return (
    <>
      {isExecuteToolsGroup ? (
        <ExecuteToolsBatchIcons
          items={groupedChildren.map((childTool, childIdx) => {
            const childPresentation = resolvePresentation({ execution: childTool });
            return {
              key: `${tool.toolUseId || tool.id || tool.toolName || 'tool'}-${childTool.id || childTool.toolName || childIdx}-${childIdx}`,
              presentation: childPresentation,
            };
          })}
          totalCount={groupedChildren.length}
          overflowClassName="ml-1 text-[10px] text-cyan-200"
        />
      ) : (
        <ToolIcon presentation={presentation} iconClassName="rounded-sm" />
      )}
      {isExecuteToolsGroup ? (
        <span className="font-medium">
          {groupedChildren.length} tool{groupedChildren.length === 1 ? '' : 's'}
        </span>
      ) : (
        <ToolTitle presentation={presentation} maxLength={maxLabelLength} />
      )}
    </>
  );
};
