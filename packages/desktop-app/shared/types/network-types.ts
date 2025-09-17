// Network and request-related types
export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  headers?: Record<string, string>;
  body?: string;
}

// Generic tool execution request
export interface ToolExecutionRequest {
  toolName: string;
  arguments: Record<string, unknown>;
  userId: string;
  agentId?: string;
  provider?: string;
}