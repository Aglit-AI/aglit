import type { ToolExecutionRequest, ToolExecutionResponse } from '@aglit-ai/types/generated/tool-builder-input';
import type { FetchLike } from './http';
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
export type ToolExecutionRequestInput = Partial<Pick<ToolExecutionRequest, 'jsonrpc' | 'id'>> & Omit<ToolExecutionRequest, 'params' | 'jsonrpc' | 'id' | '_meta'> & {
    params: {
        name: string;
        arguments: {
            x_aglit_ai_tool_reason: string;
        } & Record<string, unknown>;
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
    content?: Array<{
        type: string;
        text?: string;
    }> | string;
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
export declare function executeTool(params: ExecuteToolInput): Promise<{
    data: ToolExecutionResponse | null;
    response: Response;
}>;
/**
 * A promise-like wrapper for tool executions that have a well-defined completion signal.
 *
 * - `await run` waits for completion when supported; otherwise resolves to the initial response.
 * - `run.start` is the initial tool execution response.
 * - `run.wait()` explicitly waits for completion.
 */
export declare class ToolRun<TFinal = ToolExecutionResponse | null> implements PromiseLike<TFinal> {
    readonly start: {
        data: ToolExecutionResponse | null;
        response: Response;
    };
    private readonly waiter;
    constructor(start: {
        data: ToolExecutionResponse | null;
        response: Response;
    }, waiter: () => Promise<TFinal>);
    wait(): Promise<TFinal>;
    then<TResult1 = TFinal, TResult2 = never>(onfulfilled?: ((value: TFinal) => TResult1 | PromiseLike<TResult1>) | null, onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null): Promise<TResult1 | TResult2>;
}
/**
 * Execute a tool and return a promise-like `ToolRun`.
 *
 * Currently supports completion waiting for:
 * - `p1_browser` `download_file` via polling `check_download_progress`
 */
export declare function executeToolRun(params: ExecuteToolInput, waitOptions?: ToolRunWaitOptions): Promise<ToolRun<unknown>>;
