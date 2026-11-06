import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import { memo, useCallback } from 'react';

import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { isNativeApprovalPausedAction } from '@aglit-ai/types';

import type { ApprovalOwnerScope } from '../../../api/sessionRequestScope';
import { PendingToolApprovalsDialog } from '../PendingToolApprovalsDialog';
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
  pendingApprovals?: SessionPausedAction[];
  ownerScope?: ApprovalOwnerScope;
  taskTitle?: string;
  ticketId?: string;
  taskId?: string;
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
  onApproveAllTools: () => Promise<void>;
  onRequestToolRejection: RequestToolRejection;
};

export const ChatToolApprovalDialog = memo(function ChatToolApprovalDialog({
  pendingApprovals = [],
  ownerScope,
  taskTitle,
  ticketId,
  taskId,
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
  onApproveAllTools,
  onRequestToolRejection,
}: ChatToolApprovalDialogProps) {
  const handleClose = useCallback(() => {
    if (sessionId)
      rememberApprovalDialogDismissals(
        sessionId,
        pendingApprovals.map(approval => approval.id)
      );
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
  }, [onDismiss, pendingApproval, pendingApprovals, sessionId, trackChatInteraction]);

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
    onDismiss();
    void onApproveTool(approvalId, { pendingApproval });
  }, [onApproveTool, onDismiss, pendingApproval, trackChatInteraction]);

  const handleApproveAll = useCallback(() => {
    if (!isNativeApprovalPausedAction(pendingApproval)) {
      return;
    }
    trackChatInteraction('chat_tools_approved_all', { approval_id: pendingApproval.id });
    if (sessionId) {
      rememberApprovalDialogDismissals(sessionId, [
        ...new Set([...pendingApprovals.map(approval => approval.id), pendingApproval.id]),
      ]);
    }
    onDismiss();
    void onApproveAllTools();
  }, [
    onApproveAllTools,
    onDismiss,
    pendingApproval,
    pendingApprovals,
    sessionId,
    trackChatInteraction,
  ]);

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
    onDismiss();
    void onRequestToolRejection(pendingApproval.id, {
      pendingApproval,
    });
  }, [onDismiss, onRequestToolRejection, pendingApproval, trackChatInteraction]);

  if (!pendingApproval || !shouldShow || !approvalExecution) {
    return null;
  }

  const grouped = [
    ...new Map(
      [...pendingApprovals, pendingApproval]
        .filter(approval => isNativeApprovalPausedAction(approval) && approval.status === 'pending')
        .map(approval => [approval.id, approval])
    ).values(),
  ];
  if (grouped.length > 1 && sessionId) {
    return (
      <PendingToolApprovalsDialog
        identity={JSON.stringify([ownerScope, sessionId])}
        items={grouped.map(approval => ({
          approval,
          sessionId,
          employeeId: ownerScope?.employeeId ?? approval.employeeId,
          deviceId: ownerScope?.deviceId,
          title: taskTitle,
          ticketId,
          taskId,
        }))}
        onClose={handleClose}
        onApproveAll={handleApproveAll}
      />
    );
  }

  return (
    <ToolDetailDialog
      approvalContext={[ticketId, taskTitle].filter(Boolean).join(' · ')}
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
      onApproveAll={handleApproveAll}
      onReject={handleReject}
      isApproving={isApproving}
      isRejecting={isRejecting}
      resolveAssetUrl={path => resolveSessionAssetSrc([path]) ?? path}
      allowBackgroundInteraction
    />
  );
});
