import type { ToolExecutionResponse } from '@aglit-ai/types/generated/tool-builder-input';

import { executeTool } from './tools-execute';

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
   * Agent that executes the `p1_chat` tool (usually `root-agent`).
   */
  executorAgentId: string;
  /**
   * Agent that the new chat session runs as. Defaults to `executorAgentId`.
   */
  targetAgentId?: string;
  initialText: string;
  context?: string;
  provider?: 'claude' | 'codex' | 'gemini' | 'grok' | 'qwen' | 'copilot' | string;
  enableAgentMode?: boolean;
  attachments?: CreateChatAttachment[];
  sessionId?: string;
  x_aglit_ai_tool_reason?: string;
  /**
   * Deprecated (HTTP transport removed). Retained for backward compatibility.
   */
  transport?: 'ipc' | 'http';
};

export async function createChat(params: CreateChatInput): Promise<{
  response: Response;
  data: ToolExecutionResponse | null;
  sessionId: string | null;
}> {
  const requestId = `create-chat-${Date.now()}`;
  const sessionIdForLogs = params.sessionId ?? `sdk-${requestId}`;
  const targetAgentId = params.targetAgentId ?? params.executorAgentId;
  const enableAgentModeDefault =
    params.executorAgentId === 'root-agent' && targetAgentId === 'root-agent';
  const enableAgentMode = params.enableAgentMode ?? enableAgentModeDefault;

  const result = await executeTool({
    agentId: params.executorAgentId,
    request: {
      jsonrpc: '2.0',
      id: requestId,
      method: 'tools/call',
      params: {
        name: 'p1_chat',
        arguments: {
          action: 'send_message',
          message: params.initialText,
          agent_id: targetAgentId,
          provider: params.provider,
          context: params.context,
          enable_agent_mode: enableAgentMode,
          attachments: params.attachments?.map(({ path, label }) => ({ path, label })),
          x_aglit_ai_tool_reason: params.x_aglit_ai_tool_reason ?? 'SDK: createChat',
        },
      },
      context: { sessionId: sessionIdForLogs, agentId: params.executorAgentId },
    },
  });

  const toolSessionId = (result.data?.result as any)?._meta?.sessionId ?? null;
  return { ...result, sessionId: typeof toolSessionId === 'string' ? toolSessionId : null };
}
