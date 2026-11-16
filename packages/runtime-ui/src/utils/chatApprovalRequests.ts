import { runtimeAPI, type PendingToolApprovalResponse } from '../api/runtime-api';
import type { ApprovalOwnerScope } from '../api/sessionRequestScope';
import { getRemoteRuntime } from '../config/remote-runtime';
import { executeTool, type ToolExecutionResult } from '../hooks/useToolsAPI';
import { isPrivateNativeRuntimeView } from '../api/private-native-runtime';

type ApprovePendingToolOptions = {
  ownerScope?: ApprovalOwnerScope;
  toolExecutionId: string;
  employeeId?: string;
  sessionId?: string;
  manualActionId?: string;
  reason?: string;
  skipTouchId?: boolean;
};

type RejectPendingToolOptions = {
  ownerScope?: ApprovalOwnerScope;
  toolExecutionId: string;
  employeeId?: string;
  sessionId?: string;
  reason: string;
};

type ApproveAllPendingToolsOptions = {
  sessionId: string;
  employeeId?: string;
  reason?: string;
  skipTouchId?: boolean;
};

const isRemoteApprovalContext = (): boolean => {
  if (isPrivateNativeRuntimeView()) return true;
  if (typeof window !== 'undefined') {
    const runtime = getRemoteRuntime();
    if (runtime.enabled) {
      return true;
    }
  }
  return runtimeAPI.getContext() !== 'desktop';
};

const executeIdempotentRemoteApproval = async <T>(request: () => Promise<T>): Promise<T> => {
  // Native decisions consume a pending one-use approval. An uncertain response
  // must not replay that decision through the legacy desktop tool path.
  if (isPrivateNativeRuntimeView()) return request();
  try {
    return await request();
  } catch (firstError) {
    try {
      return await request();
    } catch {
      throw firstError;
    }
  }
};

export async function approvePendingToolRequest(
  options: ApprovePendingToolOptions
): Promise<ToolExecutionResult & Pick<PendingToolApprovalResponse, 'result'>> {
  const { toolExecutionId, employeeId, sessionId, manualActionId, reason } = options;

  if (isRemoteApprovalContext()) {
    // Approval endpoints are idempotent: once consumed, the same ID returns
    // alreadyResolved. Retry once so a lost/decryption-failed success response
    // does not leave the UI showing a false failure for an approved tool.
    const response = await executeIdempotentRemoteApproval(() =>
      runtimeAPI.approvePendingTool(toolExecutionId, {
        employeeId,
        sessionId,
        manualActionId,
        reason,
        ...(options.ownerScope ? { ownerScope: options.ownerScope } : {}),
      })
    );
    return response;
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
    employeeId: 'root-agent',
    x_aglit_ai_tool_reason: 'Approve pending tool from Console',
  });
}

export async function rejectPendingToolRequest(
  options: RejectPendingToolOptions
): Promise<ToolExecutionResult> {
  const { toolExecutionId, employeeId, sessionId, reason } = options;

  if (isRemoteApprovalContext()) {
    await executeIdempotentRemoteApproval(() =>
      runtimeAPI.rejectPendingTool(toolExecutionId, {
        employeeId,
        sessionId,
        reason,
        ...(options.ownerScope ? { ownerScope: options.ownerScope } : {}),
      })
    );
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
    employeeId: 'root-agent',
    x_aglit_ai_tool_reason: 'Reject pending tool from Console',
  });
}

export async function approveAllPendingToolsRequest(
  options: ApproveAllPendingToolsOptions
): Promise<ToolExecutionResult> {
  const { employeeId, sessionId, reason, skipTouchId } = options;

  if (isRemoteApprovalContext()) {
    return executeIdempotentRemoteApproval(() =>
      runtimeAPI.approveAllPendingTools(sessionId, { employeeId, reason, skipTouchId })
    );
  }

  return executeTool({
    toolName: 'p1_approvals',
    args: {
      action: 'approve_all',
      sessionId,
      ...(reason ? { reason } : {}),
      ...(skipTouchId ? { skipTouchId: true } : {}),
    },
    employeeId: 'root-agent',
    x_aglit_ai_tool_reason: 'Approve all pending tools from Console',
  });
}
