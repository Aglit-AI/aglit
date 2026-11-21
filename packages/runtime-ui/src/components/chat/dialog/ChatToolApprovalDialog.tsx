import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import { memo, useCallback } from 'react';

import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { isNativeApprovalPausedAction } from '@aglit-ai/types';

import { ToolDetailDialog } from '../ToolDetailDialog';
import { rememberApprovalDialogDismissals } from './useToolApprovalUI';

type TrackChatInteraction = (
  eventName: string,
  params?: Record<string, string | number | boolean | undefined>
) => void;

type ToolApprovalPreview = {
  frameSrc: string | null;
  overlay: { xPercent: number; yPercent: number } | null;
  streamLabel: string | null;
  streamIcon: string | null;
  streamId: string | null;
  streamSessionId: string | null;
  terminalSessionId: string | null;
};

type ApproveTool = (
  toolExecutionId: string,
  options?: {
    pendingApproval?: SessionPausedAction;
    manualActionId?: string;
  }
) => Promise<void>;

type ChatToolApprovalDialogProps = {
  taskTitle?: string;
  ticketId?: string;
  taskId?: string;
  pendingApproval: SessionPausedAction | null;
  shouldShow: boolean;
  approvalExecution: ToolExecutionRecord | null;
  approvalRequestText: string | null;
  approvalPreview: ToolApprovalPreview | null;
  sessionId: string | null;
  employeeId?: string | null;
  deviceId?: string | null;
  isApproving: boolean;
  isRejecting: boolean;
  trackChatInteraction: TrackChatInteraction;
  onDismiss: () => void;
  onApproveTool: ApproveTool;
  onRejectTool: (toolExecutionId: string, reason: string, pendingApproval?: SessionPausedAction) => Promise<boolean>;
};

export const ChatToolApprovalDialog = memo(function ChatToolApprovalDialog({
  taskTitle,
  ticketId,
  taskId,
  pendingApproval,
  shouldShow,
  approvalExecution,
  approvalRequestText,
  approvalPreview,
  sessionId,
  employeeId,
  deviceId,
  isApproving,
  isRejecting,
  trackChatInteraction,
  onDismiss,
  onApproveTool,
  onRejectTool,
}: ChatToolApprovalDialogProps) {
  const handleClose = useCallback(() => {
    if (pendingApproval) {
      if (sessionId) rememberApprovalDialogDismissals(sessionId, [pendingApproval.id]);
      trackChatInteraction('chat_tool_approval_dismissed', {
        approval_id: pendingApproval.id,
        tool_name:
          pendingApproval.tool?.name ??
          pendingApproval.tool?.presentation?.resolvedToolId ??
          undefined,
      });
    }
    onDismiss();
  }, [onDismiss, pendingApproval, sessionId, trackChatInteraction]);

  const handleApprove = useCallback(() => {
    if (!isNativeApprovalPausedAction(pendingApproval)) {
      return;
    }
    const approvalId = pendingApproval.id;
    trackChatInteraction('chat_tool_approved', {
      approval_id: approvalId,
      tool_name:
        pendingApproval.tool?.name ??
        pendingApproval.tool?.presentation?.resolvedToolId ??
        undefined,
    });
    void onApproveTool(approvalId, { pendingApproval });
  }, [onApproveTool, pendingApproval, trackChatInteraction]);

  const handleReject = useCallback((reason: string) => {
    if (!isNativeApprovalPausedAction(pendingApproval)) return;
    trackChatInteraction('chat_tool_rejected', { approval_id: pendingApproval.id });
    void onRejectTool(pendingApproval.id, reason, pendingApproval);
  }, [onRejectTool, pendingApproval, trackChatInteraction]);

  if (!pendingApproval || !shouldShow || !approvalExecution) {
    return null;
  }

  return (
    <ToolDetailDialog
      key={pendingApproval.id}
      approvalContext={[ticketId || taskId, taskTitle].filter(Boolean).join(' · ')}
      execution={approvalExecution}
      pendingApproval={pendingApproval}
      employeeId={employeeId ?? undefined}
      deviceId={deviceId ?? undefined}
      onClose={handleClose}
      approvalRequest={approvalRequestText}
      streamPreview={
        approvalPreview
          ? {
              frameSrc: approvalPreview.frameSrc,
              overlay: approvalPreview.overlay,
              streamLabel: approvalPreview.streamLabel,
              streamIcon: approvalPreview.streamIcon,
              streamId: approvalPreview.streamId,
              streamSessionId: approvalPreview.streamSessionId,
              terminalSessionId: approvalPreview.terminalSessionId,
            }
          : null
      }
      sessionId={sessionId}
      onApprove={handleApprove}
      onReject={handleReject}
      isApproving={isApproving}
      isRejecting={isRejecting}
      resolveAssetUrl={path => resolveSessionAssetSrc([path]) ?? path}
      allowBackgroundInteraction
    />
  );
});
