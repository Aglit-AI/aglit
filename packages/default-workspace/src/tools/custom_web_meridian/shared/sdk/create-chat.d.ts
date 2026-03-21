import type { ToolExecutionResponse } from '@aglit-ai/types/generated/tool-builder-input';
export type CreateChatAttachment = {
    path: string;
    label?: string;
    mimeType?: string;
};
export type CreateChatInput = {
    /**
     * Deprecated (HTTP transport removed). Retained for backward compatibility.
     */
    baseUrl?: string;
    /**
     * Agent that executes the `p1_system_chat` tool (usually `root-agent`).
     */
    executorAgentId: string;
    /**
     * Agent that the new chat session runs as. Defaults to `executorAgentId`.
     */
    targetAgentId?: string;
    initialText: string;
    context?: string;
    provider?: 'claude' | 'codex' | 'gemini' | 'qwen' | 'copilot' | string;
    enableAgentMode?: boolean;
    attachments?: CreateChatAttachment[];
    sessionId?: string;
    x_aglit_ai_tool_reason?: string;
    /**
     * Deprecated (HTTP transport removed). Retained for backward compatibility.
     */
    transport?: 'ipc' | 'http';
};
export declare function createChat(params: CreateChatInput): Promise<{
    response: Response;
    data: ToolExecutionResponse | null;
    sessionId: string | null;
}>;
