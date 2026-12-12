import { runtimeAPI, type PendingToolApprovalResponse } from '../api/runtime-api';
import type { ApprovalOwnerScope } from '../api/sessionRequestScope';
import { getRemoteRuntime } from '../config/remote-runtime';
import { executeTool, type ToolExecutionResult } from '../hooks/useToolsAPI';
import { isPrivateNativeRuntimeView } from '../api/private-native-runtime';
import { isDisconnectedApprovalError } from './disconnectedApproval';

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

// Staging/Production release swaps drain the API for a few seconds and answer 502/503/504
// (or drop the connection). Approval decisions are idempotent by toolExecutionId, so wait
// out that window instead of failing the click; anything else surfaces immediately.
const TRANSIENT_APPROVAL_FAILURE =
  /\b(?:408|425|429|502|503|504)\b|switching releases|service (?:busy|unavailable)|temporarily unavailable|timed out|failed to fetch|network ?error|load failed|connection (?:reset|closed)/i;
const APPROVAL_RETRY_DELAYS_MS = [750, 1_500, 3_000, 5_000];

const isTransientApprovalFailure = (value: unknown): boolean => {
  if (!value || typeof value !== 'object') return false;
  const record = value as { status?: unknown; httpStatus?: unknown; message?: unknown; error?: unknown; success?: unknown };
  const status = Number(record.status ?? record.httpStatus);
  if ([408, 425, 429, 502, 503, 504].includes(status)) return true;
  const text = [record.message, record.error].filter(item => typeof item === 'string').join(' ');
  return TRANSIENT_APPROVAL_FAILURE.test(text);
};

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const executeIdempotentRemoteApproval = async <T>(request: () => Promise<T>): Promise<T> => {
  // Native decisions consume a pending one-use approval. An uncertain response
  // must not replay that decision through the legacy desktop tool path.
  if (isPrivateNativeRuntimeView()) return request();
  let firstError: unknown;
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await request();
      const failed = (result as { success?: unknown } | null)?.success === false;
      if (!failed || !isTransientApprovalFailure(result) || attempt >= APPROVAL_RETRY_DELAYS_MS.length)
        return result;
    } catch (error) {
      if (isDisconnectedApprovalError(error)) throw error;
      firstError ??= error;
      // A lost success response is safe to replay once: the device answers alreadyResolved.
      if (attempt >= APPROVAL_RETRY_DELAYS_MS.length || (attempt > 0 && !isTransientApprovalFailure(error)))
        throw firstError;
    }
    await sleep(APPROVAL_RETRY_DELAYS_MS[attempt]);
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
    return executeIdempotentRemoteApproval(() =>
      runtimeAPI.rejectPendingTool(toolExecutionId, {
        employeeId,
        sessionId,
        reason,
        ...(options.ownerScope ? { ownerScope: options.ownerScope } : {}),
      })
    );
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
