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
  presentationOverride?: ToolPillPresentationOverride;
};

export type ToolPillPresentationOverride = {
  label: string;
  icon?: string | null;
  secondaryLabel?: string | null;
};

const ToolPillDisplayBase: React.FC<ToolPillDisplayBaseProps> = ({
  model,
  maxLabelLength = 32,
  isPending = false,
  presentationOverride,
}) => {
  const overrideLabel = presentationOverride?.label.trim() ?? '';
  const presentation = overrideLabel
    ? {
        ...model.presentation,
        displayName: overrideLabel,
        operationLabel: null,
        actionTitle: overrideLabel,
        label: overrideLabel,
        reason: null,
        ...(presentationOverride?.icon ? { icon: presentationOverride.icon, glyph: null } : {}),
      }
    : model.presentation;
  const secondaryLabel = presentationOverride?.secondaryLabel?.trim() ?? '';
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
        <ToolIcon
          presentation={presentation}
          iconClassName="rounded-sm"
          glyphClassName="h-3.5 w-3.5 shrink-0 text-neutral-950"
          tone="dark"
        />
      )}
      {model.isExecuteToolsGroup ? (
        <span className="font-medium">
          {model.executeToolsChildren.length} tool
          {model.executeToolsChildren.length === 1 ? '' : 's'}
        </span>
      ) : (
        <ToolTitle presentation={presentation} maxLength={maxLabelLength} isPending={isPending} />
      )}
      {!model.isExecuteToolsGroup && secondaryLabel ? (
        <span className="font-normal text-neutral-400">({secondaryLabel})</span>
      ) : null}
    </>
  );
};

type ConnectedToolPillDisplayProps = UseToolPillStoreModelParams & {
  maxLabelLength?: number;
  isPending?: boolean;
  presentationOverride?: ToolPillPresentationOverride;
};

const ConnectedToolPillDisplay: React.FC<ConnectedToolPillDisplayProps> = ({
  tool,
  pendingToolApproval,
  executeToolsChildren = [],
  maxLabelLength = 32,
  isPending = false,
  presentationOverride,
}) => {
  const model = useToolPillStoreModel({
    tool,
    pendingToolApproval,
    executeToolsChildren,
  });

  return (
    <ToolPillDisplayBase
      model={model}
      maxLabelLength={maxLabelLength}
      isPending={isPending}
      presentationOverride={presentationOverride}
    />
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
        presentationOverride={props.presentationOverride}
      />
    );
  }
  return <ConnectedToolPillDisplay {...props} />;
};
