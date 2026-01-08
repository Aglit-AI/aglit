import type {
  ToolExecutionRequest,
  ToolExecutionResponse,
} from '@aglit-ai/types/generated/tool-builder-input';

import type { FetchLike } from './http';
import { callLocalSdkIpc } from './ipc-client';

export type ToolExecutionRequestInput = Omit<ToolExecutionRequest, 'params'> & {
  params: {
    name: string;
    arguments: { x_aglit_tool_reason: string } & Record<string, unknown>;
  };
};

export type ExecuteToolInput = {
  /**
   * Deprecated (HTTP transport removed). Retained for backward compatibility.
   */
  baseUrl?: string;
  agentId: string;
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
};

export async function executeTool(params: ExecuteToolInput): Promise<{
  data: ToolExecutionResponse | null;
  response: Response;
}> {
  const reason = params.request.params.arguments?.x_aglit_tool_reason;
  if (typeof reason !== 'string' || reason.trim().length === 0) {
    throw new Error('x_aglit_tool_reason is required to execute tools');
  }

  const result = await callLocalSdkIpc({
    method: 'POST',
    path: `/agents/${encodeURIComponent(params.agentId)}/tools/execute`,
    body: params.request,
    headers: params.headers,
  });
  const response = new Response(JSON.stringify(result ?? null), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  return { data: (result ?? null) as ToolExecutionResponse, response };
}
