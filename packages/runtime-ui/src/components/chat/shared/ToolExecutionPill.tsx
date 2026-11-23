import React, { memo } from 'react';

import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { AlertCircle, Clock, Hourglass, Loader2 } from 'lucide-react';

import { WaitPillLabel, isWaitPreviewExecution } from '../text/WaitPreviewBadge';
import { isComposerDeliveryExecution } from '../timelineModel';
import { normalizeToolIdentifier } from '../toolIdentifiers';
import { ToolPillDisplay, type ToolPillPresentationOverride } from './ToolPillDisplay';
import { getNativeActionExecutions } from './nativeActionExecutions';
import { isToolExecutionPendingOrExecuting } from './toolExecutionStatus';
import { useToolPillStoreModel } from './toolPillStoreSelectors';

export { isToolExecutionPendingOrExecuting } from './toolExecutionStatus';

type ToolExecutionPillVisualState = {
  isError?: boolean;
  timedOut?: boolean;
};

type ToolExecutionPillProps = {
  tool: ToolExecutionRecord;
  toolIndex: number;
  pendingToolApproval?: SessionPausedAction | null;
  isApproving?: boolean;
  executeToolsChildren?: ToolExecutionRecord[];
  onToolClick?: (tool: ToolExecutionRecord) => void;
  visualState?: ToolExecutionPillVisualState;
  maxLabelLength?: number;
  presentationOverride?: ToolPillPresentationOverride;
};

const resolveToolExecutionPillClassName = ({
  isError = false,
  timedOut = false,
  showLoadingState = false,
  isExecuteToolsGroup = false,
}: {
  isError?: boolean;
  timedOut?: boolean;
  showLoadingState?: boolean;
  isExecuteToolsGroup?: boolean;
}): string => {
  if (isError) {
    return 'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--aglit-color-border)] bg-[var(--aglit-danger-soft)] px-2.5 py-1 text-xs font-medium text-[var(--aglit-color-danger)] transition';
  }
  if (timedOut || showLoadingState) {
    return 'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--aglit-color-border)] bg-[var(--aglit-warning-soft)] px-2.5 py-1 text-xs font-medium text-[var(--aglit-color-warning)] transition';
  }
  if (isExecuteToolsGroup) {
    return 'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] px-2.5 py-1 text-xs font-medium text-[var(--aglit-color-text)] transition hover:border-[var(--aglit-color-focus)] hover:bg-[var(--aglit-color-raised)]';
  }
  return 'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] px-2.5 py-1 text-xs font-medium text-[var(--aglit-color-text)] transition hover:border-[var(--aglit-color-focus)] hover:bg-[var(--aglit-color-accent-surface)] hover:text-[var(--aglit-color-link)]';
};

export const isToolExecutionHiddenFromPill = (
  tool: ToolExecutionRecord | null | undefined
): boolean => {
  if (!tool || typeof tool !== 'object') {
    return false;
  }
  if (isComposerDeliveryExecution(tool)) {
    return true;
  }
  const metadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : null;

  const normalizedToolId = normalizeToolIdentifier(
    tool.toolId ||
      tool.toolName ||
      (typeof metadata?.resolvedToolId === 'string' ? metadata.resolvedToolId : '')
  );
  const args =
    tool.arguments && typeof tool.arguments === 'object'
      ? (tool.arguments as Record<string, unknown>)
      : null;
  const action =
    args && typeof args.action === 'string'
      ? args.action.trim().toLowerCase()
      : typeof metadata?.action === 'string'
        ? metadata.action.trim().toLowerCase()
        : undefined;
  if (normalizedToolId === 'p1_memory' && action === 'search') {
    return true;
  }
  if (
    (normalizedToolId === 'p1_system' && action === 'view_tool_result') ||
    normalizedToolId === 'p1_system_view_tool_result'
  ) {
    return true;
  }
  if (
    (normalizedToolId === 'p1_system' && action === 'view_action_input_schema') ||
    normalizedToolId === 'p1_system_view_action_input_schema'
  ) {
    return true;
  }
  if (
    (normalizedToolId === 'p1_system' && action === 'respond_to_user') ||
    normalizedToolId === 'p1_system_respond_to_user'
  ) {
    return true;
  }
  if (
    (normalizedToolId === 'p1_system' && action === 'speak') ||
    normalizedToolId === 'p1_system_speak' ||
    (normalizedToolId === 'p1_avatar' && action === 'speak') ||
    normalizedToolId === 'p1_avatar_speak'
  ) {
    return true;
  }
  return false;
};

export const ToolExecutionPill = memo(function ToolExecutionPill({
  tool,
  pendingToolApproval,
  isApproving = false,
  executeToolsChildren = [],
  onToolClick,
  visualState,
  maxLabelLength = 32,
  presentationOverride,
}: ToolExecutionPillProps) {
  const visibleExecuteToolsChildren = React.useMemo(
    () => executeToolsChildren.filter(child => !isToolExecutionHiddenFromPill(child)),
    [executeToolsChildren]
  );
  const pillModel = useToolPillStoreModel({
    tool,
    pendingToolApproval,
    executeToolsChildren: visibleExecuteToolsChildren,
  });

  const nativeActions = getNativeActionExecutions(tool);
  const failedNativeActions = nativeActions.filter(action => action.isError === true).length;
  const isExecutionPending = isToolExecutionPendingOrExecuting(tool);
  const showLoadingState = pillModel.isPendingApproval || isApproving || isExecutionPending;
  const pillClass = resolveToolExecutionPillClassName({
    isError: visualState?.isError,
    timedOut: visualState?.timedOut,
    showLoadingState,
    isExecuteToolsGroup: pillModel.isExecuteToolsGroup,
  });

  const content = (
    <>
      {isWaitPreviewExecution(tool) ? (
        <>
          <Hourglass className="h-3.5 w-3.5 shrink-0 text-[var(--aglit-color-text)]" aria-hidden="true" />
          <WaitPillLabel execution={tool} />
        </>
      ) : (
        <ToolPillDisplay
          model={pillModel}
          maxLabelLength={maxLabelLength}
          isPending={showLoadingState}
          presentationOverride={presentationOverride}
        />
      )}
      {nativeActions.length > 0 ? (
        <span className={failedNativeActions ? 'text-[var(--aglit-color-danger)]' : 'text-[var(--aglit-color-secondary)]'}>
          {nativeActions.length} {nativeActions.length === 1 ? 'action' : 'actions'}
          {failedNativeActions > 0 ? ` · ${failedNativeActions} failed` : ''}
        </span>
      ) : null}
      {visualState?.isError ? (
        <AlertCircle size={12} className="text-[var(--aglit-color-danger)]" aria-hidden="true" />
      ) : visualState?.timedOut ? (
        <Clock size={12} className="text-[var(--aglit-color-warning)]" aria-hidden="true" />
      ) : showLoadingState ? (
        <Loader2 size={12} className="animate-spin text-[var(--aglit-color-warning)]" aria-hidden="true" />
      ) : null}
    </>
  );

  const isInteractive = typeof onToolClick === 'function';
  const handleClick = React.useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      onToolClick?.(pillModel.primaryTool);
    },
    [onToolClick, pillModel.primaryTool]
  );
  const handleKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLButtonElement>) => {
    event.stopPropagation();
  }, []);

  if (!isInteractive) {
    return <span className={pillClass}>{content}</span>;
  }

  return (
    <button type="button" className={pillClass} onClick={handleClick} onKeyDown={handleKeyDown}>
      {content}
    </button>
  );
});
