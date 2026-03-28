import { runtimeAPI } from '../api/runtime-api';
import { executeTool, type ToolExecutionResult } from '../hooks/useToolsAPI';

type ApprovePendingToolOptions = {
  toolExecutionId: string;
  sessionId?: string;
  manualActionId?: string;
  reason?: string;
  skipTouchId?: boolean;
};

type RejectPendingToolOptions = {
  toolExecutionId: string;
  sessionId?: string;
  reason: string;
};

type ApproveAllPendingToolsOptions = {
  sessionId: string;
  reason?: string;
  skipTouchId?: boolean;
};

const isRemoteApprovalContext = (): boolean => {
  if (typeof window !== 'undefined') {
    const chatMode = (window as any).__CHAT_MODE__;
    const remoteScope = (window as any).__REMOTE_CHAT_SCOPE__;
    const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
    if (
      chatMode === 'public' ||
      chatMode === 'user' ||
      chatMode === 'two-factor' ||
      remoteScope === 'public' ||
      remoteScope === 'user' ||
      remoteScope === 'workspace' ||
      pathname.startsWith('/remote-access/')
    ) {
      return true;
    }
  }
  return runtimeAPI.getContext() !== 'desktop';
};

export async function approvePendingToolRequest(
  options: ApprovePendingToolOptions
): Promise<ToolExecutionResult> {
  const { toolExecutionId, sessionId, manualActionId, reason } = options;

  if (isRemoteApprovalContext()) {
    await runtimeAPI.approvePendingTool(toolExecutionId, {
      sessionId,
      manualActionId,
      reason,
    });
    return { success: true };
  }

  return executeTool({
    toolName: 'p1_approvals',
    args: {
      action: 'approve',
      toolExecutionId,
      sessionId,
      ...(manualActionId ? { manualActionId } : {}),
      ...(reason ? { reason } : {}),
    },
    agentId: 'root-agent',
    sessionId,
    x_aglit_ai_tool_reason: 'UI: Approve pending tool',
  });
}

export async function rejectPendingToolRequest(
  options: RejectPendingToolOptions
): Promise<ToolExecutionResult> {
  const { toolExecutionId, sessionId, reason } = options;

  if (isRemoteApprovalContext()) {
    await runtimeAPI.rejectPendingTool(toolExecutionId, { sessionId, reason });
    return { success: true };
  }

  return executeTool({
    toolName: 'p1_approvals',
    args: {
      action: 'reject',
      toolExecutionId,
      reason,
      sessionId,
    },
    agentId: 'root-agent',
    sessionId,
    x_aglit_ai_tool_reason: 'UI: Reject pending tool',
  });
}

export async function approveAllPendingToolsRequest(
  options: ApproveAllPendingToolsOptions
): Promise<ToolExecutionResult> {
  const { sessionId, reason, skipTouchId } = options;

  if (isRemoteApprovalContext()) {
    await runtimeAPI.approveAllPendingTools(sessionId, { reason, skipTouchId });
    return { success: true };
  }

  return executeTool({
    toolName: 'p1_approvals',
    args: {
      action: 'approve_all',
      sessionId,
      ...(reason ? { reason } : {}),
      ...(skipTouchId ? { skipTouchId: true } : {}),
    },
    agentId: 'root-agent',
    sessionId,
    x_aglit_ai_tool_reason: 'UI: Approve all pending tools',
  });
}
