import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';

const TOOL_REASON_KEYS = ['x_aglit_ai_tool_reason', 'toolReason', 'description', 'note'];
const TOOL_REASON_CHILD_SEPARATOR = ' | ';
const TOOL_ID_APPROVAL_PATTERN = /\b(p1_[a-z0-9_]+)\b/gi;
const TOOL_ID_APPROVAL_REPLACEMENTS: Record<string, string> = {
  p1_browser: 'use the browser',
  p1_terminal: 'use the terminal',
  p1_file: 'work with files',
  p1_desktop: 'use the desktop',
  p1_system: 'use system tools',
  p1_chat: 'use chat tools',
  p1_avatar: 'use the avatar',
  p1_memory: 'use memory tools',
  p1_mcp: 'use MCP tools',
  p1_custom: 'use a custom tool',
  p1_tool: 'manage tools',
  p1_task: 'manage tasks',
  p1_widget: 'manage widgets',
  p1_todo: 'manage todos',
  p1_profile: 'use profiles',
  p1_model: 'use model settings',
  p1_office: 'use office tools',
  p1_device: 'use device tools',
  p1_camera: 'use the camera',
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
  const fallbackDisplay = pendingToolApproval?.tool?.displayName?.trim();
  return trimmed.replace(TOOL_ID_APPROVAL_PATTERN, match => {
    const toolId = match.toLowerCase();
    return (
      TOOL_ID_APPROVAL_REPLACEMENTS[toolId] ??
      (fallbackDisplay ? `use ${fallbackDisplay}` : 'use a tool')
    );
  });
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
