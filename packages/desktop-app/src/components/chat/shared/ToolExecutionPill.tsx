import React, { memo, useEffect, useState } from 'react';

import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { AlertCircle, Clock, Loader2 } from 'lucide-react';

import { normalizeToolIdentifier } from '../toolIdentifiers';
import { ToolPillDisplay, type ToolPillPresentationOverride } from './ToolPillDisplay';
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

const isWaitExecution = (tool: ToolExecutionRecord): boolean => {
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
    typeof args?.action === 'string'
      ? args.action.trim().toLowerCase()
      : typeof metadata?.action === 'string'
        ? metadata.action.trim().toLowerCase()
        : normalizedToolId.slice('p1_system_'.length);
  return (
    (normalizedToolId === 'p1_system' || normalizedToolId.startsWith('p1_system_')) &&
    action === 'wait'
  );
};

const WaitPillLabel = ({ tool }: { tool: ToolExecutionRecord }) => {
  const running = isToolExecutionPendingOrExecuting(tool);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [running]);
  const seconds = Number((tool.arguments as { seconds?: number } | undefined)?.seconds ?? 30);
  const rawStart = tool.startedAt ?? tool.timestamp;
  const start =
    rawStart instanceof Date
      ? rawStart.getTime()
      : typeof rawStart === 'number'
        ? rawStart
        : Date.parse(String(rawStart));
  const remaining = Math.max(
    0,
    Math.ceil(seconds - (Number.isFinite(start) ? (now - start) / 1000 : 0))
  );
  const label = tool.isError
    ? 'Wait interrupted'
    : running
      ? remaining > 0
        ? `Wait (${remaining}s)`
        : 'Wait (continuing…)'
      : 'Wait finished';
  return <span className="tabular-nums">{label}</span>;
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
    return 'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-red-300 bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 transition';
  }
  if (timedOut || showLoadingState) {
    return 'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 transition';
  }
  if (isExecuteToolsGroup) {
    return 'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:border-slate-400 hover:bg-slate-100';
  }
  return 'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:border-sky-300 hover:bg-sky-50 hover:text-sky-800';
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
  if (metadata?.hiddenFromConversation === true || metadata?.hidden_from_conversation === true) {
    return true;
  }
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
  if (normalizedToolId === 'p1_chat' && (action === 'send_message' || action === 'send_messages')) {
    return true;
  }
  if (normalizedToolId === 'p1_chat_send_message' || normalizedToolId === 'p1_chat_send_messages') {
    return true;
  }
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
  if (
    (normalizedToolId === 'p1_system' &&
      (action === 'get_home_background_history' ||
        action === 'get_current_home_background' ||
        action === 'get_home_backgrounds')) ||
    normalizedToolId === 'p1_system_get_home_background_history' ||
    normalizedToolId === 'p1_system_get_current_home_background' ||
    normalizedToolId === 'p1_system_get_home_backgrounds'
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
      {isWaitExecution(tool) ? (
        <WaitPillLabel tool={tool} />
      ) : (
        <ToolPillDisplay
          model={pillModel}
          maxLabelLength={maxLabelLength}
          isPending={showLoadingState}
          presentationOverride={presentationOverride}
        />
      )}
      {visualState?.isError ? (
        <AlertCircle size={12} className="text-red-600" aria-hidden="true" />
      ) : visualState?.timedOut ? (
        <Clock size={12} className="text-amber-700" aria-hidden="true" />
      ) : showLoadingState ? (
        <Loader2 size={12} className="animate-spin text-amber-700" aria-hidden="true" />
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
