import React from 'react';

import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { AlertCircle, Clock, Loader2 } from 'lucide-react';

import { normalizeToolIdentifier } from '../toolIdentifiers';
import { ToolBatchAvatarStack, ToolPresentationIcon } from './ToolPresentationPrimitives';
import {
  findExecuteToolsChildMatch,
  shouldHideToolExecutionPill,
} from './toolExecutionPillUtils';
import {
  type ToolPresentationModel,
  useToolPresentationStore,
} from '../../../stores/toolPresentationStore';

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

export const ToolExecutionPill: React.FC<ToolExecutionPillProps> = ({
  tool,
  toolIndex,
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
    () => executeToolsChildren.filter(child => !shouldHideToolExecutionPill(child)),
    [executeToolsChildren]
  );
  const singleVisibleExecuteToolsChild =
    visibleExecuteToolsChildren.length === 1 ? visibleExecuteToolsChildren[0] : null;
  const resolvePresentation = useToolPresentationStore(
    (state: {
      resolvePresentation: (params: {
        execution?: ToolExecutionRecord | null;
        pendingApproval?: SessionPausedAction | null;
      }) => ToolPresentationModel;
    }) => state.resolvePresentation
  );
  const presentation = React.useMemo(
    () =>
      resolvePresentation({
        execution: singleVisibleExecuteToolsChild ?? tool,
        pendingApproval: singleVisibleExecuteToolsChild ? null : pendingContextForDisplay,
      }),
    [
      resolvePresentation,
      singleVisibleExecuteToolsChild,
      tool,
      pendingContextForDisplay,
    ]
  );
  const isExecuteToolsGroup = visibleExecuteToolsChildren.length > 1;
  const singleToolLabel = presentation.operationLabel ? presentation.actionTitle : presentation.label;
  const toolLabel = isExecuteToolsGroup
    ? `${visibleExecuteToolsChildren.length} tool${visibleExecuteToolsChildren.length === 1 ? '' : 's'}`
    : singleToolLabel;
  const coreToolGlyph = presentation.glyph;
  const toolIcon = presentation.icon;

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
      {isExecuteToolsGroup ? (
        <ToolBatchAvatarStack
          items={visibleExecuteToolsChildren.map((childTool, childIdx) => {
            const childPresentation = resolvePresentation({ execution: childTool });
            return {
              key: `${tool.toolUseId || tool.id || normalizedToolId}-${toolIndex}-${childTool.id || childTool.toolName || childIdx}-${childIdx}`,
              presentation: childPresentation,
            };
          })}
          totalCount={visibleExecuteToolsChildren.length}
          overflowClassName="ml-1 text-[10px] text-cyan-200"
        />
      ) : coreToolGlyph || toolIcon ? (
        <ToolPresentationIcon
          presentation={{ glyph: coreToolGlyph, icon: toolIcon }}
          iconClassName="rounded-sm"
        />
      ) : null}
      <span className="font-medium">
        {toolLabel.length > maxLabelLength
          ? `${toolLabel.slice(0, Math.max(maxLabelLength - 3, 0))}...`
          : toolLabel}
      </span>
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
        onToolClick?.(singleVisibleExecuteToolsChild ?? tool);
      }}
      onKeyDown={event => {
        event.stopPropagation();
      }}
    >
      {content}
    </button>
  );
};

type ExecuteToolsChildrenListProps = {
  childTools: ToolExecutionRecord[];
  allToolsForMatching: ToolExecutionRecord[];
  onToolClick?: (tool: ToolExecutionRecord) => void;
  maxLabelLength?: number;
};

export const ExecuteToolsChildrenList: React.FC<ExecuteToolsChildrenListProps> = ({
  childTools,
  allToolsForMatching,
  onToolClick,
  maxLabelLength = 38,
}) => {
  const resolvePresentation = useToolPresentationStore(
    (state: {
      resolvePresentation: (params: {
        execution?: ToolExecutionRecord | null;
        pendingApproval?: SessionPausedAction | null;
      }) => ToolPresentationModel;
    }) => state.resolvePresentation
  );
  if (childTools.length === 0) {
    return null;
  }

  const visibleChildTools = childTools.filter(child => !shouldHideToolExecutionPill(child));
  if (visibleChildTools.length === 0) {
    return null;
  }

  return (
    <div className="mt-2 rounded-xl border border-cyan-500/30 bg-slate-950/80 p-2">
      <div className="mb-1.5 text-[10px] uppercase tracking-wide text-cyan-200/90">
        Tools in batch
      </div>
      <div className="flex flex-wrap gap-1.5">
        {visibleChildTools.map((childTool, childIdx) => {
          const childPresentation = resolvePresentation({ execution: childTool });
          const childLabel = childPresentation.operationLabel
            ? childPresentation.actionTitle
            : childPresentation.label;
          const childContent = (
            <>
              <ToolPresentationIcon
                presentation={childPresentation}
                iconClassName="rounded-sm"
              />
              <span className="font-medium">
                {childLabel.length > maxLabelLength
                  ? `${childLabel.slice(0, Math.max(maxLabelLength - 3, 0))}...`
                  : childLabel}
              </span>
            </>
          );

          if (typeof onToolClick !== 'function') {
            return (
              <span
                key={`${childTool.id || childTool.toolName || childIdx}-${childIdx}`}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-600/60 bg-slate-900/80 px-2 py-1 text-xs text-slate-200"
              >
                {childContent}
              </span>
            );
          }

          return (
            <button
              key={`${childTool.id || childTool.toolName || childIdx}-${childIdx}`}
              type="button"
              onClick={event => {
                event.stopPropagation();
                const matchedRealChild = findExecuteToolsChildMatch(childTool, allToolsForMatching);
                onToolClick(matchedRealChild || childTool);
              }}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-600/60 bg-slate-900/80 px-2 py-1 text-xs text-slate-200 transition hover:border-sky-500/60 hover:text-sky-100"
            >
              {childContent}
            </button>
          );
        })}
      </div>
    </div>
  );
};
