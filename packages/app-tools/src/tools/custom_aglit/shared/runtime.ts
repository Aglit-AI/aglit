import { executeTool } from '@aglit-ai/sdk';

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
  return 'hidden';
};

export async function runTool(request: ToolRunRequest): Promise<unknown> {
  const agentId = request.agentId || resolveAgentId();
  const sessionId = request.sessionId || resolveSessionId('web-app-tool');

  const result = await executeTool({
    agentId,
    request: {
      params: {
        name: request.toolName,
        arguments: {
          ...request.args,
          x_aglit_tool_reason: request.reason,
        },
      },
      _meta: { sessionId },
    },
  });

  return { data: result.data, response: result.response };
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
