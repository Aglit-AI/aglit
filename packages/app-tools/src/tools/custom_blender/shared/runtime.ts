// SDK is copied to ./sdk by sync script, import from there
// eslint-disable-next-line @typescript-eslint/no-var-requires
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const ipcClient = require('./sdk/ipc-client.js') as {
  callLocalSdkIpc: (
    request: { method: string; path: string; body?: unknown; headers?: Record<string, string> },
    options?: { timeoutMs?: number }
  ) => Promise<unknown>;
};
const { callLocalSdkIpc } = ipcClient;

/** Arguments type that includes the required x_aglit_ai_tool_reason field */
type ToolArguments = { x_aglit_ai_tool_reason: string } & Record<string, unknown>;

// Browser operations can take a while - use 60 second timeout
const IPC_TIMEOUT_MS = 60000;

export type ToolRunRequest = {
  toolName: string;
  args: Record<string, unknown>;
  reason: string;
  agentId?: string;
  sessionId?: string;
  timeoutMs?: number;
};

export const resolveAgentId = (): string => {
  return process.env.AGLIT_AGENT_ID || process.env.AGENT_ID || 'root-agent';
};

// Generate a random session ID for this process (persists across calls within same run)
const processSessionId = `tool-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;

export const resolveSessionId = (_fallbackPrefix: string): string => {
  const fromEnv = process.env.AGLIT_SESSION_ID || process.env.SESSION_ID || process.env.SESSION;
  if (fromEnv && fromEnv.trim()) {
    return fromEnv.trim();
  }
  // Use a unique session ID per process to avoid sharing browser windows between tools
  return processSessionId;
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

  // Build properly typed arguments with required x_aglit_ai_tool_reason
  const toolArgs: ToolArguments = {
    ...request.args,
    x_aglit_ai_tool_reason: request.reason,
  };

  const apiKey = resolveApiKey();
  const timeoutMs = request.timeoutMs ?? IPC_TIMEOUT_MS;

  const body = {
    jsonrpc: '2.0',
    id: buildRequestId('tool'),
    params: {
      name: request.toolName,
      arguments: toolArgs,
    },
    context: { agentId, sessionId },
  };

  console.error(`[runTool] Calling ${request.toolName} with timeout ${timeoutMs}ms`);
  try {
    const result = await callLocalSdkIpc(
      {
        method: 'POST',
        path: `/agents/${encodeURIComponent(agentId)}/tools/execute`,
        body,
        headers: apiKey ? { 'x-api-key': apiKey } : undefined,
      },
      { timeoutMs }
    );
    console.error(`[runTool] ${request.toolName} completed`);

    return { data: result };
  } catch (error) {
    console.error(
      `[runTool] ${request.toolName} error:`,
      error instanceof Error ? error.message : String(error)
    );
    throw error;
  }
}

export function unwrapToolResult(response: any): any | null {
  const result = response?.data?.result ?? response?.result ?? null;
  if (!result) return null;
  if (result._meta && typeof result._meta === 'object') {
    return { ...result, ...result._meta };
  }
  return result;
}

export const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
