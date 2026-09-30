import type {
  ToolExecutionRequest,
  ToolExecutionResponse,
} from '@aglit-ai/types/generated/tool-builder-input';
import type { ToolInput, TypedToolExecutionArguments, TypedToolId } from '@aglit-ai/types';

import crypto from 'crypto';

import type { FetchLike } from './http';
import { callLocalSdk } from './local-client';

export type ToolRunWaitOptions = {
  /**
   * Maximum time to wait for completion (ms). If omitted, uses the same timeout
   * passed to executeToolRun/executeTool.
   */
  timeoutMs?: number;
  /**
   * Polling interval (ms) for tools that support progress polling.
   */
  pollIntervalMs?: number;
};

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
   * Cancel the localhost HTTP request. Cancellation does not prove that a server-side
   * mutation failed; inspect its requestedToolExecutionId before retrying.
   */
  signal?: AbortSignal;
  /**
   * Timeout in milliseconds. Defaults to ~24 days to allow tools requiring user approval.
   */
  timeoutMs?: number;
};

/**
 * Strongly typed first-party tool execution input derived from generated tool schemas.
 * Custom tools should continue to use {@link ExecuteToolInput} with `executeTool`.
 */
export type ExecuteTypedToolInput<
  T extends TypedToolId,
  Args extends ToolInput<T> = ToolInput<T>,
> = Omit<ExecuteToolInput, 'request'> & {
  request: Omit<ToolExecutionRequestInput, 'params'> & {
    params: {
      name: T;
      arguments: TypedToolExecutionArguments<T, Args>;
    };
  };
};

type ExtractedToolMeta = {
  streamId?: string;
  status?: string;
  filePath?: string;
  [key: string]: unknown;
};

const getToolMeta = (data: ToolExecutionResponse | null): ExtractedToolMeta => {
  const result = (data?.result ?? null) as any;
  const meta = result?._meta && typeof result._meta === 'object' ? result._meta : null;
  return (meta ?? {}) as ExtractedToolMeta;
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

  const sessionId = params.request._meta?.sessionId?.trim() || process.env.AGLIT_SESSION_ID?.trim();
  const request = sessionId
    ? {
        ...params.request,
        _meta: {
          sessionId,
          conversationSessionId: sessionId,
          ...params.request._meta,
        },
      }
    : params.request;

  const versionPath = params.agentVersion ? `/${encodeURIComponent(params.agentVersion)}` : '';
  const result = await callLocalSdk(
    {
      method: 'POST',
      path: `/agents/${encodeURIComponent(params.agentId)}${versionPath}/tools/execute`,
      body: request,
      headers: params.headers,
      signal: params.signal,
    },
    { timeoutMs: params.timeoutMs }
  );
  const response = new Response(JSON.stringify(result ?? null), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  return { data: (result ?? null) as ToolExecutionResponse, response };
}

/** Execute a first-party tool through the generated tool-name-to-input contract. */
export async function executeTypedTool<
  T extends TypedToolId,
  Args extends ToolInput<T> = ToolInput<T>,
>(
  params: ExecuteTypedToolInput<T, Args>
): Promise<{
  data: ToolExecutionResponse | null;
  response: Response;
}> {
  return executeTool(params);
}

/**
 * A promise-like wrapper for tool executions that have a well-defined completion signal.
 *
 * - `await run` waits for completion when supported; otherwise resolves to the initial response.
 * - `run.start` is the initial tool execution response.
 * - `run.wait()` explicitly waits for completion.
 */
export class ToolRun<TFinal = ToolExecutionResponse | null> implements PromiseLike<TFinal> {
  readonly start: { data: ToolExecutionResponse | null; response: Response };
  private readonly waiter: () => Promise<TFinal>;

  constructor(
    start: { data: ToolExecutionResponse | null; response: Response },
    waiter: () => Promise<TFinal>
  ) {
    this.start = start;
    this.waiter = waiter;
  }

  wait(): Promise<TFinal> {
    return this.waiter();
  }

  then<TResult1 = TFinal, TResult2 = never>(
    onfulfilled?: ((value: TFinal) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.wait().then(onfulfilled as any, onrejected as any);
  }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitForBrowserDownload(params: {
  agentId: string;
  agentVersion?: string;
  headers?: Record<string, string>;
  requestMeta?: ExecuteToolInput['request']['_meta'];
  streamId: string;
  timeoutMs: number;
  pollIntervalMs: number;
}): Promise<{ filePath: string; final: ToolExecutionResponse | null }> {
  const deadline = Date.now() + Math.max(1000, params.timeoutMs);

  while (Date.now() < deadline) {
    const progress = await executeTool({
      agentId: params.agentId,
      agentVersion: params.agentVersion,
      headers: params.headers,
      timeoutMs: Math.max(10_000, params.timeoutMs),
      request: {
        jsonrpc: '2.0',
        id: crypto.randomUUID(),
        method: 'tools/call',
        params: {
          name: 'p1_browser',
          arguments: {
            x_aglit_ai_tool_reason: 'SDK: Wait for browser download',
            action: 'check_download_progress',
            streamId: params.streamId,
          },
        },
        _meta: params.requestMeta,
      },
    });

    const meta = getToolMeta(progress.data);
    const status = typeof meta.status === 'string' ? meta.status : '';
    if (status === 'completed') {
      const filePath = typeof meta.filePath === 'string' ? meta.filePath : '';
      if (!filePath) {
        throw new Error('Download completed but filePath missing.');
      }
      return { filePath, final: progress.data };
    }
    if (status === 'error' || status === 'failed') {
      throw new Error(`Download failed (status=${status || 'unknown'}).`);
    }

    await sleep(Math.max(250, params.pollIntervalMs));
  }

  throw new Error(`Timed out waiting for download to complete after ${params.timeoutMs}ms.`);
}

/**
 * Execute a tool and return a promise-like `ToolRun`.
 *
 * Currently supports completion waiting for:
 * - `p1_browser` `download_file` via polling `check_download_progress`
 */
export async function executeToolRun(
  params: ExecuteToolInput,
  waitOptions?: ToolRunWaitOptions
): Promise<ToolRun<unknown>> {
  const start = await executeTool(params);

  const waiter = async () => {
    const toolName = params.request?.params?.name;
    const args = (params.request?.params?.arguments ?? {}) as Record<string, unknown>;
    const action = typeof args.action === 'string' ? args.action : '';

    if (toolName === 'p1_browser' && action === 'download_file') {
      const meta = getToolMeta(start.data);
      const streamId = typeof meta.streamId === 'string' ? meta.streamId : '';
      if (!streamId) {
        // If no streamId, we can't poll; fall back to returning the initial response.
        return start.data;
      }

      const timeoutMs = waitOptions?.timeoutMs ?? params.timeoutMs ?? 2147483647;
      const pollIntervalMs = waitOptions?.pollIntervalMs ?? 1000;
      const { filePath, final } = await waitForBrowserDownload({
        agentId: params.agentId,
        agentVersion: params.agentVersion,
        headers: params.headers,
        requestMeta: params.request._meta,
        streamId,
        timeoutMs,
        pollIntervalMs,
      });
      return { streamId, filePath, progress: final };
    }

    return start.data;
  };

  return new ToolRun(start, waiter);
}
