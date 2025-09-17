import { ExtendedJSONSchema, JSONRPCResponse, RequestOptions } from '../../shared/types/api';

// MCP Connection interface
export interface MCPConnection {
  id: string;
  providerId: string;
  providerName: string;
  createdAt: string;
  updatedAt: string;
}

// MCP Tool interface
export interface MCPTool {
  id: string;
  name: string;
  description: string;
  providerId?: string;
  category?: string;
  requiredScopes?: string[];
  inputSchema?: ExtendedJSONSchema;
  outputSchema?: ExtendedJSONSchema;
  security?: ExtendedJSONSchema;
}

// MCP Provider interface
export interface MCPProvider {
  id: string;
  name: string;
  scopes: string[];
}

// Re-export for backward compatibility with MCP types
export type ToolExecutionResult = JSONRPCResponse;
export type ToolExecutionSuccess = JSONRPCResponse;
export type ToolExecutionError = JSONRPCResponse;

// Request options type re-export
export type { RequestOptions };
