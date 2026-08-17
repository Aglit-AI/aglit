import { BaseRouter } from '../../../utils/base-router';
import type { AdapterInvocationContext } from './base-adapter';

type ReadToolInput = Record<string, any> | string | null | undefined;

type ReadToolTarget = {
  filePath: string;
  lineStart?: number;
  lineEnd?: number;
};

const MIRROR_STATE_KEY = 'providerReadToolMirror';
const READ_TOOL_NAMES = new Set(['read', 'read_file', 'read_many_files', 'view_image']);

const normalizeToolName = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed.toLowerCase() : null;
};

const normalizeNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return undefined;
};

const parseToolInput = (input: ReadToolInput): Record<string, any> => {
  if (!input) {
    return {};
  }
  if (typeof input === 'string') {
    try {
      const parsed = JSON.parse(input);
      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, any>;
      }
    } catch {
      return {};
    }
  }
  if (typeof input === 'object') {
    return input as Record<string, any>;
  }
  return {};
};

const extractSingleTarget = (input: Record<string, any>): ReadToolTarget | null => {
  const filePath =
    input.file_path ||
    input.path ||
    input.filePath ||
    input.file ||
    input.filename ||
    input.file_name;
  if (typeof filePath !== 'string' || !filePath.trim()) {
    return null;
  }

  const lineStart = normalizeNumber(
    input.line_range_start ?? input.start_line ?? input.start ?? input.line_start
  );
  const lineEnd = normalizeNumber(
    input.line_range_end ?? input.end_line ?? input.end ?? input.line_end
  );

  return {
    filePath: filePath.trim(),
    ...(lineStart !== undefined ? { lineStart } : {}),
    ...(lineEnd !== undefined ? { lineEnd } : {}),
  };
};

const extractTargets = (toolName: string, input: Record<string, any>): ReadToolTarget[] => {
  if (toolName === 'read_many_files') {
    const list =
      input.paths ||
      input.file_paths ||
      input.files ||
      input.file_list ||
      input.fileNames ||
      input.file_names;
    if (Array.isArray(list)) {
      return list
        .map(pathItem =>
          typeof pathItem === 'string' && pathItem.trim() ? { filePath: pathItem.trim() } : null
        )
        .filter((item): item is ReadToolTarget => !!item);
    }
  }

  const single = extractSingleTarget(input);
  return single ? [single] : [];
};

const getMirrorState = (context: AdapterInvocationContext): Set<string> => {
  const existing = context.runtimeState[MIRROR_STATE_KEY];
  if (existing instanceof Set) {
    return existing;
  }
  const created = new Set<string>();
  context.runtimeState[MIRROR_STATE_KEY] = created;
  return created;
};

const buildMirrorKey = (toolUseId: string | null, toolName: string, input: Record<string, any>) => {
  if (toolUseId && toolUseId.trim()) {
    return toolUseId.trim();
  }
  const serialized = JSON.stringify({ toolName, input });
  return `${toolName}:${serialized}`;
};

const executeFileView = async (params: {
  agentId: string;
  sessionId: string;
  sessionPath?: string;
  filePath: string;
  lineStart?: number;
  lineEnd?: number;
  reason: string;
}): Promise<void> => {
  const requestBody = {
    jsonrpc: '2.0',
    id: `provider-read-${Date.now()}`,
    params: {
      name: 'p1_file',
      arguments: {
        action: 'view',
        file_path: params.filePath,
        ...(params.lineStart !== undefined ? { line_range_start: params.lineStart } : {}),
        ...(params.lineEnd !== undefined ? { line_range_end: params.lineEnd } : {}),
        x_aglit_ai_tool_reason: params.reason,
      },
      context: {
        sessionId: params.sessionId,
        agentId: params.agentId,
      },
    },
    context: {
      sessionId: params.sessionId,
      agentId: params.agentId,
    },
    _meta: {
      sessionId: params.sessionId,
      conversationSessionId: params.sessionId,
      ...(params.sessionPath ? { sessionPath: params.sessionPath } : {}),
      source: 'provider_read_mirror',
    },
  };

  await BaseRouter.handleApiRequest(
    {
      method: 'POST',
      path: `/agents/${encodeURIComponent(params.agentId)}/tools/execute`,
      body: requestBody,
    },
    { isIpc: true, allowError: true }
  );
};

export const mirrorProviderReadTool = async (params: {
  context: AdapterInvocationContext;
  provider: string;
  toolName: unknown;
  toolInput: ReadToolInput;
  toolUseId?: string | null;
  toolReason?: string | null;
}): Promise<void> => {
  const normalizedToolName = normalizeToolName(params.toolName);
  if (!normalizedToolName || !READ_TOOL_NAMES.has(normalizedToolName)) {
    return;
  }

  const { agentId, sessionId } = params.context;
  if (!agentId || !sessionId) {
    return;
  }

  const input = parseToolInput(params.toolInput);
  const mirrorKey = buildMirrorKey(params.toolUseId ?? null, normalizedToolName, input);
  const state = getMirrorState(params.context);
  if (state.has(mirrorKey)) {
    return;
  }
  state.add(mirrorKey);

  const targets = extractTargets(normalizedToolName, input);
  if (targets.length === 0) {
    return;
  }

  const reason =
    typeof params.toolReason === 'string' && params.toolReason.trim().length > 0
      ? params.toolReason.trim()
      : `UI: Mirror ${params.provider} ${normalizedToolName} file read`;

  for (const target of targets) {
    try {
      await executeFileView({
        agentId,
        sessionId,
        sessionPath: params.context.sessionPath,
        filePath: target.filePath,
        lineStart: target.lineStart,
        lineEnd: target.lineEnd,
        reason,
      });
    } catch (error) {
      console.warn('[ProviderReadToolMirror] Failed to mirror file read:', error);
    }
  }
};
