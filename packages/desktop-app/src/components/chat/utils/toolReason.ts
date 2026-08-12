import { getToolSchema, type SessionPausedAction, type ToolExecutionRecord } from '@aglit-ai/types';

const TOOL_REASON_KEYS = ['x_aglit_ai_tool_reason', 'toolReason', 'description', 'note'];
const TOOL_REASON_CHILD_SEPARATOR = ' | ';
const TOOL_ID_APPROVAL_PATTERN = /\b(p1_[a-z0-9_]+)\b/gi;

const resolveToolDisplayLabel = (
  toolId: string,
  pendingToolApproval?: SessionPausedAction | null
): string | null => {
  const schemaDisplayName = getToolSchema(toolId)?.displayName?.trim();
  if (schemaDisplayName) {
    return schemaDisplayName;
  }
  const fallbackDisplay = pendingToolApproval?.tool?.presentation?.displayName?.trim();
  return fallbackDisplay || null;
};

const normalizeToolIdText = (
  value: string,
  pendingToolApproval?: SessionPausedAction | null
): string | null => {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (!TOOL_ID_APPROVAL_PATTERN.test(trimmed)) {
    return trimmed;
  }
  return trimmed.replace(TOOL_ID_APPROVAL_PATTERN, match => {
    const toolId = match.toLowerCase();
    return resolveToolDisplayLabel(toolId, pendingToolApproval) ?? match;
  });
};

const toRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const toNonEmptyString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const extractReasonString = (value: unknown): string | null => {
  const normalizeReason = (raw: string): string | null => {
    const trimmed = raw.trim();
    if (!trimmed) {
      return null;
    }
    const separatorIndex = trimmed.indexOf(TOOL_REASON_CHILD_SEPARATOR);
    if (separatorIndex > 0) {
      const parentReason = trimmed.slice(0, separatorIndex).trim();
      return parentReason || trimmed;
    }
    return trimmed;
  };

  if (!value) {
    return null;
  }
  if (typeof value === 'string') {
    return normalizeReason(value);
  }
  if (Array.isArray(value)) {
    const combined = value
      .map(item => (typeof item === 'string' ? (normalizeReason(item) ?? '') : ''))
      .filter(Boolean)
      .join(' ')
      .trim();
    return combined.length > 0 ? combined : null;
  }
  if (typeof value === 'object') {
    const text = (value as Record<string, unknown>).text;
    if (typeof text === 'string') {
      return normalizeReason(text);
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

  const metadata = execution.metadata;
  if (metadata && typeof metadata === 'object') {
    sources.push(metadata as Record<string, unknown>);
  }

  return sources;
};

export const resolveToolReason = (execution: ToolExecutionRecord): string | null => {
  const canonicalActionLabel = toNonEmptyString(execution.presentation?.actionLabel);
  const canonicalDisplayName = toNonEmptyString(execution.presentation?.displayName);
  if (
    canonicalActionLabel &&
    canonicalDisplayName &&
    canonicalActionLabel.toLowerCase().startsWith(`${canonicalDisplayName.toLowerCase()} `)
  ) {
    return canonicalActionLabel;
  }
  const sources = gatherExecutionReasonSources(execution);
  for (const source of sources) {
    // Completed tool presentation consumes backend-owned metadata only. Raw model arguments may
    // contain chain-of-thought-like implementation detail and must never become UI copy.
    const reason = extractReasonString(source.toolReason);
    if (reason) {
      if (canonicalActionLabel) {
        const normalizedReason = reason.toLowerCase();
        const normalizedActionLabel = canonicalActionLabel.toLowerCase();
        if (normalizedActionLabel.endsWith(` ${normalizedReason}`)) {
          return canonicalActionLabel;
        }
      }
      return reason;
    }
  }
  // The audited reason is a required MCP argument. Older and provider-native
  // execution records can reach the client before the backend has promoted it
  // into presentation metadata, so preserve the exact dedicated reason field as
  // a compatibility fallback. Do not fall back to generic description/note args.
  const argumentReason = extractReasonString(
    (execution.arguments as Record<string, unknown> | null | undefined)?.x_aglit_ai_tool_reason
  );
  if (argumentReason) {
    return argumentReason;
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
    return normalizeToolIdText(approvalRequest, pendingToolApproval);
  }
  const pendingArgs = pendingToolApproval.tool?.arguments;
  if (pendingArgs && typeof pendingArgs === 'object') {
    const fromArgs = extractReasonFromRecord(pendingArgs as Record<string, unknown>);
    if (fromArgs) {
      return normalizeToolIdText(fromArgs, pendingToolApproval);
    }
  }
  const fallback = extractReasonString(pendingToolApproval.message);
  return fallback ? normalizeToolIdText(fallback, pendingToolApproval) : null;
};

export const resolvePendingApprovalRequest = (
  pendingToolApproval: SessionPausedAction | null | undefined
): string | null => {
  if (!pendingToolApproval) {
    return null;
  }
  const approvalRequest = pendingToolApproval.approvalRequest;
  if (typeof approvalRequest === 'string') {
    const normalized = normalizeToolIdText(approvalRequest, pendingToolApproval);
    if (normalized) {
      return normalized;
    }
  }
  const pendingArgs = pendingToolApproval.tool?.arguments;
  if (pendingArgs && typeof pendingArgs === 'object') {
    const argsApproval = (pendingArgs as Record<string, unknown>).x_aglit_ai_approval_request;
    if (typeof argsApproval === 'string') {
      const normalized = normalizeToolIdText(argsApproval, pendingToolApproval);
      if (normalized) {
        return normalized;
      }
    }
  }
  return null;
};

export interface ParallelToolReasonSummary {
  toolName: string;
  reason: string | null;
  approvalRequest: string | null;
}

export const resolveParallelToolReasonSummariesFromArgs = (
  toolArguments: Record<string, unknown> | null | undefined,
  pendingToolApproval?: SessionPausedAction | null
): ParallelToolReasonSummary[] => {
  if (!toolArguments) {
    return [];
  }

  const action = toNonEmptyString(toolArguments.action)?.toLowerCase();
  if (action !== 'execute_tools') {
    return [];
  }

  const childTools = Array.isArray(toolArguments.calls)
    ? toolArguments.calls
    : Array.isArray(toolArguments.tools)
      ? toolArguments.tools
      : [];
  return childTools
    .map(tool => {
      const toolRecord = toRecord(tool);
      if (!toolRecord) {
        return null;
      }

      const parameters = toRecord(toolRecord.arguments) ?? toRecord(toolRecord.parameters) ?? {};
      const childToolName =
        toNonEmptyString(toolRecord.name) ??
        toNonEmptyString(toolRecord.toolName) ??
        toNonEmptyString(parameters.name) ??
        toNonEmptyString(parameters.toolName) ??
        'tool';
      const reason =
        extractReasonFromRecord(toolRecord) ??
        extractReasonFromRecord(parameters) ??
        normalizeToolIdText(childToolName, pendingToolApproval);
      const approvalRequestCandidate =
        toNonEmptyString(toolRecord.x_aglit_ai_approval_request) ??
        toNonEmptyString(toolRecord.x_aglit_approval_request) ??
        toNonEmptyString(parameters.x_aglit_ai_approval_request) ??
        toNonEmptyString(parameters.x_aglit_approval_request);

      return {
        toolName: childToolName,
        reason: reason ? normalizeToolIdText(reason, pendingToolApproval) : null,
        approvalRequest: approvalRequestCandidate
          ? normalizeToolIdText(approvalRequestCandidate, pendingToolApproval)
          : null,
      } satisfies ParallelToolReasonSummary;
    })
    .filter((summary): summary is ParallelToolReasonSummary => summary !== null);
};

export const resolveParallelToolReasonSummaries = (
  pendingToolApproval: SessionPausedAction | null | undefined
): ParallelToolReasonSummary[] => {
  const pendingArgs = toRecord(pendingToolApproval?.tool?.arguments);
  if (!pendingArgs) {
    return [];
  }

  return resolveParallelToolReasonSummariesFromArgs(pendingArgs, pendingToolApproval);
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
      return normalizeToolIdText(fromArgs, pendingToolApproval);
    }
  }
  const fallback = extractReasonString(pendingToolApproval.message);
  return fallback ? normalizeToolIdText(fallback, pendingToolApproval) : null;
};

export default resolveToolReason;
