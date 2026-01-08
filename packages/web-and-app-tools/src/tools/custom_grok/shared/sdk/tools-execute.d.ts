import type { ToolExecutionRequest, ToolExecutionResponse } from '@aglit-ai/types/generated/tool-builder-input';
import type { FetchLike } from './http';
export type ToolExecutionRequestInput = Omit<ToolExecutionRequest, 'params'> & {
    params: {
        name: string;
        arguments: {
            x_aglit_tool_reason: string;
        } & Record<string, unknown>;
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
export declare function executeTool(params: ExecuteToolInput): Promise<{
    data: ToolExecutionResponse | null;
    response: Response;
}>;
