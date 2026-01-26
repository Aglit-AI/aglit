import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';

const TOOL_REASON_KEYS = ['x_aglit_ai_tool_reason', 'toolReason', 'description', 'note'];

export const extractReasonString = (value: unknown): string | null => {
  if (!value) {
    return null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(value)) {
    const combined = value
      .map(item => (typeof item === 'string' ? item.trim() : ''))
      .filter(Boolean)
      .join(' ')
      .trim();
    return combined.length > 0 ? combined : null;
  }
  if (typeof value === 'object') {
    const text = (value as Record<string, unknown>).text;
    if (typeof text === 'string') {
      const trimmed = text.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
  }
  return null;
};

export const extractReasonFromRecord = (
  source: Record<string, unknown> | null | undefined
): string | null => {
  if (!source) {
    return null;
  }
  for (const key of TOOL_REASON_KEYS) {
    if (key in source) {
      const value = extractReasonString(source[key]);
      if (value) {
        return value;
      }
    }
  }
  return null;
};

const gatherExecutionReasonSources = (
  execution: ToolExecutionRecord
): Array<Record<string, unknown>> => {
  const sources: Array<Record<string, unknown>> = [];

  const args = execution.arguments;
  if (args && typeof args === 'object' && !Array.isArray(args)) {
    sources.push(args as Record<string, unknown>);
  }

  const metadata = execution.metadata;
  if (metadata && typeof metadata === 'object') {
    sources.push(metadata as Record<string, unknown>);
  }

  const resultMeta = (execution.result as any)?._meta;
  if (resultMeta && typeof resultMeta === 'object') {
    sources.push(resultMeta as Record<string, unknown>);
  }

  const fullToolData = (execution as any)?.fullToolData;
  if (fullToolData && typeof fullToolData === 'object') {
    if (fullToolData.metadata && typeof fullToolData.metadata === 'object') {
      sources.push(fullToolData.metadata as Record<string, unknown>);
    }
    const responseMeta = fullToolData.response?._meta;
    if (responseMeta && typeof responseMeta === 'object') {
      sources.push(responseMeta as Record<string, unknown>);
    }
  }

  return sources;
};

export const resolveToolReason = (execution: ToolExecutionRecord): string | null => {
  const sources = gatherExecutionReasonSources(execution);
  for (const source of sources) {
    const reason = extractReasonFromRecord(source);
    if (reason) {
      return reason;
    }
  }
  return null;
};

export const formatToolReasonText = (value?: string | null): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}`;
};

export const resolvePendingToolReason = (
  pendingToolApproval: SessionPausedAction | null | undefined
): string | null => {
  if (!pendingToolApproval) {
    return null;
  }
  // Check approvalRequest first (natural language from LLM)
  const approvalRequest = pendingToolApproval.approvalRequest;
  if (typeof approvalRequest === 'string' && approvalRequest.trim().length > 0) {
    return approvalRequest.trim();
  }
  const pendingArgs = pendingToolApproval.tool?.arguments;
  if (pendingArgs && typeof pendingArgs === 'object') {
    const fromArgs = extractReasonFromRecord(pendingArgs as Record<string, unknown>);
    if (fromArgs) {
      return fromArgs;
    }
  }
  return extractReasonString(pendingToolApproval.message);
};

export const resolvePendingApprovalRequest = (
  pendingToolApproval: SessionPausedAction | null | undefined
): string | null => {
  if (!pendingToolApproval) {
    return null;
  }
  const approvalRequest = pendingToolApproval.approvalRequest;
  if (typeof approvalRequest === 'string') {
    const trimmed = approvalRequest.trim();
    if (trimmed) {
      return trimmed;
    }
  }
  const pendingArgs = pendingToolApproval.tool?.arguments;
  if (pendingArgs && typeof pendingArgs === 'object') {
    const argsApproval = (pendingArgs as Record<string, unknown>).x_aglit_ai_approval_request;
    if (typeof argsApproval === 'string') {
      const trimmed = argsApproval.trim();
      if (trimmed) {
        return trimmed;
      }
    }
  }
  return null;
};

export const resolvePendingToolReasonOnly = (
  pendingToolApproval: SessionPausedAction | null | undefined
): string | null => {
  if (!pendingToolApproval) {
    return null;
  }
  const pendingArgs = pendingToolApproval.tool?.arguments;
  if (pendingArgs && typeof pendingArgs === 'object') {
    const fromArgs = extractReasonFromRecord(pendingArgs as Record<string, unknown>);
    if (fromArgs) {
      return fromArgs;
    }
  }
  return extractReasonString(pendingToolApproval.message);
};

export default resolveToolReason;
