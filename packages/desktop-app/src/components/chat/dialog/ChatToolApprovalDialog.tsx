import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import { memo, useCallback } from 'react';

import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';

import { ToolDetailDialog } from '../ToolDetailDialog';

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

type RequestToolRejection = (
  toolExecutionId: string,
  options?: {
    initialReason?: string;
    pendingApproval?: SessionPausedAction | null;
  }
) => Promise<void>;

type ApproveTool = (
  toolExecutionId: string,
  options?: {
    pendingApproval?: SessionPausedAction;
    manualActionId?: string;
  }
) => Promise<void>;

type ChatToolApprovalDialogProps = {
  pendingApproval: SessionPausedAction | null;
  shouldShow: boolean;
  approvalExecution: ToolExecutionRecord | null;
  approvalRequestText: string | null;
  approvalPreview: ToolApprovalPreview | null;
  sessionId: string | null;
  isApproving: boolean;
  isRejecting: boolean;
  trackChatInteraction: TrackChatInteraction;
  onDismiss: () => void;
  onApproveTool: ApproveTool;
  onRequestToolRejection: RequestToolRejection;
};

export const ChatToolApprovalDialog = memo(function ChatToolApprovalDialog({
  pendingApproval,
  shouldShow,
  approvalExecution,
  approvalRequestText,
  approvalPreview,
  sessionId,
  isApproving,
  isRejecting,
  trackChatInteraction,
  onDismiss,
  onApproveTool,
  onRequestToolRejection,
}: ChatToolApprovalDialogProps) {
  const handleClose = useCallback(() => {
    if (pendingApproval) {
      trackChatInteraction('chat_tool_approval_dismissed', {
        approval_id: pendingApproval.id,
        tool_name:
          pendingApproval.tool?.name ??
          pendingApproval.tool?.presentation?.resolvedToolId ??
          undefined,
      });
    }
    onDismiss();
  }, [onDismiss, pendingApproval, trackChatInteraction]);

  const handleApprove = useCallback(() => {
    if (!pendingApproval) {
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
    handleClose();
    const manualActionId =
      pendingApproval.type === 'manual'
        ? (pendingApproval.manualActions?.[0]?.id ?? undefined)
        : undefined;
    void onApproveTool(approvalId, { pendingApproval, manualActionId });
  }, [handleClose, onApproveTool, pendingApproval, trackChatInteraction]);

  const handleReject = useCallback(() => {
    if (!pendingApproval) {
      return;
    }
    trackChatInteraction('chat_tool_rejected', {
      approval_id: pendingApproval.id,
      tool_name:
        pendingApproval.tool?.name ??
        pendingApproval.tool?.presentation?.resolvedToolId ??
        undefined,
    });
    handleClose();
    void onRequestToolRejection(pendingApproval.id, {
      pendingApproval,
    });
  }, [handleClose, onRequestToolRejection, pendingApproval, trackChatInteraction]);

  if (!pendingApproval || !shouldShow || !approvalExecution) {
    return null;
  }

  return (
    <ToolDetailDialog
      execution={approvalExecution}
      pendingApproval={pendingApproval}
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
