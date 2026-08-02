import React from 'react';

import { ExecuteToolsBatchIcons } from './ExecuteToolsBatchIcons';
import { ToolIcon } from './ToolIcon';
import { sanitizeToolPillIconSrc } from './ToolPillIcon';
import { ToolTitle } from './ToolTitle';
import {
  type ToolPillStoreModel,
  type UseToolPillStoreModelParams,
  useToolPillStoreModel,
} from './toolPillStoreSelectors';

const TOOL_ICON_DEBUG_SESSION_ID = 'ae1becf4-bad7-471f-8fbb-2e02faebffd9';

const toRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

type ToolPillDisplayBaseProps = {
  model: ToolPillStoreModel;
  maxLabelLength?: number;
  isPending?: boolean;
};

const ToolPillDisplayBase: React.FC<ToolPillDisplayBaseProps> = ({
  model,
  maxLabelLength = 32,
  isPending = false,
}) => {
  const primaryMetadata = toRecord(model.primaryTool.metadata);
  const sessionIdCandidate =
    typeof primaryMetadata?.sessionId === 'string' ? primaryMetadata.sessionId.trim() : '';
  const normalizedToolName = String(
    model.primaryTool.toolId || model.primaryTool.toolName || ''
  ).toLowerCase();
  const isPhotosTool = normalizedToolName.includes('p1_photos');
  if (sessionIdCandidate === TOOL_ICON_DEBUG_SESSION_ID && isPhotosTool) {
    // eslint-disable-next-line no-console
    console.warn('[ToolIconDebug] ToolPillDisplay render snapshot', {
      sessionId: sessionIdCandidate,
      toolExecutionId: model.primaryTool.id,
      toolName: model.primaryTool.toolName,
      toolId: model.primaryTool.toolId,
      presentationIcon: model.presentation.icon,
      sanitizedIcon: sanitizeToolPillIconSrc(model.presentation.icon),
      hasGlyph: Boolean(model.presentation.glyph),
      label: model.presentation.label,
      displayName: model.presentation.displayName,
      operationLabel: model.presentation.operationLabel,
      isExecuteToolsGroup: model.isExecuteToolsGroup,
    });
  }

  return (
    <>
      {model.isExecuteToolsGroup ? (
        <ExecuteToolsBatchIcons
          items={model.batchIconItems}
          totalCount={model.batchIconItems.length}
          overflowClassName="ml-1 text-[10px] text-cyan-200"
        />
      ) : (
        <ToolIcon presentation={model.presentation} iconClassName="rounded-sm" />
      )}
      {model.isExecuteToolsGroup ? (
        <span className="font-medium">
          {model.executeToolsChildren.length} tool
          {model.executeToolsChildren.length === 1 ? '' : 's'}
        </span>
      ) : (
        <ToolTitle
          presentation={model.presentation}
          maxLength={maxLabelLength}
          isPending={isPending}
        />
      )}
    </>
  );
};

type ConnectedToolPillDisplayProps = UseToolPillStoreModelParams & {
  maxLabelLength?: number;
  isPending?: boolean;
};

const ConnectedToolPillDisplay: React.FC<ConnectedToolPillDisplayProps> = ({
  tool,
  pendingToolApproval,
  executeToolsChildren = [],
  maxLabelLength = 32,
  isPending = false,
}) => {
  const model = useToolPillStoreModel({
    tool,
    pendingToolApproval,
    executeToolsChildren,
  });

  return (
    <ToolPillDisplayBase model={model} maxLabelLength={maxLabelLength} isPending={isPending} />
  );
};

type ToolPillDisplayProps =
  | (ConnectedToolPillDisplayProps & { model?: never })
  | (ToolPillDisplayBaseProps & {
      tool?: never;
      pendingToolApproval?: never;
      executeToolsChildren?: never;
    });

export const ToolPillDisplay: React.FC<ToolPillDisplayProps> = props => {
  if ('model' in props && props.model) {
    return (
      <ToolPillDisplayBase
        model={props.model}
        maxLabelLength={props.maxLabelLength}
        isPending={props.isPending}
      />
    );
  }
  return <ConnectedToolPillDisplay {...props} />;
};
