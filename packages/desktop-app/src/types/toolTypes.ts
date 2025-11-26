import { ExtendedJSONSchema, JSONRPCResponse } from '@aglit-ai/types';

// MCP Connection interface
interface MCPConnection {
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
  displayName?: string;
  humanReadableName?: string;
  description: string;
  shortDescription?: string;
  providerId?: string;
  category?: string;
  categories?: string[];
  tags?: string[];
  requiredScopes?: string[];
  inputSchema?: ExtendedJSONSchema;
  outputSchema?: ExtendedJSONSchema;
  security?: Record<string, unknown>;
  isDefault?: boolean;
  requiresAuth?: boolean;
  examplePhrases?: Array<string | { phrase: string; description?: string }>;
}

// MCP Provider interface
interface MCPProvider {
  id: string;
  name: string;
  scopes: string[];
}

// Re-export for backward compatibility with MCP types
type ToolExecutionResult = JSONRPCResponse;
type ToolExecutionSuccess = JSONRPCResponse;
type ToolExecutionError = JSONRPCResponse;
