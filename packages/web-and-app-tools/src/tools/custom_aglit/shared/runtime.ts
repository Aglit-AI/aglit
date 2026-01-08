const DEFAULT_DEV_PORT = '49217';
const DEFAULT_PROD_PORT = '49117';
const DEFAULT_TIMEOUT_MS = 60000; // 60 seconds for view operations

export type ToolRunRequest = {
  toolName: string;
  args: Record<string, unknown>;
  reason: string;
  agentId?: string;
  sessionId?: string;
};

const buildBaseUrls = (): string[] => {
  const serverPort =
    process.env.SERVER_PORT ||
    process.env.PORT ||
    process.env.AGLIT_SERVER_PORT ||
    process.env.AGLIT_DESKTOP_SERVER_PORT ||
    DEFAULT_DEV_PORT;
  const baseHost = process.env.AGLIT_HOST || '[::1]';

  const candidates = [
    process.env.AGLIT_DESKTOP_BASE_URL,
    process.env.AGLIT_BASE_URL,
    process.env.AGLIT_API_URL,
    `http://${baseHost}:${serverPort}`,
    serverPort !== DEFAULT_PROD_PORT ? `http://${baseHost}:${DEFAULT_PROD_PORT}` : null,
  ];

  return candidates.filter((value): value is string => !!value && value.trim().length > 0);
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
  const baseUrls = buildBaseUrls();
  if (baseUrls.length === 0) {
    throw new Error('No API base URL available for tool execution.');
  }

  const toolArgs: { x_aglit_tool_reason: string } & Record<string, unknown> = {
    ...request.args,
    x_aglit_tool_reason: request.reason,
  };

  const payload = {
    jsonrpc: '2.0',
    id: buildRequestId('tool'),
    params: {
      name: request.toolName,
      arguments: toolArgs,
    },
    context: { agentId, sessionId },
  };

  const apiKey = resolveApiKey();
  let lastError: unknown;

  // Use HTTP directly with longer timeout (SDK IPC has 6s limit)
  for (const baseUrl of baseUrls) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);

      const response = await fetch(`${baseUrl}/agents/${encodeURIComponent(agentId)}/tools/execute`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { 'x-api-key': apiKey } : {}),
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const result = await response.json();
      return { data: result, response };
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error('Failed to execute tool across all base URLs.');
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
