import path from 'node:path';

const DEFAULT_DEV_PORT = '49217';
const DEFAULT_PROD_PORT = '49117';

type ExecuteToolFn = (params: {
  baseUrl: string;
  agentId: string;
  headers?: Record<string, string>;
  request: unknown;
}) => Promise<unknown>;

let cachedExecuteTool: ExecuteToolFn | null = null;

const resolveExecuteTool = (): ExecuteToolFn => {
  if (cachedExecuteTool) {
    return cachedExecuteTool;
  }

  const candidates = [
    '@aglit-ai/sdk',
    path.join(__dirname, 'sdk', 'tools-execute.js'),
  ];
  let lastError: unknown;

  for (const candidate of candidates) {
    try {
      const mod = require(candidate) as { executeTool?: ExecuteToolFn };
      if (typeof mod.executeTool === 'function') {
        cachedExecuteTool = mod.executeTool;
        return cachedExecuteTool;
      }
      lastError = new Error(`executeTool export missing in ${candidate}`);
    } catch (error) {
      lastError = error;
    }
  }

  const message = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`Failed to load Aglit SDK for tool execution: ${message}`);
};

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
  const baseUrls = buildBaseUrls();
  if (baseUrls.length === 0) {
    throw new Error('No API base URL available for tool execution.');
  }

  const executeTool = resolveExecuteTool();
  const toolArgs: Record<string, unknown> = {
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
  } as const;

  const apiKey = resolveApiKey();
  let lastError: unknown;

  for (const baseUrl of baseUrls) {
    try {
      const result = await executeTool({
        baseUrl,
        agentId,
        headers: apiKey ? { 'x-api-key': apiKey } : undefined,
        request: payload,
      });
      return result;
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
