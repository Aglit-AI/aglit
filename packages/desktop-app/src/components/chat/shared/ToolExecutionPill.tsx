import React from 'react';

import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { deriveToolIcon } from '@aglit-ai/types';
import { AlertCircle, ChevronDown, ChevronUp, Clock, Loader2 } from 'lucide-react';

import { resolveCoreToolPillGlyph } from './ToolPillGlyph';
import { ToolPillIcon } from './ToolPillIcon';
import { normalizeToolIdentifier } from '../toolIdentifiers';
import {
  doesExecutionMatchPendingApproval,
  resolveToolAppIcon,
  resolveToolDisplayName,
  resolveToolOperationLabel,
} from '../utils/toolDisplay';
import { findExecuteToolsChildMatch } from './toolExecutionPillUtils';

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
  isExecuteToolsExpanded?: boolean;
  onToggleExecuteTools?: () => void;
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
  isExecuteToolsExpanded = false,
  onToggleExecuteTools,
  onToolClick,
  visualState,
  maxLabelLength = 32,
}) => {
  const normalizedToolId = String(tool.toolId || tool.toolName || 'unknown_tool');
  const normalizedExecutionToolId = normalizeToolIdentifier(normalizedToolId);
  const normalizedPendingToolId = normalizeToolIdentifier(
    pendingToolApproval?.tool?.resolvedId ?? pendingToolApproval?.tool?.name ?? ''
  );
  const isPendingApproval = doesExecutionMatchPendingApproval(tool, pendingToolApproval);
  const usePendingBrowserContext =
    normalizedExecutionToolId === 'p1_browser' &&
    normalizedPendingToolId === 'p1_browser' &&
    pendingToolApproval?.status === 'pending';
  const pendingContextForDisplay =
    isPendingApproval || usePendingBrowserContext ? pendingToolApproval : null;
  const displayName = String(resolveToolDisplayName(tool, pendingContextForDisplay) || normalizedToolId);
  const operationLabel = resolveToolOperationLabel(tool);
  const isExecuteToolsGroup = executeToolsChildren.length > 0;
  const toolLabel = isExecuteToolsGroup
    ? `${executeToolsChildren.length} tool${executeToolsChildren.length === 1 ? '' : 's'}`
    : operationLabel
      ? `${displayName}: ${operationLabel}`
      : displayName;
  const coreToolGlyph = resolveCoreToolPillGlyph(normalizedToolId, 'h-3.5 w-3.5 shrink-0 text-white');
  const toolIcon = resolveToolAppIcon(tool, pendingContextForDisplay);

  const executionStatus = tool.toolExecutionContext?.status;
  const isExecutionPending = executionStatus === 'pending' || executionStatus === 'executing';
  const isApprovalPending = tool.approvalStatus === 'pending';
  const showLoadingState = isPendingApproval || isApproving || isExecutionPending || isApprovalPending;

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
        <span className="flex items-center">
          <span className="flex -space-x-1.5">
            {executeToolsChildren.slice(0, 5).map((childTool, childIdx) => {
              const childToolId = String(childTool.toolId || childTool.toolName || `tool-${childIdx}`);
              const childGlyph = resolveCoreToolPillGlyph(childToolId, 'h-3 w-3 shrink-0 text-white');
              const childIcon = resolveToolAppIcon(childTool, null) || deriveToolIcon(childToolId);
              return (
                <span
                  key={`${tool.toolUseId || tool.id || normalizedToolId}-${toolIndex}-${childToolId}-${childIdx}`}
                  className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-slate-700/70 bg-slate-900/85"
                >
                  {childGlyph ? childGlyph : childIcon ? <ToolPillIcon src={childIcon} className="rounded-sm" /> : null}
                </span>
              );
            })}
          </span>
          {executeToolsChildren.length > 5 && (
            <span className="ml-1 text-[10px] text-cyan-200">+{executeToolsChildren.length - 5}</span>
          )}
        </span>
      ) : coreToolGlyph ? (
        coreToolGlyph
      ) : toolIcon ? (
        <ToolPillIcon src={toolIcon} className="rounded-sm" />
      ) : null}
      <span className="font-medium">
        {toolLabel.length > maxLabelLength
          ? `${toolLabel.slice(0, Math.max(maxLabelLength - 3, 0))}...`
          : toolLabel}
      </span>
      {isExecuteToolsGroup &&
        (isExecuteToolsExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />)}
      {statusIcon}
    </>
  );

  const isInteractive = isExecuteToolsGroup || typeof onToolClick === 'function';

  if (!isInteractive) {
    return <span className={pillClass}>{content}</span>;
  }

  return (
    <button
      type="button"
      className={pillClass}
      onClick={event => {
        event.stopPropagation();
        if (isExecuteToolsGroup) {
          onToggleExecuteTools?.();
          return;
        }
        onToolClick?.(tool);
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
  if (childTools.length === 0) {
    return null;
  }

  return (
    <div className="mt-2 rounded-xl border border-cyan-500/30 bg-slate-950/80 p-2">
      <div className="mb-1.5 text-[10px] uppercase tracking-wide text-cyan-200/90">Tools in batch</div>
      <div className="flex flex-wrap gap-1.5">
        {childTools.map((childTool, childIdx) => {
          const childToolId = String(childTool.toolId || childTool.toolName || `tool-${childIdx}`);
          const childDisplayName = String(resolveToolDisplayName(childTool, null) || childToolId);
          const childOperation = resolveToolOperationLabel(childTool);
          const childLabel = childOperation ? `${childDisplayName}: ${childOperation}` : childDisplayName;
          const childGlyph = resolveCoreToolPillGlyph(childToolId, 'h-3.5 w-3.5 shrink-0 text-white');
          const childIcon = resolveToolAppIcon(childTool, null) || deriveToolIcon(childToolId);
          const childContent = (
            <>
              {childGlyph ? childGlyph : childIcon ? <ToolPillIcon src={childIcon} className="rounded-sm" /> : null}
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
