import type {
  ToolExecutionRequest,
  ToolExecutionResponse,
} from '@aglit-ai/types/generated/tool-builder-input';

import type { FetchLike } from './http';
import { callLocalSdkIpc } from './ipc-client';

/**
 * Tool execution request input - jsonrpc and id are optional (auto-generated if not provided)
 */
export type ToolExecutionRequestInput = Partial<Pick<ToolExecutionRequest, 'jsonrpc' | 'id'>> &
  Omit<ToolExecutionRequest, 'params' | 'jsonrpc' | 'id' | '_meta'> & {
    params: {
      name: string;
      arguments: { x_aglit_ai_tool_reason: string } & Record<string, unknown>;
    };
    /** Internal metadata - allows additional properties beyond the base type */
    _meta?: {
      sessionId?: string;
      conversationSessionId?: string;
      stream?: boolean;
      [key: string]: unknown;
    };
  };

/**
 * Tool result with _meta field containing structured output
 */
export interface ToolResultWithMeta {
  content?: Array<{ type: string; text?: string }> | string;
  text?: string;
  isError?: boolean;
  _meta?: {
    sessionId?: string;
    result?: unknown;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export type ExecuteToolInput = {
  /**
   * Deprecated (HTTP transport removed). Retained for backward compatibility.
   */
  baseUrl?: string;
  agentId: string;
  /**
   * Optional agent version (e.g., "v1", "latest"). If provided, uses versioned endpoint.
   */
  agentVersion?: string;
  request: ToolExecutionRequestInput;
  /**
   * Deprecated (HTTP transport removed). Retained for backward compatibility.
   */
  fetch?: FetchLike;
  headers?: Record<string, string>;
  /**
   * Deprecated (HTTP transport removed). Retained for backward compatibility.
   */
  signal?: AbortSignal;
  /**
   * Timeout in milliseconds. Defaults to ~24 days to allow tools requiring user approval.
   */
  timeoutMs?: number;
};

export async function executeTool(params: ExecuteToolInput): Promise<{
  data: ToolExecutionResponse | null;
  response: Response;
}> {
  const reason =
    params.request.params.arguments?.x_aglit_ai_tool_reason ??
    (params.request.params.arguments as Record<string, unknown>)?.x_aglit_ai_tool_reason;
  if (typeof reason !== 'string' || reason.trim().length === 0) {
    throw new Error('x_aglit_ai_tool_reason is required to execute tools');
  }

  const versionPath = params.agentVersion ? `/${encodeURIComponent(params.agentVersion)}` : '';
  const result = await callLocalSdkIpc(
    {
      method: 'POST',
      path: `/agents/${encodeURIComponent(params.agentId)}${versionPath}/tools/execute`,
      body: params.request,
      headers: params.headers,
    },
    { timeoutMs: params.timeoutMs }
  );
  const response = new Response(JSON.stringify(result ?? null), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  return { data: (result ?? null) as ToolExecutionResponse, response };
}
