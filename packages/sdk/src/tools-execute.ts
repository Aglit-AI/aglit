import type {
    ToolExecutionRequest,
    ToolExecutionResponse,
} from '@aglit-ai/types/generated/tool-builder-input';

import { buildUrl, HttpError, parseResponseBody, type FetchLike } from './http';

export type ToolExecutionRequestInput = Omit<ToolExecutionRequest, 'params'> & {
  params: {
    name: string;
    arguments: { reason: string } & Record<string, unknown>;
  };
};

export type ExecuteToolInput = {
  baseUrl: string;
  agentId: string;
  request: ToolExecutionRequestInput;
  fetch?: FetchLike;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};

export async function executeTool(params: ExecuteToolInput): Promise<{
  data: ToolExecutionResponse | null;
  response: Response;
}> {
  const fetchImpl: FetchLike = params.fetch ?? fetch;
  const reason = params.request.params.arguments?.reason
  if (typeof reason !== 'string' || reason.trim().length === 0) {
    throw new Error('reasonexecute tools');
  }

  const url = buildUrl({
    baseUrl: params.baseUrl,
    path: `/agents/${encodeURIComponent(params.agentId)}/tools/execute`,
  });

  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(params.headers ?? {}),
    },
    body: JSON.stringify(params.request),
    signal: params.signal,
  });

  const parsed = await parseResponseBody(response);

  if (!response.ok) {
    throw new HttpError({ status: response.status, statusText: response.statusText, url, body: parsed });
  }

  return { data: parsed as ToolExecutionResponse, response };
}
