export type McpConnection = {
  url?: string;
  transport: 'sse' | 'streamable_http' | 'stdio';
  headers?: Array<{ name: string; value: string }>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
};

export type CreateChatRequest = {
  agentId: string;
  sessionId: string;
  providerId: string;
  modelId: string;
  prompt: string;
  browserProfileId?: string;
  mode?: 'chat' | 'vision' | 'auto';
  imageAttachment?: {
    path?: string;
    url?: string;
    base64?: string;
    mimeType?: string;
    prompt?: string;
  };
  mcp?: McpConnection;
};

export type ChatStreamEvent = {
  type: 'thought';
  text?: string;
  metadata?: Record<string, unknown>;
};

export type ToolCall = {
  name: string;
  arguments?: Record<string, unknown>;
};

export type ToolDefinition = {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
};

export type ToolResult = {
  name: string;
  result: unknown;
  isError?: boolean;
};

export type ProviderConfig = {
  id: string;
  label: string;
  toolId: string;
  sendAction: string;
  supportsInlineResponse: boolean;
  responseSelectors: string[];
  loadingSelectors: string[];
};
