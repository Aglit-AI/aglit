import { executeTool, type ExecuteToolInput } from '@aglit-ai/sdk';

/** Arguments type that includes the required x_aglit_tool_reason field */
type ToolArguments = { x_aglit_tool_reason: string } & Record<string, unknown>;

export type ToolRunRequest = {
  toolName: string;
  args: Record<string, unknown>;
  reason: string;
  agentId?: string;
  sessionId?: string;
};

export const resolveAgentId = (): string => {
  return process.env.AGLIT_AGENT_ID || process.env.AGENT_ID || 'root-agent';
};

export const resolveSessionId = (_fallbackPrefix: string): string => {
  const fromEnv = process.env.AGLIT_SESSION_ID || process.env.SESSION_ID || process.env.SESSION;
  if (fromEnv && fromEnv.trim()) {
    return fromEnv.trim();
  }
  // Use 'hidden' session ID to prevent automated tool calls from cluttering
  // the recent conversations list
  return 'hidden';
};

const resolveApiKey = (): string | undefined => {
  const key =
    process.env.PUBLIC_CHAT_API_KEY ||
    process.env.AGLIT_CHAT_API_KEY ||
    process.env.AGLIT_API_KEY ||
    '';
  return key.trim().length > 0 ? key.trim() : undefined;
};

const buildRequestId = (prefix: string): string => {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
};

export async function runTool(request: ToolRunRequest): Promise<unknown> {
  const agentId = request.agentId || resolveAgentId();
  const sessionId = request.sessionId || resolveSessionId('web-app-tool');

  // Build properly typed arguments with required x_aglit_tool_reason
  const toolArgs: ToolArguments = {
    ...request.args,
    x_aglit_tool_reason: request.reason,
  };

  const apiKey = resolveApiKey();

  const input: ExecuteToolInput = {
    agentId,
    headers: apiKey ? { 'x-api-key': apiKey } : undefined,
    request: {
      jsonrpc: '2.0',
      id: buildRequestId('tool'),
      params: {
        name: request.toolName,
        arguments: toolArgs,
      },
      context: { agentId, sessionId },
    },
  };

  const result = await executeTool(input);
  return result;
}

export function unwrapToolResult(response: any): any | null {
  const result = response?.data?.result ?? response?.result ?? null;
  if (!result) return null;
  if (result._meta && typeof result._meta === 'object') {
    return { ...result, ...result._meta };
  }
  return result;
}

export const sleep = (ms: number): Promise<void> =>
  new Promise(resolve => setTimeout(resolve, ms));
