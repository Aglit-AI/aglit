import React from 'react';

import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { AlertCircle, Clock, Loader2 } from 'lucide-react';

import { normalizeToolIdentifier } from '../toolIdentifiers';
import { ToolPillDisplay, useToolPillDisplayModel } from './ToolPillDisplay';
import { useToolPresentationStore } from '../../../stores/toolPresentationStore';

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
};

export const isToolExecutionHiddenFromPill = (
  tool: ToolExecutionRecord | null | undefined
): boolean => {
  if (!tool || typeof tool !== 'object') {
    return false;
  }
  if (tool.hiddenFromConversation === true) {
    return true;
  }
  const metadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : null;
  return metadata?.hiddenFromConversation === true || metadata?.hidden_from_conversation === true;
};

export const ToolExecutionPill: React.FC<ToolExecutionPillProps> = ({
  tool,
  pendingToolApproval,
  isApproving = false,
  executeToolsChildren = [],
  onToolClick,
  visualState,
  maxLabelLength = 32,
}) => {
  const normalizedToolId = String(tool.toolId || tool.toolName || 'unknown_tool');
  const normalizedExecutionToolId = normalizeToolIdentifier(normalizedToolId);
  const normalizedPendingToolId = normalizeToolIdentifier(
    pendingToolApproval?.tool?.resolvedId ?? pendingToolApproval?.tool?.name ?? ''
  );
  const matchesPendingApproval = useToolPresentationStore(
    (state: {
      matchesPendingApproval: (
        execution: ToolExecutionRecord,
        pendingApproval: SessionPausedAction | null | undefined
      ) => boolean;
    }) => state.matchesPendingApproval
  );
  const isPendingApproval = matchesPendingApproval(tool, pendingToolApproval);
  const usePendingBrowserContext =
    normalizedExecutionToolId === 'p1_browser' &&
    normalizedPendingToolId === 'p1_browser' &&
    pendingToolApproval?.status === 'pending';
  const pendingContextForDisplay =
    isPendingApproval || usePendingBrowserContext ? pendingToolApproval : null;
  const visibleExecuteToolsChildren = React.useMemo(
    () => executeToolsChildren.filter(child => !isToolExecutionHiddenFromPill(child)),
    [executeToolsChildren]
  );
  const { primaryTool, isExecuteToolsGroup } = useToolPillDisplayModel({
    tool,
    pendingToolApproval: pendingContextForDisplay,
    executeToolsChildren: visibleExecuteToolsChildren,
  });

  const executionStatus = tool.toolExecutionContext?.status;
  const isExecutionPending = executionStatus === 'pending' || executionStatus === 'executing';
  const isApprovalPending = tool.approvalStatus === 'pending';
  const showLoadingState =
    isPendingApproval || isApproving || isExecutionPending || isApprovalPending;

  const pillClass = visualState?.isError
    ? 'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-red-500/60 bg-red-500/10 px-2.5 py-1 text-xs text-red-200 transition'
    : visualState?.timedOut
      ? 'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-amber-500/60 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-200 transition'
      : showLoadingState
        ? 'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-amber-500/60 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-200 transition'
        : isExecuteToolsGroup
          ? 'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-xs text-cyan-100 transition hover:border-cyan-400/70 hover:bg-cyan-500/15'
          : 'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-slate-600/60 bg-slate-800/60 px-2.5 py-1 text-xs text-slate-200 transition hover:border-sky-500/60 hover:text-sky-100';

  const statusIcon = visualState?.isError ? (
    <AlertCircle size={12} className="text-red-300" aria-hidden="true" />
  ) : visualState?.timedOut ? (
    <Clock size={12} className="text-amber-300" aria-hidden="true" />
  ) : showLoadingState ? (
    <Loader2 size={12} className="text-amber-300 animate-spin" aria-hidden="true" />
  ) : null;

  const content = (
    <>
      <ToolPillDisplay
        tool={tool}
        pendingToolApproval={pendingContextForDisplay}
        executeToolsChildren={visibleExecuteToolsChildren}
        maxLabelLength={maxLabelLength}
      />
      {statusIcon}
    </>
  );

  const isInteractive = typeof onToolClick === 'function';

  if (!isInteractive) {
    return <span className={pillClass}>{content}</span>;
  }

  return (
    <button
      type="button"
      className={pillClass}
      onClick={event => {
        event.stopPropagation();
        onToolClick?.(primaryTool);
      }}
      onKeyDown={event => {
        event.stopPropagation();
      }}
    >
      {content}
    </button>
  );
};
